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
import { editorEngineHeadlessLayer } from "../../editor/test-engine.ts"
import { DispatchEditorAction, MountProseMirror, editorLayer } from "./editor-mount.ts"

interface AttachRecord {
  readonly doc: TypespaceDoc
  readonly docId: string | undefined
}

interface SpyEngine {
  readonly attachedRef: Ref.Ref<Array<AttachRecord>>
  readonly detachedRef: Ref.Ref<Array<string | undefined>>
  readonly dispatchedRef: Ref.Ref<Array<EditorAction>>
  readonly traceRef: Ref.Ref<Array<string>>
  readonly pubsub: PubSub.PubSub<EditorEvent>
  readonly layer: Layer.Layer<EditorEngineService>
}

function makeLiveMountLayer<E>(
  engineLayer: Layer.Layer<EditorEngineService, E>,
): Layer.Layer<
  EditorEngineService | Renderer.Renderer | TestHost.TestHost | TestHtmlHost.TestHtmlHost | Html.Host,
  E
> {
  return Layer.mergeAll(
    engineLayer,
    Layer.provideMerge(
      Renderer.layer({ ...TestHost.makeHost(), runsMounts: true }),
      TestHost.layer(),
    ),
    TestHtmlHost.layer(),
  )
}

function makeDoc(text: string): TypespaceDoc {
  return TypespaceDoc.make({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  })
}

function makeSpyEngine(): Effect.Effect<SpyEngine> {
  return Effect.gen(function* () {
    const attachedRef = yield* Ref.make<Array<AttachRecord>>([])
    const detachedRef = yield* Ref.make<Array<string | undefined>>([])
    const dispatchedRef = yield* Ref.make<Array<EditorAction>>([])
    const traceRef = yield* Ref.make<Array<string>>([])
    const pubsub = yield* PubSub.unbounded<EditorEvent>()

    const layer = Layer.succeed(
      EditorEngineService,
      EditorEngineService.of({
        attach: (_node, initialDoc, docId) =>
          Effect.acquireRelease(
            Effect.all([
              Ref.update(attachedRef, (items) => [...items, { doc: initialDoc, docId }]),
              Ref.update(traceRef, (items) => [...items, `attach:${docId ?? ""}`]),
            ]).pipe(Effect.asVoid),
            () =>
              Effect.all([
                Ref.update(detachedRef, (items) => [...items, docId]),
                Ref.update(traceRef, (items) => [...items, `detach:${docId ?? ""}`]),
              ]).pipe(Effect.asVoid),
          ),
        dispatch: (action) =>
          Effect.all([
            Ref.update(dispatchedRef, (items) => [...items, action]),
            Ref.update(traceRef, (items) => [
              ...items,
              EditorAction.guards.FocusStart(action) ? "dispatch:FocusStart" : "dispatch:other",
            ]),
          ]).pipe(Effect.asVoid),
        currentDoc: Effect.succeed(makeDoc("spy")),
        events: Stream.fromPubSub(pubsub),
      }),
    )

    return { attachedRef, detachedRef, dispatchedRef, traceRef, pubsub, layer }
  })
}

const CommandTriggerMsg = UiSchema.TaggedEnum({
  Trigger: {},
})

function makeCommandHarness(action: EditorAction) {
  return Html.component({
    name: "CommandHarness",
    model: Schema.Struct({ count: Schema.Finite }),
    message: CommandTriggerMsg,
  }).make({
    init: () => ({ count: 0 }),
    update: ($) =>
      $.evolve({ count: (n) => n + 1 }).run(DispatchEditorAction.make({ action })),
    view: (h, model) =>
      h.button
        .attr("type", "button")
        .on("click", CommandTriggerMsg.Trigger())
        .children(`Run ${model.count}`),
  })
}

const PageSwitchMsg = UiSchema.TaggedEnum({
  SwitchPage: {
    pageId: PageId,
    doc: TypespaceDoc,
    autoFocus: Schema.optionalKey(Schema.Boolean),
  },
  UnmountEditor: {},
  Received: { event: EditorEvent },
})

const PageMountHarness = Html.component({
  name: "PageMountHarness",
  props: Schema.Struct({
    pageId: PageId,
    doc: TypespaceDoc,
    autoFocus: Schema.optionalKey(Schema.Boolean),
  }),
  model: Schema.Struct({
    pageId: PageId,
    doc: TypespaceDoc,
    autoFocus: Schema.Boolean,
    mounted: Schema.Boolean,
    receivedCount: Schema.Finite,
  }),
  message: PageSwitchMsg,
}).make({
  init: ($) => ({
    pageId: $.props.pageId,
    doc: $.props.doc,
    autoFocus: $.props.autoFocus ?? false,
    mounted: true,
    receivedCount: 0,
  }),
  update: ($, msg) =>
    Match.value(msg).pipe(
      Match.tag("SwitchPage", (next) => ({
        pageId: next.pageId,
        doc: next.doc,
        autoFocus: next.autoFocus ?? false,
        mounted: true,
        receivedCount: $.model.receivedCount,
      })),
      Match.tag("UnmountEditor", () => $.evolve({ mounted: false })),
      Match.tag("Received", () => $.evolve({ receivedCount: (n) => n + 1 })),
      Match.exhaustive,
    ),
  view: (h, model) =>
    model.mounted
      ? h.div
          .key(`prosemirror-${model.pageId}`)
          .onMount(
            MountProseMirror({
              pageId: model.pageId,
              initialDoc: model.doc,
              ...(model.autoFocus && { autoFocus: true }),
            }).pipe(Mount.map((event) => PageSwitchMsg.Received({ event }))),
          )
      : h.div.key("unmounted"),
})

