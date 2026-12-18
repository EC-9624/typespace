import { afterEach, describe, expect, it } from "@effect/vitest"
import { Effect, Exit, Fiber, Scope, Stream } from "effect"
import { TypespaceDoc } from "../../shared/domain/document.ts"
import { EditorAction, EditorError, EditorEvent } from "./contract.ts"
import {
  applyPureStateAction,
  buildSelectionEvent,
  createEditorEngine,
  createStateFromDoc,
  serializeState,
} from "./engine-core.ts"
import {
  firstTextLeaf,
  installFakeDom,
  makeState,
  requireState,
  selectText,
} from "./test-helpers.ts"

const restoreHooks: Array<() => void> = []

afterEach(() => {
  while (restoreHooks.length > 0) {
    const fn = restoreHooks.pop()

    if (fn) fn()
  }
})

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
      const invalidDoc = TypespaceDoc.make({
        type: "doc",
        content: [
          {
            type: "code_block",
            attrs: { language: "TypeScript" },
            content: [{ type: "hard_break" }],
          },
        ],
      })

      const exit = yield* Effect.exit(createStateFromDoc(invalidDoc))

      expect(Exit.isFailure(exit)).toBe(true)

      const failure = yield* Effect.flip(createStateFromDoc(invalidDoc))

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
  it("builds a SelectionChanged event using provided geometry, overlay gates, and optional docId", () => {
    const state = selectText(
      makeState([{ type: "paragraph", content: [{ type: "text", text: "Effect" }] }]),
      1,
      7,
    )

    const event = buildSelectionEvent(
      state,
      {
        measureBubble: () => ({ x: 42, y: 12, placement: "above" }),
        measureLink: () => ({ x: 0, y: 0 }),
        measureSlash: () => ({ x: 0, y: 0 }),
        measureBlock: () => ({ top: 8, left: 4 }),
      },
      "page-42",
    )

    if (!EditorEvent.guards.SelectionChanged(event)) {
      throw new Error("Expected SelectionChanged event")
    }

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

  it("omits activeBlock when canShowActiveBlock is false", () => {
    const state = makeState([{ type: "paragraph", content: [{ type: "text", text: "Idle" }] }])

    const event = buildSelectionEvent(state, {
      canShowActiveBlock: false,
      measureBubble: () => ({ x: 0, y: 0 }),
      measureLink: () => ({ x: 0, y: 0 }),
      measureSlash: () => ({ x: 0, y: 0 }),
      measureBlock: () => ({ top: 8, left: 4 }),
    })

    if (!EditorEvent.guards.SelectionChanged(event)) {
      throw new Error("Expected SelectionChanged event")
    }

    expect(event.activeBlock).toBeNull()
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
    }).pipe(Effect.scoped),
  )

  it.effect("loads initialDoc and docId in default attach and propagates docId onto events", () =>
    Effect.gen(function* () {
      const engine = yield* createEditorEngine()

      const initialDoc = TypespaceDoc.make({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Attached" }] }],
      })

      const env = installFakeDom()
      restoreHooks.push(env.restore)
      const container = document.createElement("div")

      yield* engine.attach(container, initialDoc, "doc-attached")
      const loaded = yield* engine.currentDoc

      const fiber = yield* engine.events.pipe(
        Stream.take(3),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      )

      yield* engine.dispatch(EditorAction.cases.SetBlockType.make({ kind: "blockquote", blockIndex: 0 }))
      yield* engine.dispatch(EditorAction.cases.LoadDoc.make({ doc: initialDoc, docId: "doc-reloaded" }))

      const events = yield* Fiber.join(fiber)

      expect(loaded).toEqual(initialDoc)
      expect(
        events.map((ev) =>
          EditorEvent.match(ev, {
            DocChanged: (changed) => ({ tag: changed._tag, docId: changed.docId }),
            SelectionChanged: (sel) => ({ tag: sel._tag, docId: sel.docId }),
            FocusTitleRequested: () => ({ tag: "FocusTitleRequested", docId: undefined }),
          }),
        ),
      ).toEqual([
        { tag: "DocChanged", docId: "doc-attached" },
        { tag: "SelectionChanged", docId: "doc-attached" },
        { tag: "SelectionChanged", docId: "doc-reloaded" },
      ])
    }).pipe(Effect.scoped),
  )

  it.effect("shuts down the event stream when the engine scope closes", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make()
      const engine = yield* createEditorEngine().pipe(Scope.provide(scope))

      const streamFiber = yield* engine.events.pipe(
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      )

      yield* Scope.close(scope, Exit.void)
      const collected = yield* Fiber.join(streamFiber)

      expect(collected).toEqual([])
    }),
  )
})
