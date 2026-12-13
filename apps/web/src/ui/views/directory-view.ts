import { Option, Schema } from "effect"

import { UiSchema } from "effect/ui"

import { Html } from "effect/ui/html"

import {
  Folder,
  FolderId,
  Page,
  PageId,
  extractPlainText,
} from "@typespace/shared/domain/document"

import { getFileKindDescriptor } from "@typespace/shared/domain/file-kinds"

import { canMoveFolderInto, getDirectoryChildren } from "@typespace/shared/domain/filesystem"

import { DirectoryLayout } from "@typespace/shared/domain/views"

import { uiButton } from "@typespace/ui/button"
import { renderIcon } from "@typespace/ui/icons"

import { FOLDER_DRAG_MIME, PAGE_DRAG_MIME } from "../features/sidebar/sidebar.ts"

const DirectoryViewProps = Schema.Struct({
  folderId: Schema.NullOr(FolderId),
  folders: Schema.Array(Folder),
  pages: Schema.Array(Page),
  layout: DirectoryLayout,
})

const DirectoryViewModel = Schema.Struct({
  draggingFolderId: Schema.NullOr(FolderId),
  dragOverFolderId: Schema.NullOr(FolderId),
})

const DirectoryViewMessage = UiSchema.TaggedEnum({
  ClickedFolder: { folderId: FolderId },
  ClickedPage: { pageId: PageId },
  ClickedLayout: { layout: DirectoryLayout },
  ClickedNewPage: {},
  ClickedNewFolder: {},
  StartedFolderDrag: { folderId: FolderId },
  EndedDrag: {},
  EnteredFolderDrop: { folderId: FolderId },
  LeftFolderDrop: { folderId: FolderId },
  DroppedPageOnFolder: { pageId: PageId, folderId: FolderId },
  DroppedFolderOnFolder: { draggedFolderId: FolderId, targetFolderId: FolderId },
})

export const DirectoryViewEvents = UiSchema.TaggedEnum({
  SelectedDirectory: { folderId: Schema.NullOr(FolderId) },
  SelectedPage: { pageId: PageId },
  ChangedLayout: { layout: DirectoryLayout },
  CreatedPage: { folderId: Schema.NullOr(FolderId) },
  CreatedFolder: {
    id: FolderId,
    name: Schema.NonEmptyString,
    parentId: Schema.NullOr(FolderId),
  },
  MovedPageToFolder: { pageId: PageId, folderId: Schema.NullOr(FolderId) },
  MovedFolderToParent: { folderId: FolderId, parentId: Schema.NullOr(FolderId) },
})

const decodePageIdOption = Schema.decodeUnknownOption(PageId)

const decodeFolderIdOption = Schema.decodeUnknownOption(FolderId)

