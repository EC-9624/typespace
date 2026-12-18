import { Effect, Predicate, Schema, Stream } from "effect"
import { Component, Mount } from "effect/ui"

export interface FocusableNode {
  readonly isConnected?: boolean | undefined
  readonly disabled?: boolean | undefined
  focus(options?: { readonly preventScroll?: boolean }): void
  setAttribute(name: string, value: string): void
  getAttribute(name: string): string | null
  hasAttribute(name: string): boolean
  contains(target: Node | FocusableNode | null): boolean
  querySelectorAll(selector: string): Iterable<FocusableNode>
  closest?(selector: string): Element | FocusableNode | null
  checkVisibility?(options?: CheckVisibilityOptions): boolean
}

export interface KeyNavEvent {
  readonly key: string
  readonly shiftKey: boolean
  readonly altKey: boolean
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  preventDefault(): void
  stopPropagation(): void
}

const FOCUSABLE_SELECTOR = [
  "a[href]:not([aria-disabled='true']):not([tabindex='-1'])",
  "button:not([disabled]):not([aria-disabled='true']):not([tabindex='-1'])",
  "input:not([disabled]):not([type='hidden']):not([tabindex='-1'])",
  "select:not([disabled]):not([tabindex='-1'])",
  "textarea:not([disabled]):not([tabindex='-1'])",
  "[tabindex]:not([tabindex='-1']):not([disabled]):not([aria-disabled='true'])",
].join(", ")

const MENU_ITEM_SELECTOR = [
  "[role='menuitem']:not([disabled]):not([aria-disabled='true'])",
  "[role='menuitemradio']:not([disabled]):not([aria-disabled='true'])",
  "[role='menuitemcheckbox']:not([disabled]):not([aria-disabled='true'])",
].join(", ")

const TOOLBAR_BUTTON_SELECTOR = "button:not([disabled]):not([aria-disabled='true'])"

const UNREACHABLE_ANCESTOR_SELECTOR = "[inert], [aria-hidden='true'], [hidden]"

export const MountAutoFocus = Mount.make(
  "Typespace.AutoFocus",
  {
    args: {
      selectText: Schema.optionalKey(Schema.Boolean),
      restoreOnUnmount: Schema.optionalKey(Schema.Boolean),
    },
  },
  (node: HTMLElement, initialArgs, changes) =>
    mountDomEffect(changes, () => {
      const previous = captureActiveElement()

      focusElement(node)

      if (initialArgs.selectText && "select" in node && Predicate.isFunction(node.select)) {
        node.select()
      }

      return () => {
        if (initialArgs.restoreOnUnmount) {
          restoreFocusIfNeeded(node, previous)
        }
      }
    }),
)

export const MountModalTrap = Mount.make(
  "Typespace.ModalTrap",
  {
    args: {},
  },
  (node: HTMLElement, _initialArgs, changes) =>
    mountDomEffect(changes, () => {
      const previous = captureActiveElement()
      const controller = new AbortController()

      focusElement(findInitialFocusTarget(node) ?? node)

      if (typeof document !== "undefined") {
        document.addEventListener(
          "keydown",
          (event) => {
            if (!node.isConnected) return
            handleModalTabKey(event, node)
          },
          { signal: controller.signal },
        )
      }

      return () => {
        controller.abort()
        restoreFocusIfNeeded(node, previous)
      }
    }),
)

export const MountMenuFocus = Mount.make(
  "Typespace.MenuFocus",
  {
    args: {},
  },
  (node: HTMLElement, _initialArgs, changes) =>
    mountDomEffect(changes, () => {
      const previous = captureActiveElement()
      const controller = new AbortController()
      const firstItem = getAvailableNodes(node, MENU_ITEM_SELECTOR)[0]

      focusElement(firstItem ?? node)

      node.addEventListener("keydown", (event) => handleMenuArrowKeys(event, node), {
        signal: controller.signal,
      })

      return () => {
        controller.abort()
        restoreFocusIfNeeded(node, previous)
      }
    }),
)

export const MountToolbarFocus = Mount.make(
  "Typespace.ToolbarFocus",
  {
    args: {},
  },
  (node: HTMLElement, _initialArgs, changes) =>
    mountDomEffect(changes, () => {
      const controller = new AbortController()

      syncToolbarTabIndexes(node)

      node.addEventListener("keydown", (event) => handleToolbarArrowKeys(event, node), {
        signal: controller.signal,
      })
      node.addEventListener(
        "focusin",
        (event) => {
          if (
            Predicate.isFunction(globalThis.HTMLElement) &&
            event.target instanceof globalThis.HTMLElement
          ) {
            syncToolbarTabIndexes(node, event.target)
          }
        },
        { signal: controller.signal },
      )

      const observer = Predicate.isFunction(globalThis.MutationObserver)
        ? new globalThis.MutationObserver(() => syncToolbarTabIndexes(node))
        : null

      if (observer) {
        observer.observe(node, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["disabled", "aria-disabled"],
        })
      }

      return () => {
        controller.abort()
        observer?.disconnect()
      }
    }),
)

