import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { FolderId, PageId } from "@typespace/shared/domain/document"
import type { BreadcrumbSegment } from "@typespace/shared/domain/filesystem"
import { iconButton } from "@typespace/ui/icon-button"
import { statusPill } from "@typespace/ui/status-pill"

export const SaveStatus = Schema.Literals(["idle", "saved", "saving", "error"])

export type SaveStatus = typeof SaveStatus.Type

export const ConnectionStatus = Schema.Literals(["silent", "connected", "reconnecting", "offline"])

export type ConnectionStatus = typeof ConnectionStatus.Type

const RootBreadcrumbSchema = Schema.Struct({
  kind: Schema.Literal("root"),
  label: Schema.String,
  folderId: Schema.Null,
})

const FolderBreadcrumbSchema = Schema.Struct({
  kind: Schema.Literal("folder"),
  label: Schema.String,
  folderId: FolderId,
})

const FileBreadcrumbSchema = Schema.Struct({
  kind: Schema.Literal("file"),
  label: Schema.String,
  pageId: PageId,
})

const BreadcrumbSegmentSchema = Schema.Union([
  RootBreadcrumbSchema,
  FolderBreadcrumbSchema,
  FileBreadcrumbSchema,
])

const HeaderProps = Schema.Struct({
  breadcrumbs: Schema.Array(BreadcrumbSegmentSchema),
  scrolled: Schema.Boolean,
  sidebarOpen: Schema.Boolean,
  saveStatus: SaveStatus,
  connectionStatus: Schema.optionalKey(ConnectionStatus),
})

const HeaderModel = Schema.Struct({})

const HeaderMessage = UiSchema.TaggedEnum({
  ClickedToggleSidebar: {},
  ClickedOpenSearch: {},
  ClickedRetrySave: {},
  ClickedDirectorySegment: { folderId: Schema.NullOr(FolderId) },
})

export const HeaderEvents = UiSchema.TaggedEnum({
  ToggledSidebar: {},
  OpenedSearch: {},
  RetriedSave: {},
  SelectedDirectory: { folderId: Schema.NullOr(FolderId) },
})

export const Header = Html.component({
  name: "TypespaceHeader",
  props: HeaderProps,
  model: HeaderModel,
  message: HeaderMessage,
  events: HeaderEvents,
}).make({
  init: () => ({}),
  update: {
    ClickedToggleSidebar: ($) => $.emit(HeaderEvents.ToggledSidebar()),
    ClickedOpenSearch: ($) => $.emit(HeaderEvents.OpenedSearch()),
    ClickedRetrySave: ($) => $.emit(HeaderEvents.RetriedSave()),
    ClickedDirectorySegment: ($, payload) =>
      $.emit(HeaderEvents.SelectedDirectory({ folderId: payload.folderId })),
  },
  view: (h) => {
    const props = h.props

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
              label: props.sidebarOpen ? "Hide sidebar" : "Show sidebar",
              size: "md",
              pressed: props.sidebarOpen,
              className: "active:scale-[0.96]",
              onClick: () => HeaderMessage.ClickedToggleSidebar(),
            }),
            !props.sidebarOpen &&
              iconButton(h, {
                icon: "search",
                label: "Search pages",
                title: "Search pages (Cmd+K)",
                size: "md",
                className: "active:scale-[0.96]",
                onClick: () => HeaderMessage.ClickedOpenSearch(),
              }).key("header-search"),
            renderBreadcrumbs(h, props.breadcrumbs),
          ),
        h.div
          .key("header-right")
          .attr("role", "status")
          .attr("aria-live", "polite")
          .class("flex items-center gap-2.5 shrink-0")
          .children(
            renderConnectionIndicator(h, props.connectionStatus ?? "silent"),
            renderSaveIndicator(h, props.saveStatus),
          ),
      )
  },
})

function renderBreadcrumbs(
  h: Html.H<typeof HeaderMessage.Type>,
  breadcrumbs: ReadonlyArray<BreadcrumbSegment>,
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
              .class("inline-flex items-center gap-1 min-w-0", isLast ? "shrink" : "shrink-0")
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
                      .on("click", () =>
                        HeaderMessage.ClickedDirectorySegment({ folderId: segment.folderId }),
                      )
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

function renderConnectionIndicator(
  h: Html.H<typeof HeaderMessage.Type>,
  connectionStatus: ConnectionStatus,
) {
  if (connectionStatus === "silent" || connectionStatus === "connected") return false

  if (connectionStatus === "offline") {
    return statusPill(h, {
      label: "Offline",
      title: "Offline — edits saved locally",
      tone: "warning",
      compactLabelOnMobile: true,
      className: "typespace-fade",
    }).key("conn-offline")
  }

  return statusPill(h, {
    label: "Reconnecting…",
    title: "Reconnecting to live sync…",
    tone: "muted",
    pulse: true,
    compactLabelOnMobile: true,
    className: "typespace-fade",
  }).key("conn-reconnecting")
}

function renderSaveIndicator(h: Html.H<typeof HeaderMessage.Type>, saveStatus: SaveStatus) {
  if (saveStatus === "idle") return false

  if (saveStatus === "error") {
    return statusPill(h, {
      label: "Retry save",
      title: "Save failed. Click to retry.",
      tone: "warning",
      onClick: () => HeaderMessage.ClickedRetrySave(),
    }).key("save-error")
  }

  if (saveStatus === "saving") {
    return statusPill(h, {
      label: "Saving…",
      title: "Saving...",
      tone: "accent",
      pulse: true,
      compactLabelOnMobile: true,
      className: "typespace-saving-delay",
    }).key("save-saving")
  }

  return statusPill(h, {
    label: "Saved",
    title: "Saved",
    icon: "check",
    compactLabelOnMobile: true,
    className: "typespace-saved-flash opacity-85 pointer-events-none",
  }).key("save-saved")
}