export const DirectoryView = Html.component({
  name: "TypespaceDirectoryView",
  props: DirectoryViewProps,
  model: DirectoryViewModel,
  message: DirectoryViewMessage,
  events: DirectoryViewEvents,
}).make({
  init: () => ({
    draggingFolderId: null,
    dragOverFolderId: null,
  }),
  update: {
    ClickedFolder: ($, payload) =>
      $.emit(DirectoryViewEvents.SelectedDirectory({ folderId: payload.folderId })),
    ClickedPage: ($, payload) =>
      $.emit(DirectoryViewEvents.SelectedPage({ pageId: payload.pageId })),
    ClickedLayout: ($, payload) => {
      if ($.props.layout === payload.layout) return $.model

      return $.emit(DirectoryViewEvents.ChangedLayout({ layout: payload.layout }))
    },
    ClickedNewPage: ($) =>
      $.emit(DirectoryViewEvents.CreatedPage({ folderId: $.props.folderId })),
    ClickedNewFolder: ($) => {
      const id = FolderId.make(`fld-${crypto.randomUUID()}`)
      const name = Schema.NonEmptyString.make(`Folder ${$.props.folders.length + 1}`)

      return $.emit(
        DirectoryViewEvents.CreatedFolder({
          id,
          name,
          parentId: $.props.folderId,
        }),
      )
    },
    StartedFolderDrag: ($, payload) => $.evolve({ draggingFolderId: payload.folderId }),
    EndedDrag: ($) => $.evolve({ draggingFolderId: null, dragOverFolderId: null }),
    EnteredFolderDrop: ($, payload) => {
      if (
        $.model.draggingFolderId !== null &&
        !canMoveFolderInto($.props.folders, $.model.draggingFolderId, payload.folderId)
      ) {
        return $.model
      }

      if ($.model.dragOverFolderId === payload.folderId) return $.model

      return $.evolve({ dragOverFolderId: payload.folderId })
    },
    LeftFolderDrop: ($, payload) =>
      $.model.dragOverFolderId === payload.folderId
        ? $.evolve({ dragOverFolderId: null })
        : $.model,
    DroppedPageOnFolder: ($, payload) =>
      $.evolve({ draggingFolderId: null, dragOverFolderId: null }).emit(
        DirectoryViewEvents.MovedPageToFolder({
          pageId: payload.pageId,
          folderId: payload.folderId,
        }),
      ),
    DroppedFolderOnFolder: ($, payload) => {
      const reset = $.evolve({ draggingFolderId: null, dragOverFolderId: null })

      if (!canMoveFolderInto($.props.folders, payload.draggedFolderId, payload.targetFolderId)) {
        return reset
      }

      return reset.emit(
        DirectoryViewEvents.MovedFolderToParent({
          folderId: payload.draggedFolderId,
          parentId: payload.targetFolderId,
        }),
      )
    },
  },
  view: (h, model) => {
    const props = h.props

    const currentFolder =
      props.folderId !== null
        ? props.folders.find((folder) => folder.id === props.folderId)
        : undefined

    const heading = currentFolder ? currentFolder.name : "Workspace"
    const children = getDirectoryChildren(props.folders, props.pages, props.folderId)
    const isEmpty = children.folders.length === 0 && children.pages.length === 0

    return h.div
      .class("w-full max-w-[840px] mx-auto px-5 sm:px-8 md:px-12 pt-8 md:pt-10 pb-24")
      .children(
        h.main
          .attr("id", "editor-main")
          .attr("tabindex", "-1")
          .class("min-w-0")
          .children(
            renderDirectoryHeader(h, heading, props.layout),
            isEmpty
              ? renderEmptyState(h, props.folderId === null)
              : props.layout === "grid"
                ? renderGridView(h, children.folders, children.pages, props.folders, props.pages, model)
                : renderListView(h, children.folders, children.pages, props.folders, props.pages, model),
          ),
      )
  },
})

function renderDirectoryHeader(
  h: Html.H<typeof DirectoryViewMessage.Type>,
  heading: string,
  layout: DirectoryLayout,
) {
  return h.div
    .class("flex flex-wrap items-center justify-between gap-4 pb-5 mb-6 border-b border-[var(--ed-border)]")
    .children(
      h.h1
        .class(
          "text-[26px] sm:text-[30px] font-bold tracking-[-0.025em] leading-[1.2] text-[var(--ed-ink)] truncate min-w-0",
        )
        .children(heading),
      h.div
        .class("flex items-center gap-2 shrink-0")
        .children(
          uiButton(h, {
            variant: "subtle",
            size: "sm",
            onClick: () => DirectoryViewMessage.ClickedNewPage(),
          })
            .key("new-note")
            .children(renderIcon(h, "plus", { size: 13 }), h.span.children("New Note")),
          uiButton(h, {
            variant: "ghost",
            size: "sm",
            onClick: () => DirectoryViewMessage.ClickedNewFolder(),
          })
            .key("new-folder")
            .children(renderIcon(h, "folderPlus", { size: 13 }), h.span.children("New Folder")),
          renderLayoutToggle(h, layout),
        ),
    )
}

