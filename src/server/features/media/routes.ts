import { ByteSize, Effect, Match, Predicate, Result } from "effect"
import {
  HttpRouter,
  HttpServerError,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http"
import { MAX_MEDIA_BYTE_SIZE } from "../../../shared/api/contracts.ts"
import type {
  InvalidMediaError,
  MediaNotFoundError,
  WorkspaceStorageError,
} from "../../../shared/domain/workspace.ts"
import { MediaService } from "../../services.ts"

interface MediaServeRoutesOptions {
  readonly privateCache?: boolean | undefined
}

export const MediaUploadRoutes = HttpRouter.use((router) =>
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

        const pendingResult = yield* Effect.result(media.assertPendingUpload(assetId))

        if (Result.isFailure(pendingResult)) {
          return yield* mapUploadFailure(pendingResult.failure)
        }

        const bodyResult = yield* request.arrayBuffer.pipe(
          Effect.provideService(HttpServerRequest.MaxBodySize, ByteSize.bytes(MAX_MEDIA_BYTE_SIZE)),
          Effect.result,
        )

        if (Result.isFailure(bodyResult)) {
          return isBodyTooLarge(bodyResult.failure)
            ? HttpServerResponse.text(
                `Image size must be between 1 byte and ${MAX_MEDIA_BYTE_SIZE} bytes`,
                { status: 413 },
              )
            : HttpServerResponse.text("Failed to read upload body", { status: 400 })
        }

        const contentType = request.headers["content-type"] ?? null

        const uploadResult = yield* Effect.result(
          media.upload(assetId, new Uint8Array(bodyResult.success), contentType),
        )

        if (Result.isFailure(uploadResult)) {
          return yield* mapUploadFailure(uploadResult.failure)
        }

        return HttpServerResponse.empty({ status: 204 })
      }),
    )
  }),
)

export function createMediaServeRoutes(options: MediaServeRoutesOptions = {}) {
  const cacheControl = options.privateCache
    ? "private, max-age=31536000, immutable"
    : "public, max-age=31536000, immutable"

  return HttpRouter.use((router) =>
    Effect.gen(function* () {
      const media = yield* MediaService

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
                  "cache-control": cacheControl,
                  "x-content-type-options": "nosniff",
                  "content-security-policy": "default-src 'none'; sandbox",
                },
              }),
            ),
            Effect.catchTags({
              MediaNotFoundError: () =>
                Effect.succeed(HttpServerResponse.text("Media object not found", { status: 404 })),
              WorkspaceStorageError: (err) =>
                Effect.logError("Media read storage failure", err).pipe(
                  Effect.as(HttpServerResponse.text("Media storage failure", { status: 500 })),
                ),
            }),
          )
        }),
      )
    }),
  )
}

function isBodyTooLarge(error: HttpServerError.HttpServerError): boolean {
  return (
    Predicate.isTagged(error.reason, "RequestParseError") && error.reason.reason === "BodyTooLarge"
  )
}

function mapUploadFailure(
  error: InvalidMediaError | MediaNotFoundError | WorkspaceStorageError,
): Effect.Effect<HttpServerResponse.HttpServerResponse> {
  return Match.value(error).pipe(
    Match.tagsExhaustive({
      InvalidMediaError: (err) =>
        Effect.succeed(HttpServerResponse.text(err.reason, { status: 400 })),
      MediaNotFoundError: () =>
        Effect.succeed(HttpServerResponse.text("Media asset not found", { status: 404 })),
      WorkspaceStorageError: (err) =>
        Effect.logError("Media upload storage failure", err).pipe(
          Effect.as(HttpServerResponse.text("Media storage failure", { status: 500 })),
        ),
    }),
  )
}
