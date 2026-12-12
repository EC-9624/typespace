import { Predicate } from "effect"
import { EditorState } from "prosemirror-state"
import { topLevelBlockAt } from "./block-commands.ts"

export function clampImageWidth(widthPct: number): number {
  if (!Number.isFinite(widthPct)) return 100

  const clamped = Math.min(114, Math.max(42, widthPct))

  if (Math.abs(clamped - 100) <= 3) return 100

  return Math.round(clamped)
}

export function toggleChecklistItem(state: EditorState, blockIndex: number): EditorState | null {
  const entry = topLevelBlockAt(state.doc, blockIndex)

  if (!entry || entry.node.type.name !== "checklist_item") return null

  const currentChecked = Predicate.isBoolean(entry.node.attrs.checked) ? entry.node.attrs.checked : false

  const tr = state.tr.setNodeMarkup(entry.pos, undefined, {
    ...entry.node.attrs,
    checked: !currentChecked,
  })

  return state.apply(tr)
}

export function resizeImageBlock(state: EditorState, blockIndex: number, widthPct: number): EditorState | null {
  const entry = topLevelBlockAt(state.doc, blockIndex)

  if (!entry || entry.node.type.name !== "image_block") return null

  const nextWidthPct = clampImageWidth(widthPct)

  if (entry.node.attrs.widthPct === nextWidthPct) return null

  const tr = state.tr.setNodeMarkup(entry.pos, undefined, {
    ...entry.node.attrs,
    widthPct: nextWidthPct,
  })

  return state.apply(tr)
}
