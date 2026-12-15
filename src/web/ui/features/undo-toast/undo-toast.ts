import type { Html } from "effect/ui/html"
import { floatingPill } from "../../primitives/floating-pill.ts"
import { iconButton } from "../../primitives/icon-button.ts"
import { renderIcon } from "../../primitives/icons.ts"

interface UndoToastProps<Msg> {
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
        floatingPill(h, {
          rounded: "full",
          motion: "toast",
          role: "status",
          className: props.sidebarOpen
            ? "fixed bottom-5 left-1/2 -translate-x-1/2 md:left-[calc(50%+120px)] z-50 gap-2 pl-4 pr-2 py-1.5 text-xs"
            : "fixed bottom-5 left-1/2 -translate-x-1/2 z-50 gap-2 pl-4 pr-2 py-1.5 text-xs",
        }).children(
          h.span.class("max-w-xs truncate").children(props.label),
          h.button
            .attr("type", "button")
            .class(
              "inline-flex items-center gap-1 px-2.5 py-1 rounded-full font-medium text-[var(--ed-accent)] hover:bg-[var(--ed-bubble-hover)] transition-colors cursor-pointer",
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
