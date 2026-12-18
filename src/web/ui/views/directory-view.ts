import { Schema } from "effect"

import { UiSchema } from "effect/ui"

import { Html } from "effect/ui/html"

import {
  DirectoryLayout,
  Folder,
  FolderId,
  Page,
  PageId,
  displayPageTitle,
  extractPlainText,
  formatPlainTextSnippet,
} from "../../../shared/domain/document.ts"

import { canMoveFolderInto, getDirectoryChildren } from "../../../shared/domain/filesystem.ts"

import { FOLDER_DRAG_MIME, PAGE_DRAG_MIME, decodeDraggedItem } from "../drag-drop.ts"
import { uiButton } from "../primitives/button.ts"
import { renderIcon } from "../primitives/icons.ts"

const DIRECTORY_LAYOUTS: ReadonlyArray<DirectoryLayout> = ["list", "grid"]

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

const DirectoryViewMessage = UiSchema.TaggedEnum({
  DispatchedEvent: { event: DirectoryViewEvents },
  ClickedNewFolder: {},
  StartedFolderDrag: { folderId: FolderId },
  EndedDrag: {},
  EnteredFolderDrop: { folderId: FolderId },
  LeftFolderDrop: { folderId: FolderId },
})

const dispatchEvent = (event: typeof DirectoryViewEvents.Type) =>
  DirectoryViewMessage.DispatchedEvent({ event })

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
    DispatchedEvent: ($, payload) => {
      const reset = $.evolve({ draggingFolderId: null, dragOverFolderId: null })

      const allowed = DirectoryViewEvents.matchOrElse(
        payload.event,
        {
          ChangedLayout: (ev) => $.props.layout !== ev.layout,
          MovedFolderToParent: (ev) =>
            canMoveFolderInto($.props.folders, ev.folderId, ev.parentId),
        },
        () => true,
      )

      if (!allowed) return reset

      return reset.emit(payload.event)
    },
    ClickedNewFolder: ($) => {
      const id = FolderId.make(`fld-${crypto.randomUUID()}`)
      const name = nextDefaultFolderName($.props.folders)

      const validParentId =
        $.props.folderId !== null &&
        $.props.folders.some((folder) => folder.id === $.props.folderId)
          ? $.props.folderId
          : null

      return $.emit(
        DirectoryViewEvents.CreatedFolder({
          id,
          name,
          parentId: validParentId,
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
  },
  view: (h, model) => {
    const props = h.props

    const currentFolder =
      props.folderId !== null
        ? props.folders.find((folder) => folder.id === props.folderId)
        : undefined

    const effectiveFolderId = currentFolder ? currentFolder.id : null
    const heading = currentFolder ? currentFolder.name : "Workspace"
    const children = getDirectoryChildren(props.folders, props.pages, effectiveFolderId)
    const isEmpty = children.folders.length === 0 && children.pages.length === 0

    return h.div
      .class("w-full max-w-[840px] mx-auto px-5 sm:px-8 md:px-12 pt-8 md:pt-10 pb-24")
      .children(
        h.main
          .attr("id", "editor-main")
          .attr("tabindex", "-1")
          .class("min-w-0")
          .children(
            renderDirectoryHeader(h, heading, effectiveFolderId, props.layout),
            isEmpty
              ? renderEmptyState(h, effectiveFolderId)
              : renderDirectoryContents(
                  h,
                  props.layout === "grid",
                  children.folders,
                  children.pages,
                  countDirectChildrenByFolder(props.folders, props.pages),
                  props.folders,
                  model,
                ),
          ),
      )
  },
})

function renderDirectoryHeader(
  h: Html.H<typeof DirectoryViewMessage.Type>,
  heading: string,
  folderId: FolderId | null,
  layout: DirectoryLayout,
) {
  return h.div
    .class(
      "flex flex-wrap items-center justify-between gap-4 pb-5 mb-6 border-b border-[var(--ed-border)]",
    )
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
            onClick: () => dispatchEvent(DirectoryViewEvents.CreatedPage({ folderId })),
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
  return h.div
    .attr("role", "group")
    .attr("aria-label", "Directory layout")
    .class(
      "inline-flex items-center p-0.5 rounded-lg border border-[var(--ed-border)] bg-[var(--ed-subtle)]",
    )
    .children(
      ...DIRECTORY_LAYOUTS.map((mode) => {
        const active = layout === mode
        const label = mode === "list" ? "List view" : "Grid view"

        return h.button
          .key(`layout-${mode}`)
          .attr("type", "button")
          .attr("aria-label", label)
          .attr("title", label)
          .attr("aria-pressed", active ? "true" : "false")
          .class(
            "w-7 h-6 rounded-md inline-flex items-center justify-center border transition-colors cursor-pointer",
            active
              ? "bg-[var(--ed-elevated)] text-[var(--ed-ink)] border-[var(--ed-border)]"
              : "text-[var(--ed-ink-muted)] hover:text-[var(--ed-ink)] border-transparent",
          )
          .on("click", () => dispatchEvent(DirectoryViewEvents.ChangedLayout({ layout: mode })))
          .children(renderIcon(h, mode, { size: 14 }))
      }),
    )
}

function renderEmptyState(
  h: Html.H<typeof DirectoryViewMessage.Type>,
  folderId: FolderId | null,
) {
  return h.div
    .class(
      "rounded-xl border border-dashed border-[var(--ed-border)] bg-[var(--ed-subtle)]/35 px-6 py-12 flex flex-col items-center text-center gap-3",
    )
    .children(
      h.span
        .class(
          "w-10 h-10 rounded-xl border border-[var(--ed-border)] bg-[var(--ed-elevated)] inline-flex items-center justify-center text-[var(--ed-ink-muted)]",
        )
        .children(renderIcon(h, "folder", { size: 18 })),
      h.div
        .class("space-y-1")
        .children(
          h.p
            .class("text-sm font-medium text-[var(--ed-ink)]")
            .children(folderId === null ? "Workspace is empty" : "This folder is empty"),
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
            onClick: () => dispatchEvent(DirectoryViewEvents.CreatedPage({ folderId })),
          }).children(renderIcon(h, "plus", { size: 13 }), h.span.children("Create note")),
          uiButton(h, {
            variant: "ghost",
            size: "sm",
            onClick: () => DirectoryViewMessage.ClickedNewFolder(),
          }).children(renderIcon(h, "folderPlus", { size: 13 }), h.span.children("Create folder")),
        ),
    )
}

