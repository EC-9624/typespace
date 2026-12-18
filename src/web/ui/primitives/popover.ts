import type { View } from "effect/ui"
import type { Html } from "effect/ui/html"
import type { IconName, IconOptions } from "../../../shared/icons.ts"
import { MountMenuFocus } from "../mount/a11y-mount.ts"
import { renderIcon } from "./icons.ts"

interface PopoverSurfaceOptions {
  readonly role?: "menu" | undefined
  readonly label?: string | undefined
  readonly className?: Html.ClassToken | undefined
}

export function popoverSurface<Msg>(h: Html.H<Msg>, options?: PopoverSurfaceOptions) {
  return h.div
    .attr("role", options?.role)
    .attr("aria-label", options?.label)
    .class(
      "typespace-pop rounded-xl border border-[var(--ed-border)] bg-[var(--ed-elevated)] shadow-[var(--ed-shadow-pop)]",
      options?.className,
    )
}

interface MenuPopoverOptions<Msg> {
  readonly label: string
  readonly className?: Html.ClassToken | undefined
  readonly onClose: () => Msg
}

export function menuPopover<Msg>(h: Html.H<Msg>, options: MenuPopoverOptions<Msg>) {
  return popoverSurface(h, {
    role: "menu",
    label: options.label,
    className: options.className,
  })
    .attr("tabindex", "-1")
    .onMount(MountMenuFocus({}))
    .on(
      "keydown",
      (event) => (event.key === "Escape" || event.key === "Tab" ? options.onClose() : undefined),
      { preventDefault: true },
    )
}

export function menuSectionLabel<Msg>(
  h: Html.H<Msg>,
  label: string,
  className?: Html.ClassToken,
) {
  return h.div
    .attr("role", "presentation")
    .attr("aria-hidden", "true")
    .class(
      "text-[10px] font-semibold uppercase tracking-wider text-[var(--ed-ink-muted)]",
      className ?? "px-2 py-1",
    )
    .children(label)
}

type MenuRowRole = "menuitem" | "menuitemradio" | "option"

interface MenuRowOptions<Msg> {
  readonly label: string
  readonly description?: string | undefined
  readonly icon?: IconName | undefined
  readonly iconOptions?: IconOptions | undefined
  readonly iconBox?: boolean | undefined
  readonly role?: MenuRowRole | undefined
  readonly active?: boolean | undefined
  readonly checked?: boolean | undefined
  readonly destructive?: boolean | undefined
  readonly disabled?: boolean | undefined
  readonly compact?: boolean | undefined
  readonly hint?: string | undefined
  readonly onClick: View.Handler<Msg, Html.PointerPayload>
  readonly onPointerEnter?: View.Handler<Msg, Html.PointerPayload> | undefined
}

export function menuRow<Msg>(h: Html.H<Msg>, options: MenuRowOptions<Msg>) {
  const role = options.role ?? "menuitem"
  const active = options.active ?? false
  const checked = options.checked ?? false
  const disabled = options.disabled ?? false

  const button = h.button
    .attr("type", "button")
    .attr("role", role)
    .attr("tabindex", "-1")
    .attr("aria-checked", role === "menuitemradio" ? (checked ? "true" : "false") : undefined)
    .attr("aria-selected", role === "option" ? (active ? "true" : "false") : undefined)
    .disabled(disabled)
    .class(
      "w-full flex items-center text-left text-xs transition-colors",
      options.iconBox
        ? "gap-2.5 px-2 py-1.5 rounded-lg"
        : options.compact
          ? "gap-2 px-2 py-1 rounded-md"
          : "gap-2 px-2 py-1.5 rounded-md",
      menuRowToneClass(disabled, options.destructive ?? false, active, checked),
    )
    .on("click", disabled ? () => undefined : options.onClick)
    .children(
      renderMenuRowIcon(h, options, active),
      renderMenuRowBody(h, options),
      options.hint !== undefined &&
        h.span
          .class("text-[11px] font-mono text-[var(--ed-ink-muted)] shrink-0 pr-0.5")
          .children(options.hint),
      role === "menuitemradio" &&
        checked &&
        h.span
          .class("text-[var(--ed-accent)] shrink-0")
          .children(renderIcon(h, "check", { size: 12 })),
    )

  return options.onPointerEnter !== undefined
    ? button.on("pointerenter", options.onPointerEnter)
    : button
}

function menuRowToneClass(
  disabled: boolean,
  destructive: boolean,
  active: boolean,
  checked: boolean,
): string {
  if (disabled) return "text-[var(--ed-ink-muted)] opacity-45 cursor-not-allowed"

  if (destructive) return "text-[var(--ed-accent)] hover:bg-[var(--ed-accent-soft)] cursor-pointer"

  if (active) return "bg-[var(--ed-subtle-hover)]/75 text-[var(--ed-ink)] cursor-pointer"

  if (checked) return "text-[var(--ed-ink)] font-medium hover:bg-[var(--ed-subtle-hover)] cursor-pointer"

  return "text-[var(--ed-ink-2)] hover:text-[var(--ed-ink)] hover:bg-[var(--ed-subtle-hover)] cursor-pointer"
}

function renderMenuRowIcon<Msg>(
  h: Html.H<Msg>,
  options: MenuRowOptions<Msg>,
  active: boolean,
) {
  if (options.icon === undefined) return false

  if (options.iconBox) {
    return h.span
      .class(
        "w-6 h-6 rounded-md shrink-0 flex items-center justify-center border border-[var(--ed-border)] transition-colors",
        active
          ? "bg-[var(--ed-elevated)] text-[var(--ed-ink)]"
          : "bg-[var(--ed-subtle)]/50 text-[var(--ed-ink-2)]",
      )
      .children(renderIcon(h, options.icon, options.iconOptions))
  }

  return renderIcon(h, options.icon, options.iconOptions)
}

function renderMenuRowBody<Msg>(h: Html.H<Msg>, options: MenuRowOptions<Msg>) {
  if (options.description !== undefined) {
    return h.div
      .class("flex-1 min-w-0")
      .children(
        h.div
          .class("text-xs font-medium leading-tight text-[var(--ed-ink)] truncate")
          .children(options.label),
        h.div
          .class("text-[11px] leading-tight text-[var(--ed-ink-muted)] truncate")
          .children(options.description),
      )
  }

  return h.span.class("flex-1 min-w-0 truncate").children(options.label)
}
