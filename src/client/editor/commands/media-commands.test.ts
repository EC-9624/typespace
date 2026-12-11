import { describe, expect, it } from "@effect/vitest"
import { EditorState } from "prosemirror-state"
import { type BlockNode, TypespaceDoc } from "../../../shared/domain/document.ts"
import { createEditorPlugins } from "../plugins.ts"
import { proseMirrorSchema } from "../schema.ts"
import { clampImageWidth, resizeImageBlock, toggleChecklistItem } from "./media-commands.ts"

function makeState(content: ReadonlyArray<BlockNode>): EditorState {
  const doc = TypespaceDoc.make({
    type: "doc",
    content: [...content],
  })

  return EditorState.create({
    schema: proseMirrorSchema,
    doc: proseMirrorSchema.nodeFromJSON(doc),
    plugins: [...createEditorPlugins()],
  })
}

function requireState(next: EditorState | null): EditorState {
  if (next === null) {
    throw new Error("Expected command to produce a next EditorState")
  }

  return next
}

describe("clampImageWidth", () => {
  it("clamps below 42 and above 114", () => {
    expect(clampImageWidth(20)).toBe(42)
    expect(clampImageWidth(150)).toBe(114)
  })

  it("magnetically snaps widths within 3 percent of 100", () => {
    expect([97, 103, 96, 104].map(clampImageWidth)).toEqual([100, 100, 96, 104])
  })

  it("falls back to 100 for non-finite numbers", () => {
    expect(clampImageWidth(Number.NaN)).toBe(100)
    expect(clampImageWidth(Number.POSITIVE_INFINITY)).toBe(100)
  })
})

describe("toggleChecklistItem and resizeImageBlock", () => {
  it("toggles checklist_item checked state and ignores other blocks", () => {
    const base = makeState([
      { type: "paragraph", content: [{ type: "text", text: "Not a task" }] },
      { type: "checklist_item", attrs: { checked: false }, content: [{ type: "text", text: "Task" }] },
    ])

    expect(toggleChecklistItem(base, 0)).toBeNull()

    const checked = requireState(toggleChecklistItem(base, 1))

    expect(checked.doc.child(1).attrs.checked).toBe(true)

    const unchecked = requireState(toggleChecklistItem(checked, 1))

    expect(unchecked.doc.child(1).attrs.checked).toBe(false)
  })

  it("resizes image blocks with clamping/snapping and returns null on no-op", () => {
    const base = makeState([
      { type: "image_block", attrs: { src: "https://example.com/a.png", caption: "A", widthPct: 100 } },
    ])

    expect(resizeImageBlock(base, 0, 99)).toBeNull()

    const resized = requireState(resizeImageBlock(base, 0, 60))

    expect(resized.doc.child(0).attrs.widthPct).toBe(60)

    const snapped = requireState(resizeImageBlock(resized, 0, 98))

    expect(snapped.doc.child(0).attrs.widthPct).toBe(100)
  })
})
