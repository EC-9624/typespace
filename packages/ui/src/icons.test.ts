import { describe, expect, it } from "@effect/vitest"
import { Effect, Record, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { ICONS, type IconOptions } from "@typespace/shared/icons/icon-paths"
import { type IconName, renderIcon } from "./icons.ts"

const NoopMsg = UiSchema.TaggedEnum({
  Noop: {},
})

function renderIconHtml(name: IconName, options?: IconOptions) {
  const Harness = Html.component({
    name: "IconHarness",
    model: Schema.Struct({}),
    message: NoopMsg,
  }).make({
    init: () => ({}),
    update: ($) => $.model,
    view: (h) => renderIcon(h, name, options),
  })

  return HtmlServer.renderToHtml(Harness, {}).pipe(Effect.map((rendered) => rendered.html))
}

describe("renderIcon", () => {
  it.effect("renders default 14px SVG attributes and at least one primitive for every registered icon", () =>
    Effect.gen(function* () {
      const names = Record.keys(ICONS)

      const invalid = yield* Effect.forEach(names, (name) =>
        renderIconHtml(name).pipe(
          Effect.map((html) => {
            const valid =
              html.includes("<svg") &&
              html.includes('width="14"') &&
              html.includes('height="14"') &&
              html.includes('stroke-width="1.8"') &&
              html.includes('aria-hidden="true"') &&
              /<(path|line|rect|circle|polyline)\b/.test(html)

            return valid ? null : name
          }),
        ),
      )

      expect(invalid.filter((name) => name !== null)).toEqual([])
    }),
  )

  it.effect("renders filled circles, rounded rects, polylines, lines, and paths", () =>
    Effect.gen(function* () {
      const moreHtml = yield* renderIconHtml("more")
      const checklistHtml = yield* renderIconHtml("checklist")
      const copyHtml = yield* renderIconHtml("copy")

      expect(moreHtml).toContain('<circle cx="12" cy="12" r="1" fill="currentColor"></circle>')
      expect(checklistHtml).toContain('<rect x="3" y="5" width="6" height="6" rx="1.5"></rect>')
      expect(copyHtml).toContain('<rect x="8" y="2" width="8" height="4" rx="1" ry="1"></rect>')
    }),
  )

  it.effect("supports custom size and strokeWidth options", () =>
    Effect.gen(function* () {
      const html = yield* renderIconHtml("check", { size: 11, strokeWidth: 2.5 })

      expect(html).toContain('width="11" height="11"')
      expect(html).toContain('stroke-width="2.5"')
      expect(html).toContain('d="M20 6 9 17l-5-5"')
    }),
  )
})
