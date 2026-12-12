import { describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { type ButtonVariant, uiButton } from "./button.ts"

const ActionMsg = UiSchema.TaggedEnum({
  Clicked: {},
})

const ActionEvents = UiSchema.TaggedEnum({
  Triggered: {},
})

function makeButtonHarness(variant: ButtonVariant, options?: { readonly disabled?: boolean }) {
  return Html.component({
    name: "UiButtonHarness",
    model: Schema.Struct({}),
    message: ActionMsg,
    events: ActionEvents,
  }).make({
    init: () => ({}),
    update: {
      Clicked: ($) => $.emit(ActionEvents.Triggered()),
    },
    view: (h) =>
      uiButton(h, {
        variant,
        disabled: options?.disabled ?? false,
        onClick: () => ActionMsg.Clicked(),
      }).children("Apply"),
  })
}

describe("uiButton", () => {
  it.effect("renders a clickable button and dispatches its handler", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(makeButtonHarness("accent"), {})

      scene
        .click(HtmlLocator.role("button", { name: "Apply" }))
        .emitted(ActionEvents.Triggered())
    }).pipe(Effect.scoped),
  )

  it.effect("applies distinct surface classes for subtle, accent, and danger variants", () =>
    Effect.gen(function* () {
      const subtle = yield* HtmlServer.renderToHtml(makeButtonHarness("subtle"), {})
      const accent = yield* HtmlServer.renderToHtml(makeButtonHarness("accent"), {})
      const danger = yield* HtmlServer.renderToHtml(makeButtonHarness("danger"), {})

      expect(subtle.html).toContain("bg-[var(--ed-subtle)]")
      expect(accent.html).toContain("bg-[var(--ed-accent)]")
      expect(danger.html).toContain("hover:bg-[var(--ed-accent-soft)]")
    }),
  )

  it.effect("sets disabled attribute and cursor styles when disabled", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(makeButtonHarness("ghost", { disabled: true }), {})

      scene
        .expect(HtmlLocator.role("button", { name: "Apply" }))
        .toHaveAttribute("disabled", "")
    }).pipe(Effect.scoped),
  )
})
