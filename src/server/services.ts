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
import {
  ApiStorageError,
  type EntityConflictError,
  type FolderNotFoundError,
  type InvalidMediaError,
  type MediaNotFoundError,
  type PageNotFoundError,
  type VersionConflictError,
  WorkspaceStorageError,
} from "../shared/domain/workspace.ts"

export class MediaService extends Context.Service<
  MediaService,
  {
    readonly presign: (
      input: PresignMediaInput,
    ) => Effect.Effect<PresignMediaResult, InvalidMediaError | WorkspaceStorageError>
    readonly assertPendingUpload: (
      assetId: string,
    ) => Effect.Effect<void, InvalidMediaError | MediaNotFoundError | WorkspaceStorageError>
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

interface RepoSavePageResult extends SavePageResult {
  readonly workspaceId: WorkspaceId
}

interface RepoSoftDeleteResult extends SoftDeleteResult {
  readonly workspaceId: WorkspaceId
}

export class ServerRepoService extends Context.Service<
  ServerRepoService,
  {
    readonly getWorkspaceTree: (workspaceId: WorkspaceId) => Effect.Effect<WorkspaceTree, WorkspaceStorageError>
    readonly getPage: (id: PageId) => Effect.Effect<PageRecord, PageNotFoundError | WorkspaceStorageError>
    readonly createPage: (
      input: CreatePageInput,
    ) => Effect.Effect<PageRecord, EntityConflictError | WorkspaceStorageError>
    readonly savePage: (
      id: PageId,
      input: SavePageInput,
    ) => Effect.Effect<
      RepoSavePageResult,
      PageNotFoundError | FolderNotFoundError | VersionConflictError | WorkspaceStorageError
    >
    readonly softDeletePage: (
      id: PageId,
    ) => Effect.Effect<RepoSoftDeleteResult, PageNotFoundError | WorkspaceStorageError>
    readonly restorePage: (
      id: PageId,
    ) => Effect.Effect<PageMeta, PageNotFoundError | WorkspaceStorageError>
    readonly createFolder: (
      input: CreateFolderInput,
    ) => Effect.Effect<FolderRecord, EntityConflictError | WorkspaceStorageError>
    readonly updateFolder: (
      id: FolderId,
      input: UpdateFolderInput,
    ) => Effect.Effect<FolderRecord, FolderNotFoundError | WorkspaceStorageError>
    readonly deleteFolder: (
      id: FolderId,
    ) => Effect.Effect<RepoSoftDeleteResult, FolderNotFoundError | WorkspaceStorageError>
  }
>()("@typespace/ServerRepo") {}

export function toApiStorageError(err: WorkspaceStorageError): Effect.Effect<never, ApiStorageError> {
  return Effect.logError(`Workspace storage failure during ${err.operation}`, err.cause).pipe(
    Effect.andThen(Effect.fail(new ApiStorageError({ operation: err.operation }))),
  )
}

export function tryStorage<A>(
  operation: string,
  fn: () => A,
): Effect.Effect<A, WorkspaceStorageError> {
  return Effect.try({
    try: fn,
    catch: (cause) => new WorkspaceStorageError({ operation, cause }),
  })
}

export function tryStoragePromise<A>(
  operation: string,
  fn: () => Promise<A>,
): Effect.Effect<A, WorkspaceStorageError> {
  return Effect.tryPromise({
    try: fn,
    catch: (cause) => new WorkspaceStorageError({ operation, cause }),
  })
}
