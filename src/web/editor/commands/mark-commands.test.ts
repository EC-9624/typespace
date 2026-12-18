import { describe, expect, it } from "@effect/vitest"
import { NodeSelection } from "prosemirror-state"
import { inspectSelectionMarks } from "../plugins.ts"
import { proseMirrorSchema } from "../schema.ts"
import { makeState, requireState, selectText } from "../test-helpers.ts"
import { applyLinkMark, toggleInlineMark } from "./mark-commands.ts"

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

  it("updates and unlinks the entire link run across partially bolded text at a collapsed cursor", () => {
    const linked = selectText(
      makeState([
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Read ", marks: [{ type: "link", attrs: { href: "https://old.example" } }] },
            {
              type: "text",
              text: "Effect",
              marks: [{ type: "bold" }, { type: "link", attrs: { href: "https://old.example" } }],
            },
            { type: "text", text: " docs", marks: [{ type: "link", attrs: { href: "https://old.example" } }] },
          ],
        },
      ]),
      9,
    )

    const updated = requireState(applyLinkMark(linked, "https://new.example"))
    const updatedBlock = updated.doc.child(0)

    expect(
      Array.from({ length: updatedBlock.childCount }, (_, idx) => ({
        text: updatedBlock.child(idx).textContent,
        marks: updatedBlock.child(idx).marks.map((mark) => ({
          type: mark.type.name,
          href: mark.attrs.href,
        })),
      })),
    ).toEqual([
      { text: "Read ", marks: [{ type: "link", href: "https://new.example" }] },
      { text: "Effect", marks: [{ type: "bold", href: undefined }, { type: "link", href: "https://new.example" }] },
      { text: " docs", marks: [{ type: "link", href: "https://new.example" }] },
    ])

    const unlinked = requireState(applyLinkMark(updated, ""))
    const unlinkedBlock = unlinked.doc.child(0)

    expect(
      Array.from({ length: unlinkedBlock.childCount }, (_, idx) => ({
        text: unlinkedBlock.child(idx).textContent,
        marks: unlinkedBlock.child(idx).marks.map((mark) => mark.type.name),
      })),
    ).toEqual([
      { text: "Read ", marks: [] },
      { text: "Effect", marks: ["bold"] },
      { text: " docs", marks: [] },
    ])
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

  it("returns null when unlinking a non-empty range that has no link mark", () => {
    const selected = selectText(
      makeState([{ type: "paragraph", content: [{ type: "text", text: "Plain" }] }]),
      1,
      6,
    )

    expect(applyLinkMark(selected, "")).toBeNull()
  })

  it("returns null inside code blocks and on NodeSelection", () => {
    const codeState = makeState([
      { type: "code_block", attrs: { language: "TypeScript" }, content: [{ type: "text", text: "const x = 1" }] },
    ])

    const atomState = makeState([{ type: "horizontal_rule" }])
    const nodeSelected = atomState.apply(atomState.tr.setSelection(NodeSelection.create(atomState.doc, 0)))

    expect({
      codeCollapsed: applyLinkMark(selectText(codeState, 3), "https://effect.website"),
      codeRange: applyLinkMark(selectText(codeState, 1, 6), "https://effect.website"),
      nodeSelection: applyLinkMark(nodeSelected, "https://effect.website"),
    }).toEqual({
      codeCollapsed: null,
      codeRange: null,
      nodeSelection: null,
    })
  })

  it("adds and clears collapsed storedMarks when caret is outside an existing link", () => {
    const collapsed = selectText(
      makeState([{ type: "paragraph", content: [{ type: "text", text: "Plain" }] }]),
      3,
    )

    const withStored = requireState(applyLinkMark(collapsed, "https://typespace.dev"))
    const cleared = requireState(applyLinkMark(withStored, ""))

    expect(proseMirrorSchema.marks.link.isInSet(withStored.storedMarks ?? [])?.attrs.href).toBe(
      "https://typespace.dev",
    )
    expect(proseMirrorSchema.marks.link.isInSet(cleared.storedMarks ?? [])).toBeUndefined()
    expect(applyLinkMark(cleared, "")).toBeNull()
  })

  it("accepts mailto:, tel:, hash, and relative path link targets", () => {
    const selected = selectText(
      makeState([{ type: "paragraph", content: [{ type: "text", text: "Target" }] }]),
      1,
      7,
    )

    const targets = ["mailto:hi@typespace.dev", "tel:+15551234", "#section", "/docs/intro"]

    expect(
      targets.map((href) => inspectSelectionMarks(requireState(applyLinkMark(selected, href)))?.linkHref),
    ).toEqual(targets)
  })
})
