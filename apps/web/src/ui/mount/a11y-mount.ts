import { Effect, Predicate, Queue, Schema, Stream } from "effect"
import { Component, Mount } from "effect/ui"

export const MountDocumentTitle = Mount.make(
  "Typespace.DocumentTitle",
  {
    args: {
      title: Schema.String,
    },
  },
  (_node: HTMLElement, initialArgs, changes) =>
    Effect.gen(function* () {
      yield* Effect.sync(() => applyDocumentTitle(initialArgs.title))

      yield* Stream.runForEach(changes, (next) =>
        Effect.sync(() => applyDocumentTitle(next.title)),
      )

      return Component.noop
    }),
)

export const MountTitleField = Mount.make(
  "Typespace.TitleField",
  {
    args: {
      value: Schema.String,
      focusSeq: Schema.Finite,
    },
  },
  (node: HTMLElement, initialArgs, changes) =>
    Effect.gen(function* () {
      const state = { lastFocusSeq: initialArgs.focusSeq }

      yield* Effect.sync(() => {
        syncTextareaHeight(node)

        if (initialArgs.focusSeq > 0) {
          focusTitleInput(node)
        }
      })

      yield* Stream.runForEach(changes, (next) =>
        Effect.sync(() => {
          syncTextareaHeight(node)

          if (next.focusSeq > state.lastFocusSeq) {
            state.lastFocusSeq = next.focusSeq
            focusTitleInput(node)
          }
        }),
      )

      return Component.noop
    }),
)

export const MountViewportMode = Mount.makeStream(
  "Typespace.ViewportMode",
  {
    args: {},
  },
  (): Stream.Stream<boolean> => {
    if (typeof window === "undefined" || !Predicate.isFunction(window.matchMedia)) {
      return Stream.empty
    }

    return Stream.callback<boolean>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const mql = window.matchMedia("(max-width: 767px)")
          Queue.offerUnsafe(queue, mql.matches)

          const onChange = (event: MediaQueryListEvent) => {
            Queue.offerUnsafe(queue, event.matches)
          }

          mql.addEventListener("change", onChange)

          return { mql, onChange }
        }),
        (ctx) =>
          Effect.sync(() => {
            ctx.mql.removeEventListener("change", ctx.onChange)
          }),
      ),
    )
  },
)

export function formatDocumentTitle(pageTitle: string): string {
  const trimmed = pageTitle.trim()

  return trimmed.length > 0 ? `${trimmed} — Typespace` : "Untitled — Typespace"
}

export function applyDocumentTitle(pageTitle: string): void {
  if (typeof document === "undefined") return

  document.title = formatDocumentTitle(pageTitle)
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
  if (Predicate.isFunction(node.focus)) {
    node.focus({ preventScroll: true })
  }

  if (node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement) {
    const end = node.value.length
    node.setSelectionRange(end, end)
  }
}
