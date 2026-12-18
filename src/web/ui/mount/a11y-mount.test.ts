import { afterEach, describe, expect, it } from "@effect/vitest"
import { Effect, Exit, Layer, Predicate, Schema, Scope } from "effect"
import { type Component, type Mount, Renderer, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlScene, TestHtmlHost } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import {
  type FocusableNode,
  type KeyNavEvent,
  MountAutoFocus,
  MountMenuFocus,
  MountModalTrap,
  MountScrollActiveOption,
  MountTitleField,
  MountToolbarFocus,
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

type FakeEventListener = (event: FakeDomEvent) => void

interface FakeDomEvent extends KeyNavEvent {
  readonly target?: FakeElement | undefined
}

class FakeElement implements FocusableNode {
  readonly tag: string
  readonly attrs = new Map<string, string>()
  readonly children: Array<FakeElement> = []
  readonly style = { height: "" }
  readonly scrollCalls: Array<ScrollIntoViewOptions | undefined> = []
  private readonly listeners = new Map<string, Set<FakeEventListener>>()
  parent: FakeElement | null = null
  connected = true
  visible = true
  selected = false
  scrollHeight = 44
  value = ""
  selectionRange: readonly [number, number] | null = null
  private readonly onFocus: (el: FakeElement) => void

  constructor(onFocus: (el: FakeElement) => void, tag = "button") {
    this.onFocus = onFocus
    this.tag = tag
  }

  get isConnected(): boolean {
    return this.connected && (this.parent === null || this.parent.isConnected)
  }

  get disabled(): boolean {
    return this.hasAttribute("disabled")
  }

  appendChild(child: FakeElement): FakeElement {
    child.parent = this
    child.connected = true
    this.children.push(child)

    return child
  }

  focus(): void {
    this.onFocus(this)
  }

  select(): void {
    this.selected = true
  }

  setSelectionRange(start: number, end: number): void {
    this.selectionRange = [start, end]
  }

  scrollIntoView(options?: ScrollIntoViewOptions): void {
    this.scrollCalls.push(options)
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value)
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name)
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null
  }

  getAttributeNames(): Array<string> {
    return Array.from(this.attrs.keys())
  }

  hasAttribute(name: string): boolean {
    return this.attrs.has(name)
  }

  contains(target: Node | FocusableNode | null): boolean {
    return target === this || this.children.some((child) => child.contains(target))
  }

  checkVisibility(): boolean {
    return this.visible
  }

  closest(selector: string): FakeElement | null {
    return findMatchingAncestor(this, selector)
  }

  querySelectorAll(selector: string): Array<FakeElement> {
    return collectDescendants(this).filter((el) => matchesSelector(el, selector))
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }

  addEventListener(
    type: string,
    listener: FakeEventListener,
    options?: { readonly signal?: AbortSignal | undefined },
  ): void {
    if (options?.signal?.aborted) return

    const existing = this.listeners.get(type) ?? new Set<FakeEventListener>()
    existing.add(listener)
    this.listeners.set(type, existing)

    options?.signal?.addEventListener("abort", () => {
      existing.delete(listener)
    })
  }

  dispatch(type: string, event: FakeDomEvent): void {
    const registered = this.listeners.get(type)

    if (!registered) return

    Array.from(registered).forEach((listener) => listener(event))
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0
  }
}

function findMatchingAncestor(start: FakeElement | null, selector: string): FakeElement | null {
  if (start === null) return null

  if (matchesSelector(start, selector)) return start

  return findMatchingAncestor(start.parent, selector)
}

function collectDescendants(root: FakeElement): Array<FakeElement> {
  return root.children.flatMap((child) => [child, ...collectDescendants(child)])
}

function matchesSelector(el: FakeElement, selector: string): boolean {
  return selector
    .split(",")
    .map((part) => part.trim())
    .some((clause) => matchesClause(el, clause))
}

