import { Match } from "effect"
import { Mount, type View } from "effect/ui"
import { Html } from "effect/ui/html"
import { type Page, WorkspaceView } from "../../../shared/domain/document.ts"
import { getBreadcrumbSegments } from "../../../shared/domain/filesystem.ts"
import { EditorAction, type EditorEngineService } from "../../editor/contract.ts"
import { renderHeader } from "../features/header/header.ts"
import { renderUndoToast } from "../features/undo-toast/undo-toast.ts"
import { MountTitleField } from "../mount/a11y-mount.ts"
import { MountProseMirror } from "../mount/editor-mount.ts"
import { MountThemeSync } from "../mount/theme-mount.ts"
import { uiButton } from "../primitives/button.ts"
import { AppMessage, type AppModel, findActivePage } from "./app-model.ts"

type WorkspaceViewSlot = View.Input<AppMessage>

type WorkspaceViewNode = View.Input<AppMessage, EditorEngineService>

interface AppShellViewSlots {
  readonly sidebar: () => WorkspaceViewSlot
  readonly directoryView: () => WorkspaceViewSlot
  readonly editorOverlays: () => WorkspaceViewSlot
  readonly searchPalette: () => WorkspaceViewSlot
}

export function renderAppShellView(
  h: Html.H<AppMessage>,
  model: AppModel,
  slots: AppShellViewSlots,
) {
  const modalActive = model.searchOpen
  const sidebarInert = !model.sidebarOpen || modalActive
  const isDirectoryView = WorkspaceView.guards.Directory(model.activeView)

  return h.div
    .attr("id", "editor-root")
    .class("h-screen overflow-hidden flex bg-[var(--ed-canvas)] text-[var(--ed-ink)]")
    .onMount(MountThemeSync({ theme: model.theme, deferInitialSync: !model.hydrated }))
    .children(
      h.a
        .key("skip-link")
        .attr("href", "#editor-main")
        .attr("aria-hidden", modalActive ? "true" : undefined)
        .attr("inert", modalActive ? "" : undefined)
        .class("typespace-skip-link")
        .children(isDirectoryView ? "Skip to directory" : "Skip to note"),
      h.div
        .key("sidebar-backdrop")
        .attr("data-open", model.sidebarOpen ? "true" : "false")
        .attr("aria-hidden", "true")
        .class(
          "typespace-sidebar-backdrop fixed inset-0 z-[45] bg-[var(--ed-scrim)] backdrop-blur-[1px] md:hidden",
        )
        .on("click", () => AppMessage.ClickedToggleSidebar()),
      h.div
        .key("sidebar-shell")
        .attr("data-sidebar-shell", "true")
        .attr("data-open", model.sidebarOpen ? "true" : "false")
        .attr("aria-hidden", sidebarInert ? "true" : "false")
        .attr("inert", sidebarInert ? "" : undefined)
        .class("typespace-sidebar-shell")
        .children(slots.sidebar()),
      h.div
        .key("workspace-scroll")
        .attr("id", "workspace-scroll")
        .attr("aria-hidden", modalActive ? "true" : undefined)
        .attr("inert", modalActive ? "" : undefined)
        .class("flex-1 min-w-0 h-full overflow-y-auto flex flex-col scroll-smooth")
        .on("scroll", (payload) => AppMessage.ScrolledWorkspace({ top: payload.top }))
        .children(
          renderHeader(h, {
            breadcrumbs: getBreadcrumbSegments(model.folders, model.activeView, model.pages),
            scrolled: model.headerScrolled,
            sidebarOpen: model.sidebarOpen,
            saveStatus: model.saveStatus,
            connectionStatus: model.connectionStatus,
            onToggleSidebar: () => AppMessage.ClickedToggleSidebar(),
            onOpenSearch: () => AppMessage.OpenedSearchPalette(),
            onRetrySave: () => AppMessage.RequestedSaveNow(),
            onSelectDirectory: (folderId) => AppMessage.SelectedDirectory({ folderId }),
          }),
          renderActiveView(h, model, slots),
        ),
      slots.searchPalette(),
      renderUndoToast(h, {
        visible: model.undoEntry !== null,
        label: model.undoEntry?.label ?? "",
        sidebarOpen: model.sidebarOpen,
        inert: modalActive,
        onUndo: () => AppMessage.ClickedUndoDelete(),
        onDismiss: () => AppMessage.DismissedUndoToast(),
      }),
    )
}

