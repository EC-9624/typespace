import { and, desc, eq, isNull } from "drizzle-orm"

import { Effect } from "effect"

import {
  FolderId,
  PageId,
  WorkspaceId,
  extractPlainText,
} from "@typespace/shared/domain/document"

import {
  type CreatePageInput,
  PageMeta,
  PageRecord,
  type SavePageInput,
  SavePageResult,
  SoftDeleteResult,
} from "@typespace/shared/api/contracts"

import { PageNotFoundError, VersionConflictError } from "@typespace/shared/domain/workspace"

import { type TypespaceDb } from "../db/client.ts"

import { pages } from "../db/schema.ts"

import {
  SaveOutcome,
  normalizePageCreation,
  toStorageError,
} from "./repo-helpers.ts"

export const pageMetaColumns = {
  id: pages.id,
  workspace_id: pages.workspace_id,
  folder_id: pages.folder_id,
  title: pages.title,
  sort_order: pages.sort_order,
  draft_version: pages.draft_version,
  updated_at: pages.updated_at,
}

interface PageMetaRow {
  readonly id: string
  readonly workspace_id: string
  readonly folder_id: string | null
  readonly title: string
  readonly sort_order: number
  readonly draft_version: number
  readonly updated_at: Date
}

export function toPageMeta(row: PageMetaRow): PageMeta {
  return PageMeta.make({
    id: PageId.make(row.id),
    workspaceId: WorkspaceId.make(row.workspace_id),
    folderId: row.folder_id ? FolderId.make(row.folder_id) : null,
    title: row.title,
    sortOrder: row.sort_order,
    draftVersion: row.draft_version,
    updatedAt: row.updated_at.toISOString(),
  })
}

