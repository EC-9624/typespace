import { Schema } from "effect"
import type { Html } from "effect/ui/html"
import type { FolderId } from "../../../../shared/domain/document.ts"
import type { BreadcrumbSegment } from "../../../../shared/domain/filesystem.ts"
import { iconButton } from "../../primitives/icon-button.ts"
import { renderIcon } from "../../primitives/icons.ts"

export const SaveStatus = Schema.Literals(["idle", "saved", "saving", "error"])

export type SaveStatus = typeof SaveStatus.Type

export const ConnectionStatus = Schema.Literals(["silent", "connected", "reconnecting", "offline"])

export type ConnectionStatus = typeof ConnectionStatus.Type

interface HeaderProps<Msg> {
  readonly breadcrumbs: ReadonlyArray<BreadcrumbSegment>
  readonly scrolled: boolean
  readonly sidebarOpen: boolean
  readonly saveStatus: SaveStatus
  readonly connectionStatus?: ConnectionStatus
  readonly onToggleSidebar: () => Msg
  readonly onOpenSearch: () => Msg
  readonly onRetrySave: () => Msg
  readonly onSelectDirectory: (folderId: FolderId | null) => Msg
}

export function renderHeader<Msg>(h: Html.H<Msg>, props: HeaderProps<Msg>) {
  return h.header
    .class(
      "sticky top-0 z-30 h-12 shrink-0 px-4 md:px-5 flex items-center justify-between gap-3 bg-[var(--ed-canvas)]/95 border-b transition-[border-color] duration-150",
      props.scrolled ? "border-[var(--ed-border)]" : "border-transparent",
    )
    .children(
      h.div
        .key("header-left")
        .class("flex items-center gap-1.5 min-w-0")
        .children(
          iconButton(h, {
            icon: "sidebar",
            label: "Toggle sidebar",
            title: "Toggle sidebar (⌘\\)",
            size: "md",
            pressed: props.sidebarOpen,
            className: "active:scale-[0.96]",
            onClick: () => props.onToggleSidebar(),
          }),
          !props.sidebarOpen &&
            iconButton(h, {
              icon: "search",
              label: "Search pages",
              title: "Search pages (Cmd+K)",
              size: "md",
              className: "active:scale-[0.96]",
              onClick: () => props.onOpenSearch(),
            }).key("header-search"),
          renderBreadcrumbs(h, props.breadcrumbs, props.onSelectDirectory),
        ),
      h.div
        .key("header-right")
        .class("flex items-center gap-2.5 shrink-0")
        .children(
          h.div
            .key("header-status")
            .attr("role", "status")
            .attr("aria-live", "polite")
            .class("flex items-center gap-2.5")
            .children(
              renderConnectionIndicator(h, props.connectionStatus ?? "silent"),
              renderSaveStatusText(h, props.saveStatus),
            ),
          props.saveStatus === "error" && renderRetrySaveButton(h, props.onRetrySave),
        ),
    )
}

function renderBreadcrumbs<Msg>(
  h: Html.H<Msg>,
  breadcrumbs: ReadonlyArray<BreadcrumbSegment>,
  onSelectDirectory: (folderId: FolderId | null) => Msg,
) {
  return h.nav
    .attr("aria-label", "Breadcrumb")
    .class("min-w-0 ml-1")
    .children(
      h.ol
        .class("flex items-center gap-1 text-xs min-w-0 list-none m-0 p-0 overflow-hidden")
        .children(
          ...breadcrumbs.map((segment, index) => {
            const isLast = index === breadcrumbs.length - 1
            const itemKey = breadcrumbSegmentKey(segment)

            return h.li
              .key(itemKey)
              .class("inline-flex items-center gap-1 min-w-0", isLast ? "shrink-[0.5]" : "shrink")
              .children(
                index > 0 &&
                  h.span
                    .attr("aria-hidden", "true")
                    .class("text-[var(--ed-ink-muted)]/70 shrink-0 select-none")
                    .children("/"),
                isLast || segment.kind === "file"
                  ? h.span
                      .attr("aria-current", isLast ? "page" : undefined)
                      .class("font-medium text-[var(--ed-ink-2)] truncate")
                      .children(segment.label)
                  : h.button
                      .attr("type", "button")
                      .class(
                        "text-[var(--ed-ink-muted)] hover:text-[var(--ed-ink)] hover:underline underline-offset-2 rounded px-1 py-0.5 -mx-0.5 truncate max-w-[140px] transition-colors cursor-pointer",
                      )
                      .on("click", () => onSelectDirectory(segment.folderId))
                      .children(segment.label),
              )
          }),
        ),
    )
}

