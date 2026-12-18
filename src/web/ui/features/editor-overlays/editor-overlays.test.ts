import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { TestClock } from "effect/testing"
import { Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay, HtmlScene, TestHtmlHost } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import {
  ActiveBlockInfo,
  ActiveLinkInfo,
  SelectionBubbleInfo,
  SlashPickerInfo,
} from "../../../editor/contract.ts"
import {
  MountAutoFocus,
  MountMenuFocus,
  MountScrollActiveOption,
  MountToolbarFocus,
} from "../../mount/a11y-mount.ts"
import { EditorOverlays, EditorOverlaysEvents } from "./editor-overlays.ts"

const sampleBubble = SelectionBubbleInfo.make({
  from: 1,
  to: 6,
  x: 120,
  y: 80,
  marks: ["bold"],
  linkHref: "https://effect.website",
})

const sampleSlash = SlashPickerInfo.make({
  query: "",
  from: 2,
  to: 3,
  x: 40,
  y: 120,
  blockIndex: 0,
})

const sampleActiveBlock = ActiveBlockInfo.make({
  index: 1,
  kind: "paragraph",
  blockCount: 3,
  top: 64,
  left: 80,
})

describe("EditorOverlays", () => {
  it.effect("renders grouped BLOCK_REGISTRY categories in the slash picker", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(EditorOverlays, {
        bubble: null,
        activeLink: null,
        slash: sampleSlash,
        activeBlock: null,
        shortcutsEnabled: true,
      })

      scene
        .expectMount(MountScrollActiveOption({ activeIndex: 0 }))
        .expect(HtmlLocator.role("group", { name: "Text" }))
        .toExist()
        .expect(HtmlLocator.role("group", { name: "Structure" }))
        .toExist()
        .expect(HtmlLocator.role("group", { name: "Media" }))
        .toExist()
        .click(HtmlLocator.role("option", { name: /Checklist/ }))
        .emitted(EditorOverlaysEvents.SelectedSlashItem({ kind: "checklist_item", from: 2, to: 3 }))
    }).pipe(Effect.scoped),
  )
})

