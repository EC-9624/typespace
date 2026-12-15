import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { renderUndoToast } from "./undo-toast.ts"

const ToastMsg = UiSchema.TaggedEnum({
  Action: { label: Schema.String },
})

function makeUndoToastScene(visible: boolean) {
  const Harness = Html.component({
    name: "UndoToastHarness",
    model: Schema.Struct({ last: Schema.String }),
    message: ToastMsg,
  }).make({
    init: () => ({ last: "none" }),
    update: ($, msg) => $.evolve({ last: msg.label }),
    view: (h, model) =>
      h.div.children(
        h.div.attr("role", "region").attr("aria-label", "Toast result").children(model.last),
        renderUndoToast(h, {
          visible,
          label: 'Deleted "Quiet Tools"',
          onUndo: () => ToastMsg.Action({ label: "undo" }),
          onDismiss: () => ToastMsg.Action({ label: "dismiss" }),
        }),
      ),
  })

  return HtmlScene.make(Harness, {})
}

describe("renderUndoToast", () => {
  it.effect("renders nothing when hidden", () =>
    Effect.gen(function* () {
      const scene = yield* makeUndoToastScene(false)

      scene.expect(HtmlLocator.role("status")).toBeAbsent()
    }).pipe(Effect.scoped),
  )

  it.effect("triggers undo and dismiss callbacks when visible", () =>
    Effect.gen(function* () {
      const scene = yield* makeUndoToastScene(true)

      scene
        .click(HtmlLocator.role("button", { name: "Undo" }))
        .expect(HtmlLocator.role("region", { name: "Toast result" }))
        .toHaveText("undo")
        .click(HtmlLocator.role("button", { name: "Dismiss undo toast" }))
        .expect(HtmlLocator.role("region", { name: "Toast result" }))
        .toHaveText("dismiss")
    }).pipe(Effect.scoped),
  )
})
