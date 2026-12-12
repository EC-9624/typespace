import { Predicate } from "effect"

import { baseKeymap, chainCommands, splitBlock, splitBlockAs, toggleMark } from "prosemirror-commands"

import { history, redo, undo } from "prosemirror-history"

import { InputRule, inputRules, textblockTypeInputRule } from "prosemirror-inputrules"

import { keymap } from "prosemirror-keymap"

import { Node, type ResolvedPos } from "prosemirror-model"

import { type Command, EditorState, NodeSelection, Plugin, TextSelection } from "prosemirror-state"

import {
  BlockKind,
  type SlashQueryRange,
  blockKindFromNode,
  detectSlashQueryRange,
  nextHeadingId,
} from "./commands/block-commands.ts"

import { MarkName } from "./commands/mark-commands.ts"

import { proseMirrorSchema } from "./schema.ts"

export interface SelectionMarksInfo {
  readonly from: number
  readonly to: number
  readonly marks: ReadonlyArray<MarkName>
  readonly linkHref: string | null
}

export interface ActiveLinkRange {
  readonly from: number
  readonly to: number
  readonly href: string
}

export interface ActiveTopLevelBlockInfo {
  readonly index: number
  readonly pos: number
  readonly nodeSize: number
  readonly kind: BlockKind
  readonly blockCount: number
  readonly isEmpty: boolean
}

const RESETTABLE_BLOCK_NAMES = new Set(["heading", "blockquote", "callout", "checklist_item"])

