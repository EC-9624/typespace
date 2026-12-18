import { describe, expect, it } from "@effect/vitest"
import { Option, Schema } from "effect"
import { ICONS } from "../icons.ts"
import { BlockNode } from "./document.ts"
import {
  BLOCK_REGISTRY,
  BlockCategory,
  BlockKind,
  TURN_INTO_BLOCKS,
  filterBlockRegistry,
  getBlockDescriptor,
} from "./blocks.ts"

describe("BlockKind", () => {
  it("validates canonical block kinds and rejects unknown IDs", () => {
    const decode = Schema.decodeUnknownOption(BlockKind)

    expect(Option.getOrNull(decode("heading1"))).toBe("heading1")
    expect(Option.getOrNull(decode("image_block"))).toBe("image_block")
    expect(Option.isNone(decode("table"))).toBe(true)
  })
})

describe("BlockCategory", () => {
  it("accepts text, structure, and media categories", () => {
    const decode = Schema.decodeUnknownOption(BlockCategory)

    expect(Option.getOrNull(decode("text"))).toBe("text")
    expect(Option.getOrNull(decode("structure"))).toBe("structure")
    expect(Option.getOrNull(decode("media"))).toBe("media")
  })

  it("rejects unknown block categories", () => {
    const decode = Schema.decodeUnknownOption(BlockCategory)

    expect(Option.isNone(decode("embed"))).toBe(true)
    expect(Option.isNone(decode(""))).toBe(true)
  })
})

describe("BLOCK_REGISTRY", () => {
  it("registers all 9 canonical editor blocks with valid BlockNode types and icons", () => {
    const validBlockTypes: ReadonlyArray<string> = BlockNode.fields.type.literals

    expect(BLOCK_REGISTRY.map((entry) => entry.id)).toEqual([
      "paragraph",
      "heading1",
      "heading2",
      "checklist_item",
      "callout",
      "blockquote",
      "code_block",
      "horizontal_rule",
      "image_block",
    ])
    expect(BLOCK_REGISTRY.every((entry) => validBlockTypes.includes(entry.nodeType))).toBe(true)
    expect(BLOCK_REGISTRY.every((entry) => entry.icon in ICONS)).toBe(true)
  })
})

describe("TURN_INTO_BLOCKS", () => {
  it("includes only the 7 text-convertible block descriptors in canonical order", () => {
    expect(TURN_INTO_BLOCKS.map((entry) => entry.id)).toEqual([
      "paragraph",
      "heading1",
      "heading2",
      "checklist_item",
      "callout",
      "blockquote",
      "code_block",
    ])
  })
})

describe("filterBlockRegistry", () => {
  it("returns the full registry for empty or whitespace queries", () => {
    expect(filterBlockRegistry("")).toEqual(BLOCK_REGISTRY)
    expect(filterBlockRegistry("   ")).toEqual(BLOCK_REGISTRY)
  })

  it("matches case-insensitively across labels, shortLabels, descriptions, IDs, and keywords", () => {
    expect(filterBlockRegistry("TODO").map((entry) => entry.id)).toEqual(["checklist_item"])
    expect(filterBlockRegistry("blockquote").map((entry) => entry.id)).toEqual(["blockquote"])
    expect(filterBlockRegistry("photo").map((entry) => entry.id)).toEqual(["image_block"])
  })

  it("matches shortcut hints like img and descriptions across registry entries", () => {
    expect(filterBlockRegistry("img").map((entry) => entry.id)).toEqual(["image_block"])
    expect(filterBlockRegistry("editorial").map((entry) => entry.id)).toEqual(["callout"])
    expect(filterBlockRegistry("Pull Quote").map((entry) => entry.id)).toEqual(["blockquote"])
  })

  it("returns an empty list when no block matches the query", () => {
    expect(filterBlockRegistry("nonexistent-block-xyz")).toEqual([])
  })
})

describe("getBlockDescriptor", () => {
  it("returns canonical nodeType, defaultAttrs, and metadata for heading, code, and divider blocks", () => {
    const h1 = getBlockDescriptor("heading1")
    const code = getBlockDescriptor("code_block")
    const divider = getBlockDescriptor("horizontal_rule")

    expect({ nodeType: h1.nodeType, defaultAttrs: h1.defaultAttrs }).toEqual({
      nodeType: "heading",
      defaultAttrs: { level: 1 },
    })
    expect({ nodeType: code.nodeType, defaultAttrs: code.defaultAttrs }).toEqual({
      nodeType: "code_block",
      defaultAttrs: { language: "TypeScript" },
    })
    expect({ turnInto: divider.turnInto, category: divider.category }).toEqual({
      turnInto: false,
      category: "structure",
    })
  })
})
