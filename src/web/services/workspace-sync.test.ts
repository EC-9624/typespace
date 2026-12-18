import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Option, Schema } from "effect"
import { FetchHttpClient, HttpRouter } from "effect/http"
import { sqliteDbLayer } from "../../server/db/client.ts"
import { createTypespaceAppLayer } from "../../server/http/router.ts"
import {
  Folder,
  FolderId,
  Page,
  PageId,
  TypespaceDoc,
  defaultFileKind,
  defaultWorkspaceId,
  directoryView,
} from "../../shared/domain/document.ts"
import { reparentChildrenOnFolderDelete } from "../../shared/domain/filesystem.ts"
import {
  PageNotFoundError,
  PageVersionEntry,
  WorkspaceSaveOutcome,
  WorkspaceSnapshot,
  WorkspaceStorageError,
  WorkspaceStorageService,
  WorkspaceSyncService,
} from "../../shared/domain/workspace.ts"
import {
  TypespaceApiClient,
  TypespaceApiClientLayer,
  typespaceHttpClientLayer,
} from "./api-client.ts"
import { inMemoryWorkspaceStorageLayer } from "./local-storage-workspace.ts"
import { httpWorkspaceSyncLayer, localWorkspaceSyncLayer } from "./workspace-sync.ts"

interface RecordedRequest {
  readonly method: string
  readonly pathname: string
  readonly body: string
}

interface HttpSyncEnvOptions {
  readonly initialLocalSnapshot?: WorkspaceSnapshot | undefined
  readonly capturedRequests?: Array<RecordedRequest> | undefined
  readonly onRequest?: ((req: Request) => Response | null) | undefined
}

function makeTestPage(args: {
  readonly id: string
  readonly title: string
  readonly folderId?: FolderId | null | undefined
  readonly text?: string | undefined
}): Page {
  return Page.make({
    id: PageId.make(args.id),
    folderId: args.folderId ?? null,
    kind: defaultFileKind,
    title: args.title,
    doc: TypespaceDoc.make({
      type: "doc",
      content: [
        args.text !== undefined
          ? { type: "paragraph", content: [{ type: "text", text: args.text }] }
          : { type: "paragraph" },
      ],
    }),
  })
}

const encodePageNotFoundJson = Schema.encodeSync(Schema.fromJsonString(PageNotFoundError))

function makePageNotFoundResponse(pageId: string): Response {
  return new Response(encodePageNotFoundJson(new PageNotFoundError({ pageId })), {
    status: 404,
    headers: { "content-type": "application/json" },
  })
}

function firstTextOf(page: Page | undefined): string {
  const leaf = page?.doc.content[0]?.content?.[0]

  return leaf?.type === "text" ? leaf.text : ""
}

const loadInitialWorkspace = Effect.gen(function* () {
  const sync = yield* WorkspaceSyncService
  const loaded = yield* sync.load
  const snapshot = Option.getOrThrow(Option.fromNullishOr(loaded.snapshot))
  const firstPage = Option.getOrThrow(Option.fromUndefinedOr(snapshot.pages[0]))
  const secondPage = Option.getOrThrow(Option.fromUndefinedOr(snapshot.pages[1]))
  const firstFolder = Option.getOrThrow(Option.fromUndefinedOr(snapshot.folders[0]))
  const secondFolder = Option.getOrThrow(Option.fromUndefinedOr(snapshot.folders[1]))

  const firstVersion = Option.getOrThrow(
    Option.fromUndefinedOr(loaded.versions.find((entry) => entry.pageId === firstPage.id)?.version),
  )

  const secondVersion = Option.getOrThrow(
    Option.fromUndefinedOr(
      loaded.versions.find((entry) => entry.pageId === secondPage.id)?.version,
    ),
  )

  return {
    sync,
    snapshot,
    versions: loaded.versions,
    firstPage,
    secondPage,
    firstFolder,
    secondFolder,
    firstVersion,
    secondVersion,
  }
})

