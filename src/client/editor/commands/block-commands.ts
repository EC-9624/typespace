import { Match, Predicate, Schema } from "effect"

import { Fragment, Node, NodeType } from "prosemirror-model"

import { EditorState, NodeSelection, Selection, TextSelection } from "prosemirror-state"

import { proseMirrorSchema } from "../schema.ts"

import { clampImageWidth } from "./media-commands.ts"

export const BlockKind = Schema.Literals([
  "paragraph",
  "heading1",
  "heading2",
  "blockquote",
  "callout",
  "checklist_item",
  "code_block",
  "horizontal_rule",
  "image_block",
])

export type BlockKind = typeof BlockKind.Type

const InsertBlockOptions = Schema.Struct({
  kind: BlockKind,
  afterBlockIndex: Schema.optionalKey(Schema.Finite),
  id: Schema.optionalKey(Schema.String),
  src: Schema.optionalKey(Schema.String),
  caption: Schema.optionalKey(Schema.String),
  widthPct: Schema.optionalKey(Schema.Finite),
  language: Schema.optionalKey(Schema.String),
  checked: Schema.optionalKey(Schema.Boolean),
})

export interface InsertBlockOptions extends Schema.Schema.Type<typeof InsertBlockOptions> {}

export interface SlashQueryRange {
  readonly query: string
  readonly from: number
  readonly to: number
  readonly blockIndex: number
}

interface BlockSpecTarget {
  readonly type: NodeType
  readonly attrs: Readonly<Record<string, string | number | boolean>> | null
}

const SLASH_TRIGGER_PATTERN = /(?:^|\s)(\/[^\s/]*)$/

export function blockKindFromNode(node: Node): BlockKind {
  return Match.value(node.type.name).pipe(
    Match.when("heading", () => (node.attrs.level === 2 ? "heading2" : "heading1")),
    Match.when("blockquote", () => "blockquote" as const),
    Match.when("callout", () => "callout" as const),
    Match.when("checklist_item", () => "checklist_item" as const),
    Match.when("code_block", () => "code_block" as const),
    Match.when("horizontal_rule", () => "horizontal_rule" as const),
    Match.when("image_block", () => "image_block" as const),
    Match.orElse(() => "paragraph" as const),
  )
}

export function nextHeadingId(doc: Node): string {
  const used = new Set<string>()

  doc.content.content.forEach((child) => {
    if (child.type.name === "heading" && Predicate.isString(child.attrs.id) && child.attrs.id.length > 0) {
      used.add(child.attrs.id)
    }
  })

  const findAvailable = (counter: number): string => {
    const candidate = `h-${counter}`

    if (!used.has(candidate)) return candidate

    return findAvailable(counter + 1)
  }

  return findAvailable(1)
}

export function detectSlashQueryRange(state: EditorState): SlashQueryRange | null {
  if (!state.selection.empty) return null

  if (!(state.selection instanceof TextSelection)) return null

  const $cursor = state.selection.$cursor

  if ($cursor === null) return null

  if ($cursor.parent.type.spec.code) return null

  const textBefore = $cursor.parent.textBetween(0, $cursor.parentOffset, undefined, "\ufffc")
  const match = SLASH_TRIGGER_PATTERN.exec(textBefore)

  if (!match) return null

  const token = match[1]

  if (token === undefined) return null

  return {
    query: token.slice(1),
    from: $cursor.pos - token.length,
    to: $cursor.pos,
    blockIndex: $cursor.depth > 0 ? $cursor.index(0) : 0,
  }
}

