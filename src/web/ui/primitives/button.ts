import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"

type ButtonVariant = "ghost" | "subtle" | "accent"

type ButtonSize = "xs" | "sm" | "md"

type ButtonAlign = "center" | "start" | "between"

type ButtonRounded = "md" | "lg"

interface UiButtonOptions<Msg> {
  readonly variant: ButtonVariant
  readonly size?: ButtonSize | undefined
  readonly align?: ButtonAlign | undefined
  readonly rounded?: ButtonRounded | undefined
  readonly label?: string | undefined
  readonly title?: string | undefined
  readonly disabled?: boolean | undefined
  readonly className?: Html.ClassToken | undefined
  readonly onClick: View.Handler<Msg, Html.PointerPayload>
}

const ALIGN_CLASSES: Record<ButtonAlign, string> = {
  center: "justify-center",
  start: "justify-start text-left",
  between: "justify-between text-left",
}

const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: "h-6 px-2 text-xs",
  sm: "h-7 px-2.5 text-xs",
  md: "h-8 px-2 text-xs",
}

const ROUNDED_CLASSES: Record<ButtonRounded, string> = {
  md: "rounded-md",
  lg: "rounded-lg",
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  ghost: "text-[var(--ed-ink-2)] hover:text-[var(--ed-ink)] hover:bg-[var(--ed-subtle-hover)]",
  subtle:
    "border border-[var(--ed-border)] bg-[var(--ed-subtle)] text-[var(--ed-ink)] hover:bg-[var(--ed-subtle-hover)]",
  accent: "bg-[var(--ed-accent-bg)] text-[var(--ed-accent-ink)] hover:opacity-90",
}

export function uiButton<Msg>(h: Html.H<Msg>, options: UiButtonOptions<Msg>) {
  const disabled = options.disabled ?? false

  return h.button
    .attr("type", "button")
    .attr("aria-label", options.label)
    .attr("title", options.title)
    .disabled(disabled)
    .class(
      "inline-flex items-center gap-1.5 font-medium transition-[color,background-color,border-color,opacity]",
      disabled ? "opacity-45 cursor-not-allowed" : "cursor-pointer",
      ALIGN_CLASSES[options.align ?? "center"],
      SIZE_CLASSES[options.size ?? "sm"],
      ROUNDED_CLASSES[options.rounded ?? "md"],
      VARIANT_CLASSES[options.variant],
      options.className,
    )
    .on("click", disabled ? () => undefined : options.onClick)
}
