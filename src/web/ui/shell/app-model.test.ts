import { describe, expect, it } from "@effect/vitest"
import {
  Folder,
  FolderId,
  Page,
  PageId,
  TypespaceDoc,
  defaultFileKind,
  directoryView,
  fileView,
  rootDirectoryView,
  seedFolders,
  seedPages,
} from "../../../shared/domain/document.ts"
import { PageVersionEntry } from "../../../shared/domain/workspace.ts"
import {
  buildInitialModel,
  findActivePage,
  moveFolderToParent,
  reorderFolderInList,
  reorderPageInList,
  resolveActiveView,
  snapshotOf,
  updateById,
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
  it("defaults to fileView(fallbackPageId) when activeView is undefined", () => {
    const pageA = makePage("page-a", "Alpha")

    expect(resolveActiveView(undefined, [], [pageA], pageA.id)).toEqual(fileView(pageA.id))
  })

  it("restores valid directory/file views and falls back when targets are missing", () => {
    const folderA = Folder.make({
      id: FolderId.make("fld-a"),
      parentId: null,
      name: "Alpha",
      isOpen: true,
    })

    const pageA = makePage("page-a", "Alpha")

    expect({
      validDir: resolveActiveView(directoryView(folderA.id), [folderA], [pageA], pageA.id),
      missingDir: resolveActiveView(
        directoryView(FolderId.make("fld-gone")),
        [folderA],
        [pageA],
        pageA.id,
      ),
      missingFile: resolveActiveView(
        fileView(PageId.make("page-gone")),
        [folderA],
        [pageA],
        pageA.id,
      ),
    }).toEqual({
      validDir: directoryView(folderA.id),
      missingDir: rootDirectoryView(),
      missingFile: fileView(pageA.id),
    })
  })
})

describe("updateById", () => {
  it("updates only the targeted item while preserving siblings", () => {
    const pageA = makePage("page-a", "Alpha")
    const pageB = makePage("page-b", "Beta")

    const next = updateById([pageA, pageB], pageB.id, (page) =>
      Page.make({ ...page, title: "Beta Updated" }),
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

    expect(moved?.map((p) => p.id)).toEqual([p3.id, p1.id, p2.id])
    expect(moved?.[0]?.folderId).toBe(folderA)
    expect(reorderPageInList([p1, p2], p1.id, p1.id, "after")).toBeNull()
  })
})

describe("moveFolderToParent", () => {
  it("moves a folder under a new parent and opens the target parent while returning null on no-op or cycle", () => {
    const parent = Folder.make({
      id: FolderId.make("f-p"),
      parentId: null,
      name: "Parent",
      isOpen: false,
    })

    const child = Folder.make({
      id: FolderId.make("f-c"),
      parentId: null,
      name: "Child",
      isOpen: true,
    })

    const nested = moveFolderToParent([parent, child], child.id, parent.id)

    expect(nested).not.toBeNull()
    expect({
      childParent: nested?.find((f) => f.id === child.id)?.parentId,
      parentOpen: nested?.find((f) => f.id === parent.id)?.isOpen,
      cyclic: moveFolderToParent(nested!, parent.id, child.id),
      sameParent: moveFolderToParent(nested!, child.id, parent.id),
    }).toEqual({
      childParent: parent.id,
      parentOpen: true,
      cyclic: null,
      sameParent: null,
    })
  })
})

describe("reorderFolderInList", () => {
  it("reorders folders before or after target and returns null for cyclic or self moves", () => {
    const f1 = Folder.make({ id: FolderId.make("f-1"), parentId: null, name: "One", isOpen: true })

    const f2 = Folder.make({
      id: FolderId.make("f-2"),
      parentId: f1.id,
      name: "Two",
      isOpen: true,
    })

    const f3 = Folder.make({
      id: FolderId.make("f-3"),
      parentId: null,
      name: "Three",
      isOpen: true,
    })

    const moved = reorderFolderInList([f1, f2, f3], f3.id, f2.id, "after")

    expect(moved?.map((f) => ({ id: f.id, parentId: f.parentId }))).toEqual([
      { id: f1.id, parentId: null },
      { id: f2.id, parentId: f1.id },
      { id: f3.id, parentId: f1.id },
    ])
    expect(reorderFolderInList([f1, f2, f3], f1.id, f2.id, "before")).toBeNull()
    expect(reorderFolderInList([f1, f2, f3], f1.id, f1.id, "after")).toBeNull()
  })
})