function matchesClause(el: FakeElement, clause: string): boolean {
  const tagMatch = /^[a-z]+/i.exec(clause)

  if (tagMatch && el.tag !== tagMatch[0].toLowerCase()) return false

  const negated = Array.from(clause.matchAll(/:not\(\[([^\]=]+)(?:=['"]([^'"]+)['"])?\]\)/g))

  const failsNegation = negated.some((match) => {
    const attrName = match[1]
    const attrVal = match[2]

    if (attrName === undefined) return false

    return attrVal === undefined ? el.hasAttribute(attrName) : el.getAttribute(attrName) === attrVal
  })

  if (failsNegation) return false

  const withoutNegations = clause.replace(/:not\([^)]+\)/g, "")
  const positive = Array.from(withoutNegations.matchAll(/\[([^\]=]+)(?:=['"]([^'"]+)['"])?\]/g))

  return positive.every((match) => {
    const attrName = match[1]
    const attrVal = match[2]

    if (attrName === undefined) return true

    return attrVal === undefined ? el.hasAttribute(attrName) : el.getAttribute(attrName) === attrVal
  })
}

function installFakeDom(options?: { readonly fieldSizingSupported?: boolean | undefined }) {
  const focusState: FocusState = { active: null }
  const docListeners = new Map<string, Set<FakeEventListener>>()
  const resizeObservers: Array<{ readonly trigger: () => void; disconnected: boolean }> = []
  const mutationObservers: Array<{ readonly trigger: () => void; disconnected: boolean }> = []

  const setActive = (el: FakeElement | null) => {
    focusState.active = el
  }

  const body = new FakeElement(setActive, "body")

  const fakeDoc = {
    body,
    get activeElement() {
      return focusState.active
    },
    addEventListener(
      type: string,
      listener: FakeEventListener,
      listenerOptions?: { readonly signal?: AbortSignal | undefined },
    ) {
      if (listenerOptions?.signal?.aborted) return

      const existing = docListeners.get(type) ?? new Set<FakeEventListener>()
      existing.add(listener)
      docListeners.set(type, existing)

      listenerOptions?.signal?.addEventListener("abort", () => {
        existing.delete(listener)
      })
    },
    dispatch(type: string, event: FakeDomEvent) {
      const registered = docListeners.get(type)

      if (!registered) return

      Array.from(registered).forEach((listener) => listener(event))
    },
    listenerCount(type: string) {
      return docListeners.get(type)?.size ?? 0
    },
  }

  class FakeResizeObserver {
    private readonly callback: () => void
    private readonly record: { readonly trigger: () => void; disconnected: boolean }

    constructor(callback: () => void) {
      this.callback = callback
      this.record = {
        trigger: () => {
          if (!this.record.disconnected) this.callback()
        },
        disconnected: false,
      }
      resizeObservers.push(this.record)
    }

    observe(): void {}

    disconnect(): void {
      this.record.disconnected = true
    }
  }

  class FakeMutationObserver {
    private readonly callback: () => void
    private readonly record: { readonly trigger: () => void; disconnected: boolean }

    constructor(callback: () => void) {
      this.callback = callback
      this.record = {
        trigger: () => {
          if (!this.record.disconnected) this.callback()
        },
        disconnected: false,
      }
      mutationObservers.push(this.record)
    }

    observe(): void {}

    disconnect(): void {
      this.record.disconnected = true
    }
  }

  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document")
  const prevHtmlEl = Object.getOwnPropertyDescriptor(globalThis, "HTMLElement")
  const prevTextArea = Object.getOwnPropertyDescriptor(globalThis, "HTMLTextAreaElement")
  const prevInput = Object.getOwnPropertyDescriptor(globalThis, "HTMLInputElement")
  const prevCss = Object.getOwnPropertyDescriptor(globalThis, "CSS")
  const prevResizeObserver = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver")
  const prevMutationObserver = Object.getOwnPropertyDescriptor(globalThis, "MutationObserver")

  const defineGlobal = <T>(key: string, value: T) => {
    Object.defineProperty(globalThis, key, {
      value,
      configurable: true,
      writable: true,
    })
  }

  const restoreGlobal = (key: string, desc: PropertyDescriptor | undefined) => {
    if (desc) {
      Object.defineProperty(globalThis, key, desc)

      return
    }

    Reflect.deleteProperty(globalThis, key)
  }

  defineGlobal("HTMLElement", FakeElement)
  defineGlobal("HTMLTextAreaElement", FakeElement)
  defineGlobal("HTMLInputElement", FakeElement)
  defineGlobal("document", fakeDoc)
  defineGlobal("CSS", {
    supports: (prop: string, value: string) =>
      prop === "field-sizing" && value === "content"
        ? (options?.fieldSizingSupported ?? false)
        : false,
  })
  defineGlobal("ResizeObserver", FakeResizeObserver)
  defineGlobal("MutationObserver", FakeMutationObserver)

  const restore = () => {
    restoreGlobal("document", prevDoc)
    restoreGlobal("HTMLElement", prevHtmlEl)
    restoreGlobal("HTMLTextAreaElement", prevTextArea)
    restoreGlobal("HTMLInputElement", prevInput)
    restoreGlobal("CSS", prevCss)
    restoreGlobal("ResizeObserver", prevResizeObserver)
    restoreGlobal("MutationObserver", prevMutationObserver)
  }

  const host: Renderer.Host<FakeElement> = {
    createElement: (tag) => new FakeElement(setActive, tag),
    createText: () => new FakeElement(setActive, "#text"),
    setText: () => undefined,
    setAttr: (node, name, value) => {
      if (value === undefined) {
        node.removeAttribute(name)

        return
      }

      node.setAttribute(name, value)
    },
    setProp: (node, name, value) => {
      if (name === "value" && Predicate.isString(value)) {
        node.value = value
      }
    },
    insertBefore: (parent, node, ref) => {
      node.parent = parent
      node.connected = true
      const refIndex = ref === undefined ? -1 : parent.children.indexOf(ref)

      if (refIndex === -1) {
        parent.children.push(node)

        return
      }

      parent.children.splice(refIndex, 0, node)
    },
    remove: (node) => {
      const parent = node.parent

      if (parent) {
        const index = parent.children.indexOf(node)

        if (index !== -1) parent.children.splice(index, 1)
      }

      node.parent = null
      node.connected = false
    },
    parentOf: (node) => node.parent ?? undefined,
    nextOf: (node) => {
      const parent = node.parent

      if (parent === null) return undefined

      const index = parent.children.indexOf(node)

      return index === -1 ? undefined : parent.children[index + 1]
    },
    setEvents: () => undefined,
    elements: "any",
    controlled: new Set(),
    runsMounts: true,
  }

  return {
    body,
    doc: fakeDoc,
    host,
    resizeObservers,
    mutationObservers,
    getActive: () => focusState.active,
    setActive,
    makeEl: (tag = "button") => new FakeElement(setActive, tag),
    restore,
  }
}

