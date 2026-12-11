import { describe, expect, it } from "@effect/vitest"
import {
  Folder,
  FolderId,
  Page,
  PageId,
  TypespaceDoc,
  seedFolders,
  seedPages,
} from "../../../shared/domain/document.ts"
import { PageVersionEntry } from "../../../shared/domain/workspace.ts"
import {
  buildInitialModel,
  findActivePage,
  findPageById,
  rebuildPage,
  reorderFolderInList,
  reorderPageInList,
  snapshotOf,
  updatePageInList,
  versionOfPage,
  withPageVersion,
} from "./app-model.ts"

function makePage(id: string, title = "Sample", folderId: FolderId | null = null): Page {
  return Page.make({
    id: PageId.make(id),
    folderId,
    title,
    doc: TypespaceDoc.make({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Body" }] }],
    }),
  })
}

describe("buildInitialModel", () => {
  it("initializes light mode, seed pages/folders, version 1 entries, and active page", () => {
    const model = buildInitialModel()

    expect(model.theme).toBe("light")
    expect(model.pages).toHaveLength(seedPages.length)
    expect({
      folderCount: model.folders.length,
      versions: model.pageVersions.map((entry) => entry.version),
      activePageId: model.activePageId,
    }).toEqual({
      folderCount: seedFolders.length,
      versions: seedPages.map(() => 1),
      activePageId: seedPages[0]?.id,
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
  it("extracts workspace persistence fields from AppModel", () => {
    const model = buildInitialModel()
    const snapshot = snapshotOf({ ...model, theme: "dark" })

    expect({
      theme: snapshot.theme,
      activePageId: snapshot.activePageId,
      pagesLen: snapshot.pages.length,
    }).toEqual({
      theme: "dark",
      activePageId: model.activePageId,
      pagesLen: model.pages.length,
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

describe("reorderFolderInList", () => {
  it("reorders folders before or after the target folder", () => {
    const f1 = Folder.make({ id: FolderId.make("f-1"), name: "One", isOpen: true })
    const f2 = Folder.make({ id: FolderId.make("f-2"), name: "Two", isOpen: true })
    const f3 = Folder.make({ id: FolderId.make("f-3"), name: "Three", isOpen: true })

    const moved = reorderFolderInList([f1, f2, f3], f1.id, f3.id, "after")

    expect(moved.map((f) => f.id)).toEqual([f2.id, f3.id, f1.id])
    expect(reorderFolderInList([f1, f2], f2.id, f1.id, "before").map((f) => f.id)).toEqual([f2.id, f1.id])
  })
})
