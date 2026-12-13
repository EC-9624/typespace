import { Option, Schema } from "effect"

import { UiSchema } from "effect/ui"

import { Html } from "effect/ui/html"

import { Folder, FolderId, Page, PageId, Theme } from "@typespace/shared/domain/document"

import { exportPageToMarkdown } from "@typespace/shared/domain/export"

import { getFileKindDescriptor } from "@typespace/shared/domain/file-kinds"

import {
  type SidebarTreeEntry,
  canMoveFolderInto,
  flattenSidebarTree,
} from "@typespace/shared/domain/filesystem"

import { WorkspaceView } from "@typespace/shared/domain/views"

import { MountAutoFocus, MountMenuFocus } from "@typespace/ui/a11y-mount"
import { uiButton } from "@typespace/ui/button"
import { iconButton } from "@typespace/ui/icon-button"
import { renderIcon } from "@typespace/ui/icons"
import { menuRow, menuSectionLabel, popoverSurface } from "@typespace/ui/popover"

export const DropPosition = Schema.Literals(["before", "after"])

export type DropPosition = typeof DropPosition.Type

const SidebarFolderTarget = Schema.Struct({
  kind: Schema.Literal("folder"),
  id: FolderId,
})

const SidebarPageTarget = Schema.Struct({
  kind: Schema.Literal("page"),
  id: PageId,
})

const SidebarTarget = Schema.Union([SidebarFolderTarget, SidebarPageTarget])

type SidebarTarget = typeof SidebarTarget.Type

const DragTargetPage = Schema.Struct({
  kind: Schema.Literal("page"),
  pageId: PageId,
  position: DropPosition,
})

const DragTargetFolderDrop = Schema.Struct({
  kind: Schema.Literal("folder-drop"),
  folderId: FolderId,
})

const DragTargetFolderSlot = Schema.Struct({
  kind: Schema.Literal("folder-slot"),
  folderId: FolderId,
  position: DropPosition,
})

const DragTargetRoot = Schema.Struct({
  kind: Schema.Literal("root"),
})

const DragTargetSchema = Schema.Union([
  DragTargetPage,
  DragTargetFolderDrop,
  DragTargetFolderSlot,
  DragTargetRoot,
])

type SidebarDragTarget = typeof DragTargetSchema.Type

type FolderDropZone = "before" | "inside" | "after"

export const SidebarProps = Schema.Struct({
  theme: Theme,
  folders: Schema.Array(Folder),
  pages: Schema.Array(Page),
  activeView: WorkspaceView,
  dismissMenus: Schema.optionalKey(Schema.Boolean),
})

export const SidebarModel = Schema.Struct({
  openMenu: Schema.NullOr(SidebarTarget),
  renaming: Schema.NullOr(SidebarTarget),
  renameDraft: Schema.String,
  dragging: Schema.NullOr(SidebarTarget),
  dragOverTarget: Schema.NullOr(DragTargetSchema),
  copiedPageId: Schema.NullOr(PageId),
})

export const SidebarMessage = UiSchema.TaggedEnum({
  ClickedSelectPage: { pageId: PageId },
  ClickedSelectDirectory: { folderId: Schema.NullOr(FolderId) },
  ClickedToggleFolder: { folderId: FolderId },
  ClickedCreateFolder: { parentId: Schema.NullOr(FolderId) },
  ClickedCreatePage: { folderId: Schema.NullOr(FolderId) },
  ToggledMenu: { target: Schema.NullOr(SidebarTarget) },
  StartedRename: { target: SidebarTarget, currentName: Schema.String },
  ChangedRenameDraft: { value: Schema.String },
  CommittedRename: {},
  CanceledRename: {},
  ClickedCopyMarkdown: { pageId: PageId, content: Schema.String },
  CompletedCopy: { pageId: PageId },
  ResetCopied: {},
  ClickedDuplicatePage: { pageId: PageId },
  ClickedMovePageToFolder: { pageId: PageId, folderId: Schema.NullOr(FolderId) },
  ClickedMoveFolderToParent: { folderId: FolderId, parentId: Schema.NullOr(FolderId) },
  ClickedDeletePage: { pageId: PageId },
  ClickedDeleteFolder: { folderId: FolderId },
  ClickedReorderPage: {
    pageId: PageId,
    targetPageId: PageId,
    position: DropPosition,
  },
  StartedDrag: { target: SidebarTarget },
  EndedDrag: {},
  ChangedDragTarget: { target: DragTargetSchema },
  ClearedDragTarget: { target: DragTargetSchema },
  DroppedPageToFolder: { pageId: PageId, folderId: Schema.NullOr(FolderId) },
  DroppedFolderToParent: { folderId: FolderId, parentId: Schema.NullOr(FolderId) },
  DroppedPageOnPage: { pageId: PageId, targetPageId: PageId, position: DropPosition },
  DroppedFolderOnFolder: { folderId: FolderId, targetFolderId: FolderId, position: DropPosition },
  ClickedOpenSearch: {},
  ClickedToggleTheme: {},
  PressedEscape: {},
})

