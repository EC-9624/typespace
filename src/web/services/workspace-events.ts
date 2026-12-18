import { Context, Duration, Effect, Exit, Layer, Match, Random, Schema, Stream } from "effect"
import { Sse } from "effect/encoding"
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http"
import { WorkspaceChangeEvent } from "../../shared/api/contracts.ts"
import { type WorkspaceId, defaultWorkspaceId } from "../../shared/domain/document.ts"
import { clientId } from "./api-client.ts"

const DEFAULT_INITIAL_RECONNECT_DELAY_MS = 1000
const DEFAULT_MAX_RECONNECT_DELAY_MS = 30_000
const DEFAULT_IDLE_TIMEOUT_MS = 60_000
const DEFAULT_JITTER_RATIO = 0.2
const MAX_BACKOFF_EXPONENT = 20
const OFFLINE_THRESHOLD = 3
const PERMANENT_HTTP_STATUSES = new Set([400, 401, 403, 404])

const decodeWorkspaceChangeEventExit = Schema.decodeUnknownExit(
  Schema.fromJsonString(WorkspaceChangeEvent),
)

class InvalidEventStreamContentTypeError extends Schema.TaggedError<
  InvalidEventStreamContentTypeError,
  { readonly brand: unique symbol }
>()("InvalidEventStreamContentTypeError", {
  contentType: Schema.NullOr(Schema.String),
}) {}

class IdleEventStreamTimeoutError extends Schema.TaggedError<
  IdleEventStreamTimeoutError,
  { readonly brand: unique symbol }
>()("IdleEventStreamTimeoutError", {
  timeoutMs: Schema.Finite,
}) {}

type ConnectionError =
  | HttpClientError.HttpClientError
  | InvalidEventStreamContentTypeError
  | IdleEventStreamTimeoutError
  | Sse.SseError

type ConnectionStatusTag = "Connected" | "Reconnecting" | "Offline"

interface AttemptState {
  connected: boolean
  permanentFailure: boolean
  lastStatus: ConnectionStatusTag | null
  serverRetryDelayMs: number | undefined
}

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
  readonly idleTimeoutMs?: number | undefined
  readonly jitterRatio?: number | undefined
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
  const initialDelayMs = Math.max(0, options.initialReconnectDelayMs ?? DEFAULT_INITIAL_RECONNECT_DELAY_MS)
  const maxDelayMs = Math.max(initialDelayMs, options.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_DELAY_MS)
  const idleTimeoutMs = Math.max(1, options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS)
  const jitterRatio = clampJitterRatio(options.jitterRatio ?? DEFAULT_JITTER_RATIO)
  const eventsPath = `/api/workspaces/${encodeURIComponent(workspaceId)}/events`

  const request = HttpClientRequest.get(eventsPath).pipe(
    HttpClientRequest.accept("text/event-stream"),
  )

  return Layer.effect(
    WorkspaceEventsClient,
    Effect.gen(function* () {
      const httpClient = yield* HttpClient.HttpClient
      const scopedHttpClient = httpClient.pipe(HttpClient.withScope)

      const connect = (
        failures: number,
        lastStatus: ConnectionStatusTag | null,
      ): Stream.Stream<WorkspaceEvent> =>
        Stream.suspend(() => {
          const attemptState: AttemptState = {
            connected: false,
            permanentFailure: false,
            lastStatus,
            serverRetryDelayMs: undefined,
          }

          const openEventStream = Effect.gen(function* () {
            const response = yield* scopedHttpClient
              .execute(request)
              .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk))

            const contentType = response.headers["content-type"] ?? null

            if (contentType === null || !contentType.toLowerCase().includes("text/event-stream")) {
              return yield* new InvalidEventStreamContentTypeError({ contentType })
            }

            return response.stream.pipe(
              Stream.timeoutOrElse({
                duration: `${idleTimeoutMs} millis`,
                orElse: () =>
                  Stream.fail(new IdleEventStreamTimeoutError({ timeoutMs: idleTimeoutMs })),
              }),
              Stream.decodeText(),
            )
          })

          const connectionStream = parseSseStream(
            Stream.scoped(Stream.unwrap(openEventStream)),
          ).pipe(
            Stream.mapEffect((item) =>
              handleSseItem(attemptState, item, selfClientId, maxDelayMs),
            ),
            Stream.flatMap((events) => Stream.fromIterable(events)),
            Stream.catch((error: ConnectionError) => {
              if (isPermanentHttpFailure(error)) {
                attemptState.permanentFailure = true

                return Stream.fromEffect(
                  Effect.logWarning(
                    "WorkspaceEventsClient permanent HTTP error; stopping reconnects",
                    error,
                  ),
                ).pipe(Stream.drain)
              }

              return Stream.fromEffect(
                Effect.logWarning("WorkspaceEventsClient stream error; will reconnect", error),
              ).pipe(Stream.drain)
            }),
          )

          return connectionStream.pipe(
            Stream.concat(
              Stream.suspend(() => {
                if (attemptState.permanentFailure) {
                  return attemptState.lastStatus === "Offline"
                    ? Stream.empty
                    : Stream.make(WorkspaceEvent.cases.Offline.make({}))
                }

                const nextFailures = attemptState.connected ? 1 : failures + 1

                const nextStatusTag: ConnectionStatusTag =
                  nextFailures >= OFFLINE_THRESHOLD ? "Offline" : "Reconnecting"

                const statusEvents =
                  attemptState.lastStatus === nextStatusTag
                    ? []
                    : [
                        nextStatusTag === "Offline"
                          ? WorkspaceEvent.cases.Offline.make({})
                          : WorkspaceEvent.cases.Reconnecting.make({}),
                      ]

                const baseDelayMs =
                  attemptState.connected && attemptState.serverRetryDelayMs !== undefined
                    ? Math.min(attemptState.serverRetryDelayMs, maxDelayMs)
                    : computeReconnectDelayMs(nextFailures, initialDelayMs, maxDelayMs)

                return Stream.fromIterable(statusEvents).pipe(
                  Stream.concat(
                    Stream.unwrap(
                      Effect.gen(function* () {
                        const delayMs = yield* applyReconnectJitter(
                          baseDelayMs,
                          maxDelayMs,
                          jitterRatio,
                        )

                        yield* Effect.sleep(`${delayMs} millis`)

                        return connect(nextFailures, nextStatusTag)
                      }),
                    ),
                  ),
                )
              }),
            ),
          )
        })

      return WorkspaceEventsClient.of({ stream: connect(0, null) })
    }),
  )
}

