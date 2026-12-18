import { describe, expect, it } from "@effect/vitest"
import { Deferred, Effect, Exit, Fiber, Layer, Stream } from "effect"
import { FetchHttpClient } from "effect/http"
import { TestClock } from "effect/testing"
import { CLIENT_ID_HEADER, WorkspaceChangeEvent } from "../../shared/api/contracts.ts"
import { defaultWorkspaceId } from "../../shared/domain/document.ts"
import { typespaceHttpClientLayer } from "./api-client.ts"
import {
  WorkspaceEvent,
  WorkspaceEventsClient,
  httpWorkspaceEventsLayer,
  noopWorkspaceEventsLayer,
} from "./workspace-events.ts"

const encoder = new TextEncoder()

function makeSseResponse(chunks: ReadonlyArray<string>): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      chunks.forEach((chunk) => {
        controller.enqueue(encoder.encode(chunk))
      })
      controller.close()
    },
  })

  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  })
}

function makeOpenSseResponse(
  initialChunks: ReadonlyArray<string>,
  options: {
    readonly signal?: AbortSignal | undefined
    readonly onAbort?: (() => void) | undefined
    readonly onIdlePull?: (() => void) | undefined
  } = {},
): Response {
  const remaining = [...initialChunks]

  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const next = remaining.shift()

      if (next !== undefined) {
        controller.enqueue(encoder.encode(next))

        return
      }

      options.onIdlePull?.()
    },
  })

  options.signal?.addEventListener("abort", () => {
    options.onAbort?.()
  })

  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  })
}

function makeChangeEvent(overrides?: {
  readonly clientId?: string | null
  readonly entityId?: string
  readonly version?: number | null
}): WorkspaceChangeEvent {
  return WorkspaceChangeEvent.make({
    type: "page_saved",
    workspaceId: defaultWorkspaceId,
    entityId: overrides?.entityId ?? "page-1",
    version: overrides?.version !== undefined ? overrides.version : 2,
    clientId: overrides?.clientId !== undefined ? overrides.clientId : "other-client",
    timestamp: "2026-12-12T16:00:00.000Z",
  })
}

function makeEventsLayer(args: {
  readonly onFetch: (
    input: string | URL | globalThis.Request,
    init?: RequestInit,
  ) => Promise<Response>
  readonly clientId?: string | undefined
  readonly apiToken?: string | undefined
  readonly initialReconnectDelayMs?: number | undefined
  readonly maxReconnectDelayMs?: number | undefined
  readonly idleTimeoutMs?: number | undefined
  readonly jitterRatio?: number | undefined
}) {
  const fetchImpl: typeof globalThis.fetch = Object.assign(args.onFetch, {
    preconnect: globalThis.fetch.preconnect,
  })

  const httpLayer = typespaceHttpClientLayer("http://localhost:3001", {
    clientId: args.clientId,
    apiToken: args.apiToken,
  }).pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetchImpl)))

  return httpWorkspaceEventsLayer(defaultWorkspaceId, {
    clientId: args.clientId,
    initialReconnectDelayMs: args.initialReconnectDelayMs,
    maxReconnectDelayMs: args.maxReconnectDelayMs,
    idleTimeoutMs: args.idleTimeoutMs,
    jitterRatio: args.jitterRatio ?? 0,
  }).pipe(Layer.provide(httpLayer))
}

describe("noopWorkspaceEventsLayer", () => {
  it.effect("completes silently without emitting any events", () =>
    Effect.gen(function* () {
      const client = yield* WorkspaceEventsClient
      const collected = yield* Stream.runCollect(client.stream)

      expect(collected).toEqual([])
    }).pipe(Effect.provide(noopWorkspaceEventsLayer)),
  )
})

