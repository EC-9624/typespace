import { describe, expect, it } from "@effect/vitest"
import { Option, Schema } from "effect"
import {
  BlockNode,
  DirectoryLayout,
  FileKind,
  Folder,
  FolderId,
  Page,
  PageId,
  Theme,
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

describe("Theme", () => {
  it("accepts light and dark themes and rejects unsupported values", () => {
    const decode = Schema.decodeUnknownOption(Theme)

    expect(Option.getOrNull(decode("light"))).toBe("light")
    expect(Option.getOrNull(decode("dark"))).toBe("dark")
    expect(Option.isNone(decode("sepia"))).toBe(true)
  })
})

describe("BlockNode", () => {
  it("rejects empty text leaves and invalid heading levels", () => {
    const decode = Schema.decodeUnknownOption(BlockNode)

    expect(Option.isNone(decode({ type: "paragraph", content: [{ type: "text", text: "" }] }))).toBe(
      true,
    )
    expect(Option.isNone(decode({ type: "heading", attrs: { level: 3 } }))).toBe(true)
    expect(Option.isSome(decode({ type: "heading", attrs: { level: 2 } }))).toBe(true)
  })
})

describe("TypespaceDoc", () => {
  it("requires at least one block and rejects empty content arrays", () => {
    const decode = Schema.decodeUnknownOption(TypespaceDoc)

    expect(Option.isNone(decode({ type: "doc", content: [] }))).toBe(true)
    expect(Option.isSome(decode({ type: "doc", content: [{ type: "paragraph" }] }))).toBe(true)
  })
})

describe("Folder", () => {
  it("rejects empty or whitespace-only folder names", () => {
    const decode = Schema.decodeUnknownOption(Folder)

    expect(
      Option.isNone(decode({ id: "fld-1", parentId: null, name: "   ", isOpen: true })),
    ).toBe(true)
    expect(Option.isNone(decode({ id: "fld-1", parentId: null, name: "", isOpen: true }))).toBe(
      true,
    )
    expect(
      Option.isSome(decode({ id: "fld-1", parentId: null, name: "Notes", isOpen: true })),
    ).toBe(true)
  })
})

describe("Page", () => {
  it("decodes valid pages and rejects pages with empty doc content", () => {
    const decode = Schema.decodeUnknownOption(Page)

    expect(
      Option.isSome(
        decode({
          id: "page-1",
          folderId: null,
          kind: "note",
          title: "Memo",
          doc: { type: "doc", content: [{ type: "paragraph" }] },
        }),
      ),
    ).toBe(true)
    expect(
      Option.isNone(
        decode({
          id: "page-1",
          folderId: null,
          kind: "note",
          title: "Memo",
          doc: { type: "doc", content: [] },
        }),
      ),
    ).toBe(true)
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
        attrs: { level: 1 },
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

  it("returns empty string when maxLength is zero or negative", () => {
    expect(formatPlainTextSnippet("hello world", 0)).toBe("")
    expect(formatPlainTextSnippet("hello world", -4)).toBe("")
    expect(formatPlainTextSnippet("hello world", 1)).toBe("…")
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

  it("maintains referential integrity with seedFolders and decodes through Page schema", () => {
    const folderIds = new Set(seedFolders.map((folder) => folder.id))
    const decodePage = Schema.decodeUnknownOption(Page)

    expect(
      seedPages.every((page) => page.folderId === null || folderIds.has(page.folderId)),
    ).toBe(true)
    expect(seedPages.every((page) => Option.isSome(decodePage(page)))).toBe(true)
  })
})
