import { Effect, Stream } from "effect"

import { Command, Component, Head, Subscription } from "effect/ui"

import { Html, HtmlSubscription } from "effect/ui/html"

import {
  Folder,
  type FolderId,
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
  getBreadcrumbSegments,
  getFolderAncestors,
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
  buildInitialModel,
  findActivePage,
  moveFolderToParent,
  reorderFolderInList,
  reorderPageInList,
  resolveActiveView,
  snapshotOf,
  updateById,
  withPageVersion,
} from "./app-model.ts"

import { appShellShortcuts } from "./shortcuts.ts"

const CLEARED_OVERLAYS = {
  bubble: null,
  activeLink: null,
  slash: null,
  activeBlock: null,
} as const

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
      if (payload.loaded.snapshot === null) return $.model

      const snapshot = payload.loaded.snapshot
      const loadedPages = snapshot.pages.length > 0 ? snapshot.pages : $.model.pages
      const loadedFolders = snapshot.folders
      const preferredId = snapshot.activePageId ?? loadedPages[0]!.id
      const fallbackPage = findPageById(loadedPages, preferredId) ?? loadedPages[0]!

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

      const nextModel: AppModel = {
        ...$.model,
        ...overlays,
        theme: snapshot.theme,
        folders: [...loadedFolders],
        pages: [...loadedPages],
        pageVersions:
          payload.loaded.versions.length > 0 ? [...payload.loaded.versions] : $.model.pageVersions,
        activePageId: nextActivePage.id,
        activeView: nextActiveView,
        directoryLayout: snapshot.directoryLayout ?? $.model.directoryLayout,
        saveStatus: "idle",
        savePending: false,
      }

      if (staysOnSameFileView) return $.set(nextModel).run(loadDocCmd(nextActivePage.doc))

      return nextModel
    },
    ReceivedWorkspaceEvent: ($, payload) =>
      WorkspaceEvent.match(payload.event, {
        Connected: () => {
          const wasDisconnected =
            $.model.connectionStatus === "reconnecting" || $.model.connectionStatus === "offline"

          if (!wasDisconnected) return $.evolve({ connectionStatus: "connected" })

          if (hasPendingLocalEdit($.model)) {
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
          if (hasPendingLocalEdit($.model)) {
            return $.evolve({ pendingRemoteRefresh: true })
          }

          return $.evolve({ pendingRemoteRefresh: false }).run(refreshWorkspaceCmd())
        },
      }),
    RefreshedRemoteWorkspace: ($, payload) => {
      if (payload.loaded.snapshot === null) return $.model

      const snapshot = payload.loaded.snapshot
      const loadedPages = snapshot.pages.length > 0 ? snapshot.pages : $.model.pages
      const loadedFolders = snapshot.folders
      const currentActive = findActivePage($.model)
      const remoteActive = findPageById(loadedPages, $.model.activePageId)

      if (hasPendingLocalEdit($.model)) {
        const mergedPages = remoteActive
          ? loadedPages.map((page) => (page.id === currentActive.id ? currentActive : page))
          : [currentActive, ...loadedPages]

        const activeVersion = versionOfPage($.model, currentActive.id)

        const mergedVersions =
          payload.loaded.versions.length > 0
            ? withPageVersion(payload.loaded.versions, currentActive.id, activeVersion)
            : $.model.pageVersions

        return $.evolve({
          folders: [...loadedFolders],
          pages: mergedPages,
          pageVersions: mergedVersions,
          activeView: resolveActiveView(
            $.model.activeView,
            loadedFolders,
            mergedPages,
            currentActive.id,
          ),
          pendingRemoteRefresh: true,
        })
      }

      const nextActive = remoteActive ?? loadedPages[0]!

      const nextActiveView = resolveActiveView(
        $.model.activeView,
        loadedFolders,
        loadedPages,
        nextActive.id,
      )

      const sameFileView =
        WorkspaceView.guards.File($.model.activeView) &&
        isSameWorkspaceView($.model.activeView, nextActiveView)

      const activeDocChanged =
        sameFileView && JSON.stringify(currentActive.doc) !== JSON.stringify(nextActive.doc)

      const nextModel: AppModel = {
        ...$.model,
        folders: [...loadedFolders],
        pages: [...loadedPages],
        pageVersions:
          payload.loaded.versions.length > 0 ? [...payload.loaded.versions] : $.model.pageVersions,
        activePageId: nextActive.id,
        activeView: nextActiveView,
        pendingRemoteRefresh: false,
      }

      if (activeDocChanged) return $.set(nextModel).run(loadDocCmd(nextActive.doc))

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

          return finishSave($, { conflict: null, pageVersions: nextVersions })
        },
        Conflict: (entry) =>
          $.evolve({
            saveStatus: "saved",
            conflict: entry.conflict,
            pendingRemoteRefresh: false,
          }),
        SaveFailed: () => $.evolve({ saveStatus: "error" }),
      }),
    ResolvedConflictReload: ($) => {
      const conflict = $.model.conflict

      if (conflict === null) return $.model

      const next: AppModel = {
        ...$.model,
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
      }

      if (
        WorkspaceView.guards.File($.model.activeView) &&
        $.model.activeView.pageId === conflict.pageId
      ) {
        return $.set(next).run(loadDocCmd(conflict.serverDoc))
      }

      return next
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

      const created = Page.make({
        id: PageId.make(`page-${crypto.randomUUID()}`),
        folderId: payload.folderId,
        kind: defaultFileKind,
        title: explicitTitle,
        doc: defaultEmptyDoc(),
      })

      const patch: Partial<AppModel> = {
        ...CLEARED_OVERLAYS,
        searchOpen: false,
        sidebarOpen: $.model.mobileViewport ? false : $.model.sidebarOpen,
        titleFocusSeq: explicitTitle.length === 0 ? $.model.titleFocusSeq + 1 : $.model.titleFocusSeq,
        folders: openFolderAncestors($.model.folders, payload.folderId),
        pages: [created, ...$.model.pages],
        activePageId: created.id,
        activeView: fileView(created.id),
        headerScrolled: false,
      }

      if (explicitTitle.length > 0) {
        return commitAndSave(
          $,
          patch,
          DispatchEditorAction.make({ action: EditorAction.cases.FocusStart.make({}) }),
        )
      }

      return commitAndSave($, patch)
    },
    RenamedFolder: ($, payload) =>
      commitAndSave($, {
        folders: updateById($.model.folders, payload.folderId, (folder) =>
          Folder.make({ ...folder, name: payload.name }),
        ),
      }),
    RenamedPage: ($, payload) =>
      commitAndSave($, {
        pages: updateById($.model.pages, payload.pageId, (page) =>
          Page.make({ ...page, title: payload.title }),
        ),
      }),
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
        pages: [duplicate, ...$.model.pages],
        activePageId: duplicate.id,
        activeView: fileView(duplicate.id),
      })
    },
    DeletedPage: ($, payload) => {
      const target = findPageById($.model.pages, payload.pageId)

      if (!target) return $.model

      const undoEntry = makeUndoEntry($.model, `Deleted "${displayPageTitle(target.title)}"`)
      const remaining = $.model.pages.filter((page) => page.id !== payload.pageId)

      const fallbackPages =
        remaining.length > 0
          ? remaining
          : [
              Page.make({
                id: PageId.make(`page-${crypto.randomUUID()}`),
                folderId: null,
                kind: defaultFileKind,
                title: "Untitled",
                doc: defaultEmptyDoc(),
              }),
            ]

      const nextActivePage =
        $.model.activePageId === payload.pageId
          ? fallbackPages[0]!
          : (findPageById(fallbackPages, $.model.activePageId) ?? fallbackPages[0]!)

      const viewingDeletedPage =
        WorkspaceView.guards.File($.model.activeView) && $.model.activeView.pageId === payload.pageId

      return commitAndSave(
        $,
        {
          pages: [...fallbackPages],
          activePageId: nextActivePage.id,
          activeView: viewingDeletedPage ? fileView(nextActivePage.id) : $.model.activeView,
          undoEntry,
        },
        ScheduleUndoDismiss.make(),
      )
    },
    DeletedFolder: ($, payload) => {
      const target = $.model.folders.find((folder) => folder.id === payload.folderId)

      if (!target) return $.model

      const undoEntry = makeUndoEntry($.model, `Deleted folder "${target.name}"`)

      const reparented = reparentChildrenOnFolderDelete(
        $.model.folders,
        $.model.pages,
        payload.folderId,
      )

      const viewingDeletedFolder =
        WorkspaceView.guards.Directory($.model.activeView) &&
        $.model.activeView.folderId === payload.folderId

      const nextParentId = target.parentId === payload.folderId ? null : target.parentId

      return commitAndSave(
        $,
        {
          folders: [...reparented.folders],
          pages: [...reparented.pages],
          activeView: viewingDeletedFolder ? directoryView(nextParentId) : $.model.activeView,
          undoEntry,
        },
        ScheduleUndoDismiss.make(),
      )
    },
    MovedPageToFolder: ($, payload) =>
      commitAndSave($, {
        folders: openFolderAncestors($.model.folders, payload.folderId),
        pages: updateById($.model.pages, payload.pageId, (page) =>
          Page.make({ ...page, folderId: payload.folderId }),
        ),
      }),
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
        DocChanged: (docEvent) =>
          scheduleActivePageEdit($, (page) => Page.make({ ...page, doc: docEvent.doc })),
        SelectionChanged: (selEvent) =>
          $.evolve({
            bubble: selEvent.bubble,
            activeLink: selEvent.activeLink,
            slash: selEvent.slash,
            activeBlock: selEvent.activeBlock,
          }),
        FocusTitleRequested: () =>
          $.evolve({
            titleFocusSeq: $.model.titleFocusSeq + 1,
          }),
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

      const restoredPage = findPageById(entry.pages, entry.activePageId) ?? entry.pages[0]!
      const restoredView = entry.activeView ?? fileView(restoredPage.id)

      const patch: Partial<AppModel> = {
        folders: [...entry.folders],
        pages: [...entry.pages],
        activePageId: restoredPage.id,
        activeView: restoredView,
        undoEntry: null,
      }

      const staysOnSameFile =
        WorkspaceView.guards.File($.model.activeView) &&
        isSameWorkspaceView($.model.activeView, restoredView)

      if (staysOnSameFile) return commitAndSave($, patch, loadDocCmd(restoredPage.doc))

      return commitAndSave($, patch)
    },
    DismissedUndoToast: ($) => $.evolve({ undoEntry: null }),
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
  })
}