describe("EditorOverlays selection bubble", () => {
  it.effect("renders active mark state with accessible labels and emits ToggledMark on click", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(EditorOverlays, {
        bubble: sampleBubble,
        activeLink: null,
        slash: null,
        activeBlock: null,
        shortcutsEnabled: true,
      })

      scene
        .expectMount(MountToolbarFocus({}))
        .expect(HtmlLocator.role("button", { name: "Bold" }))
        .toHaveAttribute("aria-pressed", "true")
        .expect(HtmlLocator.role("button", { name: "Italic" }))
        .toHaveAttribute("aria-pressed", "false")
        .click(HtmlLocator.role("button", { name: "Italic" }))
        .emitted(EditorOverlaysEvents.ToggledMark({ mark: "italic" }))
    }).pipe(Effect.scoped),
  )

  it.effect("opens inline link editor and submits or removes links", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(EditorOverlays, {
        bubble: sampleBubble,
        activeLink: null,
        slash: null,
        activeBlock: null,
        shortcutsEnabled: true,
      })

      scene
        .expectMount(MountToolbarFocus({}))
        .click(HtmlLocator.role("button", { name: "Link" }))
        .expectMount(MountAutoFocus({ selectText: true, restoreOnUnmount: true }))
        .expect(HtmlLocator.label("Link URL"))
        .toHaveValue("https://effect.website")
        .type(HtmlLocator.label("Link URL"), "https://typespace.dev")
        .keydown(HtmlLocator.label("Link URL"), "Enter")
        .emitted(EditorOverlaysEvents.SubmittedLink({ href: "https://typespace.dev" }))
        .click(HtmlLocator.role("button", { name: "Link" }))
        .expectMount(MountAutoFocus({ selectText: true, restoreOnUnmount: true }))
        .click(HtmlLocator.role("button", { name: "Unlink" }))
        .emitted(EditorOverlaysEvents.RemovedLink())
    }).pipe(Effect.scoped),
  )

  it.effect("closes the link editor on Escape without emitting", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(EditorOverlays, {
        bubble: sampleBubble,
        activeLink: null,
        slash: null,
        activeBlock: null,
        shortcutsEnabled: true,
      })

      scene
        .expectMount(MountToolbarFocus({}))
        .click(HtmlLocator.role("button", { name: "Link" }))
        .expectMount(MountAutoFocus({ selectText: true, restoreOnUnmount: true }))
        .expect(HtmlLocator.label("Link URL"))
        .toExist()
        .keydown(HtmlLocator.label("Link URL"), "Escape")
        .expect(HtmlLocator.label("Link URL"))
        .toBeAbsent()
    }).pipe(Effect.scoped),
  )

  it.effect("keeps inline link editor open with aria-invalid on invalid URL submission", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(EditorOverlays, {
        bubble: sampleBubble,
        activeLink: null,
        slash: null,
        activeBlock: null,
        shortcutsEnabled: true,
      })

      scene
        .expectMount(MountToolbarFocus({}))
        .click(HtmlLocator.role("button", { name: "Link" }))
        .expectMount(MountAutoFocus({ selectText: true, restoreOnUnmount: true }))
        .type(HtmlLocator.label("Link URL"), "javascript:alert(1)")
        .keydown(HtmlLocator.label("Link URL"), "Enter")
        .expect(HtmlLocator.label("Link URL"))
        .toHaveAttribute("aria-invalid", "true")
        .expect(HtmlLocator.role("alert"))
        .toExist()

      expect(scene.current.emitted).toEqual([])
    }).pipe(Effect.scoped),
  )

  it.effect("re-opens bubble after Escape + deselection and does not resurrect link editor after shortcuts disable", () =>
    Effect.gen(function* () {
      const HarnessMsg = UiSchema.TaggedEnum({
        SetBubble: { present: Schema.Boolean },
        SetShortcuts: { enabled: Schema.Boolean },
      })

      const Harness = Html.component({
        name: "EditorOverlaysLifecycleHarness",
        model: Schema.Struct({
          hasBubble: Schema.Boolean,
          shortcutsEnabled: Schema.Boolean,
        }),
        message: HarnessMsg,
        children: ($) => ({
          overlays: Component.child(EditorOverlays, {
            props: {
              bubble: $.model.hasBubble ? sampleBubble : null,
              activeLink: null,
              slash: null,
              activeBlock: null,
              shortcutsEnabled: $.model.shortcutsEnabled,
            },
          }),
        }),
      }).make({
        init: () => ({ hasBubble: true, shortcutsEnabled: true }),
        update: {
          SetBubble: ($, payload) => $.evolve({ hasBubble: payload.present }),
          SetShortcuts: ($, payload) => $.evolve({ shortcutsEnabled: payload.enabled }),
        },
        view: (h) =>
          h.div.children(
            h.button
              .attr("type", "button")
              .on("click", HarnessMsg.SetBubble({ present: false }))
              .children("Clear bubble"),
            h.button
              .attr("type", "button")
              .on("click", HarnessMsg.SetBubble({ present: true }))
              .children("Show bubble"),
            h.button
              .attr("type", "button")
              .on("click", HarnessMsg.SetShortcuts({ enabled: false }))
              .children("Disable shortcuts"),
            h.button
              .attr("type", "button")
              .on("click", HarnessMsg.SetShortcuts({ enabled: true }))
              .children("Enable shortcuts"),
            h.children.overlays(),
          ),
      })

      const play = yield* HtmlPlay.make(Harness, {})

      // Escape hides bubble, clearing & re-selecting re-opens it.
      yield* play.press("Escape")
      yield* play.expect(HtmlLocator.role("toolbar", { name: "Selection formatting" })).toBeAbsent()
      yield* play.click("Clear bubble")
      yield* TestClock.adjust("0 millis")
      yield* play.click("Show bubble")
      yield* TestClock.adjust("0 millis")
      yield* play.expect(HtmlLocator.role("toolbar", { name: "Selection formatting" })).toExist()

      // Opening link editor then disabling shortcuts clears it permanently.
      yield* play.click(HtmlLocator.role("button", { name: "Link" }))
      yield* play.expect(HtmlLocator.label("Link URL")).toExist()
      yield* play.click("Disable shortcuts")
      yield* TestClock.adjust("0 millis")
      yield* play.click("Enable shortcuts")
      yield* TestClock.adjust("0 millis")
      yield* play.expect(HtmlLocator.label("Link URL")).toBeAbsent()
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(TestHost.layer(), TestHtmlHost.layer()))),
  )
})

