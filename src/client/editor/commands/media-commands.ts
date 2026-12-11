import { Predicate } from "effect"
import { Node } from "prosemirror-model"
import { EditorState } from "prosemirror-state"

export function clampImageWidth(widthPct: number): number {
  if (!Number.isFinite(widthPct)) return 100

  const clamped = Math.min(114, Math.max(42, widthPct))

  if (Math.abs(clamped - 100) <= 3) return 100

  return Math.round(clamped)
}

export function toggleChecklistItem(state: EditorState, blockIndex: number): EditorState | null {
  const entry = blockEntryAt(state.doc, blockIndex)

  if (!entry || entry.node.type.name !== "checklist_item") return null

  const currentChecked = Predicate.isBoolean(entry.node.attrs.checked) ? entry.node.attrs.checked : false

  const tr = state.tr.setNodeMarkup(entry.pos, undefined, {
    ...entry.node.attrs,
    checked: !currentChecked,
  })

  return state.apply(tr)
}

export function resizeImageBlock(state: EditorState, blockIndex: number, widthPct: number): EditorState | null {
  const entry = blockEntryAt(state.doc, blockIndex)

  if (!entry || entry.node.type.name !== "image_block") return null

  const nextWidthPct = clampImageWidth(widthPct)

  if (entry.node.attrs.widthPct === nextWidthPct) return null

  const tr = state.tr.setNodeMarkup(entry.pos, undefined, {
    ...entry.node.attrs,
    widthPct: nextWidthPct,
  })

  return state.apply(tr)
}

function blockEntryAt(doc: Node, blockIndex: number): { readonly node: Node; readonly pos: number } | null {
  if (!Number.isInteger(blockIndex) || blockIndex < 0 || blockIndex >= doc.childCount) return null

  const children = doc.content.content
  const target = children[blockIndex]

  if (!target) return null

  const pos = children.slice(0, blockIndex).reduce((acc, child) => acc + child.nodeSize, 0)

  return { node: target, pos }
}