interface SidebarDragMime {
  readonly page: string
  readonly folder: string
}

const TREE_INDENT_STEP_PX = 14

const decodePageIdOption = Schema.decodeUnknownOption(PageId)

const decodeFolderIdOption = Schema.decodeUnknownOption(FolderId)

export function renderSidebarView(
  h: Html.H<typeof SidebarMessage.Type>,
  props: typeof SidebarProps.Type,
  model: typeof SidebarModel.Type,
  mime: SidebarDragMime,
) {
  const effectiveOpenMenu = props.dismissMenus ? null : model.openMenu
  const entries = flattenSidebarTree(props.folders, props.pages)
  const listIsTall = entries.length >= 8
  const isRootDragOver = model.dragOverTarget?.kind === "root"

  const isRootDirectoryActive =
    WorkspaceView.guards.Directory(props.activeView) && props.activeView.folderId === null

  return h.aside
    .attr("aria-label", "Workspace sidebar")
    .class(
      "typespace-sidebar-panel w-60 shrink-0 h-full flex flex-col border-r border-[var(--ed-border)] bg-[var(--ed-sidebar)] px-2.5 py-3 select-none",
    )
    .children(
      renderSidebarHeader(h),
      renderSidebarSearch(h),
      h.nav
        .key("sidebar-nav")
        .attr("aria-label", "Directories and pages")
        .class(
          "flex-1 min-h-0 overflow-y-auto overflow-x-visible typespace-scroll space-y-1 px-1.5 py-1 -mx-1.5 rounded-lg transition-colors",
          isRootDragOver && "bg-[var(--ed-accent-soft)]/40 ring-1 ring-inset ring-[var(--ed-accent)]/60",
        )
        .dropTarget({ accepts: [mime.page, mime.folder], dropEffect: "move" })
        .on("dragenter", () => SidebarMessage.ChangedDragTarget({ target: { kind: "root" } }))
        .on("dragleave", () => SidebarMessage.ClearedDragTarget({ target: { kind: "root" } }))
        .on("drop", (payload) => handleRootDrop(payload.data, mime))
        .children(
          renderWorkspaceRootRow(h, isRootDirectoryActive, isRootDragOver, mime),
          h.ul
            .key("sidebar-tree")
            .attr("role", "list")
            .class("list-none m-0 p-0 space-y-0.5")
            .children(
              ...entries.map((entry, idx) =>
                renderTreeEntry(
                  h,
                  entry,
                  props,
                  model,
                  effectiveOpenMenu,
                  mime,
                  listIsTall && idx >= entries.length - 3,
                ),
              ),
            ),
        ),
      renderSidebarFooter(h, props.theme),
      effectiveOpenMenu !== null &&
        h.div
          .key("sidebar-menu-backdrop")
          .attr("aria-hidden", "true")
          .class("fixed inset-0 z-30")
          .on("click", () => SidebarMessage.ToggledMenu({ target: null })),
    )
}

export function dragTargetsEqual(a: SidebarDragTarget | null, b: SidebarDragTarget): boolean {
  if (a === null || a.kind !== b.kind) return false

  if (a.kind === "root" && b.kind === "root") return true

  if (a.kind === "folder-drop" && b.kind === "folder-drop") return a.folderId === b.folderId

  if (a.kind === "folder-slot" && b.kind === "folder-slot") {
    return a.folderId === b.folderId && a.position === b.position
  }

  if (a.kind === "page" && b.kind === "page") {
    return a.pageId === b.pageId && a.position === b.position
  }

  return false
}

