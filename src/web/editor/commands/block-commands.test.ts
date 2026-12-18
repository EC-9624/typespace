import { describe, expect, it } from "@effect/vitest"
import { Node, type ResolvedPos } from "prosemirror-model"
import { NodeSelection, Selection, TextSelection } from "prosemirror-state"
import { makeState, requireState, requireValue, selectText } from "../test-helpers.ts"
import {
  applySlashItem,
  blockKindFromNode,
  deleteTopLevelBlock,
  deleteTopLevelBlockTr,
  detectSlashQueryRange,
  duplicateTopLevelBlock,
  findActiveTopLevelBlock,
  focusDocumentEnd,
  focusDocumentStart,
  insertBlock,
  moveTopLevelBlock,
  reorderTopLevelBlock,
  setBlockType,
  topLevelBlockAt,
} from "./block-commands.ts"

describe("blockKindFromNode", () => {
  it("maps headings, containers, media blocks, and paragraphs to BlockKind", () => {
    const state = makeState([
      { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "One" }] },
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Two" }] },
      { type: "callout", content: [{ type: "text", text: "Note" }] },
      { type: "paragraph", content: [{ type: "text", text: "Body" }] },
    ])

    expect([
      blockKindFromNode(state.doc.child(0)),
      blockKindFromNode(state.doc.child(1)),
      blockKindFromNode(state.doc.child(2)),
      blockKindFromNode(state.doc.child(3)),
    ]).toEqual(["heading1", "heading2", "callout", "paragraph"])
  })
})

describe("detectSlashQueryRange", () => {
  it("detects slash tokens at the cursor and ignores slashes inside code blocks", () => {
    const prose = selectText(
      makeState([{ type: "paragraph", content: [{ type: "text", text: "Hello /img" }] }]),
      11,
    )

    const code = selectText(
      makeState([{ type: "code_block", attrs: { language: "ts" }, content: [{ type: "text", text: "/img" }] }]),
      5,
    )

    expect(detectSlashQueryRange(prose)).toEqual({
      query: "img",
      from: 7,
      to: 11,
      blockIndex: 0,
    })
    expect(detectSlashQueryRange(code)).toBeNull()
  })

  it("detects slash tokens immediately after a hard_break", () => {
    const state = selectText(
      makeState([
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Hi" },
            { type: "hard_break" },
            { type: "text", text: "/img" },
          ],
        },
      ]),
      8,
    )

    expect(detectSlashQueryRange(state)).toEqual({
      query: "img",
      from: 4,
      to: 8,
      blockIndex: 0,
    })
  })
})

