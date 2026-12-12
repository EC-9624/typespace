import { Schema } from "effect"
import { FolderId, PageId, TypespaceDoc, WorkspaceId } from "../domain/document.ts"

export const PageMeta = Schema.Struct({
  id: PageId,
  workspaceId: WorkspaceId,
  folderId: Schema.NullOr(FolderId),
  title: Schema.String,
  sortOrder: Schema.Finite,
  draftVersion: Schema.Finite,
  updatedAt: Schema.String,
})

export interface PageMeta extends Schema.Schema.Type<typeof PageMeta> {}

export const PageRecord = Schema.Struct({
  id: PageId,
  workspaceId: WorkspaceId,
  folderId: Schema.NullOr(FolderId),
  title: Schema.String,
  sortOrder: Schema.Finite,
  draftVersion: Schema.Finite,
  updatedAt: Schema.String,
  draftDoc: TypespaceDoc,
  plainText: Schema.String,
})

export interface PageRecord extends Schema.Schema.Type<typeof PageRecord> {}

export const FolderRecord = Schema.Struct({
  id: FolderId,
  workspaceId: WorkspaceId,
  parentId: Schema.NullOr(FolderId),
  name: Schema.NonEmptyString,
  sortOrder: Schema.Finite,
  isOpen: Schema.Boolean,
  updatedAt: Schema.String,
})

export interface FolderRecord extends Schema.Schema.Type<typeof FolderRecord> {}

export const WorkspaceTree = Schema.Struct({
  folders: Schema.Array(FolderRecord),
  pages: Schema.Array(PageMeta),
})

export interface WorkspaceTree extends Schema.Schema.Type<typeof WorkspaceTree> {}

export const CreatePageInput = Schema.Struct({
  id: Schema.optionalKey(PageId),
  workspaceId: WorkspaceId,
  folderId: Schema.NullOr(FolderId),
  title: Schema.optionalKey(Schema.String),
  sortOrder: Schema.optionalKey(Schema.Finite),
  draftDoc: Schema.optionalKey(TypespaceDoc),
})

export interface CreatePageInput extends Schema.Schema.Type<typeof CreatePageInput> {}

export const SavePageInput = Schema.Struct({
  expectedVersion: Schema.Finite,
  folderId: Schema.optionalKey(Schema.NullOr(FolderId)),
  title: Schema.optionalKey(Schema.String),
  sortOrder: Schema.optionalKey(Schema.Finite),
  draftDoc: Schema.optionalKey(TypespaceDoc),
})

export interface SavePageInput extends Schema.Schema.Type<typeof SavePageInput> {}

export const SavePageResult = Schema.Struct({
  id: PageId,
  draftVersion: Schema.Finite,
  updatedAt: Schema.String,
})

export interface SavePageResult extends Schema.Schema.Type<typeof SavePageResult> {}

export const SoftDeleteResult = Schema.Struct({
  id: Schema.String,
  deletedAt: Schema.String,
})

export interface SoftDeleteResult extends Schema.Schema.Type<typeof SoftDeleteResult> {}

export const CreateFolderInput = Schema.Struct({
  id: Schema.optionalKey(FolderId),
  workspaceId: WorkspaceId,
  name: Schema.NonEmptyString,
  parentId: Schema.optionalKey(Schema.NullOr(FolderId)),
})

export interface CreateFolderInput extends Schema.Schema.Type<typeof CreateFolderInput> {}

export const UpdateFolderInput = Schema.Struct({
  name: Schema.optionalKey(Schema.NonEmptyString),
  isOpen: Schema.optionalKey(Schema.Boolean),
  sortOrder: Schema.optionalKey(Schema.Finite),
})

export interface UpdateFolderInput extends Schema.Schema.Type<typeof UpdateFolderInput> {}

export const MAX_MEDIA_BYTE_SIZE = 10 * 1024 * 1024

export const AllowedMediaMime = Schema.Literals([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/gif",
])

export type AllowedMediaMime = typeof AllowedMediaMime.Type

const MediaAssetStatus = Schema.Literals(["pending", "ready", "orphaned"])

export const PresignMediaInput = Schema.Struct({
  workspaceId: WorkspaceId,
  pageId: Schema.optionalKey(Schema.NullOr(PageId)),
  mimeType: Schema.String,
  byteSize: Schema.Finite,
  width: Schema.optionalKey(Schema.Finite),
  height: Schema.optionalKey(Schema.Finite),
})

export interface PresignMediaInput extends Schema.Schema.Type<typeof PresignMediaInput> {}

export const PresignMediaResult = Schema.Struct({
  assetId: Schema.String,
  storageKey: Schema.String,
  uploadUrl: Schema.String,
  publicUrl: Schema.String,
})

export interface PresignMediaResult extends Schema.Schema.Type<typeof PresignMediaResult> {}

export const MediaAssetRecord = Schema.Struct({
  id: Schema.String,
  workspaceId: WorkspaceId,
  pageId: Schema.NullOr(PageId),
  storageKey: Schema.String,
  publicUrl: Schema.String,
  mimeType: AllowedMediaMime,
  byteSize: Schema.Finite,
  width: Schema.NullOr(Schema.Finite),
  height: Schema.NullOr(Schema.Finite),
  status: MediaAssetStatus,
  createdAt: Schema.String,
})

export interface MediaAssetRecord extends Schema.Schema.Type<typeof MediaAssetRecord> {}

export const CLIENT_ID_HEADER = "x-typespace-client-id"

export const WorkspaceChangeType = Schema.Literals([
  "page_created",
  "page_saved",
  "page_deleted",
  "page_restored",
  "folder_created",
  "folder_updated",
  "folder_deleted",
])

export type WorkspaceChangeType = typeof WorkspaceChangeType.Type

export const WorkspaceChangeEvent = Schema.Struct({
  type: WorkspaceChangeType,
  workspaceId: WorkspaceId,
  entityId: Schema.String,
  version: Schema.NullOr(Schema.Finite),
  clientId: Schema.NullOr(Schema.String),
  timestamp: Schema.String,
})

export interface WorkspaceChangeEvent extends Schema.Schema.Type<typeof WorkspaceChangeEvent> {}
