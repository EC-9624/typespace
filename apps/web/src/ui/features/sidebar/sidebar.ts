import { Effect, Option, Schema } from "effect"

import { Command, UiSchema } from "effect/ui"

import { Html, HtmlSubscription } from "effect/ui/html"

import { FolderId, PageId } from "@typespace/shared/domain/document"

import { canMoveFolderInto } from "@typespace/shared/domain/filesystem"

import {
  DropPosition,
  SidebarMessage,
  SidebarModel,
  SidebarProps,
  dragTargetsEqual,
  renderSidebarView,
} from "./sidebar-view.ts"

export const PAGE_DRAG_MIME = "application/x-typespace-page"

export const FOLDER_DRAG_MIME = "application/x-typespace-folder"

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

const decodeNonEmptyName = Schema.decodeUnknownOption(Schema.NonEmptyString)

const SIDEBAR_DRAG_MIME = { page: PAGE_DRAG_MIME, folder: FOLDER_DRAG_MIME }

export const CopyPageMarkdown = Command.make(
  "Typespace.Sidebar.CopyPageMarkdown",
  { args: { pageId: PageId, content: Schema.String }, mode: "switch" },
  (args) =>
    Effect.tryPromise(() => navigator.clipboard.writeText(args.content)).pipe(
      Effect.match({
        onSuccess: () => SidebarMessage.CompletedCopy({ pageId: args.pageId }),
        onFailure: () => SidebarMessage.CompletedCopy({ pageId: args.pageId }),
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
    if (ctx.model.openMenu === null && ctx.model.renaming === null) return []

    return [
      HtmlSubscription.onDocument("keydown", (payload) => {
        if (payload.composing) return undefined

        if (payload.key === "Escape") return SidebarMessage.PressedEscape()

        return undefined
      }),
    ]
  },
  init: () => ({
    openMenu: null,
    renaming: null,
    renameDraft: "",
    dragging: null,
    dragOverTarget: null,
    copiedPageId: null,
  }),
  update: {
    // --- Selection, Creation & Inline Rename ---
    ClickedSelectPage: ($, payload) =>
      $.evolve({ openMenu: null }).emit(SidebarEvents.SelectedPage({ pageId: payload.pageId })),
    ClickedSelectDirectory: ($, payload) =>
      $.evolve({ openMenu: null }).emit(
        SidebarEvents.SelectedDirectory({ folderId: payload.folderId }),
      ),
    ClickedToggleFolder: ($, payload) =>
      $.emit(SidebarEvents.ToggledFolder({ folderId: payload.folderId })),
    ClickedCreateFolder: ($, payload) => {
      const folderId = FolderId.make(`fld-${crypto.randomUUID()}`)
      const name = Schema.NonEmptyString.make(`Folder ${$.props.folders.length + 1}`)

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
    ClickedCreatePage: ($, payload) =>
      $.evolve({ openMenu: null }).emit(SidebarEvents.CreatedPage({ folderId: payload.folderId })),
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

      const trimmed = $.model.renameDraft.trim()
      const nextModel = { ...$.model, renaming: null, renameDraft: "" }

      if (target.kind === "folder") {
        const validName = decodeNonEmptyName(trimmed)

        if (Option.isNone(validName)) return nextModel

        return $.set(nextModel).emit(
          SidebarEvents.RenamedFolder({ folderId: target.id, name: validName.value }),
        )
      }

      return $.set(nextModel).emit(
        SidebarEvents.RenamedPage({
          pageId: target.id,
          title: trimmed.length > 0 ? trimmed : "Untitled",
        }),
      )
    },
    CanceledRename: ($) => $.evolve({ renaming: null, renameDraft: "" }),

    // --- Context-Menu Mutations ---
    ClickedCopyMarkdown: ($, payload) =>
      $.run(CopyPageMarkdown.make({ pageId: payload.pageId, content: payload.content })),
    CompletedCopy: ($, payload) =>
      $.evolve({ copiedPageId: payload.pageId }).run(ScheduleResetCopied.make()),
    ResetCopied: ($) => $.evolve({ copiedPageId: null }),
    ClickedDuplicatePage: ($, payload) =>
      $.evolve({ openMenu: null }).emit(SidebarEvents.DuplicatedPage({ pageId: payload.pageId })),
    ClickedMovePageToFolder: ($, payload) =>
      $.evolve({ openMenu: null }).emit(
        SidebarEvents.MovedPageToFolder({ pageId: payload.pageId, folderId: payload.folderId }),
      ),
    ClickedMoveFolderToParent: ($, payload) => {
      const closed = $.evolve({ openMenu: null })

      if (!canMoveFolderInto($.props.folders, payload.folderId, payload.parentId)) {
        return closed
      }

      return closed.emit(
        SidebarEvents.MovedFolderToParent({
          folderId: payload.folderId,
          parentId: payload.parentId,
        }),
      )
    },
    ClickedDeletePage: ($, payload) =>
      $.evolve({ openMenu: null }).emit(SidebarEvents.DeletedPage({ pageId: payload.pageId })),
    ClickedDeleteFolder: ($, payload) =>
      $.evolve({ openMenu: null }).emit(SidebarEvents.DeletedFolder({ folderId: payload.folderId })),
    ClickedReorderPage: ($, payload) => {
      if (payload.pageId === payload.targetPageId) return $.evolve({ openMenu: null })

      return $.evolve({ openMenu: null }).emit(
        SidebarEvents.ReorderedPage({
          pageId: payload.pageId,
          targetPageId: payload.targetPageId,
          position: payload.position,
        }),
      )
    },

    // --- Drag & Drop Reordering ---
    StartedDrag: ($, payload) => $.evolve({ openMenu: null, dragging: payload.target }),
    EndedDrag: ($) => $.evolve({ dragging: null, dragOverTarget: null }),
    ChangedDragTarget: ($, payload) =>
      dragTargetsEqual($.model.dragOverTarget, payload.target)
        ? $.model
        : $.evolve({ dragOverTarget: payload.target }),
    ClearedDragTarget: ($, payload) =>
      dragTargetsEqual($.model.dragOverTarget, payload.target)
        ? $.evolve({ dragOverTarget: null })
        : $.model,
    DroppedPageToFolder: ($, payload) =>
      $.evolve({ openMenu: null, dragging: null, dragOverTarget: null }).emit(
        SidebarEvents.MovedPageToFolder({ pageId: payload.pageId, folderId: payload.folderId }),
      ),
    DroppedFolderToParent: ($, payload) => {
      const reset = $.evolve({ openMenu: null, dragging: null, dragOverTarget: null })

      if (!canMoveFolderInto($.props.folders, payload.folderId, payload.parentId)) {
        return reset
      }

      return reset.emit(
        SidebarEvents.MovedFolderToParent({
          folderId: payload.folderId,
          parentId: payload.parentId,
        }),
      )
    },
    DroppedPageOnPage: ($, payload) => {
      const reset = $.evolve({ openMenu: null, dragging: null, dragOverTarget: null })

      if (payload.pageId === payload.targetPageId) return reset

      return reset.emit(
        SidebarEvents.ReorderedPage({
          pageId: payload.pageId,
          targetPageId: payload.targetPageId,
          position: payload.position,
        }),
      )
    },
    DroppedFolderOnFolder: ($, payload) => {
      const reset = $.evolve({ openMenu: null, dragging: null, dragOverTarget: null })

      if (payload.folderId === payload.targetFolderId) return reset

      const target = $.props.folders.find((folder) => folder.id === payload.targetFolderId)

      if (!target || !canMoveFolderInto($.props.folders, payload.folderId, target.parentId)) {
        return reset
      }

      return reset.emit(
        SidebarEvents.ReorderedFolder({
          folderId: payload.folderId,
          targetFolderId: payload.targetFolderId,
          position: payload.position,
        }),
      )
    },

    // --- Workspace Search, Theme & Escape ---
    ClickedOpenSearch: ($) => $.evolve({ openMenu: null }).emit(SidebarEvents.OpenedSearch()),
    ClickedToggleTheme: ($) => $.emit(SidebarEvents.ToggledTheme()),
    PressedEscape: ($) => {
      if ($.model.renaming !== null) return $.evolve({ renaming: null, renameDraft: "" })

      if ($.model.openMenu !== null) return $.evolve({ openMenu: null })

      return $.model
    },
  },
  view: (h, model) => renderSidebarView(h, h.props, model, SIDEBAR_DRAG_MIME),
})
