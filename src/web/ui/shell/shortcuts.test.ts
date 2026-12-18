import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { AppMessage, AppModel, buildInitialModel } from "./app-model.ts"
import { appShellShortcuts } from "./shortcuts.ts"

const HarnessModel = Schema.Struct({
  app: AppModel,
  lastAction: Schema.String,
})

function makeShortcutHarness(overrides?: Partial<AppModel>) {
  return Html.component({
    name: "ShortcutHarness",
    model: HarnessModel,
    message: AppMessage,
  }).make({
    init: () => ({
      app: { ...buildInitialModel(), ...overrides },
      lastAction: "none",
    }),
    subscriptions: (ctx) => [appShellShortcuts(ctx.model.app)],
    update: ($, msg) => {
      if (AppMessage.guards.OpenedSearchPalette(msg)) {
        return {
          app: { ...$.model.app, searchOpen: true },
          lastAction: msg._tag,
        }
      }

      if (AppMessage.guards.ClosedSearchPalette(msg)) {
        return {
          app: { ...$.model.app, searchOpen: false },
          lastAction: msg._tag,
        }
      }

      if (AppMessage.guards.ClickedToggleSidebar(msg)) {
        return {
          app: { ...$.model.app, sidebarOpen: !$.model.app.sidebarOpen },
          lastAction: msg._tag,
        }
      }

      return { ...$.model, lastAction: msg._tag }
    },
    view: (h, model) => h.div.attr("role", "status").children(model.lastAction),
  })
}

describe("appShellShortcuts", () => {
  it.effect("toggles search palette with Cmd+K and dismisses it on Escape", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(makeShortcutHarness(), {})

      scene
        .fireDocument("keydown", { key: "k", meta: true })
        .expect(HtmlLocator.role("status"))
        .toHaveText("OpenedSearchPalette")
        .fireDocument("keydown", { key: "Escape" })
        .expect(HtmlLocator.role("status"))
        .toHaveText("ClosedSearchPalette")
    }).pipe(Effect.scoped),
  )

  it.effect("dispatches sidebar and save shortcuts and closes search with Cmd+K", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(makeShortcutHarness(), {})

      scene
        .fireDocument("keydown", { key: "k", ctrl: true })
        .fireDocument("keydown", { key: "k", ctrl: true })
        .expect(HtmlLocator.role("status"))
        .toHaveText("ClosedSearchPalette")
        .fireDocument("keydown", { key: "\\", meta: true })
        .expect(HtmlLocator.role("status"))
        .toHaveText("ClickedToggleSidebar")
        .fireDocument("keydown", { key: "s", meta: true })
        .expect(HtmlLocator.role("status"))
        .toHaveText("RequestedSaveNow")
    }).pipe(Effect.scoped),
  )

  it.effect("ignores IME composing, held repeats, AltGr/Shift modifiers, and Escape on desktop", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(makeShortcutHarness(), {})

      scene
        .fireDocument("keydown", { key: "Escape" })
        .expectIgnored()
        .fireDocument("keydown", { key: "k", meta: true, composing: true })
        .expectIgnored()
        .fireDocument("keydown", { key: "k", meta: true, repeat: true })
        .expectIgnored()
        .fireDocument("keydown", { key: "k", ctrl: true, alt: true })
        .expectIgnored()
        .fireDocument("keydown", { key: "\\", meta: true, shift: true })
        .expectIgnored()
        .fireDocument("keydown", { key: "s", ctrl: true, alt: true })
        .expectIgnored()
        .expect(HtmlLocator.role("status"))
        .toHaveText("none")
    }).pipe(Effect.scoped),
  )

  it.effect("gates Cmd+\\ and Cmd+S while searchOpen is true", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(makeShortcutHarness({ searchOpen: true }), {})

      scene
        .fireDocument("keydown", { key: "\\", meta: true })
        .expectIgnored()
        .fireDocument("keydown", { key: "s", meta: true })
        .expectIgnored()
        .expect(HtmlLocator.role("status"))
        .toHaveText("none")
    }).pipe(Effect.scoped),
  )

  it.effect("closes the mobile sidebar drawer on Escape when open", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(
        makeShortcutHarness({ mobileViewport: true, sidebarOpen: true }),
        {},
      )

      scene
        .fireDocument("keydown", { key: "Escape" })
        .expect(HtmlLocator.role("status"))
        .toHaveText("ClickedToggleSidebar")
        .fireDocument("keydown", { key: "Escape" })
        .expectIgnored()
    }).pipe(Effect.scoped),
  )
})
