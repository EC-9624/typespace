import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Folder, Page } from "@typespace/shared/domain/document"
import { iconButton } from "../../primitives/icon-button.ts"
import { statusPill } from "../../primitives/status-pill.ts"

export const SaveStatus = Schema.Literals(["idle", "saved", "saving", "error"])

export type SaveStatus = typeof SaveStatus.Type

export const ConnectionStatus = Schema.Literals(["silent", "connected", "reconnecting", "offline"])

export type ConnectionStatus = typeof ConnectionStatus.Type

const HeaderProps = Schema.Struct({
  page: Page,
  folders: Schema.Array(Folder),
  scrolled: Schema.Boolean,
  sidebarOpen: Schema.Boolean,
  saveStatus: SaveStatus,
  connectionStatus: Schema.optionalKey(ConnectionStatus),
})

const HeaderModel = Schema.Struct({})

export const HeaderMessage = UiSchema.TaggedEnum({
  ClickedToggleSidebar: {},
  ClickedOpenSearch: {},
  ClickedRetrySave: {},
})

export const HeaderEvents = UiSchema.TaggedEnum({
  ToggledSidebar: {},
  OpenedSearch: {},
  RetriedSave: {},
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
  },
  view: (h) => {
    const props = h.props

    const folder =
      props.page.folderId !== null
        ? props.folders.find((item) => item.id === props.page.folderId)
        : undefined

    const pageTitle = props.page.title.trim().length > 0 ? props.page.title : "Untitled"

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
            h.nav
              .attr("aria-label", "Breadcrumb")
              .class("flex items-center gap-1.5 text-xs min-w-0 ml-1")
              .children(
                folder !== undefined &&
                  h.span
                    .class("hidden sm:inline text-[var(--ed-ink-muted)] truncate max-w-[140px]")
                    .children(folder.name),
                folder !== undefined &&
                  h.span.class("hidden sm:inline text-[var(--ed-ink-muted)] shrink-0").children("/"),
                h.span.class("font-medium text-[var(--ed-ink-2)] truncate").children(pageTitle),
              ),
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
