import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { CLIENT_ID_HEADER } from "@typespace/shared/api/contracts"
import { defaultWorkspaceId } from "@typespace/shared/domain/document"
import { TypespaceApiClient, clientId, typespaceApiClientLayer } from "./api-client.ts"

describe("clientId", () => {
  it("exposes a stable non-empty per-session identifier", () => {
    expect(clientId.length).toBeGreaterThan(0)
  })
})

describe("typespaceApiClientLayer", () => {
  it.effect("attaches x-typespace-client-id and optional Authorization headers to API requests", () =>
    Effect.gen(function* () {
      const capturedHeaders: Array<Headers> = []

      const mockFetch: typeof globalThis.fetch = Object.assign(
        (input: string | URL | globalThis.Request, init?: RequestInit) => {
          const request = new Request(input, init)
          capturedHeaders.push(request.headers)

          return Promise.resolve(
            new Response(JSON.stringify({ folders: [], pages: [] }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          )
        },
        { preconnect: globalThis.fetch.preconnect },
      )

      const layer = typespaceApiClientLayer("http://localhost", {
        clientId: "tab-custom-123",
        apiToken: "secret-token",
      }).pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, mockFetch)))

      yield* Effect.gen(function* () {
        const api = yield* TypespaceApiClient
        yield* api.workspaces.getTree({ params: { wsId: defaultWorkspaceId } })
      }).pipe(Effect.provide(layer))

      expect({
        count: capturedHeaders.length,
        clientIdHeader: capturedHeaders[0]?.get(CLIENT_ID_HEADER),
        authHeader: capturedHeaders[0]?.get("authorization"),
      }).toEqual({
        count: 1,
        clientIdHeader: "tab-custom-123",
        authHeader: "Bearer secret-token",
      })
    }),
  )

  it.effect("defaults to the module clientId and omits Authorization when no apiToken is provided", () =>
    Effect.gen(function* () {
      const capturedHeaders: Array<Headers> = []

      const mockFetch: typeof globalThis.fetch = Object.assign(
        (input: string | URL | globalThis.Request, init?: RequestInit) => {
          const request = new Request(input, init)
          capturedHeaders.push(request.headers)

          return Promise.resolve(
            new Response(JSON.stringify({ folders: [], pages: [] }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          )
        },
        { preconnect: globalThis.fetch.preconnect },
      )

      const layer = typespaceApiClientLayer("http://localhost").pipe(
        Layer.provide(Layer.succeed(FetchHttpClient.Fetch, mockFetch)),
      )

      yield* Effect.gen(function* () {
        const api = yield* TypespaceApiClient
        yield* api.workspaces.getTree({ params: { wsId: defaultWorkspaceId } })
      }).pipe(Effect.provide(layer))

      expect({
        clientIdHeader: capturedHeaders[0]?.get(CLIENT_ID_HEADER),
        authHeader: capturedHeaders[0]?.get("authorization"),
      }).toEqual({
        clientIdHeader: clientId,
        authHeader: null,
      })
    }),
  )
})