export function setBlockType(state: EditorState, kind: BlockKind, blockIndex?: number): EditorState | null {
  if (blockIndex !== undefined) {
    const entry = topLevelBlockAt(state.doc, blockIndex)

    if (!entry) return null

    const spec = resolveBlockSpec(kind, entry.node, state.doc)

    if (spec.type.isTextblock) {
      if (entry.node.isTextblock) {
        if (entry.node.hasMarkup(spec.type, spec.attrs)) return null

        const tr = state.tr
          .setBlockType(entry.pos + 1, entry.pos + entry.node.nodeSize - 1, spec.type, spec.attrs)
          .scrollIntoView()

        return state.apply(tr)
      }

      const replacement = spec.type.createAndFill(spec.attrs)

      if (!replacement) return null

      const tr = state.tr.replaceWith(entry.pos, entry.pos + entry.node.nodeSize, replacement)
      tr.setSelection(TextSelection.create(tr.doc, entry.pos + 1))

      return state.apply(tr.scrollIntoView())
    }

    const replacement = spec.type.createAndFill(spec.attrs)

    if (!replacement) return null

    const tr = state.tr.replaceWith(entry.pos, entry.pos + entry.node.nodeSize, replacement)
    tr.setSelection(NodeSelection.create(tr.doc, entry.pos))

    return state.apply(tr.scrollIntoView())
  }

  if (state.selection instanceof NodeSelection) {
    return setBlockType(state, kind, activeBlockIndexForSelection(state))
  }

  const indices = topLevelIndicesInRange(state.doc, state.selection.from, state.selection.to)

  if (indices.length === 0) return null

  const probeSpec = resolveBlockSpec(kind, null, state.doc)

  if (!probeSpec.type.isTextblock) {
    const firstIndex = indices[0]

    if (firstIndex === undefined) return null

    return setBlockType(state, kind, firstIndex)
  }

  const tr = state.tr
  const changedFlags: Array<boolean> = []

  indices.forEach((index) => {
    const entry = topLevelBlockAt(tr.doc, index)

    if (!entry || !entry.node.isTextblock) return

    const spec = resolveBlockSpec(kind, entry.node, tr.doc)

    if (entry.node.hasMarkup(spec.type, spec.attrs)) return

    tr.setBlockType(entry.pos + 1, entry.pos + entry.node.nodeSize - 1, spec.type, spec.attrs)
    changedFlags.push(true)
  })

  if (changedFlags.length === 0) return null

  return state.apply(tr.scrollIntoView())
}

export function insertBlock(state: EditorState, options: InsertBlockOptions): EditorState | null {
  const newNode = createBlockNode(options, state.doc)

  if (!newNode) return null

  if (options.afterBlockIndex !== undefined) {
    const insertPos =
      options.afterBlockIndex === -1
        ? 0
        : (() => {
            const entry = topLevelBlockAt(state.doc, options.afterBlockIndex)

            return entry ? entry.pos + entry.node.nodeSize : null
          })()

    if (insertPos === null) return null

    const tr = state.tr.insert(insertPos, newNode)

    const selection = newNode.isTextblock
      ? TextSelection.create(tr.doc, insertPos + 1)
      : NodeSelection.create(tr.doc, insertPos)

    return state.apply(tr.setSelection(selection).scrollIntoView())
  }

  const activeIndex = activeBlockIndexForSelection(state)
  const entry = topLevelBlockAt(state.doc, activeIndex)

  if (!entry) return null

  if (entry.node.type.name === "paragraph" && entry.node.content.size === 0) {
    const tr = state.tr.replaceWith(entry.pos, entry.pos + entry.node.nodeSize, newNode)

    const selection = newNode.isTextblock
      ? TextSelection.create(tr.doc, entry.pos + 1)
      : NodeSelection.create(tr.doc, entry.pos)

    return state.apply(tr.setSelection(selection).scrollIntoView())
  }

  const insertPos = entry.pos + entry.node.nodeSize
  const tr = state.tr.insert(insertPos, newNode)

  const selection = newNode.isTextblock
    ? TextSelection.create(tr.doc, insertPos + 1)
    : NodeSelection.create(tr.doc, insertPos)

  return state.apply(tr.setSelection(selection).scrollIntoView())
}

