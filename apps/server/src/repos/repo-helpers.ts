import { Data } from "effect"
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
import { WorkspaceStorageError } from "@typespace/shared/domain/workspace"
import type { RepoSavePageResult } from "../services.ts"

export type SaveOutcome = Data.TaggedEnum<{
  Saved: { readonly result: RepoSavePageResult }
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
