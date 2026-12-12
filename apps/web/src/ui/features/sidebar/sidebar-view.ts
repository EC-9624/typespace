import { Option, Schema } from "effect"

import { UiSchema } from "effect/ui"

import { Html } from "effect/ui/html"

import { Folder, FolderId, Page, PageId, Theme } from "@typespace/shared/domain/document"

import { exportPageToMarkdown } from "@typespace/shared/domain/export"

import { renderIcon } from "../../icons.ts"

import { MountAutoFocus, MountMenuFocus } from "../../mount/a11y-mount.ts"

import { uiButton } from "../../primitives/button.ts"

import { iconButton } from "../../primitives/icon-button.ts"

import { menuRow, menuSectionLabel, popoverSurface } from "../../primitives/popover.ts"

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

export const SidebarProps = Schema.Struct({
  theme: Theme,
  folders: Schema.Array(Folder),
  pages: Schema.Array(Page),
  activePageId: PageId,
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
  ClickedToggleFolder: { folderId: FolderId },
  ClickedCreateFolder: {},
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

const decodePageIdOption = Schema.decodeUnknownOption(PageId)

const decodeFolderIdOption = Schema.decodeUnknownOption(FolderId)

export function renderSidebarView(
  h: Html.H<typeof SidebarMessage.Type>,
  props: typeof SidebarProps.Type,
  model: typeof SidebarModel.Type,
  mime: SidebarDragMime,
) {
  const effectiveOpenMenu = props.dismissMenus ? null : model.openMenu
  const rootPages = props.pages.filter((page) => page.folderId === null)

  const openFolderPageCount = props.folders.reduce(
    (acc, folder) =>
      folder.isOpen ? acc + props.pages.filter((page) => page.folderId === folder.id).length : acc,
    0,
  )

  const listIsTall = props.folders.length + openFolderPageCount + rootPages.length >= 10

  const rootRows = rootPages.map((page, idx) =>
    renderPageRow(
      h,
      page,
      rootPages,
      props.folders,
      props.activePageId,
      model,
      effectiveOpenMenu,
      mime,
      listIsTall && idx >= rootPages.length - 2,
    ),
  )

  const isRootDragOver = model.dragOverTarget?.kind === "root"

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
          "flex-1 min-h-0 overflow-y-auto overflow-x-visible typespace-scroll space-y-1.5 px-1.5 py-1 -mx-1.5 rounded-lg transition-colors",
          isRootDragOver && "bg-[var(--ed-accent-soft)]/40 ring-1 ring-inset ring-[var(--ed-accent)]/60",
        )
        .dropTarget({ accepts: [mime.page], dropEffect: "move" })
        .on("dragenter", () => SidebarMessage.ChangedDragTarget({ target: { kind: "root" } }))
        .on("dragleave", () => SidebarMessage.ClearedDragTarget({ target: { kind: "root" } }))
        .on("drop", (payload) => {
          const pageId = decodePageIdOption(payload.data[mime.page])

          return Option.isSome(pageId)
            ? SidebarMessage.DroppedPageToFolder({ pageId: pageId.value, folderId: null })
            : undefined
        })
        .children(
          h.ul
            .key("folder-list")
            .attr("role", "list")
            .class("list-none m-0 p-0 space-y-1.5")
            .children(
              ...props.folders.map((folder, folderIdx) =>
                h.li
                  .key(folder.id)
                  .children(
                    renderFolderSection(
                      h,
                      folder,
                      props.folders,
                      props.pages,
                      props.activePageId,
                      model,
                      effectiveOpenMenu,
                      mime,
                      listIsTall && folderIdx === props.folders.length - 1 && rootPages.length === 0,
                    ),
                  ),
              ),
            ),
          rootPages.length > 0 &&
            h.ul
              .key("root-pages")
              .attr("role", "list")
              .class(
                props.folders.length > 0
                  ? "list-none m-0 pt-2 mt-1 border-t border-[var(--ed-border)]/60 space-y-0.5"
                  : "list-none m-0 p-0 space-y-0.5",
              )
              .children(...rootRows.map((row, idx) => h.li.key(rootPages[idx]!.id).children(row))),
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
            onClick: () => SidebarMessage.ClickedCreateFolder(),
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

function isFolderMenuOpen(openMenu: SidebarTarget | null, folderId: FolderId): boolean {
  return openMenu !== null && openMenu.kind === "folder" && openMenu.id === folderId
}

function isPageMenuOpen(openMenu: SidebarTarget | null, pageId: PageId): boolean {
  return openMenu !== null && openMenu.kind === "page" && openMenu.id === pageId
}

function isRenamingFolder(renaming: SidebarTarget | null, folderId: FolderId): boolean {
  return renaming !== null && renaming.kind === "folder" && renaming.id === folderId
}

function isRenamingPage(renaming: SidebarTarget | null, pageId: PageId): boolean {
  return renaming !== null && renaming.kind === "page" && renaming.id === pageId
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
  siblings: ReadonlyArray<Page>,
  folders: ReadonlyArray<Folder>,
  activePageId: PageId,
  model: typeof SidebarModel.Type,
  openMenu: SidebarTarget | null,
  mime: SidebarDragMime,
  openUpward: boolean,
) {
  const displayTitle = page.title.trim().length > 0 ? page.title : "Untitled"
  const active = page.id === activePageId
  const menuOpen = isPageMenuOpen(openMenu, page.id)
  const copied = model.copiedPageId === page.id
  const isDraggingSelf = model.dragging?.kind === "page" && model.dragging.id === page.id

  const dropPosition =
    model.dragOverTarget?.kind === "page" && model.dragOverTarget.pageId === page.id
      ? model.dragOverTarget.position
      : null

  const siblingIndex = siblings.findIndex((item) => item.id === page.id)
  const prevSibling = siblingIndex > 0 ? siblings[siblingIndex - 1] : undefined
  const nextSibling = siblingIndex >= 0 ? siblings[siblingIndex + 1] : undefined

  if (isRenamingPage(model.renaming, page.id)) {
    return h.div
      .key(page.id)
      .class("px-1 py-0.5")
      .children(renderRenameInput(h, `Rename ${displayTitle}`, model.renameDraft))
  }

  return h.div
    .key(page.id)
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
          "flex-1 min-w-0 flex items-center gap-2 px-2 py-1.5 text-left text-xs cursor-pointer",
          active ? "font-medium text-[var(--ed-ink)]" : "text-[var(--ed-ink-2)]",
        )
        .on("click", () => SidebarMessage.ClickedSelectPage({ pageId: page.id }))
        .children(
          h.span.class("text-[var(--ed-ink-muted)] shrink-0").children(renderIcon(h, "file")),
          h.span.class("truncate").children(displayTitle),
        ),
      iconButton(h, {
        icon: "more",
        label: `Page actions for ${displayTitle}`,
        size: "sm",
        tone: "muted",
        className:
          menuOpen
            ? "mr-0.5 transition-opacity [@media(hover:none)]:opacity-100 opacity-100"
            : active
              ? "mr-0.5 transition-opacity [@media(hover:none)]:opacity-100 opacity-65 group-hover:opacity-100 focus:opacity-100"
              : "mr-0.5 transition-opacity [@media(hover:none)]:opacity-100 opacity-0 group-hover:opacity-100 focus:opacity-100",
        onClick: () =>
          SidebarMessage.ToggledMenu({ target: menuOpen ? null : { kind: "page", id: page.id } }),
      })
        .attr("aria-haspopup", "menu")
        .attr("aria-expanded", menuOpen ? "true" : "false")
        .on(
          "keydown",
          (payload) =>
            !menuOpen && payload.key === "ArrowDown"
              ? SidebarMessage.ToggledMenu({ target: { kind: "page", id: page.id } })
              : undefined,
          { preventDefault: true },
        ),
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
                        label: "No folder",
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

function renderFolderSection(
  h: Html.H<typeof SidebarMessage.Type>,
  folder: Folder,
  allFolders: ReadonlyArray<Folder>,
  pages: ReadonlyArray<Page>,
  activePageId: PageId,
  model: typeof SidebarModel.Type,
  openMenu: SidebarTarget | null,
  mime: SidebarDragMime,
  isLastSection: boolean,
) {
  const menuOpen = isFolderMenuOpen(openMenu, folder.id)
  const isDraggingSelf = model.dragging?.kind === "folder" && model.dragging.id === folder.id

  const isDragOverFolder =
    model.dragOverTarget?.kind === "folder-drop" && model.dragOverTarget.folderId === folder.id

  const folderSlotPosition =
    model.dragOverTarget?.kind === "folder-slot" && model.dragOverTarget.folderId === folder.id
      ? model.dragOverTarget.position
      : null

  const folderPages = pages.filter((page) => page.folderId === folder.id)

  const hasOpenPageMenu =
    openMenu !== null &&
    openMenu.kind === "page" &&
    folderPages.some((page) => page.id === openMenu.id)

  const pageRows = folderPages.map((page, idx) =>
    renderPageRow(
      h,
      page,
      folderPages,
      allFolders,
      activePageId,
      model,
      openMenu,
      mime,
      isLastSection && idx === folderPages.length - 1,
    ),
  )

  return h.section
    .key(folder.id)
    .class(
      "relative rounded-lg transition-colors",
      isDragOverFolder && "bg-[var(--ed-accent-soft)] ring-1 ring-inset ring-[var(--ed-accent)]",
      isDraggingSelf && "opacity-50",
    )
    .dropTarget({ accepts: [mime.page, mime.folder], dropEffect: "move" })
    .on("dragover", (payload) => {
      if (model.dragging?.kind === "folder") {
        if (isDraggingSelf) return undefined

        return SidebarMessage.ChangedDragTarget({
          target: {
            kind: "folder-slot",
            folderId: folder.id,
            position: computeDropPosition(payload.y, payload.height),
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
        return SidebarMessage.DroppedFolderOnFolder({
          folderId: draggedFolderId.value,
          targetFolderId: folder.id,
          position: computeDropPosition(payload.y, payload.height),
        })
      }

      const draggedPageId = decodePageIdOption(payload.data[mime.page])

      return Option.isSome(draggedPageId)
        ? SidebarMessage.DroppedPageToFolder({ pageId: draggedPageId.value, folderId: folder.id })
        : undefined
    })
    .children(
      folderSlotPosition !== null && renderDropIndicatorLine(h, folderSlotPosition),
      isRenamingFolder(model.renaming, folder.id)
        ? h.div.class("px-1 py-0.5").children(renderRenameInput(h, `Rename ${folder.name}`, model.renameDraft))
        : h.div
            .class("group relative flex items-center gap-0.5 rounded-md hover:bg-[var(--ed-subtle-hover)] transition-colors")
            .draggable({ [mime.folder]: folder.id }, { effectAllowed: "move" })
            .on("dragstart", () =>
              SidebarMessage.StartedDrag({ target: { kind: "folder", id: folder.id } }),
            )
            .on("dragend", () => SidebarMessage.EndedDrag())
            .children(
              h.button
                .attr("type", "button")
                .attr("aria-expanded", folder.isOpen ? "true" : "false")
                .class(
                  "flex-1 min-w-0 flex items-center gap-1.5 px-1.5 py-1.5 text-left text-xs font-medium text-[var(--ed-ink-2)] cursor-pointer",
                )
                .on("click", () => SidebarMessage.ClickedToggleFolder({ folderId: folder.id }))
                .children(
                  h.span
                    .attr("data-open", folder.isOpen ? "true" : "false")
                    .class("typespace-chevron text-[var(--ed-ink-muted)] shrink-0")
                    .children(renderIcon(h, "chevronRight")),
                  h.span.class("text-[var(--ed-ink-2)] shrink-0").children(
                    renderIcon(h, folder.isOpen ? "folderOpen" : "folder"),
                  ),
                  h.span.class("truncate").children(folder.name),
                ),
              iconButton(h, {
                icon: "more",
                label: `Folder actions for ${folder.name}`,
                size: "sm",
                tone: "muted",
                className: menuOpen
                  ? "mr-0.5 transition-opacity [@media(hover:none)]:opacity-100 opacity-100"
                  : "mr-0.5 transition-opacity [@media(hover:none)]:opacity-100 opacity-0 group-hover:opacity-100 focus:opacity-100",
                onClick: () =>
                  SidebarMessage.ToggledMenu({ target: menuOpen ? null : { kind: "folder", id: folder.id } }),
              })
                .attr("aria-haspopup", "menu")
                .attr("aria-expanded", menuOpen ? "true" : "false")
                .on(
                  "keydown",
                  (payload) =>
                    !menuOpen && payload.key === "ArrowDown"
                      ? SidebarMessage.ToggledMenu({ target: { kind: "folder", id: folder.id } })
                      : undefined,
                  { preventDefault: true },
                ),
              menuOpen &&
                popoverSurface(h, {
                  role: "menu",
                  label: `Actions for ${folder.name}`,
                  className: "origin-top-right absolute right-1 top-full mt-1 z-40 w-40 p-1",
                })
                  .onMount(MountMenuFocus({}))
                  .on("keydown", (payload) =>
                    payload.key === "Tab" ? SidebarMessage.ToggledMenu({ target: null }) : undefined,
                  )
                  .children(
                    menuRow(h, {
                      label: "Rename",
                      icon: "edit",
                      onClick: () =>
                        SidebarMessage.StartedRename({
                          target: { kind: "folder", id: folder.id },
                          currentName: folder.name,
                        }),
                    }),
                    menuRow(h, {
                      label: "New page",
                      icon: "plus",
                      onClick: () => SidebarMessage.ClickedCreatePage({ folderId: folder.id }),
                    }),
                    menuRow(h, {
                      label: "Delete folder",
                      icon: "trash",
                      destructive: true,
                      onClick: () => SidebarMessage.ClickedDeleteFolder({ folderId: folder.id }),
                    }),
                  ),
            ),
      h.div
        .attr("data-folder-content", "true")
        .attr("data-open", folder.isOpen ? "true" : "false")
        .attr("aria-hidden", folder.isOpen ? "false" : "true")
        .attr("inert", folder.isOpen ? undefined : "")
        .class("typespace-collapse")
        .children(
          h.div
            .attr("data-menu-open", hasOpenPageMenu ? "true" : "false")
            .class("typespace-collapse-inner")
            .children(
              pageRows.length > 0
                ? h.ul
                    .attr("role", "list")
                    .class("list-none m-0 pl-3 pr-0.5 pb-1 pt-0.5 space-y-0.5")
                    .children(...pageRows.map((row, idx) => h.li.key(folderPages[idx]!.id).children(row)))
                : h.div
                    .class("pl-5 pr-2 py-1 text-[11px] text-[var(--ed-ink-muted)]")
                    .children("Empty folder"),
            ),
        ),
    )
}
