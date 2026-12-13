import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Predicate, Ref, Schema, Stream } from "effect"
import { TestClock } from "effect/testing"
import {
  FetchHttpClient,
  HttpClient,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
} from "effect/http"
import { HttpApiClient, HttpApiTest } from "effect/http-api"
import {
  CLIENT_ID_HEADER,
  WorkspaceChangeEvent,
} from "@typespace/shared/api/contracts"
import { FolderId, defaultWorkspaceId } from "@typespace/shared/domain/document"
import {
  FolderNotFoundError,
  InvalidMediaError,
  PageNotFoundError,
  VersionConflictError,
} from "@typespace/shared/domain/workspace"
import { TypespaceApi } from "@typespace/shared/api/typespace-api"
import { FoldersGroupLive } from "../features/folders/handler.ts"
import { MediaGroupLive } from "../features/media/handler.ts"
import { InMemoryMediaServiceLayer } from "../features/media/media-service.ts"
import { PagesGroupLive } from "../features/pages/handler.ts"
import { WorkspaceEventsLayer } from "../features/workspaces/events-service.ts"
import { WorkspacesGroupLive } from "../features/workspaces/handler.ts"
import { InMemoryServerRepoLayer } from "../repos/in-memory-server-repo.ts"
import { TypespaceHttpLayer, createTypespaceHttpRoutes } from "./router.ts"

const TestGroupLayer = Layer.mergeAll(
  WorkspacesGroupLive,
  PagesGroupLive,
  FoldersGroupLive,
  MediaGroupLive.pipe(Layer.provide(InMemoryMediaServiceLayer)),
).pipe(
  Layer.provide(Layer.mergeAll(InMemoryServerRepoLayer, WorkspaceEventsLayer)),
  Layer.merge(HttpServer.layerServices),
)

function makeTestApp() {
  return HttpRouter.toWebHandler(TypespaceHttpLayer.pipe(Layer.provide(InMemoryServerRepoLayer)), {
    disableLogger: true,
  })
}

function withTestWebApp<A, E, R>(
  use: (
    app: ReturnType<typeof makeTestApp>,
    httpClientLayer: Layer.Layer<HttpClient.HttpClient>,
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

      const httpClientLayer = FetchHttpClient.layer.pipe(
        Layer.provide(Layer.succeed(FetchHttpClient.Fetch, mockFetch)),
      )

      return use(app, httpClientLayer)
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

  it.effect("supports nested folder POST, PATCH parentId moves, cycle protection, and missing parent 404", () =>
    Effect.gen(function* () {
      const client = yield* HttpApiTest.groups(TypespaceApi, ["folders"])

      const root = yield* client.folders.create({
        payload: { workspaceId: defaultWorkspaceId, name: "Projects" },
      })

      const child = yield* client.folders.create({
        payload: { workspaceId: defaultWorkspaceId, name: "Specs", parentId: root.id },
      })

      const other = yield* client.folders.create({
        payload: { workspaceId: defaultWorkspaceId, name: "Archive" },
      })

      const cyclicAttempt = yield* client.folders.update({
        params: { id: root.id },
        payload: { parentId: child.id },
      })

      const movedUnderOther = yield* client.folders.update({
        params: { id: child.id },
        payload: { parentId: other.id },
      })

      const movedToRoot = yield* client.folders.update({
        params: { id: child.id },
        payload: { parentId: null },
      })

      const missingTarget = yield* Effect.flip(
        client.folders.update({
          params: { id: child.id },
          payload: { parentId: FolderId.make("nonexistent-parent") },
        }),
      )

      expect(missingTarget).toBeInstanceOf(FolderNotFoundError)
      expect({
        createdChildParentId: child.parentId,
        cyclicRootParentId: cyclicAttempt.parentId,
        movedUnderOtherParentId: movedUnderOther.parentId,
        movedToRootParentId: movedToRoot.parentId,
      }).toEqual({
        createdChildParentId: root.id,
        cyclicRootParentId: null,
        movedUnderOtherParentId: other.id,
        movedToRootParentId: null,
      })
    }).pipe(Effect.provide(TestGroupLayer)),
  )

  it.effect("reparents direct child folders and pages to deleted folder parent on DELETE", () =>
    Effect.gen(function* () {
      const client = yield* HttpApiTest.groups(TypespaceApi, ["workspaces", "pages", "folders"])

      const root = yield* client.folders.create({
        payload: { workspaceId: defaultWorkspaceId, name: "Projects" },
      })

      const middle = yield* client.folders.create({
        payload: { workspaceId: defaultWorkspaceId, name: "Specs", parentId: root.id },
      })

      const leaf = yield* client.folders.create({
        payload: { workspaceId: defaultWorkspaceId, name: "Drafts", parentId: middle.id },
      })

      const pageInMiddle = yield* client.pages.create({
        payload: { workspaceId: defaultWorkspaceId, folderId: middle.id, title: "Spec Doc" },
      })

      yield* client.folders.remove({ params: { id: middle.id } })

      const tree = yield* client.workspaces.getTree({ params: { wsId: defaultWorkspaceId } })

      expect({
        middleExists: tree.folders.some((folder) => folder.id === middle.id),
        leafParentId: tree.folders.find((folder) => folder.id === leaf.id)?.parentId,
        pageFolderId: tree.pages.find((page) => page.id === pageInMiddle.id)?.folderId,
      }).toEqual({
        middleExists: false,
        leafParentId: root.id,
        pageFolderId: root.id,
      })
    }).pipe(Effect.provide(TestGroupLayer)),
  )

  it.effect("round-trips page.kind across create, get, tree, and restore HTTP endpoints", () =>
    Effect.gen(function* () {
      const client = yield* HttpApiTest.groups(TypespaceApi, ["workspaces", "pages"])

      const created = yield* client.pages.create({
        payload: {
          workspaceId: defaultWorkspaceId,
          folderId: null,
          kind: "note",
          title: "Kind Round-Trip",
        },
      })

      const fetched = yield* client.pages.get({ params: { id: created.id } })
      const tree = yield* client.workspaces.getTree({ params: { wsId: defaultWorkspaceId } })

      yield* client.pages.remove({ params: { id: created.id } })
      const restored = yield* client.pages.restore({ params: { id: created.id } })

      expect({
        createdKind: created.kind,
        fetchedKind: fetched.kind,
        treeKind: tree.pages.find((page) => page.id === created.id)?.kind,
        restoredKind: restored.kind,
      }).toEqual({
        createdKind: "note",
        fetchedKind: "note",
        treeKind: "note",
        restoredKind: "note",
      })
    }).pipe(Effect.provide(TestGroupLayer)),
  )
})

