import { timingSafeEqual } from "node:crypto"
import { existsSync, realpathSync, statSync } from "node:fs"
import path from "node:path"
import { Duration, Effect, Layer } from "effect"
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http"
import { HttpApiBuilder } from "effect/http-api"
import { TypespaceApi } from "../../shared/api/typespace-api.ts"
import { sqliteMediaServiceLayer } from "../features/media/media-service.ts"
import { MediaBinaryRoutes } from "../features/media/routes.ts"
import { createWorkspaceEventsRoutes } from "../features/workspaces/events-routes.ts"
import { WorkspaceEventsLayer } from "../features/workspaces/events-service.ts"
import { DrizzleServerRepoLayer } from "../repos/drizzle-server-repo.ts"
import { TypespaceApiHandlersLayer } from "./api-handlers.ts"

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
  const corsLayer = HttpRouter.cors(
    options.allowedOrigins && options.allowedOrigins.length > 0
      ? { allowedOrigins: options.allowedOrigins }
      : undefined,
  )

  const authLayer =
    options.apiToken && options.apiToken.length > 0
      ? bearerAuthLayer(options.apiToken)
      : Layer.empty

  const staticLayer =
    options.staticDir && options.staticDir.length > 0
      ? staticSpaRoutes(options.staticDir)
      : Layer.empty

  const eventsRoutesLayer = createWorkspaceEventsRoutes({
    keepaliveInterval: options.sseKeepaliveInterval,
  })

  return Layer.mergeAll(
    ApiRoutes,
    MediaBinaryRoutes,
    eventsRoutesLayer,
    staticLayer,
    corsLayer,
    authLayer,
    securityHeadersLayer(),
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
      httpEffect.pipe(
        Effect.map(
          HttpServerResponse.setHeaders({
            "x-content-type-options": "nosniff",
            "x-frame-options": "DENY",
            "referrer-policy": "strict-origin-when-cross-origin",
          }),
        ),
      ),
    { global: true },
  )
}

function bearerAuthLayer(expectedToken: string) {
  const expectedBytes = Buffer.from(`Bearer ${expectedToken}`, "utf8")

  // Global router middleware wraps every matched route handler in the Effect HTTP pipeline.
  return HttpRouter.middleware(
    (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest

        if (request.method === "OPTIONS" || !request.url.startsWith("/api/")) {
          return yield* httpEffect
        }

        const header = request.headers.authorization ?? ""
        const actualBytes = Buffer.from(header, "utf8")

        if (
          actualBytes.byteLength !== expectedBytes.byteLength ||
          !timingSafeEqual(actualBytes, expectedBytes)
        ) {
          return HttpServerResponse.text("Unauthorized", {
            status: 401,
            headers: { "www-authenticate": "Bearer" },
          })
        }

        return yield* httpEffect
      }),
    { global: true },
  )
}

function staticSpaRoutes(staticDir: string) {
  const resolvedRoot = path.resolve(staticDir)
  const indexFile = path.join(resolvedRoot, "index.html")

  const serveStatic = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const pathname = new URL(request.url, "http://localhost").pathname

    if (pathname.startsWith("/api/") || pathname.startsWith("/media/")) {
      return HttpServerResponse.text("Not Found", { status: 404 })
    }

    const relativePath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "")
    const candidate = path.resolve(resolvedRoot, relativePath)

    if (candidate !== resolvedRoot && !candidate.startsWith(`${resolvedRoot}${path.sep}`)) {
      return HttpServerResponse.text("Not Found", { status: 404 })
    }

    const safeFilePath = resolveContainedStaticFile(resolvedRoot, candidate)
    const fallbackFilePath = safeFilePath ?? resolveContainedStaticFile(resolvedRoot, indexFile)

    if (fallbackFilePath === null) {
      return HttpServerResponse.text("Not Found", { status: 404 })
    }

    const targetFile = Bun.file(fallbackFilePath)
    const bytes = yield* Effect.promise(() => targetFile.bytes())

    const cacheControl =
      safeFilePath !== null && pathname.startsWith("/assets/")
        ? "public, max-age=31536000, immutable"
        : "no-cache"

    return HttpServerResponse.uint8Array(bytes, {
      status: 200,
      contentType: targetFile.type || "application/octet-stream",
      headers: { "cache-control": cacheControl },
    })
  })

  return HttpRouter.use((router) =>
    Effect.gen(function* () {
      yield* router.add("GET", "/", serveStatic)
      yield* router.add("GET", "/*", serveStatic)
    }),
  )
}

function resolveContainedStaticFile(resolvedRoot: string, candidate: string): string | null {
  if (!existsSync(resolvedRoot)) return null

  const stat = statSync(candidate, { throwIfNoEntry: false })

  if (!stat || !stat.isFile()) return null

  const realRoot = realpathSync(resolvedRoot)
  const realCandidate = realpathSync(candidate)

  if (!realCandidate.startsWith(`${realRoot}${path.sep}`)) return null

  return realCandidate
}