function renderLayoutToggle(
  h: Html.H<typeof DirectoryViewMessage.Type>,
  layout: DirectoryLayout,
) {
  const segmentClass = (active: boolean) =>
    active
      ? "w-7 h-6 rounded-md inline-flex items-center justify-center bg-[var(--ed-elevated)] text-[var(--ed-ink)] border border-[var(--ed-border)] transition-colors cursor-pointer"
      : "w-7 h-6 rounded-md inline-flex items-center justify-center text-[var(--ed-ink-muted)] hover:text-[var(--ed-ink)] border border-transparent transition-colors cursor-pointer"

  return h.div
    .attr("role", "group")
    .attr("aria-label", "Directory layout")
    .class("inline-flex items-center p-0.5 rounded-lg border border-[var(--ed-border)] bg-[var(--ed-subtle)]")
    .children(
      h.button
        .key("layout-list")
        .attr("type", "button")
        .attr("aria-label", "List view")
        .attr("title", "List view")
        .attr("aria-pressed", layout === "list" ? "true" : "false")
        .class(segmentClass(layout === "list"))
        .on("click", () => DirectoryViewMessage.ClickedLayout({ layout: "list" }))
        .children(renderIcon(h, "list", { size: 14 })),
      h.button
        .key("layout-grid")
        .attr("type", "button")
        .attr("aria-label", "Grid view")
        .attr("title", "Grid view")
        .attr("aria-pressed", layout === "grid" ? "true" : "false")
        .class(segmentClass(layout === "grid"))
        .on("click", () => DirectoryViewMessage.ClickedLayout({ layout: "grid" }))
        .children(renderIcon(h, "grid", { size: 14 })),
    )
}

function renderEmptyState(h: Html.H<typeof DirectoryViewMessage.Type>, isRoot: boolean) {
  return h.div
    .class(
      "rounded-xl border border-dashed border-[var(--ed-border)] bg-[var(--ed-subtle)]/35 px-6 py-12 flex flex-col items-center text-center gap-3",
    )
    .children(
      h.span
        .class("w-10 h-10 rounded-xl border border-[var(--ed-border)] bg-[var(--ed-elevated)] inline-flex items-center justify-center text-[var(--ed-ink-muted)]")
        .children(renderIcon(h, "folder", { size: 18 })),
      h.div
        .class("space-y-1")
        .children(
          h.p
            .class("text-sm font-medium text-[var(--ed-ink)]")
            .children(isRoot ? "Workspace is empty" : "This folder is empty"),
          h.p
            .class("text-xs text-[var(--ed-ink-muted)]")
            .children("Start writing a note or organize with a subfolder."),
        ),
      h.div
        .class("flex items-center gap-2 pt-1")
        .children(
          uiButton(h, {
            variant: "subtle",
            size: "sm",
            onClick: () => DirectoryViewMessage.ClickedNewPage(),
          }).children(renderIcon(h, "plus", { size: 13 }), h.span.children("Create note")),
          uiButton(h, {
            variant: "ghost",
            size: "sm",
            onClick: () => DirectoryViewMessage.ClickedNewFolder(),
          }).children(renderIcon(h, "folderPlus", { size: 13 }), h.span.children("Create folder")),
        ),
    )
}

