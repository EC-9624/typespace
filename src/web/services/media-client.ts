import { Context, Effect, Layer, Option, Schema } from "effect"
import { HttpBody, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { AllowedMediaMime, MAX_MEDIA_BYTE_SIZE } from "../../shared/api/contracts.ts"
import { type WorkspaceId, defaultWorkspaceId } from "../../shared/domain/document.ts"
import { InvalidMediaError } from "../../shared/domain/workspace.ts"
import { TypespaceApiClient } from "./api-client.ts"

const decodeAllowedMediaMime = Schema.decodeUnknownEffect(AllowedMediaMime)

export class ClientMediaService extends Context.Service<
  ClientMediaService,
  {
    readonly uploadImage: (file: File) => Effect.Effect<Option.Option<string>>
  }
>()("@typespace/ClientMedia") {}

export const localMediaClientLayer: Layer.Layer<ClientMediaService> = Layer.succeed(
  ClientMediaService,
  ClientMediaService.of({
    uploadImage: () => Effect.succeedNone,
  }),
)

export function httpMediaClientLayer(
  workspaceId: WorkspaceId = defaultWorkspaceId,
): Layer.Layer<ClientMediaService, never, TypespaceApiClient | HttpClient.HttpClient> {
  return Layer.effect(
    ClientMediaService,
    Effect.gen(function* () {
      const client = yield* TypespaceApiClient
      const httpClient = yield* HttpClient.HttpClient
      const scopedHttpClient = httpClient.pipe(HttpClient.withScope)

      const uploadImage = Effect.fn("ClientMedia.uploadImage")(
        function* (file: File) {
          const mimeType = yield* decodeAllowedMediaMime(file.type).pipe(
            Effect.mapError(
              () => new InvalidMediaError({ reason: `Unsupported media type: ${file.type}` }),
            ),
          )

          if (!Number.isFinite(file.size) || file.size < 1 || file.size > MAX_MEDIA_BYTE_SIZE) {
            return yield* new InvalidMediaError({
              reason: `Media file size ${file.size} must be between 1 and ${MAX_MEDIA_BYTE_SIZE} bytes`,
            })
          }

          const presigned = yield* client.media.presign({
            payload: {
              workspaceId,
              mimeType,
              byteSize: file.size,
            },
          })

          const uploadRequest = HttpClientRequest.put(presigned.uploadUrl).pipe(
            HttpClientRequest.setBody(HttpBody.raw(file, { contentType: mimeType })),
          )

          yield* Effect.scoped(
            scopedHttpClient
              .execute(uploadRequest)
              .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk)),
          )

          yield* client.media.confirm({ params: { id: presigned.assetId } })

          return Option.some(presigned.publicUrl)
        },
        Effect.tapError((cause) => Effect.logWarning("ClientMedia.uploadImage failed", cause)),
        Effect.orElseSucceed(Option.none),
      )

      return ClientMediaService.of({ uploadImage })
    }),
  )
}
