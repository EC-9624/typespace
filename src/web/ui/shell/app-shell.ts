import { Effect, Stream } from "effect"

import { Command, Component, Head, Subscription } from "effect/ui"

import { Html, HtmlSubscription } from "effect/ui/html"

import {
  Folder,
  Page,
  PageId,
  WorkspaceView,
  defaultEmptyDoc,
  defaultFileKind,
  directoryView,
  displayPageTitle,
  fileView,
  isSameWorkspaceView,
} from "../../../shared/domain/document.ts"

import {
  canMoveFolderInto,
  getBreadcrumbSegments,
  reparentChildrenOnFolderDelete,
} from "../../../shared/domain/filesystem.ts"

import { WorkspaceSaveOutcome } from "../../../shared/domain/workspace.ts"

import { EditorAction, EditorEvent } from "../../editor/contract.ts"

import { WorkspaceEvent, WorkspaceEventsClient } from "../../services/workspace-events.ts"

import { EditorOverlays } from "../features/editor-overlays/editor-overlays.ts"

import { SearchPalette } from "../features/search-palette/search-palette.ts"

import { Sidebar } from "../features/sidebar/sidebar.ts"

import { DispatchEditorAction } from "../mount/editor-mount.ts"

import { DirectoryView } from "../views/directory-view.ts"

import { renderAppShellView } from "./app-shell-view.ts"

import {
  AppMessage,
  AppModel,
  LoadWorkspace,
  SaveWorkspace,
  ScheduleDebouncedSave,
  ScheduleUndoDismiss,
  UndoEntry,
  UndoTarget,
  buildInitialModel,
  findActivePage,
  moveFolderToParent,
  openFolderAncestors,
  reorderFolderInList,
  reorderPageInList,
  resolveActiveView,
  snapshotOf,
  updateById,
  withPageVersion,
} from "./app-model.ts"

import { appShellShortcuts } from "./shortcuts.ts"

const CLEARED_OVERLAYS: Pick<AppModel, "bubble" | "activeLink" | "slash" | "activeBlock"> = {
  bubble: null,
  activeLink: null,
  slash: null,
  activeBlock: null,
}

const EMPTY_DOC_JSON = JSON.stringify(defaultEmptyDoc())

const workspaceEventsSubscription = Subscription.make(
  "Typespace.WorkspaceEvents",
  Stream.unwrap(
    Effect.gen(function* () {
      const eventsClient = yield* WorkspaceEventsClient

      return eventsClient.stream.pipe(
        Stream.map((event) => AppMessage.ReceivedWorkspaceEvent({ event })),
      )
    }),
  ),
)

