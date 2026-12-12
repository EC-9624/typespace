import { Effect, Layer, Schedule } from "effect"
import { HttpRouter } from "effect/http"
import { sqliteDbLayer } from "./db/client.ts"
import { InMemoryMediaServiceLayer, sqliteMediaServiceLayer } from "./features/media/media-service.ts"
import { WorkspaceEventsLayer } from "./features/workspaces/events-service.ts"
import { createTypespaceHttpRoutes } from "./http/router.ts"
import { DrizzleServerRepoLayer } from "./repos/drizzle-server-repo.ts"
import { InMemoryServerRepoLayer } from "./repos/in-memory-server-repo.ts"
import { MediaService } from "./services.ts"

const parsedPort = Number(Bun.env.PORT ?? "3001")
const port = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 3001
const databasePath = Bun.env.DATABASE_PATH ?? Bun.env.DATABASE_URL
const mediaDir = Bun.env.MEDIA_DIR ?? "data/media"
const apiToken = Bun.env.API_TOKEN?.trim()
const staticDir = Bun.env.STATIC_DIR?.trim()

const allowedOrigins = parseAllowedOrigins(Bun.env.CORS_ORIGINS, port)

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

function buildServerLayer() {
  const routesLayer = createTypespaceHttpRoutes({
    allowedOrigins,
    apiToken,
    staticDir,
  })

  if (!databasePath || databasePath.length === 0) {
    const persistenceLayer = Layer.mergeAll(
      InMemoryServerRepoLayer,
      InMemoryMediaServiceLayer,
      WorkspaceEventsLayer,
    )

    return Layer.mergeAll(routesLayer, orphanCleanupLayer).pipe(Layer.provide(persistenceLayer))
  }

  const dbLayer = sqliteDbLayer(databasePath)

  const persistenceLayer = Layer.mergeAll(
    DrizzleServerRepoLayer,
    sqliteMediaServiceLayer(mediaDir),
    WorkspaceEventsLayer,
  ).pipe(Layer.provide(dbLayer))

  return Layer.mergeAll(routesLayer, orphanCleanupLayer).pipe(Layer.provide(persistenceLayer))
}

function parseAllowedOrigins(raw: string | undefined, activePort: number): ReadonlyArray<string> {
  if (raw && raw.trim().length > 0) {
    return raw
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
  }

  return [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    `http://localhost:${activePort}`,
    `http://127.0.0.1:${activePort}`,
  ]
}

// Compiles the full Effect Layer graph into a standard Web Fetch handler for `Bun.serve`.
const webApp = HttpRouter.toWebHandler(buildServerLayer())

const server = Bun.serve({
  port,
  // Disable Bun's 10s idle timeout so long-lived SSE connections stay open between keepalives.
  idleTimeout: 0,
  fetch: (request) => webApp.handler(request),
})

const shutdown = () => {
  void server.stop()
  void webApp.dispose()
}

process.on("SIGINT", shutdown)

process.on("SIGTERM", shutdown)
