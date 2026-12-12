import { and, asc, desc, eq, isNull } from "drizzle-orm"

import { Effect, Option, Schema } from "effect"

import { FolderId, WorkspaceId } from "@typespace/shared/domain/document"

import {
  type CreateFolderInput,
  FolderRecord,
  SoftDeleteResult,
  type UpdateFolderInput,
  WorkspaceTree,
} from "@typespace/shared/api/contracts"

import { FolderNotFoundError } from "@typespace/shared/domain/workspace"

import { type TypespaceDb } from "../db/client.ts"

import { folders, pages } from "../db/schema.ts"

import { type RepoSoftDeleteResult } from "../services.ts"

import { pageMetaColumns, toPageMeta } from "./drizzle-pages.ts"

import { toStorageError } from "./repo-helpers.ts"

interface FolderUpdatePatch {
  name?: string
  is_open?: boolean
  sort_order?: number
  updated_at: Date
}

export function createDrizzleFoldersRepo(db: TypespaceDb) {
  const getWorkspaceTree = Effect.fn("DrizzleServerRepo.getWorkspaceTree")(function* (
    workspaceId: WorkspaceId,
  ) {
    const result = yield* Effect.try({
      try: () => {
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
      },
      catch: (cause) => toStorageError("getWorkspaceTree", cause),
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

    const inserted = yield* Effect.try({
      try: () =>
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

          if (existingById) {
            return tx
              .update(folders)
              .set({
                workspace_id: input.workspaceId,
                parent_id: input.parentId ?? null,
                name: input.name,
                sort_order: sortOrder,
                is_open: true,
                deleted_at: null,
                updated_at: now,
              })
              .where(eq(folders.id, id))
              .returning()
              .get()
          }

          return tx
            .insert(folders)
            .values({
              id,
              workspace_id: input.workspaceId,
              parent_id: input.parentId ?? null,
              name: input.name,
              sort_order: sortOrder,
              is_open: true,
              deleted_at: null,
              updated_at: now,
            })
            .returning()
            .get()
        }),
      catch: (cause) => toStorageError("createFolder", cause),
    })

    if (!inserted) {
      return yield* toStorageError("createFolder", new Error("Failed to insert folder row"))
    }

    return toFolderRecord(inserted)
  })

  const updateFolder = Effect.fn("DrizzleServerRepo.updateFolder")(function* (
    id: FolderId,
    input: UpdateFolderInput,
  ) {
    const patch: FolderUpdatePatch = { updated_at: new Date() }

    if (input.name !== undefined) {
      patch.name = input.name
    }

    if (input.isOpen !== undefined) {
      patch.is_open = input.isOpen
    }

    if (input.sortOrder !== undefined) {
      patch.sort_order = input.sortOrder
    }

    const updated = yield* Effect.try({
      try: () =>
        db
          .update(folders)
          .set(patch)
          .where(and(eq(folders.id, id), isNull(folders.deleted_at)))
          .returning()
          .get(),
      catch: (cause) => toStorageError("updateFolder", cause),
    })

    if (!updated) {
      return yield* new FolderNotFoundError({ folderId: id })
    }

    return toFolderRecord(updated)
  })

  const deleteFolder = Effect.fn("DrizzleServerRepo.deleteFolder")(function* (id: FolderId) {
    const now = new Date()

    const deletedOption = yield* Effect.try({
      try: () =>
        db.transaction((tx) => {
          const deleted = tx
            .update(folders)
            .set({ deleted_at: now, updated_at: now })
            .where(and(eq(folders.id, id), isNull(folders.deleted_at)))
            .returning({
              id: folders.id,
              workspace_id: folders.workspace_id,
              deleted_at: folders.deleted_at,
            })
            .get()

          if (!deleted) {
            return Option.none<RepoSoftDeleteResult>()
          }

          tx.update(pages)
            .set({ folder_id: null, updated_at: now })
            .where(and(eq(pages.folder_id, id), isNull(pages.deleted_at)))
            .run()

          return Option.some({
            ...SoftDeleteResult.make({
              id: deleted.id,
              deletedAt: (deleted.deleted_at ?? now).toISOString(),
            }),
            workspaceId: WorkspaceId.make(deleted.workspace_id),
          })
        }),
      catch: (cause) => toStorageError("deleteFolder", cause),
    })

    if (Option.isNone(deletedOption)) {
      return yield* new FolderNotFoundError({ folderId: id })
    }

    return deletedOption.value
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
