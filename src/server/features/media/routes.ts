import { Effect } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { MAX_MEDIA_BYTE_SIZE } from "../../../shared/api/contracts.ts"
import { MediaService } from "../../services.ts"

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
        const declaredLength = Number(request.headers["content-length"] ?? "")

        if (Number.isFinite(declaredLength) && declaredLength > MAX_MEDIA_BYTE_SIZE) {
          return HttpServerResponse.text(
            `Image size must be between 1 byte and ${MAX_MEDIA_BYTE_SIZE} bytes`,
            { status: 413 },
          )
        }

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
              headers: {
                "cache-control": "public, max-age=31536000, immutable",
                "x-content-type-options": "nosniff",
                "content-security-policy": "default-src 'none'; sandbox",
              },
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
