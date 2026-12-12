import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Option } from "effect"
import { FetchHttpClient, HttpRouter } from "effect/http"
import { TypespaceHttpLayer } from "@typespace/server/http/router"
import { InMemoryServerRepoLayer } from "@typespace/server/repos/in-memory-server-repo"
import { typespaceApiClientLayer } from "./api-client.ts"
import { ClientMediaService, httpMediaClientLayer, localMediaClientLayer } from "./media-client.ts"

function withHttpMediaEnv<A, E, R>(
  use: Effect.Effect<A, E, R | ClientMediaService>,
) {
  return Effect.acquireUseRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(TypespaceHttpLayer.pipe(Layer.provide(InMemoryServerRepoLayer)), {
        disableLogger: true,
      }),
    ),
    (app) => {
      const mockFetch: typeof globalThis.fetch = Object.assign(
        (input: string | URL | globalThis.Request, init?: RequestInit) =>
          app.handler(new Request(input, init)),
        { preconnect: globalThis.fetch.preconnect },
      )

      const fetchLayer = Layer.succeed(FetchHttpClient.Fetch, mockFetch)

      const clientLayer = typespaceApiClientLayer("http://localhost").pipe(
        Layer.provide(fetchLayer),
      )

      const mediaLayer = httpMediaClientLayer("http://localhost").pipe(
        Layer.provide(clientLayer),
      )

      return use.pipe(Effect.provide(Layer.merge(mediaLayer, fetchLayer)))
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
})
