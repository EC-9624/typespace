import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { TypespaceDoc } from "../../shared/domain/document.ts"
import { EditorAction, EditorError, EditorEvent } from "./contract.ts"
import {
  applyAction,
  buildSelectionEvent,
  createStateFromDoc,
  serializeState,
} from "./engine-core.ts"
import { firstTextLeaf, makeState, requireState, selectText } from "./test-helpers.ts"

const RICH_ROUND_TRIP_DOC = TypespaceDoc.make({
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Overview" }] },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Line 1 " },
        {
          type: "text",
          text: "bold link",
          marks: [{ type: "bold" }, { type: "link", attrs: { href: "https://typespace.dev" } }],
        },
        { type: "hard_break" },
        { type: "text", text: "highlighted", marks: [{ type: "highlight" }] },
      ],
    },
    { type: "blockquote", content: [{ type: "text", text: "Quote" }] },
    { type: "callout", content: [{ type: "text", text: "Note" }] },
    {
      type: "checklist_item",
      attrs: { checked: true },
      content: [{ type: "text", text: "Ship Wave 1C" }],
    },
    {
      type: "code_block",
      attrs: { language: "TypeScript" },
      content: [{ type: "text", text: "const x = 1\nconst y = 2" }],
    },
    { type: "horizontal_rule" },
    {
      type: "image_block",
      attrs: { src: "/media/ws-1/photo.png", caption: "Diagram", widthPct: 84 },
    },
  ],
})

const INVALID_CODE_DOC = TypespaceDoc.make({
  type: "doc",
  content: [
    {
      type: "code_block",
      attrs: { language: "TypeScript" },
      content: [{ type: "hard_break" }],
    },
  ],
})

function requireSelectionEvent(event: EditorEvent) {
  if (!EditorEvent.guards.SelectionChanged(event)) {
    throw new Error("Expected SelectionChanged event")
  }

  return event
}

describe("createStateFromDoc", () => {
  it.effect("creates a ProseMirror EditorState from a TypespaceDoc", () =>
    Effect.gen(function* () {
      const doc = TypespaceDoc.make({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Core ready" }] }],
      })

      const state = yield* createStateFromDoc(doc)

      expect(state.doc.child(0).textContent).toBe("Core ready")
    }),
  )

  it.effect("normalizes empty doc.content to a default empty paragraph", () =>
    Effect.gen(function* () {
      const empty: TypespaceDoc = { type: "doc", content: [] }
      const state = yield* createStateFromDoc(empty)

      expect(state.doc.childCount).toBe(1)
      expect(state.doc.child(0).type.name).toBe("paragraph")
    }),
  )

  it.effect("fails with EditorError when pmDoc.check() rejects invalid node content", () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(createStateFromDoc(INVALID_CODE_DOC))

      expect(failure).toBeInstanceOf(EditorError)
      expect(failure.operation).toBe("EditorEngine.createStateFromDoc")
    }),
  )
})

describe("serializeState", () => {
  it.effect("serializes an EditorState back into a valid TypespaceDoc", () =>
    Effect.gen(function* () {
      const state = makeState([{ type: "callout", content: [{ type: "text", text: "Note" }] }])
      const doc = yield* serializeState(state)

      expect({ type: doc.content[0]?.type, text: firstTextLeaf(doc).text }).toEqual({
        type: "callout",
        text: "Note",
      })
    }),
  )

  it.effect("round-trips all block types, inline marks, and hard breaks with full equality", () =>
    Effect.gen(function* () {
      const state = yield* createStateFromDoc(RICH_ROUND_TRIP_DOC)
      const roundTripped = yield* serializeState(state)

      expect(roundTripped).toEqual(RICH_ROUND_TRIP_DOC)
    }),
  )
})

