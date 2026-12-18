import { Effect, Match, Option, Schema, Stream } from "effect"

import { Command, Subscription, UiSchema, type View } from "effect/ui"

import { Html, HtmlSubscription } from "effect/ui/html"

import {
  Folder,
  FolderId,
  Page,
  PageId,
  Theme,
  WorkspaceView,
  displayPageTitle,
} from "../../../../shared/domain/document.ts"

import { exportPageToMarkdown } from "../../../../shared/domain/export.ts"

import {
  type SidebarTreeEntry,
  canMoveFolderInto,
  flattenSidebarTree,
} from "../../../../shared/domain/filesystem.ts"

import { FOLDER_DRAG_MIME, PAGE_DRAG_MIME, decodeDraggedItem } from "../../drag-drop.ts"
import { MountAutoFocus } from "../../mount/a11y-mount.ts"
import { uiButton } from "../../primitives/button.ts"
import { iconButton } from "../../primitives/icon-button.ts"
import { renderIcon } from "../../primitives/icons.ts"
import { menuPopover, menuRow, menuSectionLabel } from "../../primitives/popover.ts"

const DropPosition = Schema.Literals(["before", "after"])

type DropPosition = typeof DropPosition.Type

const SidebarTarget = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("folder"), id: FolderId }),
  Schema.Struct({ kind: Schema.Literal("page"), id: PageId }),
])

type SidebarTarget = typeof SidebarTarget.Type

const DragTarget = UiSchema.TaggedEnum({
  Page: { pageId: PageId, position: DropPosition },
  FolderDrop: { folderId: FolderId },
  FolderSlot: { folderId: FolderId, position: DropPosition },
  Root: {},
})

const isSameDragTarget = Schema.toEquivalence(Schema.NullOr(DragTarget))

type FolderDropZone = "before" | "inside" | "after"

const SidebarProps = Schema.Struct({
  theme: Theme,
  folders: Schema.Array(Folder),
  pages: Schema.Array(Page),
  activeView: WorkspaceView,
  dismissMenus: Schema.optionalKey(Schema.Boolean),
})

const CopyFeedback = Schema.Struct({
  pageId: PageId,
  status: Schema.Literals(["copied", "failed"]),
})

const SidebarModel = Schema.Struct({
  openMenu: Schema.NullOr(SidebarTarget),
  renaming: Schema.NullOr(SidebarTarget),
  renameDraft: Schema.String,
  dragging: Schema.NullOr(SidebarTarget),
  dragOverTarget: Schema.NullOr(DragTarget),
  copyFeedback: Schema.NullOr(CopyFeedback),
})

export const SidebarEvents = UiSchema.TaggedEnum({
  SelectedPage: { pageId: PageId },
  SelectedDirectory: { folderId: Schema.NullOr(FolderId) },
  ToggledFolder: { folderId: FolderId },
  CreatedFolder: {
    id: FolderId,
    name: Schema.NonEmptyString,
    parentId: Schema.NullOr(FolderId),
  },
  CreatedPage: { folderId: Schema.NullOr(FolderId) },
  RenamedFolder: { folderId: FolderId, name: Schema.NonEmptyString },
  RenamedPage: { pageId: PageId, title: Schema.String },
  DuplicatedPage: { pageId: PageId },
  DeletedPage: { pageId: PageId },
  DeletedFolder: { folderId: FolderId },
  MovedPageToFolder: { pageId: PageId, folderId: Schema.NullOr(FolderId) },
  MovedFolderToParent: { folderId: FolderId, parentId: Schema.NullOr(FolderId) },
  ReorderedPage: { pageId: PageId, targetPageId: PageId, position: DropPosition },
  ReorderedFolder: { folderId: FolderId, targetFolderId: FolderId, position: DropPosition },
  OpenedSearch: {},
  ToggledTheme: {},
})

export const SidebarMessage = UiSchema.TaggedEnum({
  DispatchedEvent: { event: SidebarEvents },
  ClickedCreateFolder: { parentId: Schema.NullOr(FolderId) },
  ToggledMenu: { target: Schema.NullOr(SidebarTarget) },
  StartedRename: { target: SidebarTarget, currentName: Schema.String },
  ChangedRenameDraft: { value: Schema.String },
  CommittedRename: {},
  CanceledRename: {},
  ClickedCopyMarkdown: { pageId: PageId, content: Schema.String },
  CompletedCopy: { pageId: PageId },
  FailedCopy: { pageId: PageId },
  ResetCopied: {},
  StartedDrag: { target: SidebarTarget },
  EndedDrag: {},
  ChangedDragTarget: { target: DragTarget },
  ClearedDragTarget: { target: DragTarget },
  PressedEscape: {},
})