describe("DispatchEditorAction", () => {
  it.effect("dispatches EditorActions through DispatchEditorAction Command.Service", () =>
    Effect.gen(function* () {
      const harness = makeCommandHarness(
        EditorAction.cases.SetBlockType.make({ kind: "callout", blockIndex: 0 }),
      )

      const play = yield* HtmlPlay.make(harness, {})
      const engine = yield* EditorEngineService

      yield* play.click("Run 0")

      const doc = yield* engine.currentDoc

      expect(doc.content[0]?.type).toBe("callout")
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          editorLayer(editorEngineHeadlessLayer),
          TestHost.layer(),
          TestHtmlHost.layer(),
        ),
      ),
    ),
  )

  it.effect("recovers non-fatally when engine.dispatch fails with EditorError", () =>
    Effect.gen(function* () {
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

      const harness = makeCommandHarness(EditorAction.cases.FocusStart.make({}))

      const play = yield* HtmlPlay.make(harness, {}).pipe(
        Effect.provide(
          Layer.mergeAll(editorLayer(failingEngine), TestHost.layer(), TestHtmlHost.layer()),
        ),
      )

      yield* play.click("Run 0")
      yield* play.expect(HtmlLocator.role("button", { name: "Run 1" })).toExist()
    }).pipe(Effect.scoped),
  )
})

