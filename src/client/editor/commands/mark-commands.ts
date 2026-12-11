import { Schema } from "effect"
import { toggleMark } from "prosemirror-commands"
import { type ResolvedPos } from "prosemirror-model"
import { EditorState, NodeSelection, TextSelection } from "prosemirror-state"
import { proseMirrorSchema } from "../schema.ts"

export const MarkName = Schema.Literals(["bold", "italic", "underline", "strike", "code", "highlight"])

export type MarkName = typeof MarkName.Type

export function toggleInlineMark(state: EditorState, mark: MarkName): EditorState | null {
  const markType = proseMirrorSchema.marks[mark]
  const results: Array<EditorState> = []

  toggleMark(markType)(state, (tr) => {
    results.push(state.apply(tr))
  })

  return results[0] ?? null
}

export function normalizeLinkHref(href: string): string | null {
  const trimmed = href.trim()

  if (trimmed.length === 0) return ""

  if (!isSafeLinkHref(trimmed)) return null

  if (/^(?:https?:\/\/|mailto:|tel:|\/|#)/i.test(trimmed)) {
    return trimmed
  }

  return `https://${trimmed}`
}

export function isSafeLinkHref(href: string): boolean {
  const normalized = [...href]
    .filter((ch) => ch.charCodeAt(0) > 32)
    .join("")
    .toLowerCase()

  if (normalized.length === 0) return false

  return (
    !normalized.startsWith("javascript:") &&
    !normalized.startsWith("vbscript:") &&
    !normalized.startsWith("data:")
  )
}

export function applyLinkMark(state: EditorState, href: string): EditorState | null {
  const linkType = proseMirrorSchema.marks.link
  const normalized = normalizeLinkHref(href)

  if (normalized === null) return null

  if (state.selection instanceof NodeSelection) return null

  if (state.selection.empty) {
    const $cursor = state.selection instanceof TextSelection ? state.selection.$cursor : null

    if ($cursor === null || !$cursor.parent.type.allowsMarkType(linkType)) return null

    const run = findLinkRunAround($cursor)

    if (normalized.length === 0) {
      if (run !== null) {
        return state.apply(state.tr.removeMark(run.from, run.to, linkType).removeStoredMark(linkType))
      }

      if (linkType.isInSet(state.storedMarks ?? $cursor.marks()) !== undefined) {
        return state.apply(state.tr.removeStoredMark(linkType))
      }

      return null
    }

    const mark = linkType.create({ href: normalized })

    if (run !== null) {
      const tr = state.tr.removeMark(run.from, run.to, linkType).addMark(run.from, run.to, mark)

      return state.apply(tr)
    }

    return state.apply(state.tr.addStoredMark(mark))
  }

  if (!selectionAllowsMark(state, linkType)) return null

  const tr = state.tr

  state.selection.ranges.forEach((range) => {
    tr.removeMark(range.$from.pos, range.$to.pos, linkType)

    if (normalized.length > 0) {
      tr.addMark(range.$from.pos, range.$to.pos, linkType.create({ href: normalized }))
    }
  })

  return state.apply(tr)
}

function findLinkRunAround($cursor: ResolvedPos): { readonly from: number; readonly to: number } | null {
  const linkType = proseMirrorSchema.marks.link
  const blockStart = $cursor.start()
  const targetOffset = $cursor.parentOffset

  const scan = (index: number, offset: number): { readonly from: number; readonly to: number } | null => {
    if (index >= $cursor.parent.childCount) return null

    const child = $cursor.parent.child(index)
    const nextOffset = offset + child.nodeSize
    const hasLink = linkType.isInSet(child.marks) !== undefined

    if (hasLink && targetOffset >= offset && targetOffset <= nextOffset) {
      return { from: blockStart + offset, to: blockStart + nextOffset }
    }

    return scan(index + 1, nextOffset)
  }

  return scan(0, 0)
}

function selectionAllowsMark(state: EditorState, markType: typeof proseMirrorSchema.marks.link): boolean {
  const allowedFlags: Array<boolean> = []

  state.selection.ranges.forEach((range) => {
    state.doc.nodesBetween(range.$from.pos, range.$to.pos, (node) => {
      if (node.inlineContent && node.type.allowsMarkType(markType)) {
        allowedFlags.push(true)
      }
    })
  })

  return allowedFlags.length > 0
}
