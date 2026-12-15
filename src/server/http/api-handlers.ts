import { Effect, Layer } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import type { WorkspaceChangeEvent } from "../../shared/api/contracts.ts"
import { TypespaceApi } from "../../shared/api/typespace-api.ts"
import { WorkspaceStorageError } from "../../shared/domain/workspace.ts"
import { WorkspaceEventsService, publishRequestChange } from "../features/workspaces/events-service.ts"
import { MediaService, ServerRepoService, toApiStorageError } from "../services.ts"

type WorkspaceEvents = Parameters<typeof publishRequestChange>[0]

const WorkspacesGroupLive = HttpApiBuilder.group(TypespaceApi, "workspaces", (handlers) =>
  Effect.gen(function* () {
    const repo = yield* ServerRepoService

    return handlers.handle("getTree", (req) => handleQuery(repo.getWorkspaceTree(req.params.wsId)))
  }),
)

const PagesGroupLive = HttpApiBuilder.group(TypespaceApi, "pages", (handlers) =>
  Effect.gen(function* () {
    const repo = yield* ServerRepoService
    const events = yield* WorkspaceEventsService

    return handlers
      .handle("get", (req) => handleQuery(repo.getPage(req.params.id)))
      .handle("create", (req) =>
        handleMutation(events, repo.createPage(req.payload), (created) => ({
          type: "page_created",
          workspaceId: created.workspaceId,
          entityId: created.id,
          version: created.draftVersion,
          timestamp: created.updatedAt,
        })),
      )
      .handle("save", (req) =>
        handleMutation(events, repo.savePage(req.params.id, req.payload), (saved) => ({
          type: "page_saved",
          workspaceId: saved.workspaceId,
          entityId: saved.id,
          version: saved.draftVersion,
          timestamp: saved.updatedAt,
        })),
      )
      .handle("remove", (req) =>
        handleMutation(events, repo.softDeletePage(req.params.id), (deleted) => ({
          type: "page_deleted",
          workspaceId: deleted.workspaceId,
          entityId: deleted.id,
          version: null,
          timestamp: deleted.deletedAt,
        })),
      )
      .handle("restore", (req) =>
        handleMutation(events, repo.restorePage(req.params.id), (restored) => ({
          type: "page_restored",
          workspaceId: restored.workspaceId,
          entityId: restored.id,
          version: restored.draftVersion,
          timestamp: restored.updatedAt,
        })),
      )
  }),
)

const FoldersGroupLive = HttpApiBuilder.group(TypespaceApi, "folders", (handlers) =>
  Effect.gen(function* () {
    const repo = yield* ServerRepoService
    const events = yield* WorkspaceEventsService

    return handlers
      .handle("create", (req) =>
        handleMutation(events, repo.createFolder(req.payload), (created) => ({
          type: "folder_created",
          workspaceId: created.workspaceId,
          entityId: created.id,
          version: null,
          timestamp: created.updatedAt,
        })),
      )
      .handle("update", (req) =>
        handleMutation(events, repo.updateFolder(req.params.id, req.payload), (updated) => ({
          type: "folder_updated",
          workspaceId: updated.workspaceId,
          entityId: updated.id,
          version: null,
          timestamp: updated.updatedAt,
        })),
      )
      .handle("remove", (req) =>
        handleMutation(events, repo.deleteFolder(req.params.id), (deleted) => ({
          type: "folder_deleted",
          workspaceId: deleted.workspaceId,
          entityId: deleted.id,
          version: null,
          timestamp: deleted.deletedAt,
        })),
      )
  }),
)

const MediaGroupLive = HttpApiBuilder.group(TypespaceApi, "media", (handlers) =>
  Effect.gen(function* () {
    const media = yield* MediaService

    return handlers
      .handle("presign", (req) => handleQuery(media.presign(req.payload)))
      .handle("confirm", (req) => handleQuery(media.confirm(req.params.id)))
  }),
)

export const TypespaceApiHandlersLayer = Layer.mergeAll(
  WorkspacesGroupLive,
  PagesGroupLive,
  FoldersGroupLive,
  MediaGroupLive,
)

function handleQuery<A, E = never, R = never>(
  effect: Effect.Effect<A, E | WorkspaceStorageError, R>,
) {
  return Effect.catchIf(
    effect,
    (err): err is WorkspaceStorageError => err instanceof WorkspaceStorageError,
    toApiStorageError,
  )
}

function handleMutation<A, E = never, R = never>(
  events: WorkspaceEvents,
  effect: Effect.Effect<A, E | WorkspaceStorageError, R>,
  toChange: (result: A) => Omit<WorkspaceChangeEvent, "clientId">,
) {
  // Map storage errors before tapping SSE broadcast so failed mutations never emit events.
  return handleQuery(effect).pipe(
    Effect.tap((result) => publishRequestChange(events, toChange(result))),
  )
}