function parseSseStream<E, R>(
  textStream: Stream.Stream<string, E, R>,
): Stream.Stream<Sse.AnyEvent, E | Sse.SseError, R> {
  return Stream.suspend(() => {
    const pending: Array<Sse.AnyEvent> = []

    const parser = Sse.makeParser((event) => {
      pending.push(event)
    })

    return textStream.pipe(
      Stream.flatMap((chunk) => {
        const parseError = parser.feed(chunk)
        const drained = pending.splice(0, pending.length)

        if (parseError !== undefined) {
          return Stream.fromIterable(drained).pipe(Stream.concat(Stream.fail(parseError)))
        }

        return Stream.fromIterable(drained)
      }),
    )
  })
}

function handleSseItem(
  attemptState: AttemptState,
  item: Sse.AnyEvent,
  selfClientId: string,
  maxDelayMs: number,
): Effect.Effect<ReadonlyArray<WorkspaceEvent>> {
  if (Sse.Retry.is(item)) {
    const retryMillis = Math.max(0, Duration.toMillis(item.duration))
    attemptState.serverRetryDelayMs = Math.min(retryMillis, maxDelayMs)

    return Effect.succeed([])
  }

  if (item.event === "connected") {
    if (attemptState.connected) return Effect.succeed([])

    attemptState.connected = true

    if (attemptState.lastStatus === "Connected") return Effect.succeed([])

    attemptState.lastStatus = "Connected"

    return Effect.succeed([WorkspaceEvent.cases.Connected.make({})])
  }

  if (item.event !== "workspace_change") return Effect.succeed([])

  const decoded = decodeWorkspaceChangeEventExit(item.data)

  if (Exit.isFailure(decoded)) {
    return Effect.logWarning(
      "WorkspaceEventsClient ignored malformed workspace_change payload",
      decoded.cause,
    ).pipe(Effect.as([]))
  }

  const events: Array<WorkspaceEvent> = []

  if (!attemptState.connected) {
    attemptState.connected = true

    if (attemptState.lastStatus !== "Connected") {
      attemptState.lastStatus = "Connected"
      events.push(WorkspaceEvent.cases.Connected.make({}))
    }
  }

  if (decoded.value.clientId !== selfClientId) {
    events.push(WorkspaceEvent.cases.RemoteChange.make({ event: decoded.value }))
  }

  return Effect.succeed(events)
}

function isPermanentHttpFailure(error: ConnectionError): boolean {
  if (!HttpClientError.isHttpClientError(error)) return false

  return Match.value(error.reason).pipe(
    Match.tag("StatusCodeError", (reason) => PERMANENT_HTTP_STATUSES.has(reason.response.status)),
    Match.orElse(() => false),
  )
}

function computeReconnectDelayMs(
  failures: number,
  initialDelayMs: number,
  maxDelayMs: number,
): number {
  const exponent = Math.min(Math.max(0, failures - 1), MAX_BACKOFF_EXPONENT)

  return Math.min(initialDelayMs * 2 ** exponent, maxDelayMs)
}

function clampJitterRatio(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 0

  return Math.min(ratio, 1)
}

function applyReconnectJitter(
  baseDelayMs: number,
  maxDelayMs: number,
  jitterRatio: number,
): Effect.Effect<number> {
  if (jitterRatio === 0 || baseDelayMs === 0) {
    return Effect.succeed(Math.min(baseDelayMs, maxDelayMs))
  }

  return Effect.map(Random.next, (sample) => {
    const spread = baseDelayMs * jitterRatio
    const jittered = Math.round(baseDelayMs - spread + sample * spread)

    return Math.min(Math.max(0, jittered), maxDelayMs)
  })
}
