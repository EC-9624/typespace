import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import { type IconName, renderIcon } from "../icons.ts"

export type StatusPillTone = "muted" | "accent" | "warning"

export interface StatusPillOptions<Msg> {
  readonly label: string
  readonly title?: string
  readonly tone?: StatusPillTone
  readonly icon?: IconName
  readonly pulse?: boolean
  readonly compactLabelOnMobile?: boolean
  readonly className?: Html.ClassToken
  readonly onClick?: View.Handler<Msg, Html.PointerPayload>
}

export function statusPill<Msg>(h: Html.H<Msg>, options: StatusPillOptions<Msg>) {
  const tone = options.tone ?? "muted"
  const interactive = options.onClick !== undefined

  const leading =
    options.icon !== undefined
      ? renderIcon(h, options.icon, { size: 11, strokeWidth: 2 })
      : h.span
          .attr("aria-hidden", "true")
          .class(
            "w-1.5 h-1.5 rounded-full",
            statusDotClass(tone, interactive),
            options.pulse && "animate-pulse",
          )

  const text = h.span
    .class(options.compactLabelOnMobile && "sr-only sm:not-sr-only")
    .children(options.label)

  if (options.onClick !== undefined) {
    return h.button
      .attr("type", "button")
      .attr("title", options.title)
      .class(
        "inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-medium hover:bg-[var(--ed-subtle-hover)] transition-colors cursor-pointer",
        tone === "warning" ? "text-amber-600 dark:text-amber-400" : "text-[var(--ed-ink-muted)]",
        options.className,
      )
      .on("click", options.onClick)
      .children(leading, text)
  }

  return h.span
    .attr("title", options.title)
    .class(
      "inline-flex items-center text-[11px] text-[var(--ed-ink-muted)] select-none",
      options.icon !== undefined ? "gap-1" : "gap-1.5",
      options.className,
    )
    .children(leading, text)
}

function statusDotClass(tone: StatusPillTone, interactive: boolean): string {
  if (tone === "accent") return "bg-[var(--ed-accent)]"

  if (tone === "warning") return interactive ? "bg-amber-500" : "bg-amber-500/80"

  return "bg-[var(--ed-ink-muted)]"
}
