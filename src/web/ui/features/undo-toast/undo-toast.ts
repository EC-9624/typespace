import type { Html } from "effect/ui/html"
import { floatingPill } from "../../primitives/floating-pill.ts"
import { iconButton } from "../../primitives/icon-button.ts"
import { renderIcon } from "../../primitives/icons.ts"

interface UndoToastProps<Msg> {
  readonly visible: boolean
  readonly label: string
  readonly sidebarOpen?: boolean
  readonly inert?: boolean
  readonly onUndo: () => Msg
  readonly onDismiss: () => Msg
}

export function renderUndoToast<Msg>(h: Html.H<Msg>, props: UndoToastProps<Msg>) {
  return h.div
    .attr("aria-hidden", props.inert ? "true" : undefined)
    .attr("inert", props.inert ? "" : undefined)
    .class("pointer-events-none fixed inset-x-0 bottom-0 z-50")
    .children(
      h.div
        .attr("role", "status")
        .attr("aria-live", "polite")
        .attr("aria-atomic", "true")
        .class("sr-only")
        .children(props.visible ? props.label : ""),
      props.visible &&
        floatingPill(h, {
          rounded: "full",
          motion: "toast",
          className: props.sidebarOpen
            ? "pointer-events-auto fixed bottom-5 left-1/2 -translate-x-1/2 md:left-[calc(50%+120px)] z-50 max-w-[calc(100vw-2rem)] gap-2 pl-4 pr-2 py-1.5 text-xs"
            : "pointer-events-auto fixed bottom-5 left-1/2 -translate-x-1/2 z-50 max-w-[calc(100vw-2rem)] gap-2 pl-4 pr-2 py-1.5 text-xs",
        })
          .attr("role", "region")
          .attr("aria-label", "Undo notification")
          .children(
            h.span.class("min-w-0 max-w-xs truncate").children(props.label),
            h.button
              .attr("type", "button")
              .class(
                "shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-full font-medium text-[var(--ed-accent)] hover:bg-[var(--ed-bubble-hover)] transition-colors cursor-pointer",
              )
              .on("click", () => props.onUndo())
              .children(renderIcon(h, "undo"), h.span.children("Undo")),
            iconButton(h, {
              icon: "close",
              label: "Dismiss undo toast",
              size: "sm",
              tone: "bubble",
              rounded: "full",
              onClick: () => props.onDismiss(),
            }),
          ),
    )
}
