import { describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { iconButton } from "./icon-button.ts"

const ButtonMsg = UiSchema.TaggedEnum({
  Clicked: {},
})

const ButtonEvents = UiSchema.TaggedEnum({
  Activated: {},
})

function makeIconButtonHarness(
  options: Omit<Parameters<typeof iconButton<typeof ButtonMsg.Type>>[1], "onClick">,
) {
  return Html.component({
    name: "IconButtonHarness",
    model: Schema.Struct({}),
    message: ButtonMsg,
    events: ButtonEvents,
  }).make({
    init: () => ({}),
    update: {
      Clicked: ($) => $.emit(ButtonEvents.Activated()),
    },
    view: (h) =>
      iconButton(h, {
        ...options,
        onClick: () => ButtonMsg.Clicked(),
      }),
  })
}

describe("iconButton", () => {
  it.effect("renders accessible icon trigger and emits click events", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(
        makeIconButtonHarness({
          icon: "search",
          label: "Search pages",
          title: "Search pages (Cmd+K)",
          pressed: false,
        }),
        {},
      )

      scene
        .expect(HtmlLocator.role("button", { name: "Search pages" }))
        .toHaveAttribute("title", "Search pages (Cmd+K)")
        .expect(HtmlLocator.role("button", { name: "Search pages" }))
        .toHaveAttribute("aria-pressed", "false")
        .click(HtmlLocator.role("button", { name: "Search pages" }))
        .emitted(ButtonEvents.Activated())
    }).pipe(Effect.scoped),
  )

  it.effect("applies size, active bubble, and rounded styling tokens", () =>
    Effect.gen(function* () {
      const rendered = yield* HtmlServer.renderToHtml(
        makeIconButtonHarness({
          icon: "close",
          label: "Dismiss",
          size: "md",
          tone: "bubble",
          rounded: "full",
          active: true,
        }),
        {},
      )

      expect(rendered.html).toContain("w-7 h-7")
      expect(rendered.html).toContain("rounded-full")
      expect(rendered.html).toContain("bg-[var(--ed-bubble-hover)] text-[var(--ed-accent)]")
    }),
  )

  it.effect("applies grab cursor tokens and maintains 24px minimum target size for xs", () =>
    Effect.gen(function* () {
      const rendered = yield* HtmlServer.renderToHtml(
        makeIconButtonHarness({
          icon: "grip",
          label: "Drag block",
          size: "xs",
          cursor: "grab",
        }),
        {},
      )

      expect(rendered.html).toContain("w-6 h-6")
      expect(rendered.html).toContain("cursor-grab active:cursor-grabbing")
    }),
  )
})