function renderDirectoryContents(
  h: Html.H<typeof DirectoryViewMessage.Type>,
  isGrid: boolean,
  folders: ReadonlyArray<Folder>,
  pages: ReadonlyArray<Page>,
  childCounts: ReadonlyMap<FolderId, number>,
  allFolders: ReadonlyArray<Folder>,
  model: typeof DirectoryViewModel.Type,
) {
  return h.ul
    .attr("role", "list")
    .attr("aria-label", "Directory contents")
    .class(
      "list-none m-0 p-0",
      isGrid
        ? "grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3"
        : "rounded-xl border border-[var(--ed-border)] divide-y divide-[var(--ed-border)] bg-[var(--ed-canvas)] overflow-hidden",
    )
    .children(
      ...folders.map((folder) =>
        renderFolderItem(h, folder, isGrid, childCounts.get(folder.id) ?? 0, allFolders, model),
      ),
      ...pages.map((page) => renderPageItem(h, page, isGrid)),
    )
}

function renderFolderItem(
  h: Html.H<typeof DirectoryViewMessage.Type>,
  folder: Folder,
  isGrid: boolean,
  count: number,
  allFolders: ReadonlyArray<Folder>,
  model: typeof DirectoryViewModel.Type,
) {
  const isDragOver = model.dragOverFolderId === folder.id
  const isDragging = model.draggingFolderId === folder.id

  const acceptsDrop =
    model.draggingFolderId === null ||
    canMoveFolderInto(allFolders, model.draggingFolderId, folder.id)

  const baseButton = h.button
    .attr("type", "button")
    .class(
      isGrid
        ? "group w-full h-full min-h-[104px] p-4 rounded-xl border flex flex-col justify-between gap-3 text-left transition-colors cursor-pointer"
        : "group w-full px-3.5 py-2.5 flex items-center gap-3 text-left transition-colors cursor-pointer",
      isGrid
        ? isDragOver
          ? "border-[var(--ed-accent)] bg-[var(--ed-accent-soft)] ring-1 ring-inset ring-[var(--ed-accent)]"
          : "border-[var(--ed-border)] bg-[var(--ed-elevated)] hover:bg-[var(--ed-subtle)]/75 hover:border-[var(--ed-border-strong)]"
        : isDragOver
          ? "bg-[var(--ed-accent-soft)] ring-1 ring-inset ring-[var(--ed-accent)]"
          : "hover:bg-[var(--ed-subtle-hover)]/65",
      isDragging && "opacity-50",
    )
    .draggable({ [FOLDER_DRAG_MIME]: folder.id }, { effectAllowed: "move" })
    .on("dragstart", () => DirectoryViewMessage.StartedFolderDrag({ folderId: folder.id }))
    .on("dragend", () => DirectoryViewMessage.EndedDrag())
    .on("click", () => dispatchEvent(DirectoryViewEvents.SelectedDirectory({ folderId: folder.id })))

  const button = acceptsDrop ? attachFolderDropTarget(baseButton, folder) : baseButton

  const folderIcon = h.span
    .class("text-[var(--ed-ink-2)] shrink-0")
    .children(renderIcon(h, folder.isOpen ? "folderOpen" : "folder", { size: isGrid ? 16 : 15 }))

  return h.li
    .key(`dir-${folder.id}`)
    .children(
      isGrid
        ? button.children(
            h.span
              .class("flex items-center gap-2.5 min-w-0 w-full")
              .children(
                folderIcon,
                h.span
                  .class("text-[13.5px] font-medium text-[var(--ed-ink)] truncate")
                  .children(folder.name),
              ),
            h.span.class("text-xs text-[var(--ed-ink-muted)]").children(formatItemCount(count)),
          )
        : button.children(
            folderIcon,
            h.span
              .class("flex-1 min-w-0 text-[13.5px] font-medium text-[var(--ed-ink)] truncate")
              .children(folder.name),
            h.span
              .class("text-xs text-[var(--ed-ink-muted)] shrink-0")
              .children(formatItemCount(count)),
            h.span
              .attr("aria-hidden", "true")
              .class(
                "text-[var(--ed-ink-muted)]/60 group-hover:text-[var(--ed-ink-2)] shrink-0 transition-colors",
              )
              .children(renderIcon(h, "chevronRight", { size: 13 })),
          ),
    )
}

