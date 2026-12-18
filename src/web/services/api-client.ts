import { Context, type Duration, Effect, Layer, Option, Result } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest, Url } from "effect/http"
import { HttpApiClient } from "effect/http-api"
import { CLIENT_ID_HEADER } from "../../shared/api/contracts.ts"
import { TypespaceApi } from "../../shared/api/typespace-api.ts"

const DEFAULT_REQUEST_TIMEOUT: Duration.Input = "15 seconds"
const SENTINEL_ORIGIN = "http://typespace.invalid"

type TypespaceClient = HttpApiClient.ForApi<typeof TypespaceApi>

interface TypespaceApiClientOptions {
  readonly clientId?: string | undefined
  readonly apiToken?: string | undefined
  readonly timeout?: Duration.Input | undefined
}

export function generateClientId(): string {
  if (typeof globalThis.crypto !== "undefined" && globalThis.crypto.randomUUID !== undefined) {
    return globalThis.crypto.randomUUID()
  }

  if (
    typeof globalThis.crypto !== "undefined" &&
    globalThis.crypto.getRandomValues !== undefined
  ) {
    const bytes = new Uint8Array(16)
    globalThis.crypto.getRandomValues(bytes)
    // Set RFC 4122 version 4 and variant bits for non-SecureContext LAN origins.
    bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40
    bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80

    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")

    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }

  return `client-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

export const clientId: string = generateClientId()

export class TypespaceApiClient extends Context.Service<TypespaceApiClient, TypespaceClient>()(
  "@typespace/HttpApiClient",
) {}

export function typespaceHttpClientLayer(
  baseUrl: string,
  options: TypespaceApiClientOptions = {},
): Layer.Layer<HttpClient.HttpClient> {
  const normalizedBaseUrl = baseUrl.trim().replace(/\/+$/, "")
  const parsedBaseUrl = parseAbsoluteUrl(normalizedBaseUrl)
  const resolvedClientId = options.clientId ?? clientId
  const token = options.apiToken?.trim() ?? ""
  const requestTimeout = options.timeout ?? DEFAULT_REQUEST_TIMEOUT

  return Layer.effect(
    HttpClient.HttpClient,
    Effect.gen(function* () {
      const httpClient = yield* HttpClient.HttpClient

      return httpClient.pipe(
        HttpClient.mapRequest((request) => {
          const target = classifyRequestTarget(request.url, parsedBaseUrl)

          if (target === "external") return request

          const withUrl =
            target === "relative" && normalizedBaseUrl.length > 0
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
        HttpClient.transform((effect, request) =>
          classifyRequestTarget(request.url, parsedBaseUrl) === "external"
            ? effect.pipe(Effect.provideService(HttpClient.TracerPropagationEnabled, false))
            : effect,
        ),
        HttpClient.timeout(requestTimeout),
      )
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer))
}

export const TypespaceApiClientLayer: Layer.Layer<
  TypespaceApiClient,
  never,
  HttpClient.HttpClient
> = Layer.effect(TypespaceApiClient, HttpApiClient.make(TypespaceApi))

function parseAbsoluteUrl(input: string): Option.Option<URL> {
  if (input.length === 0) return Option.none()

  return Result.getSuccess(Url.fromString(input))
}

function classifyRequestTarget(
  url: string,
  baseUrl: Option.Option<URL>,
): "relative" | "same-origin" | "external" {
  if (isSafeRootRelativeUrl(url)) return "relative"

  if (isSameOriginUrl(url, baseUrl)) return "same-origin"

  return "external"
}

function isSafeRootRelativeUrl(url: string): boolean {
  if (!url.startsWith("/") || url.startsWith("//") || url.startsWith("/\\")) return false

  const resolved = Url.fromString(url, SENTINEL_ORIGIN)

  return Result.isSuccess(resolved) && resolved.success.origin === SENTINEL_ORIGIN
}

function isSameOriginUrl(url: string, baseUrl: Option.Option<URL>): boolean {
  if (Option.isNone(baseUrl)) return false

  const parsed = Url.fromString(url)

  if (Result.isFailure(parsed)) return false

  const base = baseUrl.value

  if (parsed.success.origin !== base.origin) return false

  const basePath = base.pathname.replace(/\/+$/, "")

  if (basePath.length === 0) return true

  return (
    parsed.success.pathname === basePath || parsed.success.pathname.startsWith(`${basePath}/`)
  )
}
