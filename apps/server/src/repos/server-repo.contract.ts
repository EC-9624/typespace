import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { FolderId, PageId, TypespaceDoc, defaultWorkspaceId } from "@typespace/shared/domain/document"
import {
  FolderNotFoundError,
  PageNotFoundError,
  VersionConflictError,
} from "@typespace/shared/domain/workspace"
import { ServerRepoService } from "../services.ts"

export function defineServerRepoContract(
  suiteName: string,
  makeLayer: () => Layer.Layer<ServerRepoService>,
) {
  describe(`${suiteName} (ServerRepoService contract)`, () => {
    it.effect("returns workspace tree with PageMeta excluding draftDoc", () =>
      Effect.gen(function* () {
        const repo = yield* ServerRepoService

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
      }).pipe(Effect.provide(makeLayer())),
    )

    it.effect("creates and updates a folder name and open state", () =>
      Effect.gen(function* () {
        const repo = yield* ServerRepoService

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
      }).pipe(Effect.provide(makeLayer())),
    )

    it.effect("atomically unfiles pages on folder deletion and fails with FolderNotFoundError on retry", () =>
      Effect.gen(function* () {
        const repo = yield* ServerRepoService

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
      }).pipe(Effect.provide(makeLayer())),
    )

    it.effect("enforces optimistic locking and returns VersionConflictError on stale version", () =>
      Effect.gen(function* () {
        const repo = yield* ServerRepoService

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
          throw new Error("Expected VersionConflictError")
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
      }).pipe(Effect.provide(makeLayer())),
    )

    it.effect("hides soft-deleted pages from getPage and workspace tree", () =>
      Effect.gen(function* () {
        const repo = yield* ServerRepoService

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
      }).pipe(Effect.provide(makeLayer())),
    )

    it.effect("preserves explicit client IDs when creating folders and pages", () =>
      Effect.gen(function* () {
        const repo = yield* ServerRepoService
        const folderId = FolderId.make("client-fld-1")
        const pageId = PageId.make("client-page-1")

        const folder = yield* repo.createFolder({
          id: folderId,
          workspaceId: defaultWorkspaceId,
          name: "Client Folder",
        })

        const page = yield* repo.createPage({
          id: pageId,
          workspaceId: defaultWorkspaceId,
          folderId: folder.id,
          title: "Client Page",
        })

        expect({ folderId: folder.id, pageId: page.id, pageFolderId: page.folderId }).toEqual({
          folderId,
          pageId,
          pageFolderId: folderId,
        })
      }).pipe(Effect.provide(makeLayer())),
    )

    it.effect("restores a soft-deleted page cleanly", () =>
      Effect.gen(function* () {
        const repo = yield* ServerRepoService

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
      }).pipe(Effect.provide(makeLayer())),
    )

    it.effect("keeps explicit client-ID createFolder and createPage idempotent", () =>
      Effect.gen(function* () {
        const repo = yield* ServerRepoService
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
          pageIdA: pageA.id,
          pageIdB: pageB.id,
        }).toEqual({
          folderIdA: folderId,
          folderIdB: folderId,
          pageIdA: pageId,
          pageIdB: pageId,
        })
      }).pipe(Effect.provide(makeLayer())),
    )

    it.effect("persists page sortOrder and returns workspace pages sorted by sortOrder ascending", () =>
      Effect.gen(function* () {
        const repo = yield* ServerRepoService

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
      }).pipe(Effect.provide(makeLayer())),
    )
  })
}