const decodeNonEmptyName = Schema.decodeUnknownOption(Schema.NonEmptyString)

const TREE_INDENT_STEP_PX = 14

const dispatchEvent = (event: typeof SidebarEvents.Type) =>
  SidebarMessage.DispatchedEvent({ event })

export const CopyPageMarkdown = Command.make(
  "Typespace.Sidebar.CopyPageMarkdown",
  { args: { pageId: PageId, content: Schema.String }, mode: "switch" },
  (args) =>
    Effect.tryPromise(() => navigator.clipboard.writeText(args.content)).pipe(
      Effect.match({
        onSuccess: () => SidebarMessage.CompletedCopy({ pageId: args.pageId }),
        onFailure: () => SidebarMessage.FailedCopy({ pageId: args.pageId }),
      }),
    ),
)

export const ScheduleResetCopied = Command.make(
  "Typespace.Sidebar.ScheduleResetCopied",
  { mode: "switch" },
  () => Effect.sleep("1800 millis").pipe(Effect.as(SidebarMessage.ResetCopied())),
)

export const Sidebar = Html.component({
  name: "TypespaceSidebar",
  props: SidebarProps,
  model: SidebarModel,
  message: SidebarMessage,
  events: SidebarEvents,
}).make({
  subscriptions: (ctx) => {
    const entries = flattenSidebarTree(ctx.props.folders, ctx.props.pages)
    const activeOpenMenu = resolveActiveOpenMenu(ctx.props.dismissMenus, ctx.model.openMenu, entries)

    const resetMenuSub =
      ctx.model.openMenu !== null &&
      activeOpenMenu === null &&
      Subscription.make(
        "Typespace.Sidebar.ResetMenu",
        [ctx.props.dismissMenus === true, ctx.model.openMenu.kind, ctx.model.openMenu.id],
        () => Stream.make(SidebarMessage.ToggledMenu({ target: null })),
      )

    const escapeSub =
      (activeOpenMenu !== null || ctx.model.renaming !== null) &&
      HtmlSubscription.onDocument("keydown", (payload) => {
        if (payload.composing) return undefined

        if (payload.key === "Escape") return SidebarMessage.PressedEscape()

        return undefined
      })

    return [resetMenuSub, escapeSub]
  },
  init: () => ({
    openMenu: null,
    renaming: null,
    renameDraft: "",
    dragging: null,
    dragOverTarget: null,
    copyFeedback: null,
  }),
  update: {
    DispatchedEvent: ($, payload) => {
      const reset = $.evolve({ openMenu: null, dragging: null, dragOverTarget: null })

      if (!isValidSidebarEvent($.props.folders, $.props.pages, payload.event)) return reset

      return reset.emit(payload.event)
    },
    ClickedCreateFolder: ($, payload) => {
      const folderId = FolderId.make(`fld-${crypto.randomUUID()}`)
      const name = nextDefaultFolderName($.props.folders)

      return $.evolve({
        openMenu: null,
        renaming: { kind: "folder", id: folderId },
        renameDraft: name,
      }).emit(
        SidebarEvents.CreatedFolder({
          id: folderId,
          name,
          parentId: payload.parentId,
        }),
      )
    },
    ToggledMenu: ($, payload) => $.evolve({ openMenu: payload.target }),
    StartedRename: ($, payload) =>
      $.evolve({
        openMenu: null,
        renaming: payload.target,
        renameDraft: payload.currentName,
      }),
    ChangedRenameDraft: ($, payload) => $.evolve({ renameDraft: payload.value }),
    CommittedRename: ($) => {
      const target = $.model.renaming

      if (target === null) return $.model

      const nextModel = { ...$.model, renaming: null, renameDraft: "" }
      const trimmed = $.model.renameDraft.trim()

      if (target.kind === "folder") {
        const validName = decodeNonEmptyName(trimmed)

        if (Option.isNone(validName)) return nextModel

        return $.set(nextModel).emit(
          SidebarEvents.RenamedFolder({ folderId: target.id, name: validName.value }),
        )
      }

      if (trimmed.length === 0) return nextModel

      return $.set(nextModel).emit(
        SidebarEvents.RenamedPage({
          pageId: target.id,
          title: trimmed,
        }),
      )
    },
    CanceledRename: ($) => $.evolve({ renaming: null, renameDraft: "" }),
    ClickedCopyMarkdown: ($, payload) =>
      $.run(CopyPageMarkdown.make({ pageId: payload.pageId, content: payload.content })),
    CompletedCopy: ($, payload) =>
      $.evolve({ copyFeedback: { pageId: payload.pageId, status: "copied" } }).run(
        ScheduleResetCopied.make(),
      ),
    FailedCopy: ($, payload) =>
      $.evolve({ copyFeedback: { pageId: payload.pageId, status: "failed" } }).run(
        ScheduleResetCopied.make(),
      ),
    ResetCopied: ($) => $.evolve({ copyFeedback: null }),
    StartedDrag: ($, payload) => $.evolve({ openMenu: null, dragging: payload.target }),
    EndedDrag: ($) => $.evolve({ dragging: null, dragOverTarget: null }),
    ChangedDragTarget: ($, payload) =>
      isSameDragTarget($.model.dragOverTarget, payload.target)
        ? $.model
        : $.evolve({ dragOverTarget: payload.target }),
    ClearedDragTarget: ($, payload) =>
      isSameDragTarget($.model.dragOverTarget, payload.target)
        ? $.evolve({ dragOverTarget: null })
        : $.model,
    PressedEscape: ($) => {
      if ($.model.renaming !== null) return $.evolve({ renaming: null, renameDraft: "" })

      if ($.model.openMenu !== null) return $.evolve({ openMenu: null })

      return $.model
    },
  },
  view: (h, model) => {
    const entries = flattenSidebarTree(h.props.folders, h.props.pages)
    const activeOpenMenu = resolveActiveOpenMenu(h.props.dismissMenus, model.openMenu, entries)

    return renderSidebarView(
      {
        h,
        props: h.props,
        model,
        openMenu: activeOpenMenu,
      },
      entries,
    )
  },
})

