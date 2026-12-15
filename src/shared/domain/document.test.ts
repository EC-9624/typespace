import { describe, expect, it } from "@effect/vitest"
import { Option, Schema } from "effect"
import {
  type BlockNode,
  DirectoryLayout,
  FileKind,
  FolderId,
  PageId,
  TypespaceDoc,
  WorkspaceView,
  defaultEmptyDoc,
  defaultFileKind,
  directoryView,
  displayPageTitle,
  extractPlainText,
  fileView,
  formatPlainTextSnippet,
  isSameWorkspaceView,
  rootDirectoryView,
  seedFolders,
  seedPages,
} from "./document.ts"

function makeDoc(content: ReadonlyArray<BlockNode>): TypespaceDoc {
  return TypespaceDoc.make({
    type: "doc",
    content: [...content],
  })
}

describe("FileKind", () => {
  it("validates note and rejects unsupported kinds", () => {
    const decode = Schema.decodeUnknownOption(FileKind)

    expect(Option.getOrNull(decode("note"))).toBe("note")
    expect(Option.isNone(decode("canvas"))).toBe(true)
    expect(defaultFileKind).toBe("note")
  })
})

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

describe("defaultEmptyDoc", () => {
  it("creates a document with a single empty paragraph", () => {
    const doc = defaultEmptyDoc()

    expect(doc.type).toBe("doc")
    expect(doc.content).toEqual([{ type: "paragraph" }])
  })
})

describe("extractPlainText", () => {
  it("extracts inline prose and image captions while skipping dividers", () => {
    const doc = makeDoc([
      { type: "paragraph", content: [{ type: "text", text: "First line." }] },
      { type: "horizontal_rule" },
      { type: "image_block", attrs: { src: "https://example.com/a.png", caption: "Warm paper" } },
    ])

    expect(extractPlainText(doc)).toBe("First line.\nWarm paper")
  })

  it("handles hard_break leaves inside headings and callouts", () => {
    const doc = makeDoc([
      {
        type: "heading",
        attrs: { id: "h-1", level: 1 },
        content: [{ type: "text", text: "Multi" }, { type: "hard_break" }, { type: "text", text: "Line" }],
      },
      {
        type: "callout",
        content: [{ type: "text", text: "Note A" }, { type: "hard_break" }, { type: "text", text: "Note B" }],
      },
    ])

    expect(extractPlainText(doc)).toBe("Multi\nLine\nNote A\nNote B")
  })
})

describe("displayPageTitle", () => {
  it("returns trimmed titles and falls back to Untitled for blank strings", () => {
    expect(displayPageTitle("  Architecture Notes  ")).toBe("Architecture Notes")
    expect(displayPageTitle("   ")).toBe("Untitled")
    expect(displayPageTitle("")).toBe("Untitled")
  })
})

describe("formatPlainTextSnippet", () => {
  it("collapses whitespace and truncates long text with an ellipsis", () => {
    expect(formatPlainTextSnippet("  hello\n\tworld  ", 20)).toBe("hello world")
    expect(formatPlainTextSnippet("abcdefghij", 6)).toBe("abcde…")
    expect(formatPlainTextSnippet("   ", 10)).toBe("")
  })
})

describe("seedFolders", () => {
  it("provides initial workspace folders with canonical IDs", () => {
    expect(seedFolders.map((folder) => folder.id)).toEqual(["fld-notes", "fld-projects"])
    expect(seedFolders.every((folder) => folder.isOpen)).toBe(true)
  })
})

describe("seedPages", () => {
  it("provides valid initial memo pages linked to folders or root", () => {
    expect(seedPages.length).toBeGreaterThanOrEqual(3)
    expect(seedPages.every((page) => page.title.length > 0)).toBe(true)
    expect(seedPages.some((page) => page.folderId === null)).toBe(true)
  })
})
