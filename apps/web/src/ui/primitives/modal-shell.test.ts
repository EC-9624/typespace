import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { MountModalTrap } from "../mount/a11y-mount.ts"
import { modalShell } from "./modal-shell.ts"

const ModalMsg = UiSchema.TaggedEnum({
  Closed: {},
})

const ModalEvents = UiSchema.TaggedEnum({
  Closed: {},
})

function makeModalHarness() {
  return Html.component({
    name: "ModalShellHarness",
    model: Schema.Struct({}),
    message: ModalMsg,
    events: ModalEvents,
  }).make({
    init: () => ({}),
    update: {
      Closed: ($) => $.emit(ModalEvents.Closed()),
    },
    view: (h) =>
      modalShell(h, {
        label: "Search workspace",
        backdropTestId: "modal-backdrop",
        onBackdropClick: () => ModalMsg.Closed(),
        children: [h.div.children("Modal body")],
      }),
  })
}

describe("modalShell", () => {
  it.effect("renders accessible modal dialog, mounts focus trap, and dismisses on backdrop click", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(makeModalHarness(), {})

      scene
        .expectMount(MountModalTrap({ label: "Search workspace" }))
        .expect(HtmlLocator.role("dialog", { name: "Search workspace" }))
        .toHaveAttribute("aria-modal", "true")
        .click(Locator.text("Modal body"))
        .expectIgnored()
        .click(Locator.testId("modal-backdrop"))
        .emitted(ModalEvents.Closed())
    }).pipe(Effect.scoped),
  )
})
