import { Duration, Effect, Option, Schedule, Schema, Stream } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"
import { WorkspaceId } from "../../../shared/domain/document.ts"
import { WorkspaceEventsService } from "./events-service.ts"

const DEFAULT_KEEPALIVE_INTERVAL = Duration.seconds(25)
const MIN_KEEPALIVE_INTERVAL = Duration.millis(100)
const encoder = new TextEncoder()
const KEEPALIVE_CHUNK = encoder.encode(": keepalive\n\n")

interface WorkspaceEventsRouteOptions {
  readonly keepaliveInterval?: Duration.Input | undefined
}

export function createWorkspaceEventsRoutes(options: WorkspaceEventsRouteOptions = {}) {
  const keepaliveInterval = resolveKeepaliveInterval(options.keepaliveInterval)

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
              "x-accel-buffering": "no",
            },
          })
        }),
      )
    }),
  )
}

function resolveKeepaliveInterval(input: Duration.Input | undefined): Duration.Duration {
  if (input === undefined) return DEFAULT_KEEPALIVE_INTERVAL

  const parsed = Duration.fromInput(input)

  if (Option.isNone(parsed)) return DEFAULT_KEEPALIVE_INTERVAL

  const millis = Duration.toMillis(parsed.value)

  if (!Number.isFinite(millis) || millis <= 0) return DEFAULT_KEEPALIVE_INTERVAL

  return millis < Duration.toMillis(MIN_KEEPALIVE_INTERVAL) ? MIN_KEEPALIVE_INTERVAL : parsed.value
}

function encodeSseFrame(eventName: string, data: string): Uint8Array {
  return encoder.encode(`event: ${eventName}\ndata: ${data}\n\n`)
}
