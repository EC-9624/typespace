import { and, asc, desc, eq, isNull } from "drizzle-orm"
import { Data, Effect, Layer, Schema } from "effect"
import {
  FolderId,
  PageId,
  WorkspaceId,
  defaultEmptyDoc,
  defaultFileKind,
  extractPlainText,
} from "../../shared/domain/document.ts"
import { canMoveFolderInto } from "../../shared/domain/filesystem.ts"
import {
  type CreateFolderInput,
  type CreatePageInput,
  FolderRecord,
  PageMeta,
  PageRecord,
  type SavePageInput,
  type UpdateFolderInput,
  WorkspaceTree,
} from "../../shared/api/contracts.ts"
import {
  EntityConflictError,
  FolderNotFoundError,
  PageNotFoundError,
  VersionConflictError,
  VersionConflictInfo,
  WorkspaceStorageError,
} from "../../shared/domain/workspace.ts"
import { DbService } from "../db/client.ts"
import { folders, pages } from "../db/schema.ts"
import { ServerRepoService, tryStorage } from "../services.ts"

const pageMetaColumns = {
  id: pages.id,
  workspace_id: pages.workspace_id,
  folder_id: pages.folder_id,
  kind: pages.kind,
  title: pages.title,
  sort_order: pages.sort_order,
  draft_version: pages.draft_version,
  updated_at: pages.updated_at,
}

type PageRow = typeof pages.$inferSelect

type PageMetaRow = Pick<PageRow, keyof typeof pageMetaColumns>

type FolderRow = typeof folders.$inferSelect

const decodePageMetaSchema = Schema.decodeUnknownEffect(PageMeta)
const decodePageRecordSchema = Schema.decodeUnknownEffect(PageRecord)
const decodeFolderRecordSchema = Schema.decodeUnknownEffect(FolderRecord)
const decodeFolderRecordSync = Schema.decodeUnknownSync(FolderRecord)
const decodeWorkspaceIdSchema = Schema.decodeUnknownEffect(WorkspaceId)
const decodeVersionConflictSchema = Schema.decodeUnknownEffect(VersionConflictInfo)
const decodeVersionNumberSchema = Schema.decodeUnknownEffect(PageMeta.fields.draftVersion)

type CreatePageTxResult = Data.TaggedEnum<{
  readonly Conflict: {}
  readonly Missing: {}
  readonly Inserted: { readonly row: PageRow }
}>

const CreatePageTxResult = Data.taggedEnum<CreatePageTxResult>()

type SavePageTxResult = Data.TaggedEnum<{
  readonly NotFound: {}
  readonly FolderNotFound: { readonly folderId: FolderId }
  readonly Conflict: { readonly current: PageRow }
  readonly Saved: {
    readonly draftVersion: number
    readonly updatedAt: Date
    readonly workspaceId: string
  }
}>

const SavePageTxResult = Data.taggedEnum<SavePageTxResult>()

type RestorePageTxResult = Data.TaggedEnum<{
  readonly NotFound: {}
  readonly Restored: { readonly row: PageMetaRow }
}>

const RestorePageTxResult = Data.taggedEnum<RestorePageTxResult>()

type CreateFolderTxResult = Data.TaggedEnum<{
  readonly Conflict: {}
  readonly Missing: {}
  readonly Inserted: { readonly row: FolderRow }
}>

const CreateFolderTxResult = Data.taggedEnum<CreateFolderTxResult>()

type UpdateFolderTxResult = Data.TaggedEnum<{
  readonly NotFound: { readonly folderId: FolderId }
  readonly Updated: { readonly row: FolderRow }
}>

const UpdateFolderTxResult = Data.taggedEnum<UpdateFolderTxResult>()

