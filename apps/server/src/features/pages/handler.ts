import { Effect } from "effect"
import { HttpApiBuilder } from "effect/http-api"
import { TypespaceApi } from "@typespace/shared/api/typespace-api"
import { ServerRepoService } from "../../services.ts"
import { WorkspaceEventsService, publishRequestChange } from "../workspaces/events-service.ts"

export const PagesGroupLive = HttpApiBuilder.group(TypespaceApi, "pages", (handlers) =>
  Effect.gen(function* () {
    const repo = yield* ServerRepoService
    const events = yield* WorkspaceEventsService

    return handlers
      .handle("get", (req) => repo.getPage(req.params.id))
      .handle("create", (req) =>
        Effect.gen(function* () {
          const created = yield* repo.createPage(req.payload)

          yield* publishRequestChange(events, {
            type: "page_created",
            workspaceId: created.workspaceId,
            entityId: created.id,
            version: created.draftVersion,
            timestamp: created.updatedAt,
          })

          return created
        }),
      )
      .handle("save", (req) =>
        Effect.gen(function* () {
          const saved = yield* repo.savePage(req.params.id, req.payload)

          yield* publishRequestChange(events, {
            type: "page_saved",
            workspaceId: saved.workspaceId,
            entityId: saved.id,
            version: saved.draftVersion,
            timestamp: saved.updatedAt,
          })

          return saved
        }),
      )
      .handle("remove", (req) =>
        Effect.gen(function* () {
          const deleted = yield* repo.softDeletePage(req.params.id)

          yield* publishRequestChange(events, {
            type: "page_deleted",
            workspaceId: deleted.workspaceId,
            entityId: deleted.id,
            version: null,
            timestamp: deleted.deletedAt,
          })

          return deleted
        }),
      )
      .handle("restore", (req) =>
        Effect.gen(function* () {
          const restored = yield* repo.restorePage(req.params.id)

          yield* publishRequestChange(events, {
            type: "page_restored",
            workspaceId: restored.workspaceId,
            entityId: restored.id,
            version: restored.draftVersion,
            timestamp: restored.updatedAt,
          })

          return restored
        }),
      )
  }),
)
