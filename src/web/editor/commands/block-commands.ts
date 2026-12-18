import { Match, Predicate } from "effect"

import { type Attrs, Fragment, Node, NodeType } from "prosemirror-model"

import {
  EditorState,
  NodeSelection,
  Selection,
  TextSelection,
  type Transaction,
} from "prosemirror-state"

import { type BlockKind, getBlockDescriptor } from "../../../shared/domain/blocks.ts"

import { isSafeImageUrl } from "../../../shared/domain/url.ts"

import { proseMirrorSchema } from "../schema.ts"

export interface InsertBlockOptions {
  readonly kind: BlockKind
  readonly afterBlockIndex?: number
  readonly src?: string
}

export interface SlashQueryRange {
  readonly query: string
  readonly from: number
  readonly to: number
  readonly blockIndex: number
}

export interface ActiveTopLevelBlockInfo {
  readonly index: number
  readonly pos: number
  readonly kind: BlockKind
  readonly blockCount: number
}

interface BlockSpecTarget {
  readonly type: NodeType
  readonly attrs: Attrs | null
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

export function detectSlashQueryRange(state: EditorState): SlashQueryRange | null {
  if (!state.selection.empty || !(state.selection instanceof TextSelection)) return null

  const $cursor = state.selection.$cursor

  if ($cursor === null || $cursor.parent.type.spec.code) return null

  const textBefore = $cursor.parent.textBetween(0, $cursor.parentOffset, undefined, "\n")
  const match = SLASH_TRIGGER_PATTERN.exec(textBefore)
  const token = match?.[1]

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

    const tr = state.tr
    const spec = resolveBlockSpec(kind, entry.node)

    if (!convertBlockInTr(tr, entry, spec)) return null

    return state.apply(tr.scrollIntoView())
  }

  if (state.selection instanceof NodeSelection) {
    const active = findActiveTopLevelBlock(state)

    return active ? setBlockType(state, kind, active.index) : null
  }

  const indices = topLevelIndicesInRange(state.doc, state.selection.from, state.selection.to)

  if (indices.length === 0) return null

  if (!resolveBlockSpec(kind).type.isTextblock) {
    const firstIndex = indices[0]

    return firstIndex === undefined ? null : setBlockType(state, kind, firstIndex)
  }

  const tr = state.tr

  indices.forEach((index) => {
    const entry = topLevelBlockAt(tr.doc, index)

    if (!entry || !entry.node.isTextblock) return

    convertBlockInTr(tr, entry, resolveBlockSpec(kind, entry.node))
  })

  if (!tr.docChanged) return null

  return state.apply(tr.scrollIntoView())
}

export function insertBlock(state: EditorState, options: InsertBlockOptions): EditorState | null {
  const spec = resolveBlockSpec(options.kind, null, options.src)
  const newNode = spec.type.createAndFill(spec.attrs)

  if (!newNode) return null

  if (options.afterBlockIndex !== undefined) {
    const entry =
      options.afterBlockIndex === -1 ? null : topLevelBlockAt(state.doc, options.afterBlockIndex)

    if (options.afterBlockIndex !== -1 && entry === null) return null

    const insertPos = entry ? entry.pos + entry.node.nodeSize : 0
    const tr = state.tr.insert(insertPos, newNode)

    return state.apply(tr.setSelection(selectBlockNode(tr.doc, insertPos, newNode)).scrollIntoView())
  }

  const active = findActiveTopLevelBlock(state)
  const entry = active ? topLevelBlockAt(state.doc, active.index) : null

  if (!entry) return null

  const replaceEmpty = entry.node.type.name === "paragraph" && entry.node.content.size === 0
  const targetPos = replaceEmpty ? entry.pos : entry.pos + entry.node.nodeSize

  const tr = replaceEmpty
    ? state.tr.replaceWith(entry.pos, entry.pos + entry.node.nodeSize, newNode)
    : state.tr.insert(targetPos, newNode)

  return state.apply(tr.setSelection(selectBlockNode(tr.doc, targetPos, newNode)).scrollIntoView())
}

