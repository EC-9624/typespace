import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { TestClock } from "effect/testing"
import { CLIENT_ID_HEADER } from "../../shared/api/contracts.ts"
import { defaultWorkspaceId } from "../../shared/domain/document.ts"
import {
  TypespaceApiClient,
  TypespaceApiClientLayer,
  clientId,
  generateClientId,
  typespaceHttpClientLayer,
} from "./api-client.ts"

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function makeMockFetch(captured: Array<Request>): typeof globalThis.fetch {
  return Object.assign(
    (input: string | URL | globalThis.Request, init?: RequestInit) => {
      captured.push(new Request(input, init))

      return Promise.resolve(
        new Response(JSON.stringify({ folders: [], pages: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      )
    },
    { preconnect: globalThis.fetch.preconnect },
  )
}

function withPatchedProperty<A, E, R>(
  key: "crypto" | "location",
  descriptor: PropertyDescriptor,
  effect: Effect.Effect<A, E, R>,
) {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = Object.getOwnPropertyDescriptor(globalThis, key)
      Object.defineProperty(globalThis, key, descriptor)

      return previous
    }),
    () => effect,
    (previous) =>
      Effect.sync(() => {
        if (previous) {
          Object.defineProperty(globalThis, key, previous)

          return
        }

        Reflect.deleteProperty(globalThis, key)
      }),
  )
}

describe("generateClientId", () => {
  it("generates an RFC 4122 v4 UUID using crypto.randomUUID when available", () => {
    expect(generateClientId()).toMatch(UUID_V4_PATTERN)
  })

  it.effect("falls back to crypto.getRandomValues when crypto.randomUUID is unavailable", () => {
    const getRandomValues = globalThis.crypto.getRandomValues.bind(globalThis.crypto)

    return withPatchedProperty(
      "crypto",
      {
        value: { getRandomValues },
        configurable: true,
        writable: true,
      },
      Effect.sync(() => {
        expect(generateClientId()).toMatch(UUID_V4_PATTERN)
      }),
    )
  })
})

describe("clientId", () => {
  it("exposes a stable non-empty per-session identifier", () => {
    expect(clientId).toMatch(UUID_V4_PATTERN)
  })
})

