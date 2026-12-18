import { Config, Effect, Layer, Option, Redacted, Schedule } from "effect"
import { FindMyWay, HttpRouter } from "effect/http"
import { isMemoryFilename, sqliteDbLayer } from "./db/client.ts"
import { sqliteMediaServiceLayer } from "./features/media/media-service.ts"
import { WorkspaceEventsLayer } from "./features/workspaces/events-service.ts"
import { createTypespaceHttpRoutes } from "./http/router.ts"
import { DrizzleServerRepoLayer } from "./repos/drizzle-server-repo.ts"
import { MediaService } from "./services.ts"

const MAX_REQUEST_BODY_BYTES = 12 * 1024 * 1024

interface ServerRuntimeConfig {
  readonly port: number
  readonly hostname: string
  readonly databasePath: string
  readonly mediaDir: string | undefined
  readonly apiToken: string | undefined
  readonly staticDir: string | undefined
  readonly allowedOrigins: ReadonlyArray<string>
}

const serverRuntimeConfig: Config.Config<ServerRuntimeConfig> = Config.all({
  port: Config.Port("PORT").pipe(Config.withDefault(3001)),
  hostname: optionalTrimmedString("HOST"),
  databasePath: optionalTrimmedString("DATABASE_PATH"),
  databaseUrl: optionalTrimmedString("DATABASE_URL"),
  mediaDir: optionalTrimmedString("MEDIA_DIR"),
  apiToken: Config.option(Config.Redacted("API_TOKEN")),
  staticDir: optionalTrimmedString("STATIC_DIR"),
  corsOrigins: optionalTrimmedString("CORS_ORIGINS"),
}).pipe(
  Config.map((raw) => {
    const resolvedDatabasePath = Option.getOrElse(
      Option.orElse(raw.databasePath, () => raw.databaseUrl),
      () => ":memory:",
    )

    const resolvedMediaDir = isMemoryFilename(resolvedDatabasePath)
      ? undefined
      : Option.getOrElse(raw.mediaDir, () => "data/media")

    const resolvedApiToken = Option.getOrUndefined(
      Option.flatMap(raw.apiToken, (secret) => {
        const trimmed = Redacted.value(secret).trim()

        return trimmed.length > 0 ? Option.some(trimmed) : Option.none()
      }),
    )

    return {
      port: raw.port,
      hostname: Option.getOrElse(raw.hostname, () => "127.0.0.1"),
      databasePath: resolvedDatabasePath,
      mediaDir: resolvedMediaDir,
      apiToken: resolvedApiToken,
      staticDir: Option.getOrUndefined(raw.staticDir),
      allowedOrigins: parseAllowedOrigins(Option.getOrUndefined(raw.corsOrigins), raw.port),
    }
  }),
)

// Background job scoped to the server lifecycle: starts on boot and stops automatically on `webApp.dispose()`.
const orphanCleanupLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const media = yield* MediaService

    const runPass = media.cleanupOrphans().pipe(
      Effect.tap((removed) =>
        removed > 0 ? Effect.logInfo(`Cleaned up ${removed} expired media asset(s)`) : Effect.void,
      ),
      Effect.catchTag("WorkspaceStorageError", (err) =>
        Effect.logWarning("Media orphan cleanup failed", err),
      ),
    )

    yield* Effect.forkScoped(runPass.pipe(Effect.repeat(Schedule.spaced("1 hour"))))
  }),
)

function buildServerLayer(config: ServerRuntimeConfig) {
  const dbLayer = sqliteDbLayer(config.databasePath)

  const persistenceLayer = Layer.mergeAll(
    DrizzleServerRepoLayer,
    sqliteMediaServiceLayer(config.mediaDir),
    WorkspaceEventsLayer,
  ).pipe(Layer.provide(dbLayer))

  return Layer.mergeAll(
    createTypespaceHttpRoutes({
      allowedOrigins: config.allowedOrigins,
      apiToken: config.apiToken,
      staticDir: config.staticDir,
    }),
    orphanCleanupLayer,
  ).pipe(Layer.provide(persistenceLayer))
}

function optionalTrimmedString(name: string): Config.Config<Option.Option<string>> {
  return Config.option(Config.String(name)).pipe(
    Config.map((value) =>
      Option.flatMap(value, (raw) => {
        const trimmed = raw.trim()

        return trimmed.length > 0 ? Option.some(trimmed) : Option.none()
      }),
    ),
  )
}

function parseAllowedOrigins(raw: string | undefined, activePort: number): ReadonlyArray<string> {
  if (raw !== undefined) {
    const parsed = raw
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)

    if (parsed.length > 0) return parsed
  }

  return [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    `http://localhost:${activePort}`,
    `http://127.0.0.1:${activePort}`,
  ]
}

async function startServer() {
  const config = await Effect.runPromise(serverRuntimeConfig)

  // Compiles the full Effect Layer graph into a standard Web Fetch handler for `Bun.serve`.
  const webApp = HttpRouter.toWebHandler(buildServerLayer(config), {
    routerConfig: FindMyWay.strictConfig,
  })

  await webApp.ready()

  const server = await Effect.runPromise(
    Effect.try(() =>
      Bun.serve({
        hostname: config.hostname,
        port: config.port,
        maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
        // Disable Bun's 10s idle timeout so long-lived SSE connections stay open between keepalives.
        idleTimeout: 0,
        fetch: (request) => webApp.handler(request),
      }),
    ).pipe(Effect.tapError(() => Effect.promise(() => webApp.dispose()))),
  )

  const shutdownOnce = Effect.runSync(
    Effect.cached(
      Effect.promise(async () => {
        await server.stop(true)
        await webApp.dispose()
      }),
    ),
  )

  const shutdown = () => {
    void Effect.runPromise(shutdownOnce)
  }

  process.once("SIGINT", shutdown)
  process.once("SIGTERM", shutdown)
}

void startServer().catch((err) => {
  console.error("Typespace server failed to start:", err)
  process.exitCode = 1
})
