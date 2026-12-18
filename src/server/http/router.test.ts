import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Predicate, Ref, Schema, Stream } from "effect"
import { TestClock } from "effect/testing"
import {
  FetchHttpClient,
  FindMyWay,
  HttpClient,
  HttpRouter,
  HttpServer,
  HttpServerRequest,
} from "effect/http"
import { HttpApiClient, HttpApiTest } from "effect/http-api"
import {
  CLIENT_ID_HEADER,
  MAX_MEDIA_BYTE_SIZE,
  WorkspaceChangeEvent,
} from "../../shared/api/contracts.ts"
import { FolderId, defaultWorkspaceId } from "../../shared/domain/document.ts"
import {
  FolderNotFoundError,
  InvalidMediaError,
  PageNotFoundError,
  VersionConflictError,
} from "../../shared/domain/workspace.ts"
import { TypespaceApi } from "../../shared/api/typespace-api.ts"
import { sqliteDbLayer } from "../db/client.ts"
import { sqliteMediaServiceLayer } from "../features/media/media-service.ts"
import { WorkspaceEventsLayer } from "../features/workspaces/events-service.ts"
import { DrizzleServerRepoLayer } from "../repos/drizzle-server-repo.ts"
import { TypespaceApiHandlersLayer } from "./api-handlers.ts"
import { createTypespaceAppLayer } from "./router.ts"

const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])

const EXPECTED_SECURITY_HEADERS = {
  nosniff: "nosniff",
  frameOptions: "DENY",
  referrerPolicy: "strict-origin-when-cross-origin",
}

const OpenApiSummary = Schema.Struct({
  openapi: Schema.String,
  info: Schema.Struct({
    title: Schema.String,
    version: Schema.String,
  }),
  paths: Schema.Struct({
    "/api/workspaces/{wsId}/tree": Schema.Unknown,
    "/api/pages": Schema.Unknown,
    "/api/folders": Schema.Unknown,
    "/api/media/presign": Schema.Unknown,
  }),
})

type TestWebAppOptions = Parameters<typeof createTypespaceAppLayer>[0]

type TestWebApp = ReturnType<typeof makeTestApp>

const TestGroupLayer = TypespaceApiHandlersLayer.pipe(
  Layer.provide(
    Layer.mergeAll(
      DrizzleServerRepoLayer,
      sqliteMediaServiceLayer(),
      WorkspaceEventsLayer,
    ).pipe(Layer.provide(sqliteDbLayer(":memory:"))),
  ),
  Layer.merge(HttpServer.layerServices),
)

function makeTestApp(
  options?: TestWebAppOptions,
  routerConfig?: Partial<FindMyWay.RouterConfig>,
) {
  return HttpRouter.toWebHandler(
    createTypespaceAppLayer(options).pipe(Layer.provide(sqliteDbLayer(":memory:"))),
    { disableLogger: true, routerConfig },
  )
}

