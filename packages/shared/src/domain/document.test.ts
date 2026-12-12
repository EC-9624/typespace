import { describe, expect, it } from "@effect/vitest"
import {
  type BlockNode,
  TypespaceDoc,
  defaultEmptyDoc,
  extractPlainText,
  seedFolders,
  seedPages,
} from "./document.ts"

function makeDoc(content: ReadonlyArray<BlockNode>): TypespaceDoc {
  return TypespaceDoc.make({
    type: "doc",
    content: [...content],
  })
}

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

describe("seedFolders", () => {
  it("provides initial workspace folders with canonical cross-client IDs", () => {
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