export function applySlashItem(
  state: EditorState,
  kind: BlockKind,
  range?: { readonly from: number; readonly to: number },
): EditorState | null {
  const slashRange = range ?? detectSlashQueryRange(state)
  const tr = state.tr

  if (slashRange !== null) {
    if (slashRange.from < 0 || slashRange.to > state.doc.content.size || slashRange.from > slashRange.to) {
      return null
    }

    tr.delete(slashRange.from, slashRange.to)
  }

  const $pos = tr.selection.$from
  const blockIndex = $pos.depth > 0 ? $pos.index(0) : 0
  const entry = topLevelBlockAt(tr.doc, blockIndex)

  if (!entry) return null

  const spec = resolveBlockSpec(kind, entry.node, tr.doc)

  if (spec.type.isTextblock) {
    if (entry.node.isTextblock) {
      if (!entry.node.hasMarkup(spec.type, spec.attrs)) {
        tr.setBlockType(entry.pos + 1, entry.pos + entry.node.nodeSize - 1, spec.type, spec.attrs)
      }

      return state.apply(tr.scrollIntoView())
    }

    const created = spec.type.createAndFill(spec.attrs)

    if (!created) return null

    tr.replaceWith(entry.pos, entry.pos + entry.node.nodeSize, created)
    tr.setSelection(TextSelection.create(tr.doc, entry.pos + 1))

    return state.apply(tr.scrollIntoView())
  }

  const created = spec.type.createAndFill(spec.attrs)

  if (!created) return null

  const isLastBlock = blockIndex === tr.doc.childCount - 1
  const trailing = isLastBlock ? proseMirrorSchema.nodes.paragraph.createAndFill() : null
  const replacementNodes = trailing !== null ? [created, trailing] : [created]

  if (entry.node.isTextblock && entry.node.content.size === 0) {
    tr.replaceWith(entry.pos, entry.pos + entry.node.nodeSize, replacementNodes)

    const nextSelection =
      trailing !== null
        ? TextSelection.create(tr.doc, entry.pos + created.nodeSize + 1)
        : Selection.near(tr.doc.resolve(entry.pos + created.nodeSize), 1)

    tr.setSelection(nextSelection)

    return state.apply(tr.scrollIntoView())
  }

  const insertPos = entry.pos + entry.node.nodeSize
  tr.insert(insertPos, replacementNodes)

  const nextSelection =
    trailing !== null
      ? TextSelection.create(tr.doc, insertPos + created.nodeSize + 1)
      : Selection.near(tr.doc.resolve(insertPos + created.nodeSize), 1)

  tr.setSelection(nextSelection)

  return state.apply(tr.scrollIntoView())
}

export function moveTopLevelBlock(
  state: EditorState,
  blockIndex: number,
  direction: "up" | "down",
): EditorState | null {
  return reorderTopLevelBlock(
    state,
    blockIndex,
    direction === "up" ? blockIndex - 1 : blockIndex + 1,
  )
}

export function reorderTopLevelBlock(
  state: EditorState,
  fromIndex: number,
  toIndex: number,
): EditorState | null {
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    fromIndex >= state.doc.childCount ||
    toIndex < 0 ||
    toIndex >= state.doc.childCount ||
    fromIndex === toIndex
  ) {
    return null
  }

  const lowIndex = Math.min(fromIndex, toIndex)
  const highIndex = Math.max(fromIndex, toIndex)
  const lowEntry = topLevelBlockAt(state.doc, lowIndex)
  const highEntry = topLevelBlockAt(state.doc, highIndex)

  if (!lowEntry || !highEntry) return null

  const spanNodes = Array.from(
    { length: highIndex - lowIndex + 1 },
    (_, offset) => state.doc.child(lowIndex + offset),
  )

  const movedNode = spanNodes[fromIndex - lowIndex]

  if (!movedNode) return null

  const withoutMoved = spanNodes.filter((_, idx) => idx !== fromIndex - lowIndex)
  const insertOffset = toIndex - lowIndex

  const reordered = [
    ...withoutMoved.slice(0, insertOffset),
    movedNode,
    ...withoutMoved.slice(insertOffset),
  ]

  const tr = state.tr.replaceWith(
    lowEntry.pos,
    highEntry.pos + highEntry.node.nodeSize,
    Fragment.from(reordered),
  )

  const movedEntry = topLevelBlockAt(tr.doc, toIndex)

  if (!movedEntry) return state.apply(tr.scrollIntoView())

  const nextSelection = movedEntry.node.isTextblock
    ? TextSelection.create(tr.doc, movedEntry.pos + 1)
    : NodeSelection.create(tr.doc, movedEntry.pos)

  return state.apply(tr.setSelection(nextSelection).scrollIntoView())
}

