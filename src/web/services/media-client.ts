import { Context, Effect, Layer, Option } from "effect"
import { HttpBody, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { type WorkspaceId, defaultWorkspaceId } from "../../shared/domain/document.ts"
import { TypespaceApiClient } from "./api-client.ts"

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

      const uploadImage = Effect.fn("ClientMedia.uploadImage")(
        function* (file: File) {
          const presigned = yield* client.media.presign({
            payload: {
              workspaceId,
              mimeType: file.type,
              byteSize: file.size,
            },
          })

          const uploadRequest = HttpClientRequest.put(presigned.uploadUrl).pipe(
            HttpClientRequest.setBody(HttpBody.raw(file, { contentType: file.type })),
          )

          yield* httpClient
            .execute(uploadRequest)
            .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk))

          yield* client.media.confirm({ params: { id: presigned.assetId } })

          return Option.some(presigned.publicUrl)
        },
        Effect.orElseSucceed(Option.none),
      )

      return ClientMediaService.of({ uploadImage })
    }),
  )
}
