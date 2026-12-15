import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import type { IconOptions } from "../../../shared/icons.ts"
import { type IconName, renderIcon } from "./icons.ts"

type IconButtonSize = "xs" | "sm" | "md"

type IconButtonTone = "default" | "muted" | "bubble"

interface IconButtonOptions<Msg> {
  readonly icon: IconName
  readonly iconOptions?: IconOptions | undefined
  readonly label: string
  readonly title?: string | undefined
  readonly size?: IconButtonSize | undefined
  readonly tone?: IconButtonTone | undefined
  readonly rounded?: "md" | "full" | undefined
  readonly cursor?: "pointer" | "grab" | undefined
  readonly active?: boolean | undefined
  readonly pressed?: boolean | undefined
  readonly className?: Html.ClassToken | undefined
  readonly onClick: View.Handler<Msg, Html.PointerPayload>
}

const SIZE_CLASSES: Record<IconButtonSize, string> = {
  xs: "w-5 h-5",
  sm: "w-6 h-6",
  md: "w-7 h-7",
}

const TONE_CLASSES: Record<IconButtonTone, string> = {
  default: "text-[var(--ed-ink-2)] hover:text-[var(--ed-ink)] hover:bg-[var(--ed-subtle-hover)]",
  muted: "text-[var(--ed-ink-muted)] hover:text-[var(--ed-ink)] hover:bg-[var(--ed-subtle-hover)]",
  bubble:
    "text-[var(--ed-bubble-ink)]/80 hover:text-[var(--ed-bubble-ink)] hover:bg-[var(--ed-bubble-hover)]",
}

export function iconButton<Msg>(h: Html.H<Msg>, options: IconButtonOptions<Msg>) {
  const tone = options.tone ?? "default"

  const activeClass =
    tone === "bubble"
      ? "bg-[var(--ed-bubble-hover)] text-[var(--ed-accent)]"
      : "text-[var(--ed-ink)] bg-[var(--ed-subtle-hover)]"

  return h.button
    .attr("type", "button")
    .attr("aria-label", options.label)
    .attr("title", options.title)
    .attr("aria-pressed", options.pressed !== undefined ? (options.pressed ? "true" : "false") : undefined)
    .class(
      "inline-flex items-center justify-center shrink-0 transition-colors",
      SIZE_CLASSES[options.size ?? "sm"],
      options.rounded === "full" ? "rounded-full" : "rounded-md",
      options.active ? activeClass : TONE_CLASSES[tone],
      options.cursor === "grab" ? "cursor-grab active:cursor-grabbing" : "cursor-pointer",
      options.className,
    )
    .on("click", options.onClick)
    .children(renderIcon(h, options.icon, options.iconOptions))
}
