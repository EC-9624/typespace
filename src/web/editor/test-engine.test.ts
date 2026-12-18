import { afterEach, describe, expect, it } from "@effect/vitest"
import { Effect, Exit, Fiber, Layer, Scope, Stream } from "effect"
import { TypespaceDoc, defaultEmptyDoc, seedPages } from "../../shared/domain/document.ts"
import { EditorAction, EditorEngineService, EditorError, EditorEvent } from "./contract.ts"
import { editorEngineHeadlessLayer } from "./test-engine.ts"
import { installFakeDom } from "./test-helpers.ts"

const restoreHooks: Array<() => void> = []

afterEach(() => {
  while (restoreHooks.length > 0) {
    const fn = restoreHooks.pop()

    if (fn) fn()
  }
})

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
  it.effect("round-trips all seedPages and rich TypespaceDocs with full deep equality", () =>
    Effect.gen(function* () {
      const engine = yield* EditorEngineService

      const results = yield* Effect.forEach(seedPages, (page) =>
        Effect.gen(function* () {
          yield* engine.dispatch(EditorAction.cases.LoadDoc.make({ doc: page.doc, docId: page.id }))

          return yield* engine.currentDoc
        }),
      )

      const fullDoc = TypespaceDoc.make({
        type: "doc",
        content: [
          { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Section" }] },
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Intro " },
              { type: "text", text: "code", marks: [{ type: "code" }] },
              { type: "hard_break" },
              {
                type: "text",
                text: "Docs",
                marks: [{ type: "link", attrs: { href: "https://typespace.dev" } }],
              },
            ],
          },
          {
            type: "checklist_item",
            attrs: { checked: true },
            content: [{ type: "text", text: "Verified" }],
          },
          { type: "horizontal_rule" },
          {
            type: "image_block",
            attrs: { src: "/media/ws-1/img.png", caption: "Preview", widthPct: 90 },
          },
        ],
      })

      yield* engine.dispatch(EditorAction.cases.LoadDoc.make({ doc: fullDoc, docId: "full-doc" }))
      const roundTrippedFull = yield* engine.currentDoc

      expect(results).toEqual(seedPages.map((page) => page.doc))
      expect(roundTrippedFull).toEqual(fullDoc)
    }).pipe(Effect.provide(editorEngineHeadlessLayer)),
  )

  it.effect("emits only SelectionChanged (never DocChanged) with docId on LoadDoc", () =>
    Effect.gen(function* () {
      const events = yield* collectEvents(1, (engine) =>
        engine.dispatch(
          EditorAction.cases.LoadDoc.make({ doc: defaultEmptyDoc(), docId: "page-1" }),
        ),
      )

      const selection = requireSelectionEvent(events[0])

      expect({
        tag: events[0]?._tag,
        docId: selection.docId,
        activeBlockKind: selection.activeBlock?.kind,
        activeLink: selection.activeLink,
      }).toEqual({
        tag: "SelectionChanged",
        docId: "page-1",
        activeBlockKind: "paragraph",
        activeLink: null,
      })
    }).pipe(Effect.provide(editorEngineHeadlessLayer)),
  )

  it.effect("loads initialDoc and docId on headless attach and tags subsequent events", () =>
    Effect.gen(function* () {
      const engine = yield* EditorEngineService

      const initialDoc = TypespaceDoc.make({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Mounted" }] }],
      })

      const env = installFakeDom()
      restoreHooks.push(env.restore)
      const container = document.createElement("div")

      yield* engine.attach(container, initialDoc, "page-attach")
      const docAfterAttach = yield* engine.currentDoc

      const events = yield* collectEvents(2, (currentEngine) =>
        currentEngine.dispatch(EditorAction.cases.SetBlockType.make({ kind: "callout", blockIndex: 0 })),
      )

      expect(docAfterAttach).toEqual(initialDoc)
      expect(
        events.map((ev) =>
          EditorEvent.match(ev, {
            DocChanged: (changed) => ({ tag: changed._tag, docId: changed.docId }),
            SelectionChanged: (sel) => ({ tag: sel._tag, docId: sel.docId }),
            FocusTitleRequested: () => ({ tag: "FocusTitleRequested", docId: undefined }),
          }),
        ),
      ).toEqual([
        { tag: "DocChanged", docId: "page-attach" },
        { tag: "SelectionChanged", docId: "page-attach" },
      ])
    }).pipe(Effect.scoped, Effect.provide(editorEngineHeadlessLayer)),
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
          docId: "page-edit",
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
      expect({
        docId: focusSelection.docId,
        query: focusSelection.slash?.query,
        activeBlockIndex: focusSelection.activeBlock?.index,
      }).toEqual({
        docId: "page-edit",
        query: "call",
        activeBlockIndex: 1,
      })
    }).pipe(Effect.provide(editorEngineHeadlessLayer)),
  )

  it.effect("normalizes empty docs on attach and fails with EditorError on invalid LoadDoc content", () =>
    Effect.gen(function* () {
      const engine = yield* EditorEngineService
      const emptyDoc: TypespaceDoc = { type: "doc", content: [] }
      const env = installFakeDom()
      restoreHooks.push(env.restore)
      const container = document.createElement("div")

      yield* engine.attach(container, emptyDoc)

      const normalized = yield* engine.currentDoc

      const error = yield* Effect.flip(
        engine.dispatch(
          EditorAction.cases.LoadDoc.make({
            doc: TypespaceDoc.make({
              type: "doc",
              content: [
                {
                  type: "code_block",
                  attrs: { language: "TypeScript" },
                  content: [{ type: "text", text: "bad", marks: [{ type: "bold" }] }],
                },
              ],
            }),
          }),
        ),
      )

      expect(normalized).toEqual(defaultEmptyDoc())
      expect(error).toBeInstanceOf(EditorError)
    }).pipe(Effect.scoped, Effect.provide(editorEngineHeadlessLayer)),
  )

  it.effect("emits no events when a dispatched action is a no-op", () =>
    Effect.gen(function* () {
      const engine = yield* EditorEngineService

      yield* engine.dispatch(
        EditorAction.cases.LoadDoc.make({
          doc: TypespaceDoc.make({
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: "Only block" }] }],
          }),
          docId: "page-noop",
        }),
      )

      const events = yield* collectEvents(1, (currentEngine) =>
        Effect.gen(function* () {
          yield* currentEngine.dispatch(
            EditorAction.cases.MoveBlock.make({ blockIndex: 0, direction: "up" }),
          )
          yield* currentEngine.dispatch(EditorAction.cases.FocusEnd.make({}))
        }),
      )

      const onlyEvent = requireSelectionEvent(events[0])

      expect(events.length).toBe(1)
      expect(onlyEvent.docId).toBe("page-noop")
    }).pipe(Effect.provide(editorEngineHeadlessLayer)),
  )

  it.effect("clears docId on subsequent events when LoadDoc omits docId", () =>
    Effect.gen(function* () {
      const engine = yield* EditorEngineService

      yield* engine.dispatch(
        EditorAction.cases.LoadDoc.make({ doc: defaultEmptyDoc(), docId: "page-1" }),
      )

      const events = yield* collectEvents(3, (currentEngine) =>
        Effect.gen(function* () {
          yield* currentEngine.dispatch(EditorAction.cases.LoadDoc.make({ doc: defaultEmptyDoc() }))
          yield* currentEngine.dispatch(
            EditorAction.cases.SetBlockType.make({ kind: "callout", blockIndex: 0 }),
          )
        }),
      )

      const loadSelection = requireSelectionEvent(events[0])
      const editSelection = requireSelectionEvent(events[2])

      expect(loadSelection.docId).toBeUndefined()
      expect(EditorEvent.guards.DocChanged(events[1]) ? events[1].docId : "unexpected").toBeUndefined()
      expect(editSelection.docId).toBeUndefined()
    }).pipe(Effect.provide(editorEngineHeadlessLayer)),
  )

  it.effect("shuts down the event stream when the layer scope closes", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make()
      const services = yield* Layer.buildWithScope(editorEngineHeadlessLayer, scope)

      const collected = yield* Effect.gen(function* () {
        const engine = yield* EditorEngineService

        const streamFiber = yield* engine.events.pipe(
          Stream.runCollect,
          Effect.forkChild({ startImmediately: true }),
        )

        yield* Scope.close(scope, Exit.void)

        return yield* Fiber.join(streamFiber)
      }).pipe(Effect.provide(services))

      expect(collected).toEqual([])
    }),
  )
})
