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

function makeShortcutHarness() {
  return Html.component({
    name: "ShortcutHarness",
    model: HarnessModel,
    message: AppMessage,
  }).make({
    init: () => ({
      app: buildInitialModel(),
      lastAction: "none",
    }),
    subscriptions: ({ model }) => [appShellShortcuts(model.app)],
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

      if (AppMessage.guards.PressedEscape(msg)) {
        return {
          app: { ...$.model.app, searchOpen: false },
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
        .toHaveText("PressedEscape")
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

  it.effect("ignores shortcuts while IME is composing or Escape when search is closed", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(makeShortcutHarness(), {})

      scene
        .fireDocument("keydown", { key: "Escape" })
        .expectIgnored()
        .fireDocument("keydown", { key: "k", meta: true, composing: true })
        .expectIgnored()
        .expect(HtmlLocator.role("status"))
        .toHaveText("none")
    }).pipe(Effect.scoped),
  )
})
