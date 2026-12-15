import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { TypespaceDoc } from "../../shared/domain/document.ts"
import { EditorAction, EditorEvent } from "./contract.ts"
import {
  applyPureStateAction,
  buildSelectionEvent,
  createEditorEngine,
  createStateFromDoc,
  serializeState,
} from "./engine-core.ts"
import { firstTextLeaf, makeState, requireState, selectText } from "./test-helpers.ts"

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
})

describe("applyPureStateAction", () => {
  it("applies block and focus actions while returning null for LoadDoc", () => {
    const base = makeState([{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }])

    const asHeading = requireState(
      applyPureStateAction(base, EditorAction.cases.SetBlockType.make({ kind: "heading2", blockIndex: 0 })),
    )

    const focusedEnd = requireState(applyPureStateAction(asHeading, EditorAction.cases.FocusEnd.make({})))

    expect({
      type: focusedEnd.doc.child(0).type.name,
      level: focusedEnd.doc.child(0).attrs.level,
      childCount: focusedEnd.doc.childCount,
    }).toEqual({ type: "heading", level: 2, childCount: 2 })
    expect(
      applyPureStateAction(
        focusedEnd,
        EditorAction.cases.LoadDoc.make({ doc: TypespaceDoc.make({ type: "doc", content: [{ type: "paragraph" }] }) }),
      ),
    ).toBeNull()
  })
})

describe("buildSelectionEvent", () => {
  it("builds a SelectionChanged event using provided geometry and overlay gates", () => {
    const state = selectText(
      makeState([{ type: "paragraph", content: [{ type: "text", text: "Effect" }] }]),
      1,
      7,
    )

    const event = buildSelectionEvent(state, {
      measureBubble: () => ({ x: 42, y: 12, placement: "above" }),
      measureLink: () => ({ x: 0, y: 0 }),
      measureSlash: () => ({ x: 0, y: 0 }),
      measureBlock: () => ({ top: 8, left: 4 }),
    })

    if (!EditorEvent.guards.SelectionChanged(event)) {
      throw new Error("Expected SelectionChanged event")
    }

    expect({
      bubble: event.bubble,
      activeLink: event.activeLink,
      activeBlock: event.activeBlock,
    }).toEqual({
      bubble: { from: 1, to: 7, x: 42, y: 12, placement: "above", marks: [], linkHref: null },
      activeLink: null,
      activeBlock: { index: 0, kind: "paragraph", blockCount: 1, top: 8, left: 4 },
    })
  })
})

describe("createEditorEngine", () => {
  it.effect("invokes onActionApplied hook and updates currentDoc on dispatch", () =>
    Effect.gen(function* () {
      const appliedTags: Array<EditorAction["_tag"]> = []

      const engine = yield* createEditorEngine({
        onActionApplied: (_next, action) => {
          appliedTags.push(action._tag)
        },
      })

      yield* engine.dispatch(EditorAction.cases.SetBlockType.make({ kind: "callout", blockIndex: 0 }))
      const doc = yield* engine.currentDoc

      expect(appliedTags).toEqual(["SetBlockType"])
      expect(doc.content[0]?.type).toBe("callout")
    }),
  )
})
