import { and, asc, desc, eq, isNull } from "drizzle-orm"
import { Effect, Layer, Schema } from "effect"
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
  type SavePageResult,
  type UpdateFolderInput,
  WorkspaceTree,
} from "../../shared/api/contracts.ts"
import {
  FolderNotFoundError,
  PageNotFoundError,
  VersionConflictError,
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

type PageMetaRow = Pick<typeof pages.$inferSelect, keyof typeof pageMetaColumns>

export const DrizzleServerRepoLayer: Layer.Layer<ServerRepoService, never, DbService> =
  Layer.effect(
    ServerRepoService,
    Effect.gen(function* () {
      const db = yield* DbService

      const getWorkspaceTree = Effect.fn("DrizzleServerRepo.getWorkspaceTree")(function* (
        workspaceId: WorkspaceId,
      ) {
        const result = yield* tryStorage("getWorkspaceTree", () => {
          const folderRows = db
            .select()
            .from(folders)
            .where(and(eq(folders.workspace_id, workspaceId), isNull(folders.deleted_at)))
            .orderBy(asc(folders.sort_order), asc(folders.updated_at))
            .all()

          const pageRows = db
            .select(pageMetaColumns)
            .from(pages)
            .where(and(eq(pages.workspace_id, workspaceId), isNull(pages.deleted_at)))
            .orderBy(asc(pages.sort_order), desc(pages.updated_at))
            .all()

          return { folderRows, pageRows }
        })

        return WorkspaceTree.make({
          folders: result.folderRows.map(toFolderRecord),
          pages: result.pageRows.map(toPageMeta),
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

        return toPageRecord(row)
      })

      const createPage = Effect.fn("DrizzleServerRepo.createPage")(function* (
        input: CreatePageInput,
      ) {
        const id = input.id ?? PageId.make(crypto.randomUUID())
        const doc = input.draftDoc ?? defaultEmptyDoc()
        const now = new Date()

        const inserted = yield* tryStorage("createPage", () =>
          db.transaction((tx) => {
            const existingById = tx
              .select()
              .from(pages)
              .where(eq(pages.id, id))
              .limit(1)
              .get()

            if (existingById && existingById.deleted_at === null) {
              return existingById
            }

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
              folder_id: input.folderId,
              kind: input.kind ?? defaultFileKind,
              title: input.title ?? "",
              sort_order: input.sortOrder ?? (latest ? latest.sort_order + 1 : 0),
              draft_doc: doc,
              draft_version: 1,
              plain_text: extractPlainText(doc),
              updated_at: now,
              deleted_at: null,
            }

            return tx
              .insert(pages)
              .values({ id, ...rowValues })
              .onConflictDoUpdate({ target: pages.id, set: rowValues })
              .returning()
              .get()
          }),
        )

        if (!inserted) {
          return yield* new WorkspaceStorageError({
            operation: "createPage",
            cause: new Error("Failed to insert page row"),
          })
        }

        return toPageRecord(inserted)
      })

      const savePage = Effect.fn("DrizzleServerRepo.savePage")(function* (
        id: PageId,
        input: SavePageInput,
      ) {
        return yield* Effect.flatten(
          tryStorage("savePage", () =>
            db.transaction(
              (
                tx,
              ): Effect.Effect<
                SavePageResult & { readonly workspaceId: WorkspaceId },
                PageNotFoundError | VersionConflictError
              > => {
                const current = tx
                  .select()
                  .from(pages)
                  .where(and(eq(pages.id, id), isNull(pages.deleted_at)))
                  .limit(1)
                  .get()

                if (!current) {
                  return Effect.fail(new PageNotFoundError({ pageId: id }))
                }

                if (current.draft_version !== input.expectedVersion) {
                  return Effect.fail(
                    new VersionConflictError({
                      pageId: id,
                      expectedVersion: input.expectedVersion,
                      serverVersion: current.draft_version,
                      serverDoc: current.draft_doc,
                    }),
                  )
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
                  .returning()
                  .get()

                if (!updated) {
                  return Effect.fail(new PageNotFoundError({ pageId: id }))
                }

                return Effect.succeed({
                  id,
                  draftVersion: updated.draft_version,
                  updatedAt: updated.updated_at.toISOString(),
                  workspaceId: WorkspaceId.make(updated.workspace_id),
                })
              },
            ),
          ),
        )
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

        return {
          id: deleted.id,
          deletedAt: (deleted.deleted_at ?? now).toISOString(),
          workspaceId: WorkspaceId.make(deleted.workspace_id),
        }
      })

      const restorePage = Effect.fn("DrizzleServerRepo.restorePage")(function* (id: PageId) {
        const now = new Date()

        const restored = yield* tryStorage("restorePage", () =>
          db
            .update(pages)
            .set({ deleted_at: null, updated_at: now })
            .where(eq(pages.id, id))
            .returning(pageMetaColumns)
            .get(),
        )

        if (!restored) {
          return yield* new PageNotFoundError({ pageId: id })
        }

        return toPageMeta(restored)
      })

      const createFolder = Effect.fn("DrizzleServerRepo.createFolder")(function* (
        input: CreateFolderInput,
      ) {
        const id = input.id ?? FolderId.make(crypto.randomUUID())
        const now = new Date()

        const inserted = yield* tryStorage("createFolder", () =>
          db.transaction((tx) => {
            const existingById = tx
              .select()
              .from(folders)
              .where(eq(folders.id, id))
              .limit(1)
              .get()

            if (existingById && existingById.deleted_at === null) {
              return existingById
            }

            const latest =
              input.sortOrder === undefined
                ? tx
                    .select({ sort_order: folders.sort_order })
                    .from(folders)
                    .where(
                      and(eq(folders.workspace_id, input.workspaceId), isNull(folders.deleted_at)),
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

            return tx
              .insert(folders)
              .values({ id, ...rowValues })
              .onConflictDoUpdate({ target: folders.id, set: rowValues })
              .returning()
              .get()
          }),
        )

        if (!inserted) {
          return yield* new WorkspaceStorageError({
            operation: "createFolder",
            cause: new Error("Failed to insert folder row"),
          })
        }

        return toFolderRecord(inserted)
      })

      const updateFolder = Effect.fn("DrizzleServerRepo.updateFolder")(function* (
        id: FolderId,
        input: UpdateFolderInput,
      ) {
        return yield* Effect.flatten(
          tryStorage("updateFolder", () =>
            db.transaction((tx) => {
              const current = tx
                .select()
                .from(folders)
                .where(and(eq(folders.id, id), isNull(folders.deleted_at)))
                .limit(1)
                .get()

              if (!current) {
                return Effect.fail(new FolderNotFoundError({ folderId: id }))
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
                      .map(toFolderRecord)
                  : []

              if (
                requestedParentId !== undefined &&
                requestedParentId !== null &&
                !workspaceFolders.some((folder) => folder.id === requestedParentId)
              ) {
                return Effect.fail(new FolderNotFoundError({ folderId: requestedParentId }))
              }

              // Reject cyclic reparenting (self or descendant) by keeping the folder's current parent.
              const nextParentId =
                requestedParentId === undefined
                  ? currentParentId
                  : requestedParentId === null ||
                      canMoveFolderInto(workspaceFolders, id, requestedParentId)
                    ? requestedParentId
                    : currentParentId

              const updated = tx
                .update(folders)
                .set({
                  updated_at: new Date(),
                  parent_id: nextParentId,
                  ...(input.name !== undefined && { name: input.name }),
                  ...(input.isOpen !== undefined && { is_open: input.isOpen }),
                  ...(input.sortOrder !== undefined && { sort_order: input.sortOrder }),
                })
                .where(and(eq(folders.id, id), isNull(folders.deleted_at)))
                .returning()
                .get()

              if (!updated) {
                return Effect.fail(new FolderNotFoundError({ folderId: id }))
              }

              return Effect.succeed(toFolderRecord(updated))
            }),
          ),
        )
      })

      const deleteFolder = Effect.fn("DrizzleServerRepo.deleteFolder")(function* (id: FolderId) {
        const now = new Date()

        const deleted = yield* tryStorage("deleteFolder", () =>
          db.transaction((tx) => {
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
              .where(and(eq(folders.parent_id, id), isNull(folders.deleted_at)))
              .run()

            tx.update(pages)
              .set({ folder_id: nextParentId, updated_at: now })
              .where(and(eq(pages.folder_id, id), isNull(pages.deleted_at)))
              .run()

            return {
              id: row.id,
              deletedAt: (row.deleted_at ?? now).toISOString(),
              workspaceId: WorkspaceId.make(row.workspace_id),
            }
          }),
        )

        if (deleted === null) {
          return yield* new FolderNotFoundError({ folderId: id })
        }

        return deleted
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

function toPageMeta(row: PageMetaRow): PageMeta {
  return PageMeta.make({
    id: PageId.make(row.id),
    workspaceId: WorkspaceId.make(row.workspace_id),
    folderId: row.folder_id ? FolderId.make(row.folder_id) : null,
    kind: row.kind,
    title: row.title,
    sortOrder: row.sort_order,
    draftVersion: row.draft_version,
    updatedAt: row.updated_at.toISOString(),
  })
}

function toPageRecord(row: typeof pages.$inferSelect): PageRecord {
  return PageRecord.make({
    ...toPageMeta(row),
    draftDoc: row.draft_doc,
    plainText: row.plain_text,
  })
}

function toFolderRecord(row: typeof folders.$inferSelect): FolderRecord {
  return FolderRecord.make({
    id: FolderId.make(row.id),
    workspaceId: WorkspaceId.make(row.workspace_id),
    parentId: row.parent_id ? FolderId.make(row.parent_id) : null,
    name: Schema.NonEmptyString.make(row.name),
    sortOrder: row.sort_order,
    isOpen: row.is_open,
    updatedAt: row.updated_at.toISOString(),
  })
}
