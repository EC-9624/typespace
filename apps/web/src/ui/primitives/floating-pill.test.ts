import { describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { type FloatingPillOptions, floatingPill } from "./floating-pill.ts"

const NoopMsg = UiSchema.TaggedEnum({
  Noop: {},
})

function renderPillHtml(options?: FloatingPillOptions) {
  const Harness = Html.component({
    name: "FloatingPillHarness",
    model: Schema.Struct({}),
    message: NoopMsg,
  }).make({
    init: () => ({}),
    update: ($) => $.model,
    view: (h) => floatingPill(h, options).children("Bubble content"),
  })

  return HtmlServer.renderToHtml(Harness, {}).pipe(Effect.map((rendered) => rendered.html))
}

describe("floatingPill", () => {
  it.effect("renders dark transient bar surface with pop motion by default", () =>
    Effect.gen(function* () {
      const html = yield* renderPillHtml({ className: "px-2 py-1" })

      expect(html).toContain("typespace-pop")
      expect(html).toContain("rounded-lg")
      expect(html).toContain("bg-[var(--ed-bubble-bg)]")
    }),
  )

  it.effect("supports pill rounding, toast motion, and status role", () =>
    Effect.gen(function* () {
      const html = yield* renderPillHtml({
        rounded: "full",
        motion: "toast",
        role: "status",
      })

      expect(html).toContain('role="status"')
      expect(html).toContain("typespace-toast-in")
      expect(html).toContain("rounded-full")
    }),
  )
})
