import { describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { uiButton } from "./button.ts"

const ActionMsg = UiSchema.TaggedEnum({
  Clicked: {},
})

const ActionEvents = UiSchema.TaggedEnum({
  Triggered: {},
})

function makeButtonHarness(
  options: Omit<Parameters<typeof uiButton<typeof ActionMsg.Type>>[1], "onClick">,
) {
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
        ...options,
        onClick: () => ActionMsg.Clicked(),
      }).children("Apply"),
  })
}

describe("uiButton", () => {
  it.effect("renders a clickable button and dispatches its handler", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(makeButtonHarness({ variant: "accent" }), {})

      scene
        .click(HtmlLocator.role("button", { name: "Apply" }))
        .emitted(ActionEvents.Triggered())
    }).pipe(Effect.scoped),
  )

  it.effect("applies distinct surface classes for ghost, subtle, and accent variants", () =>
    Effect.gen(function* () {
      const ghost = yield* HtmlServer.renderToHtml(makeButtonHarness({ variant: "ghost" }), {})
      const subtle = yield* HtmlServer.renderToHtml(makeButtonHarness({ variant: "subtle" }), {})
      const accent = yield* HtmlServer.renderToHtml(makeButtonHarness({ variant: "accent" }), {})

      expect(ghost.html).toContain("text-[var(--ed-ink-2)]")
      expect(subtle.html).toContain("bg-[var(--ed-subtle)]")
      expect(accent.html).toContain("bg-[var(--ed-accent-bg)] text-[var(--ed-accent-ink)]")
    }),
  )

  it.effect("renders type button, aria-label, and title attributes", () =>
    Effect.gen(function* () {
      const rendered = yield* HtmlServer.renderToHtml(
        makeButtonHarness({
          variant: "ghost",
          label: "Apply link",
          title: "Apply link (Enter)",
        }),
        {},
      )

      expect(rendered.html).toContain('type="button"')
      expect(rendered.html).toContain('aria-label="Apply link"')
      expect(rendered.html).toContain('title="Apply link (Enter)"')
    }),
  )

  it.effect("suppresses clicks and applies disabled styling when disabled", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(
        makeButtonHarness({ variant: "accent", disabled: true }),
        {},
      )

      scene
        .expect(HtmlLocator.role("button", { name: "Apply" }))
        .toHaveAttribute("disabled", "")
        .fire(HtmlLocator.role("button", { name: "Apply" }), "click")
        .expectIgnored()
    }).pipe(Effect.scoped),
  )

  it.effect("applies size, align, and rounded utility classes", () =>
    Effect.gen(function* () {
      const rendered = yield* HtmlServer.renderToHtml(
        makeButtonHarness({
          variant: "subtle",
          size: "md",
          align: "between",
          rounded: "lg",
        }),
        {},
      )

      expect(rendered.html).toContain("h-8 px-2 text-xs")
      expect(rendered.html).toContain("justify-between text-left")
      expect(rendered.html).toContain("rounded-lg")
    }),
  )
})