interface SidebarRenderContext {
  readonly h: Html.H<typeof SidebarMessage.Type>
  readonly props: typeof SidebarProps.Type
  readonly model: typeof SidebarModel.Type
  readonly openMenu: SidebarTarget | null
}

function nextDefaultFolderName(folders: ReadonlyArray<Folder>) {
  const existing = new Set(folders.map((folder) => folder.name.trim().toLowerCase()))

  const candidate = Array.from({ length: folders.length + 1 }, (_, index) => index + 1).find(
    (num) => !existing.has(`folder ${num}`),
  )

  return Schema.NonEmptyString.make(`Folder ${candidate ?? folders.length + 1}`)
}

function resolveActiveOpenMenu(
  dismissMenus: boolean | undefined,
  openMenu: SidebarTarget | null,
  entries: ReadonlyArray<SidebarTreeEntry>,
): SidebarTarget | null {
  if (dismissMenus || openMenu === null) return null

  const exists = entries.some((entry) =>
    openMenu.kind === "folder"
      ? entry.kind === "folder" && entry.folder.id === openMenu.id
      : entry.kind === "file" && entry.page.id === openMenu.id,
  )

  return exists ? openMenu : null
}

function isValidSidebarEvent(
  folders: ReadonlyArray<Folder>,
  pages: ReadonlyArray<Page>,
  event: typeof SidebarEvents.Type,
): boolean {
  return SidebarEvents.matchOrElse(
    event,
    {
      MovedPageToFolder: (ev) => {
        const page = pages.find((item) => item.id === ev.pageId)

        return page !== undefined && page.folderId !== ev.folderId
      },
      MovedFolderToParent: (ev) => {
        const folder = folders.find((item) => item.id === ev.folderId)

        return (
          folder !== undefined &&
          folder.parentId !== ev.parentId &&
          canMoveFolderInto(folders, ev.folderId, ev.parentId)
        )
      },
      ReorderedPage: (ev) => ev.pageId !== ev.targetPageId,
      ReorderedFolder: (ev) => {
        if (ev.folderId === ev.targetFolderId) return false

        const target = folders.find((folder) => folder.id === ev.targetFolderId)

        return target !== undefined && canMoveFolderInto(folders, ev.folderId, target.parentId)
      },
    },
    () => true,
  )
}

