import { Effect, Predicate, Ref, Stream } from "effect"
import { Component, Mount } from "effect/ui"
import { Theme } from "../../../shared/domain/document.ts"

interface PendingThemeFrame {
  id: number | null
}

const pendingThemeFrame: PendingThemeFrame = { id: null }

export const MountThemeSync = Mount.make(
  "Typespace.ThemeSync",
  {
    args: {
      theme: Theme,
    },
  },
  (_node: HTMLElement, initialArgs, changes) =>
    Effect.gen(function* () {
      const prevThemeRef = yield* Ref.make<Theme>(initialArgs.theme)

      yield* Effect.sync(() => applyDocumentTheme(initialArgs.theme, false))

      yield* Stream.runForEach(changes, (next) =>
        Effect.gen(function* () {
          const prevTheme = yield* Ref.getAndSet(prevThemeRef, next.theme)

          if (prevTheme === next.theme) return

          yield* Effect.sync(() => applyDocumentTheme(next.theme, true))
        }),
      )

      return Component.noop
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (pendingThemeFrame.id !== null && Predicate.isFunction(globalThis.cancelAnimationFrame)) {
            globalThis.cancelAnimationFrame(pendingThemeFrame.id)
            pendingThemeFrame.id = null
          }

          if (typeof document === "undefined") return

          document.documentElement.removeAttribute("data-theme-switching")
        }),
      ),
    ),
)

export function applyDocumentTheme(theme: Theme, suppressTransitions = false): void {
  if (typeof document === "undefined") return

  if (pendingThemeFrame.id !== null && Predicate.isFunction(globalThis.cancelAnimationFrame)) {
    globalThis.cancelAnimationFrame(pendingThemeFrame.id)
    pendingThemeFrame.id = null
  }

  const root = document.documentElement

  if (suppressTransitions) {
    root.setAttribute("data-theme-switching", "true")
  }

  root.setAttribute("data-theme", theme)

  const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]')

  if (colorSchemeMeta) {
    colorSchemeMeta.setAttribute("content", theme)
  }

  if (!suppressTransitions) return

  // Flush style recalculation while transitions are paused so every surface repaints atomically.
  void root.offsetHeight

  if (Predicate.isFunction(globalThis.requestAnimationFrame)) {
    pendingThemeFrame.id = globalThis.requestAnimationFrame(() => {
      pendingThemeFrame.id = null
      root.removeAttribute("data-theme-switching")
    })

    return
  }

  root.removeAttribute("data-theme-switching")
}