describe("TypespaceHttpLayer", () => {
  it.effect("uploads binary media via PUT /api/media/upload/:id and serves it from GET /media/:wsId/:filename", () =>
    withTestWebApp((app, httpClientLayer) =>
      Effect.gen(function* () {
        const client = yield* HttpApiClient.make(TypespaceApi, { baseUrl: "http://localhost" })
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
      }).pipe(Effect.provide(httpClientLayer)),
    ),
  )
  it.effect("streams connected and workspace_change SSE frames on page mutations", () =>
    withTestWebApp((app) =>
      Effect.gen(function* () {
        const sseRes = yield* Effect.promise(() =>
          app.handler(new Request(`http://localhost/api/workspaces/${defaultWorkspaceId}/events`)),
        )

        const sse = yield* makeSseFrameReader(sseRes)

        return yield* Effect.gen(function* () {
          const connectedFrame = yield* sse.nextFrame

          const createRes = yield* Effect.promise(() =>
            app.handler(
              new Request("http://localhost/api/pages", {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  [CLIENT_ID_HEADER]: "web-tab-1",
                },
                body: JSON.stringify({
                  workspaceId: defaultWorkspaceId,
                  folderId: null,
                  title: "Live Page",
                }),
              }),
            ),
          )

          const created = yield* Effect.promise(() => createRes.json())
          const createdFrame = parseWorkspaceChangeFrame(yield* sse.nextFrame)

          yield* Effect.promise(() =>
            app.handler(
              new Request(`http://localhost/api/pages/${created.id}`, {
                method: "PATCH",
                headers: {
                  "content-type": "application/json",
                  [CLIENT_ID_HEADER]: "web-tab-2",
                },
                body: JSON.stringify({ expectedVersion: 1, title: "Updated Live Page" }),
              }),
            ),
          )

          const savedFrame = parseWorkspaceChangeFrame(yield* sse.nextFrame)

          yield* Effect.promise(() =>
            app.handler(
              new Request(`http://localhost/api/pages/${created.id}`, {
                method: "DELETE",
                headers: { [CLIENT_ID_HEADER]: "web-tab-1" },
              }),
            ),
          )

          const deletedFrame = parseWorkspaceChangeFrame(yield* sse.nextFrame)

          yield* Effect.promise(() =>
            app.handler(
              new Request(`http://localhost/api/pages/${created.id}/restore`, {
                method: "POST",
                headers: { [CLIENT_ID_HEADER]: "web-tab-1" },
              }),
            ),
          )

          const restoredFrame = parseWorkspaceChangeFrame(yield* sse.nextFrame)

          expect({
            status: sseRes.status,
            contentType: sseRes.headers.get("content-type"),
            cacheControl: sseRes.headers.get("cache-control"),
            connectedFrame,
          }).toEqual({
            status: 200,
            contentType: "text/event-stream; charset=utf-8",
            cacheControl: "no-cache, no-transform",
            connectedFrame: `event: connected\ndata: {"workspaceId":"${defaultWorkspaceId}"}`,
          })

          expect([
            createdFrame.event,
            savedFrame.event,
            deletedFrame.event,
            restoredFrame.event,
          ]).toEqual([
            "workspace_change",
            "workspace_change",
            "workspace_change",
            "workspace_change",
          ])

          expect([
            {
              type: createdFrame.data.type,
              workspaceId: createdFrame.data.workspaceId,
              entityId: createdFrame.data.entityId,
              version: createdFrame.data.version,
              clientId: createdFrame.data.clientId,
            },
            {
              type: savedFrame.data.type,
              workspaceId: savedFrame.data.workspaceId,
              entityId: savedFrame.data.entityId,
              version: savedFrame.data.version,
              clientId: savedFrame.data.clientId,
            },
            {
              type: deletedFrame.data.type,
              workspaceId: deletedFrame.data.workspaceId,
              entityId: deletedFrame.data.entityId,
              version: deletedFrame.data.version,
              clientId: deletedFrame.data.clientId,
            },
            {
              type: restoredFrame.data.type,
              workspaceId: restoredFrame.data.workspaceId,
              entityId: restoredFrame.data.entityId,
              version: restoredFrame.data.version,
              clientId: restoredFrame.data.clientId,
            },
          ]).toEqual([
            {
              type: "page_created",
              workspaceId: defaultWorkspaceId,
              entityId: created.id,
              version: 1,
              clientId: "web-tab-1",
            },
            {
              type: "page_saved",
              workspaceId: defaultWorkspaceId,
              entityId: created.id,
              version: 2,
              clientId: "web-tab-2",
            },
            {
              type: "page_deleted",
              workspaceId: defaultWorkspaceId,
              entityId: created.id,
              version: null,
              clientId: "web-tab-1",
            },
            {
              type: "page_restored",
              workspaceId: defaultWorkspaceId,
              entityId: created.id,
              version: 2,
              clientId: "web-tab-1",
            },
          ])
        }).pipe(Effect.ensuring(sse.close))
      }),
    ),
  )

  it.effect("streams workspace_change SSE frames on folder mutations", () =>
    withTestWebApp((app) =>
      Effect.gen(function* () {
        const sseRes = yield* Effect.promise(() =>
          app.handler(new Request(`http://localhost/api/workspaces/${defaultWorkspaceId}/events`)),
        )

        const sse = yield* makeSseFrameReader(sseRes)

        return yield* Effect.gen(function* () {
          yield* sse.nextFrame

          const createRes = yield* Effect.promise(() =>
            app.handler(
              new Request("http://localhost/api/folders", {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  [CLIENT_ID_HEADER]: "native-1",
                },
                body: JSON.stringify({
                  workspaceId: defaultWorkspaceId,
                  name: "Live Folder",
                }),
              }),
            ),
          )

          const created = yield* Effect.promise(() => createRes.json())
          const createdFrame = parseWorkspaceChangeFrame(yield* sse.nextFrame)

          yield* Effect.promise(() =>
            app.handler(
              new Request(`http://localhost/api/folders/${created.id}`, {
                method: "PATCH",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ name: "Renamed Folder" }),
              }),
            ),
          )

          const updatedFrame = parseWorkspaceChangeFrame(yield* sse.nextFrame)

          yield* Effect.promise(() =>
            app.handler(
              new Request(`http://localhost/api/folders/${created.id}`, {
                method: "DELETE",
                headers: { [CLIENT_ID_HEADER]: "native-1" },
              }),
            ),
          )

          const deletedFrame = parseWorkspaceChangeFrame(yield* sse.nextFrame)

          expect([
            {
              type: createdFrame.data.type,
              workspaceId: createdFrame.data.workspaceId,
              entityId: createdFrame.data.entityId,
              version: createdFrame.data.version,
              clientId: createdFrame.data.clientId,
            },
            {
              type: updatedFrame.data.type,
              workspaceId: updatedFrame.data.workspaceId,
              entityId: updatedFrame.data.entityId,
              version: updatedFrame.data.version,
              clientId: updatedFrame.data.clientId,
            },
            {
              type: deletedFrame.data.type,
              workspaceId: deletedFrame.data.workspaceId,
              entityId: deletedFrame.data.entityId,
              version: deletedFrame.data.version,
              clientId: deletedFrame.data.clientId,
            },
          ]).toEqual([
            {
              type: "folder_created",
              workspaceId: defaultWorkspaceId,
              entityId: created.id,
              version: null,
              clientId: "native-1",
            },
            {
              type: "folder_updated",
              workspaceId: defaultWorkspaceId,
              entityId: created.id,
              version: null,
              clientId: null,
            },
            {
              type: "folder_deleted",
              workspaceId: defaultWorkspaceId,
              entityId: created.id,
              version: null,
              clientId: "native-1",
            },
          ])
        }).pipe(Effect.ensuring(sse.close))
      }),
    ),
  )
  it.effect("serves OpenAPI spec at /api/openapi.json matching contracts/openapi.json", () =>
    withTestWebApp((app) =>
      Effect.gen(function* () {
        const res = yield* Effect.promise(() =>
          app.handler(new Request("http://localhost/api/openapi.json")),
        )

        const served = yield* Effect.promise(() => res.json())

        const checkedIn = yield* Effect.promise(() =>
          Bun.file(path.resolve(import.meta.dirname, "../../../../contracts/openapi.json")).json(),
        )

        expect(res.status).toBe(200)
        expect(res.headers.get("content-type")).toContain("application/json")
        expect(served).toEqual(checkedIn)
      }),
    ),
  )

  it.effect("strips internal workspaceId from save and delete HTTP responses", () =>
    withTestWebApp((app) =>
      Effect.gen(function* () {
        const pageRes = yield* Effect.promise(() =>
          app.handler(
            new Request("http://localhost/api/pages", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                workspaceId: defaultWorkspaceId,
                folderId: null,
                title: "Wire Shape Page",
              }),
            }),
          ),
        )

        const createdPage = yield* Effect.promise(() => pageRes.json())

        const savedRes = yield* Effect.promise(() =>
          app.handler(
            new Request(`http://localhost/api/pages/${createdPage.id}`, {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ expectedVersion: 1, title: "Saved Wire Shape" }),
            }),
          ),
        )

        const savedBody = yield* Effect.promise(() => savedRes.json())

        const deletedPageRes = yield* Effect.promise(() =>
          app.handler(
            new Request(`http://localhost/api/pages/${createdPage.id}`, { method: "DELETE" }),
          ),
        )

        const deletedPageBody = yield* Effect.promise(() => deletedPageRes.json())

        const folderRes = yield* Effect.promise(() =>
          app.handler(
            new Request("http://localhost/api/folders", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ workspaceId: defaultWorkspaceId, name: "Wire Shape Folder" }),
            }),
          ),
        )

        const createdFolder = yield* Effect.promise(() => folderRes.json())

        const deletedFolderRes = yield* Effect.promise(() =>
          app.handler(
            new Request(`http://localhost/api/folders/${createdFolder.id}`, { method: "DELETE" }),
          ),
        )

        const deletedFolderBody = yield* Effect.promise(() => deletedFolderRes.json())

        expect({
          savedKeys: Object.keys(savedBody).toSorted(),
          deletedPageKeys: Object.keys(deletedPageBody).toSorted(),
          deletedFolderKeys: Object.keys(deletedFolderBody).toSorted(),
        }).toEqual({
          savedKeys: ["draftVersion", "id", "updatedAt"],
          deletedPageKeys: ["deletedAt", "id"],
          deletedFolderKeys: ["deletedAt", "id"],
        })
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
            Layer.provide(
              Layer.mergeAll(
                InMemoryServerRepoLayer,
                InMemoryMediaServiceLayer,
                WorkspaceEventsLayer,
              ),
            ),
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
            Layer.provide(
              Layer.mergeAll(
                InMemoryServerRepoLayer,
                InMemoryMediaServiceLayer,
                WorkspaceEventsLayer,
              ),
            ),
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

  it.effect("protects GET /api/workspaces/:wsId/events with Bearer auth and allows client-id CORS preflight", () =>
    Effect.acquireUseRelease(
      Effect.sync(() =>
        HttpRouter.toWebHandler(
          createTypespaceHttpRoutes({
            allowedOrigins: ["https://notes.example.com"],
            apiToken: "secret-token",
          }).pipe(
            Layer.provide(
              Layer.mergeAll(
                InMemoryServerRepoLayer,
                InMemoryMediaServiceLayer,
                WorkspaceEventsLayer,
              ),
            ),
          ),
          { disableLogger: true },
        ),
      ),
      (app) =>
        Effect.gen(function* () {
          const unauthorizedSse = yield* Effect.promise(() =>
            app.handler(new Request(`http://localhost/api/workspaces/${defaultWorkspaceId}/events`)),
          )

          const authorizedSse = yield* Effect.promise(() =>
            app.handler(
              new Request(`http://localhost/api/workspaces/${defaultWorkspaceId}/events`, {
                headers: { authorization: "Bearer secret-token" },
              }),
            ),
          )

          const sse = yield* makeSseFrameReader(authorizedSse)
          const connectedFrame = yield* sse.nextFrame.pipe(Effect.ensuring(sse.close))

          const preflight = yield* Effect.promise(() =>
            app.handler(
              new Request("http://localhost/api/pages", {
                method: "OPTIONS",
                headers: {
                  origin: "https://notes.example.com",
                  "access-control-request-method": "POST",
                  "access-control-request-headers": `content-type, ${CLIENT_ID_HEADER}`,
                },
              }),
            ),
          )

          expect({
            unauthorizedStatus: unauthorizedSse.status,
            authorizedStatus: authorizedSse.status,
            connectedFrame,
            allowedHeaders: preflight.headers.get("access-control-allow-headers"),
          }).toEqual({
            unauthorizedStatus: 401,
            authorizedStatus: 200,
            connectedFrame: `event: connected\ndata: {"workspaceId":"${defaultWorkspaceId}"}`,
            allowedHeaders: `content-type, ${CLIENT_ID_HEADER}`,
          })
        }),
      (app) => Effect.promise(() => app.dispose()),
    ),
  )

  it.effect("emits deterministic SSE keepalive comments on the configured interval", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const routesLayer = createTypespaceHttpRoutes({
          sseKeepaliveInterval: "10 seconds",
        }).pipe(
          Layer.provide(
            Layer.mergeAll(
              InMemoryServerRepoLayer,
              InMemoryMediaServiceLayer,
              WorkspaceEventsLayer,
            ),
          ),
        )

        const handler = yield* HttpRouter.toHttpEffect(routesLayer)

        const request = HttpServerRequest.fromWeb(
          new Request(`http://localhost/api/workspaces/${defaultWorkspaceId}/events`),
        )

        const response = yield* handler.pipe(
          Effect.provideService(HttpServerRequest.HttpServerRequest, request),
        )

        if (!Predicate.isTagged(response.body, "Stream")) {
          expect.unreachable("Expected streaming SSE body")
        }

        const decoder = new TextDecoder()

        const collector = yield* response.body.stream.pipe(
          Stream.take(2),
          Stream.map((chunk) => decoder.decode(chunk)),
          Stream.runCollect,
          Effect.forkScoped,
        )

        yield* TestClock.adjust("10 seconds")

        const frames = yield* Fiber.join(collector)

        expect(frames).toEqual([
          `event: connected\ndata: {"workspaceId":"${defaultWorkspaceId}"}\n\n`,
          ": keepalive\n\n",
        ])
      }),
    ),
  )
})