function renderSidebarView(
  ctx: SidebarRenderContext,
  entries: ReadonlyArray<SidebarTreeEntry>,
) {
  const h = ctx.h
  const listIsTall = entries.length >= 8
  const isRootDragOver = DragTarget.is("Root")(ctx.model.dragOverTarget)

  const isRootDirectoryActive =
    WorkspaceView.guards.Directory(ctx.props.activeView) && ctx.props.activeView.folderId === null

  const copyAnnouncement =
    ctx.model.copyFeedback === null
      ? ""
      : ctx.model.copyFeedback.status === "copied"
        ? "Copied Markdown to clipboard"
        : "Could not copy Markdown to clipboard"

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
          "flex-1 min-h-0 flex flex-col overflow-y-auto overflow-x-visible typespace-scroll space-y-1 px-1.5 py-1 -mx-1.5 rounded-lg",
        )
        .children(
          renderWorkspaceRootRow(h, isRootDirectoryActive, isRootDragOver),
          h.ul
            .key("sidebar-tree")
            .attr("role", "list")
            .class("list-none m-0 p-0 space-y-0.5")
            .children(
              ...entries.map((entry, idx) =>
                renderTreeEntry(ctx, entry, listIsTall && idx >= entries.length - 3),
              ),
            ),
          attachRootDropTarget(
            h.div
              .key("sidebar-root-drop-zone")
              .attr("data-testid", "sidebar-root-drop-zone")
              .attr("aria-hidden", "true")
              .class(
                "flex-1 min-h-10 rounded-md transition-colors",
                isRootDragOver &&
                  "bg-[var(--ed-accent-soft)]/50 ring-1 ring-inset ring-[var(--ed-accent)]/60",
              ),
          ),
        ),
      renderSidebarFooter(h, ctx.props.theme),
      h.div
        .attr("role", "status")
        .attr("aria-live", "polite")
        .attr("aria-atomic", "true")
        .class("sr-only")
        .children(copyAnnouncement),
      ctx.openMenu !== null &&
        h.div
          .key("sidebar-menu-backdrop")
          .attr("data-testid", "sidebar-menu-backdrop")
          .attr("aria-hidden", "true")
          .class("fixed inset-0 z-40")
          .on("click", () => SidebarMessage.ToggledMenu({ target: null })),
    )
}

function attachRootDropTarget<Node, Tag extends Html.ContainerTag>(
  el: Html.Element<typeof SidebarMessage.Type, never, Html.Events, Node, Tag>,
) {
  return el
    .dropTarget({ accepts: [PAGE_DRAG_MIME, FOLDER_DRAG_MIME], dropEffect: "move" })
    .on("dragenter", () => SidebarMessage.ChangedDragTarget({ target: DragTarget.Root() }))
    .on("dragleave", () => SidebarMessage.ClearedDragTarget({ target: DragTarget.Root() }))
    .on("drop", (payload) => handleRootDrop(payload.data))
}

function handleRootDrop(
  data: Readonly<Record<string, string>>,
): typeof SidebarMessage.Type {
  const dragged = decodeDraggedItem(data)

  if (dragged === null) return SidebarMessage.EndedDrag()

  if (dragged.kind === "folder") {
    return dispatchEvent(
      SidebarEvents.MovedFolderToParent({ folderId: dragged.id, parentId: null }),
    )
  }

  return dispatchEvent(SidebarEvents.MovedPageToFolder({ pageId: dragged.id, folderId: null }))
}

function renderWorkspaceRootRow(
  h: Html.H<typeof SidebarMessage.Type>,
  active: boolean,
  isDragOver: boolean,
) {
  return attachRootDropTarget(
    h.div
      .key("workspace-root")
      .class(
        "rounded-md transition-colors",
        isDragOver
          ? "bg-[var(--ed-accent-soft)] ring-1 ring-inset ring-[var(--ed-accent)]"
          : active
            ? "bg-[var(--ed-elevated)] border border-[var(--ed-border)]"
            : "border border-transparent hover:bg-[var(--ed-subtle-hover)]",
      ),
  ).children(
    h.button
      .attr("type", "button")
      .attr("aria-current", active ? "page" : undefined)
      .class(
        "w-full flex items-center gap-2 px-2 py-1.5 text-left text-xs cursor-pointer",
        active ? "font-medium text-[var(--ed-ink)]" : "font-medium text-[var(--ed-ink-2)]",
      )
      .on("click", () => dispatchEvent(SidebarEvents.SelectedDirectory({ folderId: null })))
      .children(
        h.span
          .class(
            active ? "text-[var(--ed-ink)] shrink-0" : "text-[var(--ed-ink-muted)] shrink-0",
          )
          .children(renderIcon(h, active ? "folderOpen" : "folder", { size: 13 })),
        h.span.class("truncate").children("Workspace"),
      ),
  )
}

