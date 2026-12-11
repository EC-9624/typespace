import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { FetchHttpClient, HttpRouter, HttpServer } from "effect/http"
import { HttpApiTest } from "effect/http-api"
import { FolderId, defaultWorkspaceId } from "../../shared/domain/document.ts"
import {
  FolderNotFoundError,
  InvalidMediaError,
  PageNotFoundError,
  VersionConflictError,
} from "../../shared/domain/workspace.ts"
import { TypespaceApiClient, typespaceApiClientLayer } from "../../client/services/api-client.ts"
import { TypespaceApi } from "../../shared/api/typespace-api.ts"
import { FoldersGroupLive } from "../features/folders/handler.ts"
import { MediaGroupLive } from "../features/media/handler.ts"
import { InMemoryMediaServiceLayer } from "../features/media/media-service.ts"
import { PagesGroupLive } from "../features/pages/handler.ts"
import { WorkspacesGroupLive } from "../features/workspaces/handler.ts"
import { InMemoryServerRepoLayer } from "../repos/in-memory-server-repo.ts"
import { TypespaceHttpLayer, createTypespaceHttpRoutes } from "./router.ts"

const TestGroupLayer = Layer.mergeAll(
  WorkspacesGroupLive,
  PagesGroupLive,
  FoldersGroupLive,
  MediaGroupLive.pipe(Layer.provide(InMemoryMediaServiceLayer)),
).pipe(Layer.provide(InMemoryServerRepoLayer), Layer.merge(HttpServer.layerServices))

function makeTestApp() {
  return HttpRouter.toWebHandler(TypespaceHttpLayer.pipe(Layer.provide(InMemoryServerRepoLayer)), {
    disableLogger: true,
  })
}

function withTestWebApp<A, E, R>(
  use: (
    app: ReturnType<typeof makeTestApp>,
    clientLayer: Layer.Layer<TypespaceApiClient>,
  ) => Effect.Effect<A, E, R>,
) {
  return Effect.acquireUseRelease(
    Effect.sync(() => makeTestApp()),
    (app) => {
      const mockFetch: typeof globalThis.fetch = Object.assign(
        (input: string | URL | globalThis.Request, init?: RequestInit) =>
          app.handler(new Request(input, init)),
        { preconnect: globalThis.fetch.preconnect },
      )

      const clientLayer = typespaceApiClientLayer("http://localhost").pipe(
        Layer.provide(Layer.succeed(FetchHttpClient.Fetch, mockFetch)),
      )

      return use(app, clientLayer)
    },
    (app) => Effect.promise(() => app.dispose()),
  )
}