function handleRootDrop(
  data: Readonly<Record<string, string>>,
  mime: SidebarDragMime,
): typeof SidebarMessage.Type | undefined {
  const folderId = decodeFolderIdOption(data[mime.folder])

  if (Option.isSome(folderId)) {
    return SidebarMessage.DroppedFolderToParent({ folderId: folderId.value, parentId: null })
  }

  const pageId = decodePageIdOption(data[mime.page])

  if (Option.isSome(pageId)) {
    return SidebarMessage.DroppedPageToFolder({ pageId: pageId.value, folderId: null })
  }

  return undefined
}

function renderWorkspaceRootRow(
  h: Html.H<typeof SidebarMessage.Type>,
  active: boolean,
  isDragOver: boolean,
  mime: SidebarDragMime,
) {
  return h.div
    .key("workspace-root")
    .class(
      "rounded-md transition-colors",
      isDragOver
        ? "bg-[var(--ed-accent-soft)] ring-1 ring-inset ring-[var(--ed-accent)]"
        : active
          ? "bg-[var(--ed-elevated)] border border-[var(--ed-border)]"
          : "border border-transparent hover:bg-[var(--ed-subtle-hover)]",
    )
    .dropTarget({ accepts: [mime.page, mime.folder], dropEffect: "move" })
    .on("dragenter", () => SidebarMessage.ChangedDragTarget({ target: { kind: "root" } }))
    .on("dragleave", () => SidebarMessage.ClearedDragTarget({ target: { kind: "root" } }))
    .on("drop", (payload) => handleRootDrop(payload.data, mime))
    .children(
      h.button
        .attr("type", "button")
        .attr("aria-current", active ? "page" : undefined)
        .class(
          "w-full flex items-center gap-2 px-2 py-1.5 text-left text-xs cursor-pointer",
          active ? "font-medium text-[var(--ed-ink)]" : "font-medium text-[var(--ed-ink-2)]",
        )
        .on("click", () => SidebarMessage.ClickedSelectDirectory({ folderId: null }))
        .children(
          h.span
            .class(active ? "text-[var(--ed-ink)] shrink-0" : "text-[var(--ed-ink-muted)] shrink-0")
            .children(renderIcon(h, active ? "folderOpen" : "folder", { size: 13 })),
          h.span.class("truncate").children("Workspace"),
        ),
    )
}

function renderTreeEntry(
  h: Html.H<typeof SidebarMessage.Type>,
  entry: SidebarTreeEntry,
  props: typeof SidebarProps.Type,
  model: typeof SidebarModel.Type,
  openMenu: SidebarTarget | null,
  mime: SidebarDragMime,
  openUpward: boolean,
) {
  if (entry.kind === "folder") {
    return h.li
      .key(`folder-${entry.folder.id}`)
      .class("relative")
      .children(
        ...renderDepthGuides(h, entry.depth),
        renderFolderRow(
          h,
          entry.folder,
          entry.depth,
          entry.hasChildren,
          props.folders,
          props.activeView,
          model,
          openMenu,
          mime,
          openUpward,
        ),
      )
  }

  const siblings = props.pages.filter((page) => page.folderId === entry.page.folderId)

  return h.li
    .key(`page-${entry.page.id}`)
    .class("relative")
    .children(
      ...renderDepthGuides(h, entry.depth),
      renderPageRow(
        h,
        entry.page,
        entry.depth,
        siblings,
        props.folders,
        props.activeView,
        model,
        openMenu,
        mime,
        openUpward,
      ),
    )
}

function renderDepthGuides(h: Html.H<typeof SidebarMessage.Type>, depth: number) {
  if (depth <= 0) return []

  return Array.from({ length: depth }, (_, level) =>
    h.span
      .key(`guide-${level}`)
      .attr("aria-hidden", "true")
      .class("pointer-events-none absolute top-0 bottom-0 w-px bg-[var(--ed-border)]")
      .style({ left: `${level * TREE_INDENT_STEP_PX + 11}px` }),
  )
}

function renderSidebarHeader(h: Html.H<typeof SidebarMessage.Type>) {
  return h.div
    .key("sidebar-header")
    .class("flex items-center justify-between gap-2 px-1.5 mb-2 h-7 shrink-0")
    .children(
      h.div
        .class("flex items-center gap-2 min-w-0")
        .children(
          h.span.class("w-2 h-2 rounded-full bg-[var(--ed-accent)] shrink-0"),
          h.span.class("text-xs font-semibold tracking-tight text-[var(--ed-ink)] truncate").children(
            "Typespace",
          ),
        ),
      h.div
        .class("flex items-center gap-0.5 shrink-0")
        .children(
          iconButton(h, {
            icon: "folderPlus",
            label: "New folder",
            title: "New folder",
            size: "sm",
            className: "active:scale-[0.97]",
            onClick: () => SidebarMessage.ClickedCreateFolder({ parentId: null }),
          }),
          iconButton(h, {
            icon: "plus",
            label: "New page",
            title: "New page",
            size: "sm",
            className: "active:scale-[0.97]",
            onClick: () => SidebarMessage.ClickedCreatePage({ folderId: null }),
          }),
        ),
    )
}

