import { Effect, Predicate, Ref, Schema, Stream } from "effect"
import { Component, Mount } from "effect/ui"
import { Theme } from "../../../shared/domain/document.ts"

interface ThemeSyncState {
  readonly syncedTheme: Theme | null
  readonly cancelPending: () => void
}

interface ThemeFrameHandle {
  frameId: number | null
  cancelled: boolean
}

export const MountThemeSync = Mount.make(
  "Typespace.ThemeSync",
  {
    args: {
      theme: Theme,
      deferInitialSync: Schema.optionalKey(Schema.Boolean),
    },
  },
  (_node: HTMLElement, _initialArgs, changes) =>
    Effect.gen(function* () {
      const stateRef = yield* Ref.make<ThemeSyncState>({
        syncedTheme: null,
        cancelPending: () => undefined,
      })

      yield* Stream.runForEach(changes, (next) => {
        if (next.deferInitialSync) return Effect.void

        return Effect.uninterruptible(
          Effect.gen(function* () {
            const current = yield* Ref.get(stateRef)

            if (current.syncedTheme === next.theme) return

            const suppressTransitions = current.syncedTheme !== null

            const cancelPending = yield* Effect.sync(() => {
              current.cancelPending()

              return applyDocumentTheme(next.theme, suppressTransitions)
            })

            yield* Ref.set(stateRef, {
              syncedTheme: next.theme,
              cancelPending,
            })
          }),
        )
      }).pipe(
        Effect.ensuring(
          Effect.gen(function* () {
            const current = yield* Ref.get(stateRef)

            yield* Effect.sync(() => {
              current.cancelPending()

              if (typeof document === "undefined") return

              document.documentElement.removeAttribute("data-theme-switching")
            })
          }),
        ),
      )

      return Component.noop
    }),
)

export function applyDocumentTheme(theme: Theme, suppressTransitions = false): () => void {
  if (typeof document === "undefined") return () => undefined

  const root = document.documentElement

  if (suppressTransitions) {
    root.setAttribute("data-theme-switching", "true")
  }

  root.setAttribute("data-theme", theme)

  const colorSchemeMeta = document.querySelector('meta[name="color-scheme"]')

  if (colorSchemeMeta) {
    colorSchemeMeta.setAttribute("content", theme)
  }

  if (!suppressTransitions) return () => undefined

  // Flush style recalculation while transitions are paused so every surface repaints atomically.
  void root.offsetHeight

  if (!Predicate.isFunction(globalThis.requestAnimationFrame)) {
    root.removeAttribute("data-theme-switching")

    return () => undefined
  }

  const handle: ThemeFrameHandle = {
    frameId: null,
    cancelled: false,
  }

  // Wait two animation frames so the repainted theme commits before transitions re-enable.
  handle.frameId = globalThis.requestAnimationFrame(() => {
    if (handle.cancelled) return

    handle.frameId = globalThis.requestAnimationFrame(() => {
      handle.frameId = null

      if (handle.cancelled) return

      root.removeAttribute("data-theme-switching")
    })
  })

  return () => {
    handle.cancelled = true

    if (handle.frameId !== null && Predicate.isFunction(globalThis.cancelAnimationFrame)) {
      globalThis.cancelAnimationFrame(handle.frameId)
      handle.frameId = null
    }
  }
}