describe("TypespaceApi HTTP transport", () => {
  it.effect("serves seeded workspace tree and creates pages inside folders", () =>
    Effect.gen(function* () {
      const client = yield* HttpApiTest.groups(TypespaceApi, ["workspaces", "pages", "folders"])
      const tree = yield* client.workspaces.getTree({ params: { wsId: defaultWorkspaceId } })

      const folder = yield* client.folders.create({
        payload: { workspaceId: defaultWorkspaceId, name: "Architecture" },
      })

      const page = yield* client.pages.create({
        payload: { workspaceId: defaultWorkspaceId, folderId: folder.id, title: "Fresh Note" },
      })

      const fetched = yield* client.pages.get({ params: { id: page.id } })

      expect(tree.folders.length).toBeGreaterThanOrEqual(2)
      expect({ title: fetched.title, folderId: fetched.folderId }).toEqual({
        title: "Fresh Note",
        folderId: folder.id,
      })
    }).pipe(Effect.provide(TestGroupLayer)),
  )

  it.effect("updates and deletes folders through HttpApi and maps FolderNotFoundError", () =>
    Effect.gen(function* () {
      const client = yield* HttpApiTest.groups(TypespaceApi, ["folders"])

      const folder = yield* client.folders.create({
        payload: { workspaceId: defaultWorkspaceId, name: "Scratch" },
      })

      const updated = yield* client.folders.update({
        params: { id: folder.id },
        payload: { name: "Archive", isOpen: false },
      })

      yield* client.folders.remove({ params: { id: folder.id } })

      const missing = yield* Effect.flip(
        client.folders.remove({ params: { id: FolderId.make(folder.id) } }),
      )

      expect({ name: updated.name, isOpen: updated.isOpen }).toEqual({
        name: "Archive",
        isOpen: false,
      })
      expect(missing).toBeInstanceOf(FolderNotFoundError)
    }).pipe(Effect.provide(TestGroupLayer)),
  )

  it.effect("restores soft-deleted pages through HttpApi", () =>
    Effect.gen(function* () {
      const client = yield* HttpApiTest.groups(TypespaceApi, ["pages"])

      const created = yield* client.pages.create({
        payload: { workspaceId: defaultWorkspaceId, folderId: null, title: "Restorable Note" },
      })

      yield* client.pages.remove({ params: { id: created.id } })
      const restored = yield* client.pages.restore({ params: { id: created.id } })

      expect(restored.id).toBe(created.id)
    }).pipe(Effect.provide(TestGroupLayer)),
  )

  it.effect("maps VersionConflictError (409) and PageNotFoundError (404) through HttpApi", () =>
    Effect.gen(function* () {
      const client = yield* HttpApiTest.groups(TypespaceApi, ["pages"])

      const created = yield* client.pages.create({
        payload: { workspaceId: defaultWorkspaceId, folderId: null, title: "Conflict Route" },
      })

      yield* client.pages.save({
        params: { id: created.id },
        payload: { expectedVersion: 1, title: "Updated" },
      })

      const conflict = yield* Effect.flip(
        client.pages.save({
          params: { id: created.id },
          payload: { expectedVersion: 1, title: "Stale" },
        }),
      )

      yield* client.pages.remove({ params: { id: created.id } })
      const notFound = yield* Effect.flip(client.pages.get({ params: { id: created.id } }))

      expect(conflict).toBeInstanceOf(VersionConflictError)
      expect(notFound).toBeInstanceOf(PageNotFoundError)
    }).pipe(Effect.provide(TestGroupLayer)),
  )

  it.effect("rejects invalid MIME types and un-uploaded confirm calls via HttpApi", () =>
    Effect.gen(function* () {
      const client = yield* HttpApiTest.groups(TypespaceApi, ["media"])

      const presigned = yield* client.media.presign({
        payload: { workspaceId: defaultWorkspaceId, mimeType: "image/png", byteSize: 4096 },
      })

      const unuploaded = yield* Effect.flip(
        client.media.confirm({ params: { id: presigned.assetId } }),
      )

      const badMedia = yield* Effect.flip(
        client.media.presign({
          payload: { workspaceId: defaultWorkspaceId, mimeType: "text/plain", byteSize: 128 },
        }),
      )

      expect(unuploaded).toBeInstanceOf(InvalidMediaError)
      expect(badMedia).toBeInstanceOf(InvalidMediaError)
    }).pipe(Effect.provide(TestGroupLayer)),
  )
})

describe("TypespaceHttpLayer", () => {
  it.effect("uploads binary media via PUT /api/media/upload/:id and serves it from GET /media/:wsId/:filename", () =>
    withTestWebApp((app, clientLayer) =>
      Effect.gen(function* () {
        const client = yield* TypespaceApiClient
        const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

        const presigned = yield* client.media.presign({
          payload: {
            workspaceId: defaultWorkspaceId,
            mimeType: "image/png",
            byteSize: pngBytes.byteLength,
          },
        })

        const uploadRes = yield* Effect.promise(() =>
          app.handler(
            new Request(`http://localhost${presigned.uploadUrl}`, {
              method: "PUT",
              headers: { "content-type": "image/png" },
              body: pngBytes,
            }),
          ),
        )

        yield* client.media.confirm({ params: { id: presigned.assetId } })

        const getRes = yield* Effect.promise(() =>
          app.handler(new Request(`http://localhost${presigned.publicUrl}`)),
        )

        const body = yield* Effect.promise(() => getRes.arrayBuffer())

        expect([uploadRes.status, getRes.status]).toEqual([204, 200])
        expect(getRes.headers.get("content-type")).toBe("image/png")
        expect(Array.from(new Uint8Array(body))).toEqual(Array.from(pngBytes))
      }).pipe(Effect.provide(clientLayer)),
    ),
  )
})

