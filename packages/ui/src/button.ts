import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"

export type ButtonVariant = "ghost" | "subtle" | "accent" | "danger"

export type ButtonSize = "xs" | "sm" | "md"

export interface UiButtonOptions<Msg> {
  readonly variant: ButtonVariant
  readonly size?: ButtonSize
  readonly align?: "center" | "start" | "between"
  readonly rounded?: "md" | "lg" | "full"
  readonly label?: string
  readonly title?: string
  readonly disabled?: boolean
  readonly className?: Html.ClassToken
  readonly onClick: View.Handler<Msg, Html.PointerPayload>
}

export function uiButton<Msg>(h: Html.H<Msg>, options: UiButtonOptions<Msg>) {
  const disabled = options.disabled ?? false

  return h.button
    .attr("type", "button")
    .attr("aria-label", options.label)
    .attr("title", options.title)
    .disabled(disabled)
    .class(
      "inline-flex items-center gap-1.5 font-medium transition-colors",
      buttonAlignClass(options.align ?? "center"),
      buttonSizeClass(options.size ?? "sm"),
      buttonRoundedClass(options.rounded ?? "md"),
      buttonVariantClass(options.variant),
      disabled ? "opacity-45 cursor-not-allowed" : "cursor-pointer",
      options.className,
    )
    .on("click", options.onClick)
}

function buttonAlignClass(align: "center" | "start" | "between"): string {
  if (align === "start") return "justify-start text-left"

  if (align === "between") return "justify-between text-left"

  return "justify-center"
}

function buttonSizeClass(size: ButtonSize): string {
  if (size === "xs") return "h-6 px-2 text-xs"

  if (size === "md") return "h-8 px-2 text-xs"

  return "h-7 px-2.5 text-xs"
}

function buttonRoundedClass(rounded: "md" | "lg" | "full"): string {
  if (rounded === "lg") return "rounded-lg"

  if (rounded === "full") return "rounded-full"

  return "rounded-md"
}

function buttonVariantClass(variant: ButtonVariant): string {
  if (variant === "subtle") {
    return "border border-[var(--ed-border)] bg-[var(--ed-subtle)] text-[var(--ed-ink)] hover:bg-[var(--ed-subtle-hover)]"
  }

  if (variant === "accent") {
    return "bg-[var(--ed-accent)] text-white hover:opacity-90"
  }

  if (variant === "danger") {
    return "text-[var(--ed-accent)] hover:bg-[var(--ed-accent-soft)]"
  }

  return "text-[var(--ed-ink-2)] hover:text-[var(--ed-ink)] hover:bg-[var(--ed-subtle-hover)]"
}
