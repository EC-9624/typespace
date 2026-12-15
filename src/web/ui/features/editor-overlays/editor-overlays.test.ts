import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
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
        .expect(Locator.text("Text"))
        .toExist()
        .expect(Locator.text("Structure"))
        .toExist()
        .expect(Locator.text("Media"))
        .toExist()
        .click(HtmlLocator.role("option", { name: /Checklist/ }))
        .emitted(EditorOverlaysEvents.SelectedSlashItem({ kind: "checklist_item", from: 2, to: 3 }))
    }).pipe(Effect.scoped),
  )
})

describe("EditorOverlays selection bubble", () => {
  it.effect("renders active mark state and emits ToggledMark on click", () =>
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
        .expect(HtmlLocator.role("button", { name: "B" }))
        .toHaveAttribute("aria-pressed", "true")
        .expect(HtmlLocator.role("button", { name: "I" }))
        .toHaveAttribute("aria-pressed", "false")
        .click(HtmlLocator.role("button", { name: "I" }))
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
        .emitted(EditorOverlaysEvents.SubmittedLink({ href: "typespace.dev" }))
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
})