function makeKeyEvent(
  key: string,
  options?: {
    readonly shiftKey?: boolean | undefined
    readonly altKey?: boolean | undefined
    readonly ctrlKey?: boolean | undefined
    readonly metaKey?: boolean | undefined
    readonly target?: FakeElement | undefined
  },
) {
  const state = { prevented: false, stopped: false }

  const event: FakeDomEvent = {
    key,
    shiftKey: options?.shiftKey ?? false,
    altKey: options?.altKey ?? false,
    ctrlKey: options?.ctrlKey ?? false,
    metaKey: options?.metaKey ?? false,
    target: options?.target,
    preventDefault: () => {
      state.prevented = true
    },
    stopPropagation: () => {
      state.stopped = true
    },
  }

  return { event, state }
}

function makeLiveMountLayer(host: Renderer.Host<FakeElement>) {
  return Layer.merge(
    Layer.provideMerge(Renderer.layer(host), TestHost.layer()),
    TestHtmlHost.layer(),
  )
}

function expectMountRegistered(mount: Mount.Issued<Component.Noop, never, HTMLElement>) {
  return Effect.gen(function* () {
    const Harness = Html.component({
      name: `${mount.name}Harness`,
      model: Schema.Struct({}),
      message: EmptyMsg,
    }).make({
      init: () => ({}),
      update: ($) => $.model,
      view: (h) => h.div.onMount(mount),
    })

    const scene = yield* HtmlScene.make(Harness, {})

    scene.expectMount(mount)
  }).pipe(Effect.scoped)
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
    expectMountRegistered(MountAutoFocus({ selectText: true, restoreOnUnmount: true })),
  )

  it.effect("focuses, selects text on mount, and restores focus on unmount", () =>
    Effect.gen(function* () {
      const env = installFakeDom()
      restoreHooks.push(env.restore)

      const trigger = env.makeEl("button")
      env.setActive(trigger)

      const Harness = Html.component({
        name: "AutoFocusLive",
        model: Schema.Struct({}),
        message: EmptyMsg,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) => h.input.onMount(MountAutoFocus({ selectText: true, restoreOnUnmount: true })),
      })

      const container = env.makeEl("div")
      const mountScope = yield* Scope.make()

      yield* Renderer.mount(Harness, {}, container).pipe(
        Scope.provide(mountScope),
        Effect.provide(makeLiveMountLayer(env.host)),
      )

      const input = container.children[0]
      expect(input).toBeDefined()
      expect({ focused: env.getActive() === input, selected: input?.selected }).toEqual({
        focused: true,
        selected: true,
      })

      yield* Scope.close(mountScope, Exit.void)
      expect(env.getActive()).toBe(trigger)
    }),
  )
})