describe("setBlockType", () => {
  it("converts textblocks by index between H1 and H2 while preserving text", () => {
    const base = makeState([
      { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Title" }] },
    ])

    const asH2 = requireState(setBlockType(base, "heading2", 0))
    const heading = asH2.doc.child(0)

    expect({ type: heading.type.name, level: heading.attrs.level, text: heading.textContent }).toEqual({
      type: "heading",
      level: 2,
      text: "Title",
    })
    expect(base.doc.child(0).attrs.level).toBe(1)
  })

  it("strips inline marks when converting a textblock to code_block", () => {
    const base = makeState([
      {
        type: "paragraph",
        content: [{ type: "text", text: "const x = 1", marks: [{ type: "bold" }] }],
      },
    ])

    const asCode = requireState(setBlockType(base, "code_block", 0))

    expect(asCode.doc.child(0).type.name).toBe("code_block")
    expect(asCode.doc.child(0).child(0).marks).toHaveLength(0)
  })

  it("replaces an atom block with a textblock when converting by index", () => {
    const base = makeState([{ type: "horizontal_rule" }])
    const asParagraph = requireState(setBlockType(base, "paragraph", 0))

    expect(asParagraph.doc.child(0).type.name).toBe("paragraph")
    expect(asParagraph.selection instanceof TextSelection).toBe(true)
  })

  it("preserves hard_break line breaks as newlines when converting to code_block", () => {
    const base = makeState([
      {
        type: "paragraph",
        content: [
          { type: "text", text: "line 1" },
          { type: "hard_break" },
          { type: "text", text: "line 2" },
        ],
      },
    ])

    const asCode = requireState(setBlockType(base, "code_block", 0))

    expect(asCode.doc.child(0).type.name).toBe("code_block")
    expect(asCode.doc.child(0).textContent).toBe("line 1\nline 2")
  })

  it("does not convert the following block when a range selection ends at a block boundary", () => {
    const base = makeState([
      { type: "paragraph", content: [{ type: "text", text: "A" }] },
      { type: "paragraph", content: [{ type: "text", text: "B" }] },
    ])

    const boundarySel = new BoundarySelection(base.doc.resolve(0), base.doc.resolve(base.doc.child(0).nodeSize))
    const selected = base.apply(base.tr.setSelection(boundarySel))
    const converted = requireState(setBlockType(selected, "callout"))

    expect([converted.doc.child(0).type.name, converted.doc.child(1).type.name]).toEqual([
      "callout",
      "paragraph",
    ])
  })
})

describe("insertBlock", () => {
  it("inserts after a specified block index and selects atom blocks as NodeSelection", () => {
    const base = makeState([{ type: "paragraph", content: [{ type: "text", text: "Intro" }] }])

    const next = requireState(
      insertBlock(base, {
        kind: "image_block",
        afterBlockIndex: 0,
        src: "https://example.com/photo.png",
      }),
    )

    expect({
      childCount: next.doc.childCount,
      type: next.doc.child(1).type.name,
      src: next.doc.child(1).attrs.src,
      isNodeSelection: next.selection instanceof NodeSelection,
    }).toEqual({
      childCount: 2,
      type: "image_block",
      src: "https://example.com/photo.png",
      isNodeSelection: true,
    })
  })

  it("replaces an empty active paragraph in place when afterBlockIndex is omitted", () => {
    const base = selectText(makeState([{ type: "paragraph" }]), 1)
    const next = requireState(insertBlock(base, { kind: "callout" }))

    expect(next.doc.childCount).toBe(1)
    expect(next.doc.child(0).type.name).toBe("callout")
  })

  it("falls back to an empty src when inserting an image_block with an unsafe URL", () => {
    const base = makeState([{ type: "paragraph", content: [{ type: "text", text: "Intro" }] }])

    const jsImg = requireState(
      insertBlock(base, { kind: "image_block", afterBlockIndex: 0, src: "javascript:alert(1)" }),
    )

    const svgImg = requireState(
      insertBlock(base, { kind: "image_block", afterBlockIndex: 0, src: "data:image/svg+xml,<svg/>" }),
    )

    expect(jsImg.doc.child(1).attrs.src).toBe("")
    expect(svgImg.doc.child(1).attrs.src).toBe("")
  })
})

describe("applySlashItem", () => {
  it("removes the slash token and converts the active textblock", () => {
    const base = selectText(
      makeState([{ type: "paragraph", content: [{ type: "text", text: "Prefix /quote" }] }]),
      14,
    )

    const next = requireState(applySlashItem(base, "blockquote"))

    expect(next.doc.child(0).type.name).toBe("blockquote")
    expect(next.doc.child(0).textContent).toBe("Prefix ")
  })

  it("appends a trailing paragraph when inserting a divider at the end of the document", () => {
    const base = selectText(
      makeState([{ type: "paragraph", content: [{ type: "text", text: "/hr" }] }]),
      4,
    )

    const next = requireState(applySlashItem(base, "horizontal_rule"))

    expect(next.doc.childCount).toBe(2)
    expect(next.doc.child(0).type.name).toBe("horizontal_rule")
    expect(next.doc.child(1).type.name).toBe("paragraph")
  })

  it("appends a trailing paragraph when inserting an atom block before another atom block", () => {
    const base = selectText(
      makeState([
        { type: "paragraph", content: [{ type: "text", text: "/hr" }] },
        { type: "image_block", attrs: { src: "", caption: "", widthPct: 100 } },
      ]),
      4,
    )

    const next = requireState(applySlashItem(base, "horizontal_rule"))

    expect(
      Array.from({ length: next.doc.childCount }, (_, idx) => next.doc.child(idx).type.name),
    ).toEqual(["horizontal_rule", "paragraph", "image_block"])
  })

  it("rejects invalid, non-integer, depth-0, and cross-block slash ranges", () => {
    const base = makeState([
      { type: "paragraph", content: [{ type: "text", text: "One" }] },
      { type: "paragraph", content: [{ type: "text", text: "Two" }] },
    ])

    expect({
      nonInteger: applySlashItem(base, "callout", { from: 1.5, to: 3 }),
      depthZero: applySlashItem(base, "callout", { from: 0, to: 1 }),
      crossBlock: applySlashItem(base, "callout", { from: 1, to: 7 }),
    }).toEqual({
      nonInteger: null,
      depthZero: null,
      crossBlock: null,
    })
  })

  it("targets the slashRange block when selection is elsewhere and handles NodeSelection without range", () => {
    const multi = selectText(
      makeState([
        { type: "paragraph", content: [{ type: "text", text: "Keep" }] },
        { type: "paragraph", content: [{ type: "text", text: "/h2" }] },
      ]),
      2,
    )

    const convertedRange = requireState(applySlashItem(multi, "heading2", { from: 7, to: 10 }))

    const atomBase = makeState([
      { type: "paragraph", content: [{ type: "text", text: "Top" }] },
      { type: "horizontal_rule" },
    ])

    const atomPos = atomBase.doc.child(0).nodeSize
    const nodeSelected = atomBase.apply(atomBase.tr.setSelection(NodeSelection.create(atomBase.doc, atomPos)))
    const convertedAtom = requireState(applySlashItem(nodeSelected, "callout"))

    expect([convertedRange.doc.child(0).type.name, convertedRange.doc.child(1).type.name]).toEqual([
      "paragraph",
      "heading",
    ])
    expect([convertedAtom.doc.child(0).type.name, convertedAtom.doc.child(1).type.name]).toEqual([
      "paragraph",
      "callout",
    ])
  })
})

describe("moveTopLevelBlock", () => {
  it("returns null when moving past document boundaries", () => {
    const base = makeState([
      { type: "paragraph", content: [{ type: "text", text: "First" }] },
      { type: "paragraph", content: [{ type: "text", text: "Second" }] },
    ])

    expect(moveTopLevelBlock(base, 0, "up")).toBeNull()
    expect(moveTopLevelBlock(base, 1, "down")).toBeNull()
  })

  it("swaps adjacent top-level blocks", () => {
    const base = makeState([
      { type: "paragraph", content: [{ type: "text", text: "First" }] },
      { type: "paragraph", content: [{ type: "text", text: "Second" }] },
    ])

    const moved = requireState(moveTopLevelBlock(base, 1, "up"))

    expect([moved.doc.child(0).textContent, moved.doc.child(1).textContent]).toEqual([
      "Second",
      "First",
    ])
  })
})

describe("reorderTopLevelBlock", () => {
  it("reorders top-level blocks across arbitrary indices and ignores no-ops", () => {
    const base = makeState([
      { type: "paragraph", content: [{ type: "text", text: "A" }] },
      { type: "paragraph", content: [{ type: "text", text: "B" }] },
      { type: "paragraph", content: [{ type: "text", text: "C" }] },
    ])

    const movedDown = requireState(reorderTopLevelBlock(base, 0, 2))
    const movedUp = requireState(reorderTopLevelBlock(movedDown, 2, 0))

    expect(Array.from({ length: movedDown.doc.childCount }, (_, i) => movedDown.doc.child(i).textContent)).toEqual([
      "B",
      "C",
      "A",
    ])
    expect(Array.from({ length: movedUp.doc.childCount }, (_, i) => movedUp.doc.child(i).textContent)).toEqual([
      "A",
      "B",
      "C",
    ])
    expect(reorderTopLevelBlock(base, 1, 1)).toBeNull()
  })
})

describe("duplicateTopLevelBlock", () => {
  it("duplicates a heading preserving its level and content", () => {
    const base = makeState([
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Section" }] },
    ])

    const duplicated = requireState(duplicateTopLevelBlock(base, 0))

    expect(duplicated.doc.childCount).toBe(2)
    expect({
      level: duplicated.doc.child(1).attrs.level,
      text: duplicated.doc.child(1).textContent,
    }).toEqual({ level: 2, text: "Section" })
  })
})

describe("deleteTopLevelBlockTr", () => {
  it("builds a deletion transaction for multi-block documents", () => {
    const multi = makeState([
      { type: "paragraph", content: [{ type: "text", text: "First" }] },
      { type: "paragraph", content: [{ type: "text", text: "Second" }] },
    ])

    const multiTr = requireValue(
      deleteTopLevelBlockTr(multi, 0, multi.doc.child(0).nodeSize),
      "Expected delete transaction",
    )

    const afterMulti = multi.apply(multiTr)

    expect(afterMulti.doc.childCount).toBe(1)
    expect(afterMulti.doc.child(0).textContent).toBe("Second")
  })

  it("resets single-block documents to an empty paragraph", () => {
    const single = makeState([{ type: "callout", content: [{ type: "text", text: "Solo" }] }])

    const singleTr = requireValue(
      deleteTopLevelBlockTr(single, 0, single.doc.child(0).nodeSize),
      "Expected reset transaction",
    )

    const afterSingle = single.apply(singleTr)

    expect({
      childCount: afterSingle.doc.childCount,
      type: afterSingle.doc.child(0).type.name,
      text: afterSingle.doc.child(0).textContent,
    }).toEqual({
      childCount: 1,
      type: "paragraph",
      text: "",
    })
  })
})

describe("deleteTopLevelBlock", () => {
  it("resets the document to a single empty paragraph when deleting the last block", () => {
    const base = makeState([{ type: "callout", content: [{ type: "text", text: "Only block" }] }])
    const deleted = requireState(deleteTopLevelBlock(base, 0))

    expect(deleted.doc.childCount).toBe(1)
    expect(deleted.doc.child(0).type.name).toBe("paragraph")
    expect(deleted.doc.child(0).textContent).toBe("")
  })
})

describe("focusDocumentStart", () => {
  it("places the selection at the start of the first block", () => {
    const base = makeState([
      { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Title" }] },
      { type: "paragraph", content: [{ type: "text", text: "Body" }] },
    ])

    const focused = focusDocumentStart(focusDocumentEnd(base))

    expect(focused.selection.from).toBe(1)
  })
})

describe("focusDocumentEnd", () => {
  it("appends an empty paragraph when the last block is a code_block", () => {
    const base = makeState([
      { type: "code_block", attrs: { language: "TypeScript" }, content: [{ type: "text", text: "const x = 1" }] },
    ])

    const focused = focusDocumentEnd(base)

    expect(Array.from({ length: focused.doc.childCount }, (_, idx) => focused.doc.child(idx).type.name)).toEqual([
      "code_block",
      "paragraph",
    ])
    expect(focused.selection.from).toBe(focused.doc.content.size - 1)
  })

  it("focuses the end of an existing trailing paragraph without adding an extra block", () => {
    const base = makeState([{ type: "paragraph", content: [{ type: "text", text: "Tail" }] }])
    const focused = focusDocumentEnd(base)

    expect(focused.doc.childCount).toBe(1)
    expect(focused.selection.from).toBe(5)
  })
})

describe("topLevelBlockAt", () => {
  it("returns the block node and document offset for valid indices and null out of bounds", () => {
    const base = makeState([
      { type: "paragraph", content: [{ type: "text", text: "One" }] },
      { type: "paragraph", content: [{ type: "text", text: "Two" }] },
    ])

    const second = topLevelBlockAt(base.doc, 1)

    expect({
      pos: second?.pos,
      text: second?.node.textContent,
      negative: topLevelBlockAt(base.doc, -1),
      pastEnd: topLevelBlockAt(base.doc, 2),
    }).toEqual({
      pos: 5,
      text: "Two",
      negative: null,
      pastEnd: null,
    })
  })
})

describe("findActiveTopLevelBlock", () => {
  it("reports the active top-level block metadata for selection and hovered override", () => {
    const state = selectText(
      makeState([
        { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Top" }] },
        { type: "paragraph" },
      ]),
      6,
    )

    expect(findActiveTopLevelBlock(state)).toEqual({
      index: 1,
      pos: 5,
      kind: "paragraph",
      blockCount: 2,
    })

    expect(findActiveTopLevelBlock(state, 0)).toEqual({
      index: 0,
      pos: 0,
      kind: "heading1",
      blockCount: 2,
    })

    expect(findActiveTopLevelBlock(state, 99)).toEqual({
      index: 1,
      pos: 5,
      kind: "paragraph",
      blockCount: 2,
    })
  })

  it("resolves the selected atom block for NodeSelection where depth is 0", () => {
    const base = makeState([
      { type: "paragraph", content: [{ type: "text", text: "Intro" }] },
      { type: "horizontal_rule" },
    ])

    const hrPos = base.doc.child(0).nodeSize
    const selected = base.apply(base.tr.setSelection(NodeSelection.create(base.doc, hrPos)))

    expect(findActiveTopLevelBlock(selected)).toEqual({
      index: 1,
      pos: hrPos,
      kind: "horizontal_rule",
      blockCount: 2,
    })
  })
})

class BoundarySelection extends Selection {
  constructor($anchor: ResolvedPos, $head: ResolvedPos) {
    super($anchor, $head)
  }

  override map(doc: Node): Selection {
    return Selection.near(doc.resolve(0))
  }

  override eq(other: Selection): boolean {
    return other instanceof BoundarySelection && other.from === this.from && other.to === this.to
  }

  override toJSON() {
    return { type: "boundary", from: this.from, to: this.to }
  }
}