export const MountScrollActiveOption = Mount.make(
  "Typespace.ScrollActiveOption",
  {
    args: {
      activeIndex: Schema.Finite,
    },
  },
  (node: HTMLElement, _initialArgs, changes) =>
    mountSyncArgs(changes, () => scrollActiveOptionIntoView(node)),
)

export const MountTitleField = Mount.make(
  "Typespace.TitleField",
  {
    args: {
      value: Schema.String,
      focusSeq: Schema.Finite,
    },
  },
  (node: HTMLElement, _initialArgs, changes) => {
    const state = { lastFocusSeq: 0 }

    return Effect.acquireUseRelease(
      Effect.sync(() => attachTextareaResizeObserver(node)),
      () =>
        mountSyncArgs(changes, (args) => {
          syncTextareaHeight(node)

          if (args.focusSeq > state.lastFocusSeq) {
            state.lastFocusSeq = args.focusSeq
            focusTitleInput(node)
          }
        }),
      (disconnect) => Effect.sync(disconnect),
    )
  },
)

export function scrollActiveOptionIntoView(container: {
  querySelector(selector: string): { scrollIntoView?: (options?: ScrollIntoViewOptions) => void } | null
}): void {
  const active = container.querySelector("[role='option'][aria-selected='true']")

  if (active && Predicate.isFunction(active.scrollIntoView)) {
    active.scrollIntoView({ block: "nearest" })
  }
}

export function handleModalTabKey(event: KeyNavEvent, container: FocusableNode): void {
  if (event.key !== "Tab" || hasNavModifier(event)) return

  const focusables = getFocusableElements(container)
  const first = focusables[0]
  const last = focusables[focusables.length - 1]

  if (first === undefined || last === undefined) {
    event.preventDefault()
    focusElement(container)

    return
  }

  const active = captureActiveElement()

  if (event.shiftKey) {
    if (active === first || active === null || !container.contains(active)) {
      event.preventDefault()
      focusElement(last)
    }

    return
  }

  if (active === last || active === null || !container.contains(active)) {
    event.preventDefault()
    focusElement(first)
  }
}

export function handleMenuArrowKeys(event: KeyNavEvent, menu: FocusableNode): void {
  const target = stepCyclicFocus(
    event,
    getAvailableNodes(menu, MENU_ITEM_SELECTOR),
    "ArrowUp",
    "ArrowDown",
    false,
  )

  if (target === null) return

  event.stopPropagation()
  focusElement(target)
}

export function handleToolbarArrowKeys(event: KeyNavEvent, toolbar: FocusableNode): void {
  const target = stepCyclicFocus(
    event,
    getAvailableNodes(toolbar, TOOLBAR_BUTTON_SELECTOR),
    "ArrowLeft",
    "ArrowRight",
    true,
  )

  if (target === null) return

  event.stopPropagation()
  syncToolbarTabIndexes(toolbar, target)
  focusElement(target)
}

function mountDomEffect<A>(changes: Stream.Stream<A>, attach: () => () => void) {
  return Effect.acquireUseRelease(
    Effect.sync(attach),
    () => Stream.runDrain(changes).pipe(Effect.as(Component.noop)),
    (cleanup) => Effect.sync(cleanup),
  )
}

function mountSyncArgs<A>(changes: Stream.Stream<A>, apply: (args: A) => void) {
  return Stream.runForEach(changes, (next) => Effect.sync(() => apply(next))).pipe(
    Effect.as(Component.noop),
  )
}

function hasNavModifier(event: KeyNavEvent): boolean {
  return event.altKey || event.ctrlKey || event.metaKey
}

function stepCyclicFocus(
  event: KeyNavEvent,
  items: ReadonlyArray<FocusableNode>,
  prevKey: string,
  nextKey: string,
  requireActive: boolean,
): FocusableNode | null {
  if (hasNavModifier(event)) return null

  const step =
    event.key === "Home"
      ? "first"
      : event.key === "End"
        ? "last"
        : event.key === nextKey
          ? 1
          : event.key === prevKey
            ? -1
            : null

  if (step === null || items.length === 0) return null

  const active = captureActiveElement()
  const currentIndex = active ? items.indexOf(active) : -1

  if (requireActive && currentIndex === -1) return null

  event.preventDefault()

  if (step === "first") return items[0] ?? null

  if (step === "last") return items[items.length - 1] ?? null

  const nextIndex =
    currentIndex === -1
      ? step > 0
        ? 0
        : items.length - 1
      : (currentIndex + step + items.length) % items.length

  return items[nextIndex] ?? null
}

