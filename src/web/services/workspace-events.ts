import { Context, Effect, Layer, Option, Schema, Stream } from "effect"
import { Sse } from "effect/encoding"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { WorkspaceChangeEvent } from "../../shared/api/contracts.ts"
import { type WorkspaceId, defaultWorkspaceId } from "../../shared/domain/document.ts"
import { clientId } from "./api-client.ts"

const DEFAULT_INITIAL_RECONNECT_DELAY_MS = 1000
const DEFAULT_MAX_RECONNECT_DELAY_MS = 30_000
const OFFLINE_THRESHOLD = 3

const decodeWorkspaceChangeEvent = Schema.decodeUnknownOption(
  Schema.fromJsonString(WorkspaceChangeEvent),
)

export const WorkspaceEvent = Schema.TaggedUnion({
  Connected: {},
  Reconnecting: {},
  Offline: {},
  RemoteChange: { event: WorkspaceChangeEvent },
})

export type WorkspaceEvent = typeof WorkspaceEvent.Type

export class WorkspaceEventsClient extends Context.Service<
  WorkspaceEventsClient,
  {
    readonly stream: Stream.Stream<WorkspaceEvent>
  }
>()("@typespace/WorkspaceEventsClient") {}

interface HttpWorkspaceEventsOptions {
  readonly clientId?: string | undefined
  readonly initialReconnectDelayMs?: number | undefined
  readonly maxReconnectDelayMs?: number | undefined
}

export const noopWorkspaceEventsLayer: Layer.Layer<WorkspaceEventsClient> = Layer.succeed(
  WorkspaceEventsClient,
  WorkspaceEventsClient.of({
    stream: Stream.empty,
  }),
)

export function httpWorkspaceEventsLayer(
  workspaceId: WorkspaceId = defaultWorkspaceId,
  options: HttpWorkspaceEventsOptions = {},
): Layer.Layer<WorkspaceEventsClient, never, HttpClient.HttpClient> {
  const selfClientId = options.clientId ?? clientId
  const initialDelayMs = options.initialReconnectDelayMs ?? DEFAULT_INITIAL_RECONNECT_DELAY_MS
  const maxDelayMs = options.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_DELAY_MS
  const eventsPath = `/api/workspaces/${encodeURIComponent(workspaceId)}/events`

  const request = HttpClientRequest.get(eventsPath).pipe(
    HttpClientRequest.accept("text/event-stream"),
  )

  return Layer.effect(
    WorkspaceEventsClient,
    Effect.gen(function* () {
      const httpClient = yield* HttpClient.HttpClient

      const connect = (failures: number): Stream.Stream<WorkspaceEvent> =>
        Stream.suspend(() => {
          const connectionState = { connected: false }

          const connectionStream = HttpClientResponse.stream(
            httpClient.execute(request).pipe(Effect.flatMap(HttpClientResponse.filterStatusOk)),
          ).pipe(
            Stream.decodeText(),
            Stream.pipeThroughChannel(Sse.decode()),
            Stream.mapAccum(
              () => false,
              (connected, frame) => mapSseFrame(connected, frame, selfClientId),
            ),
            Stream.tap((event) =>
              Effect.sync(() => {
                if (WorkspaceEvent.guards.Connected(event)) {
                  connectionState.connected = true
                }
              }),
            ),
            Stream.catch(() => Stream.empty),
          )

          return connectionStream.pipe(
            Stream.concat(
              Stream.suspend(() => {
                const nextFailures = connectionState.connected ? 1 : failures + 1

                const statusEvent =
                  nextFailures >= OFFLINE_THRESHOLD
                    ? WorkspaceEvent.cases.Offline.make({})
                    : WorkspaceEvent.cases.Reconnecting.make({})

                const delayMs = computeReconnectDelayMs(nextFailures, initialDelayMs, maxDelayMs)

                return Stream.make(statusEvent).pipe(
                  Stream.concat(
                    Stream.unwrap(
                      Effect.sleep(`${delayMs} millis`).pipe(
                        Effect.map(() => connect(nextFailures)),
                      ),
                    ),
                  ),
                )
              }),
            ),
          )
        })

      return WorkspaceEventsClient.of({ stream: connect(0) })
    }),
  )
}

function mapSseFrame(
  connected: boolean,
  frame: Sse.Event,
  selfClientId: string,
): readonly [boolean, ReadonlyArray<WorkspaceEvent>] {
  if (frame.event === "connected") {
    return connected ? [true, []] : [true, [WorkspaceEvent.cases.Connected.make({})]]
  }

  if (frame.event !== "workspace_change") return [connected, []]

  const decoded = decodeWorkspaceChangeEvent(frame.data)

  if (Option.isNone(decoded)) return [connected, []]

  const events: Array<WorkspaceEvent> = connected
    ? []
    : [WorkspaceEvent.cases.Connected.make({})]

  if (decoded.value.clientId !== selfClientId) {
    events.push(WorkspaceEvent.cases.RemoteChange.make({ event: decoded.value }))
  }

  return [true, events]
}

function computeReconnectDelayMs(
  failures: number,
  initialDelayMs: number,
  maxDelayMs: number,
): number {
  const exponent = Math.max(0, failures - 1)

  return Math.min(initialDelayMs * 2 ** exponent, maxDelayMs)
}