export const AppShell = Html.component({
  name: "TypespaceAppShell",
  model: AppModel,
  message: AppMessage,
  // Child components receive `props` down and communicate up only via `onEmit` -> `AppMessage`.
  children: ($) => {
    const activePage = findActivePage($.model)

    return {
      sidebar: Component.child<typeof Sidebar, AppMessage>(Sidebar, {
        props: {
          theme: $.model.theme,
          folders: $.model.folders,
          pages: $.model.pages,
          activeView: $.model.activeView,
          dismissMenus: $.model.searchOpen,
        },
        onEmit: {
          SelectedPage: AppMessage.SelectedPage,
          SelectedDirectory: AppMessage.SelectedDirectory,
          ToggledFolder: AppMessage.ToggledFolder,
          CreatedFolder: AppMessage.CreatedFolder,
          CreatedPage: AppMessage.ClickedCreatePage,
          RenamedFolder: AppMessage.RenamedFolder,
          RenamedPage: AppMessage.RenamedPage,
          DuplicatedPage: AppMessage.DuplicatedPage,
          DeletedPage: AppMessage.DeletedPage,
          DeletedFolder: AppMessage.DeletedFolder,
          MovedPageToFolder: AppMessage.MovedPageToFolder,
          MovedFolderToParent: AppMessage.MovedFolderToParent,
          ReorderedPage: AppMessage.ReorderedPage,
          ReorderedFolder: AppMessage.ReorderedFolder,
          OpenedSearch: () => AppMessage.OpenedSearchPalette(),
          ToggledTheme: () => AppMessage.ClickedToggleTheme(),
        },
      }),
      directoryView:
        WorkspaceView.guards.Directory($.model.activeView) &&
        Component.child<typeof DirectoryView, AppMessage>(DirectoryView, {
          key: $.model.activeView.folderId ?? "root",
          props: {
            folderId: $.model.activeView.folderId,
            folders: $.model.folders,
            pages: $.model.pages,
            layout: $.model.directoryLayout,
          },
          onEmit: {
            SelectedDirectory: AppMessage.SelectedDirectory,
            SelectedPage: AppMessage.SelectedPage,
            ChangedLayout: AppMessage.ChangedDirectoryLayout,
            CreatedPage: AppMessage.ClickedCreatePage,
            CreatedFolder: AppMessage.CreatedFolder,
            MovedPageToFolder: AppMessage.MovedPageToFolder,
            MovedFolderToParent: AppMessage.MovedFolderToParent,
          },
        }),
      editorOverlays:
        WorkspaceView.guards.File($.model.activeView) &&
        activePage.kind === "note" &&
        Component.child<typeof EditorOverlays, AppMessage>(EditorOverlays, {
          key: activePage.id,
          props: {
            bubble: $.model.bubble,
            activeLink: $.model.activeLink,
            slash: $.model.slash,
            activeBlock: $.model.activeBlock,
            shortcutsEnabled: !$.model.searchOpen,
          },
          onEmit: {
            ToggledMark: (ev) =>
              AppMessage.DispatchedEditorAction({
                action: EditorAction.cases.ToggleMark.make({ mark: ev.mark }),
              }),
            SubmittedLink: (ev) =>
              AppMessage.DispatchedEditorAction({
                action: EditorAction.cases.SetLink.make({ href: ev.href.trim() }),
              }),
            RemovedLink: () =>
              AppMessage.DispatchedEditorAction({
                action: EditorAction.cases.SetLink.make({ href: "" }),
              }),
            AddedBlock: (ev) =>
              AppMessage.DispatchedEditorAction({
                action: EditorAction.cases.InsertBlock.make({
                  kind: "paragraph",
                  afterBlockIndex: ev.blockIndex,
                }),
                clearSlash: true,
              }),
            SelectedSlashItem: (ev) =>
              AppMessage.DispatchedEditorAction({
                action: EditorAction.cases.ApplySlashItem.make({
                  kind: ev.kind,
                  from: ev.from,
                  to: ev.to,
                }),
                clearSlash: true,
              }),
            ClosedSlash: () => AppMessage.ClosedSlashPicker(),
            ConvertedBlock: (ev) =>
              AppMessage.DispatchedEditorAction({
                action: EditorAction.cases.SetBlockType.make({
                  kind: ev.kind,
                  blockIndex: ev.blockIndex,
                }),
              }),
            MovedBlock: (ev) =>
              AppMessage.DispatchedEditorAction({
                action: EditorAction.cases.MoveBlock.make({
                  blockIndex: ev.blockIndex,
                  direction: ev.direction,
                }),
              }),
            DuplicatedBlock: (ev) =>
              AppMessage.DispatchedEditorAction({
                action: EditorAction.cases.DuplicateBlock.make({ blockIndex: ev.blockIndex }),
              }),
            DeletedBlock: (ev) =>
              AppMessage.DispatchedEditorAction({
                action: EditorAction.cases.DeleteBlock.make({ blockIndex: ev.blockIndex }),
              }),
          },
        }),
      searchPalette:
        $.model.searchOpen &&
        Component.child<typeof SearchPalette, AppMessage>(SearchPalette, {
          props: {
            pages: $.model.pages,
            folders: $.model.folders,
            activePageId: activePage.id,
          },
          onEmit: {
            SelectedPage: AppMessage.SelectedPage,
            CreatedPage: (ev) => AppMessage.ClickedCreatePage({ folderId: null, title: ev.title }),
            Closed: () => AppMessage.ClosedSearchPalette(),
          },
        }),
    }
  },
}).make({
  head: ($) => [Head.title(resolveDocumentTitle($.model))],
  subscriptions: (ctx) => [
    appShellShortcuts(ctx.model),
    workspaceEventsSubscription,
    HtmlSubscription.onMediaQuery("(max-width: 767px)", (mobile) =>
      AppMessage.ChangedViewportMode({ mobile }),
    ),
  ],
  init: ($) =>
    $.set(buildInitialModel()).run(
      LoadWorkspace.make().pipe(Command.map((loaded) => AppMessage.LoadedWorkspace({ loaded }))),
    ),
  // Pure state machine: effect/ui routes every `AppMessage` to `update[msg._tag]($, msg)`.
  // Side effects are returned declaratively via `.run(Command)` rather than executed inline.
  update: {
    // --- Workspace Load, Sync & Conflicts ---
    LoadedWorkspace: ($, payload) => {
      if (payload.loaded.snapshot === null) {
        const shouldRefresh = $.model.pendingRemoteRefresh && !hasPendingLocalEdit($.model)

        const hydratedModel: AppModel = {
          ...$.model,
          hydrated: true,
          pendingRemoteRefresh: shouldRefresh ? false : $.model.pendingRemoteRefresh,
        }

        if (shouldRefresh) return $.set(hydratedModel).run(refreshWorkspaceCmd())

        return hydratedModel
      }

      const snapshot = payload.loaded.snapshot
      const loadedPages = snapshot.pages.length > 0 ? snapshot.pages : $.model.pages
      const loadedFolders = snapshot.folders
      const firstLoadedPage = loadedPages[0] ?? findActivePage($.model)
      const preferredId = snapshot.activePageId ?? firstLoadedPage.id
      const fallbackPage = findPageById(loadedPages, preferredId) ?? firstLoadedPage

      const nextActiveView = resolveActiveView(
        snapshot.activeView,
        loadedFolders,
        loadedPages,
        fallbackPage.id,
      )

      const nextActivePage = WorkspaceView.guards.File(nextActiveView)
        ? (findPageById(loadedPages, nextActiveView.pageId) ?? fallbackPage)
        : fallbackPage

      const staysOnSameFileView =
        WorkspaceView.guards.File($.model.activeView) &&
        isSameWorkspaceView($.model.activeView, nextActiveView)

      const overlays = staysOnSameFileView
        ? {
            bubble: $.model.bubble,
            activeLink: $.model.activeLink,
            slash: $.model.slash,
            activeBlock: $.model.activeBlock,
          }
        : CLEARED_OVERLAYS

      const shouldRefresh = $.model.pendingRemoteRefresh && $.model.conflict === null

      const nextModel: AppModel = {
        ...$.model,
        ...overlays,
        hydrated: true,
        theme: snapshot.theme,
        titleFocusSeq: 0,
        autoFocusEditorPageId: null,
        folders: [...loadedFolders],
        pages: [...loadedPages],
        pageVersions:
          payload.loaded.versions.length > 0 ? [...payload.loaded.versions] : $.model.pageVersions,
        activePageId: nextActivePage.id,
        activeView: nextActiveView,
        directoryLayout: snapshot.directoryLayout ?? $.model.directoryLayout,
        saveStatus: "idle",
        savePending: false,
        saveInFlight: false,
        saveQueued: false,
        dirtyPageId: null,
        pendingRemoteRefresh: shouldRefresh ? false : $.model.pendingRemoteRefresh,
      }

      if (staysOnSameFileView && shouldRefresh) {
        return $.set(nextModel).run(
          loadDocCmd(nextActivePage.doc, nextActivePage.id),
          refreshWorkspaceCmd(),
        )
      }

      if (staysOnSameFileView) {
        return $.set(nextModel).run(loadDocCmd(nextActivePage.doc, nextActivePage.id))
      }

      if (shouldRefresh) return $.set(nextModel).run(refreshWorkspaceCmd())

      return nextModel
    },
    ReceivedWorkspaceEvent: ($, payload) =>
      WorkspaceEvent.match(payload.event, {
        Connected: () => {
          const wasDisconnected =
            $.model.connectionStatus === "reconnecting" || $.model.connectionStatus === "offline"

          if (!wasDisconnected) return $.evolve({ connectionStatus: "connected" })

          if (!$.model.hydrated || hasPendingLocalEdit($.model)) {
            return $.evolve({
              connectionStatus: "connected",
              pendingRemoteRefresh: true,
            })
          }

          return $.evolve({
            connectionStatus: "connected",
            pendingRemoteRefresh: false,
          }).run(refreshWorkspaceCmd())
        },
        Reconnecting: () => $.evolve({ connectionStatus: "reconnecting" }),
        Offline: () => $.evolve({ connectionStatus: "offline" }),
        RemoteChange: () => {
          if (!$.model.hydrated || hasPendingLocalEdit($.model)) {
            return $.evolve({ pendingRemoteRefresh: true })
          }

          return $.evolve({ pendingRemoteRefresh: false }).run(refreshWorkspaceCmd())
        },
      }),
    RefreshedRemoteWorkspace: ($, payload) => {
      if (hasPendingLocalEdit($.model)) {
        return $.evolve({ pendingRemoteRefresh: true })
      }

      if (payload.loaded.snapshot === null) {
        return $.evolve({ pendingRemoteRefresh: false })
      }

      const snapshot = payload.loaded.snapshot
      const loadedPages = snapshot.pages.length > 0 ? snapshot.pages : $.model.pages
      const loadedFolders = snapshot.folders
      const currentActive = findActivePage($.model)
      const remoteActive = findPageById(loadedPages, $.model.activePageId)
      const nextActive = remoteActive ?? loadedPages[0] ?? currentActive

      const nextActiveView = resolveActiveView(
        $.model.activeView,
        loadedFolders,
        loadedPages,
        nextActive.id,
      )

      const viewChanged = !isSameWorkspaceView($.model.activeView, nextActiveView)
      const sameFileView = WorkspaceView.guards.File($.model.activeView) && !viewChanged

      const activeDocChanged =
        sameFileView && JSON.stringify(currentActive.doc) !== JSON.stringify(nextActive.doc)

      const overlays =
        viewChanged || activeDocChanged
          ? CLEARED_OVERLAYS
          : {
              bubble: $.model.bubble,
              activeLink: $.model.activeLink,
              slash: $.model.slash,
              activeBlock: $.model.activeBlock,
            }

      const nextModel: AppModel = {
        ...$.model,
        ...overlays,
        folders: [...loadedFolders],
        pages: [...loadedPages],
        pageVersions:
          payload.loaded.versions.length > 0 ? [...payload.loaded.versions] : $.model.pageVersions,
        activePageId: nextActive.id,
        activeView: nextActiveView,
        headerScrolled: viewChanged ? false : $.model.headerScrolled,
        titleFocusSeq: viewChanged ? 0 : $.model.titleFocusSeq,
        autoFocusEditorPageId: viewChanged ? null : $.model.autoFocusEditorPageId,
        pendingRemoteRefresh: false,
      }

      if (activeDocChanged) return $.set(nextModel).run(loadDocCmd(nextActive.doc, nextActive.id))

      return nextModel
    },
    CompletedSave: ($, payload) =>
      WorkspaceSaveOutcome.match(payload.outcome, {
        LocalSaved: () => finishSave($),
        Synced: (synced) => {
          const withPrimary = withPageVersion(
            $.model.pageVersions,
            synced.pageId,
            synced.draftVersion,
          )

          const nextVersions = (synced.updatedVersions ?? []).reduce(
            (acc, entry) => withPageVersion(acc, entry.pageId, entry.version),
            withPrimary,
          )

          const nextConflict =
            $.model.conflict !== null && $.model.conflict.pageId === synced.pageId
              ? null
              : $.model.conflict

          return finishSave($, {
            patch: { conflict: nextConflict, pageVersions: nextVersions },
            syncedPageId: synced.pageId,
          })
        },
        Conflict: (entry) =>
          $.evolve({
            saveStatus: "idle",
            savePending: false,
            saveInFlight: false,
            saveQueued: false,
            conflict: entry.conflict,
            pendingRemoteRefresh: false,
          }).run(Command.interrupt(ScheduleDebouncedSave)),
        SaveFailed: () => {
          if ($.model.saveQueued) {
            const next: AppModel = {
              ...$.model,
              saveInFlight: true,
              saveQueued: false,
              saveStatus: "saving",
            }

            return $.set(next).run(saveWorkspaceCmd(next, resolveSavePageId(next)))
          }

          return $.evolve({
            saveInFlight: false,
            saveStatus: "error",
          })
        },
      }),
    ResolvedConflictReload: ($) => {
      const conflict = $.model.conflict

      if (conflict === null) return $.model

      const viewingConflictedPage =
        WorkspaceView.guards.File($.model.activeView) &&
        $.model.activeView.pageId === conflict.pageId

      const overlays = viewingConflictedPage
        ? CLEARED_OVERLAYS
        : {
            bubble: $.model.bubble,
            activeLink: $.model.activeLink,
            slash: $.model.slash,
            activeBlock: $.model.activeBlock,
          }

      const next: AppModel = {
        ...$.model,
        ...overlays,
        pages: updateById($.model.pages, conflict.pageId, (page) =>
          Page.make({ ...page, doc: conflict.serverDoc }),
        ),
        pageVersions: withPageVersion(
          $.model.pageVersions,
          conflict.pageId,
          conflict.serverVersion,
        ),
        conflict: null,
        saveStatus: "idle",
        savePending: false,
        saveQueued: false,
        dirtyPageId: $.model.dirtyPageId === conflict.pageId ? null : $.model.dirtyPageId,
        pendingRemoteRefresh: false,
      }

      if (viewingConflictedPage) {
        return $.set(next).run(
          loadDocCmd(conflict.serverDoc, conflict.pageId),
          refreshWorkspaceCmd(),
        )
      }

      return $.set(next).run(refreshWorkspaceCmd())
    },
    ResolvedConflictKeepLocal: ($) => {
      const conflict = $.model.conflict

      if (conflict === null) return $.model

      return commitAndSave($, {
        pageVersions: withPageVersion(
          $.model.pageVersions,
          conflict.pageId,
          conflict.serverVersion,
        ),
        conflict: null,
        dirtyPageId: conflict.pageId,
      })
    },
    FlushedDebouncedSave: ($) => {
      if (!$.model.savePending) return $.model

      return commitAndSave($, {})
    },
    RequestedSaveNow: ($) => commitAndSave($, {}),
    // --- Workspace Chrome, Folders & Pages ---
    ClickedToggleTheme: ($) =>
      commitAndSave($, { theme: $.model.theme === "light" ? "dark" : "light" }),
    ClickedToggleSidebar: ($) => $.evolve({ sidebarOpen: (open) => !open }),
    ChangedViewportMode: ($, payload) =>
      $.evolve({
        mobileViewport: payload.mobile,
        sidebarOpen: payload.mobile ? false : $.model.sidebarOpen,
      }),
    SelectedPage: ($, payload) => {
      const target = findPageById($.model.pages, payload.pageId)

      if (!target) return $.model

      return navigateToView($, fileView(target.id), { activePageId: target.id })
    },
    SelectedDirectory: ($, payload) => {
      if (
        payload.folderId !== null &&
        !$.model.folders.some((folder) => folder.id === payload.folderId)
      ) {
        return $.model
      }

      return navigateToView($, directoryView(payload.folderId))
    },
    ChangedDirectoryLayout: ($, payload) => {
      if ($.model.directoryLayout === payload.layout) return $.model

      return commitAndSave($, { directoryLayout: payload.layout })
    },
    ToggledFolder: ($, payload) =>
      commitAndSave($, {
        folders: updateById($.model.folders, payload.folderId, (folder) =>
          Folder.make({ ...folder, isOpen: !folder.isOpen }),
        ),
      }),
    CreatedFolder: ($, payload) => {
      const validParentId =
        payload.parentId !== null &&
        $.model.folders.some((folder) => folder.id === payload.parentId)
          ? payload.parentId
          : null

      return commitAndSave($, {
        folders: [
          ...openFolderAncestors($.model.folders, validParentId),
          Folder.make({
            id: payload.id,
            parentId: validParentId,
            name: payload.name,
            isOpen: true,
          }),
        ],
      })
    },
    ClickedCreatePage: ($, payload) => {
      const explicitTitle = payload.title?.trim() ?? ""

      const validFolderId =
        payload.folderId !== null &&
        $.model.folders.some((folder) => folder.id === payload.folderId)
          ? payload.folderId
          : null

      const created = Page.make({
        id: PageId.make(`page-${crypto.randomUUID()}`),
        folderId: validFolderId,
        kind: defaultFileKind,
        title: explicitTitle,
        doc: defaultEmptyDoc(),
      })

      return commitAndSave($, {
        ...CLEARED_OVERLAYS,
        searchOpen: false,
        sidebarOpen: $.model.mobileViewport ? false : $.model.sidebarOpen,
        titleFocusSeq: explicitTitle.length === 0 ? $.model.titleFocusSeq + 1 : 0,
        autoFocusEditorPageId: explicitTitle.length > 0 ? created.id : null,
        folders: openFolderAncestors($.model.folders, validFolderId),
        pages: [created, ...$.model.pages],
        activePageId: created.id,
        activeView: fileView(created.id),
        headerScrolled: false,
      })
    },
    RenamedFolder: ($, payload) =>
      commitAndSave($, {
        folders: updateById($.model.folders, payload.folderId, (folder) =>
          Folder.make({ ...folder, name: payload.name }),
        ),
      }),
    RenamedPage: ($, payload) => {
      if (!findPageById($.model.pages, payload.pageId)) return $.model

      return commitAndSave($, {
        dirtyPageId: $.model.dirtyPageId ?? payload.pageId,
        pages: updateById($.model.pages, payload.pageId, (page) =>
          Page.make({ ...page, title: payload.title }),
        ),
      })
    },
    DuplicatedPage: ($, payload) => {
      const source = findPageById($.model.pages, payload.pageId)

      if (!source) return $.model

      const duplicate = Page.make({
        id: PageId.make(`page-${crypto.randomUUID()}`),
        folderId: source.folderId,
        kind: source.kind,
        title: `${displayPageTitle(source.title)} (Copy)`,
        doc: source.doc,
      })

      return commitAndSave($, {
        ...CLEARED_OVERLAYS,
        sidebarOpen: $.model.mobileViewport ? false : $.model.sidebarOpen,
        headerScrolled: false,
        titleFocusSeq: 0,
        autoFocusEditorPageId: null,
        pages: [duplicate, ...$.model.pages],
        activePageId: duplicate.id,
        activeView: fileView(duplicate.id),
      })
    },
    DeletedPage: ($, payload) => {
      const targetIndex = $.model.pages.findIndex((page) => page.id === payload.pageId)
      const target = targetIndex >= 0 ? $.model.pages[targetIndex] : undefined

      if (!target) return $.model

      const remaining = $.model.pages.filter((page) => page.id !== payload.pageId)

      const syntheticFallback =
        remaining.length === 0
          ? Page.make({
              id: PageId.make(`page-${crypto.randomUUID()}`),
              folderId: null,
              kind: defaultFileKind,
              title: "",
              doc: defaultEmptyDoc(),
            })
          : null

      const firstFallbackPage = remaining[0] ?? syntheticFallback ?? target
      const fallbackPages = syntheticFallback !== null ? [syntheticFallback] : remaining

      const undoEntry = UndoEntry.make({
        label: `Deleted "${displayPageTitle(target.title)}"`,
        target: UndoTarget.cases.Page.make({
          page: target,
          index: targetIndex,
          fallbackPageId: syntheticFallback ? syntheticFallback.id : null,
        }),
        activePageId: $.model.activePageId,
        activeView: $.model.activeView,
      })

      const nextActivePage =
        $.model.activePageId === payload.pageId
          ? firstFallbackPage
          : (findPageById(fallbackPages, $.model.activePageId) ?? firstFallbackPage)

      const viewingDeletedPage =
        WorkspaceView.guards.File($.model.activeView) && $.model.activeView.pageId === payload.pageId

      const nextView = viewingDeletedPage ? fileView(nextActivePage.id) : $.model.activeView
      const viewChanged = !isSameWorkspaceView($.model.activeView, nextView)

      const nextConflict =
        $.model.conflict !== null && $.model.conflict.pageId === payload.pageId
          ? null
          : $.model.conflict

      const nextDirtyPageId = $.model.dirtyPageId === payload.pageId ? null : $.model.dirtyPageId

      return commitAndSave(
        $,
        {
          ...(viewChanged && CLEARED_OVERLAYS),
          pages: [...fallbackPages],
          activePageId: nextActivePage.id,
          activeView: nextView,
          headerScrolled: viewChanged ? false : $.model.headerScrolled,
          titleFocusSeq: viewChanged ? 0 : $.model.titleFocusSeq,
          autoFocusEditorPageId:
            viewChanged || $.model.autoFocusEditorPageId === payload.pageId
              ? null
              : $.model.autoFocusEditorPageId,
          conflict: nextConflict,
          dirtyPageId: nextDirtyPageId,
          undoEntry,
        },
        ScheduleUndoDismiss.make(),
      )
    },
    DeletedFolder: ($, payload) => {
      const targetIndex = $.model.folders.findIndex((folder) => folder.id === payload.folderId)
      const target = targetIndex >= 0 ? $.model.folders[targetIndex] : undefined

      if (!target) return $.model

      const remainingFolderIds = new Set(
        $.model.folders.flatMap((folder) => (folder.id === payload.folderId ? [] : [folder.id])),
      )

      const nextParentId =
        target.parentId !== null && remainingFolderIds.has(target.parentId)
          ? target.parentId
          : null

      const childFolderIds = $.model.folders.flatMap((folder) =>
        folder.id !== payload.folderId && folder.parentId === payload.folderId ? [folder.id] : [],
      )

      const childPageIds = $.model.pages.flatMap((page) =>
        page.folderId === payload.folderId ? [page.id] : [],
      )

      const undoEntry = UndoEntry.make({
        label: `Deleted folder "${target.name}"`,
        target: UndoTarget.cases.Folder.make({
          folder: target,
          index: targetIndex,
          reparentedTo: nextParentId,
          childFolderIds,
          childPageIds,
        }),
        activePageId: $.model.activePageId,
        activeView: $.model.activeView,
      })

      const reparented = reparentChildrenOnFolderDelete(
        $.model.folders,
        $.model.pages,
        payload.folderId,
      )

      const viewingDeletedFolder =
        WorkspaceView.guards.Directory($.model.activeView) &&
        $.model.activeView.folderId === payload.folderId

      const nextView = viewingDeletedFolder ? directoryView(nextParentId) : $.model.activeView
      const viewChanged = !isSameWorkspaceView($.model.activeView, nextView)

      return commitAndSave(
        $,
        {
          ...(viewChanged && CLEARED_OVERLAYS),
          folders: [...reparented.folders],
          pages: [...reparented.pages],
          activeView: nextView,
          headerScrolled: viewChanged ? false : $.model.headerScrolled,
          titleFocusSeq: viewChanged ? 0 : $.model.titleFocusSeq,
          autoFocusEditorPageId: viewChanged ? null : $.model.autoFocusEditorPageId,
          undoEntry,
        },
        ScheduleUndoDismiss.make(),
      )
    },
    MovedPageToFolder: ($, payload) => {
      const page = findPageById($.model.pages, payload.pageId)

      if (!page || page.folderId === payload.folderId) return $.model

      if (
        payload.folderId !== null &&
        !$.model.folders.some((folder) => folder.id === payload.folderId)
      ) {
        return $.model
      }

      return commitAndSave($, {
        folders: openFolderAncestors($.model.folders, payload.folderId),
        pages: updateById($.model.pages, payload.pageId, (item) =>
          Page.make({ ...item, folderId: payload.folderId }),
        ),
      })
    },
    MovedFolderToParent: ($, payload) => {
      const folders = moveFolderToParent($.model.folders, payload.folderId, payload.parentId)

      if (folders === null) return $.model

      return commitAndSave($, { folders })
    },
    ReorderedPage: ($, payload) => {
      const pages = reorderPageInList(
        $.model.pages,
        payload.pageId,
        payload.targetPageId,
        payload.position,
      )

      if (pages === null) return $.model

      const targetPage = findPageById(pages, payload.targetPageId)

      return commitAndSave($, {
        folders: openFolderAncestors($.model.folders, targetPage?.folderId ?? null),
        pages,
      })
    },
    ReorderedFolder: ($, payload) => {
      const folders = reorderFolderInList(
        $.model.folders,
        payload.folderId,
        payload.targetFolderId,
        payload.position,
      )

      if (folders === null) return $.model

      return commitAndSave($, { folders })
    },
    // --- Editor Content & ProseMirror Commands ---
    ChangedPageTitle: ($, payload) =>
      scheduleActivePageEdit($, (page) => Page.make({ ...page, title: payload.value })),
    ReceivedEditorEvent: ($, payload) =>
      EditorEvent.match(payload.event, {
        DocChanged: (docEvent) => {
          if (
            !WorkspaceView.guards.File($.model.activeView) ||
            (docEvent.docId !== undefined && docEvent.docId !== $.model.activePageId)
          ) {
            return $.model
          }

          return scheduleActivePageEdit($, (page) => Page.make({ ...page, doc: docEvent.doc }))
        },
        SelectionChanged: (selEvent) => {
          if (
            !WorkspaceView.guards.File($.model.activeView) ||
            (selEvent.docId !== undefined && selEvent.docId !== $.model.activePageId)
          ) {
            return $.model
          }

          return $.evolve({
            bubble: selEvent.bubble,
            activeLink: selEvent.activeLink,
            slash: selEvent.slash,
            activeBlock: selEvent.activeBlock,
            autoFocusEditorPageId: clearAutoFocusForActivePage($.model),
          })
        },
        FocusTitleRequested: () => {
          if (!WorkspaceView.guards.File($.model.activeView)) return $.model

          return $.evolve({
            titleFocusSeq: $.model.titleFocusSeq + 1,
            autoFocusEditorPageId: clearAutoFocusForActivePage($.model),
          })
        },
      }),
    ScrolledWorkspace: ($, payload) => {
      const scrolled = payload.top > 10

      if (scrolled === $.model.headerScrolled) return $.model

      return $.evolve({ headerScrolled: scrolled })
    },
    DispatchedEditorAction: ($, payload) => {
      const cmd = DispatchEditorAction.make({ action: payload.action })

      if (payload.clearSlash) return $.evolve({ slash: null }).run(cmd)

      return $.run(cmd)
    },
    ClosedSlashPicker: ($) => $.evolve({ slash: null }),
    // --- Overlays & Undo Toast ---
    OpenedSearchPalette: ($) => $.evolve({ searchOpen: true }),
    ClosedSearchPalette: ($) => $.evolve({ searchOpen: false }),
    ClickedUndoDelete: ($) => {
      const entry = $.model.undoEntry

      if (entry === null) return $.model

      const restored = applyUndoEntry($.model, entry)
      const viewChanged = !isSameWorkspaceView($.model.activeView, restored.activeView)

      const patch: Partial<AppModel> = {
        ...(viewChanged && CLEARED_OVERLAYS),
        folders: restored.folders,
        pages: restored.pages,
        activePageId: restored.activePageId,
        activeView: restored.activeView,
        headerScrolled: viewChanged ? false : $.model.headerScrolled,
        titleFocusSeq: viewChanged ? 0 : $.model.titleFocusSeq,
        autoFocusEditorPageId: viewChanged ? null : $.model.autoFocusEditorPageId,
        undoEntry: null,
      }

      return commitAndSave($, patch, Command.interrupt(ScheduleUndoDismiss))
    },
    DismissedUndoToast: ($) =>
      $.model.undoEntry === null
        ? $.model
        : $.evolve({ undoEntry: null }).run(Command.interrupt(ScheduleUndoDismiss)),
  },
  view: (h, model) => renderAppShellView(h, model, h.children),
})

