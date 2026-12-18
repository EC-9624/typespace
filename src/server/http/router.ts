import { createHash, timingSafeEqual } from "node:crypto"
import { realpathSync, statSync } from "node:fs"
import path from "node:path"
import { Duration, Effect, Layer, Option, Result, Schema } from "effect"
import {
  HttpEffect,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { TypespaceApi } from "../../shared/api/typespace-api.ts"
import { sqliteMediaServiceLayer } from "../features/media/media-service.ts"
import { MediaUploadRoutes, createMediaServeRoutes } from "../features/media/routes.ts"
import { createWorkspaceEventsRoutes } from "../features/workspaces/events-routes.ts"
import { WorkspaceEventsLayer } from "../features/workspaces/events-service.ts"
import { DrizzleServerRepoLayer } from "../repos/drizzle-server-repo.ts"
import { TypespaceApiHandlersLayer } from "./api-handlers.ts"

const isEnoent = Schema.is(Schema.Struct({ code: Schema.Literal("ENOENT") }))

const SECURITY_HEADERS = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
}

interface TypespaceHttpOptions {
  readonly allowedOrigins?: ReadonlyArray<string> | undefined
  readonly apiToken?: string | undefined
  readonly staticDir?: string | undefined
  readonly sseKeepaliveInterval?: Duration.Input | undefined
}

// Builds typed HTTP routes from `TypespaceApi`: validates inputs via Schema and maps TaggedErrors to status codes.
const ApiRoutes = HttpApiBuilder.layer(TypespaceApi, {
  openapiPath: "/api/openapi.json",
}).pipe(Layer.provide(TypespaceApiHandlersLayer))

export function createTypespaceHttpRoutes(options: TypespaceHttpOptions = {}) {
  const apiToken = options.apiToken?.trim()
  const hasApiToken = apiToken !== undefined && apiToken.length > 0

  const corsLayer =
    options.allowedOrigins && options.allowedOrigins.length > 0
      ? HttpRouter.cors({ allowedOrigins: options.allowedOrigins })
      : Layer.empty

  const staticLayer =
    options.staticDir && options.staticDir.trim().length > 0
      ? staticSpaRoutes(options.staticDir)
      : Layer.empty

  const eventsRoutesLayer = createWorkspaceEventsRoutes({
    keepaliveInterval: options.sseKeepaliveInterval,
  })

  const protectedApiRoutes = Layer.mergeAll(ApiRoutes, MediaUploadRoutes, eventsRoutesLayer)

  // Apply Bearer auth structurally to protected route layers so URL normalization can never bypass it.
  const guardedApiRoutes = hasApiToken
    ? protectedApiRoutes.pipe(Layer.provide(bearerAuthMiddleware(apiToken)))
    : protectedApiRoutes

  const mediaServeRoutes = createMediaServeRoutes({ privateCache: hasApiToken })

  // Register `securityHeadersLayer()` before `corsLayer` so its pre-response hook wraps OPTIONS, 401, and 404 responses too.
  return Layer.mergeAll(
    guardedApiRoutes,
    mediaServeRoutes,
    staticLayer,
    securityHeadersLayer(),
    corsLayer,
  ).pipe(Layer.provide(HttpServer.layerServices))
}

export function createTypespaceAppLayer(
  options: TypespaceHttpOptions & { readonly mediaDir?: string | undefined } = {},
) {
  return createTypespaceHttpRoutes(options).pipe(
    Layer.provide(
      Layer.mergeAll(
        DrizzleServerRepoLayer,
        sqliteMediaServiceLayer(options.mediaDir),
        WorkspaceEventsLayer,
      ),
    ),
  )
}

function securityHeadersLayer() {
  return HttpRouter.middleware(
    (httpEffect) =>
      HttpEffect.withPreResponseHandler(httpEffect, (_request, response) =>
        Effect.succeed(HttpServerResponse.setHeaders(response, SECURITY_HEADERS)),
      ),
    { global: true },
  )
}

function sha256Digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest()
}

function extractBearerToken(authorization: string | undefined): string | null {
  if (authorization === undefined) return null

  // RFC 9110 Section 11.1: auth scheme is case-insensitive followed by 1*SP and credentials.
  const match = /^bearer +(\S.*)$/i.exec(authorization)

  return match?.[1] ?? null
}