describe("MountModalTrap", () => {
  it.effect("registers MountModalTrap on a dialog container", () =>
    expectMountRegistered(MountModalTrap({})),
  )

  it.effect("focuses autofocus target, traps document Tab keydown, and cleans up on unmount", () =>
    Effect.gen(function* () {
      const env = installFakeDom()
      restoreHooks.push(env.restore)

      const opener = env.makeEl("button")
      env.setActive(opener)

      const Harness = Html.component({
        name: "ModalTrapLive",
        model: Schema.Struct({}),
        message: EmptyMsg,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) =>
          h.div.onMount(MountModalTrap({})).children(
            h.button.attr("disabled", "").attr("autofocus", ""),
            h.input.attr("data-autofocus", "true"),
            h.button.children("Close"),
          ),
      })

      const container = env.makeEl("div")
      const mountScope = yield* Scope.make()

      yield* Renderer.mount(Harness, {}, container).pipe(
        Scope.provide(mountScope),
        Effect.provide(makeLiveMountLayer(env.host)),
      )

      const modal = container.children[0]
      const searchInput = modal?.children[1]
      const closeBtn = modal?.children[2]
      expect(env.getActive()).toBe(searchInput)

      // Simulate focus escaping to document.body: document-level listener must pull focus back inside modal.
      env.setActive(env.body)
      const tabFromOutside = makeKeyEvent("Tab", { shiftKey: true })
      env.doc.dispatch("keydown", tabFromOutside.event)
      expect({ activeIsClose: env.getActive() === closeBtn, prevented: tabFromOutside.state.prevented }).toEqual({
        activeIsClose: true,
        prevented: true,
      })

      yield* Scope.close(mountScope, Exit.void)
      expect({ restored: env.getActive() === opener, listeners: env.doc.listenerCount("keydown") }).toEqual({
        restored: true,
        listeners: 0,
      })
    }),
  )

  it.effect("preserves explicit focus moved outside modal before unmount", () =>
    Effect.gen(function* () {
      const env = installFakeDom()
      restoreHooks.push(env.restore)

      const opener = env.makeEl("button")
      const destination = env.makeEl("textarea")
      env.setActive(opener)

      const Harness = Html.component({
        name: "ModalTrapPreserveFocus",
        model: Schema.Struct({}),
        message: EmptyMsg,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) => h.div.onMount(MountModalTrap({})).children(h.button.children("OK")),
      })

      const container = env.makeEl("div")
      const mountScope = yield* Scope.make()

      yield* Renderer.mount(Harness, {}, container).pipe(
        Scope.provide(mountScope),
        Effect.provide(makeLiveMountLayer(env.host)),
      )

      env.setActive(destination)
      yield* Scope.close(mountScope, Exit.void)

      expect(env.getActive()).toBe(destination)
    }),
  )
})

