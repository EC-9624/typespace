import { Schema } from "effect"
import {
  FileKind,
  Folder,
  FolderId,
  PageId,
  TypespaceDoc,
  WorkspaceId,
} from "../domain/document.ts"

const VersionNumber = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
const PositiveInt = Schema.Int.check(Schema.isGreaterThan(0))

export const PageMeta = Schema.Struct({
  id: PageId,
  workspaceId: WorkspaceId,
  folderId: Schema.NullOr(FolderId),
  kind: FileKind,
  title: Schema.String,
  sortOrder: Schema.Int,
  draftVersion: VersionNumber,
  updatedAt: Schema.String,
}).annotate({ identifier: "PageMeta" })

export interface PageMeta extends Schema.Schema.Type<typeof PageMeta> {}

export const PageRecord = Schema.Struct({
  ...PageMeta.fields,
  draftDoc: TypespaceDoc,
  plainText: Schema.String,
}).annotate({ identifier: "PageRecord" })

export interface PageRecord extends Schema.Schema.Type<typeof PageRecord> {}

export const FolderRecord = Schema.Struct({
  ...Folder.fields,
  workspaceId: WorkspaceId,
  sortOrder: Schema.Int,
  updatedAt: Schema.String,
}).annotate({ identifier: "FolderRecord" })

export interface FolderRecord extends Schema.Schema.Type<typeof FolderRecord> {}

export const WorkspaceTree = Schema.Struct({
  folders: Schema.Array(FolderRecord),
  pages: Schema.Array(PageMeta),
}).annotate({ identifier: "WorkspaceTree" })

export interface WorkspaceTree extends Schema.Schema.Type<typeof WorkspaceTree> {}

export const CreatePageInput = Schema.Struct({
  id: Schema.optionalKey(PageId),
  workspaceId: WorkspaceId,
  folderId: Schema.NullOr(FolderId),
  kind: Schema.optionalKey(FileKind),
  title: Schema.optionalKey(Schema.String),
  sortOrder: Schema.optionalKey(Schema.Int),
  draftDoc: Schema.optionalKey(TypespaceDoc),
}).annotate({ identifier: "CreatePageInput" })

export interface CreatePageInput extends Schema.Schema.Type<typeof CreatePageInput> {}

export const SavePageInput = Schema.Struct({
  expectedVersion: VersionNumber,
  folderId: Schema.optionalKey(Schema.NullOr(FolderId)),
  title: Schema.optionalKey(Schema.String),
  sortOrder: Schema.optionalKey(Schema.Int),
  draftDoc: Schema.optionalKey(TypespaceDoc),
}).annotate({ identifier: "SavePageInput" })

export interface SavePageInput extends Schema.Schema.Type<typeof SavePageInput> {}

export const SavePageResult = Schema.Struct({
  id: PageId,
  draftVersion: VersionNumber,
  updatedAt: Schema.String,
}).annotate({ identifier: "SavePageResult" })

export interface SavePageResult extends Schema.Schema.Type<typeof SavePageResult> {}

export const SoftDeleteResult = Schema.Struct({
  id: Schema.String,
  deletedAt: Schema.String,
}).annotate({ identifier: "SoftDeleteResult" })

export interface SoftDeleteResult extends Schema.Schema.Type<typeof SoftDeleteResult> {}

export const CreateFolderInput = Schema.Struct({
  id: Schema.optionalKey(FolderId),
  workspaceId: WorkspaceId,
  name: Folder.fields.name,
  parentId: Schema.optionalKey(Schema.NullOr(FolderId)),
  isOpen: Schema.optionalKey(Schema.Boolean),
  sortOrder: Schema.optionalKey(Schema.Int),
}).annotate({ identifier: "CreateFolderInput" })

export interface CreateFolderInput extends Schema.Schema.Type<typeof CreateFolderInput> {}

export const UpdateFolderInput = Schema.Struct({
  name: Schema.optionalKey(Folder.fields.name),
  parentId: Schema.optionalKey(Schema.NullOr(FolderId)),
  isOpen: Schema.optionalKey(Schema.Boolean),
  sortOrder: Schema.optionalKey(Schema.Int),
}).annotate({ identifier: "UpdateFolderInput" })

export interface UpdateFolderInput extends Schema.Schema.Type<typeof UpdateFolderInput> {}

export const MAX_MEDIA_BYTE_SIZE = 10 * 1024 * 1024

export const AllowedMediaMime = Schema.Literals([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/gif",
]).annotate({ identifier: "AllowedMediaMime" })

export type AllowedMediaMime = typeof AllowedMediaMime.Type

const MediaAssetStatus = Schema.Literals(["pending", "ready", "orphaned"])

export const PresignMediaInput = Schema.Struct({
  workspaceId: WorkspaceId,
  pageId: Schema.optionalKey(Schema.NullOr(PageId)),
  mimeType: Schema.String,
  byteSize: Schema.Finite,
  width: Schema.optionalKey(PositiveInt),
  height: Schema.optionalKey(PositiveInt),
}).annotate({ identifier: "PresignMediaInput" })

export interface PresignMediaInput extends Schema.Schema.Type<typeof PresignMediaInput> {}

export const PresignMediaResult = Schema.Struct({
  assetId: Schema.String,
  storageKey: Schema.String,
  uploadUrl: Schema.String,
  publicUrl: Schema.String,
}).annotate({ identifier: "PresignMediaResult" })

export interface PresignMediaResult extends Schema.Schema.Type<typeof PresignMediaResult> {}

export const MediaAssetRecord = Schema.Struct({
  id: Schema.String,
  workspaceId: WorkspaceId,
  pageId: Schema.NullOr(PageId),
  storageKey: Schema.String,
  publicUrl: Schema.String,
  mimeType: AllowedMediaMime,
  byteSize: PositiveInt,
  width: Schema.NullOr(PositiveInt),
  height: Schema.NullOr(PositiveInt),
  status: MediaAssetStatus,
  createdAt: Schema.String,
}).annotate({ identifier: "MediaAssetRecord" })

export interface MediaAssetRecord extends Schema.Schema.Type<typeof MediaAssetRecord> {}

export const CLIENT_ID_HEADER = "x-typespace-client-id"

const WorkspaceChangeType = Schema.Literals([
  "page_created",
  "page_saved",
  "page_deleted",
  "page_restored",
  "folder_created",
  "folder_updated",
  "folder_deleted",
])

export const WorkspaceChangeEvent = Schema.Struct({
  type: WorkspaceChangeType,
  workspaceId: WorkspaceId,
  entityId: Schema.String,
  version: Schema.NullOr(VersionNumber),
  clientId: Schema.NullOr(Schema.String),
  timestamp: Schema.String,
}).annotate({ identifier: "WorkspaceChangeEvent" })

export interface WorkspaceChangeEvent extends Schema.Schema.Type<typeof WorkspaceChangeEvent> {}