function withTestWebApp<A, E, R>(
  options: TestWebAppOptions,
  use: (
    app: TestWebApp,
    httpClientLayer: Layer.Layer<HttpClient.HttpClient>,
  ) => Effect.Effect<A, E, R>,
  routerConfig?: Partial<FindMyWay.RouterConfig>,
) {
  return Effect.acquireUseRelease(
    Effect.sync(() => makeTestApp(options, routerConfig)),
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

function withStaticDir<A, E, R>(
  use: (app: TestWebApp) => Effect.Effect<A, E, R>,
) {
  return Effect.acquireUseRelease(
    Effect.sync(() => mkdtempSync(path.join(tmpdir(), "typespace-static-"))),
    (dir) =>
      Effect.gen(function* () {
        yield* Effect.promise(() =>
          Bun.write(path.join(dir, "index.html"), "<!doctype html><div id='app'></div>"),
        )
        yield* Effect.promise(() =>
          Bun.write(path.join(dir, "assets/app.js"), "console.log('typespace')"),
        )

        return yield* withTestWebApp({ staticDir: dir }, (app) => use(app))
      }),
    (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
  )
}

function fetchApp(app: TestWebApp, pathname: string, init?: RequestInit) {
  return Effect.promise(() => app.handler(new Request(`http://localhost${pathname}`, init)))
}

interface SendJsonOptions<Payload> {
  readonly body?: Payload | undefined
  readonly headers?: Readonly<Record<string, string>> | undefined
}

function sendJson<Payload>(
  app: TestWebApp,
  method: string,
  pathname: string,
  options: SendJsonOptions<Payload> = {},
) {
  return fetchApp(app, pathname, {
    method,
    headers: {
      ...(options.body !== undefined && { "content-type": "application/json" }),
      ...options.headers,
    },
    ...(options.body !== undefined && { body: JSON.stringify(options.body) }),
  })
}

function withWorkspaceSse<A, E, R>(
  app: TestWebApp,
  use: (sse: { readonly nextFrame: Effect.Effect<string>; readonly response: Response }) => Effect.Effect<A, E, R>,
) {
  return Effect.gen(function* () {
    const response = yield* fetchApp(app, `/api/workspaces/${defaultWorkspaceId}/events`)
    const reader = yield* makeSseFrameReader(response)

    return yield* use({ nextFrame: reader.nextFrame, response }).pipe(Effect.ensuring(reader.close))
  })
}

function uploadConfirmedPng(app: TestWebApp, apiToken?: string) {
  const authHeaders = apiToken !== undefined ? { authorization: `Bearer ${apiToken}` } : undefined

  return Effect.gen(function* () {
    const presignRes = yield* sendJson(app, "POST", "/api/media/presign", {
      body: { workspaceId: defaultWorkspaceId, mimeType: "image/png", byteSize: PNG_BYTES.byteLength },
      headers: authHeaders,
    })

    const presigned = yield* Effect.promise(() => presignRes.json())

    yield* fetchApp(app, presigned.uploadUrl, {
      method: "PUT",
      headers: { "content-type": "image/png", ...authHeaders },
      body: PNG_BYTES,
    })

    yield* sendJson(app, "POST", `/api/media/${presigned.assetId}/confirm`, {
      headers: authHeaders,
    })

    return presigned
  })
}

function pickSecurityHeaders(response: Response) {
  return {
    nosniff: response.headers.get("x-content-type-options"),
    frameOptions: response.headers.get("x-frame-options"),
    referrerPolicy: response.headers.get("referrer-policy"),
  }
}

function pickChangeFields(event: WorkspaceChangeEvent) {
  return {
    type: event.type,
    workspaceId: event.workspaceId,
    entityId: event.entityId,
    version: event.version,
    clientId: event.clientId,
  }
}

function makeChunkedOversizedStream(totalBytes: number): ReadableStream<Uint8Array> {
  const chunkSize = 512 * 1024
  const chunk = new Uint8Array(chunkSize)
  const sent = { value: 0 }

  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent.value >= totalBytes) {
        controller.close()

        return
      }

      const remaining = totalBytes - sent.value
      const next = remaining >= chunkSize ? chunk : chunk.subarray(0, remaining)
      sent.value += next.byteLength
      controller.enqueue(next)
    },
  })
}

