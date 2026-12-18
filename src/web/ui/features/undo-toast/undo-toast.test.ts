import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { renderUndoToast } from "./undo-toast.ts"

const ToastMsg = UiSchema.TaggedEnum({
  Action: { label: Schema.String },
})

function makeUndoToastScene(options: {
  readonly visible: boolean
  readonly sidebarOpen?: boolean
}) {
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
          visible: options.visible,
          label: 'Deleted "Quiet Tools"',
          ...(options.sidebarOpen !== undefined && { sidebarOpen: options.sidebarOpen }),
          onUndo: () => ToastMsg.Action({ label: "undo" }),
          onDismiss: () => ToastMsg.Action({ label: "dismiss" }),
        }),
      ),
  })

  return HtmlScene.make(Harness, {})
}

describe("renderUndoToast", () => {
  it.effect("keeps a persistent empty status live region and hides the toast region when hidden", () =>
    Effect.gen(function* () {
      const scene = yield* makeUndoToastScene({ visible: false })

      scene
        .expect(HtmlLocator.role("region", { name: "Undo notification" }))
        .toBeAbsent()
        .expect(HtmlLocator.role("status"))
        .toHaveAttribute("aria-live", "polite")
        .expect(HtmlLocator.role("status"))
        .toHaveAttribute("aria-atomic", "true")
        .expect(HtmlLocator.role("status"))
        .toHaveText("")
    }).pipe(Effect.scoped),
  )

  it.effect("announces the deleted label and triggers undo and dismiss callbacks when visible", () =>
    Effect.gen(function* () {
      const scene = yield* makeUndoToastScene({ visible: true })
      const toast = HtmlLocator.role("region", { name: "Undo notification" })

      scene
        .expect(HtmlLocator.role("status"))
        .toHaveText('Deleted "Quiet Tools"')
        .expect(Locator.inside(toast, Locator.text('Deleted "Quiet Tools"')))
        .toExist()
        .click(HtmlLocator.role("button", { name: "Undo" }))
        .expect(HtmlLocator.role("region", { name: "Toast result" }))
        .toHaveText("undo")
        .click(HtmlLocator.role("button", { name: "Dismiss undo toast" }))
        .expect(HtmlLocator.role("region", { name: "Toast result" }))
        .toHaveText("dismiss")
    }).pipe(Effect.scoped),
  )

  it.effect("offsets toast positioning horizontally when sidebarOpen is true", () =>
    Effect.gen(function* () {
      const openScene = yield* makeUndoToastScene({ visible: true, sidebarOpen: true })

      openScene
        .expect(HtmlLocator.role("region", { name: "Undo notification" }))
        .toHaveAttribute("class", /md:left-\[calc\(50%\+120px\)\]/)

      const closedScene = yield* makeUndoToastScene({ visible: true, sidebarOpen: false })

      closedScene
        .expect(HtmlLocator.role("region", { name: "Undo notification" }))
        .toHaveAttribute("class", /^(?!.*md:left-\[calc\(50%\+120px\)\]).*$/)
    }).pipe(Effect.scoped),
  )
})
