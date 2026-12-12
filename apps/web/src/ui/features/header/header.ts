import { Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Folder, Page } from "@typespace/shared/domain/document"
import { renderIcon } from "../../icons.ts"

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
            h.button
              .attr("type", "button")
              .attr("aria-label", props.sidebarOpen ? "Hide sidebar" : "Show sidebar")
              .attr("aria-pressed", props.sidebarOpen ? "true" : "false")
              .class(
                "w-7 h-7 rounded-md inline-flex items-center justify-center text-[var(--ed-ink-2)] hover:text-[var(--ed-ink)] hover:bg-[var(--ed-subtle-hover)] active:scale-[0.96] transition-colors cursor-pointer shrink-0",
              )
              .on("click", () => HeaderMessage.ClickedToggleSidebar())
              .children(renderIcon(h, "sidebar")),
            !props.sidebarOpen &&
              h.button
                .key("header-search")
                .attr("type", "button")
                .attr("aria-label", "Search pages")
                .attr("title", "Search pages (Cmd+K)")
                .class(
                  "w-7 h-7 rounded-md inline-flex items-center justify-center text-[var(--ed-ink-2)] hover:text-[var(--ed-ink)] hover:bg-[var(--ed-subtle-hover)] active:scale-[0.96] transition-colors cursor-pointer shrink-0",
                )
                .on("click", () => HeaderMessage.ClickedOpenSearch())
                .children(renderIcon(h, "search")),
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
    return h.span
      .key("conn-offline")
      .attr("title", "Offline — edits saved locally")
      .class(
        "typespace-fade inline-flex items-center gap-1.5 text-[11px] text-[var(--ed-ink-muted)] select-none",
      )
      .children(
        h.span
          .attr("aria-hidden", "true")
          .class("w-1.5 h-1.5 rounded-full bg-amber-500/80"),
        h.span.class("sr-only sm:not-sr-only").children("Offline"),
      )
  }

  return h.span
    .key("conn-reconnecting")
    .attr("title", "Reconnecting to live sync…")
    .class(
      "typespace-fade inline-flex items-center gap-1.5 text-[11px] text-[var(--ed-ink-muted)] select-none",
    )
    .children(
      h.span
        .attr("aria-hidden", "true")
        .class("w-1.5 h-1.5 rounded-full bg-[var(--ed-ink-muted)] animate-pulse"),
      h.span.class("sr-only sm:not-sr-only").children("Reconnecting…"),
    )
}

function renderSaveIndicator(h: Html.H<typeof HeaderMessage.Type>, saveStatus: SaveStatus) {
  if (saveStatus === "idle") return false

  if (saveStatus === "error") {
    return h.button
      .key("save-error")
      .attr("type", "button")
      .attr("title", "Save failed. Click to retry.")
      .class(
        "inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-medium text-amber-600 dark:text-amber-400 hover:bg-[var(--ed-subtle-hover)] transition-colors cursor-pointer",
      )
      .on("click", () => HeaderMessage.ClickedRetrySave())
      .children(
        h.span.attr("aria-hidden", "true").class("w-1.5 h-1.5 rounded-full bg-amber-500"),
        h.span.children("Retry save"),
      )
  }

  if (saveStatus === "saving") {
    return h.span
      .key("save-saving")
      .attr("title", "Saving...")
      .class("typespace-saving-delay inline-flex items-center gap-1.5 text-[11px] text-[var(--ed-ink-muted)]")
      .children(
        h.span
          .attr("aria-hidden", "true")
          .class("w-1.5 h-1.5 rounded-full bg-[var(--ed-accent)] animate-pulse"),
        h.span.class("sr-only sm:not-sr-only").children("Saving…"),
      )
  }

  return h.span
    .key("save-saved")
    .attr("title", "Saved")
    .class(
      "typespace-saved-flash inline-flex items-center gap-1 text-[11px] text-[var(--ed-ink-muted)]/85 pointer-events-none select-none",
    )
    .children(
      renderIcon(h, "check", { size: 11, strokeWidth: 2 }),
      h.span.class("sr-only sm:not-sr-only").children("Saved"),
    )
}
