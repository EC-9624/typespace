import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Stream } from "effect"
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

  it.effect("reconnects with bounded exponential backoff and resets failures after Connected", () =>
    Effect.gen(function* () {
      const attempts = { count: 0 }

      const layer = makeEventsLayer({
        onFetch: () => {
          attempts.count += 1

          if (attempts.count <= 3) {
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

        return yield* client.stream.pipe(Stream.take(5), Stream.runCollect)
      }).pipe(Effect.provide(layer), Effect.forkScoped)

      // Attempt 1 fails immediately -> sleeps 100ms (still 1 attempt at 99ms)
      yield* TestClock.adjust("99 millis")
      const attemptsBeforeFirstRetry = attempts.count
      yield* TestClock.adjust("1 millis")
      // Attempt 2 fails -> sleeps 200ms
      yield* TestClock.adjust("200 millis")
      // Attempt 3 fails -> Offline, sleeps min(400, 250) = 250ms
      yield* TestClock.adjust("250 millis")

      const collected = yield* Fiber.join(fiber)

      expect(collected).toEqual([
        WorkspaceEvent.cases.Reconnecting.make({}),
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
        totalAttempts: 4,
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
})
