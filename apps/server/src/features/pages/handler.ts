import { Effect } from "effect"
import { HttpServerRequest } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import {
  CLIENT_ID_HEADER,
  SavePageResult,
  SoftDeleteResult,
  WorkspaceChangeEvent,
} from "@typespace/shared/api/contracts"
import { TypespaceApi } from "@typespace/shared/api/typespace-api"
import { ServerRepoService } from "../../services.ts"
import { WorkspaceEventsService } from "../workspaces/events-service.ts"

export const PagesGroupLive = HttpApiBuilder.group(TypespaceApi, "pages", (handlers) =>
  Effect.gen(function* () {
    const repo = yield* ServerRepoService
    const events = yield* WorkspaceEventsService

    return handlers
      .handle("get", (req) => repo.getPage(req.params.id))
      .handle("create", (req) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const created = yield* repo.createPage(req.payload)

          yield* events.publish(
            WorkspaceChangeEvent.make({
              type: "page_created",
              workspaceId: created.workspaceId,
              entityId: created.id,
              version: created.draftVersion,
              clientId: readClientId(request),
              timestamp: created.updatedAt,
            }),
          )

          return created
        }),
      )
      .handle("save", (req) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const saved = yield* repo.savePage(req.params.id, req.payload)

          yield* events.publish(
            WorkspaceChangeEvent.make({
              type: "page_saved",
              workspaceId: saved.workspaceId,
              entityId: saved.id,
              version: saved.draftVersion,
              clientId: readClientId(request),
              timestamp: saved.updatedAt,
            }),
          )

          return SavePageResult.make({
            id: saved.id,
            draftVersion: saved.draftVersion,
            updatedAt: saved.updatedAt,
          })
        }),
      )
      .handle("remove", (req) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const deleted = yield* repo.softDeletePage(req.params.id)

          yield* events.publish(
            WorkspaceChangeEvent.make({
              type: "page_deleted",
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
      .handle("restore", (req) =>
        Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest
          const restored = yield* repo.restorePage(req.params.id)

          yield* events.publish(
            WorkspaceChangeEvent.make({
              type: "page_restored",
              workspaceId: restored.workspaceId,
              entityId: restored.id,
              version: restored.draftVersion,
              clientId: readClientId(request),
              timestamp: restored.updatedAt,
            }),
          )

          return restored
        }),
      )
  }),
)

function readClientId(request: HttpServerRequest.HttpServerRequest): string | null {
  const value = request.headers[CLIENT_ID_HEADER]?.trim()

  return value && value.length > 0 ? value : null
}