function renderListView(
  h: Html.H<typeof DirectoryViewMessage.Type>,
  folders: ReadonlyArray<Folder>,
  pages: ReadonlyArray<Page>,
  allFolders: ReadonlyArray<Folder>,
  allPages: ReadonlyArray<Page>,
  model: typeof DirectoryViewModel.Type,
) {
  return h.ul
    .attr("role", "list")
    .attr("aria-label", "Directory contents")
    .class(
      "list-none m-0 p-0 rounded-xl border border-[var(--ed-border)] divide-y divide-[var(--ed-border)] bg-[var(--ed-canvas)] overflow-hidden",
    )
    .children(
      ...folders.map((folder) => {
        const count = countDirectChildren(allFolders, allPages, folder.id)
        const isDragOver = model.dragOverFolderId === folder.id
        const isDragging = model.draggingFolderId === folder.id

        return h.li
          .key(`dir-${folder.id}`)
          .children(
            attachFolderDropTarget(
              h.button
                .attr("type", "button")
                .class(
                  "group w-full px-3.5 py-2.5 flex items-center gap-3 text-left transition-colors cursor-pointer",
                  isDragOver
                    ? "bg-[var(--ed-accent-soft)] ring-1 ring-inset ring-[var(--ed-accent)]"
                    : "hover:bg-[var(--ed-subtle-hover)]/65",
                  isDragging && "opacity-50",
                )
                .on("click", () => DirectoryViewMessage.ClickedFolder({ folderId: folder.id })),
              folder,
            ).children(
              h.span
                .class("text-[var(--ed-ink-2)] shrink-0")
                .children(renderIcon(h, folder.isOpen ? "folderOpen" : "folder", { size: 15 })),
              h.span
                .class("flex-1 min-w-0 text-[13.5px] font-medium text-[var(--ed-ink)] truncate")
                .children(folder.name),
              h.span
                .class("text-xs text-[var(--ed-ink-muted)] shrink-0")
                .children(formatItemCount(count)),
              h.span
                .attr("aria-hidden", "true")
                .class("text-[var(--ed-ink-muted)]/60 group-hover:text-[var(--ed-ink-2)] shrink-0 transition-colors")
                .children(renderIcon(h, "chevronRight", { size: 13 })),
            ),
          )
      }),
      ...pages.map((page) => {
        const descriptor = getFileKindDescriptor(page.kind)
        const title = displayPageTitle(page)
        const snippet = formatSnippet(extractPlainText(page.doc), 120)

        return h.li
          .key(`file-${page.id}`)
          .children(
            h.button
              .attr("type", "button")
              .class(
                "group w-full px-3.5 py-2.5 flex items-center gap-3 text-left hover:bg-[var(--ed-subtle-hover)]/65 transition-colors cursor-pointer",
              )
              .draggable({ [PAGE_DRAG_MIME]: page.id }, { effectAllowed: "move" })
              .on("click", () => DirectoryViewMessage.ClickedPage({ pageId: page.id }))
              .children(
                h.span
                  .class("text-[var(--ed-ink-muted)] shrink-0")
                  .children(renderIcon(h, descriptor.icon, { size: 15 })),
                h.div
                  .class("flex-1 min-w-0 flex flex-col sm:flex-row sm:items-baseline sm:gap-3")
                  .children(
                    h.span
                      .class("text-[13.5px] font-medium text-[var(--ed-ink)] truncate shrink-0 sm:max-w-[45%]")
                      .children(title),
                    snippet.length > 0 &&
                      h.span
                        .class("text-xs text-[var(--ed-ink-muted)] truncate min-w-0")
                        .children(snippet),
                  ),
              ),
          )
      }),
    )
}

function renderGridView(
  h: Html.H<typeof DirectoryViewMessage.Type>,
  folders: ReadonlyArray<Folder>,
  pages: ReadonlyArray<Page>,
  allFolders: ReadonlyArray<Folder>,
  allPages: ReadonlyArray<Page>,
  model: typeof DirectoryViewModel.Type,
) {
  return h.ul
    .attr("role", "list")
    .attr("aria-label", "Directory contents")
    .class("list-none m-0 p-0 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3")
    .children(
      ...folders.map((folder) => {
        const count = countDirectChildren(allFolders, allPages, folder.id)
        const isDragOver = model.dragOverFolderId === folder.id
        const isDragging = model.draggingFolderId === folder.id

        return h.li
          .key(`dir-${folder.id}`)
          .children(
            attachFolderDropTarget(
              h.button
                .attr("type", "button")
                .class(
                  "group w-full h-full min-h-[104px] p-4 rounded-xl border flex flex-col justify-between gap-3 text-left transition-colors cursor-pointer",
                  isDragOver
                    ? "border-[var(--ed-accent)] bg-[var(--ed-accent-soft)] ring-1 ring-inset ring-[var(--ed-accent)]"
                    : "border-[var(--ed-border)] bg-[var(--ed-elevated)] hover:bg-[var(--ed-subtle)]/75 hover:border-[var(--ed-border-strong)]",
                  isDragging && "opacity-50",
                )
                .on("click", () => DirectoryViewMessage.ClickedFolder({ folderId: folder.id })),
              folder,
            ).children(
              h.div
                .class("flex items-center gap-2.5 min-w-0")
                .children(
                  h.span
                    .class("text-[var(--ed-ink-2)] shrink-0")
                    .children(renderIcon(h, folder.isOpen ? "folderOpen" : "folder", { size: 16 })),
                  h.span
                    .class("text-[13.5px] font-medium text-[var(--ed-ink)] truncate")
                    .children(folder.name),
                ),
              h.span
                .class("text-xs text-[var(--ed-ink-muted)]")
                .children(formatItemCount(count)),
            ),
          )
      }),
      ...pages.map((page) => {
        const descriptor = getFileKindDescriptor(page.kind)
        const title = displayPageTitle(page)
        const snippet = formatSnippet(extractPlainText(page.doc), 160)

        return h.li
          .key(`file-${page.id}`)
          .children(
            h.button
              .attr("type", "button")
              .class(
                "group w-full h-full min-h-[112px] p-4 rounded-xl border border-[var(--ed-border)] bg-[var(--ed-elevated)] hover:bg-[var(--ed-subtle)]/75 hover:border-[var(--ed-border-strong)] flex flex-col justify-between gap-2.5 text-left transition-colors cursor-pointer",
              )
              .draggable({ [PAGE_DRAG_MIME]: page.id }, { effectAllowed: "move" })
              .on("click", () => DirectoryViewMessage.ClickedPage({ pageId: page.id }))
              .children(
                h.div
                  .class("flex items-center gap-2 min-w-0")
                  .children(
                    h.span
                      .class("text-[var(--ed-ink-muted)] shrink-0")
                      .children(renderIcon(h, descriptor.icon, { size: 15 })),
                    h.span
                      .class("text-[13.5px] font-medium text-[var(--ed-ink)] truncate")
                      .children(title),
                  ),
                h.p
                  .class("text-xs leading-relaxed text-[var(--ed-ink-muted)] line-clamp-2 min-h-[2.4em]")
                  .children(snippet.length > 0 ? snippet : "Empty note"),
              ),
          )
      }),
    )
}