type AppStep = Component.Step<AppModel, AppMessage, never, never, {}>

function resolveDocumentTitle(model: AppModel): string {
  const breadcrumbs = getBreadcrumbSegments(model.folders, model.activeView, model.pages)

  return `${breadcrumbs.at(-1)?.label ?? "Workspace"} — Typespace`
}

function navigateToView($: AppStep, nextView: WorkspaceView, extraPatch: Partial<AppModel> = {}) {
  const nextSidebarOpen = $.model.mobileViewport ? false : $.model.sidebarOpen

  if (isSameWorkspaceView($.model.activeView, nextView)) {
    return $.evolve({
      searchOpen: false,
      sidebarOpen: nextSidebarOpen,
    })
  }

  return commitAndSave($, {
    ...extraPatch,
    ...CLEARED_OVERLAYS,
    searchOpen: false,
    sidebarOpen: nextSidebarOpen,
    activeView: nextView,
    headerScrolled: false,
    titleFocusSeq: 0,
    autoFocusEditorPageId: null,
  })
}

function clearAutoFocusForActivePage(model: AppModel): PageId | null {
  return model.autoFocusEditorPageId === model.activePageId ? null : model.autoFocusEditorPageId
}

function loadDocCmd(doc: Page["doc"], docId: PageId) {
  return DispatchEditorAction.make({
    action: EditorAction.cases.LoadDoc.make({ doc, docId }),
  })
}

