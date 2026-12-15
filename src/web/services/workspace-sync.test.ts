import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Option } from "effect"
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
  WorkspaceSaveOutcome,
  WorkspaceSnapshot,
  WorkspaceStorageService,
  WorkspaceSyncService,
} from "../../shared/domain/workspace.ts"
import { TypespaceApiClientLayer, typespaceHttpClientLayer } from "./api-client.ts"
import { inMemoryWorkspaceStorageLayer } from "./local-storage-workspace.ts"
import { httpWorkspaceSyncLayer, localWorkspaceSyncLayer } from "./workspace-sync.ts"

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

const loadInitialWorkspace = Effect.gen(function* () {
  const sync = yield* WorkspaceSyncService
  const loaded = yield* sync.load
  const snapshot = loaded.snapshot
  const firstPage = snapshot?.pages[0]
  const firstVersion = loaded.versions.find((entry) => entry.pageId === firstPage?.id)?.version

  if (!snapshot || !firstPage || firstVersion === undefined) {
    throw new Error("Expected loaded workspace snapshot with first page")
  }

  return { sync, snapshot, versions: loaded.versions, firstPage, firstVersion }
})

function withHttpSyncEnv<A, E, R>(
  use: Effect.Effect<A, E, R | WorkspaceSyncService | WorkspaceStorageService>,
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
        (input: string | URL | globalThis.Request, init?: RequestInit) =>
          app.handler(new Request(input, init)),
        { preconnect: globalThis.fetch.preconnect },
      )

      const httpClientLayer = typespaceHttpClientLayer("http://localhost").pipe(
        Layer.provide(Layer.succeed(FetchHttpClient.Fetch, mockFetch)),
      )

      const clientLayer = TypespaceApiClientLayer.pipe(Layer.provide(httpClientLayer))
      const storageLayer = inMemoryWorkspaceStorageLayer()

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
  it.effect("hydrates pages, folders, and draftVersions from HttpApi", () =>
    withHttpSyncEnv(
      Effect.gen(function* () {
        const sync = yield* WorkspaceSyncService
        const loaded = yield* sync.load

        expect(loaded.snapshot).not.toBeNull()
        expect(loaded.versions.length).toBeGreaterThanOrEqual(3)
        expect(loaded.versions.every((entry) => entry.version >= 1)).toBe(true)
      }),
    ),
  )

  it.effect("saves locally as crash buffer, increments server draftVersion, and detects 409 conflicts", () =>
    withHttpSyncEnv(
      Effect.gen(function* () {
        const localBuffer = yield* WorkspaceStorageService
        const initial = yield* loadInitialWorkspace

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

        expect(saved).toEqual(
          WorkspaceSaveOutcome.cases.Synced.make({
            pageId: initial.firstPage.id,
            draftVersion: initial.firstVersion + 1,
          }),
        )

        const staleSnapshot = WorkspaceSnapshot.make({
          ...nextSnapshot,
          pages: nextSnapshot.pages.map((p) =>
            p.id === initial.firstPage.id
              ? makeTestPage({
                  id: p.id,
                  folderId: p.folderId,
                  title: p.title,
                  text: "Stale edit",
                })
              : p,
          ),
        })

        const conflict = yield* initial.sync.save({
          snapshot: staleSnapshot,
          pageId: initial.firstPage.id,
          expectedVersion: initial.firstVersion,
        })

        expect(WorkspaceSaveOutcome.guards.Conflict(conflict)).toBe(true)
        expect(Option.isSome(yield* localBuffer.load)).toBe(true)
      }),
    ),
  )

  it.effect("reconciles folder creation, rename, and deletion on the server", () =>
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
          expectedVersion: initial.firstVersion + 1,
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
          expectedVersion: initial.firstVersion + 2,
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

  it.effect("reconciles page creation, soft-deletion, and restore on the server", () =>
    withHttpSyncEnv(
      Effect.gen(function* () {
        const initial = yield* loadInitialWorkspace

        const newPage = makeTestPage({
          id: "page-sync-new",
          title: "Remote Draft",
          text: "Persisted prose",
        })

        const withNew = WorkspaceSnapshot.make({
          ...initial.snapshot,
          pages: [newPage, ...initial.snapshot.pages],
          activePageId: newPage.id,
        })

        const createdOutcome = yield* initial.sync.save({
          snapshot: withNew,
          pageId: newPage.id,
          expectedVersion: 1,
        })

        expect(createdOutcome).toEqual(
          WorkspaceSaveOutcome.cases.Synced.make({ pageId: newPage.id, draftVersion: 2 }),
        )

        yield* initial.sync.save({
          snapshot: initial.snapshot,
          pageId: initial.firstPage.id,
          expectedVersion: initial.firstVersion,
        })

        const afterRemove = yield* initial.sync.load

        expect(afterRemove.snapshot?.pages.some((p) => p.id === newPage.id)).toBe(false)

        yield* initial.sync.save({
          snapshot: withNew,
          pageId: newPage.id,
          expectedVersion: 2,
        })

        const afterRestore = yield* initial.sync.load

        expect(afterRestore.snapshot?.pages.find((p) => p.id === newPage.id)?.title).toBe(
          "Remote Draft",
        )
      }),
    ),
  )

  it.effect("keeps newly created non-active pages at draftVersion 1 without false 409 conflicts", () =>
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

        yield* initial.sync.save({
          snapshot: batchSnapshot,
          pageId: pageA.id,
          expectedVersion: 1,
        })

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
        const firstLeaf = hydratedB?.doc.content[0]?.content?.[0]

        expect(hydratedB?.title).toBe("Batch B Updated")
        expect(firstLeaf?.type === "text" ? firstLeaf.text : "").toBe("Body B")
      }),
    ),
  )

  it.effect("syncs non-active page renames, folder moves, and sidebar page/folder order across reloads", () =>
    withHttpSyncEnv(
      Effect.gen(function* () {
        const initial = yield* loadInitialWorkspace

        if (initial.snapshot.pages.length < 2 || initial.snapshot.folders.length < 2) {
          throw new Error("Expected seeded workspace with at least 2 pages and 2 folders")
        }

        const otherPage = initial.snapshot.pages[1]!

        const reorderedFolders = [
          initial.snapshot.folders[1]!,
          initial.snapshot.folders[0]!,
          ...initial.snapshot.folders.slice(2),
        ]

        const editedOther = Page.make({
          ...otherPage,
          title: "Renamed Inactive Page",
          folderId: reorderedFolders[0]!.id,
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
          folderOrder: [reorderedFolders[0]!.id, reorderedFolders[1]!.id],
          pageOrder: [editedOther.id, initial.firstPage.id],
          firstTitle: "Renamed Inactive Page",
          firstFolderId: reorderedFolders[0]!.id,
        })
      }),
    ),
  )

  it.effect("flushes dirty body edits on a previous page when switching pages before debounce finishes", () =>
    withHttpSyncEnv(
      Effect.gen(function* () {
        const initial = yield* loadInitialWorkspace

        if (initial.snapshot.pages.length < 2) {
          throw new Error("Expected seeded workspace with at least 2 pages")
        }

        const pageA = initial.firstPage
        const pageB = initial.snapshot.pages[1]!
        const versionB = initial.versions.find((entry) => entry.pageId === pageB.id)?.version ?? 1

        const editedPageA = makeTestPage({
          id: pageA.id,
          folderId: pageA.folderId,
          title: pageA.title,
          text: "Flushed before switch",
        })

        const outcome = yield* initial.sync.save({
          snapshot: WorkspaceSnapshot.make({
            ...initial.snapshot,
            pages: initial.snapshot.pages.map((p) => (p.id === pageA.id ? editedPageA : p)),
            activePageId: pageB.id,
          }),
          pageId: pageB.id,
          expectedVersion: versionB,
        })

        expect(WorkspaceSaveOutcome.guards.Synced(outcome)).toBe(true)

        const reloaded = yield* initial.sync.load
        const savedA = reloaded.snapshot?.pages.find((p) => p.id === pageA.id)
        const firstLeaf = savedA?.doc.content[0]?.content?.[0]

        expect(firstLeaf?.type === "text" ? firstLeaf.text : "").toBe("Flushed before switch")
      }),
    ),
  )

  it.effect("creates nested folders topologically parent-first, syncs parentId moves, reparents on delete, and preserves page kind", () =>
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

        // Intentionally order child & grandchild BEFORE parent to verify parent-first creation.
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

        // Move grandchild directly to root and verify parentId update persists.
        const movedToRoot = WorkspaceSnapshot.make({
          ...withNested,
          folders: withNested.folders.map((folder) =>
            folder.id === grandChildFolder.id
              ? Folder.make({ ...folder, parentId: null })
              : folder,
          ),
        })

        yield* initial.sync.save({
          snapshot: movedToRoot,
          pageId: initial.firstPage.id,
          expectedVersion: initial.firstVersion + 1,
        })

        const afterMove = yield* initial.sync.load

        expect(
          afterMove.snapshot?.folders.find((f) => f.id === grandChildFolder.id)?.parentId,
        ).toBeNull()

        // Delete middle folder (`childFolder`) and verify nested page reparents to `parentFolder`.
        const reparented = reparentChildrenOnFolderDelete(
          movedToRoot.folders,
          movedToRoot.pages,
          childFolder.id,
        )

        yield* initial.sync.save({
          snapshot: WorkspaceSnapshot.make({
            ...movedToRoot,
            folders: [...reparented.folders],
            pages: [...reparented.pages],
          }),
          pageId: initial.firstPage.id,
          expectedVersion: initial.firstVersion + 2,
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
