import { Effect } from "effect"
import { HttpServerRequest } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import {
  CLIENT_ID_HEADER,
  SoftDeleteResult,
  WorkspaceChangeEvent,
} from "@typespace/shared/api/contracts"
import { TypespaceApi } from "@typespace/shared/api/typespace-api"
import { ServerRepoService } from "../../services.ts"
import { WorkspaceEventsService } from "../workspaces/events-service.ts"

export const FoldersGroupLive = HttpApiBuilder.group(TypespaceApi, "folders", (handlers) =>
  Effect.gen(function* () {
    const repo = yield* ServerRepoService
    const events = yield* WorkspaceEventsService

    return handlers
      .handle("create", (req) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const created = yield* repo.createFolder(req.payload)

          yield* events.publish(
            WorkspaceChangeEvent.make({
              type: "folder_created",
              workspaceId: created.workspaceId,
              entityId: created.id,
              version: null,
              clientId: readClientId(request),
              timestamp: created.updatedAt,
            }),
          )

          return created
        }),
      )
      .handle("update", (req) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const updated = yield* repo.updateFolder(req.params.id, req.payload)

          yield* events.publish(
            WorkspaceChangeEvent.make({
              type: "folder_updated",
              workspaceId: updated.workspaceId,
              entityId: updated.id,
              version: null,
              clientId: readClientId(request),
              timestamp: updated.updatedAt,
            }),
          )

          return updated
        }),
      )
      .handle("remove", (req) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const deleted = yield* repo.deleteFolder(req.params.id)

          yield* events.publish(
            WorkspaceChangeEvent.make({
              type: "folder_deleted",
              workspaceId: deleted.workspaceId,
              entityId: deleted.id,
              version: null,
              clientId: readClientId(request),
              timestamp: deleted.deletedAt,
            }),
          )

          return SoftDeleteResult.make({
            id: deleted.id,
            deletedAt: deleted.deletedAt,
          })
        }),
      )
  }),
)

function readClientId(request: HttpServerRequest.HttpServerRequest): string | null {
  const value = request.headers[CLIENT_ID_HEADER]?.trim()

  return value && value.length > 0 ? value : null
}
