import { describe, expect, it } from "@effect/vitest"
import { EditorState, NodeSelection, TextSelection } from "prosemirror-state"
import { type BlockNode, TypespaceDoc } from "@typespace/shared/domain/document"
import { createEditorPlugins } from "../plugins.ts"
import { proseMirrorSchema } from "../schema.ts"
import {
  applySlashItem,
  blockKindFromNode,
  deleteTopLevelBlock,
  detectSlashQueryRange,
  duplicateTopLevelBlock,
  focusDocumentEnd,
  focusDocumentStart,
  insertBlock,
  moveTopLevelBlock,
  nextHeadingId,
  reorderTopLevelBlock,
  setBlockType,
  topLevelBlockAt,
} from "./block-commands.ts"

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

describe("blockKindFromNode", () => {
  it("maps headings, containers, media blocks, and paragraphs to BlockKind", () => {
    const state = makeState([
      { type: "heading", attrs: { id: "h-1", level: 1 }, content: [{ type: "text", text: "One" }] },
      { type: "heading", attrs: { id: "h-2", level: 2 }, content: [{ type: "text", text: "Two" }] },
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

describe("nextHeadingId", () => {
  it("picks the lowest unused h-N identifier", () => {
    const state = makeState([
      { type: "heading", attrs: { id: "h-1", level: 1 }, content: [{ type: "text", text: "One" }] },
      { type: "heading", attrs: { id: "h-3", level: 2 }, content: [{ type: "text", text: "Three" }] },
    ])

    expect(nextHeadingId(state.doc)).toBe("h-2")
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
})

describe("setBlockType", () => {
  it("converts textblocks by index and preserves heading id across H1 and H2", () => {
    const base = makeState([
      { type: "heading", attrs: { id: "sec-1", level: 1 }, content: [{ type: "text", text: "Title" }] },
    ])

    const asH2 = requireState(setBlockType(base, "heading2", 0))
    const heading = asH2.doc.child(0)

    expect({ type: heading.type.name, level: heading.attrs.level, id: heading.attrs.id }).toEqual({
      type: "heading",
      level: 2,
      id: "sec-1",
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
})

describe("insertBlock", () => {
  it("inserts after a specified block index and selects atom blocks as NodeSelection", () => {
    const base = makeState([{ type: "paragraph", content: [{ type: "text", text: "Intro" }] }])

    const next = requireState(
      insertBlock(base, {
        kind: "image_block",
        afterBlockIndex: 0,
        src: "https://example.com/photo.png",
        caption: "Sketch",
      }),
    )

    expect(next.doc.childCount).toBe(2)
    expect(next.doc.child(1).type.name).toBe("image_block")
    expect(next.selection instanceof NodeSelection).toBe(true)
  })

  it("replaces an empty active paragraph in place when afterBlockIndex is omitted", () => {
    const base = selectText(makeState([{ type: "paragraph" }]), 1)
    const next = requireState(insertBlock(base, { kind: "callout" }))

    expect(next.doc.childCount).toBe(1)
    expect(next.doc.child(0).type.name).toBe("callout")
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
  it("assigns a fresh heading id when duplicating a heading", () => {
    const base = makeState([
      { type: "heading", attrs: { id: "h-1", level: 2 }, content: [{ type: "text", text: "Section" }] },
    ])

    const duplicated = requireState(duplicateTopLevelBlock(base, 0))

    expect(duplicated.doc.childCount).toBe(2)
    expect(duplicated.doc.child(1).attrs.id).toBe("h-2")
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
      { type: "heading", attrs: { id: "h-1", level: 1 }, content: [{ type: "text", text: "Title" }] },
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
