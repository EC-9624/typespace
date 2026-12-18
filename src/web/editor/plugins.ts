import { Predicate } from "effect"

import { baseKeymap, chainCommands, splitBlock, splitBlockAs, toggleMark } from "prosemirror-commands"

import { history, redo, undo } from "prosemirror-history"

import { InputRule, inputRules, textblockTypeInputRule } from "prosemirror-inputrules"

import { keymap } from "prosemirror-keymap"

import { type Mark, type MarkType, Node, type ResolvedPos } from "prosemirror-model"

import { type Command, EditorState, NodeSelection, Plugin, TextSelection, type Transaction } from "prosemirror-state"

import { MarkName } from "./contract.ts"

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

const RESETTABLE_BLOCK_NAMES = new Set(["heading", "blockquote", "callout", "checklist_item"])

export function createEditorPlugins(): ReadonlyArray<Plugin> {
  return [
    history(),
    inputRules({
      rules: [
        textblockTypeInputRule(/^(#{1,2})\s$/, proseMirrorSchema.nodes.heading, (match) => ({
          level: match[1]?.length === 2 ? 2 : 1,
        })),
        textblockTypeInputRule(/^>\s$/, proseMirrorSchema.nodes.blockquote),
        textblockTypeInputRule(/^\[ ?\]\s$/, proseMirrorSchema.nodes.checklist_item, { checked: false }),
        new InputRule(/^---$/, (state, _match, start, end) => applyHorizontalRuleTrigger(state, start, end)),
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

export function applyHorizontalRuleTrigger(state: EditorState, start: number, end: number) {
  const $start = state.doc.resolve(start)

  if ($start.depth !== 1 || $start.parent.type.name !== "paragraph") return null

  if (start !== $start.start() || end !== $start.end()) return null

  const blockStart = $start.before(1)
  const blockEnd = $start.after(1)
  const hrNode = proseMirrorSchema.nodes.horizontal_rule.createAndFill()

  if (!hrNode) return null

  const nextNode = state.doc.maybeChild($start.index(0) + 1)
  const needsParagraph = nextNode === null || !nextNode.isTextblock
  const paragraphNode = needsParagraph ? proseMirrorSchema.nodes.paragraph.createAndFill() : null

  if (needsParagraph && !paragraphNode) return null

  const tr = state.tr.replaceWith(
    blockStart,
    blockEnd,
    paragraphNode ? [hrNode, paragraphNode] : hrNode,
  )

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
  const $to = state.selection.$to

  if ($from.parent.type.name !== "code_block" || !$from.sameParent($to)) return false

  if (state.selection.empty) {
    if (dispatch) {
      dispatch(state.tr.insertText("  ").scrollIntoView())
    }

    return true
  }

  if (dispatch) {
    const blockStart = $from.start()
    const fullText = $from.parent.textContent
    const fromOffset = $from.parentOffset
    const toOffset = $to.parentOffset
    const firstLineStart = fullText.slice(0, fromOffset).lastIndexOf("\n") + 1

    const effectiveEndOffset =
      toOffset > fromOffset && fullText[toOffset - 1] === "\n" ? toOffset - 1 : toOffset

    const selectedSlice = fullText.slice(firstLineStart, effectiveEndOffset)
    const indented = `  ${selectedSlice.replaceAll("\n", "\n  ")}`
    const addedLinesCount = selectedSlice.split("\n").length

    const tr = state.tr.insertText(indented, blockStart + firstLineStart, blockStart + effectiveEndOffset)

    tr.setSelection(
      TextSelection.create(
        tr.doc,
        blockStart + fromOffset + 2,
        blockStart + toOffset + addedLinesCount * 2,
      ),
    )

    dispatch(tr.scrollIntoView())
  }

  return true
}

export const outdentCodeBlock: Command = (state, dispatch) => {
  if (!(state.selection instanceof TextSelection)) return false

  const $cursor = state.selection.$cursor

  if ($cursor === null || $cursor.parent.type.name !== "code_block") return false

  const fullText = $cursor.parent.textContent
  const lineStart = fullText.slice(0, $cursor.parentOffset).lastIndexOf("\n") + 1
  const lineFromStart = fullText.slice(lineStart)
  const leadingSpaces = lineFromStart.startsWith("  ") ? 2 : lineFromStart.startsWith(" ") ? 1 : 0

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

  if (
    $from.depth !== 1 ||
    !$from.sameParent(state.selection.$to) ||
    (blockName !== "callout" && blockName !== "blockquote")
  ) {
    return false
  }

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
    const breakSize = $cursor.nodeBefore.nodeSize

    return dispatchInsertParagraph(state, dispatch, $cursor.after(1) - breakSize, {
      from: $cursor.pos - breakSize,
      to: $cursor.pos,
    })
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

  return dispatchInsertParagraph(state, dispatch, $cursor.after(1) - 2, {
    from: $cursor.pos - 2,
    to: $cursor.pos,
  })
}

export const exitBlockBelow: Command = (state, dispatch) => {
  const $from = state.selection.$from

  if ($from.depth < 1) return false

  const blockName = $from.node(1).type.name

  if (blockName !== "code_block" && blockName !== "callout" && blockName !== "blockquote") {
    return false
  }

  return dispatchInsertParagraph(state, dispatch, $from.after(1))
}

export const appendParagraphOnArrowDown: Command = (state, dispatch, view) => {
  if (state.doc.childCount === 0) return false

  const lastIndex = state.doc.childCount - 1
  const lastNode = state.doc.child(lastIndex)

  if (lastNode.type.name === "paragraph") return false

  if (state.selection instanceof NodeSelection) {
    if (state.selection.from !== state.doc.content.size - lastNode.nodeSize) return false

    return dispatchInsertParagraph(state, dispatch, state.doc.content.size)
  }

  if (!(state.selection instanceof TextSelection)) return false

  const $cursor = state.selection.$cursor

  if ($cursor === null || $cursor.depth !== 1 || $cursor.index(0) !== lastIndex) return false

  const atBottom = view
    ? !hasBreakAfter($cursor) && view.endOfTextblock("down")
    : !hasBreakAfter($cursor)

  if (!atBottom) return false

  return dispatchInsertParagraph(state, dispatch, state.doc.content.size)
}

export const splitChecklistOnEnter: Command = (state, dispatch, view) => {
  if (!(state.selection instanceof TextSelection)) return false

  const $from = state.selection.$from
  const $to = state.selection.$to

  if ($from.depth !== 1 || !$from.sameParent($to) || $from.parent.type.name !== "checklist_item") {
    return false
  }

  if ($from.parent.content.size === 0) {
    if (dispatch) {
      dispatch(state.tr.setBlockType($from.pos, $from.pos, proseMirrorSchema.nodes.paragraph).scrollIntoView())
    }

    return true
  }

  if (state.selection.empty && $from.parentOffset === 0) {
    const emptyChecklist = proseMirrorSchema.nodes.checklist_item.createAndFill({ checked: false })

    if (!emptyChecklist) return false

    if (dispatch) {
      const blockStart = $from.before(1)
      const tr = state.tr.insert(blockStart, emptyChecklist)
      tr.setSelection(TextSelection.create(tr.doc, blockStart + emptyChecklist.nodeSize + 1))
      dispatch(tr.scrollIntoView())
    }

    return true
  }

  return splitBlockAs(() => ({
    type: proseMirrorSchema.nodes.checklist_item,
    attrs: { checked: false },
  }))(state, dispatch, view)
}

export function rangeAllowsMark(doc: Node, from: number, to: number, markType: MarkType): boolean {
  const hits: Array<boolean> = []

  doc.nodesBetween(from, to, (node) => {
    if (hits.length > 0) return false

    if (nodeAllowsMark(node, markType)) {
      hits.push(true)

      return false
    }

    return true
  })

  return hits.length > 0
}

interface SelectionMarkScan {
  markable: boolean
  linkHref: string | null
}

export function inspectSelectionMarks(state: EditorState): SelectionMarksInfo | null {
  if (state.selection.empty || state.selection instanceof NodeSelection) return null

  const from = state.selection.from
  const to = state.selection.to
  const doc = state.doc

  if (from >= to || doc.textBetween(from, to).length === 0) return null

  const boldMark = proseMirrorSchema.marks.bold
  const scan: SelectionMarkScan = { markable: false, linkHref: null }

  doc.nodesBetween(from, to, (node) => {
    if (nodeAllowsMark(node, boldMark)) {
      scan.markable = true
    }

    if (scan.linkHref === null && node.isInline) {
      const href = linkHrefOf(node.marks)

      if (href.length > 0) {
        scan.linkHref = href
      }
    }
  })

  if (!scan.markable) return null

  const activeMarks = MarkName.literals.filter((name) =>
    doc.rangeHasMark(from, to, proseMirrorSchema.marks[name]),
  )

  return {
    from,
    to,
    marks: activeMarks,
    linkHref: scan.linkHref,
  }
}

export function findLinkRunAtCursor($cursor: ResolvedPos): ActiveLinkRange | null {
  const blockStart = $cursor.start()
  const targetOffset = $cursor.parentOffset

  const findRun = (index: number, offset: number): ActiveLinkRange | null => {
    if (index >= $cursor.parent.childCount) return null

    const child = $cursor.parent.child(index)
    const nextOffset = offset + child.nodeSize
    const href = linkHrefOf(child.marks)

    if (href.length > 0 && targetOffset >= offset && targetOffset <= nextOffset) {
      return expandLinkRun($cursor.parent, blockStart, index, offset, nextOffset, href)
    }

    return findRun(index + 1, nextOffset)
  }

  return findRun(0, 0)
}

export function inspectActiveLink(state: EditorState): ActiveLinkRange | null {
  if (!state.selection.empty || !(state.selection instanceof TextSelection)) return null

  const $cursor = state.selection.$cursor

  if ($cursor === null) return null

  return findLinkRunAtCursor($cursor)
}

function nodeAllowsMark(node: Node, markType: MarkType): boolean {
  return node.inlineContent && node.type.allowsMarkType(markType)
}

function linkHrefOf(marks: ReadonlyArray<Mark>): string {
  const linkMark = proseMirrorSchema.marks.link.isInSet(marks)

  return linkMark && Predicate.isString(linkMark.attrs.href) ? linkMark.attrs.href.trim() : ""
}

function expandLinkRun(
  parent: Node,
  blockStart: number,
  matchIndex: number,
  startOffset: number,
  endOffset: number,
  href: string,
): ActiveLinkRange {
  const scanLeft = (idx: number, offset: number): number => {
    if (idx < 0 || linkHrefOf(parent.child(idx).marks) !== href) return offset

    return scanLeft(idx - 1, offset - parent.child(idx).nodeSize)
  }

  const scanRight = (idx: number, offset: number): number => {
    if (idx >= parent.childCount || linkHrefOf(parent.child(idx).marks) !== href) return offset

    return scanRight(idx + 1, offset + parent.child(idx).nodeSize)
  }

  return {
    from: blockStart + scanLeft(matchIndex - 1, startOffset),
    to: blockStart + scanRight(matchIndex + 1, endOffset),
    href,
  }
}

function dispatchInsertParagraph(
  state: EditorState,
  dispatch: ((tr: Transaction) => void) | undefined,
  insertPos: number,
  deleteRange?: { readonly from: number; readonly to: number },
): boolean {
  const paragraph = proseMirrorSchema.nodes.paragraph.createAndFill()

  if (!paragraph) return false

  if (dispatch) {
    const tr = deleteRange ? state.tr.delete(deleteRange.from, deleteRange.to) : state.tr
    tr.insert(insertPos, paragraph)
    tr.setSelection(TextSelection.create(tr.doc, insertPos + 1))
    dispatch(tr.scrollIntoView())
  }

  return true
}

function hasBreakAfter($cursor: ResolvedPos): boolean {
  return $cursor.parent.textBetween($cursor.parentOffset, $cursor.parent.content.size, "\n", "\n").includes("\n")
}
