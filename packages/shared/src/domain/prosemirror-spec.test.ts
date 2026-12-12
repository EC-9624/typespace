import { describe, expect, it } from "@effect/vitest"
import { prosemirrorSchemaSpec } from "./prosemirror-spec.ts"

describe("prosemirrorSchemaSpec", () => {
  it("defines the canonical block, inline, and root node types", () => {
    expect(Object.keys(prosemirrorSchemaSpec.nodes)).toEqual([
      "doc",
      "paragraph",
      "heading",
      "blockquote",
      "callout",
      "checklist_item",
      "code_block",
      "horizontal_rule",
      "image_block",
      "hard_break",
      "text",
    ])
  })

  it("defines all canonical inline mark types and attribute defaults", () => {
    expect(Object.keys(prosemirrorSchemaSpec.marks)).toEqual([
      "bold",
      "italic",
      "underline",
      "strike",
      "code",
      "highlight",
      "link",
    ])
    expect(prosemirrorSchemaSpec.marks.link.attrs.href.default).toBe("")
    expect(prosemirrorSchemaSpec.nodes.image_block.attrs.widthPct.default).toBe(100)
  })
})
