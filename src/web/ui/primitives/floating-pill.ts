import type { Html } from "effect/ui/html"

type FloatingPillRounded = "lg" | "full"

type FloatingPillMotion = "pop" | "toast"

interface FloatingPillOptions {
  readonly rounded?: FloatingPillRounded | undefined
  readonly motion?: FloatingPillMotion | undefined
  readonly role?: "status" | undefined
  readonly className?: Html.ClassToken | undefined
}

const ROUNDED_CLASSES: Record<FloatingPillRounded, string> = {
  lg: "rounded-lg",
  full: "rounded-full",
}

const MOTION_CLASSES: Record<FloatingPillMotion, string> = {
  pop: "typespace-pop",
  toast: "typespace-toast-in",
}

export function floatingPill<Msg>(h: Html.H<Msg>, options?: FloatingPillOptions) {
  return h.div
    .attr("role", options?.role)
    .class(
      MOTION_CLASSES[options?.motion ?? "pop"],
      "flex items-center border border-[var(--ed-bubble-border)] bg-[var(--ed-bubble-bg)] text-[var(--ed-bubble-ink)] shadow-[var(--ed-shadow-pop)]",
      ROUNDED_CLASSES[options?.rounded ?? "lg"],
      options?.className,
    )
}
