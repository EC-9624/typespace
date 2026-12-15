import { Effect, Predicate, Schema, Stream } from "effect"
import { Component, Mount } from "effect/ui"

export interface FocusableNode {
  focus(options?: { readonly preventScroll?: boolean }): void
  setAttribute(name: string, value: string): void
  getAttribute(name: string): string | null
  hasAttribute(name: string): boolean
  contains(target: Node | FocusableNode | null): boolean
  querySelectorAll(selector: string): Iterable<FocusableNode>
}

export interface KeyNavEvent {
  readonly key: string
  readonly shiftKey: boolean
  preventDefault(): void
  stopPropagation(): void
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled]):not([aria-disabled='true'])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ")

const MENU_ITEM_SELECTOR = [
  "[role='menuitem']:not([disabled]):not([aria-disabled='true'])",
  "[role='menuitemradio']:not([disabled]):not([aria-disabled='true'])",
  "[role='menuitemcheckbox']:not([disabled]):not([aria-disabled='true'])",
].join(", ")

const TOOLBAR_BUTTON_SELECTOR = "button:not([disabled]):not([aria-disabled='true'])"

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

      node.addEventListener("keydown", (event) => handleModalTabKey(event, node), {
        signal: controller.signal,
      })

      return () => {
        controller.abort()
        restoreFocusElement(previous)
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
      const firstItem = queryNodes(node, MENU_ITEM_SELECTOR)[0]

      if (firstItem) {
        focusElement(firstItem)
      }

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
          if (event.target instanceof HTMLElement) {
            syncToolbarTabIndexes(node, event.target)
          }
        },
        { signal: controller.signal },
      )

      return () => {
        controller.abort()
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
  (node: HTMLElement, initialArgs, changes) =>
    mountSyncArgs(initialArgs, changes, () => scrollActiveOptionIntoView(node)),
)

export const MountTitleField = Mount.make(
  "Typespace.TitleField",
  {
    args: {
      value: Schema.String,
      focusSeq: Schema.Finite,
    },
  },
  (node: HTMLElement, initialArgs, changes) => {
    const state = { lastFocusSeq: 0 }

    return mountSyncArgs(initialArgs, changes, (args) => {
      syncTextareaHeight(node)

      if (args.focusSeq > state.lastFocusSeq) {
        state.lastFocusSeq = args.focusSeq
        focusTitleInput(node)
      }
    })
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
  if (event.key !== "Tab") return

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
    queryNodes(menu, MENU_ITEM_SELECTOR),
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
    queryNodes(toolbar, TOOLBAR_BUTTON_SELECTOR),
    "ArrowLeft",
    "ArrowRight",
    true,
  )

  if (target === null) return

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

function mountSyncArgs<A>(initialArgs: A, changes: Stream.Stream<A>, apply: (args: A) => void) {
  return Effect.gen(function* () {
    yield* Effect.sync(() => apply(initialArgs))

    yield* Stream.runForEach(changes, (next) => Effect.sync(() => apply(next)))

    return Component.noop
  })
}

function stepCyclicFocus(
  event: KeyNavEvent,
  items: ReadonlyArray<FocusableNode>,
  prevKey: string,
  nextKey: string,
  requireActive: boolean,
): FocusableNode | null {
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

  if (
    active &&
    Predicate.isFunction(globalThis.HTMLElement) &&
    active instanceof globalThis.HTMLElement
  ) {
    return active
  }

  return null
}

function focusElement(element: FocusableNode): void {
  if (Predicate.isFunction(element.focus)) {
    element.focus({ preventScroll: true })
  }
}

function restoreFocusElement(previous: FocusableNode | null): void {
  if (previous === null) return

  if ("isConnected" in previous && previous.isConnected === false) return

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
  const auto = container.querySelector<HTMLElement>("[autofocus], [data-autofocus='true']")

  if (auto) return auto

  return getFocusableElements(container)[0] ?? null
}

function queryNodes(container: FocusableNode, selector: string): Array<FocusableNode> {
  return Array.from(container.querySelectorAll(selector))
}

function getFocusableElements(container: FocusableNode): Array<FocusableNode> {
  return queryNodes(container, FOCUSABLE_SELECTOR).filter(
    (el) => !el.hasAttribute("inert") && el.getAttribute("aria-hidden") !== "true",
  )
}

function syncToolbarTabIndexes(toolbar: FocusableNode, activeTarget?: FocusableNode): void {
  const buttons = queryNodes(toolbar, TOOLBAR_BUTTON_SELECTOR)
  const first = buttons[0]

  if (first === undefined) return

  const target = activeTarget && buttons.includes(activeTarget) ? activeTarget : first

  buttons.forEach((button) => {
    button.setAttribute("tabindex", button === target ? "0" : "-1")
  })
}

function syncTextareaHeight(node: HTMLElement): void {
  if (
    typeof CSS !== "undefined" &&
    Predicate.isFunction(CSS.supports) &&
    CSS.supports("field-sizing", "content")
  ) {
    return
  }

  if (node instanceof HTMLTextAreaElement) {
    node.style.height = "auto"
    node.style.height = `${node.scrollHeight}px`
  }
}

function focusTitleInput(node: HTMLElement): void {
  focusElement(node)

  if (node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement) {
    const end = node.value.length
    node.setSelectionRange(end, end)
  }
}
