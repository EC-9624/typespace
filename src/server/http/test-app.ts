import { Effect, Layer } from "effect"
import { FetchHttpClient, type FindMyWay, HttpRouter } from "effect/http"
import { sqliteDbLayer } from "../db/client.ts"
import { sqliteMediaServiceLayer } from "../features/media/media-service.ts"
import { WorkspaceEventsLayer } from "../features/workspaces/events-service.ts"
import { DrizzleServerRepoLayer } from "../repos/drizzle-server-repo.ts"
import { type TypespaceHttpOptions, createTypespaceHttpRoutes } from "./router.ts"

export interface TestWebAppOptions extends TypespaceHttpOptions {
  readonly routerConfig?: Partial<FindMyWay.RouterConfig> | undefined
}

export interface TestWebApp {
  readonly handler: (request: Request) => Promise<Response>
  readonly fetchLayer: Layer.Layer<never>
}

export const testServerServicesLayer = Layer.mergeAll(
  DrizzleServerRepoLayer,
  sqliteMediaServiceLayer(),
  WorkspaceEventsLayer,
).pipe(Layer.provide(sqliteDbLayer(":memory:")))

export function createTypespaceAppLayer(options: TypespaceHttpOptions = {}) {
  return createTypespaceHttpRoutes(options).pipe(Layer.provide(testServerServicesLayer))
}

export function makeTestFetchLayer(
  handler: (request: Request) => Promise<Response>,
): Layer.Layer<never> {
  const mockFetch: typeof globalThis.fetch = Object.assign(
    (input: string | URL | globalThis.Request, init?: RequestInit) =>
      handler(new Request(input, init)),
    { preconnect: globalThis.fetch.preconnect },
  )

  return Layer.succeed(FetchHttpClient.Fetch, mockFetch)
}

export function withTestWebApp<A, E, R>(
  options: TestWebAppOptions,
  use: (app: TestWebApp) => Effect.Effect<A, E, R>,
) {
  return Effect.acquireUseRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(createTypespaceAppLayer(options), {
        disableLogger: true,
        routerConfig: options.routerConfig,
      }),
    ),
    (app) => use({ handler: app.handler, fetchLayer: makeTestFetchLayer(app.handler) }),
    (app) => Effect.promise(() => app.dispose()),
  )
}
