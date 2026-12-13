import { describe, expect, it } from "@effect/vitest"
import {
  Folder,
  FolderId,
  Page,
  PageId,
  TypespaceDoc,
  seedFolders,
  seedPages,
} from "@typespace/shared/domain/document"
import { defaultFileKind } from "@typespace/shared/domain/file-kinds"
import { directoryView, fileView, rootDirectoryView } from "@typespace/shared/domain/views"
import { PageVersionEntry, WorkspaceSnapshot } from "@typespace/shared/domain/workspace"
import {
  buildInitialModel,
  findActivePage,
  findPageById,
  moveFolderToParent,
  rebuildPage,
  reorderFolderInList,
  reorderPageInList,
  resolveActiveView,
  snapshotOf,
  updatePageInList,
  versionOfPage,
  withPageVersion,
} from "./app-model.ts"

function makePage(id: string, title = "Sample", folderId: FolderId | null = null): Page {
  return Page.make({
    id: PageId.make(id),
    folderId,
    kind: defaultFileKind,
    title,
    doc: TypespaceDoc.make({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Body" }] }],
    }),
  })
}

describe("buildInitialModel", () => {
  it("initializes light mode, seed pages/folders, active File view, and list layout", () => {
    const model = buildInitialModel()

    expect(model.theme).toBe("light")
    expect(model.pages).toHaveLength(seedPages.length)
    expect({
      folderCount: model.folders.length,
      versions: model.pageVersions.map((entry) => entry.version),
      activePageId: model.activePageId,
      activeView: model.activeView,
      directoryLayout: model.directoryLayout,
    }).toEqual({
      folderCount: seedFolders.length,
      versions: seedPages.map(() => 1),
      activePageId: seedPages[0]?.id,
      activeView: fileView(seedPages[0]!.id),
      directoryLayout: "list",
    })
  })
})

describe("versionOfPage", () => {
  it("returns the tracked version or falls back to 1 for untracked page IDs", () => {
    const model = buildInitialModel()
    const targetId = PageId.make("page-custom")

    const updated = {
      ...model,
      pageVersions: withPageVersion(model.pageVersions, targetId, 4),
    }

    expect(versionOfPage(updated, targetId)).toBe(4)
    expect(versionOfPage(updated, PageId.make("missing-page"))).toBe(1)
  })
})

describe("withPageVersion", () => {
  it("updates an existing version entry or appends a new entry without mutating input", () => {
    const firstId = PageId.make("page-1")
    const secondId = PageId.make("page-2")
    const initial = [PageVersionEntry.make({ pageId: firstId, version: 1 })]

    const updatedExisting = withPageVersion(initial, firstId, 3)
    const appendedNew = withPageVersion(updatedExisting, secondId, 2)

    expect(initial[0]?.version).toBe(1)
    expect(updatedExisting).toEqual([PageVersionEntry.make({ pageId: firstId, version: 3 })])
    expect(appendedNew).toEqual([
      PageVersionEntry.make({ pageId: firstId, version: 3 }),
      PageVersionEntry.make({ pageId: secondId, version: 2 }),
    ])
  })
})

describe("findPageById", () => {
  it("returns matching page by ID or undefined when missing", () => {
    const pageA = makePage("page-a", "Alpha")
    const pageB = makePage("page-b", "Beta")

    expect(findPageById([pageA, pageB], PageId.make("page-b"))?.title).toBe("Beta")
    expect(findPageById([pageA, pageB], PageId.make("missing"))).toBeUndefined()
  })
})

describe("findActivePage", () => {
  it("returns the active page and falls back to the first page if activePageId is absent", () => {
    const base = buildInitialModel()
    const customPage = makePage("page-x", "First Custom")

    const withCustom = {
      ...base,
      pages: [customPage],
      activePageId: PageId.make("unknown-id"),
    }

    expect(findActivePage(base).id).toBe(base.activePageId)
    expect(findActivePage(withCustom).id).toBe(customPage.id)
  })
})

describe("snapshotOf", () => {
  it("extracts workspace persistence fields including activeView and directoryLayout", () => {
    const model = buildInitialModel()

    const snapshot = snapshotOf({
      ...model,
      theme: "dark",
      activeView: rootDirectoryView(),
      directoryLayout: "grid",
    })

    expect({
      theme: snapshot.theme,
      activePageId: snapshot.activePageId,
      activeView: snapshot.activeView,
      directoryLayout: snapshot.directoryLayout,
      pagesLen: snapshot.pages.length,
    }).toEqual({
      theme: "dark",
      activePageId: model.activePageId,
      activeView: rootDirectoryView(),
      directoryLayout: "grid",
      pagesLen: model.pages.length,
    })
  })
})