describe("MountMenuFocus", () => {
  it.effect("registers MountMenuFocus on a menu element", () =>
    expectMountRegistered(MountMenuFocus({})),
  )

  it.effect("focuses first enabled menuitem, handles ArrowDown, and restores focus on unmount", () =>
    Effect.gen(function* () {
      const env = installFakeDom()
      restoreHooks.push(env.restore)

      const trigger = env.makeEl("button")
      env.setActive(trigger)

      const Harness = Html.component({
        name: "MenuFocusLive",
        model: Schema.Struct({}),
        message: EmptyMsg,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) =>
          h.div.attr("tabindex", "-1").onMount(MountMenuFocus({})).children(
            h.button.attr("role", "menuitem").attr("disabled", "").children("Disabled"),
            h.button.attr("role", "menuitem").children("First"),
            h.button.attr("role", "menuitem").children("Second"),
          ),
      })

      const container = env.makeEl("div")
      const mountScope = yield* Scope.make()

      yield* Renderer.mount(Harness, {}, container).pipe(
        Scope.provide(mountScope),
        Effect.provide(makeLiveMountLayer(env.host)),
      )

      const menu = container.children[0]
      const first = menu?.children[1]
      const second = menu?.children[2]
      expect(env.getActive()).toBe(first)

      menu?.dispatch("keydown", makeKeyEvent("ArrowDown").event)
      expect(env.getActive()).toBe(second)

      yield* Scope.close(mountScope, Exit.void)
      expect({ restored: env.getActive() === trigger, listeners: menu?.listenerCount("keydown") }).toEqual({
        restored: true,
        listeners: 0,
      })
    }),
  )

  it.effect("focuses the menu container when all items are disabled", () =>
    Effect.gen(function* () {
      const env = installFakeDom()
      restoreHooks.push(env.restore)

      const Harness = Html.component({
        name: "MenuFocusEmpty",
        model: Schema.Struct({}),
        message: EmptyMsg,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) =>
          h.div
            .attr("tabindex", "-1")
            .onMount(MountMenuFocus({}))
            .children(h.button.attr("role", "menuitem").attr("disabled", "").children("Disabled")),
      })

      const container = env.makeEl("div")

      yield* Effect.gen(function* () {
        yield* Renderer.mount(Harness, {}, container)
        yield* TestHost.settle

        expect(env.getActive()).toBe(container.children[0])
      }).pipe(Effect.scoped, Effect.provide(makeLiveMountLayer(env.host)))
    }),
  )
})

describe("MountToolbarFocus", () => {
  it.effect("registers MountToolbarFocus on a toolbar element", () =>
    expectMountRegistered(MountToolbarFocus({})),
  )

  it.effect("sets roving tabindex, re-syncs when active button disables, and disconnects on unmount", () =>
    Effect.gen(function* () {
      const env = installFakeDom()
      restoreHooks.push(env.restore)

      const Harness = Html.component({
        name: "ToolbarFocusLive",
        model: Schema.Struct({}),
        message: EmptyMsg,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) =>
          h.div
            .onMount(MountToolbarFocus({}))
            .children(h.button.children("Bold"), h.button.children("Italic")),
      })

      const container = env.makeEl("div")
      const mountScope = yield* Scope.make()

      yield* Renderer.mount(Harness, {}, container).pipe(
        Scope.provide(mountScope),
        Effect.provide(makeLiveMountLayer(env.host)),
      )

      const toolbar = container.children[0]
      const bold = toolbar?.children[0]
      const italic = toolbar?.children[1]
      expect([bold?.getAttribute("tabindex"), italic?.getAttribute("tabindex")]).toEqual(["0", "-1"])

      // Disable the active tabindex="0" button and trigger MutationObserver.
      bold?.setAttribute("disabled", "")
      env.mutationObservers[0]?.trigger()
      expect([bold?.getAttribute("tabindex"), italic?.getAttribute("tabindex")]).toEqual(["-1", "0"])

      yield* Scope.close(mountScope, Exit.void)
      expect({
        keydownListeners: toolbar?.listenerCount("keydown"),
        disconnected: env.mutationObservers[0]?.disconnected,
      }).toEqual({
        keydownListeners: 0,
        disconnected: true,
      })
    }),
  )
})

describe("MountScrollActiveOption", () => {
  it.effect("registers MountScrollActiveOption with the active option index", () =>
    expectMountRegistered(MountScrollActiveOption({ activeIndex: 3 })),
  )

  it.effect("scrolls active option once on initial mount and again on activeIndex updates", () =>
    Effect.gen(function* () {
      const env = installFakeDom()
      restoreHooks.push(env.restore)

      const Msg = UiSchema.TaggedEnum({
        SetIndex: { index: Schema.Finite },
      })

      const Harness = Html.component({
        name: "ScrollActiveLive",
        model: Schema.Struct({ activeIndex: Schema.Finite }),
        message: Msg,
      }).make({
        init: () => ({ activeIndex: 0 }),
        update: ($, msg) => ({ activeIndex: msg.index }),
        view: (h, model) =>
          h.div.onMount(MountScrollActiveOption({ activeIndex: model.activeIndex })).children(
            h.button
              .attr("role", "option")
              .attr("aria-selected", model.activeIndex === 0 ? "true" : "false")
              .children("A"),
            h.button
              .attr("role", "option")
              .attr("aria-selected", model.activeIndex === 1 ? "true" : "false")
              .children("B"),
          ),
      })

      const container = env.makeEl("div")

      yield* Effect.gen(function* () {
        const root = yield* Renderer.mount(Harness, {}, container)
        yield* TestHost.settle

        const list = container.children[0]
        const optA = list?.children[0]
        const optB = list?.children[1]

        // Single initial scroll call verifies mountSyncArgs does not double-invoke on mount.
        expect(optA?.scrollCalls).toEqual([{ block: "nearest" }])

        root.send(Msg.SetIndex({ index: 1 }))
        yield* TestHost.settle

        expect(optB?.scrollCalls).toEqual([{ block: "nearest" }])
      }).pipe(Effect.scoped, Effect.provide(makeLiveMountLayer(env.host)))
    }),
  )
})

