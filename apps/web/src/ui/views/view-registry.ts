import { Mount, type View } from "effect/ui"

import { Html } from "effect/ui/html"

import type { Page } from "@typespace/shared/domain/document"
import { type FileKind, getFileKindDescriptor } from "@typespace/shared/domain/file-kinds"
import { WorkspaceView } from "@typespace/shared/domain/views"

import { uiButton } from "@typespace/ui/button"

import type { EditorEngineService } from "../../editor/contract.ts"
import { MountTitleField } from "../mount/a11y-mount.ts"
import { MountProseMirror } from "../mount/editor-mount.ts"
import { AppMessage, type AppModel, findActivePage, findPageById } from "../shell/app-model.ts"

export type WorkspaceViewSlot = View.Input<typeof AppMessage.Type>

export type WorkspaceViewNode = View.Input<typeof AppMessage.Type, EditorEngineService>

export interface FileRendererContext {
  readonly h: Html.H<typeof AppMessage.Type>
  readonly page: Page
  readonly model: AppModel
  readonly editorOverlays: () => WorkspaceViewSlot
}

export interface FileRendererEntry {
  readonly kind: FileKind
  readonly render: (ctx: FileRendererContext) => WorkspaceViewNode
}

export const FILE_RENDERER_REGISTRY: Record<FileKind, FileRendererEntry> = {
  note: {
    kind: "note",
    render: renderNoteFileView,
  },
}

export function getFileRenderer(kind: FileKind): FileRendererEntry {
  return FILE_RENDERER_REGISTRY[kind]
}

export interface WorkspaceViewContext {
  readonly h: Html.H<typeof AppMessage.Type>
  readonly model: AppModel
  readonly directoryView: () => WorkspaceViewSlot
  readonly editorOverlays: () => WorkspaceViewSlot
}

export function renderWorkspaceView(ctx: WorkspaceViewContext): WorkspaceViewNode {
  return WorkspaceView.match(ctx.model.activeView, {
    Directory: () => ctx.directoryView(),
    File: (file) => {
      const page = findPageById(ctx.model.pages, file.pageId) ?? findActivePage(ctx.model)

      return getFileRenderer(page.kind).render({
        h: ctx.h,
        page,
        model: ctx.model,
        editorOverlays: ctx.editorOverlays,
      })
    },
  })
}

function renderNoteFileView(ctx: FileRendererContext) {
  const h = ctx.h
  const page = ctx.page
  const model = ctx.model
  const descriptor = getFileKindDescriptor(page.kind)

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
            .class("mb-7 md:mb-8")
            .children(
              h.textarea
                .key(`page-title-${page.id}`)
                .attr("rows", "1")
                .attr("aria-label", "Page title")
                .attr("placeholder", descriptor.placeholderTitle)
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
                    pageId: page.id,
                    initialDoc: page.doc,
                  }).pipe(Mount.map((event) => AppMessage.ReceivedEditorEvent({ event }))),
                ),
              ctx.editorOverlays(),
            ),
          h.div
            .attr("aria-hidden", "true")
            .class("h-[42vh] w-full cursor-text")
            .on("click", () => AppMessage.ClickedCanvasTail()),
        ),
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