export function createEditorPlugins(): ReadonlyArray<Plugin> {
  return [
    history(),
    inputRules({
      rules: [
        headingInputRule(/^##\s$/, 2),
        headingInputRule(/^#\s$/, 1),
        textblockTypeInputRule(/^>\s$/, proseMirrorSchema.nodes.blockquote),
        textblockTypeInputRule(/^\[ ?\]\s$/, proseMirrorSchema.nodes.checklist_item, { checked: false }),
        horizontalRuleInputRule(),
        textblockTypeInputRule(/^```$/, proseMirrorSchema.nodes.code_block, { language: "TypeScript" }),
      ],
    }),
    keymap({
      "Mod-z": undo,
      "Mod-Shift-z": redo,
      "Mod-y": redo,
      "Mod-b": toggleMark(proseMirrorSchema.marks.bold),
      "Mod-i": toggleMark(proseMirrorSchema.marks.italic),
      "Mod-u": toggleMark(proseMirrorSchema.marks.underline),
      "Mod-e": toggleMark(proseMirrorSchema.marks.code),
      "Mod-Enter": exitBlockBelow,
      "Shift-Enter": insertHardBreak,
      Tab: indentCodeBlock,
      "Shift-Tab": outdentCodeBlock,
      ArrowDown: appendParagraphOnArrowDown,
      Backspace: resetBlockOnBackspace,
      Enter: chainCommands(
        splitChecklistOnEnter,
        handleContainerEnter,
        exitCodeBlockOnTrailingEnter,
        baseKeymap.Enter ?? splitBlock,
      ),
    }),
    keymap(baseKeymap),
  ]
}

export function applyHeadingTrigger(
  state: EditorState,
  start: number,
  end: number,
  level: 1 | 2,
) {
  const $start = state.doc.resolve(start)
  const headingType = proseMirrorSchema.nodes.heading

  if (!$start.node(-1).canReplaceWith($start.index(-1), $start.indexAfter(-1), headingType)) {
    return null
  }

  return state.tr.delete(start, end).setBlockType(start, start, headingType, {
    id: nextHeadingId(state.doc),
    level,
  })
}

export function applyHorizontalRuleTrigger(state: EditorState, start: number, end: number) {
  const $start = state.doc.resolve(start)

  if ($start.depth !== 1 || $start.parent.type.name !== "paragraph") return null

  if (start !== $start.start() || end !== $start.end()) return null

  const blockStart = $start.before(1)
  const blockEnd = $start.after(1)
  const hrNode = proseMirrorSchema.nodes.horizontal_rule.createAndFill()

  if (!hrNode) return null

  const nextNode = state.doc.maybeChild($start.index(0) + 1)

  if (nextNode !== null && nextNode.isTextblock) {
    const tr = state.tr.replaceWith(blockStart, blockEnd, hrNode)

    return tr.setSelection(TextSelection.create(tr.doc, blockStart + hrNode.nodeSize + 1))
  }

  const paragraphNode = proseMirrorSchema.nodes.paragraph.createAndFill()

  if (!paragraphNode) return null

  const tr = state.tr.replaceWith(blockStart, blockEnd, [hrNode, paragraphNode])

  return tr.setSelection(TextSelection.create(tr.doc, blockStart + hrNode.nodeSize + 1))
}

export const resetBlockOnBackspace: Command = (state, dispatch) => {
  if (!state.selection.empty || !(state.selection instanceof TextSelection)) return false

  const $cursor = state.selection.$cursor

  if ($cursor === null || $cursor.parentOffset !== 0) return false

  const blockName = $cursor.parent.type.name
  const isEmptyCodeBlock = blockName === "code_block" && $cursor.parent.content.size === 0

  if (!RESETTABLE_BLOCK_NAMES.has(blockName) && !isEmptyCodeBlock) return false

  if (dispatch) {
    dispatch(state.tr.setBlockType($cursor.pos, $cursor.pos, proseMirrorSchema.nodes.paragraph).scrollIntoView())
  }

  return true
}

export const insertHardBreak: Command = (state, dispatch) => {
  if (state.selection instanceof NodeSelection) return false

  const $from = state.selection.$from

  if ($from.parent.type.spec.code || !$from.parent.inlineContent) return false

  if (dispatch) {
    dispatch(state.tr.replaceSelectionWith(proseMirrorSchema.nodes.hard_break.create()).scrollIntoView())
  }

  return true
}

export const indentCodeBlock: Command = (state, dispatch) => {
  if (!(state.selection instanceof TextSelection)) return false

  const $from = state.selection.$from

  if ($from.parent.type.name !== "code_block") return false

  if (dispatch) {
    dispatch(state.tr.insertText("  ").scrollIntoView())
  }

  return true
}

export const outdentCodeBlock: Command = (state, dispatch) => {
  if (!(state.selection instanceof TextSelection)) return false

  const $cursor = state.selection.$cursor

  if ($cursor === null || $cursor.parent.type.name !== "code_block") return false

  const beforeCursor = $cursor.parent.textBetween(0, $cursor.parentOffset, "\n", "\n")
  const lineStart = beforeCursor.lastIndexOf("\n") + 1
  const linePrefix = beforeCursor.slice(lineStart)
  const leadingSpaces = linePrefix.startsWith("  ") ? 2 : linePrefix.startsWith(" ") ? 1 : 0

  if (leadingSpaces === 0) return true

  const deleteFrom = $cursor.start() + lineStart

  if (dispatch) {
    dispatch(state.tr.delete(deleteFrom, deleteFrom + leadingSpaces).scrollIntoView())
  }

  return true
}

export const handleContainerEnter: Command = (state, dispatch) => {
  if (!(state.selection instanceof TextSelection)) return false

  const $from = state.selection.$from
  const blockName = $from.parent.type.name

  if ($from.depth !== 1 || (blockName !== "callout" && blockName !== "blockquote")) return false

  const $cursor = state.selection.$cursor

  if ($cursor !== null && $cursor.parent.content.size === 0) {
    if (dispatch) {
      dispatch(state.tr.setBlockType($cursor.pos, $cursor.pos, proseMirrorSchema.nodes.paragraph).scrollIntoView())
    }

    return true
  }

  if (
    $cursor !== null &&
    $cursor.parentOffset === $cursor.parent.content.size &&
    $cursor.nodeBefore?.type.name === "hard_break"
  ) {
    const paragraph = proseMirrorSchema.nodes.paragraph.createAndFill()

    if (!paragraph) return false

    if (dispatch) {
      const breakSize = $cursor.nodeBefore.nodeSize
      const tr = state.tr.delete($cursor.pos - breakSize, $cursor.pos)
      const insertPos = $cursor.after(1) - breakSize
      tr.insert(insertPos, paragraph)
      tr.setSelection(TextSelection.create(tr.doc, insertPos + 1))
      dispatch(tr.scrollIntoView())
    }

    return true
  }

  if (dispatch) {
    dispatch(state.tr.replaceSelectionWith(proseMirrorSchema.nodes.hard_break.create()).scrollIntoView())
  }

  return true
}

export const exitCodeBlockOnTrailingEnter: Command = (state, dispatch) => {
  if (!(state.selection instanceof TextSelection)) return false

  const $cursor = state.selection.$cursor

  if (
    $cursor === null ||
    $cursor.depth !== 1 ||
    $cursor.parent.type.name !== "code_block" ||
    $cursor.parentOffset !== $cursor.parent.content.size
  ) {
    return false
  }

  const text = $cursor.parent.textContent

  if (text === "\n") {
    if (dispatch) {
      const tr = state.tr.delete($cursor.pos - 1, $cursor.pos)
      const blockPos = $cursor.pos - 1
      tr.setBlockType(blockPos, blockPos, proseMirrorSchema.nodes.paragraph)
      dispatch(tr.scrollIntoView())
    }

    return true
  }

  if (!text.endsWith("\n\n")) return false

  const paragraph = proseMirrorSchema.nodes.paragraph.createAndFill()

  if (!paragraph) return false

  if (dispatch) {
    const tr = state.tr.delete($cursor.pos - 2, $cursor.pos)
    const insertPos = $cursor.after(1) - 2
    tr.insert(insertPos, paragraph)
    tr.setSelection(TextSelection.create(tr.doc, insertPos + 1))
    dispatch(tr.scrollIntoView())
  }

  return true
}

export const exitBlockBelow: Command = (state, dispatch) => {
  const $from = state.selection.$from

  if ($from.depth < 1) return false

  const blockName = $from.node(1).type.name

  if (blockName !== "code_block" && blockName !== "callout" && blockName !== "blockquote") {
    return false
  }

  const paragraph = proseMirrorSchema.nodes.paragraph.createAndFill()

  if (!paragraph) return false

  if (dispatch) {
    const insertPos = $from.after(1)
    const tr = state.tr.insert(insertPos, paragraph)
    tr.setSelection(TextSelection.create(tr.doc, insertPos + 1))
    dispatch(tr.scrollIntoView())
  }

  return true
}

export const appendParagraphOnArrowDown: Command = (state, dispatch, view) => {
  if (state.doc.childCount === 0) return false

  const lastIndex = state.doc.childCount - 1
  const lastNode = state.doc.child(lastIndex)

  if (lastNode.type.name === "paragraph") return false

  if (state.selection instanceof NodeSelection) {
    if (state.selection.from !== state.doc.content.size - lastNode.nodeSize) return false

    const paragraph = proseMirrorSchema.nodes.paragraph.createAndFill()

    if (!paragraph) return false

    if (dispatch) {
      const endPos = state.doc.content.size
      const tr = state.tr.insert(endPos, paragraph)
      tr.setSelection(TextSelection.create(tr.doc, endPos + 1))
      dispatch(tr.scrollIntoView())
    }

    return true
  }

  if (!(state.selection instanceof TextSelection)) return false

  const $cursor = state.selection.$cursor

  if ($cursor === null || $cursor.depth !== 1 || $cursor.index(0) !== lastIndex) return false

  const atBottom = view
    ? !hasBreakAfter($cursor) && view.endOfTextblock("down")
    : !hasBreakAfter($cursor)

  if (!atBottom) return false

  const paragraph = proseMirrorSchema.nodes.paragraph.createAndFill()

  if (!paragraph) return false

  if (dispatch) {
    const endPos = state.doc.content.size
    const tr = state.tr.insert(endPos, paragraph)
    tr.setSelection(TextSelection.create(tr.doc, endPos + 1))
    dispatch(tr.scrollIntoView())
  }

  return true
}

export const splitChecklistOnEnter: Command = (state, dispatch, view) => {
  if (!(state.selection instanceof TextSelection)) return false

  const $cursor = state.selection.$cursor

  if ($cursor === null || $cursor.parent.type.name !== "checklist_item") return false

  if ($cursor.parent.content.size === 0) {
    if (dispatch) {
      dispatch(state.tr.setBlockType($cursor.pos, $cursor.pos, proseMirrorSchema.nodes.paragraph).scrollIntoView())
    }

    return true
  }

  return splitBlockAs(() => ({
    type: proseMirrorSchema.nodes.checklist_item,
    attrs: { checked: false },
  }))(state, dispatch, view)
}

export function detectSlashQuery(state: EditorState): SlashQueryRange | null {
  return detectSlashQueryRange(state)
}

export function inspectSelectionMarks(state: EditorState, doc: Node = state.doc): SelectionMarksInfo | null {
  if (state.selection.empty || state.selection instanceof NodeSelection) return null

  const from = state.selection.from
  const to = state.selection.to

  if (from >= to || doc.textBetween(from, to).length === 0) return null

  const boldMark = proseMirrorSchema.marks.bold
  const markableFlags: Array<boolean> = []

  doc.nodesBetween(from, to, (node) => {
    if (node.inlineContent && node.type.allowsMarkType(boldMark)) {
      markableFlags.push(true)
    }
  })

  if (markableFlags.length === 0) return null

  const activeMarks = MarkName.literals.filter((name) => doc.rangeHasMark(from, to, proseMirrorSchema.marks[name]))
  const linkMarkType = proseMirrorSchema.marks.link
  const foundLinks: Array<string> = []

  doc.nodesBetween(from, to, (node) => {
    if (foundLinks.length > 0 || !node.isInline) return

    const linkMark = linkMarkType.isInSet(node.marks)

    if (linkMark && Predicate.isString(linkMark.attrs.href)) {
      foundLinks.push(linkMark.attrs.href)
    }
  })

  return {
    from,
    to,
    marks: activeMarks,
    linkHref: foundLinks[0] ?? null,
  }
}

export function inspectActiveLink(state: EditorState): ActiveLinkRange | null {
  if (!state.selection.empty || !(state.selection instanceof TextSelection)) return null

  const $cursor = state.selection.$cursor

  if ($cursor === null) return null

  const linkType = proseMirrorSchema.marks.link
  const blockStart = $cursor.start()
  const targetOffset = $cursor.parentOffset

  const findRun = (index: number, offset: number): ActiveLinkRange | null => {
    if (index >= $cursor.parent.childCount) return null

    const child = $cursor.parent.child(index)
    const nextOffset = offset + child.nodeSize
    const linkMark = linkType.isInSet(child.marks)
    const href = linkMark && Predicate.isString(linkMark.attrs.href) ? linkMark.attrs.href.trim() : ""

    if (href.length > 0 && targetOffset >= offset && targetOffset <= nextOffset) {
      return expandLinkRun($cursor.parent, blockStart, index, offset, nextOffset, href)
    }

    return findRun(index + 1, nextOffset)
  }

  return findRun(0, 0)
}

function expandLinkRun(
  parent: Node,
  blockStart: number,
  matchIndex: number,
  startOffset: number,
  endOffset: number,
  href: string,
): ActiveLinkRange {
  const linkType = proseMirrorSchema.marks.link

  const hasMatchingHref = (idx: number) => {
    const child = parent.child(idx)
    const mark = linkType.isInSet(child.marks)

    return mark !== undefined && Predicate.isString(mark.attrs.href) && mark.attrs.href.trim() === href
  }

  const scanLeft = (idx: number, offset: number): number => {
    if (idx < 0 || !hasMatchingHref(idx)) return offset

    return scanLeft(idx - 1, offset - parent.child(idx).nodeSize)
  }

  const scanRight = (idx: number, offset: number): number => {
    if (idx >= parent.childCount || !hasMatchingHref(idx)) return offset

    return scanRight(idx + 1, offset + parent.child(idx).nodeSize)
  }

  return {
    from: blockStart + scanLeft(matchIndex - 1, startOffset),
    to: blockStart + scanRight(matchIndex + 1, endOffset),
    href,
  }
}

export function findActiveTopLevelBlock(state: EditorState): ActiveTopLevelBlockInfo | null {
  if (state.doc.childCount === 0) return null

  const $from = state.selection.$from

  if ($from.depth >= 1) {
    const index = $from.index(0)
    const pos = $from.before(1)
    const node = state.doc.child(index)

    return {
      index,
      pos,
      nodeSize: node.nodeSize,
      kind: blockKindFromNode(node),
      blockCount: state.doc.childCount,
      isEmpty: node.content.size === 0,
    }
  }

  const clampedPos = Math.min(state.selection.from, Math.max(0, state.doc.content.size - 1))
  const found = state.doc.childAfter(clampedPos)

  if (!found.node) return null

  return {
    index: found.index,
    pos: found.offset,
    nodeSize: found.node.nodeSize,
    kind: blockKindFromNode(found.node),
    blockCount: state.doc.childCount,
    isEmpty: found.node.content.size === 0,
  }
}

function headingInputRule(pattern: RegExp, level: 1 | 2): InputRule {
  return new InputRule(pattern, (state, _match, start, end) =>
    applyHeadingTrigger(state, start, end, level),
  )
}

function horizontalRuleInputRule(): InputRule {
  return new InputRule(/^---$/, (state, _match, start, end) =>
    applyHorizontalRuleTrigger(state, start, end),
  )
}

function hasBreakAfter($cursor: ResolvedPos): boolean {
  return $cursor.parent.textBetween($cursor.parentOffset, $cursor.parent.content.size, "\n", "\n").includes("\n")
}
