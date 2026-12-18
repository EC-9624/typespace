import { describe, expect, it } from "@effect/vitest"
import { Effect, Exit, Layer, Match, PubSub, Ref, Schema, Scope, Stream } from "effect"
import { Mount, Renderer, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay, HtmlScene, TestHtmlHost } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { PageId, TypespaceDoc } from "../../../shared/domain/document.ts"
import {
  EditorAction,
  EditorEngineService,
  EditorError,
  EditorEvent,
} from "../../editor/contract.ts"
import { editorEngineHeadlessLayer } from "../../editor/engine-headless.ts"
import { DispatchEditorAction, MountProseMirror } from "./editor-mount.ts"

interface StubNode {
  readonly tag: string
  readonly children: Array<StubNode>
  parent: StubNode | null
}

function makeStubHost(): Renderer.Host<StubNode> {
  return {
    createElement: (tag) => ({ tag, children: [], parent: null }),
    createText: () => ({ tag: "#text", children: [], parent: null }),
    setText: () => undefined,
    setAttr: () => undefined,
    setProp: () => undefined,
    insertBefore: (parent, node, ref) => {
      node.parent = parent
      const index = ref === undefined ? -1 : parent.children.indexOf(ref)

      if (index === -1) {
        parent.children.push(node)

        return
      }

      parent.children.splice(index, 0, node)
    },
    remove: (node) => {
      const parent = node.parent

      if (parent) {
        const index = parent.children.indexOf(node)

        if (index !== -1) parent.children.splice(index, 1)
      }

      node.parent = null
    },
    parentOf: (node) => node.parent ?? undefined,
    nextOf: (node) => {
      const parent = node.parent

      if (parent === null) return undefined

      const index = parent.children.indexOf(node)

      return index === -1 ? undefined : parent.children[index + 1]
    },
    setEvents: () => undefined,
    elements: "any",
    controlled: new Set(),
    runsMounts: true,
  }
}

function makeLiveMountLayer<E>(
  engineLayer: Layer.Layer<EditorEngineService, E>,
): Layer.Layer<
  EditorEngineService | Renderer.Renderer | TestHost.TestHost | TestHtmlHost.TestHtmlHost | Html.Host,
  E
> {
  return Layer.mergeAll(
    engineLayer,
    Layer.provideMerge(Renderer.layer(makeStubHost()), TestHost.layer()),
    TestHtmlHost.layer(),
  )
}

function makeDoc(text: string): TypespaceDoc {
  return TypespaceDoc.make({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  })
}

const PageSwitchMsg = UiSchema.TaggedEnum({
  SwitchPage: { pageId: PageId, doc: TypespaceDoc },
  Received: { event: EditorEvent },
})

const PageMountHarness = Html.component({
  name: "PageMountHarness",
  props: Schema.Struct({ pageId: PageId, doc: TypespaceDoc }),
  model: Schema.Struct({
    pageId: PageId,
    doc: TypespaceDoc,
    receivedCount: Schema.Finite,
  }),
  message: PageSwitchMsg,
}).make({
  init: ($) => ({ pageId: $.props.pageId, doc: $.props.doc, receivedCount: 0 }),
  update: ($, msg) =>
    Match.value(msg).pipe(
      Match.tag("SwitchPage", (next) => ({
        pageId: next.pageId,
        doc: next.doc,
        receivedCount: $.model.receivedCount,
      })),
      Match.tag("Received", () => $.evolve({ receivedCount: (n) => n + 1 })),
      Match.exhaustive,
    ),
  view: (h, model) =>
    h.div.onMount(
      MountProseMirror({
        pageId: model.pageId,
        initialDoc: model.doc,
      }).pipe(Mount.map((event) => PageSwitchMsg.Received({ event }))),
    ),
})