function loadDocCmd(doc: Page["doc"]) {
  return DispatchEditorAction.make({
    action: EditorAction.cases.LoadDoc.make({ doc }),
  })
}

function scheduleActivePageEdit($: AppStep, updater: (page: Page) => Page) {
  return $.evolve({
    pages: updateById($.model.pages, $.model.activePageId, updater),
    savePending: true,
    saveStatus: $.model.saveStatus === "error" ? "error" : "idle",
  }).run(ScheduleDebouncedSave.make())
}

function makeUndoEntry(model: AppModel, label: string) {
  return UndoEntry.make({
    label,
    folders: model.folders,
    pages: model.pages,
    activePageId: model.activePageId,
    activeView: model.activeView,
  })
}

function commitAndSave<
  const C extends ReadonlyArray<Command.Command<AppMessage | Component.Noop, unknown>>,
>($: AppStep, patch: Partial<AppModel>, ...extraCmds: C) {
  const next: AppModel = {
    ...$.model,
    ...patch,
    savePending: false,
    saveStatus: "saving",
  }

  return $.set(next).run(saveWorkspaceCmd(next), ...extraCmds)
}

function finishSave($: AppStep, patch: Partial<AppModel> = {}) {
  const shouldRefresh = $.model.pendingRemoteRefresh && !$.model.savePending

  const next: AppModel = {
    ...$.model,
    ...patch,
    saveStatus: "saved",
    pendingRemoteRefresh: shouldRefresh ? false : $.model.pendingRemoteRefresh,
  }

  return shouldRefresh ? $.set(next).run(refreshWorkspaceCmd()) : next
}

function openFolderAncestors(
  folders: ReadonlyArray<Folder>,
  folderId: FolderId | null,
): ReadonlyArray<Folder> {
  if (folderId === null) return folders

  const ancestorIds = new Set(getFolderAncestors(folders, folderId).map((folder) => folder.id))

  if (ancestorIds.size === 0) return folders

  return folders.map((folder) =>
    ancestorIds.has(folder.id) && !folder.isOpen ? Folder.make({ ...folder, isOpen: true }) : folder,
  )
}

function hasPendingLocalEdit(model: AppModel): boolean {
  return model.savePending || model.saveStatus === "saving" || model.conflict !== null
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

function saveWorkspaceCmd(model: AppModel) {
  return SaveWorkspace.make({
    snapshot: snapshotOf(model),
    pageId: model.activePageId,
    expectedVersion: versionOfPage(model, model.activePageId),
  }).pipe(Command.map((outcome) => AppMessage.CompletedSave({ outcome })))
}
