import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Stream } from "effect"
import { TypespaceDoc, defaultEmptyDoc, seedPages } from "../../shared/domain/document.ts"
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

function requireSelectionEvent(event: EditorEvent | undefined) {
  if (!event || !EditorEvent.guards.SelectionChanged(event)) {
    throw new Error("Expected SelectionChanged event")
  }

  return event
}

describe("editorEngineHeadlessLayer", () => {
  it.effect("round-trips all seedPages through LoadDoc and currentDoc", () =>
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

  it.effect("emits only SelectionChanged (never DocChanged) on LoadDoc", () =>
    Effect.gen(function* () {
      const events = yield* collectEvents(1, (engine) =>
        engine.dispatch(EditorAction.cases.LoadDoc.make({ doc: defaultEmptyDoc() })),
      )

      const selection = requireSelectionEvent(events[0])

      expect({
        tag: events[0]?._tag,
        activeBlockKind: selection.activeBlock?.kind,
        activeLink: selection.activeLink,
      }).toEqual({
        tag: "SelectionChanged",
        activeBlockKind: "paragraph",
        activeLink: null,
      })
    }).pipe(Effect.provide(editorEngineHeadlessLayer)),
  )

  it.effect("applies dispatched actions and reflects them in currentDoc", () =>
    Effect.gen(function* () {
      const engine = yield* EditorEngineService

      yield* engine.dispatch(
        EditorAction.cases.LoadDoc.make({
          doc: TypespaceDoc.make({
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: "Typespace" }] }],
          }),
        }),
      )
      yield* engine.dispatch(EditorAction.cases.SetBlockType.make({ kind: "callout", blockIndex: 0 }))
      yield* engine.dispatch(EditorAction.cases.DuplicateBlock.make({ blockIndex: 0 }))

      const doc = yield* engine.currentDoc

      expect(doc.content.map((block) => block.type)).toEqual(["callout", "callout"])
    }).pipe(Effect.provide(editorEngineHeadlessLayer)),
  )

  it.effect("emits DocChanged then SelectionChanged on edits and SelectionChanged only on selection updates", () =>
    Effect.gen(function* () {
      const engine = yield* EditorEngineService

      yield* engine.dispatch(
        EditorAction.cases.LoadDoc.make({
          doc: TypespaceDoc.make({
            type: "doc",
            content: [
              { type: "paragraph", content: [{ type: "text", text: "First" }] },
              { type: "paragraph", content: [{ type: "text", text: "Hello /call" }] },
            ],
          }),
        }),
      )

      const events = yield* collectEvents(3, (currentEngine) =>
        Effect.gen(function* () {
          yield* currentEngine.dispatch(EditorAction.cases.SetBlockType.make({ kind: "heading2", blockIndex: 0 }))
          yield* currentEngine.dispatch(EditorAction.cases.FocusEnd.make({}))
        }),
      )

      const editSelection = requireSelectionEvent(events[1])
      const focusSelection = requireSelectionEvent(events[2])

      expect(EditorEvent.guards.DocChanged(events[0])).toBe(true)
      expect(editSelection.activeBlock?.kind).toBe("heading2")
      expect({ query: focusSelection.slash?.query, activeBlockIndex: focusSelection.activeBlock?.index }).toEqual({
        query: "call",
        activeBlockIndex: 1,
      })
    }).pipe(Effect.provide(editorEngineHeadlessLayer)),
  )
})