function makeSseFrameReader(response: Response) {
  return Effect.gen(function* () {
    const body = response.body

    if (!body) {
      return yield* Effect.die(new Error("Expected streaming SSE response body"))
    }

    const reader = body.getReader()
    const decoder = new TextDecoder()
    const bufferRef = yield* Ref.make("")

    const nextFrame: Effect.Effect<string> = Effect.gen(function* () {
      const current = yield* Ref.get(bufferRef)
      const boundary = current.indexOf("\n\n")

      if (boundary !== -1) {
        yield* Ref.set(bufferRef, current.slice(boundary + 2))

        return current.slice(0, boundary)
      }

      const chunk = yield* Effect.promise(() => reader.read())

      if (chunk.done) {
        return yield* Effect.die(new Error(`SSE stream closed early: ${current}`))
      }

      yield* Ref.set(bufferRef, current + decoder.decode(chunk.value, { stream: true }))

      return yield* nextFrame
    })

    const close = Effect.promise(() => reader.cancel())

    return { nextFrame, close }
  })
}

function parseWorkspaceChangeFrame(frame: string) {
  const lines = frame.split("\n")
  const eventLine = lines.find((line) => line.startsWith("event: "))
  const dataLine = lines.find((line) => line.startsWith("data: "))

  if (!eventLine || !dataLine) {
    throw new Error(`Malformed SSE frame: ${frame}`)
  }

  return {
    event: eventLine.slice("event: ".length),
    data: Schema.decodeSync(Schema.fromJsonString(WorkspaceChangeEvent))(
      dataLine.slice("data: ".length),
    ),
  }
}
