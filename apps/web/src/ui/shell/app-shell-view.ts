import { Mount } from "effect/ui"

import { Html } from "effect/ui/html"

import { WorkspaceView } from "@typespace/shared/domain/views"

import { renderUndoToast } from "../features/undo-toast/undo-toast.ts"

import { MountDocumentTitle, MountViewportMode } from "../mount/a11y-mount.ts"

import { MountThemeSync } from "../mount/theme-mount.ts"

import { type WorkspaceViewSlot, renderWorkspaceView } from "../views/view-registry.ts"

import { AppMessage, type AppModel, findActivePage, findPageById } from "./app-model.ts"

interface AppShellViewSlots {
  readonly sidebar: () => WorkspaceViewSlot
  readonly header: () => WorkspaceViewSlot
  readonly directoryView: () => WorkspaceViewSlot
  readonly editorOverlays: () => WorkspaceViewSlot
  readonly searchPalette: () => WorkspaceViewSlot
}

export function renderAppShellView(
  h: Html.H<typeof AppMessage.Type>,
  model: AppModel,
  slots: AppShellViewSlots,
) {
  const modalActive = model.searchOpen
  const sidebarInert = !model.sidebarOpen || modalActive
  const isDirectoryView = WorkspaceView.guards.Directory(model.activeView)

  const documentTitle = WorkspaceView.match(model.activeView, {
    Directory: (dir) => {
      if (dir.folderId === null) return "Workspace"

      return model.folders.find((folder) => folder.id === dir.folderId)?.name ?? "Workspace"
    },
    File: (file) => (findPageById(model.pages, file.pageId) ?? findActivePage(model)).title,
  })

  return h.div
    .attr("id", "editor-root")
    .class("h-screen overflow-hidden flex bg-[var(--ed-canvas)] text-[var(--ed-ink)]")
    .onMount(MountThemeSync({ theme: model.theme }))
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
          "typespace-sidebar-backdrop fixed inset-0 z-[45] bg-black/25 backdrop-blur-[1px] md:hidden",
        )
        .on("click", () => AppMessage.ClickedToggleSidebar()),
      h.div
        .key("sidebar-shell")
        .attr("data-sidebar-shell", "true")
        .attr("data-open", model.sidebarOpen ? "true" : "false")
        .attr("aria-hidden", sidebarInert ? "true" : "false")
        .attr("inert", sidebarInert ? "" : undefined)
        .class("typespace-sidebar-shell")
        .onMount(
          MountViewportMode({}).pipe(
            Mount.map((mobile) => AppMessage.ChangedViewportMode({ mobile })),
          ),
        )
        .children(slots.sidebar()),
      h.div
        .key("workspace-scroll")
        .attr("id", "workspace-scroll")
        .attr("aria-hidden", modalActive ? "true" : undefined)
        .attr("inert", modalActive ? "" : undefined)
        .class("flex-1 min-w-0 h-full overflow-y-auto flex flex-col scroll-smooth")
        .onMount(MountDocumentTitle({ title: documentTitle }))
        .on("scroll", (payload) => AppMessage.ScrolledWorkspace({ top: payload.top }))
        .children(
          slots.header(),
          renderWorkspaceView({
            h,
            model,
            directoryView: slots.directoryView,
            editorOverlays: slots.editorOverlays,
          }),
        ),
      slots.searchPalette(),
      renderUndoToast(h, {
        visible: model.undoEntry !== null,
        label: model.undoEntry?.label ?? "",
        sidebarOpen: model.sidebarOpen,
        onUndo: () => AppMessage.ClickedUndoDelete(),
        onDismiss: () => AppMessage.DismissedUndoToast(),
      }),
    )
}
