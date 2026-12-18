import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema, OpenApi } from "effect/http-api"
import { FolderId, PageId, WorkspaceId } from "../domain/document.ts"
import {
  ApiStorageError,
  EntityConflictError,
  FolderNotFoundError,
  InvalidMediaError,
  MediaNotFoundError,
  PageNotFoundError,
  VersionConflictError,
} from "../domain/workspace.ts"
import {
  CreateFolderInput,
  CreatePageInput,
  FolderRecord,
  MediaAssetRecord,
  PageMeta,
  PageRecord,
  PresignMediaInput,
  PresignMediaResult,
  SavePageInput,
  SavePageResult,
  SoftDeleteResult,
  UpdateFolderInput,
  WorkspaceTree,
} from "./contracts.ts"

const InvalidMedia400 = InvalidMediaError.pipe(HttpApiSchema.status(400))
const PageNotFound404 = PageNotFoundError.pipe(HttpApiSchema.status(404))
const FolderNotFound404 = FolderNotFoundError.pipe(HttpApiSchema.status(404))
const MediaNotFound404 = MediaNotFoundError.pipe(HttpApiSchema.status(404))
const EntityConflict409 = EntityConflictError.pipe(HttpApiSchema.status(409))
const VersionConflict409 = VersionConflictError.pipe(HttpApiSchema.status(409))
const WorkspaceStorage500 = ApiStorageError.pipe(HttpApiSchema.status(500))

const WorkspacesGroup = HttpApiGroup.make("workspaces").add(
  HttpApiEndpoint.get("getTree", "/api/workspaces/:wsId/tree", {
    params: { wsId: WorkspaceId },
    success: WorkspaceTree,
    error: WorkspaceStorage500,
  }),
)

const PagesGroup = HttpApiGroup.make("pages")
  .add(
    HttpApiEndpoint.get("get", "/api/pages/:id", {
      params: { id: PageId },
      success: PageRecord,
      error: [PageNotFound404, WorkspaceStorage500],
    }),
  )
  .add(
    HttpApiEndpoint.post("create", "/api/pages", {
      payload: CreatePageInput,
      success: PageRecord.pipe(HttpApiSchema.status(201)),
      error: [EntityConflict409, WorkspaceStorage500],
    }),
  )
  .add(
    HttpApiEndpoint.patch("save", "/api/pages/:id", {
      params: { id: PageId },
      payload: SavePageInput,
      success: SavePageResult,
      error: [PageNotFound404, FolderNotFound404, VersionConflict409, WorkspaceStorage500],
    }),
  )
  .add(
    HttpApiEndpoint.delete("remove", "/api/pages/:id", {
      params: { id: PageId },
      success: SoftDeleteResult,
      error: [PageNotFound404, WorkspaceStorage500],
    }),
  )
  .add(
    HttpApiEndpoint.post("restore", "/api/pages/:id/restore", {
      params: { id: PageId },
      success: PageMeta,
      error: [PageNotFound404, WorkspaceStorage500],
    }),
  )

const FoldersGroup = HttpApiGroup.make("folders")
  .add(
    HttpApiEndpoint.post("create", "/api/folders", {
      payload: CreateFolderInput,
      success: FolderRecord.pipe(HttpApiSchema.status(201)),
      error: [EntityConflict409, WorkspaceStorage500],
    }),
  )
  .add(
    HttpApiEndpoint.patch("update", "/api/folders/:id", {
      params: { id: FolderId },
      payload: UpdateFolderInput,
      success: FolderRecord,
      error: [FolderNotFound404, WorkspaceStorage500],
    }),
  )
  .add(
    HttpApiEndpoint.delete("remove", "/api/folders/:id", {
      params: { id: FolderId },
      success: SoftDeleteResult,
      error: [FolderNotFound404, WorkspaceStorage500],
    }),
  )

const MediaGroup = HttpApiGroup.make("media")
  .add(
    HttpApiEndpoint.post("presign", "/api/media/presign", {
      payload: PresignMediaInput,
      success: PresignMediaResult.pipe(HttpApiSchema.status(201)),
      error: [InvalidMedia400, WorkspaceStorage500],
    }),
  )
  .add(
    HttpApiEndpoint.post("confirm", "/api/media/:id/confirm", {
      params: { id: Schema.String },
      success: MediaAssetRecord,
      error: [InvalidMedia400, MediaNotFound404, WorkspaceStorage500],
    }),
  )

export const TypespaceApi = HttpApi.make("typespace")
  .add(WorkspacesGroup, PagesGroup, FoldersGroup, MediaGroup)
  .annotateMerge(
    OpenApi.annotations({
      title: "Typespace API",
      version: "0.1.0-beta.1",
      description: "Typespace multi-client workspace HTTP API",
    }),
  )