describe("MountTitleField", () => {
  it.effect("registers MountTitleField on the page title textarea", () =>
    expectMountRegistered(MountTitleField({ value: "Notes", focusSeq: 1 })),
  )

  it.effect("syncs textarea height with ResizeObserver fallback and focuses when focusSeq increments", () =>
    Effect.gen(function* () {
      const env = installFakeDom({ fieldSizingSupported: false })
      restoreHooks.push(env.restore)

      const Msg = UiSchema.TaggedEnum({
        FocusTitle: {},
      })

      const Harness = Html.component({
        name: "TitleFieldLive",
        model: Schema.Struct({ value: Schema.String, focusSeq: Schema.Finite }),
        message: Msg,
      }).make({
        init: () => ({ value: "Hello", focusSeq: 0 }),
        update: ($, _msg) => $.evolve({ focusSeq: (n) => n + 1 }),
        view: (h, model) =>
          h.textarea
            .value(model.value)
            .onMount(MountTitleField({ value: model.value, focusSeq: model.focusSeq })),
      })

      const container = env.makeEl("div")
      const mountScope = yield* Scope.make()

      yield* Effect.gen(function* () {
        const root = yield* Renderer.mount(Harness, {}, container).pipe(Scope.provide(mountScope))
        yield* TestHost.settle

        const textarea = container.children[0]
        expect({ height: textarea?.style.height, focused: env.getActive() === textarea }).toEqual({
          height: "44px",
          focused: false,
        })

        if (textarea) {
          textarea.scrollHeight = 88
        }

        env.resizeObservers[0]?.trigger()
        root.send(Msg.FocusTitle())
        yield* TestHost.settle

        expect({
          height: textarea?.style.height,
          focused: env.getActive() === textarea,
          selection: textarea?.selectionRange,
        }).toEqual({
          height: "88px",
          focused: true,
          selection: [5, 5],
        })

        yield* Scope.close(mountScope, Exit.void)
        expect(env.resizeObservers[0]?.disconnected).toBe(true)
      }).pipe(Effect.provide(makeLiveMountLayer(env.host)))
    }),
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

describe("handleModalTabKey", () => {
  it("wraps Tab from last to first focusable element and Shift+Tab from first to last", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const modal = env.makeEl("div")
    const first = modal.appendChild(env.makeEl("button"))
    const last = modal.appendChild(env.makeEl("button"))

    env.setActive(last)

    const tabForward = makeKeyEvent("Tab")
    handleModalTabKey(tabForward.event, modal)

    expect({ active: env.getActive() === first, prevented: tabForward.state.prevented }).toEqual({
      active: true,
      prevented: true,
    })

    const tabBackward = makeKeyEvent("Tab", { shiftKey: true })
    handleModalTabKey(tabBackward.event, modal)

    expect({ active: env.getActive() === last, prevented: tabBackward.state.prevented }).toEqual({
      active: true,
      prevented: true,
    })
  })

  it("skips tabindex -1, disabled, inert/hidden ancestors, and invisible elements", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const modal = env.makeEl("div")
    const first = modal.appendChild(env.makeEl("button"))
    const negativeTab = modal.appendChild(env.makeEl("button"))
    negativeTab.setAttribute("tabindex", "-1")

    const inertWrapper = modal.appendChild(env.makeEl("div"))
    inertWrapper.setAttribute("inert", "")
    inertWrapper.appendChild(env.makeEl("button"))

    const invisible = modal.appendChild(env.makeEl("button"))
    invisible.visible = false

    const last = modal.appendChild(env.makeEl("button"))

    env.setActive(first)
    const backward = makeKeyEvent("Tab", { shiftKey: true })
    handleModalTabKey(backward.event, modal)

    expect(env.getActive()).toBe(last)
  })

  it("ignores Tab when Ctrl, Alt, or Meta modifier keys are pressed", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const modal = env.makeEl("div")
    const first = modal.appendChild(env.makeEl("button"))
    const last = modal.appendChild(env.makeEl("button"))
    env.setActive(last)

    const ctrlTab = makeKeyEvent("Tab", { ctrlKey: true })
    handleModalTabKey(ctrlTab.event, modal)

    expect({ activeIsStillLast: env.getActive() === last, prevented: ctrlTab.state.prevented, firstExists: first !== last }).toEqual({
      activeIsStillLast: true,
      prevented: false,
      firstExists: true,
    })
  })
})