describe("TypespaceApi HTTP transport", () => {
  it.effect("serves seeded workspace tree and creates pages with kind inside folders", () =>
    Effect.gen(function* () {
      const client = yield* HttpApiTest.groups(TypespaceApi, ["workspaces", "pages", "folders"])
      const tree = yield* client.workspaces.getTree({ params: { wsId: defaultWorkspaceId } })

      const folder = yield* client.folders.create({
        payload: { workspaceId: defaultWorkspaceId, name: "Architecture" },
      })

      const page = yield* client.pages.create({
        payload: { workspaceId: defaultWorkspaceId, folderId: folder.id, kind: "note", title: "Fresh Note" },
      })

      const fetched = yield* client.pages.get({ params: { id: page.id } })

      expect(tree.folders.length).toBeGreaterThanOrEqual(2)
      expect({ title: fetched.title, folderId: fetched.folderId, kind: fetched.kind }).toEqual({
        title: "Fresh Note",
        folderId: folder.id,
        kind: "note",
      })
    }).pipe(Effect.provide(TestGroupLayer)),
  )

  it.effect("creates nested folders, updates parentId, deletes, and maps FolderNotFoundError", () =>
    Effect.gen(function* () {
      const client = yield* HttpApiTest.groups(TypespaceApi, ["folders"])

      const parent = yield* client.folders.create({
        payload: { workspaceId: defaultWorkspaceId, name: "Projects" },
      })

      const folder = yield* client.folders.create({
        payload: { workspaceId: defaultWorkspaceId, name: "Scratch", parentId: parent.id },
      })

      const updated = yield* client.folders.update({
        params: { id: folder.id },
        payload: { name: "Archive", isOpen: false, parentId: null },
      })

      yield* client.folders.remove({ params: { id: folder.id } })
      const missing = yield* Effect.flip(client.folders.remove({ params: { id: FolderId.make(folder.id) } }))

      expect({
        createdParentId: folder.parentId,
        name: updated.name,
        isOpen: updated.isOpen,
        updatedParentId: updated.parentId,
      }).toEqual({ createdParentId: parent.id, name: "Archive", isOpen: false, updatedParentId: null })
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

      expect({ id: restored.id, kind: restored.kind }).toEqual({ id: created.id, kind: "note" })
    }).pipe(Effect.provide(TestGroupLayer)),
  )

  it.effect("maps VersionConflictError (409), PageNotFoundError (404), and FolderNotFoundError (404) on pages", () =>
    Effect.gen(function* () {
      const client = yield* HttpApiTest.groups(TypespaceApi, ["pages"])

      const created = yield* client.pages.create({
        payload: { workspaceId: defaultWorkspaceId, folderId: null, title: "Conflict Route" },
      })

      const missingFolder = yield* Effect.flip(
        client.pages.save({
          params: { id: created.id },
          payload: { expectedVersion: 1, folderId: FolderId.make("missing-folder") },
        }),
      )

      yield* client.pages.save({ params: { id: created.id }, payload: { expectedVersion: 1, title: "Updated" } })

      const conflict = yield* Effect.flip(
        client.pages.save({ params: { id: created.id }, payload: { expectedVersion: 1, title: "Stale" } }),
      )

      yield* client.pages.remove({ params: { id: created.id } })
      const notFound = yield* Effect.flip(client.pages.get({ params: { id: created.id } }))

      expect(missingFolder).toBeInstanceOf(FolderNotFoundError)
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

      const unuploaded = yield* Effect.flip(client.media.confirm({ params: { id: presigned.assetId } }))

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

describe("createTypespaceAppLayer", () => {
  it.effect("uploads binary media via PUT /api/media/upload/:id and serves it from GET /media/:wsId/:filename", () =>
    withTestWebApp({}, (app, httpClientLayer) =>
      Effect.gen(function* () {
        const client = yield* HttpApiClient.make(TypespaceApi, { baseUrl: "http://localhost" })

        const presigned = yield* client.media.presign({
          payload: { workspaceId: defaultWorkspaceId, mimeType: "image/png", byteSize: PNG_BYTES.byteLength },
        })

        const uploadRes = yield* fetchApp(app, presigned.uploadUrl, {
          method: "PUT",
          headers: { "content-type": "image/png" },
          body: PNG_BYTES,
        })

        yield* client.media.confirm({ params: { id: presigned.assetId } })
        const getRes = yield* fetchApp(app, presigned.publicUrl)
        const body = yield* Effect.promise(() => getRes.arrayBuffer())

        expect([uploadRes.status, getRes.status]).toEqual([204, 200])
        expect(getRes.headers.get("content-type")).toBe("image/png")
        expect(Array.from(new Uint8Array(body))).toEqual(Array.from(PNG_BYTES))
      }).pipe(Effect.provide(httpClientLayer)),
    ),
  )

  it.effect("sends HTTP/2-safe SSE headers and streams connected frame", () =>
    withTestWebApp({}, (app) =>
      withWorkspaceSse(app, (sse) =>
        Effect.gen(function* () {
          const connectedFrame = yield* sse.nextFrame

          expect({
            status: sse.response.status,
            contentType: sse.response.headers.get("content-type"),
            cacheControl: sse.response.headers.get("cache-control"),
            accelBuffering: sse.response.headers.get("x-accel-buffering"),
            connection: sse.response.headers.get("connection"),
            connectedFrame,
          }).toEqual({
            status: 200,
            contentType: "text/event-stream; charset=utf-8",
            cacheControl: "no-cache, no-transform",
            accelBuffering: "no",
            connection: null,
            connectedFrame: `event: connected\ndata: {"workspaceId":"${defaultWorkspaceId}"}`,
          })
        }),
      ),
    ),
  )

  it.effect("streams page_created and page_saved SSE frames with clientId", () =>
    withTestWebApp({}, (app) =>
      withWorkspaceSse(app, (sse) =>
        Effect.gen(function* () {
          yield* sse.nextFrame

          const createRes = yield* sendJson(app, "POST", "/api/pages", {
            body: { workspaceId: defaultWorkspaceId, folderId: null, title: "Live Page" },
            headers: { [CLIENT_ID_HEADER]: "web-tab-1" },
          })

          const created = yield* Effect.promise(() => createRes.json())
          const createdFrame = parseWorkspaceChangeFrame(yield* sse.nextFrame)

          yield* sendJson(app, "PATCH", `/api/pages/${created.id}`, {
            body: { expectedVersion: 1, title: "Updated Live Page" },
            headers: { [CLIENT_ID_HEADER]: "web-tab-2" },
          })

          const savedFrame = parseWorkspaceChangeFrame(yield* sse.nextFrame)

          expect([createdFrame, savedFrame].map((frame) => pickChangeFields(frame.data))).toEqual([
            { type: "page_created", workspaceId: defaultWorkspaceId, entityId: created.id, version: 1, clientId: "web-tab-1" },
            { type: "page_saved", workspaceId: defaultWorkspaceId, entityId: created.id, version: 2, clientId: "web-tab-2" },
          ])
        }),
      ),
    ),
  )

  it.effect("streams page_deleted and page_restored SSE frames", () =>
    withTestWebApp({}, (app) =>
      withWorkspaceSse(app, (sse) =>
        Effect.gen(function* () {
          yield* sse.nextFrame

          const createRes = yield* sendJson(app, "POST", "/api/pages", {
            body: { workspaceId: defaultWorkspaceId, folderId: null, title: "Trash Page" },
          })

          const created = yield* Effect.promise(() => createRes.json())
          yield* sse.nextFrame

          yield* sendJson(app, "DELETE", `/api/pages/${created.id}`, {
            headers: { [CLIENT_ID_HEADER]: "web-tab-1" },
          })

          const deletedFrame = parseWorkspaceChangeFrame(yield* sse.nextFrame)

          yield* sendJson(app, "POST", `/api/pages/${created.id}/restore`, {
            headers: { [CLIENT_ID_HEADER]: "web-tab-1" },
          })

          const restoredFrame = parseWorkspaceChangeFrame(yield* sse.nextFrame)

          expect([deletedFrame, restoredFrame].map((frame) => pickChangeFields(frame.data))).toEqual([
            { type: "page_deleted", workspaceId: defaultWorkspaceId, entityId: created.id, version: null, clientId: "web-tab-1" },
            { type: "page_restored", workspaceId: defaultWorkspaceId, entityId: created.id, version: 1, clientId: "web-tab-1" },
          ])
        }),
      ),
    ),
  )

  it.effect("streams workspace_change SSE frames on folder mutations", () =>
    withTestWebApp({}, (app) =>
      withWorkspaceSse(app, (sse) =>
        Effect.gen(function* () {
          yield* sse.nextFrame

          const createRes = yield* sendJson(app, "POST", "/api/folders", {
            body: { workspaceId: defaultWorkspaceId, name: "Live Folder" },
            headers: { [CLIENT_ID_HEADER]: "native-1" },
          })

          const created = yield* Effect.promise(() => createRes.json())
          const createdFrame = parseWorkspaceChangeFrame(yield* sse.nextFrame)

          yield* sendJson(app, "PATCH", `/api/folders/${created.id}`, { body: { name: "Renamed Folder" } })
          const updatedFrame = parseWorkspaceChangeFrame(yield* sse.nextFrame)

          yield* sendJson(app, "DELETE", `/api/folders/${created.id}`, {
            headers: { [CLIENT_ID_HEADER]: "native-1" },
          })

          const deletedFrame = parseWorkspaceChangeFrame(yield* sse.nextFrame)

          expect([createdFrame, updatedFrame, deletedFrame].map((frame) => pickChangeFields(frame.data))).toEqual([
            { type: "folder_created", workspaceId: defaultWorkspaceId, entityId: created.id, version: null, clientId: "native-1" },
            { type: "folder_updated", workspaceId: defaultWorkspaceId, entityId: created.id, version: null, clientId: null },
            { type: "folder_deleted", workspaceId: defaultWorkspaceId, entityId: created.id, version: null, clientId: "native-1" },
          ])
        }),
      ),
    ),
  )

  it.effect("serves OpenAPI spec at /api/openapi.json with core workspace routes", () =>
    withTestWebApp({}, (app) =>
      Effect.gen(function* () {
        const res = yield* fetchApp(app, "/api/openapi.json")
        const body = yield* Effect.promise(() => res.text())
        const spec = yield* Schema.decodeEffect(Schema.fromJsonString(OpenApiSummary))(body)

        expect(res.status).toBe(200)
        expect(res.headers.get("content-type")).toContain("application/json")
        expect({
          openapi: spec.openapi,
          version: spec.info.version,
          hasCorePaths:
            spec.paths["/api/workspaces/{wsId}/tree"] !== undefined &&
            spec.paths["/api/pages"] !== undefined &&
            spec.paths["/api/folders"] !== undefined &&
            spec.paths["/api/media/presign"] !== undefined,
        }).toEqual({ openapi: "3.1.0", version: "0.1.0-beta.1", hasCorePaths: true })
      }),
    ),
  )

  it.effect("strips internal workspaceId from save and delete HTTP responses", () =>
    withTestWebApp({}, (app) =>
      Effect.gen(function* () {
        const pageRes = yield* sendJson(app, "POST", "/api/pages", {
          body: { workspaceId: defaultWorkspaceId, folderId: null, title: "Wire Shape Page" },
        })

        const createdPage = yield* Effect.promise(() => pageRes.json())

        const savedRes = yield* sendJson(app, "PATCH", `/api/pages/${createdPage.id}`, {
          body: { expectedVersion: 1, title: "Saved Wire Shape" },
        })

        const savedBody = yield* Effect.promise(() => savedRes.json())
        const deletedPageRes = yield* sendJson(app, "DELETE", `/api/pages/${createdPage.id}`)
        const deletedPageBody = yield* Effect.promise(() => deletedPageRes.json())

        const folderRes = yield* sendJson(app, "POST", "/api/folders", {
          body: { workspaceId: defaultWorkspaceId, name: "Wire Shape Folder" },
        })

        const createdFolder = yield* Effect.promise(() => folderRes.json())
        const deletedFolderRes = yield* sendJson(app, "DELETE", `/api/folders/${createdFolder.id}`)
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
  it.effect("enforces Bearer auth with case-insensitive scheme and omits wildcard CORS by default", () =>
    withTestWebApp({ apiToken: "secret-token" }, (app) =>
      Effect.gen(function* () {
        const missingAuth = yield* fetchApp(app, "/api/openapi.json")

        const wrongLength = yield* fetchApp(app, "/api/openapi.json", {
          headers: { authorization: "Bearer short" },
        })

        const lowerBearer = yield* fetchApp(app, "/api/openapi.json", {
          headers: { authorization: "bearer secret-token", origin: "https://any.example.com" },
        })

        expect({
          missingStatus: missingAuth.status,
          wrongLengthStatus: wrongLength.status,
          lowerBearerStatus: lowerBearer.status,
          defaultCorsHeader: lowerBearer.headers.get("access-control-allow-origin"),
        }).toEqual({
          missingStatus: 401,
          wrongLengthStatus: 401,
          lowerBearerStatus: 200,
          defaultCorsHeader: null,
        })
      }),
    ),
  )

  it.effect("blocks auth bypass variants across API, upload, and SSE routes under default routing", () =>
    withTestWebApp({ apiToken: "secret-token" }, (app) =>
      Effect.gen(function* () {
        const requests = [
          new Request("http://localhost/API/openapi.json"),
          new Request("http://localhost//api/openapi.json"),
          new Request("http://localhost/%61pi/openapi.json"),
          new Request(`http://localhost/API/workspaces/${defaultWorkspaceId}/tree`),
          new Request("http://localhost/api/media/upload/some-id", { method: "PUT", body: PNG_BYTES }),
          new Request("http://localhost/API/media/upload/some-id", { method: "PUT", body: PNG_BYTES }),
          new Request("http://localhost/api/pages", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ workspaceId: defaultWorkspaceId, folderId: null }),
          }),
          new Request(`http://localhost/api/workspaces/${defaultWorkspaceId}/events`),
        ]

        const statuses = yield* Effect.forEach(requests, (req) =>
          Effect.promise(() => app.handler(req)).pipe(Effect.map((res) => res.status)),
        )

        expect(statuses).toEqual([401, 401, 401, 401, 401, 401, 401, 401])
      }),
    ),
  )

  it.effect("blocks auth bypass variants under FindMyWay.strictConfig with 401 or 404 (never 200)", () =>
    withTestWebApp(
      { apiToken: "secret-token" },
      (app) =>
        Effect.gen(function* () {
          const requests = [
            new Request("http://localhost/API/openapi.json"),
            new Request("http://localhost//api/openapi.json"),
            new Request("http://localhost/%61pi/openapi.json"),
            new Request(`http://localhost/API/workspaces/${defaultWorkspaceId}/tree`),
            new Request("http://localhost/api/media/upload/some-id", { method: "PUT", body: PNG_BYTES }),
            new Request("http://localhost/API/media/upload/some-id", { method: "PUT", body: PNG_BYTES }),
            new Request("http://localhost/api/pages", { method: "POST" }),
            new Request(`http://localhost/api/workspaces/${defaultWorkspaceId}/events`),
          ]

          const statuses = yield* Effect.forEach(requests, (req) =>
            Effect.promise(() => app.handler(req)).pipe(Effect.map((res) => res.status)),
          )

          expect(statuses).toEqual([404, 404, 404, 404, 401, 404, 401, 401])
        }),
      FindMyWay.strictConfig,
    ),
  )

  it.effect("enforces configured CORS origins on API requests", () =>
    withTestWebApp(
      { allowedOrigins: ["https://notes.example.com", "http://localhost:5173"], apiToken: "secret-token" },
      (app) =>
        Effect.gen(function* () {
          const allowed = yield* fetchApp(app, "/api/openapi.json", {
            headers: { authorization: "Bearer secret-token", origin: "https://notes.example.com" },
          })

          const blocked = yield* fetchApp(app, "/api/openapi.json", {
            headers: { authorization: "Bearer secret-token", origin: "https://evil.example.com" },
          })

          expect({
            allowedOrigin: allowed.headers.get("access-control-allow-origin"),
            blockedOrigin: blocked.headers.get("access-control-allow-origin"),
          }).toEqual({ allowedOrigin: "https://notes.example.com", blockedOrigin: null })
        }),
    ),
  )

  it.effect("allows client-id header in CORS preflight requests", () =>
    withTestWebApp({ allowedOrigins: ["https://notes.example.com"], apiToken: "secret-token" }, (app) =>
      Effect.gen(function* () {
        const preflight = yield* fetchApp(app, "/api/pages", {
          method: "OPTIONS",
          headers: {
            origin: "https://notes.example.com",
            "access-control-request-method": "POST",
            "access-control-request-headers": `content-type, ${CLIENT_ID_HEADER}`,
          },
        })

        expect({
          status: preflight.status,
          allowedHeaders: preflight.headers.get("access-control-allow-headers"),
        }).toEqual({ status: 204, allowedHeaders: `content-type, ${CLIENT_ID_HEADER}` })
      }),
    ),
  )

  it.effect("attaches security headers to 401, 404, and OPTIONS responses", () =>
    withTestWebApp({ allowedOrigins: ["https://notes.example.com"], apiToken: "secret-token" }, (app) =>
      Effect.gen(function* () {
        const unauthorized = yield* fetchApp(app, "/api/openapi.json")
        const notFound = yield* fetchApp(app, "/no-such-route")

        const preflight = yield* fetchApp(app, "/api/pages", {
          method: "OPTIONS",
          headers: { origin: "https://notes.example.com", "access-control-request-method": "POST" },
        })

        expect({
          statuses: [unauthorized.status, notFound.status, preflight.status],
          unauthorizedHeaders: pickSecurityHeaders(unauthorized),
          notFoundHeaders: pickSecurityHeaders(notFound),
          preflightHeaders: pickSecurityHeaders(preflight),
        }).toEqual({
          statuses: [401, 404, 204],
          unauthorizedHeaders: EXPECTED_SECURITY_HEADERS,
          notFoundHeaders: EXPECTED_SECURITY_HEADERS,
          preflightHeaders: EXPECTED_SECURITY_HEADERS,
        })
      }),
    ),
  )

  it.effect("serves static SPA assets and index fallback when staticDir is configured", () =>
    withStaticDir((app) =>
      Effect.gen(function* () {
        const indexRes = yield* fetchApp(app, "/")
        const assetRes = yield* fetchApp(app, "/assets/app.js")
        const spaFallbackRes = yield* fetchApp(app, "/workspace/note")
        const directoryPathRes = yield* fetchApp(app, "/assets")

        expect([indexRes.status, assetRes.status, spaFallbackRes.status, directoryPathRes.status]).toEqual([
          200, 200, 200, 200,
        ])
        expect(assetRes.headers.get("cache-control")).toContain("immutable")
        expect(yield* Effect.promise(() => directoryPathRes.text())).toContain("id='app'")
      }),
    ),
  )

  it.effect("hardens staticSpaRoutes against malformed URLs, backend prefixes, and 4096-char paths", () =>
    withStaticDir((app) =>
      Effect.gen(function* () {
        const paths = ["//[", "//api/missing", "/API/missing", "/MEDIA/missing", "/%61pi/missing", `/${"a".repeat(4096)}`]

        const statuses = yield* Effect.forEach(paths, (pathname) =>
          fetchApp(app, pathname).pipe(Effect.map((res) => res.status)),
        )

        expect(statuses).toEqual([200, 404, 404, 404, 404, 200])
      }),
    ),
  )

  it.effect("protects GET /api/workspaces/:wsId/events with Bearer auth", () =>
    withTestWebApp({ apiToken: "secret-token" }, (app) =>
      Effect.gen(function* () {
        const unauthorizedSse = yield* fetchApp(app, `/api/workspaces/${defaultWorkspaceId}/events`)

        const authorizedSse = yield* fetchApp(app, `/api/workspaces/${defaultWorkspaceId}/events`, {
          headers: { authorization: "Bearer secret-token" },
        })

        const sse = yield* makeSseFrameReader(authorizedSse)
        const connectedFrame = yield* sse.nextFrame.pipe(Effect.ensuring(sse.close))

        expect({
          unauthorizedStatus: unauthorizedSse.status,
          authorizedStatus: authorizedSse.status,
          connectedFrame,
        }).toEqual({
          unauthorizedStatus: 401,
          authorizedStatus: 200,
          connectedFrame: `event: connected\ndata: {"workspaceId":"${defaultWorkspaceId}"}`,
        })
      }),
    ),
  )

  it.effect("emits deterministic SSE keepalive comments on the configured interval", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const routesLayer = createTypespaceAppLayer({ sseKeepaliveInterval: "10 seconds" }).pipe(
          Layer.provide(sqliteDbLayer(":memory:")),
        )

        const handler = yield* HttpRouter.toHttpEffect(routesLayer)
        const request = HttpServerRequest.fromWeb(new Request(`http://localhost/api/workspaces/${defaultWorkspaceId}/events`))
        const response = yield* handler.pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, request))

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

        expect(frames).toEqual([`event: connected\ndata: {"workspaceId":"${defaultWorkspaceId}"}\n\n`, ": keepalive\n\n"])
      }),
    ),
  )

  it.effect("rejects oversized Content-Length and real chunked >10MB uploads with 413", () =>
    withTestWebApp({}, (app) =>
      Effect.gen(function* () {
        const presignRes = yield* sendJson(app, "POST", "/api/media/presign", {
          body: { workspaceId: defaultWorkspaceId, mimeType: "image/png", byteSize: 8 },
        })

        const presigned = yield* Effect.promise(() => presignRes.json())

        const headerOversized = yield* fetchApp(app, presigned.uploadUrl, {
          method: "PUT",
          headers: { "content-type": "image/png", "content-length": String(MAX_MEDIA_BYTE_SIZE + 1) },
          body: new Uint8Array([1, 2, 3]),
        })

        const chunkedOversized = yield* fetchApp(app, presigned.uploadUrl, {
          method: "PUT",
          headers: { "content-type": "image/png" },
          body: makeChunkedOversizedStream(MAX_MEDIA_BYTE_SIZE + 1024),
        })

        expect([headerOversized.status, chunkedOversized.status]).toEqual([413, 413])
      }),
    ),
  )

  it.effect("serves confirmed media with sandbox CSP and public vs private Cache-Control", () =>
    Effect.gen(function* () {
      const publicHeaders = yield* withTestWebApp({}, (app) =>
        Effect.gen(function* () {
          const presigned = yield* uploadConfirmedPng(app)
          const res = yield* fetchApp(app, presigned.publicUrl)

          return {
            csp: res.headers.get("content-security-policy"),
            cacheControl: res.headers.get("cache-control"),
          }
        }),
      )

      const privateHeaders = yield* withTestWebApp({ apiToken: "secret-token" }, (app) =>
        Effect.gen(function* () {
          const presigned = yield* uploadConfirmedPng(app, "secret-token")
          const res = yield* fetchApp(app, presigned.publicUrl)

          return { status: res.status, cacheControl: res.headers.get("cache-control") }
        }),
      )

      expect(publicHeaders).toEqual({
        csp: "default-src 'none'; sandbox",
        cacheControl: "public, max-age=31536000, immutable",
      })
      expect(privateHeaders).toEqual({
        status: 200,
        cacheControl: "private, max-age=31536000, immutable",
      })
    }),
  )

  it.effect("returns 404 for missing and traversal GET /media/* requests", () =>
    withTestWebApp({}, (app) =>
      Effect.gen(function* () {
        const missing = yield* fetchApp(app, `/media/${defaultWorkspaceId}/missing.png`)
        const traversal = yield* fetchApp(app, "/media/..%2Fsecret/file.png")

        expect([missing.status, traversal.status]).toEqual([404, 404])
      }),
    ),
  )

  it.effect("sanitizes 500 storage errors without leaking SQLite internals", () =>
    withTestWebApp({}, (app) =>
      Effect.gen(function* () {
        const storageErrorRes = yield* sendJson(app, "POST", "/api/pages", {
          body: { workspaceId: "missing-workspace-fk", folderId: null, title: "Should fail FK" },
        })

        const storageErrorText = yield* Effect.promise(() => storageErrorRes.text())

        expect(storageErrorRes.status).toBe(500)
        expect({
          hasTag: storageErrorText.includes("ApiStorageError"),
          hasCause: storageErrorText.includes("cause"),
          hasSqliteLeak: storageErrorText.includes("FOREIGN KEY"),
        }).toEqual({ hasTag: true, hasCause: false, hasSqliteLeak: false })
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