function breadcrumbSegmentKey(segment: BreadcrumbSegment): string {
  if (segment.kind === "root") return "crumb-root"

  if (segment.kind === "folder") return `crumb-folder-${segment.folderId}`

  return `crumb-file-${segment.pageId}`
}

function renderConnectionIndicator<Msg>(h: Html.H<Msg>, connectionStatus: ConnectionStatus) {
  if (connectionStatus === "silent" || connectionStatus === "connected") return false

  if (connectionStatus === "offline") {
    return renderQuietStatus(h, {
      key: "conn-offline",
      label: "Offline",
      title: "Offline — edits saved locally",
      dotClass: "bg-[var(--ed-warning-dot)]",
      className: "typespace-fade",
    })
  }

  return renderQuietStatus(h, {
    key: "conn-reconnecting",
    label: "Reconnecting…",
    title: "Reconnecting to live sync…",
    dotClass: "bg-[var(--ed-ink-muted)] animate-pulse",
    className: "typespace-fade",
  })
}

function renderSaveStatusText<Msg>(h: Html.H<Msg>, saveStatus: SaveStatus) {
  if (saveStatus === "idle") return false

  if (saveStatus === "error") {
    return h.span.key("save-error-status").class("sr-only").children("Save failed")
  }

  if (saveStatus === "saving") {
    return renderQuietStatus(h, {
      key: "save-saving",
      label: "Saving…",
      title: "Saving...",
      dotClass: "bg-[var(--ed-accent)] animate-pulse",
      className: "typespace-saving-delay",
    })
  }

  return renderQuietStatus(h, {
    key: "save-saved",
    label: "Saved",
    title: "Saved",
    icon: "check",
    className: "typespace-saved-flash opacity-85 pointer-events-none",
  })
}

function renderRetrySaveButton<Msg>(h: Html.H<Msg>, onRetrySave: () => Msg) {
  return h.button
    .key("save-error")
    .attr("type", "button")
    .attr("title", "Save failed. Click to retry.")
    .class(
      "inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-medium text-[var(--ed-warning)] hover:bg-[var(--ed-subtle-hover)] transition-colors cursor-pointer",
    )
    .on("click", () => onRetrySave())
    .children(
      h.span
        .attr("aria-hidden", "true")
        .class("w-1.5 h-1.5 rounded-full bg-[var(--ed-warning-dot)]"),
      h.span.children("Retry save"),
    )
}

function renderQuietStatus<Msg>(
  h: Html.H<Msg>,
  options: {
    readonly key: string
    readonly label: string
    readonly title: string
    readonly className: string
    readonly dotClass?: string
    readonly icon?: "check"
  },
) {
  const leading =
    options.icon !== undefined
      ? renderIcon(h, options.icon, { size: 11, strokeWidth: 2 })
      : h.span.attr("aria-hidden", "true").class("w-1.5 h-1.5 rounded-full", options.dotClass)

  return h.span
    .key(options.key)
    .attr("title", options.title)
    .class(
      "inline-flex items-center text-[11px] text-[var(--ed-ink-muted)] select-none",
      options.icon !== undefined ? "gap-1" : "gap-1.5",
      options.className,
    )
    .children(leading, h.span.class("sr-only sm:not-sr-only").children(options.label))
}
