import { describe, expect, it } from "@effect/vitest"
import { type BlockNode, FolderId, Page, PageId, TypespaceDoc, defaultFileKind } from "./document.ts"
import { exportPageToMarkdown } from "./export.ts"

function makePage(content: ReadonlyArray<BlockNode>, title = "Quiet Tools"): Page {
  return Page.make({
    id: PageId.make("page-export"),
    folderId: FolderId.make("fld-notes"),
    kind: defaultFileKind,
    title,
    doc: TypespaceDoc.make({
      type: "doc",
      content: [...content],
    }),
  })
}

describe("exportPageToMarkdown", () => {
  it("renders title and all supported block types in order", () => {
    const page = makePage([
      { type: "heading", attrs: { id: "h-1", level: 1 }, content: [{ type: "text", text: "Intro" }] },
      { type: "heading", attrs: { id: "h-2", level: 2 }, content: [{ type: "text", text: "Details" }] },
      { type: "paragraph", content: [{ type: "text", text: "Body paragraph." }] },
      { type: "blockquote", content: [{ type: "text", text: "Warm ink." }] },
      { type: "callout", content: [{ type: "text", text: "Validate at boundaries." }] },
      { type: "checklist_item", attrs: { checked: true }, content: [{ type: "text", text: "Done" }] },
      { type: "checklist_item", attrs: { checked: false }, content: [{ type: "text", text: "Todo" }] },
      { type: "code_block", attrs: { language: "ts" }, content: [{ type: "text", text: "const x = 1" }] },
      { type: "horizontal_rule" },
      {
        type: "image_block",
        attrs: { src: "https://example.com/photo.png", caption: "Desk", widthPct: 80 },
      },
    ])

    expect(exportPageToMarkdown(page)).toBe(
      [
        "# Quiet Tools",
        "# Intro",
        "## Details",
        "Body paragraph.",
        "> Warm ink.",
        "> **Note:** Validate at boundaries.",
        "- [x] Done",
        "- [ ] Todo",
        "```ts\nconst x = 1\n```",
        "---",
        "![Desk](https://example.com/photo.png)",
      ].join("\n\n"),
    )
  })

  it("renders all inline marks and preserves hard breaks cleanly", () => {
    const page = makePage([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "b", marks: [{ type: "bold" }] },
          { type: "text", text: " " },
          { type: "text", text: "i", marks: [{ type: "italic" }] },
          { type: "text", text: " " },
          { type: "text", text: "u", marks: [{ type: "underline" }] },
          { type: "text", text: " " },
          { type: "text", text: "s", marks: [{ type: "strike" }] },
          { type: "text", text: " " },
          { type: "text", text: "c", marks: [{ type: "code" }] },
          { type: "text", text: " " },
          { type: "text", text: "h", marks: [{ type: "highlight" }] },
          { type: "text", text: " " },
          { type: "text", text: "link", marks: [{ type: "link", attrs: { href: "https://typespace.dev" } }] },
          { type: "hard_break" },
          { type: "text", text: "next line" },
        ],
      },
    ])

    expect(exportPageToMarkdown(page)).toBe(
      "# Quiet Tools\n\n**b** *i* <u>u</u> ~~s~~ `c` ==h== [link](https://typespace.dev)  \nnext line",
    )
  })

  it("strips unsafe URL schemes from links and images", () => {
    const page = makePage(
      [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "js", marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }] },
            { type: "text", text: " " },
            { type: "text", text: "obf", marks: [{ type: "link", attrs: { href: "  JaVa\nScRiPt:alert(1)" } }] },
            { type: "text", text: " " },
            { type: "text", text: "vbs", marks: [{ type: "link", attrs: { href: "vbscript:msgbox(1)" } }] },
            { type: "text", text: " " },
            { type: "text", text: "data", marks: [{ type: "link", attrs: { href: "data:text/html,<script>" } }] },
            { type: "text", text: " " },
            { type: "text", text: "ftp", marks: [{ type: "link", attrs: { href: "ftp://example.com" } }] },
          ],
        },
        {
          type: "image_block",
          attrs: { src: "javascript:alert(3)", caption: "Bad img", widthPct: 100 },
        },
        {
          type: "image_block",
          attrs: { src: "data:image/svg+xml;base64,PHN2Zz4=", caption: "Svg img", widthPct: 100 },
        },
      ],
      "Safe",
    )

    expect(exportPageToMarkdown(page)).toBe(
      ["# Safe", "js obf vbs data ftp", "![Bad img]()", "![Svg img]()"].join("\n\n"),
    )
  })

  it("falls back to Untitled and preserves multi-line blockquote and callout prefixes", () => {
    const page = makePage(
      [
        {
          type: "blockquote",
          content: [{ type: "text", text: "Line 1" }, { type: "hard_break" }, { type: "text", text: "Line 2" }],
        },
        {
          type: "callout",
          content: [{ type: "text", text: "Tip 1" }, { type: "hard_break" }, { type: "text", text: "Tip 2" }],
        },
      ],
      "   ",
    )

    expect(exportPageToMarkdown(page)).toBe(
      ["# Untitled", "> Line 1\n> Line 2", "> **Note:** Tip 1\n> Tip 2"].join("\n\n"),
    )
  })
})