function withHttpSyncEnv<A, E, R>(
  use: Effect.Effect<
    A,
    E,
    R | WorkspaceSyncService | WorkspaceStorageService | TypespaceApiClient
  >,
  options: HttpSyncEnvOptions = {},
) {
  return Effect.acquireUseRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(
        createTypespaceAppLayer().pipe(Layer.provide(sqliteDbLayer(":memory:"))),
        { disableLogger: true },
      ),
    ),
    (app) => {
      const mockFetch: typeof globalThis.fetch = Object.assign(
        async (input: string | URL | globalThis.Request, init?: RequestInit) => {
          const req = new Request(input, init)

          if (options.capturedRequests !== undefined) {
            const cloned = req.clone()
            const body = await cloned.text()
            options.capturedRequests.push({
              method: req.method,
              pathname: new URL(req.url).pathname,
              body,
            })
          }

          const override = options.onRequest?.(req)

          if (override !== undefined && override !== null) {
            return override
          }

          return app.handler(req)
        },
        { preconnect: globalThis.fetch.preconnect },
      )

      const httpClientLayer = typespaceHttpClientLayer("http://localhost").pipe(
        Layer.provide(Layer.succeed(FetchHttpClient.Fetch, mockFetch)),
      )

      const clientLayer = TypespaceApiClientLayer.pipe(Layer.provide(httpClientLayer))
      const storageLayer = inMemoryWorkspaceStorageLayer(options.initialLocalSnapshot)

      const syncLayer = httpWorkspaceSyncLayer(defaultWorkspaceId).pipe(
        Layer.provideMerge(Layer.mergeAll(clientLayer, storageLayer)),
      )

      return use.pipe(Effect.provide(syncLayer))
    },
    (app) => Effect.promise(() => app.dispose()),
  )
}

describe("localWorkspaceSyncLayer", () => {
  it.effect("saves snapshots to local storage and loads them back", () =>
    Effect.gen(function* () {
      const sync = yield* WorkspaceSyncService
      const page = makeTestPage({ id: "page-local", title: "Local Draft" })

      const snapshot = WorkspaceSnapshot.make({
        theme: "light",
        folders: [],
        pages: [page],
        activePageId: page.id,
      })

      const outcome = yield* sync.save({ snapshot, pageId: page.id, expectedVersion: 1 })
      const loaded = yield* sync.load

      expect(outcome).toEqual(WorkspaceSaveOutcome.cases.LocalSaved.make({}))
      expect(loaded.snapshot?.activePageId).toBe(page.id)
    }).pipe(
      Effect.provide(localWorkspaceSyncLayer.pipe(Layer.provide(inMemoryWorkspaceStorageLayer()))),
    ),
  )
})

