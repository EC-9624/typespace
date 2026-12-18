import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Option } from "effect"
import { FetchHttpClient, HttpRouter } from "effect/http"
import { sqliteDbLayer } from "../../server/db/client.ts"
import { createTypespaceAppLayer } from "../../server/http/router.ts"
import { MAX_MEDIA_BYTE_SIZE } from "../../shared/api/contracts.ts"
import { defaultWorkspaceId } from "../../shared/domain/document.ts"
import { TypespaceApiClientLayer, typespaceHttpClientLayer } from "./api-client.ts"
import { ClientMediaService, httpMediaClientLayer, localMediaClientLayer } from "./media-client.ts"

const VALID_PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

interface HttpMediaEnvOptions {
  readonly serverApiToken?: string | undefined
  readonly clientApiToken?: string | undefined
  readonly onRequest?: ((req: Request) => Response | null) | undefined
  readonly capturedRequests?: Array<Request> | undefined
}

function withHttpMediaEnv<A, E, R>(
  use: Effect.Effect<A, E, R | ClientMediaService>,
  options: HttpMediaEnvOptions = {},
) {
  return Effect.acquireUseRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(
        createTypespaceAppLayer(
          options.serverApiToken !== undefined ? { apiToken: options.serverApiToken } : undefined,
        ).pipe(Layer.provide(sqliteDbLayer(":memory:"))),
        { disableLogger: true },
      ),
    ),
    (app) => {
      const mockFetch: typeof globalThis.fetch = Object.assign(
        (input: string | URL | globalThis.Request, init?: RequestInit) => {
          const req = new Request(input, init)
          options.capturedRequests?.push(req)

          const override = options.onRequest?.(req)

          if (override !== undefined && override !== null) {
            return Promise.resolve(override)
          }

          return app.handler(req)
        },
        { preconnect: globalThis.fetch.preconnect },
      )

      const httpClientLayer = typespaceHttpClientLayer(
        "http://localhost",
        options.clientApiToken !== undefined ? { apiToken: options.clientApiToken } : undefined,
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
        const file = new File([VALID_PNG_BYTES], "photo.png", { type: "image/png" })
        const uploaded = yield* media.uploadImage(file)
        const publicUrl = Option.getOrThrow(uploaded)

        expect(publicUrl.startsWith("/media/")).toBe(true)
        expect(publicUrl.endsWith(".png")).toBe(true)
      }),
    ),
  )

  it.effect("rejects unsupported MIME types locally before issuing presign", () => {
    const capturedRequests: Array<Request> = []

    return withHttpMediaEnv(
      Effect.gen(function* () {
        const media = yield* ClientMediaService
        const file = new File([new Uint8Array([1, 2, 3])], "bad.svg", { type: "image/svg+xml" })
        const uploaded = yield* media.uploadImage(file)

        expect(Option.isNone(uploaded)).toBe(true)
        expect(capturedRequests).toHaveLength(0)
      }),
      { capturedRequests },
    )
  })

  it.effect("rejects empty and oversized files locally before issuing presign", () => {
    const capturedRequests: Array<Request> = []

    return withHttpMediaEnv(
      Effect.gen(function* () {
        const media = yield* ClientMediaService
        const emptyFile = new File([], "empty.png", { type: "image/png" })

        const oversizedFile = new File([new Uint8Array(MAX_MEDIA_BYTE_SIZE + 1)], "huge.png", {
          type: "image/png",
        })

        expect(Option.isNone(yield* media.uploadImage(emptyFile))).toBe(true)
        expect(Option.isNone(yield* media.uploadImage(oversizedFile))).toBe(true)
        expect(capturedRequests).toHaveLength(0)
      }),
      { capturedRequests },
    )
  })

  it.effect("sends Bearer auth on PUT /api/media/upload/:id when apiToken is configured", () =>
    withHttpMediaEnv(
      Effect.gen(function* () {
        const media = yield* ClientMediaService
        const file = new File([VALID_PNG_BYTES], "secure.png", { type: "image/png" })
        const uploaded = yield* media.uploadImage(file)
        const publicUrl = Option.getOrThrow(uploaded)

        expect(publicUrl.startsWith("/media/")).toBe(true)
      }),
      { serverApiToken: "secret-token", clientApiToken: "secret-token" },
    ),
  )

  it.effect("returns none and skips confirm when step-2 PUT upload fails", () => {
    const capturedRequests: Array<Request> = []

    return withHttpMediaEnv(
      Effect.gen(function* () {
        const media = yield* ClientMediaService
        const file = new File([VALID_PNG_BYTES], "photo.png", { type: "image/png" })
        const uploaded = yield* media.uploadImage(file)

        expect(Option.isNone(uploaded)).toBe(true)
        expect(capturedRequests.map((req) => req.method)).toEqual(["POST", "PUT"])
      }),
      {
        capturedRequests,
        onRequest: (req) =>
          req.method === "PUT" ? new Response("Upload failed", { status: 500 }) : null,
      },
    )
  })

  it.effect("returns none when step-3 confirm fails", () => {
    const capturedRequests: Array<Request> = []

    return withHttpMediaEnv(
      Effect.gen(function* () {
        const media = yield* ClientMediaService
        const file = new File([VALID_PNG_BYTES], "photo.png", { type: "image/png" })
        const uploaded = yield* media.uploadImage(file)

        expect(Option.isNone(uploaded)).toBe(true)
        expect(capturedRequests.map((req) => req.method)).toEqual(["POST", "PUT", "POST"])
      }),
      {
        capturedRequests,
        onRequest: (req) =>
          req.url.endsWith("/confirm") ? new Response("Confirm failed", { status: 500 }) : null,
      },
    )
  })

  it.effect("returns none when server responds with 401 Unauthorized", () =>
    withHttpMediaEnv(
      Effect.gen(function* () {
        const media = yield* ClientMediaService
        const file = new File([VALID_PNG_BYTES], "secure.png", { type: "image/png" })
        const uploaded = yield* media.uploadImage(file)

        expect(Option.isNone(uploaded)).toBe(true)
      }),
      { serverApiToken: "secret-token", clientApiToken: "wrong-token" },
    ),
  )
})
