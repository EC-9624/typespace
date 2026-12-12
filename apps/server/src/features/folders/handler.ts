import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { TypespaceApi } from "@typespace/shared/api/typespace-api"
import { ServerRepoService } from "../../services.ts"
import { WorkspaceEventsService, publishRequestChange } from "../workspaces/events-service.ts"

export const FoldersGroupLive = HttpApiBuilder.group(TypespaceApi, "folders", (handlers) =>
  Effect.gen(function* () {
    const repo = yield* ServerRepoService
    const events = yield* WorkspaceEventsService

    return handlers
      .handle("create", (req) =>
        Effect.gen(function* () {
          const created = yield* repo.createFolder(req.payload)

          yield* publishRequestChange(events, {
            type: "folder_created",
            workspaceId: created.workspaceId,
            entityId: created.id,
            version: null,
            timestamp: created.updatedAt,
          })

          return created
        }),
      )
      .handle("update", (req) =>
        Effect.gen(function* () {
          const updated = yield* repo.updateFolder(req.params.id, req.payload)

          yield* publishRequestChange(events, {
            type: "folder_updated",
            workspaceId: updated.workspaceId,
            entityId: updated.id,
            version: null,
            timestamp: updated.updatedAt,
          })

          return updated
        }),
      )
      .handle("remove", (req) =>
        Effect.gen(function* () {
          const deleted = yield* repo.deleteFolder(req.params.id)

          yield* publishRequestChange(events, {
            type: "folder_deleted",
            workspaceId: deleted.workspaceId,
            entityId: deleted.id,
            version: null,
            timestamp: deleted.deletedAt,
          })

          return deleted
        }),
      )
  }),
)