export const DrizzleServerRepoLayer: Layer.Layer<ServerRepoService, never, DbService> =
  Layer.effect(
    ServerRepoService,
    Effect.gen(function* () {
      const db = yield* DbService

      const getWorkspaceTree = Effect.fn("DrizzleServerRepo.getWorkspaceTree")(function* (
        workspaceId: WorkspaceId,
      ) {
        const result = yield* tryStorage("getWorkspaceTree", () =>
          db.transaction((tx) => {
            const folderRows = tx
              .select()
              .from(folders)
              .where(and(eq(folders.workspace_id, workspaceId), isNull(folders.deleted_at)))
              .orderBy(asc(folders.sort_order), asc(folders.updated_at))
              .all()

            const pageRows = tx
              .select(pageMetaColumns)
              .from(pages)
              .where(and(eq(pages.workspace_id, workspaceId), isNull(pages.deleted_at)))
              .orderBy(asc(pages.sort_order), desc(pages.updated_at))
              .all()

            return { folderRows, pageRows }
          }),
        )

        const decodedFolders = yield* Effect.forEach(result.folderRows, (row) =>
          decodeFolderRecord("getWorkspaceTree", row),
        )

        const decodedPages = yield* Effect.forEach(result.pageRows, (row) =>
          decodePageMeta("getWorkspaceTree", row),
        )

        return WorkspaceTree.make({
          folders: decodedFolders,
          pages: decodedPages,
        })
      })

      const getPage = Effect.fn("DrizzleServerRepo.getPage")(function* (id: PageId) {
        const row = yield* tryStorage("getPage", () =>
          db
            .select()
            .from(pages)
            .where(and(eq(pages.id, id), isNull(pages.deleted_at)))
            .limit(1)
            .get(),
        )

        if (!row) {
          return yield* new PageNotFoundError({ pageId: id })
        }

        return yield* decodePageRecord("getPage", row)
      })

      const createPage = Effect.fn("DrizzleServerRepo.createPage")(function* (
        input: CreatePageInput,
      ) {
        const id = input.id ?? PageId.make(crypto.randomUUID())
        const doc = input.draftDoc ?? defaultEmptyDoc()
        const now = new Date()

        const outcome = yield* tryStorage("createPage", () =>
          db.transaction(
            (tx): CreatePageTxResult => {
              const existingById = tx
                .select()
                .from(pages)
                .where(eq(pages.id, id))
                .limit(1)
                .get()

              if (existingById) {
                if (existingById.workspace_id !== input.workspaceId) {
                  return CreatePageTxResult.Conflict()
                }

                if (existingById.deleted_at === null) {
                  return CreatePageTxResult.Inserted({ row: existingById })
                }
              }

              const validFolderId =
                input.folderId !== null &&
                tx
                  .select({ id: folders.id })
                  .from(folders)
                  .where(
                    and(
                      eq(folders.id, input.folderId),
                      eq(folders.workspace_id, input.workspaceId),
                      isNull(folders.deleted_at),
                    ),
                  )
                  .limit(1)
                  .get() !== undefined
                  ? input.folderId
                  : null

              const latest =
                input.sortOrder === undefined
                  ? tx
                      .select({ sort_order: pages.sort_order })
                      .from(pages)
                      .where(
                        and(eq(pages.workspace_id, input.workspaceId), isNull(pages.deleted_at)),
                      )
                      .orderBy(desc(pages.sort_order))
                      .limit(1)
                      .get()
                  : undefined

              const rowValues = {
                workspace_id: input.workspaceId,
                folder_id: validFolderId,
                kind: input.kind ?? defaultFileKind,
                title: input.title ?? "",
                sort_order: input.sortOrder ?? (latest ? latest.sort_order + 1 : 0),
                draft_doc: doc,
                draft_version: 1,
                plain_text: extractPlainText(doc),
                updated_at: now,
                deleted_at: null,
              }

              const written = existingById
                ? tx
                    .update(pages)
                    .set(rowValues)
                    .where(and(eq(pages.id, id), eq(pages.workspace_id, input.workspaceId)))
                    .returning()
                    .get()
                : tx
                    .insert(pages)
                    .values({ id, ...rowValues })
                    .returning()
                    .get()

              return written
                ? CreatePageTxResult.Inserted({ row: written })
                : CreatePageTxResult.Missing()
            },
            { behavior: "immediate" },
          ),
        )

        return yield* CreatePageTxResult.$match(outcome, {
          Conflict: () =>
            Effect.fail(
              new EntityConflictError({
                entityId: id,
                message: "Entity ID belongs to another workspace",
              }),
            ),
          Missing: () =>
            Effect.fail(
              new WorkspaceStorageError({
                operation: "createPage",
                cause: new Error("Failed to insert page row"),
              }),
            ),
          Inserted: (res) => decodePageRecord("createPage", res.row),
        })
      })

      const savePage = Effect.fn("DrizzleServerRepo.savePage")(function* (
        id: PageId,
        input: SavePageInput,
      ) {
        const outcome = yield* tryStorage("savePage", () =>
          db.transaction(
            (tx): SavePageTxResult => {
              const current = tx
                .select()
                .from(pages)
                .where(and(eq(pages.id, id), isNull(pages.deleted_at)))
                .limit(1)
                .get()

              if (!current) {
                return SavePageTxResult.NotFound()
              }

              if (current.draft_version !== input.expectedVersion) {
                return SavePageTxResult.Conflict({ current })
              }

              if (input.folderId !== undefined && input.folderId !== null) {
                const targetFolder = tx
                  .select({ id: folders.id })
                  .from(folders)
                  .where(
                    and(
                      eq(folders.id, input.folderId),
                      eq(folders.workspace_id, current.workspace_id),
                      isNull(folders.deleted_at),
                    ),
                  )
                  .limit(1)
                  .get()

                if (!targetFolder) {
                  return SavePageTxResult.FolderNotFound({ folderId: input.folderId })
                }
              }

              const updated = tx
                .update(pages)
                .set({
                  folder_id: input.folderId !== undefined ? input.folderId : current.folder_id,
                  title: input.title ?? current.title,
                  sort_order: input.sortOrder ?? current.sort_order,
                  draft_doc: input.draftDoc ?? current.draft_doc,
                  draft_version: input.expectedVersion + 1,
                  plain_text:
                    input.draftDoc !== undefined
                      ? extractPlainText(input.draftDoc)
                      : current.plain_text,
                  updated_at: new Date(),
                })
                .where(
                  and(
                    eq(pages.id, id),
                    eq(pages.draft_version, input.expectedVersion),
                    isNull(pages.deleted_at),
                  ),
                )
                .returning({
                  draft_version: pages.draft_version,
                  updated_at: pages.updated_at,
                  workspace_id: pages.workspace_id,
                })
                .get()

              if (!updated) {
                return SavePageTxResult.NotFound()
              }

              return SavePageTxResult.Saved({
                draftVersion: updated.draft_version,
                updatedAt: updated.updated_at,
                workspaceId: updated.workspace_id,
              })
            },
            { behavior: "immediate" },
          ),
        )

        return yield* SavePageTxResult.$match(outcome, {
          NotFound: () => Effect.fail(new PageNotFoundError({ pageId: id })),
          FolderNotFound: (res) => Effect.fail(new FolderNotFoundError({ folderId: res.folderId })),
          Conflict: (res) =>
            decodeVersionConflict("savePage", {
              pageId: id,
              expectedVersion: input.expectedVersion,
              serverVersion: res.current.draft_version,
              serverDoc: res.current.draft_doc,
            }).pipe(Effect.flatMap((info) => Effect.fail(new VersionConflictError(info)))),
          Saved: (res) =>
            Effect.gen(function* () {
              const workspaceId = yield* decodeWorkspaceId("savePage", res.workspaceId)
              const draftVersion = yield* decodeVersionNumber("savePage", res.draftVersion)

              return {
                id,
                draftVersion,
                updatedAt: res.updatedAt.toISOString(),
                workspaceId,
              }
            }),
        })
      })

      const softDeletePage = Effect.fn("DrizzleServerRepo.softDeletePage")(function* (id: PageId) {
        const now = new Date()

        const deleted = yield* tryStorage("softDeletePage", () =>
          db
            .update(pages)
            .set({ deleted_at: now, updated_at: now })
            .where(and(eq(pages.id, id), isNull(pages.deleted_at)))
            .returning({
              id: pages.id,
              workspace_id: pages.workspace_id,
              deleted_at: pages.deleted_at,
            })
            .get(),
        )

        if (!deleted) {
          return yield* new PageNotFoundError({ pageId: id })
        }

        const workspaceId = yield* decodeWorkspaceId("softDeletePage", deleted.workspace_id)

        return {
          id: deleted.id,
          deletedAt: (deleted.deleted_at ?? now).toISOString(),
          workspaceId,
        }
      })

      const restorePage = Effect.fn("DrizzleServerRepo.restorePage")(function* (id: PageId) {
        const now = new Date()

        const outcome = yield* tryStorage("restorePage", () =>
          db.transaction(
            (tx): RestorePageTxResult => {
              const existing = tx
                .select({
                  ...pageMetaColumns,
                  deleted_at: pages.deleted_at,
                })
                .from(pages)
                .where(eq(pages.id, id))
                .limit(1)
                .get()

              if (!existing) {
                return RestorePageTxResult.NotFound()
              }

              const folderStillActive =
                existing.folder_id !== null &&
                tx
                  .select({ id: folders.id })
                  .from(folders)
                  .where(
                    and(
                      eq(folders.id, existing.folder_id),
                      eq(folders.workspace_id, existing.workspace_id),
                      isNull(folders.deleted_at),
                    ),
                  )
                  .limit(1)
                  .get() !== undefined

              const nextFolderId = folderStillActive ? existing.folder_id : null

              if (existing.deleted_at === null && nextFolderId === existing.folder_id) {
                return RestorePageTxResult.Restored({ row: existing })
              }

              const restored = tx
                .update(pages)
                .set({
                  deleted_at: null,
                  folder_id: nextFolderId,
                  updated_at: now,
                })
                .where(eq(pages.id, id))
                .returning(pageMetaColumns)
                .get()

              return restored
                ? RestorePageTxResult.Restored({ row: restored })
                : RestorePageTxResult.NotFound()
            },
            { behavior: "immediate" },
          ),
        )

        return yield* RestorePageTxResult.$match(outcome, {
          NotFound: () => Effect.fail(new PageNotFoundError({ pageId: id })),
          Restored: (res) => decodePageMeta("restorePage", res.row),
        })
      })

      const createFolder = Effect.fn("DrizzleServerRepo.createFolder")(function* (
        input: CreateFolderInput,
      ) {
        const id = input.id ?? FolderId.make(crypto.randomUUID())
        const now = new Date()

        const outcome = yield* tryStorage("createFolder", () =>
          db.transaction(
            (tx): CreateFolderTxResult => {
              const existingById = tx
                .select()
                .from(folders)
                .where(eq(folders.id, id))
                .limit(1)
                .get()

              if (existingById) {
                if (existingById.workspace_id !== input.workspaceId) {
                  return CreateFolderTxResult.Conflict()
                }

                if (existingById.deleted_at === null) {
                  return CreateFolderTxResult.Inserted({ row: existingById })
                }
              }

              const latest =
                input.sortOrder === undefined
                  ? tx
                      .select({ sort_order: folders.sort_order })
                      .from(folders)
                      .where(
                        and(
                          eq(folders.workspace_id, input.workspaceId),
                          isNull(folders.deleted_at),
                        ),
                      )
                      .orderBy(desc(folders.sort_order))
                      .limit(1)
                      .get()
                  : undefined

              const requestedParentId = input.parentId ?? null

              const parentExists =
                requestedParentId !== null && requestedParentId !== id
                  ? tx
                      .select({ id: folders.id })
                      .from(folders)
                      .where(
                        and(
                          eq(folders.id, requestedParentId),
                          eq(folders.workspace_id, input.workspaceId),
                          isNull(folders.deleted_at),
                        ),
                      )
                      .limit(1)
                      .get() !== undefined
                  : false

              const rowValues = {
                workspace_id: input.workspaceId,
                parent_id: parentExists ? requestedParentId : null,
                name: input.name,
                sort_order: input.sortOrder ?? (latest ? latest.sort_order + 1 : 0),
                is_open: input.isOpen ?? true,
                deleted_at: null,
                updated_at: now,
              }

              const written = existingById
                ? tx
                    .update(folders)
                    .set(rowValues)
                    .where(and(eq(folders.id, id), eq(folders.workspace_id, input.workspaceId)))
                    .returning()
                    .get()
                : tx
                    .insert(folders)
                    .values({ id, ...rowValues })
                    .returning()
                    .get()

              return written
                ? CreateFolderTxResult.Inserted({ row: written })
                : CreateFolderTxResult.Missing()
            },
            { behavior: "immediate" },
          ),
        )

        return yield* CreateFolderTxResult.$match(outcome, {
          Conflict: () =>
            Effect.fail(
              new EntityConflictError({
                entityId: id,
                message: "Entity ID belongs to another workspace",
              }),
            ),
          Missing: () =>
            Effect.fail(
              new WorkspaceStorageError({
                operation: "createFolder",
                cause: new Error("Failed to insert folder row"),
              }),
            ),
          Inserted: (res) => decodeFolderRecord("createFolder", res.row),
        })
      })

      const updateFolder = Effect.fn("DrizzleServerRepo.updateFolder")(function* (
        id: FolderId,
        input: UpdateFolderInput,
      ) {
        const outcome = yield* tryStorage("updateFolder", () =>
          db.transaction(
            (tx): UpdateFolderTxResult => {
              const current = tx
                .select()
                .from(folders)
                .where(and(eq(folders.id, id), isNull(folders.deleted_at)))
                .limit(1)
                .get()

              if (!current) {
                return UpdateFolderTxResult.NotFound({ folderId: id })
              }

              const currentParentId = current.parent_id ? FolderId.make(current.parent_id) : null
              const requestedParentId = input.parentId

              const workspaceFolders =
                requestedParentId !== undefined && requestedParentId !== null
                  ? tx
                      .select()
                      .from(folders)
                      .where(
                        and(
                          eq(folders.workspace_id, current.workspace_id),
                          isNull(folders.deleted_at),
                        ),
                      )
                      .all()
                      .map((row) => decodeFolderRecordSync(folderRowToRaw(row)))
                  : []

              if (
                requestedParentId !== undefined &&
                requestedParentId !== null &&
                !workspaceFolders.some((folder) => folder.id === requestedParentId)
              ) {
                return UpdateFolderTxResult.NotFound({ folderId: requestedParentId })
              }

              // Reject cyclic reparenting (self or descendant) by keeping the folder's current parent.
              const nextParentId =
                requestedParentId === undefined
                  ? currentParentId
                  : requestedParentId === null ||
                      canMoveFolderInto(workspaceFolders, id, requestedParentId)
                    ? requestedParentId
                    : currentParentId

              const nextName = input.name ?? current.name
              const nextIsOpen = input.isOpen ?? current.is_open
              const nextSortOrder = input.sortOrder ?? current.sort_order

              const hasChanges =
                nextParentId !== currentParentId ||
                nextName !== current.name ||
                nextIsOpen !== current.is_open ||
                nextSortOrder !== current.sort_order

              if (!hasChanges) {
                return UpdateFolderTxResult.Updated({ row: current })
              }

              const updated = tx
                .update(folders)
                .set({
                  updated_at: new Date(),
                  parent_id: nextParentId,
                  name: nextName,
                  is_open: nextIsOpen,
                  sort_order: nextSortOrder,
                })
                .where(and(eq(folders.id, id), isNull(folders.deleted_at)))
                .returning()
                .get()

              return updated
                ? UpdateFolderTxResult.Updated({ row: updated })
                : UpdateFolderTxResult.NotFound({ folderId: id })
            },
            { behavior: "immediate" },
          ),
        )

        return yield* UpdateFolderTxResult.$match(outcome, {
          NotFound: (res) => Effect.fail(new FolderNotFoundError({ folderId: res.folderId })),
          Updated: (res) => decodeFolderRecord("updateFolder", res.row),
        })
      })

      const deleteFolder = Effect.fn("DrizzleServerRepo.deleteFolder")(function* (id: FolderId) {
        const now = new Date()

        const deleted = yield* tryStorage("deleteFolder", () =>
          db.transaction(
            (tx) => {
              const row = tx
                .update(folders)
                .set({ deleted_at: now, updated_at: now })
                .where(and(eq(folders.id, id), isNull(folders.deleted_at)))
                .returning({
                  id: folders.id,
                  workspace_id: folders.workspace_id,
                  parent_id: folders.parent_id,
                  deleted_at: folders.deleted_at,
                })
                .get()

              if (!row) {
                return null
              }

              const nextParentId = row.parent_id === row.id ? null : row.parent_id

              tx.update(folders)
                .set({ parent_id: nextParentId, updated_at: now })
                .where(
                  and(
                    eq(folders.workspace_id, row.workspace_id),
                    eq(folders.parent_id, id),
                    isNull(folders.deleted_at),
                  ),
                )
                .run()

              tx.update(pages)
                .set({ folder_id: nextParentId, updated_at: now })
                .where(and(eq(pages.workspace_id, row.workspace_id), eq(pages.folder_id, id)))
                .run()

              return {
                id: row.id,
                deletedAt: (row.deleted_at ?? now).toISOString(),
                workspaceId: row.workspace_id,
              }
            },
            { behavior: "immediate" },
          ),
        )

        if (deleted === null) {
          return yield* new FolderNotFoundError({ folderId: id })
        }

        const workspaceId = yield* decodeWorkspaceId("deleteFolder", deleted.workspaceId)

        return {
          id: deleted.id,
          deletedAt: deleted.deletedAt,
          workspaceId,
        }
      })

      return ServerRepoService.of({
        getWorkspaceTree,
        getPage,
        createPage,
        savePage,
        softDeletePage,
        restorePage,
        createFolder,
        updateFolder,
        deleteFolder,
      })
    }),
  )

