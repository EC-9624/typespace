import { describe, expect, it } from "@effect/vitest"
import { EditorState, TextSelection } from "prosemirror-state"
import { type BlockNode, TypespaceDoc } from "../../../shared/domain/document.ts"
import { createEditorPlugins, inspectSelectionMarks } from "../plugins.ts"
import { proseMirrorSchema } from "../schema.ts"
import { applyLinkMark, isSafeLinkHref, normalizeLinkHref, toggleInlineMark } from "./mark-commands.ts"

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

function selectText(state: EditorState, from: number, to = from): EditorState {
  return state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)))
}

function requireState(next: EditorState | null): EditorState {
  if (next === null) {
    throw new Error("Expected command to produce a next EditorState")
  }

  return next
}

describe("toggleInlineMark", () => {
  it("toggles marks on and off without mutating the input state", () => {
    const base = selectText(
      makeState([{ type: "paragraph", content: [{ type: "text", text: "Typespace" }] }]),
      1,
      10,
    )

    const bolded = requireState(toggleInlineMark(base, "bold"))

    expect(inspectSelectionMarks(bolded)?.marks).toEqual(["bold"])
    expect(inspectSelectionMarks(base)?.marks).toEqual([])

    const unbolded = requireState(toggleInlineMark(bolded, "bold"))

    expect(inspectSelectionMarks(unbolded)?.marks).toEqual([])
  })
})

describe("applyLinkMark", () => {
  it("applies and clears link href on a selected text range", () => {
    const selected = selectText(
      makeState([{ type: "paragraph", content: [{ type: "text", text: "Effect" }] }]),
      1,
      7,
    )

    const linked = requireState(applyLinkMark(selected, "https://effect.website"))

    expect(inspectSelectionMarks(linked)?.linkHref).toBe("https://effect.website")

    const unlinked = requireState(applyLinkMark(linked, ""))

    expect(inspectSelectionMarks(unlinked)?.linkHref).toBeNull()
  })

  it("updates and removes an existing link around a collapsed cursor", () => {
    const linked = selectText(
      makeState([
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Effect",
              marks: [{ type: "link", attrs: { href: "https://old.example" } }],
            },
          ],
        },
      ]),
      3,
    )

    const updated = requireState(applyLinkMark(linked, "https://new.example"))

    expect(updated.doc.child(0).child(0).marks[0]?.attrs.href).toBe("https://new.example")

    const removed = requireState(applyLinkMark(updated, ""))

    expect(removed.doc.child(0).child(0).marks).toHaveLength(0)
  })

  it("rejects javascript: and vbscript: URLs", () => {
    const selected = selectText(
      makeState([{ type: "paragraph", content: [{ type: "text", text: "Unsafe" }] }]),
      1,
      7,
    )

    expect(applyLinkMark(selected, "javascript:alert(1)")).toBeNull()
    expect(applyLinkMark(selected, "  vbscript:msgbox(1)")).toBeNull()
  })

  it("normalizes bare domains to https:// when applying links", () => {
    const selected = selectText(
      makeState([{ type: "paragraph", content: [{ type: "text", text: "Effect" }] }]),
      1,
      7,
    )

    const linked = requireState(applyLinkMark(selected, "effect.website"))

    expect(inspectSelectionMarks(linked)?.linkHref).toBe("https://effect.website")
  })
})

describe("normalizeLinkHref", () => {
  it("preserves explicit protocols and prepends https:// for bare domains", () => {
    expect({
      https: normalizeLinkHref("https://typespace.dev"),
      mailto: normalizeLinkHref("mailto:hi@typespace.dev"),
      bare: normalizeLinkHref("effect.website/docs"),
      blank: normalizeLinkHref("   "),
      unsafe: normalizeLinkHref("javascript:void(0)"),
    }).toEqual({
      https: "https://typespace.dev",
      mailto: "mailto:hi@typespace.dev",
      bare: "https://effect.website/docs",
      blank: "",
      unsafe: null,
    })
  })
})

describe("isSafeLinkHref", () => {
  it("allows http/https/relative links and rejects executable schemes", () => {
    expect({
      https: isSafeLinkHref("https://effect.website"),
      relative: isSafeLinkHref("/notes/1"),
      javascript: isSafeLinkHref("javascript:alert(1)"),
      data: isSafeLinkHref("data:text/html,<script>"),
    }).toEqual({
      https: true,
      relative: true,
      javascript: false,
      data: false,
    })
  })
})
