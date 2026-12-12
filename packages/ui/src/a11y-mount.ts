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

export const MountAutoFocus = Mount.make(
  "Typespace.AutoFocus",
  {
    args: {
      selectText: Schema.optionalKey(Schema.Boolean),
      restoreOnUnmount: Schema.optionalKey(Schema.Boolean),
    },
  },
  (node: HTMLElement, initialArgs, changes) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const previous = captureActiveElement()

        focusElement(node)

        if (initialArgs.selectText && "select" in node && Predicate.isFunction(node.select)) {
          node.select()
        }

        return previous
      }),
      () => Stream.runDrain(changes).pipe(Effect.as(Component.noop)),
      (previous) =>
        Effect.sync(() => {
          if (initialArgs.restoreOnUnmount) {
            restoreFocusIfNeeded(node, previous)
          }
        }),
    ),
)

export const MountModalTrap = Mount.make(
  "Typespace.ModalTrap",
  {
    args: {
      label: Schema.String,
    },
  },
  (node: HTMLElement, _initialArgs, changes) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const previous = captureActiveElement()
        const initialTarget = findInitialFocusTarget(node)

        focusElement(initialTarget ?? node)

        const onKeyDown = (event: KeyboardEvent) => {
          handleModalTabKey(event, node)
        }

        node.addEventListener("keydown", onKeyDown)

        return { previous, onKeyDown }
      }),
      () => Stream.runDrain(changes).pipe(Effect.as(Component.noop)),
      (ctx) =>
        Effect.sync(() => {
          node.removeEventListener("keydown", ctx.onKeyDown)
          restoreFocusElement(ctx.previous)
        }),
    ),
)

export const MountMenuFocus = Mount.make(
  "Typespace.MenuFocus",
  {
    args: {},
  },
  (node: HTMLElement, _initialArgs, changes) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const previous = captureActiveElement()
        const firstItem = getMenuItems(node)[0]

        if (firstItem) {
          focusElement(firstItem)
        }

        const onKeyDown = (event: KeyboardEvent) => {
          handleMenuArrowKeys(event, node)
        }

        node.addEventListener("keydown", onKeyDown)

        return { previous, onKeyDown }
      }),
      () => Stream.runDrain(changes).pipe(Effect.as(Component.noop)),
      (ctx) =>
        Effect.sync(() => {
          node.removeEventListener("keydown", ctx.onKeyDown)
          restoreFocusIfNeeded(node, ctx.previous)
        }),
    ),
)

export const MountToolbarFocus = Mount.make(
  "Typespace.ToolbarFocus",
  {
    args: {},
  },
  (node: HTMLElement, _initialArgs, changes) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        syncToolbarTabIndexes(node)

        const onKeyDown = (event: KeyboardEvent) => {
          handleToolbarArrowKeys(event, node)
        }

        const onFocusIn = (event: FocusEvent) => {
          if (event.target instanceof HTMLElement) {
            syncToolbarTabIndexes(node, event.target)
          }
        }

        node.addEventListener("keydown", onKeyDown)
        node.addEventListener("focusin", onFocusIn)

        return { onKeyDown, onFocusIn }
      }),
      () => Stream.runDrain(changes).pipe(Effect.as(Component.noop)),
      (ctx) =>
        Effect.sync(() => {
          node.removeEventListener("keydown", ctx.onKeyDown)
          node.removeEventListener("focusin", ctx.onFocusIn)
        }),
    ),
)

export const MountScrollActiveOption = Mount.make(
  "Typespace.ScrollActiveOption",
  {
    args: {
      activeIndex: Schema.Finite,
    },
  },
  (node: HTMLElement, _initialArgs, changes) =>
    Effect.gen(function* () {
      yield* Effect.sync(() => scrollActiveOptionIntoView(node))

      yield* Stream.runForEach(changes, () =>
        Effect.sync(() => scrollActiveOptionIntoView(node)),
      )

      return Component.noop
    }),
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

  if (focusables.length === 0) {
    event.preventDefault()
    focusElement(container)

    return
  }

  const first = focusables[0]!
  const last = focusables[focusables.length - 1]!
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
  const step = resolveCyclicStep(event.key, "ArrowUp", "ArrowDown")

  if (step === null) return

  const items = getMenuItems(menu)

  if (items.length === 0) return

  const active = captureActiveElement()
  const currentIndex = active ? items.indexOf(active) : -1

  event.preventDefault()
  event.stopPropagation()
  focusElement(pickCyclicItem(items, currentIndex, step))
}

export function handleToolbarArrowKeys(event: KeyNavEvent, toolbar: FocusableNode): void {
  const step = resolveCyclicStep(event.key, "ArrowLeft", "ArrowRight")

  if (step === null) return

  const buttons = getToolbarButtons(toolbar)

  if (buttons.length === 0) return

  const active = captureActiveElement()
  const currentIndex = active ? buttons.indexOf(active) : -1

  if (currentIndex === -1) return

  event.preventDefault()

  const target = pickCyclicItem(buttons, currentIndex, step)
  syncToolbarTabIndexes(toolbar, target)
  focusElement(target)
}

function resolveCyclicStep(
  key: string,
  prevKey: string,
  nextKey: string,
): "first" | "last" | -1 | 1 | null {
  if (key === "Home") return "first"

  if (key === "End") return "last"

  if (key === nextKey) return 1

  if (key === prevKey) return -1

  return null
}

function pickCyclicItem(
  items: ReadonlyArray<FocusableNode>,
  currentIndex: number,
  step: "first" | "last" | -1 | 1,
): FocusableNode {
  if (step === "first") return items[0]!

  if (step === "last") return items[items.length - 1]!

  const nextIndex =
    currentIndex === -1
      ? step > 0
        ? 0
        : items.length - 1
      : (currentIndex + step + items.length) % items.length

  return items[nextIndex]!
}

function captureActiveElement(): FocusableNode | null {
  if (typeof document === "undefined") return null

  const active = document.activeElement

  if (active && Predicate.isFunction(HTMLElement) && active instanceof HTMLElement) {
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

function getFocusableElements(container: FocusableNode): Array<FocusableNode> {
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hasAttribute("inert") && el.getAttribute("aria-hidden") !== "true",
  )
}

function getMenuItems(menu: FocusableNode): Array<FocusableNode> {
  return Array.from(menu.querySelectorAll(MENU_ITEM_SELECTOR))
}

function getToolbarButtons(toolbar: FocusableNode): Array<FocusableNode> {
  return Array.from(
    toolbar.querySelectorAll("button:not([disabled]):not([aria-disabled='true'])"),
  )
}

function syncToolbarTabIndexes(toolbar: FocusableNode, activeTarget?: FocusableNode): void {
  const buttons = getToolbarButtons(toolbar)

  if (buttons.length === 0) return

  const target = activeTarget && buttons.includes(activeTarget) ? activeTarget : buttons[0]!

  buttons.forEach((button) => {
    button.setAttribute("tabindex", button === target ? "0" : "-1")
  })
}
