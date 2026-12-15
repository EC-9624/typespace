import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import {
  FolderId,
  PageId,
  TypespaceDoc,
  defaultFileKind,
  defaultWorkspaceId,
} from "../../shared/domain/document.ts"
import {
  FolderNotFoundError,
  PageNotFoundError,
  VersionConflictError,
} from "../../shared/domain/workspace.ts"
import { sqliteDbLayer } from "../db/client.ts"
import { ServerRepoService } from "../services.ts"
import { DrizzleServerRepoLayer } from "./drizzle-server-repo.ts"

type Repo = ReturnType<typeof ServerRepoService.of>

function withRepo<A, E, R>(use: (repo: Repo) => Effect.Effect<A, E, R>) {
  return Effect.gen(function* () {
    const repo = yield* ServerRepoService

    return yield* use(repo)
  }).pipe(Effect.provide(DrizzleServerRepoLayer.pipe(Layer.provide(sqliteDbLayer(":memory:")))))
}

describe("DrizzleServerRepoLayer", () => {
  it.effect("returns workspace tree with PageMeta excluding draftDoc", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        const created = yield* repo.createPage({
          workspaceId: defaultWorkspaceId,
          folderId: null,
          title: "Tree Metadata Page",
        })

        const tree = yield* repo.getWorkspaceTree(defaultWorkspaceId)
        const entry = tree.pages.find((page) => page.id === created.id)

        expect({
          found: entry !== undefined,
          hasDraftDoc: entry ? Object.hasOwn(entry, "draftDoc") : false,
        }).toEqual({
          found: true,
          hasDraftDoc: false,
        })
      }),
    ),
  )

  it.effect("creates and updates a folder name and open state", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        const folder = yield* repo.createFolder({
          workspaceId: defaultWorkspaceId,
          name: "Temporary",
        })

        const renamed = yield* repo.updateFolder(folder.id, {
          name: "Systems Notes",
          isOpen: false,
        })

        expect({ name: renamed.name, isOpen: renamed.isOpen }).toEqual({
          name: "Systems Notes",
          isOpen: false,
        })
      }),
    ),
  )

  it.effect("honors explicit isOpen and sortOrder when creating folders", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        const later = yield* repo.createFolder({
          workspaceId: defaultWorkspaceId,
          name: "Later Folder",
          isOpen: false,
          sortOrder: 20,
        })

        const earlier = yield* repo.createFolder({
          workspaceId: defaultWorkspaceId,
          name: "Earlier Folder",
          isOpen: true,
          sortOrder: 10,
        })

        const tree = yield* repo.getWorkspaceTree(defaultWorkspaceId)

        const order = tree.folders
          .filter((folder) => folder.id === later.id || folder.id === earlier.id)
          .map((folder) => folder.id)

        expect({
          laterOpen: later.isOpen,
          laterSortOrder: later.sortOrder,
          earlierOpen: earlier.isOpen,
          earlierSortOrder: earlier.sortOrder,
          order,
        }).toEqual({
          laterOpen: false,
          laterSortOrder: 20,
          earlierOpen: true,
          earlierSortOrder: 10,
          order: [earlier.id, later.id],
        })
      }),
    ),
  )

  it.effect("atomically unfiles pages on folder deletion and fails with FolderNotFoundError on retry", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        const folder = yield* repo.createFolder({
          workspaceId: defaultWorkspaceId,
          name: "Temporary",
        })

        const page = yield* repo.createPage({
          workspaceId: defaultWorkspaceId,
          folderId: folder.id,
          title: "Filed Page",
        })

        yield* repo.deleteFolder(folder.id)

        const afterDelete = yield* repo.getPage(page.id)
        const err = yield* Effect.flip(repo.deleteFolder(folder.id))

        expect(afterDelete.folderId).toBeNull()
        expect(err).toBeInstanceOf(FolderNotFoundError)
      }),
    ),
  )

  it.effect("enforces optimistic locking and returns VersionConflictError on stale version", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        const created = yield* repo.createPage({
          workspaceId: defaultWorkspaceId,
          folderId: null,
          title: "Concurrency Check",
        })

        const v2Doc = TypespaceDoc.make({
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "Version 2 body" }] }],
        })

        const saved = yield* repo.savePage(created.id, {
          expectedVersion: 1,
          draftDoc: v2Doc,
        })

        expect(saved.draftVersion).toBe(2)

        const err = yield* Effect.flip(
          repo.savePage(created.id, {
            expectedVersion: 1,
            draftDoc: TypespaceDoc.make({
              type: "doc",
              content: [{ type: "paragraph", content: [{ type: "text", text: "Stale edit" }] }],
            }),
          }),
        )

        if (!(err instanceof VersionConflictError)) {
          expect.unreachable("Expected VersionConflictError")
        }

        expect({
          pageId: err.pageId,
          expectedVersion: err.expectedVersion,
          serverVersion: err.serverVersion,
          serverDoc: err.serverDoc,
        }).toEqual({
          pageId: created.id,
          expectedVersion: 1,
          serverVersion: 2,
          serverDoc: v2Doc,
        })
      }),
    ),
  )

  it.effect("fails with PageNotFoundError when saving a missing page", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        const missingId = PageId.make("00000000-0000-4000-8000-777777777777")

        const err = yield* Effect.flip(
          repo.savePage(missingId, {
            expectedVersion: 1,
            title: "Ghost Edit",
          }),
        )

        if (!(err instanceof PageNotFoundError)) {
          expect.unreachable("Expected PageNotFoundError")
        }

        expect(err.pageId).toBe(missingId)
      }),
    ),
  )

  it.effect("hides soft-deleted pages from getPage and workspace tree", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        const created = yield* repo.createPage({
          workspaceId: defaultWorkspaceId,
          folderId: null,
          title: "Trash Candidate",
        })

        const deleted = yield* repo.softDeletePage(created.id)
        const notFound = yield* Effect.flip(repo.getPage(created.id))
        const treeWhileDeleted = yield* repo.getWorkspaceTree(defaultWorkspaceId)

        expect(deleted.deletedAt.length).toBeGreaterThan(0)
        expect(notFound).toBeInstanceOf(PageNotFoundError)
        expect(treeWhileDeleted.pages.some((page) => page.id === created.id)).toBe(false)
      }),
    ),
  )

  it.effect("restores a soft-deleted page cleanly", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        const created = yield* repo.createPage({
          workspaceId: defaultWorkspaceId,
          folderId: null,
          title: "Restore Candidate",
        })

        yield* repo.softDeletePage(created.id)

        const restored = yield* repo.restorePage(created.id)
        const fetched = yield* repo.getPage(created.id)

        expect({ restoredId: restored.id, fetchedId: fetched.id }).toEqual({
          restoredId: created.id,
          fetchedId: created.id,
        })
      }),
    ),
  )

  it.effect("preserves explicit client IDs and keeps createFolder and createPage idempotent", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        const folderId = FolderId.make("idem-fld-1")
        const pageId = PageId.make("idem-page-1")

        const folderA = yield* repo.createFolder({
          id: folderId,
          workspaceId: defaultWorkspaceId,
          name: "First Folder",
        })

        const folderB = yield* repo.createFolder({
          id: folderId,
          workspaceId: defaultWorkspaceId,
          name: "Second Folder",
        })

        const pageA = yield* repo.createPage({
          id: pageId,
          workspaceId: defaultWorkspaceId,
          folderId: folderA.id,
          title: "First Page",
        })

        const pageB = yield* repo.createPage({
          id: pageId,
          workspaceId: defaultWorkspaceId,
          folderId: folderA.id,
          title: "Second Page",
        })

        expect({
          folderIdA: folderA.id,
          folderIdB: folderB.id,
          folderNameB: folderB.name,
          pageIdA: pageA.id,
          pageIdB: pageB.id,
          pageFolderId: pageA.folderId,
          pageTitleB: pageB.title,
        }).toEqual({
          folderIdA: folderId,
          folderIdB: folderId,
          folderNameB: "First Folder",
          pageIdA: pageId,
          pageIdB: pageId,
          pageFolderId: folderId,
          pageTitleB: "First Page",
        })
      }),
    ),
  )

  it.effect("persists page sortOrder and returns workspace pages sorted by sortOrder ascending", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        const first = yield* repo.createPage({
          workspaceId: defaultWorkspaceId,
          folderId: null,
          title: "First Created",
          sortOrder: 20,
        })

        const second = yield* repo.createPage({
          workspaceId: defaultWorkspaceId,
          folderId: null,
          title: "Second Created",
          sortOrder: 10,
        })

        yield* repo.savePage(first.id, {
          expectedVersion: first.draftVersion,
          sortOrder: 5,
        })

        const tree = yield* repo.getWorkspaceTree(defaultWorkspaceId)

        const order = tree.pages
          .filter((page) => page.id === first.id || page.id === second.id)
          .map((page) => page.id)

        expect(order).toEqual([first.id, second.id])
      }),
    ),
  )

  it.effect("creates nested folders with parentId and falls back to null when parentId is missing", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        const parent = yield* repo.createFolder({
          workspaceId: defaultWorkspaceId,
          name: "Engineering",
        })

        const child = yield* repo.createFolder({
          workspaceId: defaultWorkspaceId,
          name: "Specs",
          parentId: parent.id,
        })

        const orphan = yield* repo.createFolder({
          workspaceId: defaultWorkspaceId,
          name: "Orphan Target",
          parentId: FolderId.make("missing-parent-folder"),
        })

        const tree = yield* repo.getWorkspaceTree(defaultWorkspaceId)
        const treeChild = tree.folders.find((folder) => folder.id === child.id)

        expect({
          parentParentId: parent.parentId,
          childParentId: child.parentId,
          treeChildParentId: treeChild?.parentId,
          orphanParentId: orphan.parentId,
        }).toEqual({
          parentParentId: null,
          childParentId: parent.id,
          treeChildParentId: parent.id,
          orphanParentId: null,
        })
      }),
    ),
  )

  it.effect("moves a folder under another folder and back to root via updateFolder", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        const folderA = yield* repo.createFolder({
          workspaceId: defaultWorkspaceId,
          name: "Folder A",
        })

        const folderB = yield* repo.createFolder({
          workspaceId: defaultWorkspaceId,
          name: "Folder B",
        })

        const movedUnderA = yield* repo.updateFolder(folderB.id, { parentId: folderA.id })
        const renamedWhileNested = yield* repo.updateFolder(folderB.id, { name: "Nested B" })
        const movedToRoot = yield* repo.updateFolder(folderB.id, { parentId: null })

        expect({
          movedParentId: movedUnderA.parentId,
          keptParentOnRename: renamedWhileNested.parentId,
          rootParentId: movedToRoot.parentId,
        }).toEqual({
          movedParentId: folderA.id,
          keptParentOnRename: folderA.id,
          rootParentId: null,
        })
      }),
    ),
  )

  it.effect("fails with FolderNotFoundError when moving a folder to a missing or deleted parent", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        const target = yield* repo.createFolder({
          workspaceId: defaultWorkspaceId,
          name: "Move Target",
        })

        const deletedParent = yield* repo.createFolder({
          workspaceId: defaultWorkspaceId,
          name: "Deleted Parent",
        })

        yield* repo.deleteFolder(deletedParent.id)

        const missingId = FolderId.make("missing-target-parent")
        const missingErr = yield* Effect.flip(repo.updateFolder(target.id, { parentId: missingId }))

        const deletedErr = yield* Effect.flip(
          repo.updateFolder(target.id, { parentId: deletedParent.id }),
        )

        if (!(missingErr instanceof FolderNotFoundError)) {
          expect.unreachable("Expected FolderNotFoundError for missing target parent")
        }

        if (!(deletedErr instanceof FolderNotFoundError)) {
          expect.unreachable("Expected FolderNotFoundError for deleted target parent")
        }

        expect({
          missingFolderId: missingErr.folderId,
          deletedFolderId: deletedErr.folderId,
        }).toEqual({
          missingFolderId: missingId,
          deletedFolderId: deletedParent.id,
        })
      }),
    ),
  )

  it.effect("guards against cycles by keeping current parentId when moving a folder into itself or a descendant", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        const root = yield* repo.createFolder({
          workspaceId: defaultWorkspaceId,
          name: "Root",
        })

        const child = yield* repo.createFolder({
          workspaceId: defaultWorkspaceId,
          name: "Child",
          parentId: root.id,
        })

        const grandChild = yield* repo.createFolder({
          workspaceId: defaultWorkspaceId,
          name: "Grandchild",
          parentId: child.id,
        })

        const selfAttempt = yield* repo.updateFolder(child.id, { parentId: child.id })
        const descendantAttempt = yield* repo.updateFolder(root.id, { parentId: grandChild.id })
        const tree = yield* repo.getWorkspaceTree(defaultWorkspaceId)

        expect({
          selfAttemptParentId: selfAttempt.parentId,
          descendantAttemptParentId: descendantAttempt.parentId,
          persistedRootParentId: tree.folders.find((folder) => folder.id === root.id)?.parentId,
          persistedChildParentId: tree.folders.find((folder) => folder.id === child.id)?.parentId,
        }).toEqual({
          selfAttemptParentId: root.id,
          descendantAttemptParentId: null,
          persistedRootParentId: null,
          persistedChildParentId: root.id,
        })
      }),
    ),
  )

  it.effect("reparents direct child folders and direct child pages to the deleted folder's parent", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        const grandParent = yield* repo.createFolder({
          workspaceId: defaultWorkspaceId,
          name: "Grandparent",
        })

        const middle = yield* repo.createFolder({
          workspaceId: defaultWorkspaceId,
          name: "Middle",
          parentId: grandParent.id,
        })

        const childFolder = yield* repo.createFolder({
          workspaceId: defaultWorkspaceId,
          name: "Child Folder",
          parentId: middle.id,
        })

        const deepFolder = yield* repo.createFolder({
          workspaceId: defaultWorkspaceId,
          name: "Deep Folder",
          parentId: childFolder.id,
        })

        const middlePage = yield* repo.createPage({
          workspaceId: defaultWorkspaceId,
          folderId: middle.id,
          title: "Middle Note",
        })

        const childPage = yield* repo.createPage({
          workspaceId: defaultWorkspaceId,
          folderId: childFolder.id,
          title: "Child Note",
        })

        yield* repo.deleteFolder(middle.id)

        const tree = yield* repo.getWorkspaceTree(defaultWorkspaceId)
        const updatedMiddlePage = yield* repo.getPage(middlePage.id)
        const updatedChildPage = yield* repo.getPage(childPage.id)

        expect({
          middleRemoved: tree.folders.some((folder) => folder.id === middle.id),
          childFolderParentId: tree.folders.find((folder) => folder.id === childFolder.id)?.parentId,
          deepFolderParentId: tree.folders.find((folder) => folder.id === deepFolder.id)?.parentId,
          middlePageFolderId: updatedMiddlePage.folderId,
          childPageFolderId: updatedChildPage.folderId,
        }).toEqual({
          middleRemoved: false,
          childFolderParentId: grandParent.id,
          deepFolderParentId: childFolder.id,
          middlePageFolderId: grandParent.id,
          childPageFolderId: childFolder.id,
        })
      }),
    ),
  )

  it.effect("persists and returns page.kind across createPage, getPage, getWorkspaceTree, and restorePage", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        const implicitKind = yield* repo.createPage({
          workspaceId: defaultWorkspaceId,
          folderId: null,
          title: "Default Kind Note",
        })

        const explicitKind = yield* repo.createPage({
          workspaceId: defaultWorkspaceId,
          folderId: null,
          kind: "note",
          title: "Explicit Kind Note",
        })

        const fetched = yield* repo.getPage(explicitKind.id)
        const tree = yield* repo.getWorkspaceTree(defaultWorkspaceId)

        yield* repo.softDeletePage(explicitKind.id)
        const restored = yield* repo.restorePage(explicitKind.id)

        expect({
          implicitKind: implicitKind.kind,
          createdKind: explicitKind.kind,
          fetchedKind: fetched.kind,
          treeKind: tree.pages.find((page) => page.id === explicitKind.id)?.kind,
          restoredKind: restored.kind,
        }).toEqual({
          implicitKind: defaultFileKind,
          createdKind: "note",
          fetchedKind: "note",
          treeKind: "note",
          restoredKind: "note",
        })
      }),
    ),
  )

  it.effect("returns typed not-found errors for missing pages and folders", () =>
    withRepo((repo) =>
      Effect.gen(function* () {
        const missingPageId = PageId.make("00000000-0000-4000-8000-999999999999")
        const missingFolderId = FolderId.make("00000000-0000-4000-8000-888888888888")

        const pageErr = yield* Effect.flip(repo.getPage(missingPageId))

        const folderErr = yield* Effect.flip(
          repo.updateFolder(missingFolderId, { name: "Missing" }),
        )

        expect(pageErr).toBeInstanceOf(PageNotFoundError)
        expect(folderErr).toBeInstanceOf(FolderNotFoundError)
      }),
    ),
  )
})
