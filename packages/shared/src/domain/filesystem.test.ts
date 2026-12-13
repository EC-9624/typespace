import { describe, expect, it } from "@effect/vitest"
import { Folder, FolderId, Page, PageId, defaultEmptyDoc } from "./document.ts"
import { defaultFileKind } from "./file-kinds.ts"
import {
  canMoveFolderInto,
  flattenSidebarTree,
  getBreadcrumbSegments,
  getDescendantFolderIds,
  getDirectoryChildren,
  getFolderAncestors,
  reparentChildrenOnFolderDelete,
} from "./filesystem.ts"
import { directoryView, fileView, rootDirectoryView } from "./views.ts"

function makeFolder(
  id: string,
  parentId: string | null,
  name: string,
  isOpen = true,
): Folder {
  return Folder.make({
    id: FolderId.make(id),
    parentId: parentId !== null ? FolderId.make(parentId) : null,
    name,
    isOpen,
  })
}

function makePage(id: string, folderId: string | null, title: string): Page {
  return Page.make({
    id: PageId.make(id),
    folderId: folderId !== null ? FolderId.make(folderId) : null,
    kind: defaultFileKind,
    title,
    doc: defaultEmptyDoc(),
  })
}

const folderA = makeFolder("fld-a", null, "Engineering", true)
const folderB = makeFolder("fld-b", "fld-a", "Architecture", true)
const folderC = makeFolder("fld-c", "fld-b", "RFCs", false)
const folderOther = makeFolder("fld-other", null, "Archive", true)
const sampleFolders: ReadonlyArray<Folder> = [folderA, folderB, folderC, folderOther]

const rootPage = makePage("page-root", null, "Scratchpad")
const pageB = makePage("page-b", "fld-b", "System Design")
const pageC = makePage("page-c", "fld-c", "   ")
const samplePages: ReadonlyArray<Page> = [rootPage, pageB, pageC]

describe("getFolderAncestors", () => {
  it("returns the root-to-leaf ancestor chain for nested folders", () => {
    expect(getFolderAncestors(sampleFolders, folderC.id).map((folder) => folder.id)).toEqual([
      folderA.id,
      folderB.id,
      folderC.id,
    ])
    expect(getFolderAncestors(sampleFolders, folderA.id).map((folder) => folder.id)).toEqual([
      folderA.id,
    ])
    expect(getFolderAncestors(sampleFolders, FolderId.make("fld-missing"))).toEqual([])
  })

  it("terminates safely without looping when folder parentIds form a cycle", () => {
    const cyclicA = makeFolder("cyc-a", "cyc-b", "Cycle A")
    const cyclicB = makeFolder("cyc-b", "cyc-a", "Cycle B")
    const selfCycle = makeFolder("cyc-self", "cyc-self", "Self")

    expect(getFolderAncestors([cyclicA, cyclicB], cyclicB.id).map((f) => f.id)).toEqual([
      cyclicA.id,
      cyclicB.id,
    ])
    expect(getFolderAncestors([selfCycle], selfCycle.id).map((f) => f.id)).toEqual([selfCycle.id])
  })
})

describe("getBreadcrumbSegments", () => {
  it("builds Workspace-rooted segments for root and nested Directory views", () => {
    expect(getBreadcrumbSegments(sampleFolders, rootDirectoryView(), samplePages)).toEqual([
      { kind: "root", label: "Workspace", folderId: null },
    ])

    expect(getBreadcrumbSegments(sampleFolders, directoryView(folderC.id), samplePages)).toEqual([
      { kind: "root", label: "Workspace", folderId: null },
      { kind: "folder", label: "Engineering", folderId: folderA.id },
      { kind: "folder", label: "Architecture", folderId: folderB.id },
      { kind: "folder", label: "RFCs", folderId: folderC.id },
    ])
  })

  it("includes folder ancestors and file label with Untitled fallback for File views", () => {
    expect(getBreadcrumbSegments(sampleFolders, fileView(pageB.id), samplePages)).toEqual([
      { kind: "root", label: "Workspace", folderId: null },
      { kind: "folder", label: "Engineering", folderId: folderA.id },
      { kind: "folder", label: "Architecture", folderId: folderB.id },
      { kind: "file", label: "System Design", pageId: pageB.id },
    ])

    expect(getBreadcrumbSegments(sampleFolders, fileView(pageC.id), samplePages)).toEqual([
      { kind: "root", label: "Workspace", folderId: null },
      { kind: "folder", label: "Engineering", folderId: folderA.id },
      { kind: "folder", label: "Architecture", folderId: folderB.id },
      { kind: "folder", label: "RFCs", folderId: folderC.id },
      { kind: "file", label: "Untitled", pageId: pageC.id },
    ])

    expect(
      getBreadcrumbSegments(sampleFolders, fileView(PageId.make("page-missing")), samplePages),
    ).toEqual([{ kind: "root", label: "Workspace", folderId: null }])
  })
})