function scheduleActivePageEdit($: AppStep, updater: (page: Page) => Page) {
  return $.evolve({
    pages: updateById($.model.pages, $.model.activePageId, updater),
    dirtyPageId: $.model.activePageId,
    autoFocusEditorPageId: clearAutoFocusForActivePage($.model),
    savePending: true,
    saveStatus: $.model.saveStatus === "error" ? "error" : "idle",
  }).run(ScheduleDebouncedSave.make())
}

function applyUndoEntry(model: AppModel, entry: typeof UndoEntry.Type) {
  return UndoTarget.match(entry.target, {
    Page: (deleted) => {
      const withoutUntouchedFallback =
        deleted.fallbackPageId !== null
          ? model.pages.filter((page) => {
              if (page.id !== deleted.fallbackPageId) return true

              return page.title.length > 0 || JSON.stringify(page.doc) !== EMPTY_DOC_JSON
            })
          : [...model.pages]

      const alreadyPresent = withoutUntouchedFallback.some((page) => page.id === deleted.page.id)

      const validFolderId =
        deleted.page.folderId !== null &&
        model.folders.some((folder) => folder.id === deleted.page.folderId)
          ? deleted.page.folderId
          : null

      const restoredPage = Page.make({ ...deleted.page, folderId: validFolderId })
      const nextPages = [...withoutUntouchedFallback]

      if (!alreadyPresent) {
        nextPages.splice(Math.min(Math.max(deleted.index, 0), nextPages.length), 0, restoredPage)
      }

      const restoredView = resolveActiveView(
        entry.activeView,
        model.folders,
        nextPages,
        restoredPage.id,
      )

      const nextActivePageId = WorkspaceView.guards.File(restoredView)
        ? restoredView.pageId
        : nextPages.some((page) => page.id === model.activePageId)
          ? model.activePageId
          : restoredPage.id

      return {
        folders: [...model.folders],
        pages: nextPages,
        activePageId: nextActivePageId,
        activeView: restoredView,
      }
    },
    Folder: (deleted) => {
      const alreadyPresent = model.folders.some((folder) => folder.id === deleted.folder.id)

      const validParentId =
        deleted.folder.parentId !== null &&
        model.folders.some((folder) => folder.id === deleted.folder.parentId)
          ? deleted.folder.parentId
          : null

      const restoredFolder = Folder.make({ ...deleted.folder, parentId: validParentId })
      const withRestored = [...model.folders]

      if (!alreadyPresent) {
        withRestored.splice(
          Math.min(Math.max(deleted.index, 0), withRestored.length),
          0,
          restoredFolder,
        )
      }

      const childFolderIdSet = new Set(deleted.childFolderIds)
      const childPageIdSet = new Set(deleted.childPageIds)

      const nextFolders = withRestored.map((folder) => {
        if (
          childFolderIdSet.has(folder.id) &&
          folder.parentId === deleted.reparentedTo &&
          canMoveFolderInto(withRestored, folder.id, deleted.folder.id)
        ) {
          return Folder.make({ ...folder, parentId: deleted.folder.id })
        }

        return folder
      })

      const nextPages = model.pages.map((page) =>
        childPageIdSet.has(page.id) && page.folderId === deleted.reparentedTo
          ? Page.make({ ...page, folderId: deleted.folder.id })
          : page,
      )

      const nextActivePageId = nextPages.some((page) => page.id === model.activePageId)
        ? model.activePageId
        : (nextPages[0]?.id ?? entry.activePageId)

      const restoredView =
        WorkspaceView.guards.Directory(entry.activeView) &&
        entry.activeView.folderId === deleted.folder.id
          ? directoryView(deleted.folder.id)
          : resolveActiveView(model.activeView, nextFolders, nextPages, nextActivePageId)

      return {
        folders: nextFolders,
        pages: nextPages,
        activePageId: nextActivePageId,
        activeView: restoredView,
      }
    },
  })
}