describe("httpWorkspaceSyncLayer", () => {
  it.effect("hydrates pages, folders, and draftVersions from HttpApi and refreshes localBuffer", () =>
    withHttpSyncEnv(
      Effect.gen(function* () {
        const localBuffer = yield* WorkspaceStorageService
        const sync = yield* WorkspaceSyncService
        const loaded = yield* sync.load
        const buffered = yield* localBuffer.load

        expect(loaded.snapshot).not.toBeNull()
        expect(loaded.versions.length).toBeGreaterThanOrEqual(3)
        expect(Option.isSome(buffered)).toBe(true)
      }),
    ),
  )

  it.effect("filters out a concurrently deleted page (404) during load without failing hydration", () => {
    const missingId = PageId.make("page-2")

    return withHttpSyncEnv(
      Effect.gen(function* () {
        const sync = yield* WorkspaceSyncService
        const loaded = yield* sync.load
        const pageIds = loaded.snapshot?.pages.map((page) => page.id) ?? []

        expect(pageIds).not.toContain(missingId)
        expect(pageIds.length).toBeGreaterThanOrEqual(2)
      }),
      {
        onRequest: (req) =>
          req.method === "GET" && new URL(req.url).pathname === `/api/pages/${missingId}`
            ? makePageNotFoundResponse(missingId)
            : null,
      },
    )
  })

  it.effect("falls back to localBuffer on initial offline boot, then fails load after hydration instead of rolling back", () => {
    const localPage = makeTestPage({ id: "page-offline", title: "Offline Local Copy" })

    const localSnapshot = WorkspaceSnapshot.make({
      theme: "dark",
      folders: [],
      pages: [localPage],
      activePageId: localPage.id,
    })

    const offline = { enabled: true }

    return withHttpSyncEnv(
      Effect.gen(function* () {
        const sync = yield* WorkspaceSyncService
        const initialOffline = yield* sync.load

        expect(initialOffline.snapshot?.activePageId).toBe(localPage.id)

        offline.enabled = false
        const hydrated = yield* sync.load
        expect(hydrated.versions.length).toBeGreaterThanOrEqual(3)

        offline.enabled = true
        const err = yield* Effect.flip(sync.load)
        expect(err).toBeInstanceOf(WorkspaceStorageError)
      }),
      {
        initialLocalSnapshot: localSnapshot,
        onRequest: () => (offline.enabled ? new Response("Unavailable", { status: 503 }) : null),
      },
    )
  })

  it.effect("returns consistent server snapshot when workspace has zero pages instead of mismatched localSnapshot", () => {
    const staleLocalFolder = Folder.make({
      id: FolderId.make("fld-local-only"),
      parentId: null,
      name: "Stale Local Folder",
      isOpen: true,
    })

    const staleLocalPage = makeTestPage({ id: "page-local-only", title: "Stale Local" })

    const localSnapshot = WorkspaceSnapshot.make({
      theme: "dark",
      folders: [staleLocalFolder],
      pages: [staleLocalPage],
      activePageId: staleLocalPage.id,
    })

    return withHttpSyncEnv(
      Effect.gen(function* () {
        const api = yield* TypespaceApiClient
        const sync = yield* WorkspaceSyncService
        const tree = yield* api.workspaces.getTree({ params: { wsId: defaultWorkspaceId } })

        yield* Effect.forEach(tree.pages, (meta) => api.pages.remove({ params: { id: meta.id } }))

        const loaded = yield* sync.load

        expect({
          theme: loaded.snapshot?.theme,
          pageCount: loaded.snapshot?.pages.length,
          folderIds: loaded.snapshot?.folders.map((folder) => folder.id),
        }).toEqual({
          theme: "dark",
          pageCount: 0,
          folderIds: tree.folders.map((folder) => folder.id),
        })
      }),
      { initialLocalSnapshot: localSnapshot },
    )
  })

  it.effect("skips active-page PATCH on no-op save such as theme changes", () => {
    const capturedRequests: Array<RecordedRequest> = []

    return withHttpSyncEnv(
      Effect.gen(function* () {
        const initial = yield* loadInitialWorkspace
        capturedRequests.length = 0

        const outcome = yield* initial.sync.save({
          snapshot: WorkspaceSnapshot.make({ ...initial.snapshot, theme: "dark" }),
          pageId: initial.firstPage.id,
          expectedVersion: initial.firstVersion,
        })

        expect(outcome).toEqual(
          WorkspaceSaveOutcome.cases.Synced.make({
            pageId: initial.firstPage.id,
            draftVersion: initial.firstVersion,
          }),
        )
        expect(capturedRequests).toHaveLength(0)
      }),
      { capturedRequests },
    )
  })

  it.effect("increments draftVersion on active-page edit and omits unchanged folderId from PATCH payload", () => {
    const capturedRequests: Array<RecordedRequest> = []

    return withHttpSyncEnv(
      Effect.gen(function* () {
        const localBuffer = yield* WorkspaceStorageService
        const initial = yield* loadInitialWorkspace
        capturedRequests.length = 0

        const updatedPage = Page.make({ ...initial.firstPage, title: "Synced Title" })

        const nextSnapshot = WorkspaceSnapshot.make({
          ...initial.snapshot,
          pages: initial.snapshot.pages.map((p) =>
            p.id === initial.firstPage.id ? updatedPage : p,
          ),
        })

        const saved = yield* initial.sync.save({
          snapshot: nextSnapshot,
          pageId: initial.firstPage.id,
          expectedVersion: initial.firstVersion,
        })

        const patchRequest = Option.getOrThrow(
          Option.fromUndefinedOr(capturedRequests.find((req) => req.method === "PATCH")),
        )

        expect(saved).toEqual(
          WorkspaceSaveOutcome.cases.Synced.make({
            pageId: initial.firstPage.id,
            draftVersion: initial.firstVersion + 1,
          }),
        )
        expect(patchRequest.body).not.toContain("folderId")
        expect(Option.isSome(yield* localBuffer.load)).toBe(true)
      }),
      { capturedRequests },
    )
  })

  it.effect("detects 409 VersionConflictError on stale active-page save", () =>
    withHttpSyncEnv(
      Effect.gen(function* () {
        const initial = yield* loadInitialWorkspace

        const editedOnce = WorkspaceSnapshot.make({
          ...initial.snapshot,
          pages: initial.snapshot.pages.map((p) =>
            p.id === initial.firstPage.id ? Page.make({ ...p, title: "Version 2" }) : p,
          ),
        })

        yield* initial.sync.save({
          snapshot: editedOnce,
          pageId: initial.firstPage.id,
          expectedVersion: initial.firstVersion,
        })

        const staleSnapshot = WorkspaceSnapshot.make({
          ...editedOnce,
          pages: editedOnce.pages.map((p) =>
            p.id === initial.firstPage.id
              ? makeTestPage({ id: p.id, folderId: p.folderId, title: p.title, text: "Stale edit" })
              : p,
          ),
        })

        const conflict = yield* initial.sync.save({
          snapshot: staleSnapshot,
          pageId: initial.firstPage.id,
          expectedVersion: initial.firstVersion,
        })

        expect(WorkspaceSaveOutcome.guards.Conflict(conflict)).toBe(true)
      }),
    ),
  )

  it.effect("returns Conflict instead of WorkspaceStorageError on a non-active page 409 conflict", () =>
    withHttpSyncEnv(
      Effect.gen(function* () {
        const api = yield* TypespaceApiClient
        const initial = yield* loadInitialWorkspace

        // Another tab advances `secondPage` on the server behind `syncRef`'s back.
        yield* api.pages.save({
          params: { id: initial.secondPage.id },
          payload: { expectedVersion: initial.secondVersion, title: "Remote Tab Edit" },
        })

        const localRenamedSecond = WorkspaceSnapshot.make({
          ...initial.snapshot,
          pages: initial.snapshot.pages.map((p) =>
            p.id === initial.secondPage.id ? Page.make({ ...p, title: "Local Tab Rename" }) : p,
          ),
        })

        const outcome = yield* initial.sync.save({
          snapshot: localRenamedSecond,
          pageId: initial.firstPage.id,
          expectedVersion: initial.firstVersion,
        })

        expect(WorkspaceSaveOutcome.guards.Conflict(outcome)).toBe(true)
        expect(
          WorkspaceSaveOutcome.match(outcome, {
            Conflict: (item) => ({
              pageId: item.conflict.pageId,
              serverVersion: item.conflict.serverVersion,
            }),
            LocalSaved: () => null,
            Synced: () => null,
            SaveFailed: () => null,
          }),
        ).toEqual({
          pageId: initial.secondPage.id,
          serverVersion: initial.secondVersion + 1,
        })
      }),
    ),
  )

  it.effect("detects 409 conflict during offline boot recovery when server advanced a page", () =>
    withHttpSyncEnv(
      Effect.gen(function* () {
        const api = yield* TypespaceApiClient
        const sync = yield* WorkspaceSyncService
        const pageId = PageId.make("page-1")

        // Server advances page-1 from v1 -> v2 before this client ever hydrates.
        yield* api.pages.save({
          params: { id: pageId },
          payload: { expectedVersion: 1, title: "Remote v2" },
        })

        const offlineEdit = makeTestPage({
          id: pageId,
          folderId: FolderId.make("fld-notes"),
          title: "Offline Local Edit",
          text: "Conflicting offline prose",
        })

        const outcome = yield* sync.save({
          snapshot: WorkspaceSnapshot.make({
            theme: "light",
            folders: [],
            pages: [offlineEdit],
            activePageId: pageId,
          }),
          pageId,
          expectedVersion: 1,
        })

        expect(WorkspaceSaveOutcome.guards.Conflict(outcome)).toBe(true)
      }),
    ),
  )

  it.effect("reconciles folder creation, rename, and deletion without bumping untouched active page", () =>
    withHttpSyncEnv(
      Effect.gen(function* () {
        const initial = yield* loadInitialWorkspace

        const newFolder = Folder.make({
          id: FolderId.make("fld-sync-new"),
          parentId: null,
          name: "Specs",
          isOpen: true,
        })

        yield* initial.sync.save({
          snapshot: WorkspaceSnapshot.make({
            ...initial.snapshot,
            folders: [...initial.snapshot.folders, newFolder],
          }),
          pageId: initial.firstPage.id,
          expectedVersion: initial.firstVersion,
        })

        yield* initial.sync.save({
          snapshot: WorkspaceSnapshot.make({
            ...initial.snapshot,
            folders: [
              ...initial.snapshot.folders,
              Folder.make({ ...newFolder, name: "Specs v2", isOpen: false }),
            ],
          }),
          pageId: initial.firstPage.id,
          expectedVersion: initial.firstVersion,
        })

        const afterRename = yield* initial.sync.load
        const syncedFolder = afterRename.snapshot?.folders.find((f) => f.id === newFolder.id)

        expect({ name: syncedFolder?.name, isOpen: syncedFolder?.isOpen }).toEqual({
          name: "Specs v2",
          isOpen: false,
        })

        yield* initial.sync.save({
          snapshot: initial.snapshot,
          pageId: initial.firstPage.id,
          expectedVersion: initial.firstVersion,
        })

        const afterDelete = yield* initial.sync.load

        expect(afterDelete.snapshot?.folders.some((f) => f.id === newFolder.id)).toBe(false)
      }),
    ),
  )

  it.effect("persists initial collapsed state and custom sortOrder when creating a new folder", () =>
    withHttpSyncEnv(
      Effect.gen(function* () {
        const initial = yield* loadInitialWorkspace

        const collapsedFirst = Folder.make({
          id: FolderId.make("fld-collapsed-first"),
          parentId: null,
          name: "Archive",
          isOpen: false,
        })

        yield* initial.sync.save({
          snapshot: WorkspaceSnapshot.make({
            ...initial.snapshot,
            folders: [collapsedFirst, ...initial.snapshot.folders],
          }),
          pageId: initial.firstPage.id,
          expectedVersion: initial.firstVersion,
        })

        const reloaded = yield* initial.sync.load
        const firstFolder = reloaded.snapshot?.folders[0]

        expect({
          id: firstFolder?.id,
          name: firstFolder?.name,
          isOpen: firstFolder?.isOpen,
        }).toEqual({
          id: collapsedFirst.id,
          name: "Archive",
          isOpen: false,
        })
      }),
    ),
  )

  it.effect("creates an active page once at draftVersion 1 without issuing a redundant PATCH", () => {
    const capturedRequests: Array<RecordedRequest> = []

    return withHttpSyncEnv(
      Effect.gen(function* () {
        const initial = yield* loadInitialWorkspace
        capturedRequests.length = 0

        const newPage = makeTestPage({
          id: "page-sync-new",
          title: "Remote Draft",
          text: "Persisted prose",
        })

        const outcome = yield* initial.sync.save({
          snapshot: WorkspaceSnapshot.make({
            ...initial.snapshot,
            pages: [newPage, ...initial.snapshot.pages],
            activePageId: newPage.id,
          }),
          pageId: newPage.id,
          expectedVersion: 1,
        })

        expect(outcome).toEqual(
          WorkspaceSaveOutcome.cases.Synced.make({ pageId: newPage.id, draftVersion: 1 }),
        )
        expect(capturedRequests.map((req) => `${req.method} ${req.pathname}`)).toEqual([
          "POST /api/pages",
        ])
      }),
      { capturedRequests },
    )
  })

  it.effect("soft-deletes and restores a page via POST /api/pages/:id/restore without intermediate load", () => {
    const capturedRequests: Array<RecordedRequest> = []

    return withHttpSyncEnv(
      Effect.gen(function* () {
        const initial = yield* loadInitialWorkspace

        const newPage = makeTestPage({
          id: "page-restore-me",
          title: "Restorable Draft",
          text: "Keep me safe",
        })

        const withNew = WorkspaceSnapshot.make({
          ...initial.snapshot,
          pages: [newPage, ...initial.snapshot.pages],
          activePageId: newPage.id,
        })

        yield* initial.sync.save({ snapshot: withNew, pageId: newPage.id, expectedVersion: 1 })
        yield* initial.sync.save({
          snapshot: initial.snapshot,
          pageId: initial.firstPage.id,
          expectedVersion: initial.firstVersion,
        })

        capturedRequests.length = 0

        const restoredOutcome = yield* initial.sync.save({
          snapshot: withNew,
          pageId: newPage.id,
          expectedVersion: 1,
        })

        const restoreRequests = capturedRequests.map((req) => `${req.method} ${req.pathname}`)
        const reloaded = yield* initial.sync.load

        expect(restoredOutcome).toEqual(
          WorkspaceSaveOutcome.cases.Synced.make({ pageId: newPage.id, draftVersion: 1 }),
        )
        expect(restoreRequests).toEqual([`POST /api/pages/${newPage.id}/restore`])
        expect(firstTextOf(reloaded.snapshot?.pages.find((p) => p.id === newPage.id))).toBe(
          "Keep me safe",
        )
      }),
      { capturedRequests },
    )
  })

  it.effect("reports updatedVersions when restoring a non-active page", () =>
    withHttpSyncEnv(
      Effect.gen(function* () {
        const initial = yield* loadInitialWorkspace

        const withoutSecond = WorkspaceSnapshot.make({
          ...initial.snapshot,
          pages: initial.snapshot.pages.filter((page) => page.id !== initial.secondPage.id),
        })

        yield* initial.sync.save({
          snapshot: withoutSecond,
          pageId: initial.firstPage.id,
          expectedVersion: initial.firstVersion,
        })

        const restoredOutcome = yield* initial.sync.save({
          snapshot: initial.snapshot,
          pageId: initial.firstPage.id,
          expectedVersion: initial.firstVersion,
        })

        expect(restoredOutcome).toEqual(
          WorkspaceSaveOutcome.cases.Synced.make({
            pageId: initial.firstPage.id,
            draftVersion: initial.firstVersion,
            updatedVersions: [
              PageVersionEntry.make({
                pageId: initial.secondPage.id,
                version: initial.secondVersion,
              }),
            ],
          }),
        )
      }),
    ),
  )

  it.effect("falls back to pages.create when pages.restore returns 404 PageNotFoundError", () => {
    const capturedRequests: Array<RecordedRequest> = []

    return withHttpSyncEnv(
      Effect.gen(function* () {
        const initial = yield* loadInitialWorkspace

        const newPage = makeTestPage({
          id: "page-purged",
          title: "Purged Draft",
          text: "Recreated prose",
        })

        const withNew = WorkspaceSnapshot.make({
          ...initial.snapshot,
          pages: [newPage, ...initial.snapshot.pages],
          activePageId: newPage.id,
        })

        yield* initial.sync.save({ snapshot: withNew, pageId: newPage.id, expectedVersion: 1 })
        yield* initial.sync.save({
          snapshot: initial.snapshot,
          pageId: initial.firstPage.id,
          expectedVersion: initial.firstVersion,
        })

        capturedRequests.length = 0

        const outcome = yield* initial.sync.save({
          snapshot: withNew,
          pageId: newPage.id,
          expectedVersion: 1,
        })

        expect(outcome).toEqual(
          WorkspaceSaveOutcome.cases.Synced.make({ pageId: newPage.id, draftVersion: 1 }),
        )
        expect(capturedRequests.map((req) => `${req.method} ${req.pathname}`)).toEqual([
          `POST /api/pages/${newPage.id}/restore`,
          "POST /api/pages",
        ])
      }),
      {
        capturedRequests,
        onRequest: (req) =>
          req.method === "POST" && new URL(req.url).pathname === "/api/pages/page-purged/restore"
            ? makePageNotFoundResponse("page-purged")
            : null,
      },
    )
  })

  it.effect("reports updatedVersions for newly created non-active pages and avoids false 409s", () =>
    withHttpSyncEnv(
      Effect.gen(function* () {
        const initial = yield* loadInitialWorkspace
        const pageA = makeTestPage({ id: "page-batch-a", title: "Batch A", text: "Body A" })
        const pageB = makeTestPage({ id: "page-batch-b", title: "Batch B", text: "Body B" })

        const batchSnapshot = WorkspaceSnapshot.make({
          ...initial.snapshot,
          pages: [pageA, pageB, ...initial.snapshot.pages],
          activePageId: pageA.id,
        })

        const batchOutcome = yield* initial.sync.save({
          snapshot: batchSnapshot,
          pageId: pageA.id,
          expectedVersion: 1,
        })

        expect(batchOutcome).toEqual(
          WorkspaceSaveOutcome.cases.Synced.make({
            pageId: pageA.id,
            draftVersion: 1,
            updatedVersions: [PageVersionEntry.make({ pageId: pageB.id, version: 1 })],
          }),
        )

        const editedPageB = Page.make({ ...pageB, title: "Batch B Updated" })

        const outcomeB = yield* initial.sync.save({
          snapshot: WorkspaceSnapshot.make({
            ...batchSnapshot,
            pages: batchSnapshot.pages.map((p) => (p.id === pageB.id ? editedPageB : p)),
            activePageId: pageB.id,
          }),
          pageId: pageB.id,
          expectedVersion: 1,
        })

        expect(outcomeB).toEqual(
          WorkspaceSaveOutcome.cases.Synced.make({ pageId: pageB.id, draftVersion: 2 }),
        )

        const reloaded = yield* initial.sync.load
        const hydratedB = reloaded.snapshot?.pages.find((p) => p.id === pageB.id)

        expect({ title: hydratedB?.title, text: firstTextOf(hydratedB) }).toEqual({
          title: "Batch B Updated",
          text: "Body B",
        })
      }),
    ),
  )

  it.effect("syncs non-active page renames, folder moves, and sidebar page/folder order across reloads", () =>
    withHttpSyncEnv(
      Effect.gen(function* () {
        const initial = yield* loadInitialWorkspace

        const reorderedFolders = [
          initial.secondFolder,
          initial.firstFolder,
          ...initial.snapshot.folders.slice(2),
        ]

        const editedOther = Page.make({
          ...initial.secondPage,
          title: "Renamed Inactive Page",
          folderId: initial.secondFolder.id,
        })

        const reorderedPages = [editedOther, initial.firstPage, ...initial.snapshot.pages.slice(2)]

        const outcome = yield* initial.sync.save({
          snapshot: WorkspaceSnapshot.make({
            ...initial.snapshot,
            folders: reorderedFolders,
            pages: reorderedPages,
          }),
          pageId: initial.firstPage.id,
          expectedVersion: initial.firstVersion,
        })

        expect(WorkspaceSaveOutcome.guards.Synced(outcome)).toBe(true)

        const reloaded = yield* initial.sync.load
        const reloadedFolders = reloaded.snapshot?.folders ?? []
        const reloadedPages = reloaded.snapshot?.pages ?? []

        expect({
          folderOrder: reloadedFolders.slice(0, 2).map((folder) => folder.id),
          pageOrder: reloadedPages.slice(0, 2).map((page) => page.id),
          firstTitle: reloadedPages[0]?.title,
          firstFolderId: reloadedPages[0]?.folderId,
        }).toEqual({
          folderOrder: [initial.secondFolder.id, initial.firstFolder.id],
          pageOrder: [editedOther.id, initial.firstPage.id],
          firstTitle: "Renamed Inactive Page",
          firstFolderId: initial.secondFolder.id,
        })
      }),
    ),
  )

  it.effect("flushes dirty body edits on a previous page when switching pages before debounce finishes", () =>
    withHttpSyncEnv(
      Effect.gen(function* () {
        const initial = yield* loadInitialWorkspace

        const editedPageA = makeTestPage({
          id: initial.firstPage.id,
          folderId: initial.firstPage.folderId,
          title: initial.firstPage.title,
          text: "Flushed before switch",
        })

        const outcome = yield* initial.sync.save({
          snapshot: WorkspaceSnapshot.make({
            ...initial.snapshot,
            pages: initial.snapshot.pages.map((p) =>
              p.id === initial.firstPage.id ? editedPageA : p,
            ),
            activePageId: initial.secondPage.id,
          }),
          pageId: initial.secondPage.id,
          expectedVersion: initial.secondVersion,
        })

        expect(WorkspaceSaveOutcome.guards.Synced(outcome)).toBe(true)

        const reloaded = yield* initial.sync.load
        const savedA = reloaded.snapshot?.pages.find((p) => p.id === initial.firstPage.id)

        expect(firstTextOf(savedA)).toBe("Flushed before switch")
      }),
    ),
  )

  it.effect("creates nested folders parent-first and preserves page kind and view preferences", () =>
    withHttpSyncEnv(
      Effect.gen(function* () {
        const initial = yield* loadInitialWorkspace

        const parentFolder = Folder.make({
          id: FolderId.make("fld-parent"),
          parentId: null,
          name: "Engineering",
          isOpen: true,
        })

        const childFolder = Folder.make({
          id: FolderId.make("fld-child"),
          parentId: parentFolder.id,
          name: "Architecture",
          isOpen: true,
        })

        const grandChildFolder = Folder.make({
          id: FolderId.make("fld-grandchild"),
          parentId: childFolder.id,
          name: "RFCs",
          isOpen: true,
        })

        const nestedPage = makeTestPage({
          id: "page-nested-kind",
          folderId: childFolder.id,
          title: "Nested Spec",
          text: "Spec body",
        })

        // Intentionally order child & grandchild BEFORE parent to verify topological creation.
        const withNested = WorkspaceSnapshot.make({
          ...initial.snapshot,
          folders: [...initial.snapshot.folders, grandChildFolder, childFolder, parentFolder],
          pages: [nestedPage, ...initial.snapshot.pages],
          activeView: directoryView(childFolder.id),
          directoryLayout: "grid",
        })

        yield* initial.sync.save({
          snapshot: withNested,
          pageId: initial.firstPage.id,
          expectedVersion: initial.firstVersion,
        })

        const afterCreate = yield* initial.sync.load

        expect({
          childParent: afterCreate.snapshot?.folders.find((f) => f.id === childFolder.id)?.parentId,
          grandChildParent: afterCreate.snapshot?.folders.find((f) => f.id === grandChildFolder.id)
            ?.parentId,
          pageKind: afterCreate.snapshot?.pages.find((p) => p.id === nestedPage.id)?.kind,
          activeView: afterCreate.snapshot?.activeView,
          directoryLayout: afterCreate.snapshot?.directoryLayout,
        }).toEqual({
          childParent: parentFolder.id,
          grandChildParent: childFolder.id,
          pageKind: "note",
          activeView: directoryView(childFolder.id),
          directoryLayout: "grid",
        })
      }),
    ),
  )

  it.effect("syncs nested folder reparenting moves and reparents children when deleting middle folder", () =>
    withHttpSyncEnv(
      Effect.gen(function* () {
        const initial = yield* loadInitialWorkspace

        const parentFolder = Folder.make({
          id: FolderId.make("fld-parent-2"),
          parentId: null,
          name: "Engineering",
          isOpen: true,
        })

        const childFolder = Folder.make({
          id: FolderId.make("fld-child-2"),
          parentId: parentFolder.id,
          name: "Architecture",
          isOpen: true,
        })

        const nestedPage = makeTestPage({
          id: "page-nested-reparent",
          folderId: childFolder.id,
          title: "Nested Spec",
          text: "Spec body",
        })

        const withNested = WorkspaceSnapshot.make({
          ...initial.snapshot,
          folders: [...initial.snapshot.folders, parentFolder, childFolder],
          pages: [nestedPage, ...initial.snapshot.pages],
        })

        yield* initial.sync.save({
          snapshot: withNested,
          pageId: initial.firstPage.id,
          expectedVersion: initial.firstVersion,
        })

        const reparented = reparentChildrenOnFolderDelete(
          withNested.folders,
          withNested.pages,
          childFolder.id,
        )

        yield* initial.sync.save({
          snapshot: WorkspaceSnapshot.make({
            ...withNested,
            folders: [...reparented.folders],
            pages: [...reparented.pages],
          }),
          pageId: initial.firstPage.id,
          expectedVersion: initial.firstVersion,
        })

        const afterDelete = yield* initial.sync.load

        expect({
          deletedPresent: afterDelete.snapshot?.folders.some((f) => f.id === childFolder.id),
          reparentedPageFolder: afterDelete.snapshot?.pages.find((p) => p.id === nestedPage.id)
            ?.folderId,
        }).toEqual({
          deletedPresent: false,
          reparentedPageFolder: parentFolder.id,
        })
      }),
    ),
  )
})
