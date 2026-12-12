import { Context, Effect, Layer, Option, Queue, Schema, Stream } from "effect"
import { FetchHttpClient } from "effect/http"
import { CLIENT_ID_HEADER, WorkspaceChangeEvent } from "@typespace/shared/api/contracts"
import { type WorkspaceId, defaultWorkspaceId } from "@typespace/shared/domain/document"
import { clientId } from "./api-client.ts"

const DEFAULT_INITIAL_RECONNECT_DELAY_MS = 1000
const DEFAULT_MAX_RECONNECT_DELAY_MS = 30_000
const DEFAULT_OFFLINE_THRESHOLD = 3

const decodeWorkspaceChangeEvent = Schema.decodeUnknownOption(
  Schema.fromJsonString(WorkspaceChangeEvent),
)

export interface SseFrame {
  readonly event: string
  readonly data: string
}

export interface SseParserState {
  readonly remainder: string
  readonly eventName: string
  readonly dataLines: ReadonlyArray<string>
}

export interface SseParseResult {
  readonly frames: ReadonlyArray<SseFrame>
  readonly state: SseParserState
}

const emptyParserState: SseParserState = {
  remainder: "",
  eventName: "",
  dataLines: [],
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

export interface HttpWorkspaceEventsOptions {
  readonly baseUrl: string
  readonly workspaceId?: WorkspaceId | undefined
  readonly clientId?: string | undefined
  readonly apiToken?: string | undefined
  readonly initialReconnectDelayMs?: number | undefined
  readonly maxReconnectDelayMs?: number | undefined
  readonly offlineThreshold?: number | undefined
}

export function parseSseChunk(
  chunk: string,
  state: SseParserState = emptyParserState,
): SseParseResult {
  const combined = `${state.remainder}${chunk}`
  const parts = combined.split("\n")
  const nextRemainder = parts.pop() ?? ""
  const frames: Array<SseFrame> = []

  const mutable = {
    eventName: state.eventName,
    dataLines: [...state.dataLines],
  }

  parts.forEach((rawLine) => {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine

    if (line.length === 0) {
      if (mutable.dataLines.length > 0) {
        frames.push({
          event: mutable.eventName.length > 0 ? mutable.eventName : "message",
          data: mutable.dataLines.join("\n"),
        })
      }

      mutable.eventName = ""
      mutable.dataLines = []

      return
    }

    if (line.startsWith(":")) return

    if (line.startsWith("event:")) {
      mutable.eventName = line.slice("event:".length).replace(/^ /, "")

      return
    }

    if (line.startsWith("data:")) {
      mutable.dataLines.push(line.slice("data:".length).replace(/^ /, ""))
    }
  })

  return {
    frames,
    state: {
      remainder: nextRemainder,
      eventName: mutable.eventName,
      dataLines: mutable.dataLines,
    },
  }
}

export const noopWorkspaceEventsLayer: Layer.Layer<WorkspaceEventsClient> = Layer.succeed(
  WorkspaceEventsClient,
  WorkspaceEventsClient.of({
    stream: Stream.empty,
  }),
)

export function httpWorkspaceEventsLayer(
  options: HttpWorkspaceEventsOptions,
): Layer.Layer<WorkspaceEventsClient> {
  const workspaceId = options.workspaceId ?? defaultWorkspaceId
  const selfClientId = options.clientId ?? clientId
  const token = options.apiToken?.trim() ?? ""
  const initialDelayMs = options.initialReconnectDelayMs ?? DEFAULT_INITIAL_RECONNECT_DELAY_MS
  const maxDelayMs = options.maxReconnectDelayMs ?? DEFAULT_MAX_RECONNECT_DELAY_MS
  const offlineThreshold = options.offlineThreshold ?? DEFAULT_OFFLINE_THRESHOLD
  const eventsUrl = `${options.baseUrl.replace(/\/+$/, "")}/api/workspaces/${encodeURIComponent(workspaceId)}/events`

  return Layer.effect(
    WorkspaceEventsClient,
    Effect.gen(function* () {
      const fetchImpl = yield* FetchHttpClient.Fetch

      const stream: Stream.Stream<WorkspaceEvent> = Stream.unwrap(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<WorkspaceEvent>()
          const loopState = { failures: 0 }

          const runSingleConnection: Effect.Effect<void> = Effect.acquireUseRelease(
            Effect.sync(() => new AbortController()),
            (controller) =>
              Effect.gen(function* () {
                const headers = buildRequestHeaders(selfClientId, token)

                const response = yield* Effect.tryPromise(() =>
                  fetchImpl(eventsUrl, { headers, signal: controller.signal }),
                )

                if (!response.ok || response.body === null) return

                const body = response.body
                const decoder = new TextDecoder()
                const conn = { parser: emptyParserState, connected: false }

                const markConnectedIfNeeded = Effect.gen(function* () {
                  if (conn.connected) return

                  conn.connected = true
                  loopState.failures = 0
                  yield* Queue.offer(queue, WorkspaceEvent.cases.Connected.make({}))
                })

                const handleFrame = (frame: SseFrame) =>
                  Effect.gen(function* () {
                    if (frame.event === "connected") {
                      yield* markConnectedIfNeeded

                      return
                    }

                    if (frame.event !== "workspace_change") return

                    const decoded = decodeWorkspaceChangeEvent(frame.data)

                    if (Option.isNone(decoded)) return

                    yield* markConnectedIfNeeded

                    if (decoded.value.clientId === selfClientId) return

                    yield* Queue.offer(
                      queue,
                      WorkspaceEvent.cases.RemoteChange.make({ event: decoded.value }),
                    )
                  })

                const handleText = (text: string) =>
                  Effect.gen(function* () {
                    if (text.length === 0) return

                    const parsed = parseSseChunk(text, conn.parser)
                    conn.parser = parsed.state
                    yield* Effect.forEach(parsed.frames, handleFrame)
                  })

                const readAllChunks = (
                  reader: ReadableStreamDefaultReader<Uint8Array>,
                ): Effect.Effect<void> =>
                  Effect.tryPromise(() => reader.read()).pipe(
                    Effect.flatMap((result) => {
                      if (result.done) {
                        return handleText(decoder.decode())
                      }

                      return handleText(decoder.decode(result.value, { stream: true })).pipe(
                        Effect.andThen(() => readAllChunks(reader)),
                      )
                    }),
                    Effect.ignore,
                  )

                yield* Effect.acquireUseRelease(
                  Effect.sync(() => body.getReader()),
                  readAllChunks,
                  (reader) => Effect.tryPromise(() => reader.cancel()).pipe(Effect.ignore),
                )
              }).pipe(Effect.ignore),
            (controller) =>
              Effect.sync(() => {
                controller.abort()
              }),
          )

          const connectLoop: Effect.Effect<void> = Effect.gen(function* () {
            yield* runSingleConnection

            loopState.failures += 1

            const statusEvent =
              loopState.failures >= offlineThreshold
                ? WorkspaceEvent.cases.Offline.make({})
                : WorkspaceEvent.cases.Reconnecting.make({})

            yield* Queue.offer(queue, statusEvent)

            const delayMs = computeReconnectDelayMs(loopState.failures, initialDelayMs, maxDelayMs)
            yield* Effect.sleep(`${delayMs} millis`)
          }).pipe(Effect.forever)

          yield* Effect.forkScoped(connectLoop)

          return Stream.fromQueue(queue)
        }),
      )

      return WorkspaceEventsClient.of({ stream })
    }),
  )
}

function buildRequestHeaders(selfClientId: string, token: string): Headers {
  const headers = new Headers()
  headers.set("accept", "text/event-stream")
  headers.set(CLIENT_ID_HEADER, selfClientId)

  if (token.length > 0) {
    headers.set("authorization", `Bearer ${token}`)
  }

  return headers
}

function computeReconnectDelayMs(
  failures: number,
  initialDelayMs: number,
  maxDelayMs: number,
): number {
  const exponent = Math.max(0, failures - 1)

  return Math.min(initialDelayMs * 2 ** exponent, maxDelayMs)
}
