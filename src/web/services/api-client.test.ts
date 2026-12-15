import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { CLIENT_ID_HEADER } from "../../shared/api/contracts.ts"
import { defaultWorkspaceId } from "../../shared/domain/document.ts"
import {
  TypespaceApiClient,
  TypespaceApiClientLayer,
  clientId,
  typespaceHttpClientLayer,
} from "./api-client.ts"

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

describe("clientId", () => {
  it("exposes a stable non-empty per-session identifier", () => {
    expect(clientId.length).toBeGreaterThan(0)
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

  it.effect("defaults to the module clientId and omits Authorization when no apiToken is provided", () =>
    Effect.gen(function* () {
      const captured: Array<Request> = []

      const layer = typespaceHttpClientLayer("http://localhost").pipe(
        Layer.provide(Layer.succeed(FetchHttpClient.Fetch, makeMockFetch(captured))),
      )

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

  it.effect("never leaks clientId or Bearer headers to external or prefix-spoofed URLs", () =>
    Effect.gen(function* () {
      const captured: Array<Request> = []

      const layer = typespaceHttpClientLayer("http://localhost", {
        clientId: "tab-custom-123",
        apiToken: "secret-token",
      }).pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, makeMockFetch(captured))))

      yield* Effect.gen(function* () {
        const http = yield* HttpClient.HttpClient
        yield* http.execute(HttpClientRequest.put("https://s3.example.com/presigned?sig=abc"))
        yield* http.execute(HttpClientRequest.put("http://localhost.evil.com/steal"))
      }).pipe(Effect.provide(layer))

      expect(
        captured.map((req) => ({
          url: req.url,
          clientIdHeader: req.headers.get(CLIENT_ID_HEADER),
          authHeader: req.headers.get("authorization"),
        })),
      ).toEqual([
        {
          url: "https://s3.example.com/presigned?sig=abc",
          clientIdHeader: null,
          authHeader: null,
        },
        {
          url: "http://localhost.evil.com/steal",
          clientIdHeader: null,
          authHeader: null,
        },
      ])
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
