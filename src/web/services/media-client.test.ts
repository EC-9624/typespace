import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Option } from "effect"
import { FetchHttpClient, HttpRouter } from "effect/http"
import { sqliteDbLayer } from "../../server/db/client.ts"
import { createTypespaceAppLayer } from "../../server/http/router.ts"
import { defaultWorkspaceId } from "../../shared/domain/document.ts"
import { TypespaceApiClientLayer, typespaceHttpClientLayer } from "./api-client.ts"
import { ClientMediaService, httpMediaClientLayer, localMediaClientLayer } from "./media-client.ts"

function withHttpMediaEnv<A, E, R>(
  use: Effect.Effect<A, E, R | ClientMediaService>,
  apiToken?: string | undefined,
) {
  return Effect.acquireUseRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(
        createTypespaceAppLayer(apiToken !== undefined ? { apiToken } : undefined).pipe(
          Layer.provide(sqliteDbLayer(":memory:")),
        ),
        { disableLogger: true },
      ),
    ),
    (app) => {
      const mockFetch: typeof globalThis.fetch = Object.assign(
        (input: string | URL | globalThis.Request, init?: RequestInit) =>
          app.handler(new Request(input, init)),
        { preconnect: globalThis.fetch.preconnect },
      )

      const httpClientLayer = typespaceHttpClientLayer(
        "http://localhost",
        apiToken !== undefined ? { apiToken } : undefined,
      ).pipe(Layer.provide(Layer.succeed(FetchHttpClient.Fetch, mockFetch)))

      const apiLayer = TypespaceApiClientLayer.pipe(Layer.provideMerge(httpClientLayer))

      const mediaLayer = httpMediaClientLayer(defaultWorkspaceId).pipe(Layer.provide(apiLayer))

      return use.pipe(Effect.provide(mediaLayer))
    },
    (app) => Effect.promise(() => app.dispose()),
  )
}

describe("localMediaClientLayer", () => {
  it.effect("returns none without network calls", () =>
    Effect.gen(function* () {
      const media = yield* ClientMediaService
      const file = new File([new Uint8Array([137, 80, 78, 71])], "photo.png", { type: "image/png" })
      const uploaded = yield* media.uploadImage(file)

      expect(Option.isNone(uploaded)).toBe(true)
    }).pipe(Effect.provide(localMediaClientLayer)),
  )
})

describe("httpMediaClientLayer", () => {
  it.effect("presigns, uploads bytes, confirms, and returns publicUrl", () =>
    withHttpMediaEnv(
      Effect.gen(function* () {
        const media = yield* ClientMediaService
        const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
        const file = new File([pngBytes], "photo.png", { type: "image/png" })
        const uploaded = yield* media.uploadImage(file)
        const publicUrl = Option.getOrThrow(uploaded)

        expect(publicUrl.startsWith("/media/")).toBe(true)
        expect(publicUrl.endsWith(".png")).toBe(true)
      }),
    ),
  )

  it.effect("falls back to none when server rejects unsupported media type", () =>
    withHttpMediaEnv(
      Effect.gen(function* () {
        const media = yield* ClientMediaService
        const file = new File([new Uint8Array([1, 2, 3])], "bad.svg", { type: "image/svg+xml" })
        const uploaded = yield* media.uploadImage(file)

        expect(Option.isNone(uploaded)).toBe(true)
      }),
    ),
  )

  it.effect("sends Bearer auth on PUT /api/media/upload/:id when apiToken is configured", () =>
    withHttpMediaEnv(
      Effect.gen(function* () {
        const media = yield* ClientMediaService
        const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])
        const file = new File([pngBytes], "secure.png", { type: "image/png" })
        const uploaded = yield* media.uploadImage(file)
        const publicUrl = Option.getOrThrow(uploaded)

        expect(publicUrl.startsWith("/media/")).toBe(true)
      }),
      "secret-token",
    ),
  )
})
