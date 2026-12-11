import type { Html } from "effect/ui/html"
import { renderIcon } from "../../icons.ts"

export interface UndoToastProps<Msg> {
  readonly visible: boolean
  readonly label: string
  readonly sidebarOpen?: boolean
  readonly onUndo: () => Msg
  readonly onDismiss: () => Msg
}

export function renderUndoToast<Msg>(h: Html.H<Msg>, props: UndoToastProps<Msg>) {
  return h.div
    .attr("aria-live", "polite")
    .attr("aria-atomic", "true")
    .class("contents")
    .children(
      props.visible &&
        h.div
          .attr("role", "status")
          .class(
            "typespace-toast-in fixed bottom-5 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 pl-4 pr-2 py-1.5 rounded-full border border-[var(--ed-bubble-border)] bg-[var(--ed-bubble-bg)] text-[var(--ed-bubble-ink)] shadow-[var(--ed-shadow-pop)] text-xs",
            props.sidebarOpen && "md:left-[calc(50%+120px)]",
          )
          .children(
            h.span.class("max-w-xs truncate").children(props.label),
            h.button
              .attr("type", "button")
              .class(
                "inline-flex items-center gap-1 px-2.5 py-1 rounded-full font-medium text-[var(--ed-accent)] hover:bg-[var(--ed-bubble-hover)] transition-colors cursor-pointer",
              )
              .on("click", () => props.onUndo())
              .children(renderIcon(h, "undo"), h.span.children("Undo")),
            h.button
              .attr("type", "button")
              .attr("aria-label", "Dismiss undo toast")
              .class(
                "inline-flex items-center justify-center w-6 h-6 rounded-full text-[var(--ed-bubble-ink)]/70 hover:text-[var(--ed-bubble-ink)] hover:bg-[var(--ed-bubble-hover)] transition-colors cursor-pointer",
              )
              .on("click", () => props.onDismiss())
              .children(renderIcon(h, "close")),
          ),
    )
}
