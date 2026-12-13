import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Option } from "effect"
import { FetchHttpClient, HttpRouter } from "effect/http"
import { Folder, FolderId, Page, PageId, TypespaceDoc, defaultWorkspaceId } from "@typespace/shared/domain/document"
import { defaultFileKind } from "@typespace/shared/domain/file-kinds"
import { reparentChildrenOnFolderDelete } from "@typespace/shared/domain/filesystem"
import { directoryView } from "@typespace/shared/domain/views"
import {
  WorkspaceSaveOutcome,
  WorkspaceSnapshot,
  WorkspaceStorageService,
  WorkspaceSyncService,
} from "@typespace/shared/domain/workspace"
import { TypespaceHttpLayer } from "@typespace/server/http/router"
import { InMemoryServerRepoLayer } from "@typespace/server/repos/in-memory-server-repo"
import { typespaceApiClientLayer } from "./api-client.ts"
import { httpWorkspaceSyncLayer, localWorkspaceSyncLayer } from "./workspace-sync.ts"
import { inMemoryWorkspaceStorageLayer } from "./local-storage-workspace.ts"

function withHttpSyncEnv<A, E, R>(
  use: Effect.Effect<A, E, R | WorkspaceSyncService | WorkspaceStorageService>,
) {
  return Effect.acquireUseRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(TypespaceHttpLayer.pipe(Layer.provide(InMemoryServerRepoLayer)), {
        disableLogger: true,
      }),
    ),
    (app) => {
      const mockFetch: typeof globalThis.fetch = Object.assign(
        (input: string | URL | globalThis.Request, init?: RequestInit) =>
          app.handler(new Request(input, init)),
        { preconnect: globalThis.fetch.preconnect },
      )

      const clientLayer = typespaceApiClientLayer("http://localhost").pipe(
        Layer.provide(Layer.succeed(FetchHttpClient.Fetch, mockFetch)),
      )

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

      const page = Page.make({
        id: PageId.make("page-local"),
        folderId: null,
        kind: defaultFileKind,
        title: "Local Draft",
        doc: TypespaceDoc.make({ type: "doc", content: [{ type: "paragraph" }] }),
      })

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
    }).pipe(Effect.provide(localWorkspaceSyncLayer.pipe(Layer.provide(inMemoryWorkspaceStorageLayer())))),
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
        const sync = yield* WorkspaceSyncService
        const localBuffer = yield* WorkspaceStorageService
        const loaded = yield* sync.load
        const snapshot = loaded.snapshot
        const firstPage = snapshot?.pages[0]
        const firstVersion = loaded.versions.find((entry) => entry.pageId === firstPage?.id)?.version

        if (!snapshot || !firstPage || firstVersion === undefined) {
          throw new Error("Expected loaded workspace snapshot with first page")
        }

        const updatedPage = Page.make({ ...firstPage, title: "Synced Title" })

        const nextSnapshot = WorkspaceSnapshot.make({
          ...snapshot,
          pages: snapshot.pages.map((p) => (p.id === firstPage.id ? updatedPage : p)),
        })

        const saved = yield* sync.save({
          snapshot: nextSnapshot,
          pageId: firstPage.id,
          expectedVersion: firstVersion,
        })

        expect(saved).toEqual(
          WorkspaceSaveOutcome.cases.Synced.make({
            pageId: firstPage.id,
            draftVersion: firstVersion + 1,
          }),
        )

        const staleSnapshot = WorkspaceSnapshot.make({
          ...nextSnapshot,
          pages: nextSnapshot.pages.map((p) =>
            p.id === firstPage.id
              ? Page.make({
                  ...p,
                  doc: TypespaceDoc.make({
                    type: "doc",
                    content: [{ type: "paragraph", content: [{ type: "text", text: "Stale edit" }] }],
                  }),
                })
              : p,
          ),
        })

        const conflict = yield* sync.save({
          snapshot: staleSnapshot,
          pageId: firstPage.id,
          expectedVersion: firstVersion,
        })

        expect(WorkspaceSaveOutcome.guards.Conflict(conflict)).toBe(true)
        expect(Option.isSome(yield* localBuffer.load)).toBe(true)
      }),
    ),
  )

  it.effect("reconciles folder creation, rename, and deletion on the server", () =>
    withHttpSyncEnv(
      Effect.gen(function* () {
        const sync = yield* WorkspaceSyncService
        const loaded = yield* sync.load
        const snapshot = loaded.snapshot
        const activePage = snapshot?.pages[0]
        const version = loaded.versions.find((entry) => entry.pageId === activePage?.id)?.version

        if (!snapshot || !activePage || version === undefined) {
          throw new Error("Expected loaded workspace snapshot")
        }

        const newFolder = Folder.make({
          id: FolderId.make("fld-sync-new"),
          parentId: null,
          name: "Specs",
          isOpen: true,
        })

        yield* sync.save({
          snapshot: WorkspaceSnapshot.make({
            ...snapshot,
            folders: [...snapshot.folders, newFolder],
          }),
          pageId: activePage.id,
          expectedVersion: version,
        })

        yield* sync.save({
          snapshot: WorkspaceSnapshot.make({
            ...snapshot,
            folders: [...snapshot.folders, Folder.make({ ...newFolder, name: "Specs v2", isOpen: false })],
          }),
          pageId: activePage.id,
          expectedVersion: version + 1,
        })

        const afterRename = yield* sync.load
        const syncedFolder = afterRename.snapshot?.folders.find((f) => f.id === newFolder.id)

        expect({ name: syncedFolder?.name, isOpen: syncedFolder?.isOpen }).toEqual({
          name: "Specs v2",
          isOpen: false,
        })

        yield* sync.save({
          snapshot,
          pageId: activePage.id,
          expectedVersion: version + 2,
        })

        const afterDelete = yield* sync.load

        expect(afterDelete.snapshot?.folders.some((f) => f.id === newFolder.id)).toBe(false)
      }),
    ),
  )

  it.effect("reconciles page creation, soft-deletion, and restore on the server", () =>
    withHttpSyncEnv(
      Effect.gen(function* () {
        const sync = yield* WorkspaceSyncService
        const loaded = yield* sync.load
        const snapshot = loaded.snapshot
        const fallbackPage = snapshot?.pages[0]
        const fallbackVersion = loaded.versions.find((entry) => entry.pageId === fallbackPage?.id)?.version

        if (!snapshot || !fallbackPage || fallbackVersion === undefined) {
          throw new Error("Expected loaded workspace snapshot")
        }

        const newPage = Page.make({
          id: PageId.make("page-sync-new"),
          folderId: null,
          kind: defaultFileKind,
          title: "Remote Draft",
          doc: TypespaceDoc.make({
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: "Persisted prose" }] }],
          }),
        })

        const withNew = WorkspaceSnapshot.make({
          ...snapshot,
          pages: [newPage, ...snapshot.pages],
          activePageId: newPage.id,
        })

        const createdOutcome = yield* sync.save({
          snapshot: withNew,
          pageId: newPage.id,
          expectedVersion: 1,
        })

        expect(createdOutcome).toEqual(
          WorkspaceSaveOutcome.cases.Synced.make({ pageId: newPage.id, draftVersion: 2 }),
        )

        yield* sync.save({
          snapshot,
          pageId: fallbackPage.id,
          expectedVersion: fallbackVersion,
        })

        const afterRemove = yield* sync.load

        expect(afterRemove.snapshot?.pages.some((p) => p.id === newPage.id)).toBe(false)

        yield* sync.save({
          snapshot: withNew,
          pageId: newPage.id,
          expectedVersion: 2,
        })

        const afterRestore = yield* sync.load

        expect(afterRestore.snapshot?.pages.find((p) => p.id === newPage.id)?.title).toBe(
          "Remote Draft",
        )
      }),
    ),
  )

  it.effect("keeps newly created non-active pages at draftVersion 1 without false 409 conflicts", () =>
    withHttpSyncEnv(
      Effect.gen(function* () {
        const sync = yield* WorkspaceSyncService
        const loaded = yield* sync.load
        const snapshot = loaded.snapshot

        if (!snapshot) {
          throw new Error("Expected loaded workspace snapshot")
        }

        const pageA = Page.make({
          id: PageId.make("page-batch-a"),
          folderId: null,
          kind: defaultFileKind,
          title: "Batch A",
          doc: TypespaceDoc.make({
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: "Body A" }] }],
          }),
        })

        const pageB = Page.make({
          id: PageId.make("page-batch-b"),
          folderId: null,
          kind: defaultFileKind,
          title: "Batch B",
          doc: TypespaceDoc.make({
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: "Body B" }] }],
          }),
        })

        const batchSnapshot = WorkspaceSnapshot.make({
          ...snapshot,
          pages: [pageA, pageB, ...snapshot.pages],
          activePageId: pageA.id,
        })

        yield* sync.save({
          snapshot: batchSnapshot,
          pageId: pageA.id,
          expectedVersion: 1,
        })

        const editedPageB = Page.make({
          ...pageB,
          title: "Batch B Updated",
        })

        const outcomeB = yield* sync.save({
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

        const reloaded = yield* sync.load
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
        const sync = yield* WorkspaceSyncService
        const loaded = yield* sync.load
        const snapshot = loaded.snapshot

        if (!snapshot || snapshot.pages.length < 2 || snapshot.folders.length < 2) {
          throw new Error("Expected seeded workspace with at least 2 pages and 2 folders")
        }

        const activePage = snapshot.pages[0]!
        const otherPage = snapshot.pages[1]!
        const activeVersion = loaded.versions.find((entry) => entry.pageId === activePage.id)?.version ?? 1
        const reorderedFolders = [snapshot.folders[1]!, snapshot.folders[0]!, ...snapshot.folders.slice(2)]

        const editedOther = Page.make({
          ...otherPage,
          title: "Renamed Inactive Page",
          folderId: reorderedFolders[0]!.id,
        })

        const reorderedPages = [editedOther, activePage, ...snapshot.pages.slice(2)]

        const outcome = yield* sync.save({
          snapshot: WorkspaceSnapshot.make({
            ...snapshot,
            folders: reorderedFolders,
            pages: reorderedPages,
          }),
          pageId: activePage.id,
          expectedVersion: activeVersion,
        })

        expect(WorkspaceSaveOutcome.guards.Synced(outcome)).toBe(true)

        const reloaded = yield* sync.load
        const reloadedFolders = reloaded.snapshot?.folders ?? []
        const reloadedPages = reloaded.snapshot?.pages ?? []

        expect({
          folderOrder: reloadedFolders.slice(0, 2).map((folder) => folder.id),
          pageOrder: reloadedPages.slice(0, 2).map((page) => page.id),
          firstTitle: reloadedPages[0]?.title,
          firstFolderId: reloadedPages[0]?.folderId,
        }).toEqual({
          folderOrder: [reorderedFolders[0]!.id, reorderedFolders[1]!.id],
          pageOrder: [editedOther.id, activePage.id],
          firstTitle: "Renamed Inactive Page",
          firstFolderId: reorderedFolders[0]!.id,
        })
      }),
    ),
  )

  it.effect("flushes dirty body edits on a previous page when switching pages before debounce finishes", () =>
    withHttpSyncEnv(
      Effect.gen(function* () {
        const sync = yield* WorkspaceSyncService
        const loaded = yield* sync.load
        const snapshot = loaded.snapshot

        if (!snapshot || snapshot.pages.length < 2) {
          throw new Error("Expected seeded workspace with at least 2 pages")
        }

        const pageA = snapshot.pages[0]!
        const pageB = snapshot.pages[1]!
        const versionB = loaded.versions.find((entry) => entry.pageId === pageB.id)?.version ?? 1

        const editedPageA = Page.make({
          ...pageA,
          doc: TypespaceDoc.make({
            type: "doc",
            content: [
              { type: "paragraph", content: [{ type: "text", text: "Flushed before switch" }] },
            ],
          }),
        })

        const outcome = yield* sync.save({
          snapshot: WorkspaceSnapshot.make({
            ...snapshot,
            pages: snapshot.pages.map((p) => (p.id === pageA.id ? editedPageA : p)),
            activePageId: pageB.id,
          }),
          pageId: pageB.id,
          expectedVersion: versionB,
        })

        expect(WorkspaceSaveOutcome.guards.Synced(outcome)).toBe(true)

        const reloaded = yield* sync.load
        const savedA = reloaded.snapshot?.pages.find((p) => p.id === pageA.id)
        const firstLeaf = savedA?.doc.content[0]?.content?.[0]

        expect(firstLeaf?.type === "text" ? firstLeaf.text : "").toBe("Flushed before switch")
      }),
    ),
  )

  it.effect("creates nested folders topologically parent-first, syncs parentId moves, reparents on delete, and preserves page kind", () =>
    withHttpSyncEnv(
      Effect.gen(function* () {
        const sync = yield* WorkspaceSyncService
        const loaded = yield* sync.load
        const snapshot = loaded.snapshot
        const activePage = snapshot?.pages[0]
        const version = loaded.versions.find((entry) => entry.pageId === activePage?.id)?.version

        if (!snapshot || !activePage || version === undefined) {
          throw new Error("Expected loaded workspace snapshot")
        }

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

        const nestedPage = Page.make({
          id: PageId.make("page-nested-kind"),
          folderId: childFolder.id,
          kind: defaultFileKind,
          title: "Nested Spec",
          doc: TypespaceDoc.make({
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: "Spec body" }] }],
          }),
        })

        // Intentionally order child & grandchild BEFORE parent to verify parent-first creation.
        const withNested = WorkspaceSnapshot.make({
          ...snapshot,
          folders: [...snapshot.folders, grandChildFolder, childFolder, parentFolder],
          pages: [nestedPage, ...snapshot.pages],
          activeView: directoryView(childFolder.id),
          directoryLayout: "grid",
        })

        yield* sync.save({
          snapshot: withNested,
          pageId: activePage.id,
          expectedVersion: version,
        })

        const afterCreate = yield* sync.load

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

        yield* sync.save({
          snapshot: movedToRoot,
          pageId: activePage.id,
          expectedVersion: version + 1,
        })

        const afterMove = yield* sync.load

        expect(
          afterMove.snapshot?.folders.find((f) => f.id === grandChildFolder.id)?.parentId,
        ).toBeNull()

        // Delete middle folder (`childFolder`) and verify nested page reparents to `parentFolder`.
        const reparented = reparentChildrenOnFolderDelete(
          movedToRoot.folders,
          movedToRoot.pages,
          childFolder.id,
        )

        yield* sync.save({
          snapshot: WorkspaceSnapshot.make({
            ...movedToRoot,
            folders: [...reparented.folders],
            pages: [...reparented.pages],
          }),
          pageId: activePage.id,
          expectedVersion: version + 2,
        })

        const afterDelete = yield* sync.load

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