function captureActiveElement(): FocusableNode | null {
  if (typeof document === "undefined") return null

  const active = document.activeElement

  if (active === null || active === document.body) return null

  if (
    (Predicate.isFunction(globalThis.HTMLElement) && active instanceof globalThis.HTMLElement) ||
    (Predicate.isFunction(globalThis.SVGElement) && active instanceof globalThis.SVGElement)
  ) {
    return Predicate.isFunction(active.focus) ? active : null
  }

  return null
}

function focusElement(element: FocusableNode): void {
  if (Predicate.isFunction(element.focus)) {
    element.focus({ preventScroll: true })
  }
}

function isElementUnavailable(element: FocusableNode): boolean {
  if (element.isConnected === false) return true

  if (element.disabled === true || element.hasAttribute("disabled")) return true

  if (element.getAttribute("aria-disabled") === "true") return true

  if (
    element.hasAttribute("inert") ||
    element.hasAttribute("hidden") ||
    element.getAttribute("aria-hidden") === "true"
  ) {
    return true
  }

  if (
    Predicate.isFunction(element.closest) &&
    element.closest(UNREACHABLE_ANCESTOR_SELECTOR) !== null
  ) {
    return true
  }

  if (Predicate.isFunction(element.checkVisibility) && element.checkVisibility() === false) {
    return true
  }

  return false
}

function restoreFocusElement(previous: FocusableNode | null): void {
  if (previous === null || isElementUnavailable(previous)) return

  focusElement(previous)
}

function restoreFocusIfNeeded(container: FocusableNode, previous: FocusableNode | null): void {
  if (typeof document === "undefined") return

  const active = document.activeElement

  if (active === null || active === document.body || container.contains(active)) {
    restoreFocusElement(previous)
  }
}

function findInitialFocusTarget(container: HTMLElement): FocusableNode | null {
  const auto = getAvailableNodes(container, "[autofocus], [data-autofocus='true']")[0]

  if (auto !== undefined) return auto

  return getFocusableElements(container)[0] ?? null
}

function queryNodes(container: FocusableNode, selector: string): Array<FocusableNode> {
  return Array.from(container.querySelectorAll(selector))
}

function getAvailableNodes(container: FocusableNode, selector: string): Array<FocusableNode> {
  return queryNodes(container, selector).filter((el) => !isElementUnavailable(el))
}

function getFocusableElements(container: FocusableNode): Array<FocusableNode> {
  return getAvailableNodes(container, FOCUSABLE_SELECTOR)
}

function syncToolbarTabIndexes(toolbar: FocusableNode, activeTarget?: FocusableNode): void {
  const buttons = getAvailableNodes(toolbar, TOOLBAR_BUTTON_SELECTOR)
  const allButtons = queryNodes(toolbar, "button")

  allButtons.forEach((button) => {
    if (!buttons.includes(button) && button.getAttribute("tabindex") === "0") {
      button.setAttribute("tabindex", "-1")
    }
  })

  const first = buttons[0]

  if (first === undefined) return

  const active = captureActiveElement()
  const current = buttons.find((button) => button.getAttribute("tabindex") === "0")

  const target =
    activeTarget && buttons.includes(activeTarget)
      ? activeTarget
      : active && buttons.includes(active)
        ? active
        : current ?? first

  buttons.forEach((button) => {
    button.setAttribute("tabindex", button === target ? "0" : "-1")
  })
}

function supportsFieldSizing(): boolean {
  return (
    typeof CSS !== "undefined" &&
    Predicate.isFunction(CSS.supports) &&
    CSS.supports("field-sizing", "content")
  )
}

function attachTextareaResizeObserver(node: HTMLElement): () => void {
  if (supportsFieldSizing() || !Predicate.isFunction(globalThis.ResizeObserver)) {
    return () => undefined
  }

  const observer = new globalThis.ResizeObserver(() => {
    syncTextareaHeight(node)
  })

  observer.observe(node)

  return () => {
    observer.disconnect()
  }
}

function syncTextareaHeight(node: HTMLElement): void {
  if (supportsFieldSizing()) return

  if (
    Predicate.isFunction(globalThis.HTMLTextAreaElement) &&
    node instanceof globalThis.HTMLTextAreaElement
  ) {
    node.style.height = "auto"
    node.style.height = `${node.scrollHeight}px`
  }
}

function focusTitleInput(node: HTMLElement): void {
  focusElement(node)

  const isTextField =
    (Predicate.isFunction(globalThis.HTMLTextAreaElement) &&
      node instanceof globalThis.HTMLTextAreaElement) ||
    (Predicate.isFunction(globalThis.HTMLInputElement) &&
      node instanceof globalThis.HTMLInputElement)

  if (isTextField) {
    const end = node.value.length
    node.setSelectionRange(end, end)
  }
}