export function applySlashItem(
  state: EditorState,
  kind: BlockKind,
  range?: { readonly from: number; readonly to: number },
): EditorState | null {
  const slashRange = range ?? detectSlashQueryRange(state)
  const tr = state.tr

  if (slashRange !== null) {
    if (
      !Number.isInteger(slashRange.from) ||
      !Number.isInteger(slashRange.to) ||
      slashRange.from < 0 ||
      slashRange.to > state.doc.content.size ||
      slashRange.from > slashRange.to
    ) {
      return null
    }

    const $from = state.doc.resolve(slashRange.from)
    const $to = state.doc.resolve(slashRange.to)

    if ($from.depth < 1 || !$from.sameParent($to)) {
      return null
    }

    tr.delete(slashRange.from, slashRange.to)
  }

  const blockIndex =
    slashRange !== null
      ? tr.doc.resolve(slashRange.from).index(0)
      : (findActiveTopLevelBlock(tr)?.index ?? null)

  if (blockIndex === null) return null

  const entry = topLevelBlockAt(tr.doc, blockIndex)

  if (!entry) return null

  const spec = resolveBlockSpec(kind, entry.node)

  if (spec.type.isTextblock) {
    const changed = convertBlockInTr(tr, entry, spec)

    if (!changed && !tr.docChanged) return null

    return state.apply(tr.scrollIntoView())
  }

  const created = spec.type.createAndFill(spec.attrs)

  if (!created) return null

  const nextNode = tr.doc.maybeChild(blockIndex + 1)
  const needsTrailing = nextNode === null || !nextNode.isTextblock
  const trailing = needsTrailing ? proseMirrorSchema.nodes.paragraph.createAndFill() : null
  const replacementNodes = trailing !== null ? [created, trailing] : [created]
  const replaceEmpty = entry.node.isTextblock && entry.node.content.size === 0
  const targetPos = replaceEmpty ? entry.pos : entry.pos + entry.node.nodeSize

  if (replaceEmpty) {
    tr.replaceWith(entry.pos, entry.pos + entry.node.nodeSize, replacementNodes)
  }

  if (!replaceEmpty) {
    tr.insert(targetPos, replacementNodes)
  }

  const nextSelection =
    trailing !== null
      ? TextSelection.create(tr.doc, targetPos + created.nodeSize + 1)
      : Selection.near(tr.doc.resolve(targetPos + created.nodeSize), 1)

  return state.apply(tr.setSelection(nextSelection).scrollIntoView())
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

  return state.apply(
    tr.setSelection(selectBlockNode(tr.doc, movedEntry.pos, movedEntry.node)).scrollIntoView(),
  )
}

export function duplicateTopLevelBlock(state: EditorState, blockIndex: number): EditorState | null {
  const entry = topLevelBlockAt(state.doc, blockIndex)

  if (!entry) return null

  const duplicateNode = entry.node.copy(entry.node.content)

  const insertPos = entry.pos + entry.node.nodeSize
  const tr = state.tr.insert(insertPos, duplicateNode)

  return state.apply(tr.setSelection(selectBlockNode(tr.doc, insertPos, duplicateNode)).scrollIntoView())
}

export function deleteTopLevelBlockTr(
  state: EditorState,
  pos: number,
  nodeSize: number,
): Transaction | null {
  if (state.doc.childCount === 1) {
    const emptyParagraph = proseMirrorSchema.nodes.paragraph.createAndFill()

    if (!emptyParagraph) return null

    const tr = state.tr.replaceWith(0, state.doc.content.size, emptyParagraph)

    return tr.setSelection(TextSelection.create(tr.doc, 1)).scrollIntoView()
  }

  const tr = state.tr.delete(pos, pos + nodeSize)
  const fallbackPos = Math.min(pos, Math.max(0, tr.doc.content.size - 1))

  return tr.setSelection(Selection.near(tr.doc.resolve(fallbackPos))).scrollIntoView()
}