describe("handleMenuArrowKeys", () => {
  it("cycles ArrowUp, ArrowDown, End, and Home across menu items", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const menu = env.makeEl("div")
    const itemA = menu.appendChild(env.makeEl("button"))
    const itemB = menu.appendChild(env.makeEl("button"))
    const itemC = menu.appendChild(env.makeEl("button"))
    itemA.setAttribute("role", "menuitem")
    itemB.setAttribute("role", "menuitem")
    itemC.setAttribute("role", "menuitem")

    env.setActive(itemA)
    handleMenuArrowKeys(makeKeyEvent("ArrowUp").event, menu)
    const afterUp = env.getActive()

    handleMenuArrowKeys(makeKeyEvent("ArrowDown").event, menu)
    const afterDown = env.getActive()

    handleMenuArrowKeys(makeKeyEvent("End").event, menu)
    const afterEnd = env.getActive()

    handleMenuArrowKeys(makeKeyEvent("Home").event, menu)
    const afterHome = env.getActive()

    expect([afterUp, afterDown, afterEnd, afterHome]).toEqual([itemC, itemA, itemC, itemA])
  })

  it("ignores modifier-augmented arrow keys", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const menu = env.makeEl("div")
    const itemA = menu.appendChild(env.makeEl("button"))
    const itemB = menu.appendChild(env.makeEl("button"))
    itemA.setAttribute("role", "menuitem")
    itemB.setAttribute("role", "menuitem")

    env.setActive(itemA)
    const metaDown = makeKeyEvent("ArrowDown", { metaKey: true })
    handleMenuArrowKeys(metaDown.event, menu)

    expect({ active: env.getActive() === itemA, prevented: metaDown.state.prevented }).toEqual({
      active: true,
      prevented: false,
    })
  })
})

describe("handleToolbarArrowKeys", () => {
  it("moves roving tabindex with ArrowRight and ArrowLeft and stops propagation", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const toolbar = env.makeEl("div")
    const bold = toolbar.appendChild(env.makeEl("button"))
    const italic = toolbar.appendChild(env.makeEl("button"))

    env.setActive(bold)
    const right = makeKeyEvent("ArrowRight")
    handleToolbarArrowKeys(right.event, toolbar)

    expect({
      focused: env.getActive() === italic,
      stopped: right.state.stopped,
      tabs: [bold.getAttribute("tabindex"), italic.getAttribute("tabindex")],
    }).toEqual({
      focused: true,
      stopped: true,
      tabs: ["-1", "0"],
    })

    const left = makeKeyEvent("ArrowLeft")
    handleToolbarArrowKeys(left.event, toolbar)

    expect({
      focused: env.getActive() === bold,
      stopped: left.state.stopped,
      tabs: [bold.getAttribute("tabindex"), italic.getAttribute("tabindex")],
    }).toEqual({
      focused: true,
      stopped: true,
      tabs: ["0", "-1"],
    })
  })

  it("ignores Cmd+ArrowRight so browser navigation shortcuts are not hijacked", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const toolbar = env.makeEl("div")
    const bold = toolbar.appendChild(env.makeEl("button"))
    toolbar.appendChild(env.makeEl("button"))

    env.setActive(bold)
    const cmdRight = makeKeyEvent("ArrowRight", { metaKey: true })
    handleToolbarArrowKeys(cmdRight.event, toolbar)

    expect({ active: env.getActive() === bold, prevented: cmdRight.state.prevented }).toEqual({
      active: true,
      prevented: false,
    })
  })
})