function renderSidebarSearch(h: Html.H<typeof SidebarMessage.Type>) {
  return uiButton(h, {
    variant: "subtle",
    size: "md",
    align: "between",
    rounded: "lg",
    label: "Search pages",
    title: "Search pages (Cmd+K)",
    className: "group w-full mb-2.5 gap-2 active:scale-[0.99] shrink-0",
    onClick: () => SidebarMessage.ClickedOpenSearch(),
  })
    .key("sidebar-search")
    .children(
      h.span
        .class(
          "inline-flex items-center gap-2 min-w-0 font-normal text-[var(--ed-ink-muted)] group-hover:text-[var(--ed-ink)]",
        )
        .children(renderIcon(h, "search", { size: 13 }), h.span.class("truncate").children("Search")),
      h.span
        .attr("aria-hidden", "true")
        .class("text-[10px] font-medium text-[var(--ed-ink-muted)] shrink-0 leading-none")
        .children("⌘K"),
    )
}

function renderSidebarFooter(h: Html.H<typeof SidebarMessage.Type>, theme: Theme) {
  return h.div
    .key("sidebar-footer")
    .class("pt-2.5 mt-2 border-t border-[var(--ed-border)] shrink-0")
    .children(
      uiButton(h, {
        variant: "ghost",
        size: "md",
        align: "start",
        rounded: "lg",
        label: theme === "light" ? "Switch to dark mode" : "Switch to light mode",
        className: "w-full gap-2 active:scale-[0.99]",
        onClick: () => SidebarMessage.ClickedToggleTheme(),
      }).children(
        renderIcon(h, theme === "light" ? "moon" : "sun"),
        h.span.children(theme === "light" ? "Dark mode" : "Light mode"),
      ),
    )
}

function computeDropPosition(y: number, height: number): DropPosition {
  if (height <= 0) return "before"

  return y < height / 2 ? "before" : "after"
}

function computeFolderDropZone(y: number, height: number): FolderDropZone {
  if (height <= 0) return "inside"

  if (y < height * 0.25) return "before"

  if (y > height * 0.75) return "after"

  return "inside"
}

function isTarget(target: SidebarTarget | null, kind: SidebarTarget["kind"], id: string): boolean {
  return target !== null && target.kind === kind && target.id === id
}

function renderMoreMenuTrigger(
  h: Html.H<typeof SidebarMessage.Type>,
  args: {
    readonly target: SidebarTarget
    readonly label: string
    readonly menuOpen: boolean
    readonly dimWhenIdle?: boolean
  },
) {
  const visibilityClass = args.menuOpen
    ? "opacity-100"
    : args.dimWhenIdle
      ? "opacity-65 group-hover:opacity-100 focus:opacity-100"
      : "opacity-0 group-hover:opacity-100 focus:opacity-100"

  return iconButton(h, {
    icon: "more",
    label: args.label,
    size: "sm",
    tone: "muted",
    className: `mr-0.5 transition-opacity [@media(hover:none)]:opacity-100 ${visibilityClass}`,
    onClick: () => SidebarMessage.ToggledMenu({ target: args.menuOpen ? null : args.target }),
  })
    .attr("aria-haspopup", "menu")
    .attr("aria-expanded", args.menuOpen ? "true" : "false")
    .on(
      "keydown",
      (payload) =>
        !args.menuOpen && payload.key === "ArrowDown"
          ? SidebarMessage.ToggledMenu({ target: args.target })
          : undefined,
      { preventDefault: true },
    )
}

function renderDropIndicatorLine(h: Html.H<typeof SidebarMessage.Type>, position: DropPosition) {
  return h.div
    .attr("aria-hidden", "true")
    .class(
      "pointer-events-none absolute left-1.5 right-1.5 h-[2px] rounded-full bg-[var(--ed-accent)] z-20",
      position === "before" ? "-top-[1px]" : "-bottom-[1px]",
    )
}

