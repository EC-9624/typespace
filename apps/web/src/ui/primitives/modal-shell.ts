import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { MountModalTrap } from "../mount/a11y-mount.ts"

export interface ModalShellOptions<Msg, C extends View.Children<Msg>> {
  readonly label: string
  readonly backdropTestId?: string
  readonly dialogClassName?: Html.ClassToken
  readonly onBackdropClick: View.Handler<Msg, Html.PointerPayload>
  readonly children: C
}

export function modalShell<Msg, C extends View.Children<Msg>>(
  h: Html.H<Msg>,
  options: ModalShellOptions<Msg, C>,
) {
  return h.div
    .attr("data-testid", options.backdropTestId)
    .class(
      "typespace-fade fixed inset-0 z-[60] flex items-start justify-center pt-[14vh] px-4 bg-[var(--ed-scrim)] overscroll-contain",
    )
    .on("click", options.onBackdropClick)
    .children(
      h.div
        .attr("role", "dialog")
        .attr("aria-modal", "true")
        .attr("aria-label", options.label)
        .attr("tabindex", "-1")
        .class(
          "typespace-pop w-full rounded-xl border border-[var(--ed-border)] bg-[var(--ed-elevated)] shadow-[var(--ed-shadow-pop)] overflow-hidden overscroll-contain",
          options.dialogClassName ?? "max-w-[520px]",
        )
        .onMount(MountModalTrap({ label: options.label }))
        .on("click", () => undefined)
        .children(options.children),
    )
}
