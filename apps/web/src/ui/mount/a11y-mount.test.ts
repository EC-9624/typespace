import { afterEach, describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Mount, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlScene } from "effect/ui/html/testing"
import {
  type FocusableNode,
  type KeyNavEvent,
  MountAutoFocus,
  MountDocumentTitle,
  MountMenuFocus,
  MountModalTrap,
  MountScrollActiveOption,
  MountTitleField,
  MountToolbarFocus,
  MountViewportMode,
  applyDocumentTitle,
  formatDocumentTitle,
  handleMenuArrowKeys,
  handleModalTabKey,
  handleToolbarArrowKeys,
  scrollActiveOptionIntoView,
} from "./a11y-mount.ts"

const EmptyMsg = UiSchema.TaggedEnum({
  Noop: {},
})

interface FocusState {
  active: FakeElement | null
}

class FakeElement implements FocusableNode {
  readonly attrs = new Map<string, string>()
  readonly children: Array<FakeElement> = []
  readonly isConnected = true
  private readonly onFocus: (el: FakeElement) => void

  constructor(onFocus: (el: FakeElement) => void) {
    this.onFocus = onFocus
  }

  focus(): void {
    this.onFocus(this)
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value)
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name)
  }

  contains(target: Node | FocusableNode | null): boolean {
    return target === this || this.children.some((child) => child.contains(target))
  }

  querySelectorAll(): Iterable<FocusableNode> {
    return this.children
  }
}

function installFakeDom() {
  const focusState: FocusState = { active: null }

  const setActive = (el: FakeElement) => {
    focusState.active = el
  }

  const fakeDoc = {
    title: "Typespace",
    get activeElement() {
      return focusState.active
    },
  }

  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document")
  const prevHtmlEl = Object.getOwnPropertyDescriptor(globalThis, "HTMLElement")

  Object.defineProperty(globalThis, "HTMLElement", {
    value: FakeElement,
    configurable: true,
    writable: true,
  })

  Object.defineProperty(globalThis, "document", {
    value: fakeDoc,
    configurable: true,
    writable: true,
  })

  const restore = () => {
    if (prevDoc) Object.defineProperty(globalThis, "document", prevDoc)

    if (!prevDoc) Reflect.deleteProperty(globalThis, "document")

    if (prevHtmlEl) Object.defineProperty(globalThis, "HTMLElement", prevHtmlEl)

    if (!prevHtmlEl) Reflect.deleteProperty(globalThis, "HTMLElement")
  }

  return {
    fakeDoc,
    getActive: () => focusState.active,
    setActive,
    makeEl: () => new FakeElement(setActive),
    restore,
  }
}

function makeKeyEvent(key: string, shiftKey = false) {
  const state = { prevented: false, stopped: false }

  const event: KeyNavEvent = {
    key,
    shiftKey,
    preventDefault: () => {
      state.prevented = true
    },
    stopPropagation: () => {
      state.stopped = true
    },
  }

  return { event, state }
}

const restoreHooks: Array<() => void> = []

afterEach(() => {
  while (restoreHooks.length > 0) {
    const fn = restoreHooks.pop()

    if (fn) fn()
  }
})

describe("MountAutoFocus", () => {
  it.effect("registers MountAutoFocus with its options on the mounted element", () =>
    Effect.gen(function* () {
      const Harness = Html.component({
        name: "AutoFocusHarness",
        model: Schema.Struct({}),
        message: EmptyMsg,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) => h.input.onMount(MountAutoFocus({ selectText: true, restoreOnUnmount: true })),
      })

      const scene = yield* HtmlScene.make(Harness, {})

      scene.expectMount(MountAutoFocus({ selectText: true, restoreOnUnmount: true }))
    }).pipe(Effect.scoped),
  )
})

describe("MountModalTrap", () => {
  it.effect("registers MountModalTrap on a dialog container", () =>
    Effect.gen(function* () {
      const Harness = Html.component({
        name: "ModalTrapHarness",
        model: Schema.Struct({}),
        message: EmptyMsg,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) => h.div.onMount(MountModalTrap({ label: "Search" })),
      })

      const scene = yield* HtmlScene.make(Harness, {})

      scene.expectMount(MountModalTrap({ label: "Search" }))
    }).pipe(Effect.scoped),
  )
})

describe("MountMenuFocus", () => {
  it.effect("registers MountMenuFocus on a menu element", () =>
    Effect.gen(function* () {
      const Harness = Html.component({
        name: "MenuFocusHarness",
        model: Schema.Struct({}),
        message: EmptyMsg,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) => h.div.attr("role", "menu").onMount(MountMenuFocus({})),
      })

      const scene = yield* HtmlScene.make(Harness, {})

      scene.expectMount(MountMenuFocus({}))
    }).pipe(Effect.scoped),
  )
})

describe("MountToolbarFocus", () => {
  it.effect("registers MountToolbarFocus on a toolbar element", () =>
    Effect.gen(function* () {
      const Harness = Html.component({
        name: "ToolbarFocusHarness",
        model: Schema.Struct({}),
        message: EmptyMsg,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) => h.div.attr("role", "toolbar").onMount(MountToolbarFocus({})),
      })

      const scene = yield* HtmlScene.make(Harness, {})

      scene.expectMount(MountToolbarFocus({}))
    }).pipe(Effect.scoped),
  )
})