describe("editorLayer", () => {
  it.effect("provides EditorEngineService and DispatchEditorAction backed by one shared engine", () =>
    Effect.gen(function* () {
      const loadedDoc = makeDoc("Shared engine")

      const harness = makeCommandHarness(
        EditorAction.cases.LoadDoc.make({ doc: loadedDoc, docId: "page-shared" }),
      )

      const play = yield* HtmlPlay.make(harness, {})
      const engine = yield* EditorEngineService

      yield* play.click("Run 0")

      expect(yield* engine.currentDoc).toEqual(loadedDoc)
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          editorLayer(editorEngineHeadlessLayer),
          TestHost.layer(),
          TestHtmlHost.layer(),
        ),
      ),
    ),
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

  it.effect("remounts cleanly and attaches the new doc when keyed pageId changes", () =>
    Effect.gen(function* () {
      const docA = makeDoc("Alpha")
      const docB = makeDoc("Beta")

      yield* Effect.gen(function* () {
        const engine = yield* EditorEngineService

        const root = yield* TestHost.mount(PageMountHarness, {
          pageId: PageId.make("page-a"),
          doc: docA,
        })

        yield* TestHost.settle

        root.send(PageSwitchMsg.SwitchPage({ pageId: PageId.make("page-b"), doc: docB }))
        yield* TestHost.settle

        expect(yield* engine.currentDoc).toEqual(docB)
      }).pipe(Effect.scoped, Effect.provide(makeLiveMountLayer(editorEngineHeadlessLayer)))
    }),
  )

  it.effect("attaches once per pageId and ignores same-page doc updates", () =>
    Effect.gen(function* () {
      const spy = yield* makeSpyEngine()
      const firstDoc = makeDoc("First")

      yield* Effect.gen(function* () {
        const root = yield* TestHost.mount(PageMountHarness, {
          pageId: PageId.make("page-1"),
          doc: firstDoc,
        })

        yield* TestHost.settle

        root.send(PageSwitchMsg.SwitchPage({ pageId: PageId.make("page-1"), doc: makeDoc("Edited") }))
        yield* TestHost.settle

        expect({
          attached: yield* Ref.get(spy.attachedRef),
          dispatches: (yield* Ref.get(spy.dispatchedRef)).length,
        }).toEqual({
          attached: [{ doc: firstDoc, docId: "page-1" }],
          dispatches: 0,
        })
      }).pipe(Effect.scoped, Effect.provide(makeLiveMountLayer(spy.layer)))
    }),
  )

  it.effect("tears down the previous attach scope and attaches the next doc on keyed page switch", () =>
    Effect.gen(function* () {
      const spy = yield* makeSpyEngine()
      const firstDoc = makeDoc("First")
      const nextDoc = makeDoc("Next")

      yield* Effect.gen(function* () {
        const root = yield* TestHost.mount(PageMountHarness, {
          pageId: PageId.make("page-1"),
          doc: firstDoc,
        })

        yield* TestHost.settle

        root.send(PageSwitchMsg.SwitchPage({ pageId: PageId.make("page-2"), doc: nextDoc }))
        yield* TestHost.settle

        expect({
          attached: yield* Ref.get(spy.attachedRef),
          detached: yield* Ref.get(spy.detachedRef),
        }).toEqual({
          attached: [
            { doc: firstDoc, docId: "page-1" },
            { doc: nextDoc, docId: "page-2" },
          ],
          detached: ["page-1"],
        })
      }).pipe(Effect.scoped, Effect.provide(makeLiveMountLayer(spy.layer)))
    }),
  )

  it.effect("releases the active attach scope on full unmount", () =>
    Effect.gen(function* () {
      const spy = yield* makeSpyEngine()
      const mountScope = yield* Scope.make()

      yield* Effect.gen(function* () {
        yield* TestHost.mount(PageMountHarness, {
          pageId: PageId.make("page-1"),
          doc: makeDoc("Scoped"),
        }).pipe(Scope.provide(mountScope))

        yield* TestHost.settle
        yield* Scope.close(mountScope, Exit.void)
        yield* TestHost.settle

        expect(yield* Ref.get(spy.detachedRef)).toEqual(["page-1"])
      }).pipe(Effect.provide(makeLiveMountLayer(spy.layer)))
    }),
  )

  it.effect("dispatches FocusStart after attach when autoFocus is true", () =>
    Effect.gen(function* () {
      const spy = yield* makeSpyEngine()

      yield* Effect.gen(function* () {
        yield* TestHost.mount(PageMountHarness, {
          pageId: PageId.make("page-1"),
          doc: makeDoc("Titled"),
          autoFocus: true,
        })

        yield* TestHost.settle

        expect({
          trace: yield* Ref.get(spy.traceRef),
          dispatched: yield* Ref.get(spy.dispatchedRef),
        }).toEqual({
          trace: ["attach:page-1", "dispatch:FocusStart"],
          dispatched: [EditorAction.cases.FocusStart.make({})],
        })
      }).pipe(Effect.scoped, Effect.provide(makeLiveMountLayer(spy.layer)))
    }),
  )

  it.effect("streams live EditorEvents while mounted and stops after unmount", () =>
    Effect.gen(function* () {
      const spy = yield* makeSpyEngine()
      const doc = makeDoc("Live")

      yield* Effect.gen(function* () {
        const root = yield* TestHost.mount(PageMountHarness, {
          pageId: PageId.make("page-1"),
          doc,
        })

        yield* TestHost.settle

        yield* PubSub.publish(
          spy.pubsub,
          EditorEvent.cases.DocChanged.make({ doc, docId: "page-1" }),
        )
        yield* TestHost.settle
        const countAfterFirst = root.model()?.receivedCount

        yield* PubSub.publish(spy.pubsub, EditorEvent.cases.FocusTitleRequested.make({}))
        yield* TestHost.settle
        const countBeforeUnmount = root.model()?.receivedCount

        root.send(PageSwitchMsg.UnmountEditor())
        yield* TestHost.settle

        yield* PubSub.publish(spy.pubsub, EditorEvent.cases.FocusTitleRequested.make({}))
        yield* TestHost.settle

        expect({
          countAfterFirst,
          countBeforeUnmount,
          countAfterUnmount: root.model()?.receivedCount,
          detached: yield* Ref.get(spy.detachedRef),
        }).toEqual({
          countAfterFirst: 1,
          countBeforeUnmount: 2,
          countAfterUnmount: 2,
          detached: ["page-1"],
        })
      }).pipe(Effect.scoped, Effect.provide(makeLiveMountLayer(spy.layer)))
    }),
  )

  it.effect("recovers non-fatally when attach fails with EditorError", () =>
    Effect.gen(function* () {
      const attachCallsRef = yield* Ref.make(0)

      const failingAttachLayer = Layer.succeed(
        EditorEngineService,
        EditorEngineService.of({
          attach: () =>
            Ref.update(attachCallsRef, (n) => n + 1).pipe(
              Effect.andThen(
                Effect.fail(
                  new EditorError({ operation: "attach", cause: new Error("attach failed") }),
                ),
              ),
            ),
          dispatch: () => Effect.void,
          currentDoc: Effect.succeed(makeDoc("unused")),
          events: Stream.empty,
        }),
      )

      yield* Effect.gen(function* () {
        const testHost = yield* TestHost.TestHost

        const root = yield* TestHost.mount(PageMountHarness, {
          pageId: PageId.make("page-1"),
          doc: makeDoc("Start"),
        })

        yield* TestHost.settle

        const trees = Array.from(testHost.trees())

        expect({
          attachCalls: yield* Ref.get(attachCallsRef),
          pageId: root.model()?.pageId,
          crashed: trees.map((tree) => tree.crashed()),
        }).toEqual({
          attachCalls: 1,
          pageId: "page-1",
          crashed: [undefined],
        })
      }).pipe(Effect.scoped, Effect.provide(makeLiveMountLayer(failingAttachLayer)))
    }),
  )
})