describe("typespaceHttpClientLayer", () => {
  it.effect("prepends baseUrl and attaches clientId and Bearer headers to relative and same-origin requests", () =>
    Effect.gen(function* () {
      const captured: Array<Request> = []

      const layer = typespaceHttpClientLayer("http://localhost/", {
        clientId: "tab-custom-123",
        apiToken: "secret-token",
      }).pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, makeMockFetch(captured))))

      yield* Effect.gen(function* () {
        const http = yield* HttpClient.HttpClient
        yield* http.execute(HttpClientRequest.get("/api/workspaces/default/tree"))
        yield* http.execute(HttpClientRequest.put("http://localhost/api/media/upload/1"))
      }).pipe(Effect.provide(layer))

      expect(
        captured.map((req) => ({
          url: req.url,
          clientIdHeader: req.headers.get(CLIENT_ID_HEADER),
          authHeader: req.headers.get("authorization"),
        })),
      ).toEqual([
        {
          url: "http://localhost/api/workspaces/default/tree",
          clientIdHeader: "tab-custom-123",
          authHeader: "Bearer secret-token",
        },
        {
          url: "http://localhost/api/media/upload/1",
          clientIdHeader: "tab-custom-123",
          authHeader: "Bearer secret-token",
        },
      ])
    }),
  )

  it.effect("matches normalized same-origin default ports, queries, hashes, and base subpaths", () =>
    Effect.gen(function* () {
      const captured: Array<Request> = []

      const layer = typespaceHttpClientLayer("http://localhost:80/app/", {
        clientId: "tab-norm",
        apiToken: "secret-token",
      }).pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, makeMockFetch(captured))))

      yield* Effect.gen(function* () {
        const http = yield* HttpClient.HttpClient
        yield* http.execute(HttpClientRequest.get("http://localhost/app?v=1#top"))
        yield* http.execute(HttpClientRequest.get("http://localhost:80/app/api/pages"))
        yield* http.execute(HttpClientRequest.get("http://localhost/app-other/api/pages"))
      }).pipe(Effect.provide(layer))

      expect(
        captured.map((req) => ({
          url: req.url,
          authHeader: req.headers.get("authorization"),
        })),
      ).toEqual([
        { url: "http://localhost/app?v=1#top", authHeader: "Bearer secret-token" },
        { url: "http://localhost/app/api/pages", authHeader: "Bearer secret-token" },
        { url: "http://localhost/app-other/api/pages", authHeader: null },
      ])
    }),
  )

  it.effect("defaults to module clientId and omits Authorization when apiToken is missing or whitespace", () =>
    Effect.gen(function* () {
      const captured: Array<Request> = []

      const layer = typespaceHttpClientLayer("http://localhost", {
        apiToken: "   \t  ",
      }).pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, makeMockFetch(captured))))

      yield* Effect.gen(function* () {
        const http = yield* HttpClient.HttpClient
        yield* http.execute(HttpClientRequest.get("/api/workspaces/default/tree"))
      }).pipe(Effect.provide(layer))

      expect({
        clientIdHeader: captured[0]?.headers.get(CLIENT_ID_HEADER),
        authHeader: captured[0]?.headers.get("authorization"),
      }).toEqual({
        clientIdHeader: clientId,
        authHeader: null,
      })
    }),
  )

  it.effect("supports empty baseUrl for root-relative requests without leaking auth to absolute origins", () => {
    const captured: Array<Request> = []

    const layer = typespaceHttpClientLayer("", {
      clientId: "tab-empty-base",
      apiToken: "secret-token",
    }).pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, makeMockFetch(captured))))

    return withPatchedProperty(
      "location",
      {
        value: { origin: "http://localhost", pathname: "/" },
        configurable: true,
        writable: true,
      },
      Effect.gen(function* () {
        yield* Effect.gen(function* () {
          const http = yield* HttpClient.HttpClient
          yield* http.execute(HttpClientRequest.get("/api/workspaces/default/tree"))
          yield* http.execute(HttpClientRequest.get("http://localhost/api/workspaces/default/tree"))
        }).pipe(Effect.provide(layer))

        expect(
          captured.map((req) => ({
            url: req.url,
            clientIdHeader: req.headers.get(CLIENT_ID_HEADER),
            authHeader: req.headers.get("authorization"),
          })),
        ).toEqual([
          {
            url: "http://localhost/api/workspaces/default/tree",
            clientIdHeader: "tab-empty-base",
            authHeader: "Bearer secret-token",
          },
          {
            url: "http://localhost/api/workspaces/default/tree",
            clientIdHeader: null,
            authHeader: null,
          },
        ])
      }),
    )
  })

  it.effect("rejects protocol-relative //evil.com and backslash /\\evil.com URLs without leaking auth or trace headers", () => {
    const captured: Array<Request> = []

    const layer = typespaceHttpClientLayer("http://localhost", {
      clientId: "tab-custom-123",
      apiToken: "secret-token",
    }).pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, makeMockFetch(captured))))

    return withPatchedProperty(
      "location",
      {
        value: { origin: "http://localhost", pathname: "/" },
        configurable: true,
        writable: true,
      },
      Effect.gen(function* () {
        yield* Effect.gen(function* () {
          const http = yield* HttpClient.HttpClient
          yield* http.execute(HttpClientRequest.put("https://s3.example.com/presigned?sig=abc"))
          yield* http.execute(HttpClientRequest.put("http://localhost.evil.com/steal"))
          yield* http.execute(HttpClientRequest.get("//evil.com/steal"))
          yield* http.execute(HttpClientRequest.get("/\\evil.com/steal"))
        }).pipe(Effect.withSpan("external-upload-span"), Effect.provide(layer))

        expect(
          captured.map((req) => ({
            url: req.url,
            clientIdHeader: req.headers.get(CLIENT_ID_HEADER),
            authHeader: req.headers.get("authorization"),
            traceparent: req.headers.get("traceparent"),
            b3: req.headers.get("b3"),
          })),
        ).toEqual([
          {
            url: "https://s3.example.com/presigned?sig=abc",
            clientIdHeader: null,
            authHeader: null,
            traceparent: null,
            b3: null,
          },
          {
            url: "http://localhost.evil.com/steal",
            clientIdHeader: null,
            authHeader: null,
            traceparent: null,
            b3: null,
          },
          {
            url: "http://evil.com/steal",
            clientIdHeader: null,
            authHeader: null,
            traceparent: null,
            b3: null,
          },
          {
            url: "http://evil.com/steal",
            clientIdHeader: null,
            authHeader: null,
            traceparent: null,
            b3: null,
          },
        ])
      }),
    )
  })

  it.effect("times out hung requests waiting on response headers", () =>
    Effect.gen(function* () {
      const hungFetch: typeof globalThis.fetch = Object.assign(
        (_input: string | URL | globalThis.Request, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(new DOMException("Aborted", "AbortError"))
            })
          }),
        { preconnect: globalThis.fetch.preconnect },
      )

      const layer = typespaceHttpClientLayer("http://localhost", {
        timeout: "100 millis",
      }).pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, hungFetch)))

      const fiber = yield* Effect.gen(function* () {
        const http = yield* HttpClient.HttpClient

        return yield* Effect.flip(http.execute(HttpClientRequest.get("/api/workspaces/default/tree")))
      }).pipe(Effect.provide(layer), Effect.forkScoped)

      yield* TestClock.adjust("100 millis")
      const err = yield* Fiber.join(fiber)

      expect(err.reason._tag).toBe("TransportError")
    }),
  )
})

describe("TypespaceApiClientLayer", () => {
  it.effect("builds a typed HttpApi client from HttpClient in context", () =>
    Effect.gen(function* () {
      const captured: Array<Request> = []

      const httpLayer = typespaceHttpClientLayer("http://localhost", {
        clientId: "tab-api-1",
        apiToken: "api-secret",
      }).pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, makeMockFetch(captured))))

      const apiLayer = TypespaceApiClientLayer.pipe(Layer.provide(httpLayer))

      const tree = yield* Effect.gen(function* () {
        const api = yield* TypespaceApiClient

        return yield* api.workspaces.getTree({ params: { wsId: defaultWorkspaceId } })
      }).pipe(Effect.provide(apiLayer))

      expect(tree).toEqual({ folders: [], pages: [] })
      expect({
        url: captured[0]?.url,
        clientIdHeader: captured[0]?.headers.get(CLIENT_ID_HEADER),
        authHeader: captured[0]?.headers.get("authorization"),
      }).toEqual({
        url: `http://localhost/api/workspaces/${defaultWorkspaceId}/tree`,
        clientIdHeader: "tab-api-1",
        authHeader: "Bearer api-secret",
      })
    }),
  )
})
