import { Context, Effect, Layer } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { HttpApiClient } from "effect/http-api"
import { CLIENT_ID_HEADER } from "../../shared/api/contracts.ts"
import { TypespaceApi } from "../../shared/api/typespace-api.ts"

type TypespaceClient = HttpApiClient.ForApi<typeof TypespaceApi>

interface TypespaceApiClientOptions {
  readonly clientId?: string | undefined
  readonly apiToken?: string | undefined
}

export const clientId: string = crypto.randomUUID()

export class TypespaceApiClient extends Context.Service<TypespaceApiClient, TypespaceClient>()(
  "@typespace/HttpApiClient",
) {}

export function typespaceHttpClientLayer(
  baseUrl: string,
  options: TypespaceApiClientOptions = {},
): Layer.Layer<HttpClient.HttpClient> {
  const normalizedBaseUrl = baseUrl.replace(/\/+$/, "")
  const resolvedClientId = options.clientId ?? clientId
  const token = options.apiToken?.trim() ?? ""

  return Layer.effect(
    HttpClient.HttpClient,
    Effect.gen(function* () {
      const httpClient = yield* HttpClient.HttpClient

      return httpClient.pipe(
        HttpClient.mapRequest((request) => {
          const isRelative = request.url.startsWith("/") && !request.url.startsWith("//")
          const isSameOrigin = isSameOriginUrl(request.url, normalizedBaseUrl)

          if (!isRelative && !isSameOrigin) return request

          const withUrl =
            isRelative && normalizedBaseUrl.length > 0
              ? HttpClientRequest.prependUrl(request, normalizedBaseUrl)
              : request

          const withClientId = HttpClientRequest.setHeader(
            withUrl,
            CLIENT_ID_HEADER,
            resolvedClientId,
          )

          return token.length > 0
            ? HttpClientRequest.bearerToken(withClientId, token)
            : withClientId
        }),
      )
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer))
}

export const TypespaceApiClientLayer: Layer.Layer<
  TypespaceApiClient,
  never,
  HttpClient.HttpClient
> = Layer.effect(TypespaceApiClient, HttpApiClient.make(TypespaceApi))

function isSameOriginUrl(url: string, normalizedBaseUrl: string): boolean {
  if (normalizedBaseUrl.length === 0) return false

  return (
    url === normalizedBaseUrl ||
    url.startsWith(`${normalizedBaseUrl}/`) ||
    url.startsWith(`${normalizedBaseUrl}?`) ||
    url.startsWith(`${normalizedBaseUrl}#`)
  )
}