export function duplicateTopLevelBlock(state: EditorState, blockIndex: number): EditorState | null {
  const entry = topLevelBlockAt(state.doc, blockIndex)

  if (!entry) return null

  const duplicateNode =
    entry.node.type.name === "heading"
      ? proseMirrorSchema.nodes.heading.create(
          {
            ...entry.node.attrs,
            id: nextHeadingId(state.doc),
          },
          entry.node.content,
          entry.node.marks,
        )
      : entry.node.copy(entry.node.content)

  const insertPos = entry.pos + entry.node.nodeSize
  const tr = state.tr.insert(insertPos, duplicateNode)

  const nextSelection = duplicateNode.isTextblock
    ? TextSelection.create(tr.doc, insertPos + 1)
    : NodeSelection.create(tr.doc, insertPos)

  return state.apply(tr.setSelection(nextSelection).scrollIntoView())
}

export function deleteTopLevelBlock(state: EditorState, blockIndex: number): EditorState | null {
  const entry = topLevelBlockAt(state.doc, blockIndex)

  if (!entry) return null

  if (state.doc.childCount === 1) {
    const emptyParagraph = proseMirrorSchema.nodes.paragraph.createAndFill()

    if (!emptyParagraph) return null

    const tr = state.tr.replaceWith(0, state.doc.content.size, emptyParagraph)
    tr.setSelection(TextSelection.create(tr.doc, 1))

    return state.apply(tr.scrollIntoView())
  }

  const tr = state.tr.delete(entry.pos, entry.pos + entry.node.nodeSize)
  const fallbackPos = Math.min(entry.pos, Math.max(0, tr.doc.content.size - 1))
  tr.setSelection(Selection.near(tr.doc.resolve(fallbackPos)))

  return state.apply(tr.scrollIntoView())
}

export function focusDocumentStart(state: EditorState): EditorState {
  return state.apply(state.tr.setSelection(Selection.atStart(state.doc)).scrollIntoView())
}

export function focusDocumentEnd(state: EditorState): EditorState {
  const lastChild = state.doc.lastChild

  if (lastChild !== null && lastChild.type.name !== "paragraph") {
    const paragraph = proseMirrorSchema.nodes.paragraph.createAndFill()

    if (paragraph) {
      const endPos = state.doc.content.size
      const tr = state.tr.insert(endPos, paragraph)

      return state.apply(tr.setSelection(TextSelection.create(tr.doc, endPos + 1)).scrollIntoView())
    }
  }

  return state.apply(state.tr.setSelection(Selection.atEnd(state.doc)).scrollIntoView())
}

function topLevelBlockAt(doc: Node, blockIndex: number): { readonly node: Node; readonly pos: number } | null {
  if (!Number.isInteger(blockIndex) || blockIndex < 0 || blockIndex >= doc.childCount) return null

  const children = doc.content.content
  const target = children[blockIndex]

  if (!target) return null

  const pos = children.slice(0, blockIndex).reduce((acc, child) => acc + child.nodeSize, 0)

  return { node: target, pos }
}

function activeBlockIndexForSelection(state: EditorState): number {
  if (state.doc.childCount === 0) return 0

  const $from = state.selection.$from

  if ($from.depth >= 1) return $from.index(0)

  const clampedPos = Math.min(state.selection.from, Math.max(0, state.doc.content.size - 1))

  return state.doc.childAfter(clampedPos).index
}