function pageMetaRowToRaw(row: PageMetaRow) {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    folderId: row.folder_id,
    kind: row.kind,
    title: row.title,
    sortOrder: row.sort_order,
    draftVersion: row.draft_version,
    updatedAt: row.updated_at.toISOString(),
  }
}

function folderRowToRaw(row: FolderRow) {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    parentId: row.parent_id,
    name: row.name,
    sortOrder: row.sort_order,
    isOpen: row.is_open,
    updatedAt: row.updated_at.toISOString(),
  }
}

function decodePageMeta(
  operation: string,
  row: PageMetaRow,
): Effect.Effect<PageMeta, WorkspaceStorageError> {
  return decodePageMetaSchema(pageMetaRowToRaw(row)).pipe(
    Effect.mapError((cause) => new WorkspaceStorageError({ operation, cause })),
  )
}

function decodePageRecord(
  operation: string,
  row: PageRow,
): Effect.Effect<PageRecord, WorkspaceStorageError> {
  return decodePageRecordSchema({
    ...pageMetaRowToRaw(row),
    draftDoc: row.draft_doc,
    plainText: row.plain_text,
  }).pipe(Effect.mapError((cause) => new WorkspaceStorageError({ operation, cause })))
}

function decodeFolderRecord(
  operation: string,
  row: FolderRow,
): Effect.Effect<FolderRecord, WorkspaceStorageError> {
  return decodeFolderRecordSchema(folderRowToRaw(row)).pipe(
    Effect.mapError((cause) => new WorkspaceStorageError({ operation, cause })),
  )
}

function decodeWorkspaceId(
  operation: string,
  workspaceId: string,
): Effect.Effect<WorkspaceId, WorkspaceStorageError> {
  return decodeWorkspaceIdSchema(workspaceId).pipe(
    Effect.mapError((cause) => new WorkspaceStorageError({ operation, cause })),
  )
}

function decodeVersionNumber(
  operation: string,
  version: number,
): Effect.Effect<number, WorkspaceStorageError> {
  return decodeVersionNumberSchema(version).pipe(
    Effect.mapError((cause) => new WorkspaceStorageError({ operation, cause })),
  )
}

function decodeVersionConflict(
  operation: string,
  raw: {
    readonly pageId: PageId
    readonly expectedVersion: number
    readonly serverVersion: number
    readonly serverDoc: PageRow["draft_doc"]
  },
): Effect.Effect<VersionConflictInfo, WorkspaceStorageError> {
  return decodeVersionConflictSchema(raw).pipe(
    Effect.mapError((cause) => new WorkspaceStorageError({ operation, cause })),
  )
}