function renderActiveView(
  h: Html.H<AppMessage>,
  model: AppModel,
  slots: AppShellViewSlots,
): WorkspaceViewNode {
  return WorkspaceView.match(model.activeView, {
    Directory: () => slots.directoryView(),
    File: (file) => {
      const page = model.pages.find((item) => item.id === file.pageId) ?? findActivePage(model)

      return Match.value(page.kind).pipe(
        Match.when("note", () => renderNoteFileView(h, page, model, slots.editorOverlays)),
        Match.exhaustive,
      )
    },
  })
}

function renderNoteFileView(
  h: Html.H<AppMessage>,
  page: Page,
  model: AppModel,
  editorOverlays: () => WorkspaceViewSlot,
) {
  return h.div
    .key(`file-view-${page.kind}`)
    .class("w-full max-w-[720px] mx-auto pl-12 pr-5 sm:pl-14 sm:pr-6 md:pl-16 md:pr-10 pt-8 md:pt-10")
    .children(
      h.main
        .attr("id", "editor-main")
        .attr("tabindex", "-1")
        .class("min-w-0")
        .children(
          model.conflict !== null &&
            model.conflict.pageId === page.id &&
            renderConflictBanner(h),
          h.div
            .key("title-section")
            .class("mb-7 md:mb-8")
            .children(
              h.textarea
                .key(`page-title-${page.id}`)
                .attr("rows", "1")
                .attr("aria-label", "Page title")
                .attr("placeholder", "Untitled")
                .class(
                  "typespace-title-input w-full bg-transparent text-[30px] sm:text-[32px] md:text-[38px] font-bold tracking-[-0.03em] leading-[1.16] text-[var(--ed-ink)] placeholder:text-[var(--ed-ink-muted)] caret-[var(--ed-accent)] focus:outline-none",
                )
                .onMount(
                  MountTitleField({
                    value: page.title,
                    focusSeq: model.titleFocusSeq,
                  }),
                )
                .value(page.title)
                .on("input", (payload) =>
                  AppMessage.ChangedPageTitle({
                    value: payload.value.replace(/[\r\n]+/g, " "),
                  }),
                )
                .on(
                  "keydown",
                  (payload) => {
                    if (
                      payload.composing ||
                      payload.shift ||
                      payload.alt ||
                      payload.meta ||
                      payload.ctrl
                    ) {
                      return undefined
                    }

                    if (payload.key === "Enter") {
                      return AppMessage.DispatchedEditorAction({
                        action: EditorAction.cases.FocusStart.make({}),
                      })
                    }

                    if (
                      payload.key === "ArrowDown" &&
                      (payload.selectionEnd === null ||
                        (payload.selectionStart === payload.selectionEnd &&
                          payload.selectionEnd >= page.title.length))
                    ) {
                      return AppMessage.DispatchedEditorAction({
                        action: EditorAction.cases.FocusStart.make({}),
                      })
                    }

                    return undefined
                  },
                  { preventDefault: true },
                ),
            ),
          h.div
            .key("editor-section")
            .class("relative")
            .children(
              h.div
                .key(`prosemirror-${page.id}`)
                .attr("data-testid", "prosemirror-host")
                .class("relative")
                .onMount(
                  MountProseMirror({
                    pageId: page.id,
                    initialDoc: page.doc,
                    autoFocus: model.autoFocusEditorPageId === page.id,
                  }).pipe(Mount.map((event) => AppMessage.ReceivedEditorEvent({ event }))),
                ),
              editorOverlays(),
            ),
          h.div
            .key("editor-spacer")
            .attr("aria-hidden", "true")
            .class("h-[42vh] w-full cursor-text")
            .on("click", () =>
              AppMessage.DispatchedEditorAction({ action: EditorAction.cases.FocusEnd.make({}) }),
            ),
        ),
    )
}

function renderConflictBanner(h: Html.H<AppMessage>) {
  return h.div
    .key("conflict-banner")
    .attr("role", "alert")
    .class(
      "mb-6 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--ed-border)] bg-[var(--ed-elevated)] px-3.5 py-2 text-xs text-[var(--ed-ink)]",
    )
    .children(
      h.span
        .class("text-[var(--ed-ink-2)]")
        .children("Updated in another tab. Choose which copy to keep."),
      h.div
        .class("flex items-center gap-1.5")
        .children(
          uiButton(h, {
            variant: "subtle",
            size: "xs",
            onClick: () => AppMessage.ResolvedConflictReload(),
          }).children("Reload latest"),
          uiButton(h, {
            variant: "accent",
            size: "xs",
            onClick: () => AppMessage.ResolvedConflictKeepLocal(),
          }).children("Keep local copy"),
        ),
    )
}
