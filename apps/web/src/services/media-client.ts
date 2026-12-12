import { Context, Effect, Layer, Option } from "effect"

import { FetchHttpClient } from "effect/http"

import { type WorkspaceId, defaultWorkspaceId } from "@typespace/shared/domain/document"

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
  baseUrl = "",
  workspaceId: WorkspaceId = defaultWorkspaceId,
): Layer.Layer<ClientMediaService, never, TypespaceApiClient> {
  return Layer.effect(
    ClientMediaService,
    Effect.gen(function* () {
      const client = yield* TypespaceApiClient

      const uploadImage = Effect.fn("ClientMedia.uploadImage")(function* (file: File) {
        const fetchImpl = yield* FetchHttpClient.Fetch

        return yield* Effect.gen(function* () {
          const presigned = yield* client.media.presign({
            payload: {
              workspaceId,
              mimeType: file.type,
              byteSize: file.size,
            },
          })

          const targetUrl = resolveUploadUrl(presigned.uploadUrl, baseUrl)

          const uploadRes = yield* Effect.tryPromise(() =>
            fetchImpl(targetUrl, {
              method: "PUT",
              headers: { "content-type": file.type },
              body: file,
            }),
          )

          if (!uploadRes.ok) return Option.none()

          yield* client.media.confirm({ params: { id: presigned.assetId } })

          return Option.some(presigned.publicUrl)
        }).pipe(Effect.orElseSucceed(Option.none))
      })

      return ClientMediaService.of({ uploadImage })
    }),
  )
}

function resolveUploadUrl(uploadUrl: string, baseUrl: string): string {
  if (uploadUrl.startsWith("/") && baseUrl.length > 0) {
    return new URL(uploadUrl, baseUrl).toString()
  }

  return uploadUrl
}