export function deleteTopLevelBlock(state: EditorState, blockIndex: number): EditorState | null {
  const entry = topLevelBlockAt(state.doc, blockIndex)

  if (!entry) return null

  const tr = deleteTopLevelBlockTr(state, entry.pos, entry.node.nodeSize)

  return tr ? state.apply(tr) : null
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

export function topLevelBlockAt(
  doc: Node,
  blockIndex: number,
): { readonly node: Node; readonly pos: number } | null {
  if (!Number.isInteger(blockIndex) || blockIndex < 0 || blockIndex >= doc.childCount) return null

  const children = doc.content.content
  const target = children[blockIndex]

  if (!target) return null

  const pos = children.reduce(
    (acc, child, idx) => (idx < blockIndex ? acc + child.nodeSize : acc),
    0,
  )

  return { node: target, pos }
}

export function findActiveTopLevelBlock(
  state: Pick<EditorState, "doc" | "selection">,
  overrideIndex?: number | null,
): ActiveTopLevelBlockInfo | null {
  if (state.doc.childCount === 0) return null

  if (overrideIndex !== undefined && overrideIndex !== null) {
    const hovered = topLevelBlockAt(state.doc, overrideIndex)

    if (hovered !== null) {
      return {
        index: overrideIndex,
        pos: hovered.pos,
        kind: blockKindFromNode(hovered.node),
        blockCount: state.doc.childCount,
      }
    }
  }

  const $from = state.selection.$from

  if ($from.depth >= 1) {
    const index = $from.index(0)
    const node = state.doc.child(index)

    return {
      index,
      pos: $from.before(1),
      kind: blockKindFromNode(node),
      blockCount: state.doc.childCount,
    }
  }

  const clampedPos = Math.min(state.selection.from, Math.max(0, state.doc.content.size - 1))
  const found = state.doc.childAfter(clampedPos)

  if (!found.node) return null

  return {
    index: found.index,
    pos: found.offset,
    kind: blockKindFromNode(found.node),
    blockCount: state.doc.childCount,
  }
}

function selectBlockNode(doc: Node, pos: number, node: Node): Selection {
  return node.isTextblock ? TextSelection.create(doc, pos + 1) : NodeSelection.create(doc, pos)
}

function convertBlockInTr(
  tr: Transaction,
  entry: { readonly node: Node; readonly pos: number },
  spec: BlockSpecTarget,
): boolean {
  if (spec.type.isTextblock && entry.node.isTextblock) {
    if (entry.node.hasMarkup(spec.type, spec.attrs)) return false

    if (spec.type.name === "code_block" && entry.node.type.name !== "code_block") {
      const text = entry.node.textBetween(0, entry.node.content.size, "\n", "\n")

      const codeNode = spec.type.create(
        spec.attrs,
        text.length > 0 ? proseMirrorSchema.text(text) : undefined,
      )

      tr.replaceWith(entry.pos, entry.pos + entry.node.nodeSize, codeNode)
      tr.setSelection(TextSelection.create(tr.doc, entry.pos + 1 + text.length))

      return true
    }

    tr.setBlockType(entry.pos + 1, entry.pos + entry.node.nodeSize - 1, spec.type, spec.attrs)

    return true
  }

  const replacement = spec.type.createAndFill(spec.attrs)

  if (!replacement) return false

  tr.replaceWith(entry.pos, entry.pos + entry.node.nodeSize, replacement)
  tr.setSelection(selectBlockNode(tr.doc, entry.pos, replacement))

  return true
}

function resolveBlockSpec(
  kind: BlockKind,
  existingNode?: Node | null,
  src?: string,
): BlockSpecTarget {
  const descriptor = getBlockDescriptor(kind)
  const type = proseMirrorSchema.nodes[descriptor.nodeType]
  const baseAttrs = descriptor.defaultAttrs ?? null

  if (
    kind === "checklist_item" &&
    existingNode?.type.name === "checklist_item" &&
    Predicate.isBoolean(existingNode.attrs.checked)
  ) {
    return { type, attrs: { checked: existingNode.attrs.checked } }
  }

  if (
    kind === "code_block" &&
    existingNode?.type.name === "code_block" &&
    Predicate.isString(existingNode.attrs.language)
  ) {
    return { type, attrs: { language: existingNode.attrs.language } }
  }

  if (kind === "image_block" && src !== undefined) {
    const safeSrc = isSafeImageUrl(src) ? src.trim() : ""

    return { type, attrs: { ...baseAttrs, src: safeSrc } }
  }

  return { type, attrs: baseAttrs }
}

function topLevelIndicesInRange(doc: Node, from: number, to: number): ReadonlyArray<number> {
  const indices: Array<number> = []

  doc.forEach((node, offset, index) => {
    const end = offset + node.nodeSize
    const overlaps = from === to ? end > from && offset <= to : end > from && offset < to

    if (overlaps) {
      indices.push(index)
    }
  })

  return indices
}