describe("DispatchEditorAction", () => {
  it.effect("dispatches EditorActions through DispatchEditorAction Command.Service", () =>
    Effect.gen(function* () {
      const Msg = UiSchema.TaggedEnum({
        TriggerConvert: {},
      })

      const CommandHarness = Html.component({
        name: "CommandHarness",
        model: Schema.Struct({ count: Schema.Finite }),
        message: Msg,
      }).make({
        init: () => ({ count: 0 }),
        update: ($, msg) =>
          Match.value(msg).pipe(
            Match.tag("TriggerConvert", () =>
              $.evolve({ count: (n) => n + 1 }).run(
                DispatchEditorAction.make({
                  action: EditorAction.cases.SetBlockType.make({ kind: "callout", blockIndex: 0 }),
                }),
              ),
            ),
            Match.exhaustive,
          ),
        view: (h, model) =>
          h.button
            .attr("type", "button")
            .on("click", Msg.TriggerConvert())
            .children(`Convert ${model.count}`),
      })

      const play = yield* HtmlPlay.make(CommandHarness, {})
      const engine = yield* EditorEngineService

      yield* play.click("Convert 0")

      const doc = yield* engine.currentDoc

      expect(doc.content[0]?.type).toBe("callout")
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          editorEngineHeadlessLayer,
          DispatchEditorAction.layer.pipe(Layer.provide(editorEngineHeadlessLayer)),
          TestHost.layer(),
          TestHtmlHost.layer(),
        ),
      ),
    ),
  )

  it.effect("recovers non-fatally when engine.dispatch fails with EditorError", () =>
    Effect.gen(function* () {
      const Msg = UiSchema.TaggedEnum({
        Trigger: {},
      })

      const failingEngine = Layer.succeed(
        EditorEngineService,
        EditorEngineService.of({
          attach: () => Effect.void,
          dispatch: () =>
            Effect.fail(new EditorError({ operation: "dispatch", cause: new Error("boom") })),
          currentDoc: Effect.succeed(makeDoc("fallback")),
          events: Stream.empty,
        }),
      )

      const CommandHarness = Html.component({
        name: "FailingCommandHarness",
        model: Schema.Struct({ count: Schema.Finite }),
        message: Msg,
      }).make({
        init: () => ({ count: 0 }),
        update: ($) =>
          $.evolve({ count: (n) => n + 1 }).run(
            DispatchEditorAction.make({
              action: EditorAction.cases.FocusStart.make({}),
            }),
          ),
        view: (h, model) =>
          h.button.attr("type", "button").on("click", Msg.Trigger()).children(`Run ${model.count}`),
      })

      const play = yield* HtmlPlay.make(CommandHarness, {}).pipe(
        Effect.provide(
          Layer.mergeAll(
            failingEngine,
            DispatchEditorAction.layer.pipe(Layer.provide(failingEngine)),
            TestHost.layer(),
            TestHtmlHost.layer(),
          ),
        ),
      )

      yield* play.click("Run 0")
      yield* play.expect(HtmlLocator.role("button", { name: "Run 1" })).toExist()
    }).pipe(Effect.scoped),
  )
})