function attachFolderDropTarget(
  button: ReturnType<typeof uiButton<typeof DirectoryViewMessage.Type>>,
  folder: Folder,
) {
  return button
    .draggable({ [FOLDER_DRAG_MIME]: folder.id }, { effectAllowed: "move" })
    .on("dragstart", () => DirectoryViewMessage.StartedFolderDrag({ folderId: folder.id }))
    .on("dragend", () => DirectoryViewMessage.EndedDrag())
    .dropTarget({ accepts: [PAGE_DRAG_MIME, FOLDER_DRAG_MIME], dropEffect: "move" })
    .on("dragenter", () => DirectoryViewMessage.EnteredFolderDrop({ folderId: folder.id }))
    .on("dragleave", () => DirectoryViewMessage.LeftFolderDrop({ folderId: folder.id }))
    .on("drop", (payload) => {
      const draggedFolderId = decodeFolderIdOption(payload.data[FOLDER_DRAG_MIME])

      if (Option.isSome(draggedFolderId)) {
        return DirectoryViewMessage.DroppedFolderOnFolder({
          draggedFolderId: draggedFolderId.value,
          targetFolderId: folder.id,
        })
      }

      const draggedPageId = decodePageIdOption(payload.data[PAGE_DRAG_MIME])

      if (Option.isSome(draggedPageId)) {
        return DirectoryViewMessage.DroppedPageOnFolder({
          pageId: draggedPageId.value,
          folderId: folder.id,
        })
      }

      return undefined
    })
}

function countDirectChildren(
  folders: ReadonlyArray<Folder>,
  pages: ReadonlyArray<Page>,
  folderId: FolderId,
): number {
  const children = getDirectoryChildren(folders, pages, folderId)

  return children.folders.length + children.pages.length
}

function formatItemCount(count: number): string {
  if (count === 0) return "Empty"

  if (count === 1) return "1 item"

  return `${count} items`
}

function displayPageTitle(page: Page): string {
  const trimmed = page.title.trim()

  return trimmed.length > 0 ? trimmed : getFileKindDescriptor(page.kind).placeholderTitle
}

function formatSnippet(plainText: string, maxLength: number): string {
  const collapsed = plainText
    .split(/\n+/)
    .flatMap((line) => {
      const trimmed = line.trim()

      return trimmed.length > 0 ? [trimmed] : []
    })
    .join(" · ")

  if (collapsed.length <= maxLength) return collapsed

  return `${collapsed.slice(0, maxLength).trimEnd()}…`
}