function renderRenameInput(
  h: Html.H<typeof SidebarMessage.Type>,
  ariaLabel: string,
  renameDraft: string,
) {
  return h.input
    .attr("type", "text")
    .attr("aria-label", ariaLabel)
    .class(
      "w-full h-7 px-2 rounded-md border border-[var(--ed-accent)] bg-[var(--ed-elevated)] text-xs text-[var(--ed-ink)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ed-accent)]/35",
    )
    .onMount(MountAutoFocus({ selectText: true }))
    .value(renameDraft)
    .on("input", (payload) => SidebarMessage.ChangedRenameDraft({ value: payload.value }))
    .on(
      "keydown",
      (payload) => {
        if (payload.composing) return undefined

        if (payload.key === "Enter") return SidebarMessage.CommittedRename()

        if (payload.key === "Escape") return SidebarMessage.CanceledRename()

        return undefined
      },
      { preventDefault: true },
    )
    .on("blur", () => SidebarMessage.CommittedRename())
}

function renderPageRow(
  h: Html.H<typeof SidebarMessage.Type>,
  page: Page,
  depth: number,
  siblings: ReadonlyArray<Page>,
  folders: ReadonlyArray<Folder>,
  activeView: WorkspaceView,
  model: typeof SidebarModel.Type,
  openMenu: SidebarTarget | null,
  mime: SidebarDragMime,
  openUpward: boolean,
) {
  const descriptor = getFileKindDescriptor(page.kind)
  const displayTitle = page.title.trim().length > 0 ? page.title : descriptor.placeholderTitle
  const active = WorkspaceView.guards.File(activeView) && activeView.pageId === page.id
  const menuOpen = isTarget(openMenu, "page", page.id)
  const copied = model.copiedPageId === page.id
  const isDraggingSelf = isTarget(model.dragging, "page", page.id)

  const dropPosition =
    model.dragOverTarget?.kind === "page" && model.dragOverTarget.pageId === page.id
      ? model.dragOverTarget.position
      : null

  const siblingIndex = siblings.findIndex((item) => item.id === page.id)
  const prevSibling = siblingIndex > 0 ? siblings[siblingIndex - 1] : undefined
  const nextSibling = siblingIndex >= 0 ? siblings[siblingIndex + 1] : undefined
  const indentStyle = { paddingLeft: `${depth * TREE_INDENT_STEP_PX + 4}px` }

  if (isTarget(model.renaming, "page", page.id)) {
    return h.div
      .key(page.id)
      .class("py-0.5 pr-1")
      .style(indentStyle)
      .children(renderRenameInput(h, `Rename ${displayTitle}`, model.renameDraft))
  }

  return h.div
    .key(page.id)
    .style(indentStyle)
    .class(
      "group relative flex items-center gap-1 rounded-md transition-colors",
      active
        ? "bg-[var(--ed-elevated)] border border-[var(--ed-border)]"
        : "border border-transparent hover:bg-[var(--ed-subtle-hover)]",
      isDraggingSelf && "opacity-50",
    )
    .draggable({ [mime.page]: page.id }, { effectAllowed: "move" })
    .on("dragstart", () => SidebarMessage.StartedDrag({ target: { kind: "page", id: page.id } }))
    .on("dragend", () => SidebarMessage.EndedDrag())
    .dropTarget({ accepts: [mime.page], dropEffect: "move" })
    .on("dragover", (payload) => {
      if (isDraggingSelf) return undefined

      return SidebarMessage.ChangedDragTarget({
        target: {
          kind: "page",
          pageId: page.id,
          position: computeDropPosition(payload.y, payload.height),
        },
      })
    })
    .on("dragleave", () => {
      if (dropPosition === null) return undefined

      return SidebarMessage.ClearedDragTarget({
        target: { kind: "page", pageId: page.id, position: dropPosition },
      })
    })
    .on("drop", (payload) => {
      const draggedPageId = decodePageIdOption(payload.data[mime.page])

      if (Option.isNone(draggedPageId)) return undefined

      return SidebarMessage.DroppedPageOnPage({
        pageId: draggedPageId.value,
        targetPageId: page.id,
        position: computeDropPosition(payload.y, payload.height),
      })
    })
    .children(
      dropPosition !== null && renderDropIndicatorLine(h, dropPosition),
      h.button
        .attr("type", "button")
        .attr("aria-current", active ? "page" : undefined)
        .class(
          "flex-1 min-w-0 flex items-center gap-2 px-1.5 py-1.5 text-left text-xs cursor-pointer",
          active ? "font-medium text-[var(--ed-ink)]" : "text-[var(--ed-ink-2)]",
        )
        .on("click", () => SidebarMessage.ClickedSelectPage({ pageId: page.id }))
        .children(
          h.span.class("text-[var(--ed-ink-muted)] shrink-0").children(renderIcon(h, descriptor.icon)),
          h.span.class("truncate").children(displayTitle),
        ),
      renderMoreMenuTrigger(h, {
        target: { kind: "page", id: page.id },
        label: `Page actions for ${displayTitle}`,
        menuOpen,
        dimWhenIdle: active,
      }),
      menuOpen &&
        popoverSurface(h, {
          role: "menu",
          label: `Actions for ${displayTitle}`,
          className: openUpward
            ? "absolute right-1 z-40 w-44 p-1 origin-bottom-right bottom-full mb-1"
            : "absolute right-1 z-40 w-44 p-1 origin-top-right top-full mt-1",
        })
          .onMount(MountMenuFocus({}))
          .on("keydown", (payload) =>
            payload.key === "Tab" ? SidebarMessage.ToggledMenu({ target: null }) : undefined,
          )
          .children(
            prevSibling !== undefined &&
              menuRow(h, {
                label: "Move up",
                icon: "arrowUp",
                onClick: () =>
                  SidebarMessage.ClickedReorderPage({
                    pageId: page.id,
                    targetPageId: prevSibling.id,
                    position: "before",
                  }),
              }),
            nextSibling !== undefined &&
              menuRow(h, {
                label: "Move down",
                icon: "arrowDown",
                onClick: () =>
                  SidebarMessage.ClickedReorderPage({
                    pageId: page.id,
                    targetPageId: nextSibling.id,
                    position: "after",
                  }),
              }),
            menuRow(h, {
              label: "Rename",
              icon: "edit",
              onClick: () =>
                SidebarMessage.StartedRename({
                  target: { kind: "page", id: page.id },
                  currentName: page.title,
                }),
            }),
            descriptor.supportsMarkdownExport &&
              menuRow(h, {
                label: copied ? "Copied" : "Copy Markdown",
                icon: copied ? "check" : "copy",
                onClick: () =>
                  SidebarMessage.ClickedCopyMarkdown({
                    pageId: page.id,
                    content: exportPageToMarkdown(page),
                  }),
              }),
            menuRow(h, {
              label: "Duplicate",
              icon: "duplicate",
              onClick: () => SidebarMessage.ClickedDuplicatePage({ pageId: page.id }),
            }),
            folders.length > 0 &&
              h.div
                .attr("role", "group")
                .attr("aria-label", "Move to folder")
                .class("mt-1 pt-1 border-t border-[var(--ed-border)] space-y-0.5")
                .children(
                  menuSectionLabel(h, "Move to", "px-2 py-0.5"),
                  h.div
                    .class("max-h-28 overflow-y-auto typespace-scroll space-y-0.5")
                    .children(
                      menuRow(h, {
                        label: "Workspace (Root)",
                        role: "menuitemradio",
                        checked: page.folderId === null,
                        compact: true,
                        onClick: () =>
                          SidebarMessage.ClickedMovePageToFolder({ pageId: page.id, folderId: null }),
                      }).key("move-root"),
                      ...folders.map((targetFolder) =>
                        menuRow(h, {
                          label: targetFolder.name,
                          icon: "folder",
                          iconOptions: { size: 12 },
                          role: "menuitemradio",
                          checked: page.folderId === targetFolder.id,
                          compact: true,
                          onClick: () =>
                            SidebarMessage.ClickedMovePageToFolder({
                              pageId: page.id,
                              folderId: targetFolder.id,
                            }),
                        }).key(targetFolder.id),
                      ),
                    ),
                ),
            h.div
              .class("mt-1 pt-1 border-t border-[var(--ed-border)]")
              .children(
                menuRow(h, {
                  label: "Delete",
                  icon: "trash",
                  destructive: true,
                  onClick: () => SidebarMessage.ClickedDeletePage({ pageId: page.id }),
                }),
              ),
          ),
    )
}

