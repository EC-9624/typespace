import { describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { statusPill } from "./status-pill.ts"

const StatusMsg = UiSchema.TaggedEnum({
  Retried: {},
})

const StatusEvents = UiSchema.TaggedEnum({
  Retried: {},
})

describe("statusPill", () => {
  it.effect("renders a quiet non-interactive indicator with dot or icon", () =>
    Effect.gen(function* () {
      const Harness = Html.component({
        name: "StaticStatusHarness",
        model: Schema.Struct({}),
        message: StatusMsg,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) =>
          h.div.children(
            statusPill(h, {
              label: "Saving…",
              title: "Saving...",
              tone: "accent",
              pulse: true,
              compactLabelOnMobile: true,
            }),
            statusPill(h, {
              label: "Saved",
              title: "Saved",
              icon: "check",
            }),
          ),
      })

      const rendered = yield* HtmlServer.renderToHtml(Harness, {})

      expect(rendered.html).toContain("bg-[var(--ed-accent)] animate-pulse")
      expect(rendered.html).toContain("sr-only sm:not-sr-only")
      expect(rendered.html).toContain("<svg")
    }),
  )

  it.effect("renders a clickable button when onClick is provided", () =>
    Effect.gen(function* () {
      const Harness = Html.component({
        name: "InteractiveStatusHarness",
        model: Schema.Struct({}),
        message: StatusMsg,
        events: StatusEvents,
      }).make({
        init: () => ({}),
        update: {
          Retried: ($) => $.emit(StatusEvents.Retried()),
        },
        view: (h) =>
          statusPill(h, {
            label: "Retry save",
            title: "Save failed. Click to retry.",
            tone: "warning",
            onClick: () => StatusMsg.Retried(),
          }),
      })

      const scene = yield* HtmlScene.make(Harness, {})

      scene
        .expect(Locator.text("Retry save"))
        .toExist()
        .click(HtmlLocator.role("button", { name: "Retry save" }))
        .emitted(StatusEvents.Retried())
    }).pipe(Effect.scoped),
  )
})