function renderPageItem(
  h: Html.H<typeof DirectoryViewMessage.Type>,
  page: Page,
  isGrid: boolean,
) {
  const title = displayPageTitle(page.title)
  const snippet = formatPlainTextSnippet(extractPlainText(page.doc), isGrid ? 160 : 120)

  const button = h.button
    .attr("type", "button")
    .class(
      isGrid
        ? "group w-full h-full min-h-[112px] p-4 rounded-xl border border-[var(--ed-border)] bg-[var(--ed-elevated)] hover:bg-[var(--ed-subtle)]/75 hover:border-[var(--ed-border-strong)] flex flex-col justify-between gap-2.5 text-left transition-colors cursor-pointer"
        : "group w-full px-3.5 py-2.5 flex items-center gap-3 text-left hover:bg-[var(--ed-subtle-hover)]/65 transition-colors cursor-pointer",
    )
    .draggable({ [PAGE_DRAG_MIME]: page.id }, { effectAllowed: "move" })
    .on("click", () => dispatchEvent(DirectoryViewEvents.SelectedPage({ pageId: page.id })))

  const fileIcon = h.span
    .class("text-[var(--ed-ink-muted)] shrink-0")
    .children(renderIcon(h, "file", { size: 15 }))

  return h.li
    .key(`file-${page.id}`)
    .children(
      isGrid
        ? button.children(
            h.span
              .class("flex items-center gap-2 min-w-0 w-full")
              .children(
                fileIcon,
                h.span
                  .class("text-[13.5px] font-medium text-[var(--ed-ink)] truncate")
                  .children(title),
              ),
            h.span
              .class(
                "block text-xs leading-relaxed text-[var(--ed-ink-muted)] line-clamp-2 min-h-[2.4em]",
              )
              .children(snippet.length > 0 ? snippet : "Empty note"),
          )
        : button.children(
            fileIcon,
            h.span
              .class("flex-1 min-w-0 flex flex-col sm:flex-row sm:items-baseline sm:gap-3")
              .children(
                h.span
                  .class(
                    "text-[13.5px] font-medium text-[var(--ed-ink)] truncate shrink-0 sm:max-w-[45%]",
                  )
                  .children(title),
                snippet.length > 0 &&
                  h.span
                    .class("text-xs text-[var(--ed-ink-muted)] truncate min-w-0")
                    .children(snippet),
              ),
          ),
    )
}

