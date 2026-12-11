import { Effect } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { TypespaceApi } from "../../../shared/api/typespace-api.ts"
import { MediaService } from "../../services.ts"

export const MediaGroupLive = HttpApiBuilder.group(TypespaceApi, "media", (handlers) =>
  Effect.gen(function* () {
    const media = yield* MediaService

    return handlers
      .handle("presign", (req) => media.presign(req.payload))
      .handle("confirm", (req) => media.confirm(req.params.id))
  }),
)

export const MediaBinaryRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const media = yield* MediaService

    yield* router.add(
      "PUT",
      "/api/media/upload/:id",
      Effect.gen(function* () {
        const routeParams = yield* HttpRouter.params
        const assetId = routeParams.id

        if (!assetId) {
          return HttpServerResponse.text("Missing asset id", { status: 400 })
        }

        const request = yield* HttpServerRequest.HttpServerRequest
        const buffer = yield* request.arrayBuffer
        const contentType = request.headers["content-type"] ?? null

        return yield* media.upload(assetId, new Uint8Array(buffer), contentType).pipe(
          Effect.as(HttpServerResponse.empty({ status: 204 })),
          Effect.catchTags({
            InvalidMediaError: (err) =>
              Effect.succeed(HttpServerResponse.text(err.reason, { status: 400 })),
            MediaNotFoundError: () =>
              Effect.succeed(HttpServerResponse.text("Media asset not found", { status: 404 })),
            WorkspaceStorageError: () =>
              Effect.succeed(HttpServerResponse.text("Media storage failure", { status: 500 })),
          }),
        )
      }).pipe(
        Effect.orElseSucceed(() =>
          HttpServerResponse.text("Failed to read upload body", { status: 400 }),
        ),
      ),
    )

    yield* router.add(
      "GET",
      "/media/:wsId/:filename",
      Effect.gen(function* () {
        const routeParams = yield* HttpRouter.params
        const wsId = routeParams.wsId
        const filename = routeParams.filename

        if (!wsId || !filename) {
          return HttpServerResponse.text("Media object not found", { status: 404 })
        }

        return yield* media.readObject(`${wsId}/${filename}`).pipe(
          Effect.map((obj) =>
            HttpServerResponse.uint8Array(obj.bytes, {
              status: 200,
              contentType: obj.mimeType,
              headers: { "cache-control": "public, max-age=31536000, immutable" },
            }),
          ),
          Effect.catchTags({
            MediaNotFoundError: () =>
              Effect.succeed(HttpServerResponse.text("Media object not found", { status: 404 })),
            WorkspaceStorageError: () =>
              Effect.succeed(HttpServerResponse.text("Media storage failure", { status: 500 })),
          }),
        )
      }),
    )
  }),
)