function existingHeadingId(node: Node | null): string {
  if (node !== null && node.type.name === "heading" && Predicate.isString(node.attrs.id)) {
    return node.attrs.id
  }

  return ""
}

function resolveBlockSpec(kind: BlockKind, existingNode: Node | null, doc: Node): BlockSpecTarget {
  return Match.value(kind).pipe(
    Match.when("paragraph", () => ({
      type: proseMirrorSchema.nodes.paragraph,
      attrs: null,
    })),
    Match.when("heading1", () => ({
      type: proseMirrorSchema.nodes.heading,
      attrs: { id: existingHeadingId(existingNode) || nextHeadingId(doc), level: 1 },
    })),
    Match.when("heading2", () => ({
      type: proseMirrorSchema.nodes.heading,
      attrs: { id: existingHeadingId(existingNode) || nextHeadingId(doc), level: 2 },
    })),
    Match.when("blockquote", () => ({
      type: proseMirrorSchema.nodes.blockquote,
      attrs: null,
    })),
    Match.when("callout", () => ({
      type: proseMirrorSchema.nodes.callout,
      attrs: null,
    })),
    Match.when("checklist_item", () => ({
      type: proseMirrorSchema.nodes.checklist_item,
      attrs: {
        checked:
          existingNode !== null &&
          existingNode.type.name === "checklist_item" &&
          Predicate.isBoolean(existingNode.attrs.checked)
            ? existingNode.attrs.checked
            : false,
      },
    })),
    Match.when("code_block", () => ({
      type: proseMirrorSchema.nodes.code_block,
      attrs: {
        language:
          existingNode !== null &&
          existingNode.type.name === "code_block" &&
          Predicate.isString(existingNode.attrs.language)
            ? existingNode.attrs.language
            : "TypeScript",
      },
    })),
    Match.when("horizontal_rule", () => ({
      type: proseMirrorSchema.nodes.horizontal_rule,
      attrs: null,
    })),
    Match.when("image_block", () => ({
      type: proseMirrorSchema.nodes.image_block,
      attrs: { src: "", caption: "", widthPct: 100 },
    })),
    Match.exhaustive,
  )
}

function createBlockNode(options: InsertBlockOptions, doc: Node): Node | null {
  return Match.value(options.kind).pipe(
    Match.when("paragraph", () => proseMirrorSchema.nodes.paragraph.createAndFill()),
    Match.when("heading1", () =>
      proseMirrorSchema.nodes.heading.createAndFill({
        id: options.id && options.id.length > 0 ? options.id : nextHeadingId(doc),
        level: 1,
      }),
    ),
    Match.when("heading2", () =>
      proseMirrorSchema.nodes.heading.createAndFill({
        id: options.id && options.id.length > 0 ? options.id : nextHeadingId(doc),
        level: 2,
      }),
    ),
    Match.when("blockquote", () => proseMirrorSchema.nodes.blockquote.createAndFill()),
    Match.when("callout", () => proseMirrorSchema.nodes.callout.createAndFill()),
    Match.when("checklist_item", () =>
      proseMirrorSchema.nodes.checklist_item.createAndFill({
        checked: options.checked ?? false,
      }),
    ),
    Match.when("code_block", () =>
      proseMirrorSchema.nodes.code_block.createAndFill({
        language: options.language ?? "TypeScript",
      }),
    ),
    Match.when("horizontal_rule", () => proseMirrorSchema.nodes.horizontal_rule.createAndFill()),
    Match.when("image_block", () =>
      proseMirrorSchema.nodes.image_block.createAndFill({
        src: options.src ?? "",
        caption: options.caption ?? "",
        widthPct: clampImageWidth(options.widthPct ?? 100),
      }),
    ),
    Match.exhaustive,
  )
}

function topLevelIndicesInRange(doc: Node, from: number, to: number): ReadonlyArray<number> {
  const indices: Array<number> = []

  doc.forEach((node, offset, index) => {
    const end = offset + node.nodeSize

    if (end > from && offset <= to) {
      indices.push(index)
    }
  })

  return indices
}
