import { describe, expect, it } from "@effect/vitest"
import { Option } from "effect"
import {
  type BlockNode,
  FolderId,
  Page,
  PageId,
  TypespaceDoc,
  defaultFileKind,
  seedPages,
} from "./document.ts"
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
      { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Intro" }] },
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Details" }] },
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

  it("sanitizes newlines in titles and escapes Markdown link destinations and labels", () => {
    const page = makePage(
      [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "read [docs]",
              marks: [
                {
                  type: "link",
                  attrs: { href: "https://en.wikipedia.org/wiki/Effect_(TypeScript)" },
                },
              ],
            },
            { type: "text", text: " " },
            {
              type: "text",
              text: "inject",
              marks: [
                {
                  type: "link",
                  attrs: { href: "https://example.com/a)[click](javascript:alert(1)" },
                },
              ],
            },
            { type: "text", text: " " },
            {
              type: "text",
              text: "broken",
              marks: [
                {
                  type: "link",
                  attrs: { href: "https://example.com)[click](javascript:alert(1)" },
                },
              ],
            },
          ],
        },
        {
          type: "image_block",
          attrs: { src: "https://example.com/img (1).png", caption: "Desk [1]", widthPct: 100 },
        },
        {
          type: "image_block",
          attrs: { src: "https://example.com/empty.png", caption: "   ", widthPct: 100 },
        },
      ],
      "Line 1\nLine 2",
    )

    expect(exportPageToMarkdown(page)).toBe(
      [
        "# Line 1 Line 2",
        "[read \\[docs\\]](https://en.wikipedia.org/wiki/Effect_%28TypeScript%29) [inject](https://example.com/a%29[click]%28javascript:alert%281%29) broken",
        "![Desk \\[1\\]](https://example.com/img%20%281%29.png)",
        "![Image](https://example.com/empty.png)",
      ].join("\n\n"),
    )
  })

  it("nests code innermost, emphasis middle, and link outermost regardless of mark order", () => {
    const page = makePage([
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "foo",
            marks: [{ type: "bold" }, { type: "code" }],
          },
          { type: "text", text: " " },
          {
            type: "text",
            text: "arr[0]",
            marks: [
              { type: "link", attrs: { href: "https://typespace.dev" } },
              { type: "italic" },
              { type: "code" },
            ],
          },
        ],
      },
    ])

    expect(exportPageToMarkdown(page)).toBe(
      "# Quiet Tools\n\n**`foo`** [*`arr[0]`*](https://typespace.dev)",
    )
  })

  it("uses CommonMark dynamic backtick fences and preserves blank lines inside code blocks", () => {
    const page = makePage([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "`a`", marks: [{ type: "code" }] },
          { type: "text", text: " " },
          { type: "text", text: " padded ", marks: [{ type: "code" }] },
        ],
      },
      {
        type: "code_block",
        attrs: { language: "md\nInjected`" },
        content: [{ type: "text", text: "```ts\nconst a = 1\n\n\nconst b = 2\n```" }],
      },
    ])

    expect(exportPageToMarkdown(page)).toBe(
      [
        "# Quiet Tools",
        "`` `a` `` `  padded  `",
        "````mdInjected\n```ts\nconst a = 1\n\n\nconst b = 2\n```\n````",
      ].join("\n\n"),
    )
  })

  it("handles hard breaks inside headings and checklist items cleanly", () => {
    const page = makePage([
      {
        type: "heading",
        attrs: { level: 2 },
        content: [
          { type: "text", text: "First" },
          { type: "hard_break" },
          { type: "text", text: "Second" },
        ],
      },
      {
        type: "checklist_item",
        attrs: { checked: false },
        content: [
          { type: "text", text: "Line 1" },
          { type: "hard_break" },
          { type: "text", text: "Line 2" },
        ],
      },
    ])

    expect(exportPageToMarkdown(page)).toBe(
      ["# Quiet Tools", "## First Second", "- [ ] Line 1  \n  Line 2"].join("\n\n"),
    )
  })

  it("exports seedPages[0] triple-backtick inline code as valid CommonMark", () => {
    const markdown = exportPageToMarkdown(Option.getOrThrow(Option.fromNullishOr(seedPages[0])))

    expect(markdown).toContain("```` ``` ````")
    expect(markdown).not.toContain("`````")
  })
})
