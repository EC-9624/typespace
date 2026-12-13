import { Schema } from "effect"
import type { IconName } from "../icons/icon-paths.ts"
import type { BlockNode } from "./document.ts"

export const BlockRegistryId = Schema.Literals([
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

export type BlockRegistryId = typeof BlockRegistryId.Type

export const BlockCategory = Schema.Literals(["text", "structure", "media"])

export type BlockCategory = typeof BlockCategory.Type

export interface BlockDescriptor {
  readonly id: BlockRegistryId
  readonly nodeType: BlockNode["type"]
  readonly defaultAttrs?: NonNullable<BlockNode["attrs"]>
  readonly label: string
  readonly shortLabel: string
  readonly description: string
  readonly icon: IconName
  readonly keywords: ReadonlyArray<string>
  readonly shortcutHint?: string
  readonly category: BlockCategory
  readonly turnInto: boolean
  readonly markdownTrigger?: string
}

const BLOCK_DESCRIPTORS: Record<BlockRegistryId, BlockDescriptor> = {
  paragraph: {
    id: "paragraph",
    nodeType: "paragraph",
    label: "Text",
    shortLabel: "Paragraph",
    description: "Plain body paragraph",
    icon: "paragraph",
    keywords: ["paragraph", "text", "prose", "body", "normal", "p"],
    shortcutHint: "P",
    category: "text",
    turnInto: true,
  },
  heading1: {
    id: "heading1",
    nodeType: "heading",
    defaultAttrs: { level: 1 },
    label: "Heading 1",
    shortLabel: "Heading 1",
    description: "Major section title",
    icon: "heading1",
    keywords: ["h1", "heading", "title", "section", "#"],
    shortcutHint: "#",
    category: "text",
    turnInto: true,
    markdownTrigger: "# ",
  },
  heading2: {
    id: "heading2",
    nodeType: "heading",
    defaultAttrs: { level: 2 },
    label: "Heading 2",
    shortLabel: "Heading 2",
    description: "Subsection heading",
    icon: "heading2",
    keywords: ["h2", "subheading", "subtitle", "section", "##"],
    shortcutHint: "##",
    category: "text",
    turnInto: true,
    markdownTrigger: "## ",
  },
  checklist_item: {
    id: "checklist_item",
    nodeType: "checklist_item",
    defaultAttrs: { checked: false },
    label: "Checklist",
    shortLabel: "Checklist",
    description: "Interactive task item",
    icon: "checklist",
    keywords: ["checklist", "todo", "task", "checkbox", "list", "[]"],
    shortcutHint: "[]",
    category: "structure",
    turnInto: true,
    markdownTrigger: "[] ",
  },
  callout: {
    id: "callout",
    nodeType: "callout",
    label: "Callout",
    shortLabel: "Callout",
    description: "Highlighted editorial note",
    icon: "callout",
    keywords: ["callout", "note", "aside", "info", "tip", "box"],
    shortcutHint: "Note",
    category: "text",
    turnInto: true,
  },
  blockquote: {
    id: "blockquote",
    nodeType: "blockquote",
    label: "Pull Quote",
    shortLabel: "Quote",
    description: "Left-accented quote",
    icon: "blockquote",
    keywords: ["quote", "blockquote", "pullquote", ">"],
    shortcutHint: ">",
    category: "text",
    turnInto: true,
    markdownTrigger: "> ",
  },
  code_block: {
    id: "code_block",
    nodeType: "code_block",
    defaultAttrs: { language: "TypeScript" },
    label: "Code Block",
    shortLabel: "Code Block",
    description: "Monospace code snippet",
    icon: "code",
    keywords: ["code", "snippet", "pre", "typescript", "```"],
    shortcutHint: "```",
    category: "structure",
    turnInto: true,
    markdownTrigger: "```",
  },
  horizontal_rule: {
    id: "horizontal_rule",
    nodeType: "horizontal_rule",
    label: "Divider",
    shortLabel: "Divider",
    description: "Subtle section rule",
    icon: "divider",
    keywords: ["divider", "hr", "line", "separator", "rule", "---"],
    shortcutHint: "---",
    category: "structure",
    turnInto: false,
    markdownTrigger: "---",
  },
  image_block: {
    id: "image_block",
    nodeType: "image_block",
    defaultAttrs: { src: "", caption: "", widthPct: 100 },
    label: "Image",
    shortLabel: "Image",
    description: "Resizable visual frame",
    icon: "image",
    keywords: ["image", "photo", "picture", "screenshot", "media", "figure"],
    shortcutHint: "Img",
    category: "media",
    turnInto: false,
  },
}

export const BLOCK_REGISTRY: ReadonlyArray<BlockDescriptor> = [
  BLOCK_DESCRIPTORS.paragraph,
  BLOCK_DESCRIPTORS.heading1,
  BLOCK_DESCRIPTORS.heading2,
  BLOCK_DESCRIPTORS.checklist_item,
  BLOCK_DESCRIPTORS.callout,
  BLOCK_DESCRIPTORS.blockquote,
  BLOCK_DESCRIPTORS.code_block,
  BLOCK_DESCRIPTORS.horizontal_rule,
  BLOCK_DESCRIPTORS.image_block,
]

export const TURN_INTO_BLOCK_IDS: ReadonlyArray<BlockRegistryId> = BLOCK_REGISTRY.flatMap(
  (entry) => (entry.turnInto ? [entry.id] : []),
)

export function filterBlockRegistry(query: string): ReadonlyArray<BlockDescriptor> {
  const normalized = query.trim().toLowerCase()

  if (normalized.length === 0) return BLOCK_REGISTRY

  return BLOCK_REGISTRY.filter(
    (entry) =>
      entry.label.toLowerCase().includes(normalized) ||
      entry.shortLabel.toLowerCase().includes(normalized) ||
      entry.description.toLowerCase().includes(normalized) ||
      entry.id.toLowerCase().includes(normalized) ||
      entry.keywords.some((keyword) => keyword.toLowerCase().includes(normalized)),
  )
}

export function getBlockDescriptor(id: BlockRegistryId): BlockDescriptor {
  return BLOCK_DESCRIPTORS[id]
}