describe("EditorOverlays slash picker", () => {
  it.effect("filters grouped items and emits SelectedSlashItem on click", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(EditorOverlays, {
        bubble: null,
        activeLink: null,
        slash: SlashPickerInfo.make({ ...sampleSlash, query: "call" }),
        activeBlock: null,
        shortcutsEnabled: true,
      })

      scene
        .expectMount(MountScrollActiveOption({ activeIndex: 0 }))
        .expect(Locator.text("/call"))
        .toExist()
        .click(HtmlLocator.role("option"))
        .emitted(
          EditorOverlaysEvents.SelectedSlashItem({ kind: "callout", from: 2, to: 3 }),
        )
    }).pipe(Effect.scoped),
  )

  it.effect("renders empty state when no slash items match", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(EditorOverlays, {
        bubble: null,
        activeLink: null,
        slash: SlashPickerInfo.make({ ...sampleSlash, query: "zzzz-missing" }),
        activeBlock: null,
        shortcutsEnabled: true,
      })

      scene
        .expectMount(MountScrollActiveOption({ activeIndex: 0 }))
        .expect(Locator.text("No matching blocks"))
        .toExist()
    }).pipe(Effect.scoped),
  )

  it.effect("navigates slash items with ArrowDown, ArrowUp, Enter, and Escape", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(EditorOverlays, {
        bubble: null,
        activeLink: null,
        slash: sampleSlash,
        activeBlock: null,
        shortcutsEnabled: true,
      })

      scene
        .expectMount(MountScrollActiveOption({ activeIndex: 0 }))
        .fireDocument("keydown", { key: "ArrowDown" })
        .fireDocument("keydown", { key: "ArrowDown" })
        .fireDocument("keydown", { key: "ArrowUp" })
        .fireDocument("keydown", { key: "Enter" })
        .emitted(EditorOverlaysEvents.SelectedSlashItem({ kind: "heading1", from: 2, to: 3 }))
        .fireDocument("keydown", { key: "Escape" })
        .emitted(EditorOverlaysEvents.ClosedSlash())
    }).pipe(Effect.scoped),
  )
})

describe("EditorOverlays active link pill", () => {
  it.effect("renders a clickable external link with edit and unlink actions", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(EditorOverlays, {
        bubble: null,
        activeLink: ActiveLinkInfo.make({
          from: 6,
          to: 12,
          href: "https://effect.website",
          x: 120,
          y: 90,
          placement: "below",
        }),
        slash: null,
        activeBlock: null,
        shortcutsEnabled: true,
      })

      scene
        .expect(HtmlLocator.role("link", { name: "effect.website" }))
        .toHaveAttribute("href", "https://effect.website")
        .expect(HtmlLocator.role("link", { name: "effect.website" }))
        .toHaveAttribute("target", "_blank")
        .click(HtmlLocator.role("button", { name: "Edit link" }))
        .expectMount(MountAutoFocus({ selectText: true, restoreOnUnmount: true }))
        .type(HtmlLocator.label("Link URL"), "typespace.dev")
        .keydown(HtmlLocator.label("Link URL"), "Enter")
        .emitted(EditorOverlaysEvents.SubmittedLink({ href: "https://typespace.dev" }))
        .click(HtmlLocator.role("button", { name: "Remove link" }))
        .emitted(EditorOverlaysEvents.RemovedLink())
    }).pipe(Effect.scoped),
  )
})