function attachFolderDropTarget(
  button: Html.Element<
    typeof DirectoryViewMessage.Type,
    never,
    Html.Events,
    HTMLButtonElement,
    "button"
  >,
  folder: Folder,
) {
  return button
    .dropTarget({ accepts: [PAGE_DRAG_MIME, FOLDER_DRAG_MIME], dropEffect: "move" })
    .on("dragenter", () => DirectoryViewMessage.EnteredFolderDrop({ folderId: folder.id }))
    .on("dragleave", () => DirectoryViewMessage.LeftFolderDrop({ folderId: folder.id }))
    .on("drop", (payload) => {
      const dragged = decodeDraggedItem(payload.data)

      if (dragged === null) return DirectoryViewMessage.EndedDrag()

      if (dragged.kind === "folder") {
        return dispatchEvent(
          DirectoryViewEvents.MovedFolderToParent({
            folderId: dragged.id,
            parentId: folder.id,
          }),
        )
      }

      return dispatchEvent(
        DirectoryViewEvents.MovedPageToFolder({
          pageId: dragged.id,
          folderId: folder.id,
        }),
      )
    })
}

function nextDefaultFolderName(folders: ReadonlyArray<Folder>) {
  const existing = new Set(folders.map((folder) => folder.name.trim().toLowerCase()))

  const candidate = Array.from({ length: folders.length + 1 }, (_, index) => index + 1).find(
    (num) => !existing.has(`folder ${num}`),
  )

  return Schema.NonEmptyString.make(`Folder ${candidate ?? folders.length + 1}`)
}

function countDirectChildrenByFolder(
  folders: ReadonlyArray<Folder>,
  pages: ReadonlyArray<Page>,
): ReadonlyMap<FolderId, number> {
  const counts = new Map<FolderId, number>()

  folders.forEach((folder) => {
    if (folder.parentId !== null) {
      counts.set(folder.parentId, (counts.get(folder.parentId) ?? 0) + 1)
    }
  })

  pages.forEach((page) => {
    if (page.folderId !== null) {
      counts.set(page.folderId, (counts.get(page.folderId) ?? 0) + 1)
    }
  })

  return counts
}

function formatItemCount(count: number): string {
  if (count === 0) return "Empty"

  if (count === 1) return "1 item"

  return `${count} items`
}