describe("resolveActiveView", () => {
  it("defaults to fileView(fallbackPageId) when snapshot omits activeView", () => {
    const pageA = makePage("page-a", "Alpha")

    const snapshot = WorkspaceSnapshot.make({
      theme: "light",
      folders: [],
      pages: [pageA],
      activePageId: pageA.id,
    })

    expect(resolveActiveView(snapshot, [], [pageA], pageA.id)).toEqual(fileView(pageA.id))
  })

  it("restores valid directory/file views and falls back when targets are missing", () => {
    const folderA = Folder.make({
      id: FolderId.make("fld-a"),
      parentId: null,
      name: "Alpha",
      isOpen: true,
    })

    const pageA = makePage("page-a", "Alpha")

    const validDirSnapshot = WorkspaceSnapshot.make({
      theme: "light",
      folders: [folderA],
      pages: [pageA],
      activePageId: pageA.id,
      activeView: directoryView(folderA.id),
    })

    const missingDirSnapshot = WorkspaceSnapshot.make({
      theme: "light",
      folders: [folderA],
      pages: [pageA],
      activePageId: pageA.id,
      activeView: directoryView(FolderId.make("fld-gone")),
    })

    const missingFileSnapshot = WorkspaceSnapshot.make({
      theme: "light",
      folders: [folderA],
      pages: [pageA],
      activePageId: pageA.id,
      activeView: fileView(PageId.make("page-gone")),
    })

    expect({
      validDir: resolveActiveView(validDirSnapshot, [folderA], [pageA], pageA.id),
      missingDir: resolveActiveView(missingDirSnapshot, [folderA], [pageA], pageA.id),
      missingFile: resolveActiveView(missingFileSnapshot, [folderA], [pageA], pageA.id),
    }).toEqual({
      validDir: directoryView(folderA.id),
      missingDir: rootDirectoryView(),
      missingFile: fileView(pageA.id),
    })
  })
})

describe("rebuildPage", () => {
  it("merges patched fields including nullable folderId while preserving untouched fields", () => {
    const original = makePage("page-1", "Original", FolderId.make("fld-1"))

    const movedToRoot = rebuildPage(original, {
      folderId: null,
      title: "Updated",
    })

    expect({
      folderId: movedToRoot.folderId,
      title: movedToRoot.title,
      id: movedToRoot.id,
    }).toEqual({
      folderId: null,
      title: "Updated",
      id: original.id,
    })
  })
})

describe("updatePageInList", () => {
  it("updates only the targeted page ID while preserving siblings", () => {
    const pageA = makePage("page-a", "Alpha")
    const pageB = makePage("page-b", "Beta")

    const next = updatePageInList([pageA, pageB], pageB.id, (page) =>
      rebuildPage(page, { title: "Beta Updated" }),
    )

    expect(next[0]?.title).toBe("Alpha")
    expect(next[1]?.title).toBe("Beta Updated")
  })
})

describe("reorderPageInList", () => {
  it("moves a page before or after a target page and adopts the target folderId", () => {
    const folderA = FolderId.make("fld-a")
    const folderB = FolderId.make("fld-b")
    const p1 = makePage("page-1", "One", folderA)
    const p2 = makePage("page-2", "Two", folderA)
    const p3 = makePage("page-3", "Three", folderB)

    const moved = reorderPageInList([p1, p2, p3], p3.id, p1.id, "before")

    expect(moved.map((p) => p.id)).toEqual([p3.id, p1.id, p2.id])
    expect(moved[0]?.folderId).toBe(folderA)
    expect(reorderPageInList([p1, p2], p1.id, p1.id, "after").map((p) => p.id)).toEqual([p1.id, p2.id])
  })
})

describe("moveFolderToParent", () => {
  it("moves a folder under a new parent and opens the target parent while rejecting cycles", () => {
    const parent = Folder.make({ id: FolderId.make("f-p"), parentId: null, name: "Parent", isOpen: false })
    const child = Folder.make({ id: FolderId.make("f-c"), parentId: null, name: "Child", isOpen: true })
    const nested = moveFolderToParent([parent, child], child.id, parent.id)
    const cyclic = moveFolderToParent(nested, parent.id, child.id)

    expect({
      childParent: nested.find((f) => f.id === child.id)?.parentId,
      parentOpen: nested.find((f) => f.id === parent.id)?.isOpen,
      cyclicParent: cyclic.find((f) => f.id === parent.id)?.parentId,
    }).toEqual({
      childParent: parent.id,
      parentOpen: true,
      cyclicParent: null,
    })
  })
})

describe("reorderFolderInList", () => {
  it("reorders folders before or after target and adopts target parentId cycle-safely", () => {
    const f1 = Folder.make({ id: FolderId.make("f-1"), parentId: null, name: "One", isOpen: true })
    const f2 = Folder.make({ id: FolderId.make("f-2"), parentId: f1.id, name: "Two", isOpen: true })
    const f3 = Folder.make({ id: FolderId.make("f-3"), parentId: null, name: "Three", isOpen: true })

    const moved = reorderFolderInList([f1, f2, f3], f3.id, f2.id, "after")
    const cyclicAttempt = reorderFolderInList([f1, f2, f3], f1.id, f2.id, "before")

    expect(moved.map((f) => ({ id: f.id, parentId: f.parentId }))).toEqual([
      { id: f1.id, parentId: null },
      { id: f2.id, parentId: f1.id },
      { id: f3.id, parentId: f1.id },
    ])
    expect(cyclicAttempt.map((f) => f.id)).toEqual([f1.id, f2.id, f3.id])
  })
})