function renderFolderRow(
  h: Html.H<typeof SidebarMessage.Type>,
  folder: Folder,
  depth: number,
  hasChildren: boolean,
  allFolders: ReadonlyArray<Folder>,
  activeView: WorkspaceView,
  model: typeof SidebarModel.Type,
  openMenu: SidebarTarget | null,
  mime: SidebarDragMime,
  openUpward: boolean,
) {
  const active = WorkspaceView.guards.Directory(activeView) && activeView.folderId === folder.id
  const menuOpen = isTarget(openMenu, "folder", folder.id)
  const isDraggingSelf = isTarget(model.dragging, "folder", folder.id)

  const isDragOverFolder =
    model.dragOverTarget?.kind === "folder-drop" && model.dragOverTarget.folderId === folder.id

  const folderSlotPosition =
    model.dragOverTarget?.kind === "folder-slot" && model.dragOverTarget.folderId === folder.id
      ? model.dragOverTarget.position
      : null

  const validMoveTargets = allFolders.filter((candidate) =>
    canMoveFolderInto(allFolders, folder.id, candidate.id),
  )

  const indentStyle = { paddingLeft: `${depth * TREE_INDENT_STEP_PX + 2}px` }

  if (isTarget(model.renaming, "folder", folder.id)) {
    return h.div
      .key(folder.id)
      .class("py-0.5 pr-1")
      .style(indentStyle)
      .children(renderRenameInput(h, `Rename ${folder.name}`, model.renameDraft))
  }

  return h.div
    .key(folder.id)
    .style(indentStyle)
    .class(
      "group relative flex items-center gap-0.5 rounded-md transition-colors",
      isDragOverFolder
        ? "bg-[var(--ed-accent-soft)] ring-1 ring-inset ring-[var(--ed-accent)] border border-transparent"
        : active
          ? "bg-[var(--ed-elevated)] border border-[var(--ed-border)]"
          : "border border-transparent hover:bg-[var(--ed-subtle-hover)]",
      isDraggingSelf && "opacity-50",
    )
    .draggable({ [mime.folder]: folder.id }, { effectAllowed: "move" })
    .on("dragstart", () =>
      SidebarMessage.StartedDrag({ target: { kind: "folder", id: folder.id } }),
    )
    .on("dragend", () => SidebarMessage.EndedDrag())
    .dropTarget({ accepts: [mime.page, mime.folder], dropEffect: "move" })
    .on("dragover", (payload) => {
      if (model.dragging?.kind === "folder") {
        if (isDraggingSelf) return undefined

        const zone = computeFolderDropZone(payload.y, payload.height)

        if (zone === "inside") {
          if (!canMoveFolderInto(allFolders, model.dragging.id, folder.id)) return undefined

          return SidebarMessage.ChangedDragTarget({
            target: { kind: "folder-drop", folderId: folder.id },
          })
        }

        if (!canMoveFolderInto(allFolders, model.dragging.id, folder.parentId)) return undefined

        return SidebarMessage.ChangedDragTarget({
          target: {
            kind: "folder-slot",
            folderId: folder.id,
            position: zone,
          },
        })
      }

      return SidebarMessage.ChangedDragTarget({
        target: { kind: "folder-drop", folderId: folder.id },
      })
    })
    .on("dragleave", () => {
      if (folderSlotPosition !== null) {
        return SidebarMessage.ClearedDragTarget({
          target: { kind: "folder-slot", folderId: folder.id, position: folderSlotPosition },
        })
      }

      if (isDragOverFolder) {
        return SidebarMessage.ClearedDragTarget({
          target: { kind: "folder-drop", folderId: folder.id },
        })
      }

      return undefined
    })
    .on("drop", (payload) => {
      const draggedFolderId = decodeFolderIdOption(payload.data[mime.folder])

      if (Option.isSome(draggedFolderId)) {
        const zone = computeFolderDropZone(payload.y, payload.height)

        if (zone === "inside") {
          return SidebarMessage.DroppedFolderToParent({
            folderId: draggedFolderId.value,
            parentId: folder.id,
          })
        }

        return SidebarMessage.DroppedFolderOnFolder({
          folderId: draggedFolderId.value,
          targetFolderId: folder.id,
          position: zone,
        })
      }

      const draggedPageId = decodePageIdOption(payload.data[mime.page])

      if (Option.isSome(draggedPageId)) {
        return SidebarMessage.DroppedPageToFolder({
          pageId: draggedPageId.value,
          folderId: folder.id,
        })
      }

      return undefined
    })
    .children(
      folderSlotPosition !== null && renderDropIndicatorLine(h, folderSlotPosition),
      h.button
        .attr("type", "button")
        .attr("aria-label", folder.isOpen ? `Collapse ${folder.name}` : `Expand ${folder.name}`)
        .attr("aria-expanded", folder.isOpen ? "true" : "false")
        .class(
          "w-5 h-5 inline-flex items-center justify-center rounded hover:bg-[var(--ed-subtle-hover)] shrink-0 cursor-pointer transition-colors",
          hasChildren ? "text-[var(--ed-ink-muted)]" : "text-[var(--ed-ink-muted)]/50",
        )
        .on("click", () => SidebarMessage.ClickedToggleFolder({ folderId: folder.id }))
        .children(
          h.span
            .attr("data-open", folder.isOpen ? "true" : "false")
            .class("typespace-chevron")
            .children(renderIcon(h, "chevronRight", { size: 12 })),
        ),
      h.button
        .attr("type", "button")
        .attr("aria-current", active ? "page" : undefined)
        .class(
          "flex-1 min-w-0 flex items-center gap-1.5 py-1.5 pr-1 text-left text-xs font-medium cursor-pointer",
          active ? "text-[var(--ed-ink)]" : "text-[var(--ed-ink-2)]",
        )
        .on("click", () => SidebarMessage.ClickedSelectDirectory({ folderId: folder.id }))
        .children(
          h.span
            .class(active ? "text-[var(--ed-ink)] shrink-0" : "text-[var(--ed-ink-2)] shrink-0")
            .children(renderIcon(h, folder.isOpen ? "folderOpen" : "folder")),
          h.span.class("truncate").children(folder.name),
        ),
      renderMoreMenuTrigger(h, {
        target: { kind: "folder", id: folder.id },
        label: `Folder actions for ${folder.name}`,
        menuOpen,
        dimWhenIdle: active,
      }),
      menuOpen &&
        popoverSurface(h, {
          role: "menu",
          label: `Actions for ${folder.name}`,
          className: openUpward
            ? "absolute right-1 z-40 w-44 p-1 origin-bottom-right bottom-full mb-1"
            : "absolute right-1 z-40 w-44 p-1 origin-top-right top-full mt-1",
        })
          .onMount(MountMenuFocus({}))
          .on("keydown", (payload) =>
            payload.key === "Tab" ? SidebarMessage.ToggledMenu({ target: null }) : undefined,
          )
          .children(
            menuRow(h, {
              label: "New note",
              icon: "plus",
              onClick: () => SidebarMessage.ClickedCreatePage({ folderId: folder.id }),
            }),
            menuRow(h, {
              label: "New subfolder",
              icon: "folderPlus",
              onClick: () => SidebarMessage.ClickedCreateFolder({ parentId: folder.id }),
            }),
            menuRow(h, {
              label: "Rename",
              icon: "edit",
              onClick: () =>
                SidebarMessage.StartedRename({
                  target: { kind: "folder", id: folder.id },
                  currentName: folder.name,
                }),
            }),
            h.div
              .attr("role", "group")
              .attr("aria-label", "Move folder to")
              .class("mt-1 pt-1 border-t border-[var(--ed-border)] space-y-0.5")
              .children(
                menuSectionLabel(h, "Move to", "px-2 py-0.5"),
                h.div
                  .class("max-h-28 overflow-y-auto typespace-scroll space-y-0.5")
                  .children(
                    menuRow(h, {
                      label: "Workspace (Root)",
                      role: "menuitemradio",
                      checked: folder.parentId === null,
                      compact: true,
                      onClick: () =>
                        SidebarMessage.ClickedMoveFolderToParent({
                          folderId: folder.id,
                          parentId: null,
                        }),
                    }).key("move-folder-root"),
                    ...validMoveTargets.map((targetFolder) =>
                      menuRow(h, {
                        label: targetFolder.name,
                        icon: "folder",
                        iconOptions: { size: 12 },
                        role: "menuitemradio",
                        checked: folder.parentId === targetFolder.id,
                        compact: true,
                        onClick: () =>
                          SidebarMessage.ClickedMoveFolderToParent({
                            folderId: folder.id,
                            parentId: targetFolder.id,
                          }),
                      }).key(`move-folder-${targetFolder.id}`),
                    ),
                  ),
              ),
            h.div
              .class("mt-1 pt-1 border-t border-[var(--ed-border)]")
              .children(
                menuRow(h, {
                  label: "Delete",
                  icon: "trash",
                  destructive: true,
                  onClick: () => SidebarMessage.ClickedDeleteFolder({ folderId: folder.id }),
                }),
              ),
          ),
    )
}
