import { Context, Effect, Option, Schema } from "effect"
import { Folder, Page, PageId, Theme, TypespaceDoc } from "./document.ts"
import { DirectoryLayout, WorkspaceView } from "./views.ts"

export const WorkspaceSnapshot = Schema.Struct({
  theme: Theme,
  folders: Schema.Array(Folder),
  pages: Schema.Array(Page),
  activePageId: Schema.NullOr(PageId),
  activeView: Schema.optionalKey(WorkspaceView),
  directoryLayout: Schema.optionalKey(DirectoryLayout),
})

export interface WorkspaceSnapshot extends Schema.Schema.Type<typeof WorkspaceSnapshot> {}

export class PageNotFoundError extends Schema.TaggedError<
  PageNotFoundError,
  { readonly brand: unique symbol }
>()("PageNotFoundError", {
  pageId: Schema.String,
}) {}

export class FolderNotFoundError extends Schema.TaggedError<
  FolderNotFoundError,
  { readonly brand: unique symbol }
>()("FolderNotFoundError", {
  folderId: Schema.String,
}) {}

export class VersionConflictError extends Schema.TaggedError<
  VersionConflictError,
  { readonly brand: unique symbol }
>()("VersionConflictError", {
  pageId: PageId,
  expectedVersion: Schema.Finite,
  serverVersion: Schema.Finite,
  serverDoc: TypespaceDoc,
}) {}

export class WorkspaceStorageError extends Schema.TaggedError<
  WorkspaceStorageError,
  { readonly brand: unique symbol }
>()("WorkspaceStorageError", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {}

export class InvalidMediaError extends Schema.TaggedError<
  InvalidMediaError,
  { readonly brand: unique symbol }
>()("InvalidMediaError", {
  reason: Schema.String,
}) {}

export class MediaNotFoundError extends Schema.TaggedError<
  MediaNotFoundError,
  { readonly brand: unique symbol }
>()("MediaNotFoundError", {
  assetId: Schema.String,
}) {}

export const PageVersionEntry = Schema.Struct({
  pageId: PageId,
  version: Schema.Finite,
})

export interface PageVersionEntry extends Schema.Schema.Type<typeof PageVersionEntry> {}

export const VersionConflictInfo = Schema.Struct({
  pageId: PageId,
  expectedVersion: Schema.Finite,
  serverVersion: Schema.Finite,
  serverDoc: TypespaceDoc,
})

export interface VersionConflictInfo extends Schema.Schema.Type<typeof VersionConflictInfo> {}

export const WorkspaceLoadResult = Schema.Struct({
  snapshot: Schema.NullOr(WorkspaceSnapshot),
  versions: Schema.Array(PageVersionEntry),
})

export interface WorkspaceLoadResult extends Schema.Schema.Type<typeof WorkspaceLoadResult> {}

export const WorkspaceSaveOutcome = Schema.TaggedUnion({
  LocalSaved: {},
  Synced: {
    pageId: PageId,
    draftVersion: Schema.Finite,
    updatedVersions: Schema.optionalKey(Schema.Array(PageVersionEntry)),
  },
  Conflict: { conflict: VersionConflictInfo },
  SaveFailed: { reason: Schema.String },
})

export type WorkspaceSaveOutcome = typeof WorkspaceSaveOutcome.Type

export class WorkspaceStorageService extends Context.Service<
  WorkspaceStorageService,
  {
    readonly load: Effect.Effect<Option.Option<WorkspaceSnapshot>, WorkspaceStorageError>
    readonly save: (snapshot: WorkspaceSnapshot) => Effect.Effect<void, WorkspaceStorageError>
  }
>()("@typespace/WorkspaceStorage") {}

export class WorkspaceSyncService extends Context.Service<
  WorkspaceSyncService,
  {
    readonly load: Effect.Effect<WorkspaceLoadResult, WorkspaceStorageError>
    readonly save: (args: {
      readonly snapshot: WorkspaceSnapshot
      readonly pageId: PageId
      readonly expectedVersion: number
    }) => Effect.Effect<WorkspaceSaveOutcome, WorkspaceStorageError>
  }
>()("@typespace/WorkspaceSync") {}
