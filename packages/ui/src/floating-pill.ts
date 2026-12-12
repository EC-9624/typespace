import type { Html } from "effect/ui/html"

export type FloatingPillRounded = "lg" | "full"

export type FloatingPillMotion = "pop" | "toast" | "none"

export interface FloatingPillOptions {
  readonly rounded?: FloatingPillRounded
  readonly motion?: FloatingPillMotion
  readonly role?: "status" | "toolbar" | "group"
  readonly label?: string
  readonly className?: Html.ClassToken
}

export function floatingPill<Msg>(h: Html.H<Msg>, options?: FloatingPillOptions) {
  const rounded = options?.rounded ?? "lg"
  const motion = options?.motion ?? "pop"

  return h.div
    .attr("role", options?.role)
    .attr("aria-label", options?.label)
    .class(
      motion === "pop" && "typespace-pop",
      motion === "toast" && "typespace-toast-in",
      "flex items-center border border-[var(--ed-bubble-border)] bg-[var(--ed-bubble-bg)] text-[var(--ed-bubble-ink)] shadow-[var(--ed-shadow-pop)]",
      rounded === "full" ? "rounded-full" : "rounded-lg",
      options?.className,
    )
}
