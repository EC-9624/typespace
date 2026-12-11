import { Mount, type View } from "effect/ui"

import { Html } from "effect/ui/html"

import { renderUndoToast } from "../features/undo-toast/undo-toast.ts"

import { MountDocumentTitle, MountTitleField, MountViewportMode } from "../mount/a11y-mount.ts"

import { MountProseMirror } from "../mount/editor-mount.ts"

import { MountThemeSync } from "../mount/theme-mount.ts"

import { AppMessage, type AppModel, findActivePage } from "./app-model.ts"

type AppViewSlot = View.Child<typeof AppMessage.Type> | false | null | undefined

interface AppShellViewSlots {
  readonly sidebar: () => AppViewSlot
  readonly header: () => AppViewSlot
  readonly editorOverlays: () => AppViewSlot
  readonly searchPalette: () => AppViewSlot
}

export function renderAppShellView(
  h: Html.H<typeof AppMessage.Type>,
  model: AppModel,
  slots: AppShellViewSlots,
) {
  const activePage = findActivePage(model)
  const modalActive = model.searchOpen
  const sidebarInert = !model.sidebarOpen || modalActive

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
        .children("Skip to note"),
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
        .onMount(MountDocumentTitle({ title: activePage.title }))
        .on("scroll", (payload) => AppMessage.ScrolledWorkspace({ top: payload.top }))
        .children(
          slots.header(),
          h.div
            .class("w-full max-w-[720px] mx-auto pl-12 pr-5 sm:pl-14 sm:pr-6 md:pl-16 md:pr-10 pt-8 md:pt-10")
            .children(
              h.main
                .attr("id", "editor-main")
                .attr("tabindex", "-1")
                .class("min-w-0")
                .children(
                  model.conflict !== null &&
                    model.conflict.pageId === activePage.id &&
                    renderConflictBanner(h),
                  h.div
                    .class("mb-7 md:mb-8")
                    .children(
                      h.textarea
                        .key(`page-title-${activePage.id}`)
                        .attr("rows", "1")
                        .attr("aria-label", "Page title")
                        .attr("placeholder", "Untitled")
                        .class(
                          "typespace-title-input w-full bg-transparent text-[30px] sm:text-[32px] md:text-[38px] font-bold tracking-[-0.03em] leading-[1.16] text-[var(--ed-ink)] placeholder:text-[var(--ed-ink-muted)] caret-[var(--ed-accent)] focus:outline-none",
                        )
                        .onMount(
                          MountTitleField({
                            value: activePage.title,
                            focusSeq: model.titleFocusSeq,
                          }),
                        )
                        .value(activePage.title)
                        .on("input", (payload) =>
                          AppMessage.ChangedPageTitle({
                            value: payload.value.replace(/[\r\n]+/g, " "),
                          }),
                        )
                        .on(
                          "keydown",
                          (payload) => {
                            if (payload.composing) return undefined

                            if (payload.key === "Enter" || payload.key === "ArrowDown") {
                              return AppMessage.FocusedEditorStart()
                            }

                            return undefined
                          },
                          { preventDefault: true },
                        ),
                    ),
                  h.div
                    .class("relative")
                    .children(
                      h.div
                        .attr("data-testid", "prosemirror-host")
                        .class("relative")
                        .onMount(
                          MountProseMirror({
                            pageId: activePage.id,
                            initialDoc: activePage.doc,
                          }).pipe(Mount.map((event) => AppMessage.ReceivedEditorEvent({ event }))),
                        ),
                      slots.editorOverlays(),
                    ),
                  h.div
                    .attr("aria-hidden", "true")
                    .class("h-[42vh] w-full cursor-text")
                    .on("click", () => AppMessage.ClickedCanvasTail()),
                ),
            ),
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

function renderConflictBanner(h: Html.H<typeof AppMessage.Type>) {
  return h.div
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
          h.button
            .attr("type", "button")
            .class(
              "h-6 px-2.5 rounded-md border border-[var(--ed-border)] bg-[var(--ed-subtle)] text-[var(--ed-ink)] hover:bg-[var(--ed-subtle-hover)] cursor-pointer",
            )
            .on("click", () => AppMessage.ResolvedConflictReload())
            .children("Reload latest"),
          h.button
            .attr("type", "button")
            .class(
              "h-6 px-2.5 rounded-md bg-[var(--ed-accent)] text-white hover:opacity-90 cursor-pointer",
            )
            .on("click", () => AppMessage.ResolvedConflictKeepLocal())
            .children("Keep local copy"),
        ),
    )
}