describe("MountProseMirror", () => {
  it.effect("bridges MountProseMirror events into component messages", () =>
    Effect.gen(function* () {
      const Msg = UiSchema.TaggedEnum({
        Received: { event: EditorEvent },
      })

      const initialDoc = TypespaceDoc.make({ type: "doc", content: [{ type: "paragraph" }] })
      const pageId = PageId.make("page-1")

      const MountHarness = Html.component({
        name: "MountHarness",
        model: Schema.Struct({ status: Schema.String }),
        message: Msg,
      }).make({
        init: () => ({ status: "idle" }),
        update: ($, msg) =>
          $.evolve({
            status: EditorEvent.match(msg.event, {
              DocChanged: (ev) => `doc:${ev.doc.content.length}`,
              SelectionChanged: () => "sel",
              FocusTitleRequested: () => "title",
            }),
          }),
        view: (h, model) =>
          h.div.children(
            h.div.attr("role", "status").children(model.status),
            h.div.onMount(
              MountProseMirror({ pageId, initialDoc }).pipe(
                Mount.map((event) => Msg.Received({ event })),
              ),
            ),
          ),
      })

      const scene = yield* HtmlScene.make(MountHarness, {})

      scene
        .expectMount(MountProseMirror({ pageId, initialDoc }))
        .expect(HtmlLocator.role("status"))
        .toHaveText("idle")
        .mounted(MountProseMirror, EditorEvent.cases.DocChanged.make({ doc: initialDoc }))
        .expect(HtmlLocator.role("status"))
        .toHaveText("doc:1")
    }).pipe(Effect.scoped),
  )

  it.effect("reloads headless engine doc via LoadDoc when pageId changes", () =>
    Effect.gen(function* () {
      const docA = makeDoc("Alpha")
      const docB = makeDoc("Beta")
      const container: StubNode = { tag: "div", children: [], parent: null }

      yield* Effect.gen(function* () {
        const engine = yield* EditorEngineService

        const root = yield* Renderer.mount(
          PageMountHarness,
          { pageId: PageId.make("page-a"), doc: docA },
          container,
        )

        yield* TestHost.settle

        root.send(PageSwitchMsg.SwitchPage({ pageId: PageId.make("page-b"), doc: docB }))
        yield* TestHost.settle

        const loadedB = yield* engine.currentDoc
        expect(loadedB).toEqual(docB)
      }).pipe(Effect.scoped, Effect.provide(makeLiveMountLayer(editorEngineHeadlessLayer)))
    }),
  )

  it.effect("attaches with docId, skips LoadDoc on same pageId, and releases attach scope on unmount", () =>
    Effect.gen(function* () {
      const attachedRef = yield* Ref.make<Array<{ readonly doc: TypespaceDoc; readonly docId: string | undefined }>>([])
      const detachedRef = yield* Ref.make(false)
      const dispatchedRef = yield* Ref.make<Array<EditorAction>>([])
      const pubsub = yield* PubSub.unbounded<EditorEvent>()

      const spyEngineLayer = Layer.succeed(
        EditorEngineService,
        EditorEngineService.of({
          attach: (_node, initialDoc, docId) =>
            Effect.acquireRelease(
              Ref.update(attachedRef, (items) => [...items, { doc: initialDoc, docId }]),
              () => Ref.set(detachedRef, true),
            ),
          dispatch: (action) => Ref.update(dispatchedRef, (items) => [...items, action]),
          currentDoc: Effect.succeed(makeDoc("spy")),
          events: Stream.fromPubSub(pubsub),
        }),
      )

      const firstDoc = makeDoc("First")
      const nextDoc = makeDoc("Next")
      const container: StubNode = { tag: "div", children: [], parent: null }
      const mountScope = yield* Scope.make()

      yield* Effect.gen(function* () {
        const root = yield* Renderer.mount(
          PageMountHarness,
          { pageId: PageId.make("page-1"), doc: firstDoc },
          container,
        ).pipe(Scope.provide(mountScope))

        yield* TestHost.settle

        // Same pageId with updated doc must NOT dispatch LoadDoc.
        root.send(PageSwitchMsg.SwitchPage({ pageId: PageId.make("page-1"), doc: makeDoc("Edited") }))
        yield* TestHost.settle

        expect({
          attached: yield* Ref.get(attachedRef),
          dispatches: (yield* Ref.get(dispatchedRef)).length,
        }).toEqual({ attached: [{ doc: firstDoc, docId: "page-1" }], dispatches: 0 })

        // Switching to a different pageId dispatches LoadDoc with the new docId once.
        root.send(PageSwitchMsg.SwitchPage({ pageId: PageId.make("page-2"), doc: nextDoc }))
        yield* TestHost.settle

        expect(yield* Ref.get(dispatchedRef)).toEqual([
          EditorAction.cases.LoadDoc.make({ doc: nextDoc, docId: "page-2" }),
        ])

        yield* Scope.close(mountScope, Exit.void)
        yield* TestHost.settle

        expect(yield* Ref.get(detachedRef)).toBe(true)
      }).pipe(Effect.provide(makeLiveMountLayer(spyEngineLayer)))
    }),
  )

  it.effect("recovers non-fatally when attach fails with EditorError", () =>
    Effect.gen(function* () {
      const failingAttachLayer = Layer.succeed(
        EditorEngineService,
        EditorEngineService.of({
          attach: () =>
            Effect.fail(new EditorError({ operation: "attach", cause: new Error("attach failed") })),
          dispatch: () => Effect.void,
          currentDoc: Effect.succeed(makeDoc("unused")),
          events: Stream.empty,
        }),
      )

      const container: StubNode = { tag: "div", children: [], parent: null }

      yield* Effect.gen(function* () {
        const root = yield* Renderer.mount(
          PageMountHarness,
          { pageId: PageId.make("page-1"), doc: makeDoc("Start") },
          container,
        )

        yield* TestHost.settle

        expect(root.model()?.pageId).toBe("page-1")
      }).pipe(Effect.scoped, Effect.provide(makeLiveMountLayer(failingAttachLayer)))
    }),
  )

  it.effect("recovers non-fatally when LoadDoc fails with EditorError on page switch", () =>
    Effect.gen(function* () {
      const dispatchCallsRef = yield* Ref.make(0)
      const pubsub = yield* PubSub.unbounded<EditorEvent>()

      const failingLoadLayer = Layer.succeed(
        EditorEngineService,
        EditorEngineService.of({
          attach: () => Effect.void,
          dispatch: () =>
            Ref.update(dispatchCallsRef, (n) => n + 1).pipe(
              Effect.andThen(
                Effect.fail(new EditorError({ operation: "LoadDoc", cause: new Error("load failed") })),
              ),
            ),
          currentDoc: Effect.succeed(makeDoc("unused")),
          events: Stream.fromPubSub(pubsub),
        }),
      )

      const container: StubNode = { tag: "div", children: [], parent: null }

      yield* Effect.gen(function* () {
        const root = yield* Renderer.mount(
          PageMountHarness,
          { pageId: PageId.make("page-1"), doc: makeDoc("First") },
          container,
        )

        yield* TestHost.settle

        root.send(PageSwitchMsg.SwitchPage({ pageId: PageId.make("page-2"), doc: makeDoc("Second") }))
        yield* TestHost.settle

        yield* PubSub.publish(pubsub, EditorEvent.cases.FocusTitleRequested.make({}))
        yield* TestHost.settle

        expect({
          dispatches: yield* Ref.get(dispatchCallsRef),
          received: root.model()?.receivedCount,
        }).toEqual({ dispatches: 1, received: 1 })
      }).pipe(Effect.scoped, Effect.provide(makeLiveMountLayer(failingLoadLayer)))
    }),
  )
})