describe("getDirectoryChildren", () => {
  it("returns direct child folders and pages in original array order", () => {
    const rootChildren = getDirectoryChildren(sampleFolders, samplePages, null)
    const nestedChildren = getDirectoryChildren(sampleFolders, samplePages, folderB.id)

    expect({
      folders: rootChildren.folders.map((folder) => folder.id),
      pages: rootChildren.pages.map((page) => page.id),
    }).toEqual({
      folders: [folderA.id, folderOther.id],
      pages: [rootPage.id],
    })

    expect({
      folders: nestedChildren.folders.map((folder) => folder.id),
      pages: nestedChildren.pages.map((page) => page.id),
    }).toEqual({
      folders: [folderC.id],
      pages: [pageB.id],
    })
  })
})

describe("getDescendantFolderIds", () => {
  it("collects all strict descendants across arbitrary nesting depths", () => {
    expect([...getDescendantFolderIds(sampleFolders, folderA.id)]).toEqual([folderB.id, folderC.id])
    expect([...getDescendantFolderIds(sampleFolders, folderC.id)]).toEqual([])
  })

  it("handles cyclic folder graphs without infinite recursion", () => {
    const cycA = makeFolder("cyc-a", "cyc-b", "A")
    const cycB = makeFolder("cyc-b", "cyc-a", "B")

    expect([...getDescendantFolderIds([cycA, cycB], cycA.id)]).toEqual([cycB.id])
  })
})

describe("canMoveFolderInto", () => {
  it("rejects moving a folder into itself, any descendant, or a missing target", () => {
    expect(canMoveFolderInto(sampleFolders, folderA.id, folderA.id)).toBe(false)
    expect(canMoveFolderInto(sampleFolders, folderA.id, folderC.id)).toBe(false)
    expect(canMoveFolderInto(sampleFolders, folderA.id, FolderId.make("fld-missing"))).toBe(false)
  })

  it("allows moving a folder to root, a sibling, or an ancestor while rejecting unknown source", () => {
    expect(canMoveFolderInto(sampleFolders, folderB.id, null)).toBe(true)
    expect(canMoveFolderInto(sampleFolders, folderC.id, folderOther.id)).toBe(true)
    expect(canMoveFolderInto(sampleFolders, FolderId.make("fld-missing"), null)).toBe(false)
  })
})

describe("reparentChildrenOnFolderDelete", () => {
  it("moves direct child folders and pages to the deleted folder parentId", () => {
    const result = reparentChildrenOnFolderDelete(sampleFolders, samplePages, folderB.id)

    expect(result.folders.map((folder) => ({ id: folder.id, parentId: folder.parentId }))).toEqual([
      { id: folderA.id, parentId: null },
      { id: folderC.id, parentId: folderA.id },
      { id: folderOther.id, parentId: null },
    ])

    expect(result.pages.map((page) => ({ id: page.id, folderId: page.folderId }))).toEqual([
      { id: rootPage.id, folderId: null },
      { id: pageB.id, folderId: folderA.id },
      { id: pageC.id, folderId: folderC.id },
    ])
  })

  it("reparents to root when deleting a top-level folder and no-ops when folder is missing", () => {
    const deletedTop = reparentChildrenOnFolderDelete(sampleFolders, samplePages, folderA.id)

    const unchanged = reparentChildrenOnFolderDelete(
      sampleFolders,
      samplePages,
      FolderId.make("fld-missing"),
    )

    expect(deletedTop.folders.find((f) => f.id === folderB.id)?.parentId).toBeNull()
    expect(unchanged.folders).toEqual(sampleFolders)
    expect(unchanged.pages).toEqual(samplePages)
  })
})

describe("flattenSidebarTree", () => {
  it("flattens visible folders and pages with depths while skipping children of closed folders", () => {
    const entries = flattenSidebarTree(sampleFolders, samplePages)

    expect(
      entries.map((entry) =>
        entry.kind === "folder"
          ? { kind: "folder", id: entry.folder.id, depth: entry.depth, hasChildren: entry.hasChildren }
          : { kind: "file", id: entry.page.id, depth: entry.depth },
      ),
    ).toEqual([
      { kind: "folder", id: folderA.id, depth: 0, hasChildren: true },
      { kind: "folder", id: folderB.id, depth: 1, hasChildren: true },
      { kind: "folder", id: folderC.id, depth: 2, hasChildren: true },
      { kind: "file", id: pageB.id, depth: 2 },
      { kind: "folder", id: folderOther.id, depth: 0, hasChildren: false },
      { kind: "file", id: rootPage.id, depth: 0 },
    ])
  })

  it("stays cycle-safe and surfaces orphaned pages cleanly at depth 0", () => {
    const cycA = makeFolder("cyc-a", "cyc-b", "A", true)
    const cycB = makeFolder("cyc-b", "cyc-a", "B", true)
    const orphanPage = makePage("page-orphan", "fld-deleted", "Orphan")

    const entries = flattenSidebarTree([cycA, cycB], [orphanPage])

    expect(entries).toEqual([{ kind: "file", page: orphanPage, depth: 0 }])
  })
})
