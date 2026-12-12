import { Context, Layer } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { HttpApiClient } from "effect/http-api"
import { CLIENT_ID_HEADER } from "@typespace/shared/api/contracts"
import { TypespaceApi } from "@typespace/shared/api/typespace-api"

type TypespaceClient = HttpApiClient.ForApi<typeof TypespaceApi>

export interface TypespaceApiClientOptions {
  readonly clientId?: string | undefined
  readonly apiToken?: string | undefined
}

export const clientId: string = crypto.randomUUID()

export class TypespaceApiClient extends Context.Service<TypespaceApiClient, TypespaceClient>()(
  "@typespace/HttpApiClient",
) {}

export function typespaceApiClientLayer(
  baseUrl: string,
  options: TypespaceApiClientOptions = {},
): Layer.Layer<TypespaceApiClient> {
  const resolvedClientId = options.clientId ?? clientId
  const token = options.apiToken?.trim() ?? ""

  return Layer.effect(
    TypespaceApiClient,
    HttpApiClient.make(TypespaceApi, {
      baseUrl,
      transformClient: (httpClient) =>
        httpClient.pipe(
          HttpClient.mapRequest((request) => {
            const withClientId = HttpClientRequest.setHeader(
              request,
              CLIENT_ID_HEADER,
              resolvedClientId,
            )

            return token.length > 0
              ? HttpClientRequest.bearerToken(withClientId, token)
              : withClientId
          }),
        ),
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer))
}