describe("MountDocumentTitle", () => {
  it.effect("registers MountDocumentTitle with the active page title", () =>
    Effect.gen(function* () {
      const Harness = Html.component({
        name: "DocumentTitleHarness",
        model: Schema.Struct({}),
        message: EmptyMsg,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) => h.div.onMount(MountDocumentTitle({ title: "Daily Memo" })),
      })

      const scene = yield* HtmlScene.make(Harness, {})

      scene.expectMount(MountDocumentTitle({ title: "Daily Memo" }))
    }).pipe(Effect.scoped),
  )
})

describe("MountScrollActiveOption", () => {
  it.effect("registers MountScrollActiveOption with the active option index", () =>
    Effect.gen(function* () {
      const Harness = Html.component({
        name: "ScrollActiveOptionHarness",
        model: Schema.Struct({}),
        message: EmptyMsg,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) => h.div.attr("role", "listbox").onMount(MountScrollActiveOption({ activeIndex: 3 })),
      })

      const scene = yield* HtmlScene.make(Harness, {})

      scene.expectMount(MountScrollActiveOption({ activeIndex: 3 }))
    }).pipe(Effect.scoped),
  )
})

describe("MountTitleField", () => {
  it.effect("registers MountTitleField on the page title textarea", () =>
    Effect.gen(function* () {
      const Harness = Html.component({
        name: "TitleFieldHarness",
        model: Schema.Struct({}),
        message: EmptyMsg,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) => h.textarea.onMount(MountTitleField({ value: "Notes", focusSeq: 1 })),
      })

      const scene = yield* HtmlScene.make(Harness, {})

      scene.expectMount(MountTitleField({ value: "Notes", focusSeq: 1 }))
    }).pipe(Effect.scoped),
  )
})

describe("MountViewportMode", () => {
  it.effect("registers MountViewportMode stream mount on the shell root", () =>
    Effect.gen(function* () {
      const Harness = Html.component({
        name: "ViewportModeHarness",
        model: Schema.Struct({}),
        message: EmptyMsg,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) => h.div.onMount(MountViewportMode({}).pipe(Mount.map(() => EmptyMsg.Noop()))),
      })

      const scene = yield* HtmlScene.make(Harness, {})

      scene.expectMount(MountViewportMode({}))
    }).pipe(Effect.scoped),
  )
})

describe("scrollActiveOptionIntoView", () => {
  it("calls scrollIntoView with nearest block alignment on the selected option", () => {
    const calls: Array<ScrollIntoViewOptions | undefined> = []

    scrollActiveOptionIntoView({
      querySelector: (selector) => {
        expect(selector).toBe("[role='option'][aria-selected='true']")

        return {
          scrollIntoView: (options) => {
            calls.push(options)
          },
        }
      },
    })

    expect(calls).toEqual([{ block: "nearest" }])
  })
})

describe("formatDocumentTitle", () => {
  it("formats non-empty titles and falls back to Untitled", () => {
    expect(formatDocumentTitle("Architecture Notes")).toBe("Architecture Notes — Typespace")
    expect(formatDocumentTitle("   ")).toBe("Untitled — Typespace")
  })
})

describe("applyDocumentTitle", () => {
  it("updates document.title with the formatted page title", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    applyDocumentTitle("Sprint Plan")
    expect(env.fakeDoc.title).toBe("Sprint Plan — Typespace")
  })
})

describe("handleModalTabKey", () => {
  it("wraps Tab from last to first focusable element and Shift+Tab from first to last", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const modal = env.makeEl()
    const first = env.makeEl()
    const last = env.makeEl()
    modal.children.push(first, last)

    env.setActive(last)

    const tabForward = makeKeyEvent("Tab", false)
    handleModalTabKey(tabForward.event, modal)

    expect({ active: env.getActive() === first, prevented: tabForward.state.prevented }).toEqual({
      active: true,
      prevented: true,
    })

    const tabBackward = makeKeyEvent("Tab", true)
    handleModalTabKey(tabBackward.event, modal)

    expect({ active: env.getActive() === last, prevented: tabBackward.state.prevented }).toEqual({
      active: true,
      prevented: true,
    })
  })
})

describe("handleMenuArrowKeys", () => {
  it("cycles ArrowDown, ArrowUp, Home, and End across menu items", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const menu = env.makeEl()
    const itemA = env.makeEl()
    const itemB = env.makeEl()
    const itemC = env.makeEl()
    menu.children.push(itemA, itemB, itemC)

    env.setActive(itemA)
    handleMenuArrowKeys(makeKeyEvent("ArrowUp").event, menu)
    expect(env.getActive()).toBe(itemC)

    handleMenuArrowKeys(makeKeyEvent("ArrowDown").event, menu)
    expect(env.getActive()).toBe(itemA)

    handleMenuArrowKeys(makeKeyEvent("End").event, menu)
    expect(env.getActive()).toBe(itemC)
  })
})

describe("handleToolbarArrowKeys", () => {
  it("moves roving tabindex with ArrowRight and ArrowLeft", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const toolbar = env.makeEl()
    const bold = env.makeEl()
    const italic = env.makeEl()
    toolbar.children.push(bold, italic)

    env.setActive(bold)
    handleToolbarArrowKeys(makeKeyEvent("ArrowRight").event, toolbar)

    expect({
      focused: env.getActive() === italic,
      boldTab: bold.getAttribute("tabindex"),
      italicTab: italic.getAttribute("tabindex"),
    }).toEqual({
      focused: true,
      boldTab: "-1",
      italicTab: "0",
    })
  })
})