describe("applyAction", () => {
  it.effect("loads a fresh EditorState for LoadDoc", () =>
    Effect.gen(function* () {
      const base = makeState([{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }])

      const nextDoc = TypespaceDoc.make({
        type: "doc",
        content: [{ type: "callout", content: [{ type: "text", text: "Loaded" }] }],
      })

      const loaded = requireState(
        yield* applyAction(base, EditorAction.cases.LoadDoc.make({ doc: nextDoc, docId: "page-2" })),
      )

      expect(loaded.doc.child(0).type.name).toBe("callout")
    }),
  )

  it.effect("fails with EditorError when LoadDoc contains invalid node content", () =>
    Effect.gen(function* () {
      const base = makeState([{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }])

      const failure = yield* Effect.flip(
        applyAction(base, EditorAction.cases.LoadDoc.make({ doc: INVALID_CODE_DOC })),
      )

      expect(failure).toBeInstanceOf(EditorError)
      expect(failure.operation).toBe("EditorEngine.createStateFromDoc")
    }),
  )

  it.effect("applies block conversion and focus actions", () =>
    Effect.gen(function* () {
      const base = makeState([{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }])

      const asHeading = requireState(
        yield* applyAction(base, EditorAction.cases.SetBlockType.make({ kind: "heading2", blockIndex: 0 })),
      )

      const focusedEnd = requireState(
        yield* applyAction(asHeading, EditorAction.cases.FocusEnd.make({})),
      )

      expect({
        type: focusedEnd.doc.child(0).type.name,
        level: focusedEnd.doc.child(0).attrs.level,
        childCount: focusedEnd.doc.childCount,
      }).toEqual({ type: "heading", level: 2, childCount: 2 })
    }),
  )

  it.effect("applies inline mark, slash, and structural block actions", () =>
    Effect.gen(function* () {
      const base = selectText(
        makeState([{ type: "paragraph", content: [{ type: "text", text: "Hello /h1" }] }]),
        1,
        6,
      )

      const bolded = requireState(
        yield* applyAction(base, EditorAction.cases.ToggleMark.make({ mark: "bold" })),
      )

      const slashed = requireState(
        yield* applyAction(
          bolded,
          EditorAction.cases.ApplySlashItem.make({ kind: "heading1", from: 7, to: 10 }),
        ),
      )

      const duplicated = requireState(
        yield* applyAction(slashed, EditorAction.cases.DuplicateBlock.make({ blockIndex: 0 })),
      )

      expect(duplicated.doc.childCount).toBe(2)
      expect(duplicated.doc.child(0).type.name).toBe("heading")
      expect(duplicated.doc.child(0).child(0).marks.map((mark) => mark.type.name)).toEqual(["bold"])
    }),
  )
})

describe("buildSelectionEvent", () => {
  it("uses HEADLESS_GEOMETRY defaults with zero coordinates when geometry is omitted", () => {
    const state = selectText(
      makeState([{ type: "paragraph", content: [{ type: "text", text: "Effect" }] }]),
      1,
      7,
    )

    const event = requireSelectionEvent(buildSelectionEvent(state))

    expect({
      docId: event.docId,
      bubble: event.bubble,
      activeBlock: event.activeBlock,
    }).toEqual({
      docId: undefined,
      bubble: { from: 1, to: 7, x: 0, y: 0, marks: [], linkHref: null },
      activeBlock: { index: 0, kind: "paragraph", blockCount: 1, top: 0, left: 0 },
    })
  })

  it("builds a SelectionChanged event using provided geometry and optional docId", () => {
    const state = selectText(
      makeState([{ type: "paragraph", content: [{ type: "text", text: "Effect" }] }]),
      1,
      7,
    )

    const event = requireSelectionEvent(
      buildSelectionEvent(
        state,
        {
          measureBubble: () => ({ x: 42, y: 12, placement: "above" }),
          measureLink: () => ({ x: 0, y: 0 }),
          measureSlash: () => ({ x: 0, y: 0 }),
          measureBlock: () => ({ top: 8, left: 4 }),
        },
        "page-42",
      ),
    )

    expect({
      docId: event.docId,
      bubble: event.bubble,
      activeLink: event.activeLink,
      activeBlock: event.activeBlock,
    }).toEqual({
      docId: "page-42",
      bubble: { from: 1, to: 7, x: 42, y: 12, placement: "above", marks: [], linkHref: null },
      activeLink: null,
      activeBlock: { index: 0, kind: "paragraph", blockCount: 1, top: 8, left: 4 },
    })
  })

  it("suppresses bubble and activeLink when canShowSelectionOverlays is false", () => {
    const rangeState = selectText(
      makeState([{ type: "paragraph", content: [{ type: "text", text: "Effect" }] }]),
      1,
      7,
    )

    const linkState = selectText(
      makeState([
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Docs",
              marks: [{ type: "link", attrs: { href: "https://typespace.dev" } }],
            },
          ],
        },
      ]),
      3,
    )

    const zeroGeometry = {
      canShowSelectionOverlays: false,
      measureBubble: () => ({ x: 10, y: 20 }),
      measureLink: () => ({ x: 10, y: 20 }),
      measureSlash: () => ({ x: 0, y: 0 }),
      measureBlock: () => ({ top: 8, left: 4 }),
    }

    const rangeEvent = requireSelectionEvent(buildSelectionEvent(rangeState, zeroGeometry))
    const linkEvent = requireSelectionEvent(buildSelectionEvent(linkState, zeroGeometry))

    expect(rangeEvent.bubble).toBeNull()
    expect(linkEvent.activeLink).toBeNull()
  })

  it("suppresses slash and activeBlock when canShowSlash or canShowActiveBlock is false", () => {
    const state = selectText(
      makeState([{ type: "paragraph", content: [{ type: "text", text: "Hi /call" }] }]),
      9,
    )

    const event = requireSelectionEvent(
      buildSelectionEvent(state, {
        canShowSlash: false,
        canShowActiveBlock: false,
        measureBubble: () => ({ x: 0, y: 0 }),
        measureLink: () => ({ x: 0, y: 0 }),
        measureSlash: () => ({ x: 10, y: 20 }),
        measureBlock: () => ({ top: 8, left: 4 }),
      }),
    )

    expect(event.slash).toBeNull()
    expect(event.activeBlock).toBeNull()
  })
})
