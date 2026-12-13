import { Data, Effect } from "effect"
import {
  type Folder,
  type FolderId,
  PageId,
  TypespaceDoc,
  defaultEmptyDoc,
  extractPlainText,
} from "@typespace/shared/domain/document"
import { defaultFileKind } from "@typespace/shared/domain/file-kinds"
import { canMoveFolderInto } from "@typespace/shared/domain/filesystem"
import {
  type CreatePageInput,
  type FolderRecord,
  PageMeta,
  type PageRecord,
} from "@typespace/shared/api/contracts"
import {
  FolderNotFoundError,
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

export type FolderParentDecision = Data.TaggedEnum<{
  Apply: { readonly parentId: FolderId | null }
  MissingParent: { readonly folderId: FolderId }
}>

export const FolderParentDecision = Data.taggedEnum<FolderParentDecision>()

export type FolderUpdateOutcome = Data.TaggedEnum<{
  Updated: { readonly record: FolderRecord }
  NotFound: { readonly folderId: FolderId }
}>

export const FolderUpdateOutcome = Data.taggedEnum<FolderUpdateOutcome>()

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

export function resolveFolderParentMove(
  workspaceFolders: ReadonlyArray<Folder>,
  folderId: FolderId,
  currentParentId: FolderId | null,
  requestedParentId: FolderId | null | undefined,
): FolderParentDecision {
  if (requestedParentId === undefined) {
    return FolderParentDecision.Apply({ parentId: currentParentId })
  }

  if (
    requestedParentId !== null &&
    !workspaceFolders.some((folder) => folder.id === requestedParentId)
  ) {
    return FolderParentDecision.MissingParent({ folderId: requestedParentId })
  }

  // Reject cyclic reparenting (self or descendant) by keeping the folder's current parent.
  if (!canMoveFolderInto(workspaceFolders, folderId, requestedParentId)) {
    return FolderParentDecision.Apply({ parentId: currentParentId })
  }

  return FolderParentDecision.Apply({ parentId: requestedParentId })
}

export function resolveFolderUpdateOutcome(
  outcome: FolderUpdateOutcome,
): Effect.Effect<FolderRecord, FolderNotFoundError> {
  return FolderUpdateOutcome.$match(outcome, {
    Updated: (updated) => Effect.succeed(updated.record),
    NotFound: (missing) => Effect.fail(new FolderNotFoundError({ folderId: missing.folderId })),
  })
}

export function normalizePageCreation(input: CreatePageInput) {
  const id = input.id ?? PageId.make(crypto.randomUUID())
  const kind = input.kind ?? defaultFileKind
  const title = input.title ?? ""
  const doc = input.draftDoc ?? defaultEmptyDoc()
  const plainText = extractPlainText(doc)

  return {
    id,
    kind,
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
    kind: record.kind,
    title: record.title,
    sortOrder: record.sortOrder,
    draftVersion: record.draftVersion,
    updatedAt: record.updatedAt,
  })
}