describe("TypespaceHttpRoutes", () => {
  it.effect("serves OpenAPI spec at /api/openapi.json", () =>
    withTestWebApp((app) =>
      Effect.gen(function* () {
        const res = yield* Effect.promise(() =>
          app.handler(new Request("http://localhost/api/openapi.json")),
        )

        expect(res.status).toBe(200)
        expect(res.headers.get("content-type")).toContain("application/json")
      }),
    ),
  )
})

describe("createTypespaceHttpRoutes", () => {
  it.effect("enforces optional Bearer auth on /api/* and configured CORS origins", () =>
    Effect.acquireUseRelease(
      Effect.sync(() =>
        HttpRouter.toWebHandler(
          createTypespaceHttpRoutes({
            allowedOrigins: ["https://notes.example.com", "http://localhost:5173"],
            apiToken: "secret-token",
          }).pipe(
            Layer.provide(Layer.mergeAll(InMemoryServerRepoLayer, InMemoryMediaServiceLayer)),
          ),
          { disableLogger: true },
        ),
      ),
      (app) =>
        Effect.gen(function* () {
          const unauthorized = yield* Effect.promise(() =>
            app.handler(new Request("http://localhost/api/openapi.json")),
          )

          const authorized = yield* Effect.promise(() =>
            app.handler(
              new Request("http://localhost/api/openapi.json", {
                headers: {
                  authorization: "Bearer secret-token",
                  origin: "https://notes.example.com",
                },
              }),
            ),
          )

          const blockedOrigin = yield* Effect.promise(() =>
            app.handler(
              new Request("http://localhost/api/openapi.json", {
                headers: {
                  authorization: "Bearer secret-token",
                  origin: "https://evil.example.com",
                },
              }),
            ),
          )

          expect({
            unauthorizedStatus: unauthorized.status,
            authorizedStatus: authorized.status,
            allowedOrigin: authorized.headers.get("access-control-allow-origin"),
            blockedOrigin: blockedOrigin.headers.get("access-control-allow-origin"),
          }).toEqual({
            unauthorizedStatus: 401,
            authorizedStatus: 200,
            allowedOrigin: "https://notes.example.com",
            blockedOrigin: null,
          })
        }),
      (app) => Effect.promise(() => app.dispose()),
    ),
  )

  it.effect("serves static SPA assets and index fallback when staticDir is configured", () =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const dir = mkdtempSync(path.join(tmpdir(), "typespace-static-"))

        const app = HttpRouter.toWebHandler(
          createTypespaceHttpRoutes({ staticDir: dir }).pipe(
            Layer.provide(Layer.mergeAll(InMemoryServerRepoLayer, InMemoryMediaServiceLayer)),
          ),
          { disableLogger: true },
        )

        return { dir, app }
      }),
      ({ dir, app }) =>
        Effect.gen(function* () {
          yield* Effect.promise(() =>
            Bun.write(path.join(dir, "index.html"), "<!doctype html><div id='app'></div>"),
          )
          yield* Effect.promise(() =>
            Bun.write(path.join(dir, "assets/app.js"), "console.log('typespace')"),
          )

          const indexRes = yield* Effect.promise(() => app.handler(new Request("http://localhost/")))

          const assetRes = yield* Effect.promise(() =>
            app.handler(new Request("http://localhost/assets/app.js")),
          )

          const spaFallbackRes = yield* Effect.promise(() =>
            app.handler(new Request("http://localhost/workspace/note")),
          )

          expect([indexRes.status, assetRes.status, spaFallbackRes.status]).toEqual([200, 200, 200])
          expect(assetRes.headers.get("cache-control")).toContain("immutable")
          expect(yield* Effect.promise(() => spaFallbackRes.text())).toContain("id='app'")
        }),
      ({ dir, app }) =>
        Effect.promise(() => app.dispose()).pipe(
          Effect.ensuring(Effect.sync(() => rmSync(dir, { recursive: true, force: true }))),
        ),
    ),
  )
})
