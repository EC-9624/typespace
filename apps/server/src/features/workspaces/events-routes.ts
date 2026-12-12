import { Duration, Effect, Option, Schedule, Schema, Stream } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { WorkspaceId } from "@typespace/shared/domain/document"
import { WorkspaceEventsService } from "./events-service.ts"

const DEFAULT_KEEPALIVE_INTERVAL: Duration.Input = "25 seconds"
const encoder = new TextEncoder()
const KEEPALIVE_CHUNK = encoder.encode(": keepalive\n\n")

export interface WorkspaceEventsRouteOptions {
  readonly keepaliveInterval?: Duration.Input | undefined
}

export function createWorkspaceEventsRoutes(options: WorkspaceEventsRouteOptions = {}) {
  const keepaliveInterval = options.keepaliveInterval ?? DEFAULT_KEEPALIVE_INTERVAL

  return HttpRouter.use((router) =>
    Effect.gen(function* () {
      const events = yield* WorkspaceEventsService

      yield* router.add(
        "GET",
        "/api/workspaces/:wsId/events",
        Effect.gen(function* () {
          const routeParams = yield* HttpRouter.params
          const parsedWorkspaceId = Schema.decodeUnknownOption(WorkspaceId)(routeParams.wsId)

          if (Option.isNone(parsedWorkspaceId)) {
            return HttpServerResponse.text("Invalid workspace id", { status: 400 })
          }

          const workspaceId = parsedWorkspaceId.value
          // Subscribe eagerly inside the request scope before emitting `connected` so immediate mutations are never missed.
          const subscription = yield* events.subscribeScoped(workspaceId)

          const connectedFrame = Stream.make(
            encodeSseFrame("connected", JSON.stringify({ workspaceId })),
          )

          const changeFrames = subscription.pipe(
            Stream.map((event) => encodeSseFrame("workspace_change", JSON.stringify(event))),
          )

          const keepaliveFrames = Stream.fromSchedule(Schedule.spaced(keepaliveInterval)).pipe(
            Stream.map(() => KEEPALIVE_CHUNK),
          )

          const liveFrames = changeFrames.pipe(
            Stream.merge(keepaliveFrames, { haltStrategy: "left" }),
          )

          return HttpServerResponse.stream(Stream.concat(connectedFrame, liveFrames), {
            status: 200,
            contentType: "text/event-stream; charset=utf-8",
            headers: {
              "cache-control": "no-cache, no-transform",
              connection: "keep-alive",
            },
          })
        }),
      )
    }),
  )
}

export const WorkspaceEventsRoutes = createWorkspaceEventsRoutes()

function encodeSseFrame(eventName: string, data: string): Uint8Array {
  return encoder.encode(`event: ${eventName}\ndata: ${data}\n\n`)
}
