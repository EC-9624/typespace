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
} from "@typespace/shared/api/contracts"
import { PageNotFoundError, WorkspaceStorageError } from "@typespace/shared/domain/workspace"
import { type TypespaceDb } from "../db/client.ts"
import { pages } from "../db/schema.ts"
import {
  SaveOutcome,
  normalizePageCreation,
  resolveSaveOutcome,
  tryStorage,
} from "./repo-helpers.ts"

export const pageMetaColumns = {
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

export function toPageMeta(row: PageMetaRow): PageMeta {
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

export function createDrizzlePagesRepo(db: TypespaceDb) {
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

  const createPage = Effect.fn("DrizzleServerRepo.createPage")(function* (input: CreatePageInput) {
    const normalized = normalizePageCreation(input)
    const now = new Date()

    const inserted = yield* tryStorage("createPage", () =>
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
          kind: normalized.kind,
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
    const outcome = yield* tryStorage("savePage", () =>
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
        const nextFolderId = input.folderId !== undefined ? input.folderId : current.folder_id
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
          return SaveOutcome.NotFound()
        }

        return SaveOutcome.Saved({
          result: {
            id,
            draftVersion: updated.draft_version,
            updatedAt: updated.updated_at.toISOString(),
            workspaceId: WorkspaceId.make(updated.workspace_id),
          },
        })
      }),
    )

    return yield* resolveSaveOutcome(id, input.expectedVersion, outcome)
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
    ...toPageMeta(row),
    draftDoc: row.draft_doc,
    plainText: row.plain_text,
  })
}