function renderTreeEntry(
  ctx: SidebarRenderContext,
  entry: SidebarTreeEntry,
  openUpward: boolean,
) {
  if (entry.kind === "folder") {
    return ctx.h.li
      .key(`folder-${entry.folder.id}`)
      .class("relative")
      .children(
        ...renderDepthGuides(ctx.h, entry.depth),
        renderFolderRow(ctx, entry.folder, entry.depth, entry.hasChildren, openUpward),
      )
  }

  const siblings = ctx.props.pages.filter((page) => page.folderId === entry.page.folderId)

  return ctx.h.li
    .key(`page-${entry.page.id}`)
    .class("relative")
    .children(
      ...renderDepthGuides(ctx.h, entry.depth),
      renderPageRow(ctx, entry.page, entry.depth, siblings, openUpward),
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
          h.span
            .class("text-xs font-semibold tracking-tight text-[var(--ed-ink)] truncate")
            .children("Typespace"),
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
            onClick: () => dispatchEvent(SidebarEvents.CreatedPage({ folderId: null })),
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
    onClick: () => dispatchEvent(SidebarEvents.OpenedSearch()),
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
        onClick: () => dispatchEvent(SidebarEvents.ToggledTheme()),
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

function renderRenameWrapper(
  ctx: SidebarRenderContext,
  key: string,
  ariaLabel: string,
  indentStyle: Html.Style,
  placeholder?: string,
) {
  return ctx.h.div
    .key(key)
    .class("py-0.5 pr-1")
    .style(indentStyle)
    .children(
      ctx.h.input
        .attr("type", "text")
        .attr("aria-label", ariaLabel)
        .attr("placeholder", placeholder)
        .class(
          "w-full h-7 px-2 rounded-md border border-[var(--ed-accent)] bg-[var(--ed-elevated)] text-xs text-[var(--ed-ink)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ed-accent)]/35",
        )
        .onMount(MountAutoFocus({ selectText: true }))
        .value(ctx.model.renameDraft)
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
        .on("blur", () => SidebarMessage.CommittedRename()),
    )
}

function renderItemContextMenu(
  h: Html.H<typeof SidebarMessage.Type>,
  options: {
    readonly label: string
    readonly openUpward: boolean
    readonly actions: ReadonlyArray<View.Input<typeof SidebarMessage.Type>>
    readonly moveTo: {
      readonly groupLabel: string
      readonly currentFolderId: FolderId | null
      readonly targets: ReadonlyArray<Folder>
      readonly keyPrefix: string
      readonly onSelect: (folderId: FolderId | null) => typeof SidebarMessage.Type
    } | null
    readonly onDelete: () => typeof SidebarMessage.Type
  },
) {
  const moveTo = options.moveTo

  return menuPopover(h, {
    label: options.label,
    className: options.openUpward
      ? "absolute right-1 z-50 w-44 p-1 origin-bottom-right bottom-full mb-1"
      : "absolute right-1 z-50 w-44 p-1 origin-top-right top-full mt-1",
    onClose: () => SidebarMessage.ToggledMenu({ target: null }),
  }).children(
    ...options.actions,
    moveTo !== null &&
      h.div
        .attr("role", "group")
        .attr("aria-label", moveTo.groupLabel)
        .class("mt-1 pt-1 border-t border-[var(--ed-border)] space-y-0.5")
        .children(
          menuSectionLabel(h, "Move to", "px-2 py-0.5"),
          h.div
            .class("max-h-28 overflow-y-auto typespace-scroll space-y-0.5")
            .children(
              menuRow(h, {
                label: "Workspace (Root)",
                role: "menuitemradio",
                checked: moveTo.currentFolderId === null,
                compact: true,
                onClick: () => moveTo.onSelect(null),
              }).key(`${moveTo.keyPrefix}root`),
              ...moveTo.targets.map((targetFolder) =>
                menuRow(h, {
                  label: targetFolder.name,
                  icon: "folder",
                  iconOptions: { size: 12 },
                  role: "menuitemradio",
                  checked: moveTo.currentFolderId === targetFolder.id,
                  compact: true,
                  onClick: () => moveTo.onSelect(targetFolder.id),
                }).key(`${moveTo.keyPrefix}${targetFolder.id}`),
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
          onClick: options.onDelete,
        }),
      ),
  )
}

function renderPageRow(
  ctx: SidebarRenderContext,
  page: Page,
  depth: number,
  siblings: ReadonlyArray<Page>,
  openUpward: boolean,
) {
  const h = ctx.h
  const displayTitle = displayPageTitle(page.title)
  const active = WorkspaceView.guards.File(ctx.props.activeView) && ctx.props.activeView.pageId === page.id
  const menuOpen = isTarget(ctx.openMenu, "page", page.id)

  const copyStatus =
    ctx.model.copyFeedback !== null && ctx.model.copyFeedback.pageId === page.id
      ? ctx.model.copyFeedback.status
      : null

  const isDraggingSelf = isTarget(ctx.model.dragging, "page", page.id)

  const dropPosition =
    DragTarget.is("Page")(ctx.model.dragOverTarget) && ctx.model.dragOverTarget.pageId === page.id
      ? ctx.model.dragOverTarget.position
      : null

  const siblingIndex = siblings.findIndex((item) => item.id === page.id)
  const prevSibling = siblingIndex > 0 ? siblings[siblingIndex - 1] : undefined
  const nextSibling = siblingIndex >= 0 ? siblings[siblingIndex + 1] : undefined
  const indentStyle = { paddingLeft: `${depth * TREE_INDENT_STEP_PX + 4}px` }

  if (isTarget(ctx.model.renaming, "page", page.id)) {
    return renderRenameWrapper(ctx, page.id, `Rename ${displayTitle}`, indentStyle, "Untitled")
  }

  const baseRow = h.div
    .key(page.id)
    .style(indentStyle)
    .class(
      "group relative flex items-center gap-1 rounded-md transition-colors",
      active
        ? "bg-[var(--ed-elevated)] border border-[var(--ed-border)]"
        : "border border-transparent hover:bg-[var(--ed-subtle-hover)]",
      isDraggingSelf && "opacity-50",
    )
    .draggable({ [PAGE_DRAG_MIME]: page.id }, { effectAllowed: "move" })
    .on("dragstart", () => SidebarMessage.StartedDrag({ target: { kind: "page", id: page.id } }))
    .on("dragend", () => SidebarMessage.EndedDrag())

  const row = isDraggingSelf
    ? baseRow
    : baseRow
        .dropTarget({ accepts: [PAGE_DRAG_MIME], dropEffect: "move" })
        .on("dragover", (payload) =>
          SidebarMessage.ChangedDragTarget({
            target: DragTarget.Page({
              pageId: page.id,
              position: computeDropPosition(payload.y, payload.height),
            }),
          }),
        )
        .on("dragleave", () => {
          if (dropPosition === null) return undefined

          return SidebarMessage.ClearedDragTarget({
            target: DragTarget.Page({ pageId: page.id, position: dropPosition }),
          })
        })
        .on("drop", (payload) => {
          const dragged = decodeDraggedItem(payload.data)

          if (dragged === null || dragged.kind !== "page") return SidebarMessage.EndedDrag()

          return dispatchEvent(
            SidebarEvents.ReorderedPage({
              pageId: dragged.id,
              targetPageId: page.id,
              position: computeDropPosition(payload.y, payload.height),
            }),
          )
        })

  const copyLabel = Match.value(copyStatus).pipe(
    Match.when("copied", () => "Copied"),
    Match.when("failed", () => "Copy failed"),
    Match.when(null, () => "Copy Markdown"),
    Match.exhaustive,
  )

  return row.children(
    dropPosition !== null && renderDropIndicatorLine(h, dropPosition),
    h.button
      .attr("type", "button")
      .attr("aria-current", active ? "page" : undefined)
      .class(
        "flex-1 min-w-0 flex items-center gap-2 px-1.5 py-1.5 text-left text-xs cursor-pointer",
        active ? "font-medium text-[var(--ed-ink)]" : "text-[var(--ed-ink-2)]",
      )
      .on("click", () => dispatchEvent(SidebarEvents.SelectedPage({ pageId: page.id })))
      .children(
        h.span.class("text-[var(--ed-ink-muted)] shrink-0").children(renderIcon(h, "file")),
        h.span.class("truncate").children(displayTitle),
      ),
    renderMoreMenuTrigger(h, {
      target: { kind: "page", id: page.id },
      label: `Page actions for ${displayTitle}`,
      menuOpen,
      dimWhenIdle: active,
    }),
    menuOpen &&
      renderItemContextMenu(h, {
        label: `Actions for ${displayTitle}`,
        openUpward,
        actions: [
          prevSibling !== undefined &&
            menuRow(h, {
              label: "Move up",
              icon: "arrowUp",
              onClick: () =>
                dispatchEvent(
                  SidebarEvents.ReorderedPage({
                    pageId: page.id,
                    targetPageId: prevSibling.id,
                    position: "before",
                  }),
                ),
            }),
          nextSibling !== undefined &&
            menuRow(h, {
              label: "Move down",
              icon: "arrowDown",
              onClick: () =>
                dispatchEvent(
                  SidebarEvents.ReorderedPage({
                    pageId: page.id,
                    targetPageId: nextSibling.id,
                    position: "after",
                  }),
                ),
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
            label: copyLabel,
            icon: copyStatus === "copied" ? "check" : "copy",
            onClick: () =>
              SidebarMessage.ClickedCopyMarkdown({
                pageId: page.id,
                content: exportPageToMarkdown(page),
              }),
          }),
          menuRow(h, {
            label: "Duplicate",
            icon: "duplicate",
            onClick: () => dispatchEvent(SidebarEvents.DuplicatedPage({ pageId: page.id })),
          }),
        ],
        moveTo:
          ctx.props.folders.length > 0
            ? {
                groupLabel: "Move to folder",
                currentFolderId: page.folderId,
                targets: ctx.props.folders,
                keyPrefix: "move-",
                onSelect: (folderId) =>
                  folderId === page.folderId
                    ? SidebarMessage.ToggledMenu({ target: null })
                    : dispatchEvent(SidebarEvents.MovedPageToFolder({ pageId: page.id, folderId })),
              }
            : null,
        onDelete: () => dispatchEvent(SidebarEvents.DeletedPage({ pageId: page.id })),
      }),
  )
}

function renderFolderRow(
  ctx: SidebarRenderContext,
  folder: Folder,
  depth: number,
  hasChildren: boolean,
  openUpward: boolean,
) {
  const h = ctx.h
  const allFolders = ctx.props.folders

  const active =
    WorkspaceView.guards.Directory(ctx.props.activeView) &&
    ctx.props.activeView.folderId === folder.id

  const menuOpen = isTarget(ctx.openMenu, "folder", folder.id)
  const isDraggingSelf = isTarget(ctx.model.dragging, "folder", folder.id)

  const isDragOverFolder =
    DragTarget.is("FolderDrop")(ctx.model.dragOverTarget) &&
    ctx.model.dragOverTarget.folderId === folder.id

  const folderSlotPosition =
    DragTarget.is("FolderSlot")(ctx.model.dragOverTarget) &&
    ctx.model.dragOverTarget.folderId === folder.id
      ? ctx.model.dragOverTarget.position
      : null

  const validMoveTargets = allFolders.filter((candidate) =>
    canMoveFolderInto(allFolders, folder.id, candidate.id),
  )

  const folderSiblings = allFolders.filter((candidate) => candidate.parentId === folder.parentId)
  const siblingIndex = folderSiblings.findIndex((item) => item.id === folder.id)
  const prevSibling = siblingIndex > 0 ? folderSiblings[siblingIndex - 1] : undefined
  const nextSibling = siblingIndex >= 0 ? folderSiblings[siblingIndex + 1] : undefined

  const indentStyle = { paddingLeft: `${depth * TREE_INDENT_STEP_PX + 2}px` }

  if (isTarget(ctx.model.renaming, "folder", folder.id)) {
    return renderRenameWrapper(ctx, folder.id, `Rename ${folder.name}`, indentStyle)
  }

  const draggingFolderId = ctx.model.dragging?.kind === "folder" ? ctx.model.dragging.id : null

  const canDropFolderInside =
    draggingFolderId === null || canMoveFolderInto(allFolders, draggingFolderId, folder.id)

  const canDropFolderSlot =
    draggingFolderId === null ||
    (draggingFolderId !== folder.id &&
      canMoveFolderInto(allFolders, draggingFolderId, folder.parentId))

  const acceptsFolderDrop = !isDraggingSelf && (canDropFolderInside || canDropFolderSlot)

  const baseInnerRow = h.div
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
    .draggable({ [FOLDER_DRAG_MIME]: folder.id }, { effectAllowed: "move" })
    .on("dragstart", () =>
      SidebarMessage.StartedDrag({ target: { kind: "folder", id: folder.id } }),
    )
    .on("dragend", () => SidebarMessage.EndedDrag())

  const innerRow = acceptsFolderDrop
    ? baseInnerRow
        .dropTarget({ accepts: [FOLDER_DRAG_MIME], dropEffect: "move" })
        .on("dragover", (payload) => {
          const zone = computeFolderDropZone(payload.y, payload.height)

          if (zone === "inside") {
            if (!canDropFolderInside) return undefined

            return SidebarMessage.ChangedDragTarget({
              target: DragTarget.FolderDrop({ folderId: folder.id }),
            })
          }

          if (!canDropFolderSlot) return undefined

          return SidebarMessage.ChangedDragTarget({
            target: DragTarget.FolderSlot({ folderId: folder.id, position: zone }),
          })
        })
        .on("dragleave", () => {
          if (folderSlotPosition !== null) {
            return SidebarMessage.ClearedDragTarget({
              target: DragTarget.FolderSlot({ folderId: folder.id, position: folderSlotPosition }),
            })
          }

          if (isDragOverFolder) {
            return SidebarMessage.ClearedDragTarget({
              target: DragTarget.FolderDrop({ folderId: folder.id }),
            })
          }

          return undefined
        })
        .on("drop", (payload) => {
          const dragged = decodeDraggedItem(payload.data)

          if (dragged === null || dragged.kind !== "folder") return SidebarMessage.EndedDrag()

          const zone = computeFolderDropZone(payload.y, payload.height)

          if (zone === "inside") {
            return dispatchEvent(
              SidebarEvents.MovedFolderToParent({ folderId: dragged.id, parentId: folder.id }),
            )
          }

          return dispatchEvent(
            SidebarEvents.ReorderedFolder({
              folderId: dragged.id,
              targetFolderId: folder.id,
              position: zone,
            }),
          )
        })
    : baseInnerRow

  return h.div
    .key(folder.id)
    .dropTarget({ accepts: [PAGE_DRAG_MIME], dropEffect: "move" })
    .on("dragenter", () =>
      SidebarMessage.ChangedDragTarget({ target: DragTarget.FolderDrop({ folderId: folder.id }) }),
    )
    .on("dragleave", () =>
      SidebarMessage.ClearedDragTarget({ target: DragTarget.FolderDrop({ folderId: folder.id }) }),
    )
    .on("drop", (payload) => {
      const dragged = decodeDraggedItem(payload.data)

      if (dragged === null || dragged.kind !== "page") return SidebarMessage.EndedDrag()

      return dispatchEvent(
        SidebarEvents.MovedPageToFolder({ pageId: dragged.id, folderId: folder.id }),
      )
    })
    .children(
      innerRow.children(
        folderSlotPosition !== null && renderDropIndicatorLine(h, folderSlotPosition),
        h.button
          .attr("type", "button")
          .attr("aria-label", folder.isOpen ? `Collapse ${folder.name}` : `Expand ${folder.name}`)
          .attr("aria-expanded", folder.isOpen ? "true" : "false")
          .class(
            "w-5 h-5 inline-flex items-center justify-center rounded hover:bg-[var(--ed-subtle-hover)] shrink-0 cursor-pointer transition-colors",
            hasChildren ? "text-[var(--ed-ink-muted)]" : "text-[var(--ed-ink-muted)]/50",
          )
          .on("click", () => dispatchEvent(SidebarEvents.ToggledFolder({ folderId: folder.id })))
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
          .on("click", () => dispatchEvent(SidebarEvents.SelectedDirectory({ folderId: folder.id })))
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
          renderItemContextMenu(h, {
            label: `Actions for ${folder.name}`,
            openUpward,
            actions: [
              prevSibling !== undefined &&
                menuRow(h, {
                  label: "Move up",
                  icon: "arrowUp",
                  onClick: () =>
                    dispatchEvent(
                      SidebarEvents.ReorderedFolder({
                        folderId: folder.id,
                        targetFolderId: prevSibling.id,
                        position: "before",
                      }),
                    ),
                }),
              nextSibling !== undefined &&
                menuRow(h, {
                  label: "Move down",
                  icon: "arrowDown",
                  onClick: () =>
                    dispatchEvent(
                      SidebarEvents.ReorderedFolder({
                        folderId: folder.id,
                        targetFolderId: nextSibling.id,
                        position: "after",
                      }),
                    ),
                }),
              menuRow(h, {
                label: "New note",
                icon: "plus",
                onClick: () => dispatchEvent(SidebarEvents.CreatedPage({ folderId: folder.id })),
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
            ],
            moveTo: {
              groupLabel: "Move folder to",
              currentFolderId: folder.parentId,
              targets: validMoveTargets,
              keyPrefix: "move-folder-",
              onSelect: (parentId) =>
                parentId === folder.parentId
                  ? SidebarMessage.ToggledMenu({ target: null })
                  : dispatchEvent(
                      SidebarEvents.MovedFolderToParent({ folderId: folder.id, parentId }),
                    ),
            },
            onDelete: () => dispatchEvent(SidebarEvents.DeletedFolder({ folderId: folder.id })),
          }),
      ),
    )
}