describe("EditorOverlays block gutter", () => {
  it.effect("opens block menu and emits Turn into and block actions", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(EditorOverlays, {
        bubble: null,
        activeLink: null,
        slash: null,
        activeBlock: sampleActiveBlock,
        shortcutsEnabled: true,
      })

      scene
        .click(HtmlLocator.role("button", { name: "Block options" }))
        .expectMount(MountMenuFocus({}))
        .expect(HtmlLocator.role("menuitemradio", { name: "Paragraph" }))
        .toHaveAttribute("aria-checked", "true")
        .expect(HtmlLocator.role("menuitemradio", { name: "Checklist" }))
        .toHaveAttribute("aria-checked", "false")
        .expect(HtmlLocator.role("menuitemradio", { name: "Code Block" }))
        .toHaveAttribute("aria-checked", "false")
        .click(HtmlLocator.role("menuitemradio", { name: "Heading 2" }))
        .emitted(EditorOverlaysEvents.ConvertedBlock({ blockIndex: 1, kind: "heading2" }))
        .click(HtmlLocator.role("button", { name: "Block options" }))
        .expectMount(MountMenuFocus({}))
        .click(HtmlLocator.role("menuitemradio", { name: "Code Block" }))
        .emitted(EditorOverlaysEvents.ConvertedBlock({ blockIndex: 1, kind: "code_block" }))
        .click(HtmlLocator.role("button", { name: "Block options" }))
        .expectMount(MountMenuFocus({}))
        .click(HtmlLocator.role("menuitem", { name: "Move up" }))
        .emitted(EditorOverlaysEvents.MovedBlock({ blockIndex: 1, direction: "up" }))
    }).pipe(Effect.scoped),
  )

  it.effect("disables Move up at top boundary and Move down at bottom boundary", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(EditorOverlays, {
        bubble: null,
        activeLink: null,
        slash: null,
        activeBlock: ActiveBlockInfo.make({
          index: 0,
          kind: "image_block",
          blockCount: 1,
          top: 20,
          left: 80,
        }),
        shortcutsEnabled: true,
      })

      scene
        .click(HtmlLocator.role("button", { name: "Block options" }))
        .expectMount(MountMenuFocus({}))
        .expect(HtmlLocator.role("menuitem", { name: "Move up" }))
        .toHaveAttribute("disabled", "")
        .expect(HtmlLocator.role("menuitem", { name: "Move down" }))
        .toHaveAttribute("disabled", "")
        .expect(Locator.text("Turn into"))
        .toBeAbsent()
    }).pipe(Effect.scoped),
  )

  it.effect("emits AddedBlock from + gutter button and closes block menu on backdrop click", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(EditorOverlays, {
        bubble: null,
        activeLink: null,
        slash: null,
        activeBlock: sampleActiveBlock,
        shortcutsEnabled: true,
      })

      scene
        .click(HtmlLocator.role("button", { name: "Add block" }))
        .emitted(EditorOverlaysEvents.AddedBlock({ blockIndex: 1 }))
        .click(HtmlLocator.role("button", { name: "Block options" }))
        .expectMount(MountMenuFocus({}))
        .expect(Locator.testId("block-menu-backdrop"))
        .toExist()
        .click(Locator.testId("block-menu-backdrop"))
        .expect(Locator.testId("block-menu-backdrop"))
        .toBeAbsent()
    }).pipe(Effect.scoped),
  )

  it.effect("suppresses block menu backdrop when slash picker or selection bubble becomes visible", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(EditorOverlays, {
        bubble: null,
        activeLink: null,
        slash: null,
        activeBlock: sampleActiveBlock,
        shortcutsEnabled: true,
      })

      scene
        .click(HtmlLocator.role("button", { name: "Block options" }))
        .expectMount(MountMenuFocus({}))
        .expect(Locator.testId("block-menu-backdrop"))
        .toExist()
        .props({
          bubble: sampleBubble,
          activeLink: null,
          slash: null,
          activeBlock: sampleActiveBlock,
          shortcutsEnabled: true,
        })
        .expectMount(MountToolbarFocus({}))
        .expect(Locator.testId("block-menu-backdrop"))
        .toBeAbsent()
    }).pipe(Effect.scoped),
  )
})
