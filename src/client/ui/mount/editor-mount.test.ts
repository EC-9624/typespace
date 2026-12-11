import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Match, Schema } from "effect"
import { Mount, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay, HtmlScene, TestHtmlHost } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { PageId, TypespaceDoc } from "../../../shared/domain/document.ts"
import { EditorAction, EditorEngineService, EditorEvent } from "../../editor/contract.ts"
import { editorEngineHeadlessLayer } from "../../editor/engine-headless.ts"
import { DispatchEditorAction, MountProseMirror } from "./editor-mount.ts"

function firstTextLeaf(doc: TypespaceDoc) {
  const leaf = doc.content[0]?.content?.[0]

  if (!leaf || leaf.type !== "text") {
    throw new Error("Expected first inline leaf to be text")
  }

  return leaf
}

describe("DispatchEditorAction", () => {
  it.effect("dispatches EditorActions through DispatchEditorAction Command.Service", () =>
    Effect.gen(function* () {
      const Msg = UiSchema.TaggedEnum({
        TriggerInsert: { text: Schema.String },
      })

      const CommandHarness = Html.component({
        name: "CommandHarness",
        model: Schema.Struct({ count: Schema.Finite }),
        message: Msg,
      }).make({
        init: () => ({ count: 0 }),
        update: ($, msg) =>
          Match.value(msg).pipe(
            Match.tag("TriggerInsert", (insert) =>
              $.evolve({ count: (n) => n + 1 }).run(
                DispatchEditorAction.make({
                  action: EditorAction.cases.InsertText.make({ text: insert.text }),
                }),
              ),
            ),
            Match.exhaustive,
          ),
        view: (h, model) =>
          h.button
            .attr("type", "button")
            .on("click", Msg.TriggerInsert({ text: "Via command" }))
            .children(`Insert ${model.count}`),
      })

      const play = yield* HtmlPlay.make(CommandHarness, {})
      const engine = yield* EditorEngineService

      yield* play.click("Insert 0")

      const doc = yield* engine.currentDoc

      expect(firstTextLeaf(doc).text).toBe("Via command")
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
})
