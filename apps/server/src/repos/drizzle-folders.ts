import { and, asc, desc, eq, isNull } from "drizzle-orm"
import { Effect, Schema } from "effect"
import { FolderId, WorkspaceId } from "@typespace/shared/domain/document"
import {
  type CreateFolderInput,
  FolderRecord,
  type UpdateFolderInput,
  WorkspaceTree,
} from "@typespace/shared/api/contracts"
import { FolderNotFoundError, WorkspaceStorageError } from "@typespace/shared/domain/workspace"
import { type TypespaceDb } from "../db/client.ts"
import { folders, pages } from "../db/schema.ts"
import { pageMetaColumns, toPageMeta } from "./drizzle-pages.ts"
import {
  FolderParentDecision,
  FolderUpdateOutcome,
  resolveFolderParentMove,
  resolveFolderUpdateOutcome,
  tryStorage,
} from "./repo-helpers.ts"

export function createDrizzleFoldersRepo(db: TypespaceDb) {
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

        const latest = tx
          .select({ sort_order: folders.sort_order })
          .from(folders)
          .where(and(eq(folders.workspace_id, input.workspaceId), isNull(folders.deleted_at)))
          .orderBy(desc(folders.sort_order))
          .limit(1)
          .get()

        const sortOrder = latest ? latest.sort_order + 1 : 0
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

        const resolvedParentId = parentExists ? requestedParentId : null

        const rowValues = {
          workspace_id: input.workspaceId,
          parent_id: resolvedParentId,
          name: input.name,
          sort_order: sortOrder,
          is_open: true,
          deleted_at: null,
          updated_at: now,
        }

        if (existingById) {
          return tx
            .update(folders)
            .set(rowValues)
            .where(eq(folders.id, id))
            .returning()
            .get()
        }

        return tx
          .insert(folders)
          .values({ id, ...rowValues })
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
    const outcome = yield* tryStorage("updateFolder", () =>
      db.transaction((tx) => {
        const current = tx
          .select()
          .from(folders)
          .where(and(eq(folders.id, id), isNull(folders.deleted_at)))
          .limit(1)
          .get()

        if (!current) {
          return FolderUpdateOutcome.NotFound({ folderId: id })
        }

        const currentParentId = current.parent_id ? FolderId.make(current.parent_id) : null

        const workspaceFolders =
          input.parentId !== undefined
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

        const parentDecision = resolveFolderParentMove(
          workspaceFolders,
          id,
          currentParentId,
          input.parentId,
        )

        return FolderParentDecision.$match(parentDecision, {
          MissingParent: (missing) => FolderUpdateOutcome.NotFound({ folderId: missing.folderId }),
          Apply: (decision) => {
            const updated = tx
              .update(folders)
              .set({
                updated_at: new Date(),
                parent_id: decision.parentId,
                ...(input.name !== undefined && { name: input.name }),
                ...(input.isOpen !== undefined && { is_open: input.isOpen }),
                ...(input.sortOrder !== undefined && { sort_order: input.sortOrder }),
              })
              .where(and(eq(folders.id, id), isNull(folders.deleted_at)))
              .returning()
              .get()

            if (!updated) {
              return FolderUpdateOutcome.NotFound({ folderId: id })
            }

            return FolderUpdateOutcome.Updated({ record: toFolderRecord(updated) })
          },
        })
      }),
    )

    return yield* resolveFolderUpdateOutcome(outcome)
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

  return {
    getWorkspaceTree,
    createFolder,
    updateFolder,
    deleteFolder,
  }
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
