import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import type { IconOptions } from "@typespace/shared/icons/icon-paths"
import { type IconName, renderIcon } from "../icons.ts"

export type IconButtonSize = "xs" | "sm" | "md"

export type IconButtonTone = "default" | "muted" | "bubble" | "bubbleDanger"

export interface IconButtonOptions<Msg> {
  readonly icon: IconName
  readonly iconOptions?: IconOptions
  readonly label: string
  readonly title?: string
  readonly size?: IconButtonSize
  readonly tone?: IconButtonTone
  readonly rounded?: "md" | "full"
  readonly cursor?: "pointer" | "grab"
  readonly active?: boolean
  readonly disabled?: boolean
  readonly pressed?: boolean
  readonly className?: Html.ClassToken
  readonly onClick: View.Handler<Msg, Html.PointerPayload>
}

export function iconButton<Msg>(h: Html.H<Msg>, options: IconButtonOptions<Msg>) {
  const disabled = options.disabled ?? false

  return h.button
    .attr("type", "button")
    .attr("aria-label", options.label)
    .attr("title", options.title)
    .attr("aria-pressed", options.pressed !== undefined ? (options.pressed ? "true" : "false") : undefined)
    .disabled(disabled)
    .class(
      "inline-flex items-center justify-center shrink-0 transition-colors",
      iconButtonSizeClass(options.size ?? "sm"),
      options.rounded === "full" ? "rounded-full" : "rounded-md",
      iconButtonToneClass(options.tone ?? "default", options.active ?? false),
      disabled
        ? "opacity-45 cursor-not-allowed"
        : options.cursor === "grab"
          ? "cursor-grab active:cursor-grabbing"
          : "cursor-pointer",
      options.className,
    )
    .on("click", options.onClick)
    .children(renderIcon(h, options.icon, options.iconOptions))
}

function iconButtonSizeClass(size: IconButtonSize): string {
  if (size === "xs") return "w-5 h-5"

  if (size === "md") return "w-7 h-7"

  return "w-6 h-6"
}

function iconButtonToneClass(tone: IconButtonTone, active: boolean): string {
  if (tone === "bubbleDanger") {
    return "text-[var(--ed-bubble-ink)]/80 hover:text-[var(--ed-accent)] hover:bg-[var(--ed-bubble-hover)]"
  }

  if (tone === "bubble") {
    return active
      ? "bg-[var(--ed-bubble-hover)] text-[var(--ed-accent)]"
      : "text-[var(--ed-bubble-ink)]/80 hover:text-[var(--ed-bubble-ink)] hover:bg-[var(--ed-bubble-hover)]"
  }

  if (active) {
    return "text-[var(--ed-ink)] bg-[var(--ed-subtle-hover)]"
  }

  if (tone === "muted") {
    return "text-[var(--ed-ink-muted)] hover:text-[var(--ed-ink)] hover:bg-[var(--ed-subtle-hover)]"
  }

  return "text-[var(--ed-ink-2)] hover:text-[var(--ed-ink)] hover:bg-[var(--ed-subtle-hover)]"
}