describe("httpWorkspaceEventsLayer", () => {
  it.effect("sends clientId and Bearer headers, emits Connected and RemoteChange, and filters self-echoes", () =>
    Effect.gen(function* () {
      const selfChange = makeChangeEvent({ clientId: "tab-self", entityId: "page-self" })
      const remoteChange = makeChangeEvent({ clientId: "tab-other", entityId: "page-remote" })
      const capturedRequests: Array<Request> = []

      const layer = makeEventsLayer({
        onFetch: (input, init) => {
          capturedRequests.push(new Request(input, init))

          return Promise.resolve(
            makeSseResponse([
              `: keepalive\n\nevent: connected\ndata: {"workspaceId":"${defaultWorkspaceId}"}\n\n`,
              `event: connected\ndata: {"workspaceId":"${defaultWorkspaceId}"}\n\n`,
              `event: workspace_change\ndata: ${JSON.stringify(selfChange)}\n\n`,
              `event: workspace_change\ndata: ${JSON.stringify(remoteChange)}\n\n`,
            ]),
          )
        },
        clientId: "tab-self",
        apiToken: "my-secret",
      })

      const collected = yield* Effect.gen(function* () {
        const client = yield* WorkspaceEventsClient

        return yield* client.stream.pipe(Stream.take(2), Stream.runCollect)
      }).pipe(Effect.provide(layer))

      expect(collected).toEqual([
        WorkspaceEvent.cases.Connected.make({}),
        WorkspaceEvent.cases.RemoteChange.make({ event: remoteChange }),
      ])
      expect({
        url: capturedRequests[0]?.url,
        clientIdHeader: capturedRequests[0]?.headers.get(CLIENT_ID_HEADER),
        authHeader: capturedRequests[0]?.headers.get("authorization"),
      }).toEqual({
        url: `http://localhost:3001/api/workspaces/${defaultWorkspaceId}/events`,
        clientIdHeader: "tab-self",
        authHeader: "Bearer my-secret",
      })
    }),
  )

  it.effect("ignores malformed workspace_change payloads without dropping subsequent valid events", () =>
    Effect.gen(function* () {
      const validChange = makeChangeEvent({ clientId: "tab-other", entityId: "page-valid" })

      const layer = makeEventsLayer({
        onFetch: () =>
          Promise.resolve(
            makeSseResponse([
              `event: connected\ndata: {"workspaceId":"${defaultWorkspaceId}"}\n\n`,
              "event: workspace_change\ndata: {not-valid-json\n\n",
              `event: workspace_change\ndata: ${JSON.stringify(validChange)}\n\n`,
            ]),
          ),
        clientId: "tab-self",
      })

      const collected = yield* Effect.gen(function* () {
        const client = yield* WorkspaceEventsClient

        return yield* client.stream.pipe(Stream.take(2), Stream.runCollect)
      }).pipe(Effect.provide(layer))

      expect(collected).toEqual([
        WorkspaceEvent.cases.Connected.make({}),
        WorkspaceEvent.cases.RemoteChange.make({ event: validChange }),
      ])
    }),
  )

  it.effect("handles Sse.Retry directives without disconnecting or reconnecting", () =>
    Effect.gen(function* () {
      const attempts = { count: 0 }
      const remoteChange = makeChangeEvent({ clientId: "tab-other", entityId: "page-after-retry" })

      const layer = makeEventsLayer({
        onFetch: () => {
          attempts.count += 1

          return Promise.resolve(
            makeSseResponse([
              `retry: 5000\n\nevent: connected\ndata: {"workspaceId":"${defaultWorkspaceId}"}\n\n`,
              `event: workspace_change\ndata: ${JSON.stringify(remoteChange)}\n\n`,
            ]),
          )
        },
        clientId: "tab-self",
      })

      const collected = yield* Effect.gen(function* () {
        const client = yield* WorkspaceEventsClient

        return yield* client.stream.pipe(Stream.take(2), Stream.runCollect)
      }).pipe(Effect.provide(layer))

      expect(collected).toEqual([
        WorkspaceEvent.cases.Connected.make({}),
        WorkspaceEvent.cases.RemoteChange.make({ event: remoteChange }),
      ])
      expect(attempts.count).toBe(1)
    }),
  )

  it.effect("reconnects with bounded exponential backoff, deduplicates statuses, and resets failures after Connected", () =>
    Effect.gen(function* () {
      const attempts = { count: 0 }

      const layer = makeEventsLayer({
        onFetch: () => {
          attempts.count += 1

          if (attempts.count <= 4) {
            return Promise.resolve(new Response("Unavailable", { status: 503 }))
          }

          return Promise.resolve(
            makeSseResponse([
              `event: connected\ndata: {"workspaceId":"${defaultWorkspaceId}"}\n\n`,
            ]),
          )
        },
        clientId: "tab-self",
        initialReconnectDelayMs: 100,
        maxReconnectDelayMs: 250,
      })

      const fiber = yield* Effect.gen(function* () {
        const client = yield* WorkspaceEventsClient

        return yield* client.stream.pipe(Stream.take(4), Stream.runCollect)
      }).pipe(Effect.provide(layer), Effect.forkScoped)

      // Attempt 1 fails immediately -> Reconnecting, sleeps 100ms (still 1 attempt at 99ms)
      yield* TestClock.adjust("99 millis")
      const attemptsBeforeFirstRetry = attempts.count
      yield* TestClock.adjust("1 millis")
      // Attempt 2 fails -> duplicate Reconnecting suppressed, sleeps 200ms
      yield* TestClock.adjust("200 millis")
      // Attempt 3 fails -> Offline, sleeps min(400, 250) = 250ms
      yield* TestClock.adjust("250 millis")
      // Attempt 4 fails -> duplicate Offline suppressed, sleeps 250ms
      yield* TestClock.adjust("250 millis")

      const collected = yield* Fiber.join(fiber)

      expect(collected).toEqual([
        WorkspaceEvent.cases.Reconnecting.make({}),
        WorkspaceEvent.cases.Offline.make({}),
        WorkspaceEvent.cases.Connected.make({}),
        WorkspaceEvent.cases.Reconnecting.make({}),
      ])
      expect({
        attemptsBeforeFirstRetry,
        totalAttempts: attempts.count,
      }).toEqual({
        attemptsBeforeFirstRetry: 1,
        totalAttempts: 5,
      })
    }),
  )

  it.effect("stops reconnecting and emits Offline on permanent 401 Unauthorized", () =>
    Effect.gen(function* () {
      const attempts = { count: 0 }

      const layer = makeEventsLayer({
        onFetch: () => {
          attempts.count += 1

          return Promise.resolve(new Response("Unauthorized", { status: 401 }))
        },
        clientId: "tab-self",
        initialReconnectDelayMs: 100,
        maxReconnectDelayMs: 250,
      })

      const collected = yield* Effect.gen(function* () {
        const client = yield* WorkspaceEventsClient

        return yield* Stream.runCollect(client.stream)
      }).pipe(Effect.provide(layer))

      yield* TestClock.adjust("10 seconds")

      expect(collected).toEqual([WorkspaceEvent.cases.Offline.make({})])
      expect(attempts.count).toBe(1)
    }),
  )

  it.effect("reconnects after TransportError network failures and invalid content-type responses", () =>
    Effect.gen(function* () {
      const attempts = { count: 0 }

      const layer = makeEventsLayer({
        onFetch: () => {
          attempts.count += 1

          if (attempts.count === 1) {
            return Promise.reject(new TypeError("Network unreachable"))
          }

          if (attempts.count === 2) {
            return Promise.resolve(
              new Response("<html>proxy page</html>", {
                status: 200,
                headers: { "content-type": "text/html" },
              }),
            )
          }

          return Promise.resolve(
            makeSseResponse([
              `event: connected\ndata: {"workspaceId":"${defaultWorkspaceId}"}\n\n`,
            ]),
          )
        },
        clientId: "tab-self",
        initialReconnectDelayMs: 100,
        maxReconnectDelayMs: 250,
      })

      const fiber = yield* Effect.gen(function* () {
        const client = yield* WorkspaceEventsClient

        return yield* client.stream.pipe(Stream.take(2), Stream.runCollect)
      }).pipe(Effect.provide(layer), Effect.forkScoped)

      yield* TestClock.adjust("100 millis")
      yield* TestClock.adjust("200 millis")

      const collected = yield* Fiber.join(fiber)

      expect(collected).toEqual([
        WorkspaceEvent.cases.Reconnecting.make({}),
        WorkspaceEvent.cases.Connected.make({}),
      ])
      expect(attempts.count).toBe(3)
    }),
  )

  it.effect("reconnects when an open stream exceeds idleTimeoutMs without receiving bytes", () =>
    Effect.gen(function* () {
      const idlePullReady = yield* Deferred.make<void>()
      const reconnectingReady = yield* Deferred.make<void>()
      const attempts = { count: 0 }
      const firstAborted = { value: false }

      const layer = makeEventsLayer({
        onFetch: (_input, init) => {
          attempts.count += 1

          if (attempts.count === 1) {
            return Promise.resolve(
              makeOpenSseResponse(
                [`event: connected\ndata: {"workspaceId":"${defaultWorkspaceId}"}\n\n`],
                {
                  signal: init?.signal ?? undefined,
                  onAbort: () => {
                    firstAborted.value = true
                  },
                  onIdlePull: () => {
                    Deferred.doneUnsafe(idlePullReady, Exit.void)
                  },
                },
              ),
            )
          }

          return Promise.resolve(
            makeSseResponse([
              `event: connected\ndata: {"workspaceId":"${defaultWorkspaceId}"}\n\n`,
            ]),
          )
        },
        clientId: "tab-self",
        idleTimeoutMs: 500,
        initialReconnectDelayMs: 100,
        maxReconnectDelayMs: 250,
      })

      const fiber = yield* Effect.gen(function* () {
        const client = yield* WorkspaceEventsClient

        return yield* client.stream.pipe(
          Stream.tap((event) =>
            WorkspaceEvent.guards.Reconnecting(event)
              ? Deferred.succeed(reconnectingReady, undefined)
              : Effect.void,
          ),
          Stream.take(3),
          Stream.runCollect,
        )
      }).pipe(Effect.provide(layer), Effect.forkScoped)

      // Wait until the first stream enters its silent pull with the idle timer armed.
      yield* Deferred.await(idlePullReady)
      yield* TestClock.adjust("500 millis")
      yield* Deferred.await(reconnectingReady)
      yield* TestClock.adjust("100 millis")

      const collected = yield* Fiber.join(fiber)

      expect(collected).toEqual([
        WorkspaceEvent.cases.Connected.make({}),
        WorkspaceEvent.cases.Reconnecting.make({}),
        WorkspaceEvent.cases.Connected.make({}),
      ])
      expect({ attempts: attempts.count, firstAborted: firstAborted.value }).toEqual({
        attempts: 2,
        firstAborted: true,
      })
    }),
  )

  it.effect("stops reconnecting cleanly when interrupted during backoff sleep", () =>
    Effect.gen(function* () {
      const attempts = { count: 0 }

      const layer = makeEventsLayer({
        onFetch: () => {
          attempts.count += 1

          return Promise.resolve(new Response("Unavailable", { status: 503 }))
        },
        clientId: "tab-self",
        initialReconnectDelayMs: 100,
        maxReconnectDelayMs: 250,
      })

      const fiber = yield* Effect.gen(function* () {
        const client = yield* WorkspaceEventsClient

        return yield* Stream.runDrain(client.stream)
      }).pipe(Effect.provide(layer), Effect.forkScoped)

      yield* TestClock.adjust("50 millis")
      yield* Fiber.interrupt(fiber)
      yield* TestClock.adjust("500 millis")

      expect(attempts.count).toBe(1)
    }),
  )

  it.effect("aborts an active open stream cleanly when interrupted", () =>
    Effect.gen(function* () {
      const connectedReady = yield* Deferred.make<void>()
      const aborted = { value: false }
      const attempts = { count: 0 }

      const layer = makeEventsLayer({
        onFetch: (_input, init) => {
          attempts.count += 1

          return Promise.resolve(
            makeOpenSseResponse(
              [`event: connected\ndata: {"workspaceId":"${defaultWorkspaceId}"}\n\n`],
              {
                signal: init?.signal ?? undefined,
                onAbort: () => {
                  aborted.value = true
                },
              },
            ),
          )
        },
        clientId: "tab-self",
        initialReconnectDelayMs: 100,
        maxReconnectDelayMs: 250,
      })

      const fiber = yield* Effect.gen(function* () {
        const client = yield* WorkspaceEventsClient

        return yield* client.stream.pipe(
          Stream.tap(() => Deferred.succeed(connectedReady, undefined)),
          Stream.runDrain,
        )
      }).pipe(Effect.provide(layer), Effect.forkScoped)

      yield* Deferred.await(connectedReady)
      yield* Fiber.interrupt(fiber)
      yield* TestClock.adjust("500 millis")

      expect({ attempts: attempts.count, aborted: aborted.value }).toEqual({
        attempts: 1,
        aborted: true,
      })
    }),
  )
})
