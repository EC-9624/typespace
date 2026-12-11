import { Context, Layer } from "effect"
import { FetchHttpClient } from "effect/http"
import { HttpApiClient } from "effect/http-api"
import { TypespaceApi } from "../../shared/api/typespace-api.ts"

type TypespaceClient = HttpApiClient.ForApi<typeof TypespaceApi>

export class TypespaceApiClient extends Context.Service<TypespaceApiClient, TypespaceClient>()(
  "@typespace/HttpApiClient",
) {}

export function typespaceApiClientLayer(baseUrl: string): Layer.Layer<TypespaceApiClient> {
  return Layer.effect(
    TypespaceApiClient,
    HttpApiClient.make(TypespaceApi, { baseUrl }),
  ).pipe(Layer.provide(FetchHttpClient.layer))
}