function bearerAuthMiddleware(expectedToken: string) {
  const expectedDigest = sha256Digest(expectedToken)

  return HttpRouter.middleware((httpEffect) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest
      const token = extractBearerToken(request.headers.authorization)

      if (token === null || !timingSafeEqual(sha256Digest(token), expectedDigest)) {
        return HttpServerResponse.text("Unauthorized", {
          status: 401,
          headers: { "www-authenticate": "Bearer" },
        })
      }

      return yield* httpEffect
    }),
  ).layer
}

function staticSpaRoutes(staticDir: string) {
  const resolvedRoot = path.resolve(staticDir)

  return HttpRouter.use((router) =>
    Effect.gen(function* () {
      const realRoot = yield* Effect.try(() => realpathSync(resolvedRoot)).pipe(
        Effect.orElseSucceed(() => null),
      )

      const indexFile = realRoot !== null ? path.join(realRoot, "index.html") : null

      const serveStatic = Effect.gen(function* () {
        if (realRoot === null || indexFile === null) {
          return HttpServerResponse.text("Not Found", { status: 404 })
        }

        const request = yield* HttpServerRequest.HttpServerRequest
        const parsedUrl = HttpServerRequest.toURL(request)

        if (Option.isNone(parsedUrl)) {
          return HttpServerResponse.text("Not Found", { status: 404 })
        }

        const pathname = parsedUrl.value.pathname

        const decodedPathname = yield* Effect.try(() => decodeURIComponent(pathname)).pipe(
          Effect.orElseSucceed(() => null),
        )

        if (
          decodedPathname === null ||
          isReservedBackendPath(pathname) ||
          isReservedBackendPath(decodedPathname)
        ) {
          return HttpServerResponse.text("Not Found", { status: 404 })
        }

        const normalizedPathname = decodedPathname.replace(/^\/+/, "/")

        const relativePath =
          normalizedPathname === "/" ? "index.html" : normalizedPathname.replace(/^\/+/, "")

        const candidate = path.resolve(realRoot, relativePath)

        if (candidate !== realRoot && !candidate.startsWith(`${realRoot}${path.sep}`)) {
          return HttpServerResponse.text("Not Found", { status: 404 })
        }

        const safeFilePath = yield* resolveContainedStaticFile(realRoot, candidate)

        const fallbackFilePath =
          safeFilePath ?? (yield* resolveContainedStaticFile(realRoot, indexFile))

        if (fallbackFilePath === null) {
          return HttpServerResponse.text("Not Found", { status: 404 })
        }

        const targetFile = Bun.file(fallbackFilePath)

        const bytesResult = yield* Effect.tryPromise({
          try: () => targetFile.bytes(),
          catch: (cause) => ({ notFound: isEnoent(cause), cause }),
        }).pipe(Effect.result)

        if (Result.isFailure(bytesResult)) {
          if (bytesResult.failure.notFound) {
            return HttpServerResponse.text("Not Found", { status: 404 })
          }

          yield* Effect.logError("Failed to read static asset", bytesResult.failure.cause)

          return HttpServerResponse.text("Internal Server Error", { status: 500 })
        }

        const cacheControl =
          safeFilePath !== null && normalizedPathname.startsWith("/assets/")
            ? "public, max-age=31536000, immutable"
            : "no-cache"

        return HttpServerResponse.uint8Array(bytesResult.success, {
          status: 200,
          contentType: targetFile.type || "application/octet-stream",
          headers: { "cache-control": cacheControl },
        })
      })

      yield* router.add("GET", "/", serveStatic)
      yield* router.add("GET", "/*", serveStatic)
    }),
  )
}

function isReservedBackendPath(pathname: string): boolean {
  const normalized = pathname.replace(/^\/+/, "/").toLowerCase()

  return (
    normalized === "/api" ||
    normalized.startsWith("/api/") ||
    normalized === "/media" ||
    normalized.startsWith("/media/")
  )
}

function resolveContainedStaticFile(
  realRoot: string,
  candidate: string,
): Effect.Effect<string | null> {
  return Effect.try(() => {
    const stat = statSync(candidate, { throwIfNoEntry: false })

    if (!stat || !stat.isFile()) return null

    const realCandidate = realpathSync(candidate)

    if (!realCandidate.startsWith(`${realRoot}${path.sep}`)) return null

    return realCandidate
  }).pipe(Effect.orElseSucceed(() => null))
}
