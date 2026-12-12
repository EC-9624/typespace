import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Stream } from "effect"
import { FetchHttpClient } from "effect/http"
import { TestClock } from "effect/testing"
import { CLIENT_ID_HEADER, WorkspaceChangeEvent } from "@typespace/shared/api/contracts"
import { defaultWorkspaceId } from "@typespace/shared/domain/document"
import {
  WorkspaceEvent,
  WorkspaceEventsClient,
  httpWorkspaceEventsLayer,
  noopWorkspaceEventsLayer,
  parseSseChunk,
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

describe("parseSseChunk", () => {
  it("parses connected, workspace_change, and ignores keepalive comment lines", () => {
    const raw = [
      ": keepalive",
      "",
      "event: connected",
      `data: {"workspaceId":"${defaultWorkspaceId}"}`,
      "",
      "event: workspace_change",
      `data: ${JSON.stringify(makeChangeEvent())}`,
      "",
      "",
    ].join("\n")

    const result = parseSseChunk(raw)

    expect(result.frames).toEqual([
      { event: "connected", data: `{"workspaceId":"${defaultWorkspaceId}"}` },
      { event: "workspace_change", data: JSON.stringify(makeChangeEvent()) },
    ])
    expect(result.state.remainder).toBe("")
  })

  it("reassembles frames split across chunk boundaries and CRLF endings", () => {
    const first = parseSseChunk("event: workspace_cha")
    const second = parseSseChunk("nge\r\ndata: {\"a\":1}\r\n", first.state)
    const third = parseSseChunk("data: {\"b\":2}\r\n\r\n", second.state)

    expect(first.frames).toEqual([])
    expect(second.frames).toEqual([])
    expect(third.frames).toEqual([
      {
        event: "workspace_change",
        data: "{\"a\":1}\n{\"b\":2}",
      },
    ])
  })
})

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

      const mockFetch: typeof globalThis.fetch = Object.assign(
        (input: string | URL | globalThis.Request, init?: RequestInit) => {
          const request = new Request(input, init)
          capturedRequests.push(request)

          return Promise.resolve(
            makeSseResponse([
              `: keepalive\n\nevent: connected\ndata: {"workspaceId":"${defaultWorkspaceId}"}\n\n`,
              `event: workspace_change\ndata: ${JSON.stringify(selfChange)}\n\n`,
              `event: workspace_change\ndata: ${JSON.stringify(remoteChange)}\n\n`,
            ]),
          )
        },
        { preconnect: globalThis.fetch.preconnect },
      )

      const layer = httpWorkspaceEventsLayer({
        baseUrl: "http://localhost:3001",
        workspaceId: defaultWorkspaceId,
        clientId: "tab-self",
        apiToken: "my-secret",
      }).pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, mockFetch)))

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

      const mockFetch: typeof globalThis.fetch = Object.assign(
        () =>
          Promise.resolve(
            makeSseResponse([
              `event: connected\ndata: {"workspaceId":"${defaultWorkspaceId}"}\n\n`,
              "event: workspace_change\ndata: {not-valid-json\n\n",
              `event: workspace_change\ndata: ${JSON.stringify(validChange)}\n\n`,
            ]),
          ),
        { preconnect: globalThis.fetch.preconnect },
      )

      const layer = httpWorkspaceEventsLayer({
        baseUrl: "http://localhost:3001",
        workspaceId: defaultWorkspaceId,
        clientId: "tab-self",
      }).pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, mockFetch)))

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

  it.effect("reconnects with bounded exponential backoff and transitions Reconnecting -> Offline -> Connected", () =>
    Effect.gen(function* () {
      const attempts = { count: 0 }

      const mockFetch: typeof globalThis.fetch = Object.assign(
        () => {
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
        { preconnect: globalThis.fetch.preconnect },
      )

      const layer = httpWorkspaceEventsLayer({
        baseUrl: "http://localhost:3001",
        workspaceId: defaultWorkspaceId,
        clientId: "tab-self",
        initialReconnectDelayMs: 100,
        maxReconnectDelayMs: 250,
        offlineThreshold: 3,
      }).pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, mockFetch)))

      const fiber = yield* Effect.gen(function* () {
        const client = yield* WorkspaceEventsClient

        return yield* client.stream.pipe(Stream.take(4), Stream.runCollect)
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
})
