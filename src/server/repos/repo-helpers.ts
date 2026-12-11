import { Data } from "effect"
import {
  PageId,
  TypespaceDoc,
  defaultEmptyDoc,
  extractPlainText,
} from "../../shared/domain/document.ts"
import {
  type CreatePageInput,
  PageMeta,
  type PageRecord,
  type SavePageResult,
} from "../../shared/api/contracts.ts"
import { WorkspaceStorageError } from "../../shared/domain/workspace.ts"

export type SaveOutcome = Data.TaggedEnum<{
  Saved: { readonly result: SavePageResult }
  NotFound: {}
  Conflict: { readonly serverVersion: number; readonly serverDoc: TypespaceDoc }
}>

export const SaveOutcome = Data.taggedEnum<SaveOutcome>()

export function toStorageError(operation: string, cause: unknown): WorkspaceStorageError {
  return new WorkspaceStorageError({ operation, cause })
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
