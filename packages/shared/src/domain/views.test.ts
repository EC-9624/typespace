import { describe, expect, it } from "@effect/vitest"
import { Option, Schema } from "effect"
import { FolderId, PageId } from "./document.ts"
import {
  DirectoryLayout,
  WorkspaceView,
  directoryView,
  fileView,
  isSameWorkspaceView,
  rootDirectoryView,
} from "./views.ts"

describe("DirectoryLayout", () => {
  it("accepts list and grid layouts and rejects unknown layouts", () => {
    const decode = Schema.decodeUnknownOption(DirectoryLayout)

    expect(Option.getOrNull(decode("list"))).toBe("list")
    expect(Option.getOrNull(decode("grid"))).toBe("grid")
    expect(Option.isNone(decode("kanban"))).toBe(true)
  })
})

describe("WorkspaceView", () => {
  it("round-trips Directory and File tagged union variants through JSON", () => {
    const codec = Schema.fromJsonString(WorkspaceView)
    const dir = directoryView(FolderId.make("fld-notes"))
    const file = fileView(PageId.make("page-1"))

    expect(Schema.decodeSync(codec)(Schema.encodeSync(codec)(dir))).toEqual(dir)
    expect(Schema.decodeSync(codec)(Schema.encodeSync(codec)(file))).toEqual(file)
  })
})

describe("rootDirectoryView", () => {
  it("creates a Directory view targeting null folderId", () => {
    const view = rootDirectoryView()

    expect(WorkspaceView.guards.Directory(view)).toBe(true)
    expect(view).toEqual(WorkspaceView.cases.Directory.make({ folderId: null }))
  })
})

describe("directoryView", () => {
  it("creates Directory views for both root and nested folders", () => {
    const folderId = FolderId.make("fld-projects")

    expect(directoryView(null)).toEqual(rootDirectoryView())
    expect(directoryView(folderId)).toEqual(WorkspaceView.cases.Directory.make({ folderId }))
  })
})

describe("fileView", () => {
  it("creates a File view targeting the given pageId", () => {
    const pageId = PageId.make("page-42")
    const view = fileView(pageId)

    expect(WorkspaceView.guards.File(view)).toBe(true)
    expect(view).toEqual(WorkspaceView.cases.File.make({ pageId }))
  })
})

describe("isSameWorkspaceView", () => {
  it("compares Directory views by folderId equality", () => {
    const folderA = FolderId.make("fld-a")
    const folderB = FolderId.make("fld-b")

    expect(isSameWorkspaceView(rootDirectoryView(), directoryView(null))).toBe(true)
    expect(isSameWorkspaceView(directoryView(folderA), directoryView(folderA))).toBe(true)
    expect(isSameWorkspaceView(directoryView(folderA), directoryView(folderB))).toBe(false)
  })

  it("compares File views by pageId equality and rejects cross-variant matches", () => {
    const pageA = PageId.make("page-a")
    const pageB = PageId.make("page-b")

    expect(isSameWorkspaceView(fileView(pageA), fileView(pageA))).toBe(true)
    expect(isSameWorkspaceView(fileView(pageA), fileView(pageB))).toBe(false)
    expect(isSameWorkspaceView(fileView(pageA), rootDirectoryView())).toBe(false)
  })
})
