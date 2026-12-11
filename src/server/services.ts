import { Context, Effect } from "effect"
import type { FolderId, PageId, WorkspaceId } from "../shared/domain/document.ts"
import type {
  AllowedMediaMime,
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
} from "../shared/api/contracts.ts"
import type {
  FolderNotFoundError,
  InvalidMediaError,
  MediaNotFoundError,
  PageNotFoundError,
  VersionConflictError,
  WorkspaceStorageError,
} from "../shared/domain/workspace.ts"

export class MediaService extends Context.Service<
  MediaService,
  {
    readonly presign: (
      input: PresignMediaInput,
    ) => Effect.Effect<PresignMediaResult, InvalidMediaError | WorkspaceStorageError>
    readonly upload: (
      assetId: string,
      bytes: Uint8Array,
      contentType: string | null,
    ) => Effect.Effect<void, InvalidMediaError | MediaNotFoundError | WorkspaceStorageError>
    readonly confirm: (
      assetId: string,
    ) => Effect.Effect<
      MediaAssetRecord,
      InvalidMediaError | MediaNotFoundError | WorkspaceStorageError
    >
    readonly readObject: (
      storageKey: string,
    ) => Effect.Effect<
      { readonly bytes: Uint8Array; readonly mimeType: AllowedMediaMime },
      MediaNotFoundError | WorkspaceStorageError
    >
    readonly cleanupOrphans: (
      olderThanMs?: number,
    ) => Effect.Effect<number, WorkspaceStorageError>
  }
>()("@typespace/MediaService") {}

export class ServerRepoService extends Context.Service<
  ServerRepoService,
  {
    readonly getWorkspaceTree: (workspaceId: WorkspaceId) => Effect.Effect<WorkspaceTree, WorkspaceStorageError>
    readonly getPage: (id: PageId) => Effect.Effect<PageRecord, PageNotFoundError | WorkspaceStorageError>
    readonly createPage: (input: CreatePageInput) => Effect.Effect<PageRecord, WorkspaceStorageError>
    readonly savePage: (
      id: PageId,
      input: SavePageInput,
    ) => Effect.Effect<SavePageResult, PageNotFoundError | VersionConflictError | WorkspaceStorageError>
    readonly softDeletePage: (
      id: PageId,
    ) => Effect.Effect<SoftDeleteResult, PageNotFoundError | WorkspaceStorageError>
    readonly restorePage: (
      id: PageId,
    ) => Effect.Effect<PageMeta, PageNotFoundError | WorkspaceStorageError>
    readonly createFolder: (input: CreateFolderInput) => Effect.Effect<FolderRecord, WorkspaceStorageError>
    readonly updateFolder: (
      id: FolderId,
      input: UpdateFolderInput,
    ) => Effect.Effect<FolderRecord, FolderNotFoundError | WorkspaceStorageError>
    readonly deleteFolder: (
      id: FolderId,
    ) => Effect.Effect<SoftDeleteResult, FolderNotFoundError | WorkspaceStorageError>
  }
>()("@typespace/ServerRepo") {}
