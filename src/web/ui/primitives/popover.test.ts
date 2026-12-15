import { describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html, HtmlServer } from "effect/ui/html"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { MountMenuFocus } from "../mount/a11y-mount.ts"
import { menuPopover, menuRow, menuSectionLabel, popoverSurface } from "./popover.ts"

const MenuMsg = UiSchema.TaggedEnum({
  Picked: { item: Schema.String },
  Hovered: { item: Schema.String },
  Closed: {},
})

const MenuEvents = UiSchema.TaggedEnum({
  Picked: { item: Schema.String },
  Closed: {},
})

describe("popoverSurface", () => {
  it.effect("renders elevated bordered menu surface with role and aria-label", () =>
    Effect.gen(function* () {
      const Harness = Html.component({
        name: "PopoverSurfaceHarness",
        model: Schema.Struct({}),
        message: MenuMsg,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) =>
          popoverSurface(h, {
            role: "menu",
            label: "Block actions",
            className: "w-44 p-1",
          }).children("Item"),
      })

      const rendered = yield* HtmlServer.renderToHtml(Harness, {})

      expect(rendered.html).toContain('role="menu"')
      expect(rendered.html).toContain('aria-label="Block actions"')
      expect(rendered.html).toContain("border-[var(--ed-border)] bg-[var(--ed-elevated)]")
    }),
  )
})

describe("menuPopover", () => {
  it.effect("mounts focus management and closes on Tab keydown", () =>
    Effect.gen(function* () {
      const Harness = Html.component({
        name: "MenuPopoverHarness",
        model: Schema.Struct({}),
        message: MenuMsg,
        events: MenuEvents,
      }).make({
        init: () => ({}),
        update: {
          Picked: ($, payload) => $.emit(MenuEvents.Picked({ item: payload.item })),
          Hovered: ($) => $.model,
          Closed: ($) => $.emit(MenuEvents.Closed()),
        },
        view: (h) =>
          menuPopover(h, {
            label: "Page actions",
            className: "w-44 p-1",
            onClose: () => MenuMsg.Closed(),
          }).children(
            menuRow(h, {
              label: "Rename",
              onClick: () => MenuMsg.Picked({ item: "rename" }),
            }),
          ),
      })

      const scene = yield* HtmlScene.make(Harness, {})

      scene
        .expectMount(MountMenuFocus({}))
        .expect(HtmlLocator.role("menu", { name: "Page actions" }))
        .toExist()
        .keydown(HtmlLocator.role("menu", { name: "Page actions" }), "ArrowDown")
        .expectIgnored()
        .keydown(HtmlLocator.role("menu", { name: "Page actions" }), "Tab")
        .emitted(MenuEvents.Closed())
    }).pipe(Effect.scoped),
  )
})

describe("menuSectionLabel", () => {
  it.effect("renders uppercase muted section heading text", () =>
    Effect.gen(function* () {
      const Harness = Html.component({
        name: "MenuSectionLabelHarness",
        model: Schema.Struct({}),
        message: MenuMsg,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) => menuSectionLabel(h, "Turn into"),
      })

      const rendered = yield* HtmlServer.renderToHtml(Harness, {})

      expect(rendered.html).toContain("Turn into")
      expect(rendered.html).toContain("uppercase tracking-wider")
    }),
  )
})

describe("menuRow", () => {
  it.effect("emits click action for standard menu items and supports disabled state", () =>
    Effect.gen(function* () {
      const Harness = Html.component({
        name: "MenuRowHarness",
        model: Schema.Struct({}),
        message: MenuMsg,
        events: MenuEvents,
      }).make({
        init: () => ({}),
        update: {
          Picked: ($, payload) => $.emit(MenuEvents.Picked({ item: payload.item })),
          Hovered: ($) => $.model,
          Closed: ($) => $.model,
        },
        view: (h) =>
          popoverSurface(h, { role: "menu", label: "Actions" }).children(
            menuRow(h, {
              label: "Duplicate",
              icon: "duplicate",
              onClick: () => MenuMsg.Picked({ item: "duplicate" }),
            }),
            menuRow(h, {
              label: "Move up",
              icon: "arrowUp",
              disabled: true,
              onClick: () => MenuMsg.Picked({ item: "up" }),
            }),
          ),
      })

      const scene = yield* HtmlScene.make(Harness, {})

      scene
        .expect(HtmlLocator.role("menuitem", { name: "Move up" }))
        .toHaveAttribute("disabled", "")
        .click(HtmlLocator.role("menuitem", { name: "Duplicate" }))
        .emitted(MenuEvents.Picked({ item: "duplicate" }))
    }).pipe(Effect.scoped),
  )

  it.effect("supports radio checked state and option rows with description and shortcut hint", () =>
    Effect.gen(function* () {
      const Harness = Html.component({
        name: "MenuRowVariantsHarness",
        model: Schema.Struct({}),
        message: MenuMsg,
        events: MenuEvents,
      }).make({
        init: () => ({}),
        update: {
          Picked: ($, payload) => $.emit(MenuEvents.Picked({ item: payload.item })),
          Hovered: ($) => $.model,
          Closed: ($) => $.model,
        },
        view: (h) =>
          h.div.children(
            menuRow(h, {
              label: "Heading 1",
              icon: "heading1",
              role: "menuitemradio",
              checked: true,
              onClick: () => MenuMsg.Picked({ item: "h1" }),
            }),
            menuRow(h, {
              label: "Callout",
              description: "Highlighted editorial note",
              icon: "callout",
              iconBox: true,
              role: "option",
              active: true,
              hint: "Note",
              onClick: () => MenuMsg.Picked({ item: "callout" }),
              onPointerEnter: () => MenuMsg.Hovered({ item: "callout" }),
            }),
          ),
      })

      const scene = yield* HtmlScene.make(Harness, {})

      scene
        .expect(HtmlLocator.role("menuitemradio", { name: "Heading 1" }))
        .toHaveAttribute("aria-checked", "true")
        .expect(HtmlLocator.role("option"))
        .toHaveAttribute("aria-selected", "true")
        .expect(Locator.text("Note"))
        .toExist()
    }).pipe(Effect.scoped),
  )
})
