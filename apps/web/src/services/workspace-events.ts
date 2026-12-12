import { Context, Effect, Layer, Option, Queue, Ref, Schema, Stream } from "effect"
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
      mutable.eventName = stripLeadingSpace(line.slice("event:".length))

      return
    }

    if (line.startsWith("data:")) {
      mutable.dataLines.push(stripLeadingSpace(line.slice("data:".length)))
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
  const eventsUrl = buildEventsUrl(options.baseUrl, workspaceId)

  return Layer.effect(
    WorkspaceEventsClient,
    Effect.gen(function* () {
      const fetchImpl = yield* FetchHttpClient.Fetch

      const stream: Stream.Stream<WorkspaceEvent> = Stream.unwrap(
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<WorkspaceEvent>()
          const failureCountRef = yield* Ref.make(0)

          const markConnectedIfNeeded = (connectedRef: Ref.Ref<boolean>) =>
            Effect.gen(function* () {
              const alreadyConnected = yield* Ref.getAndSet(connectedRef, true)

              if (alreadyConnected) return

              yield* Ref.set(failureCountRef, 0)
              yield* Queue.offer(queue, WorkspaceEvent.cases.Connected.make({}))
            })

          const handleFrame = (frame: SseFrame, connectedRef: Ref.Ref<boolean>) =>
            Effect.gen(function* () {
              if (frame.event === "connected") {
                yield* markConnectedIfNeeded(connectedRef)

                return
              }

              if (frame.event !== "workspace_change") return

              const decoded = decodeWorkspaceChangeEvent(frame.data)

              if (Option.isNone(decoded)) return

              yield* markConnectedIfNeeded(connectedRef)

              if (decoded.value.clientId === selfClientId) return

              yield* Queue.offer(
                queue,
                WorkspaceEvent.cases.RemoteChange.make({ event: decoded.value }),
              )
            })

          const handleText = (
            text: string,
            stateRef: Ref.Ref<SseParserState>,
            connectedRef: Ref.Ref<boolean>,
          ) =>
            Effect.gen(function* () {
              if (text.length === 0) return

              const prevState = yield* Ref.get(stateRef)
              const parsed = parseSseChunk(text, prevState)
              yield* Ref.set(stateRef, parsed.state)
              yield* Effect.forEach(parsed.frames, (frame) => handleFrame(frame, connectedRef))
            })

          const readAllChunks = (
            reader: ReadableStreamDefaultReader<Uint8Array>,
            decoder: TextDecoder,
            stateRef: Ref.Ref<SseParserState>,
            connectedRef: Ref.Ref<boolean>,
          ): Effect.Effect<void> =>
            Effect.tryPromise(() => reader.read()).pipe(
              Effect.flatMap((result) => {
                if (result.done) {
                  return handleText(decoder.decode(), stateRef, connectedRef)
                }

                const text = decoder.decode(result.value, { stream: true })

                return handleText(text, stateRef, connectedRef).pipe(
                  Effect.andThen(() => readAllChunks(reader, decoder, stateRef, connectedRef)),
                )
              }),
              Effect.ignore,
            )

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
                const stateRef = yield* Ref.make<SseParserState>(emptyParserState)
                const connectedRef = yield* Ref.make(false)
                const decoder = new TextDecoder()

                yield* Effect.acquireUseRelease(
                  Effect.sync(() => body.getReader()),
                  (reader) => readAllChunks(reader, decoder, stateRef, connectedRef),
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

            const failures = yield* Ref.updateAndGet(failureCountRef, (count) => count + 1)

            const statusEvent =
              failures >= offlineThreshold
                ? WorkspaceEvent.cases.Offline.make({})
                : WorkspaceEvent.cases.Reconnecting.make({})

            yield* Queue.offer(queue, statusEvent)

            const delayMs = computeReconnectDelayMs(failures, initialDelayMs, maxDelayMs)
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

function stripLeadingSpace(value: string): string {
  return value.startsWith(" ") ? value.slice(1) : value
}

function buildEventsUrl(baseUrl: string, workspaceId: WorkspaceId): string {
  const normalizedBase = baseUrl.replace(/\/+$/, "")

  return `${normalizedBase}/api/workspaces/${encodeURIComponent(workspaceId)}/events`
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
