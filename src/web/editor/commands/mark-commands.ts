import { toggleMark } from "prosemirror-commands"
import { EditorState, NodeSelection, TextSelection } from "prosemirror-state"
import { normalizeLinkHref } from "../../../shared/domain/url.ts"
import { type MarkName } from "../contract.ts"
import { findLinkRunAtCursor, rangeAllowsMark } from "../plugins.ts"
import { proseMirrorSchema } from "../schema.ts"

export function toggleInlineMark(state: EditorState, mark: MarkName): EditorState | null {
  const markType = proseMirrorSchema.marks[mark]
  const results: Array<EditorState> = []

  toggleMark(markType)(state, (tr) => {
    results.push(state.apply(tr))
  })

  return results[0] ?? null
}

export function applyLinkMark(state: EditorState, href: string): EditorState | null {
  const linkType = proseMirrorSchema.marks.link
  const normalized = normalizeLinkHref(href)

  if (normalized === null || state.selection instanceof NodeSelection) return null

  if (state.selection.empty) {
    const $cursor = state.selection instanceof TextSelection ? state.selection.$cursor : null

    if ($cursor === null || !$cursor.parent.type.allowsMarkType(linkType)) return null

    const run = findLinkRunAtCursor($cursor)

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

  const allowsLink = state.selection.ranges.some((range) =>
    rangeAllowsMark(state.doc, range.$from.pos, range.$to.pos, linkType),
  )

  if (!allowsLink) return null

  const tr = state.tr

  state.selection.ranges.forEach((range) => {
    tr.removeMark(range.$from.pos, range.$to.pos, linkType)

    if (normalized.length > 0) {
      tr.addMark(range.$from.pos, range.$to.pos, linkType.create({ href: normalized }))
    }
  })

  if (!tr.docChanged) return null

  return state.apply(tr)
}
