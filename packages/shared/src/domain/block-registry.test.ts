import { describe, expect, it } from "@effect/vitest"
import { Option, Schema } from "effect"
import { ICONS } from "../icons/icon-paths.ts"
import { prosemirrorSchemaSpec } from "./prosemirror-spec.ts"
import {
  BLOCK_REGISTRY,
  BlockCategory,
  BlockRegistryId,
  TURN_INTO_BLOCK_IDS,
  filterBlockRegistry,
  getBlockDescriptor,
} from "./block-registry.ts"

describe("BlockRegistryId", () => {
  it("validates canonical block registry IDs and rejects unknown IDs", () => {
    const decode = Schema.decodeUnknownOption(BlockRegistryId)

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
})

describe("BLOCK_REGISTRY", () => {
  it("registers all 9 canonical editor blocks with valid ProseMirror nodeTypes and icons", () => {
    const schemaNodes = Object.keys(prosemirrorSchemaSpec.nodes)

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
    expect(BLOCK_REGISTRY.every((entry) => schemaNodes.includes(entry.nodeType))).toBe(true)
    expect(BLOCK_REGISTRY.every((entry) => entry.icon in ICONS)).toBe(true)
  })
})

describe("TURN_INTO_BLOCK_IDS", () => {
  it("includes only the 7 text-convertible block IDs in canonical order", () => {
    expect(TURN_INTO_BLOCK_IDS).toEqual([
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

  it("returns an empty list when no block matches the query", () => {
    expect(filterBlockRegistry("nonexistent-block-xyz")).toEqual([])
  })
})

describe("getBlockDescriptor", () => {
  it("returns canonical nodeType, defaultAttrs, and markdownTrigger for heading and code blocks", () => {
    const h1 = getBlockDescriptor("heading1")
    const code = getBlockDescriptor("code_block")
    const divider = getBlockDescriptor("horizontal_rule")

    expect({ nodeType: h1.nodeType, defaultAttrs: h1.defaultAttrs, trigger: h1.markdownTrigger }).toEqual({
      nodeType: "heading",
      defaultAttrs: { level: 1 },
      trigger: "# ",
    })
    expect({ nodeType: code.nodeType, defaultAttrs: code.defaultAttrs, trigger: code.markdownTrigger }).toEqual({
      nodeType: "code_block",
      defaultAttrs: { language: "TypeScript" },
      trigger: "```",
    })
    expect({ turnInto: divider.turnInto, category: divider.category, trigger: divider.markdownTrigger }).toEqual({
      turnInto: false,
      category: "structure",
      trigger: "---",
    })
  })
})