function commitAndSave<
  const C extends ReadonlyArray<Command.Command<AppMessage | Component.Noop, unknown>>,
>($: AppStep, patch: Partial<AppModel>, ...extraCmds: C) {
  const cancelDebounce = $.model.savePending

  if ($.model.saveInFlight) {
    const next: AppModel = {
      ...$.model,
      ...patch,
      savePending: false,
      saveQueued: true,
      saveStatus: "saving",
    }

    if (cancelDebounce) {
      return $.set(next).run(Command.interrupt(ScheduleDebouncedSave), ...extraCmds)
    }

    if (extraCmds.length > 0) return $.set(next).run(...extraCmds)

    return next
  }

  const next: AppModel = {
    ...$.model,
    ...patch,
    savePending: false,
    saveInFlight: true,
    saveQueued: false,
    saveStatus: "saving",
  }

  const saveCmd = saveWorkspaceCmd(next, resolveSavePageId(next))

  if (cancelDebounce) {
    return $.set(next).run(saveCmd, Command.interrupt(ScheduleDebouncedSave), ...extraCmds)
  }

  return $.set(next).run(saveCmd, ...extraCmds)
}

function finishSave(
  $: AppStep,
  options?: {
    readonly patch?: Partial<AppModel>
    readonly syncedPageId?: PageId
  },
) {
  const base: AppModel = {
    ...$.model,
    ...options?.patch,
    saveInFlight: false,
  }

  if (base.saveQueued) {
    const next: AppModel = {
      ...base,
      saveInFlight: true,
      saveQueued: false,
      saveStatus: "saving",
    }

    return $.set(next).run(saveWorkspaceCmd(next, resolveSavePageId(next)))
  }

  const clearDirty =
    !base.savePending &&
    (options?.syncedPageId === undefined ||
      base.dirtyPageId === null ||
      base.dirtyPageId === options.syncedPageId)

  const shouldRefresh = base.pendingRemoteRefresh && !base.savePending && base.conflict === null

  const next: AppModel = {
    ...base,
    dirtyPageId: clearDirty ? null : base.dirtyPageId,
    saveStatus: base.savePending ? "idle" : "saved",
    pendingRemoteRefresh: shouldRefresh ? false : base.pendingRemoteRefresh,
  }

  return shouldRefresh ? $.set(next).run(refreshWorkspaceCmd()) : next
}

