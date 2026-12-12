import { Data, Effect } from "effect"
import {
  PageId,
  TypespaceDoc,
  defaultEmptyDoc,
  extractPlainText,
} from "@typespace/shared/domain/document"
import {
  type CreatePageInput,
  PageMeta,
  type PageRecord,
} from "@typespace/shared/api/contracts"
import {
  PageNotFoundError,
  VersionConflictError,
  WorkspaceStorageError,
} from "@typespace/shared/domain/workspace"
import type { RepoSavePageResult } from "../services.ts"

export type SaveOutcome = Data.TaggedEnum<{
  Saved: { readonly result: RepoSavePageResult }
  NotFound: {}
  Conflict: { readonly serverVersion: number; readonly serverDoc: TypespaceDoc }
}>

export const SaveOutcome = Data.taggedEnum<SaveOutcome>()

export function tryStorage<A>(
  operation: string,
  fn: () => A,
): Effect.Effect<A, WorkspaceStorageError> {
  return Effect.try({
    try: fn,
    catch: (cause) => new WorkspaceStorageError({ operation, cause }),
  })
}

export function resolveSaveOutcome(
  id: PageId,
  expectedVersion: number,
  outcome: SaveOutcome,
): Effect.Effect<RepoSavePageResult, PageNotFoundError | VersionConflictError> {
  return SaveOutcome.$match(outcome, {
    Saved: (saved) => Effect.succeed(saved.result),
    NotFound: () => Effect.fail(new PageNotFoundError({ pageId: id })),
    Conflict: (conflict) =>
      Effect.fail(
        new VersionConflictError({
          pageId: id,
          expectedVersion,
          serverVersion: conflict.serverVersion,
          serverDoc: conflict.serverDoc,
        }),
      ),
  })
}

export function normalizePageCreation(input: CreatePageInput) {
  const id = input.id ?? PageId.make(crypto.randomUUID())
  const title = input.title ?? ""
  const doc = input.draftDoc ?? defaultEmptyDoc()
  const plainText = extractPlainText(doc)

  return {
    id,
    title,
    doc,
    plainText,
  }
}

export function pageRecordToMeta(record: PageRecord): PageMeta {
  return PageMeta.make({
    id: record.id,
    workspaceId: record.workspaceId,
    folderId: record.folderId,
    title: record.title,
    sortOrder: record.sortOrder,
    draftVersion: record.draftVersion,
    updatedAt: record.updatedAt,
  })
}
