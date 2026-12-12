import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Stream } from "effect"
import { TypespaceDoc, seedPages } from "@typespace/shared/domain/document"
import { EditorAction, EditorEngineService, EditorEvent } from "./contract.ts"
import { editorEngineHeadlessLayer } from "./engine-headless.ts"

function collectEvents<E>(
  count: number,
  run: (engine: EditorEngineService["Service"]) => Effect.Effect<void, E>,
) {
  return Effect.gen(function* () {
    const engine = yield* EditorEngineService

    const fiber = yield* engine.events.pipe(
      Stream.take(count),
      Stream.runCollect,
      Effect.forkChild({ startImmediately: true }),
    )

    yield* run(engine)

    return yield* Fiber.join(fiber)
  })
}

function firstTextLeaf(doc: TypespaceDoc) {
  const leaf = doc.content[0]?.content?.[0]

  if (!leaf || leaf.type !== "text") {
    throw new Error("Expected first inline leaf to be text")
  }

  return leaf
}

function requireSelectionEvent(event: EditorEvent | undefined) {
  if (!event || !EditorEvent.guards.SelectionChanged(event)) {
    throw new Error("Expected SelectionChanged event")
  }

  return event
}

describe("editorEngineHeadlessLayer", () => {
  it.effect("round-trips documents with callout, checklist, and all seedPages", () =>
    Effect.gen(function* () {
      const engine = yield* EditorEngineService

      const results = yield* Effect.forEach(seedPages, (page) =>
        Effect.gen(function* () {
          yield* engine.dispatch(EditorAction.cases.LoadDoc.make({ doc: page.doc }))
          const roundTripped = yield* engine.currentDoc

          return roundTripped.content.map((block) => block.type)
        }),
      )

      expect(results).toEqual(seedPages.map((page) => page.doc.content.map((block) => block.type)))
    }).pipe(Effect.provide(editorEngineHeadlessLayer)),
  )

  it.effect("toggles inline marks and sets/clears links through dispatch", () =>
    Effect.gen(function* () {
      const engine = yield* EditorEngineService

      yield* engine.dispatch(EditorAction.cases.InsertText.make({ text: "Typespace" }))
      yield* engine.dispatch(EditorAction.cases.SelectAll.make({}))
      yield* engine.dispatch(EditorAction.cases.ToggleMark.make({ mark: "bold" }))
      yield* engine.dispatch(EditorAction.cases.ToggleMark.make({ mark: "highlight" }))
      yield* engine.dispatch(EditorAction.cases.SetLink.make({ href: "https://effect.website" }))

      const marked = yield* engine.currentDoc
      const marks = firstTextLeaf(marked).marks ?? []

      expect(marks).toEqual([
        { type: "bold" },
        { type: "highlight" },
        { type: "link", attrs: { href: "https://effect.website" } },
      ])

      yield* engine.dispatch(EditorAction.cases.SetLink.make({ href: "" }))
      yield* engine.dispatch(EditorAction.cases.ToggleMark.make({ mark: "bold" }))

      const afterClear = yield* engine.currentDoc

      expect(firstTextLeaf(afterClear).marks ?? []).toEqual([{ type: "highlight" }])
    }).pipe(Effect.provide(editorEngineHeadlessLayer)),
  )

  it.effect("supports Undo and Redo across text edits and structural block changes", () =>
    Effect.gen(function* () {
      const engine = yield* EditorEngineService

      yield* engine.dispatch(EditorAction.cases.InsertText.make({ text: "Draft" }))
      yield* engine.dispatch(EditorAction.cases.SetBlockType.make({ kind: "callout" }))
      expect((yield* engine.currentDoc).content[0]?.type).toBe("callout")

      yield* engine.dispatch(EditorAction.cases.Undo.make({}))
      expect((yield* engine.currentDoc).content[0]?.type).toBe("paragraph")

      yield* engine.dispatch(EditorAction.cases.Redo.make({}))
      expect((yield* engine.currentDoc).content[0]?.type).toBe("callout")
    }).pipe(Effect.provide(editorEngineHeadlessLayer)),
  )

  it.effect("inserts, moves, duplicates, and deletes blocks via dispatch", () =>
    Effect.gen(function* () {
      const engine = yield* EditorEngineService

      yield* engine.dispatch(EditorAction.cases.InsertText.make({ text: "Intro" }))
      yield* engine.dispatch(
        EditorAction.cases.InsertBlock.make({ kind: "callout", afterBlockIndex: 0 }),
      )
      yield* engine.dispatch(EditorAction.cases.MoveBlock.make({ blockIndex: 1, direction: "up" }))
      yield* engine.dispatch(EditorAction.cases.DuplicateBlock.make({ blockIndex: 0 }))

      expect((yield* engine.currentDoc).content.map((block) => block.type)).toEqual([
        "callout",
        "callout",
        "paragraph",
      ])

      yield* engine.dispatch(EditorAction.cases.DeleteBlock.make({ blockIndex: 0 }))
      expect((yield* engine.currentDoc).content.map((block) => block.type)).toEqual([
        "callout",
        "paragraph",
      ])

      yield* engine.dispatch(EditorAction.cases.ReorderBlock.make({ fromIndex: 0, toIndex: 1 }))
      expect((yield* engine.currentDoc).content.map((block) => block.type)).toEqual([
        "paragraph",
        "callout",
      ])
    }).pipe(Effect.provide(editorEngineHeadlessLayer)),
  )

  it.effect("applies slash items, toggles checklists, and resizes images via dispatch", () =>
    Effect.gen(function* () {
      const engine = yield* EditorEngineService

      yield* engine.dispatch(EditorAction.cases.InsertText.make({ text: "/todo" }))
      yield* engine.dispatch(EditorAction.cases.ApplySlashItem.make({ kind: "checklist_item" }))
      yield* engine.dispatch(EditorAction.cases.ToggleChecklist.make({ blockIndex: 0 }))
      yield* engine.dispatch(
        EditorAction.cases.InsertBlock.make({ kind: "image_block", afterBlockIndex: 0 }),
      )
      yield* engine.dispatch(EditorAction.cases.ResizeImage.make({ blockIndex: 1, widthPct: 70 }))

      const doc = yield* engine.currentDoc

      expect(doc.content[0]).toMatchObject({ type: "checklist_item", attrs: { checked: true } })
      expect(doc.content[1]).toMatchObject({ type: "image_block", attrs: { widthPct: 70 } })
    }).pipe(Effect.provide(editorEngineHeadlessLayer)),
  )

  it.effect("emits DocChanged and slash SelectionChanged when typing a slash query", () =>
    Effect.gen(function* () {
      const events = yield* collectEvents(2, (engine) =>
        engine.dispatch(EditorAction.cases.InsertText.make({ text: "Hello /call" })),
      )

      const slashSelection = requireSelectionEvent(events[1])

      expect(EditorEvent.guards.DocChanged(events[0])).toBe(true)
      expect({ query: slashSelection.slash?.query, bubble: slashSelection.bubble }).toEqual({
        query: "call",
        bubble: null,
      })
    }).pipe(Effect.provide(editorEngineHeadlessLayer)),
  )

  it.effect("emits bubble SelectionChanged when text is selected", () =>
    Effect.gen(function* () {
      const events = yield* collectEvents(3, (engine) =>
        Effect.gen(function* () {
          yield* engine.dispatch(EditorAction.cases.InsertText.make({ text: "Hello /call" }))
          yield* engine.dispatch(EditorAction.cases.SelectAll.make({}))
        }),
      )

      const bubbleSelection = requireSelectionEvent(events[2])

      expect({
        from: bubbleSelection.bubble?.from,
        to: bubbleSelection.bubble?.to,
        slash: bubbleSelection.slash,
      }).toEqual({
        from: 1,
        to: 12,
        slash: null,
      })
    }).pipe(Effect.provide(editorEngineHeadlessLayer)),
  )
})