function resolveSavePageId(model: AppModel): PageId {
  if (model.dirtyPageId !== null && model.pages.some((page) => page.id === model.dirtyPageId)) {
    return model.dirtyPageId
  }

  return model.activePageId
}

function hasPendingLocalEdit(model: AppModel): boolean {
  return (
    model.savePending ||
    model.saveInFlight ||
    model.saveQueued ||
    model.saveStatus === "saving" ||
    model.saveStatus === "error" ||
    model.conflict !== null
  )
}

function findPageById(pages: ReadonlyArray<Page>, id: PageId): Page | undefined {
  return pages.find((page) => page.id === id)
}

function versionOfPage(model: AppModel, pageId: PageId): number {
  return model.pageVersions.find((entry) => entry.pageId === pageId)?.version ?? 1
}

function refreshWorkspaceCmd() {
  return LoadWorkspace.make().pipe(
    Command.map((loaded) => AppMessage.RefreshedRemoteWorkspace({ loaded })),
  )
}

function saveWorkspaceCmd(model: AppModel, pageId: PageId) {
  return SaveWorkspace.make({
    snapshot: snapshotOf(model),
    pageId,
    expectedVersion: versionOfPage(model, pageId),
  }).pipe(Command.map((outcome) => AppMessage.CompletedSave({ outcome })))
}