export function createDrizzlePagesRepo(db: TypespaceDb) {
  const getPage = Effect.fn("DrizzleServerRepo.getPage")(function* (id: PageId) {
    const row = yield* Effect.try({
      try: () =>
        db
          .select()
          .from(pages)
          .where(and(eq(pages.id, id), isNull(pages.deleted_at)))
          .limit(1)
          .get(),
      catch: (cause) => toStorageError("getPage", cause),
    })

    if (!row) {
      return yield* new PageNotFoundError({ pageId: id })
    }

    return toPageRecord(row)
  })

  const createPage = Effect.fn("DrizzleServerRepo.createPage")(function* (input: CreatePageInput) {
    const normalized = normalizePageCreation(input)
    const now = new Date()

    const inserted = yield* Effect.try({
      try: () =>
        db.transaction((tx) => {
          const existingById = tx
            .select()
            .from(pages)
            .where(eq(pages.id, normalized.id))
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
                  .where(and(eq(pages.workspace_id, input.workspaceId), isNull(pages.deleted_at)))
                  .orderBy(desc(pages.sort_order))
                  .limit(1)
                  .get()
              : undefined

          const sortOrder = input.sortOrder ?? (latest ? latest.sort_order + 1 : 0)

          const rowValues = {
            workspace_id: input.workspaceId,
            folder_id: input.folderId,
            title: normalized.title,
            sort_order: sortOrder,
            draft_doc: normalized.doc,
            draft_version: 1,
            plain_text: normalized.plainText,
            updated_at: now,
            deleted_at: null,
          }

          if (existingById) {
            return tx
              .update(pages)
              .set(rowValues)
              .where(eq(pages.id, normalized.id))
              .returning()
              .get()
          }

          return tx
            .insert(pages)
            .values({ id: normalized.id, ...rowValues })
            .returning()
            .get()
        }),
      catch: (cause) => toStorageError("createPage", cause),
    })

    if (!inserted) {
      return yield* toStorageError("createPage", new Error("Failed to insert page row"))
    }

    return toPageRecord(inserted)
  })

  const savePage = Effect.fn("DrizzleServerRepo.savePage")(function* (
    id: PageId,
    input: SavePageInput,
  ) {
    const outcome = yield* Effect.try({
      try: () =>
        db.transaction((tx) => {
          const current = tx
            .select()
            .from(pages)
            .where(and(eq(pages.id, id), isNull(pages.deleted_at)))
            .limit(1)
            .get()

          if (!current) {
            return SaveOutcome.NotFound()
          }

          if (current.draft_version !== input.expectedVersion) {
            return SaveOutcome.Conflict({
              serverVersion: current.draft_version,
              serverDoc: current.draft_doc,
            })
          }

          const nextVersion = input.expectedVersion + 1

          const nextFolderId =
            input.folderId !== undefined
              ? input.folderId
              : current.folder_id
                ? FolderId.make(current.folder_id)
                : null

          const nextTitle = input.title ?? current.title
          const nextSortOrder = input.sortOrder ?? current.sort_order
          const nextDoc = input.draftDoc ?? current.draft_doc
          const plainText = extractPlainText(nextDoc)
          const now = new Date()

          const updated = tx
            .update(pages)
            .set({
              folder_id: nextFolderId,
              title: nextTitle,
              sort_order: nextSortOrder,
              draft_doc: nextDoc,
              draft_version: nextVersion,
              plain_text: plainText,
              updated_at: now,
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
            const latest = tx
              .select()
              .from(pages)
              .where(and(eq(pages.id, id), isNull(pages.deleted_at)))
              .limit(1)
              .get()

            if (!latest) {
              return SaveOutcome.NotFound()
            }

            return SaveOutcome.Conflict({
              serverVersion: latest.draft_version,
              serverDoc: latest.draft_doc,
            })
          }

          return SaveOutcome.Saved({
            result: {
              ...SavePageResult.make({
                id,
                draftVersion: updated.draft_version,
                updatedAt: updated.updated_at.toISOString(),
              }),
              workspaceId: WorkspaceId.make(updated.workspace_id),
            },
          })
        }),
      catch: (cause) => toStorageError("savePage", cause),
    })

    return yield* SaveOutcome.$match(outcome, {
      Saved: (saved) => Effect.succeed(saved.result),
      NotFound: () => Effect.fail(new PageNotFoundError({ pageId: id })),
      Conflict: (conflict) =>
        Effect.fail(
          new VersionConflictError({
            pageId: id,
            expectedVersion: input.expectedVersion,
            serverVersion: conflict.serverVersion,
            serverDoc: conflict.serverDoc,
          }),
        ),
    })
  })

  const softDeletePage = Effect.fn("DrizzleServerRepo.softDeletePage")(function* (id: PageId) {
    const now = new Date()

    const deleted = yield* Effect.try({
      try: () =>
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
      catch: (cause) => toStorageError("softDeletePage", cause),
    })

    if (!deleted) {
      return yield* new PageNotFoundError({ pageId: id })
    }

    return {
      ...SoftDeleteResult.make({
        id: deleted.id,
        deletedAt: (deleted.deleted_at ?? now).toISOString(),
      }),
      workspaceId: WorkspaceId.make(deleted.workspace_id),
    }
  })

  const restorePage = Effect.fn("DrizzleServerRepo.restorePage")(function* (id: PageId) {
    const now = new Date()

    const restored = yield* Effect.try({
      try: () =>
        db
          .update(pages)
          .set({ deleted_at: null, updated_at: now })
          .where(eq(pages.id, id))
          .returning(pageMetaColumns)
          .get(),
      catch: (cause) => toStorageError("restorePage", cause),
    })

    if (!restored) {
      return yield* new PageNotFoundError({ pageId: id })
    }

    return toPageMeta(restored)
  })

  return {
    getPage,
    createPage,
    savePage,
    softDeletePage,
    restorePage,
  }
}

function toPageRecord(row: typeof pages.$inferSelect): PageRecord {
  return PageRecord.make({
    id: PageId.make(row.id),
    workspaceId: WorkspaceId.make(row.workspace_id),
    folderId: row.folder_id ? FolderId.make(row.folder_id) : null,
    title: row.title,
    sortOrder: row.sort_order,
    draftVersion: row.draft_version,
    updatedAt: row.updated_at.toISOString(),
    draftDoc: row.draft_doc,
    plainText: row.plain_text,
  })
}
