import { Effect, Stream } from "effect"

import { Command, Component, Subscription } from "effect/ui"

import { Html } from "effect/ui/html"

import {
  Folder,
  Page,
  PageId,
  defaultEmptyDoc,
} from "@typespace/shared/domain/document"

import { WorkspaceSaveOutcome } from "@typespace/shared/domain/workspace"

import { EditorAction, EditorEvent } from "../../editor/contract.ts"

import { WorkspaceEvent, WorkspaceEventsClient } from "../../services/workspace-events.ts"

import { EditorOverlays, EditorOverlaysEvents } from "../features/editor-overlays/editor-overlays.ts"

import { Header, HeaderEvents } from "../features/header/header.ts"

import { SearchPalette, SearchPaletteEvents } from "../features/search-palette/search-palette.ts"

import { Sidebar, SidebarEvents } from "../features/sidebar/sidebar.ts"

import { DispatchEditorAction } from "../mount/editor-mount.ts"

import { renderAppShellView } from "./app-shell-view.ts"

import {
  AppMessage,
  AppModel,
  LoadWorkspace,
  RefreshWorkspace,
  SaveWorkspace,
  ScheduleDebouncedSave,
  ScheduleUndoDismiss,
  UndoEntry,
  buildInitialModel,
  findActivePage,
  findPageById,
  rebuildPage,
  reorderFolderInList,
  reorderPageInList,
  snapshotOf,
  updatePageInList,
  versionOfPage,
  withPageVersion,
} from "./app-model.ts"

import { appShellShortcuts } from "./shortcuts.ts"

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
      sidebar: Component.child(Sidebar, {
        props: {
          theme: $.model.theme,
          folders: $.model.folders,
          pages: $.model.pages,
          activePageId: activePage.id,
          dismissMenus: $.model.searchOpen,
        },
        onEmit: (event): typeof AppMessage.Type =>
          SidebarEvents.match(event, {
            SelectedPage: (ev) => AppMessage.SelectedPage({ pageId: ev.pageId }),
            ToggledFolder: (ev) => AppMessage.ToggledFolder({ folderId: ev.folderId }),
            CreatedFolder: (ev) => AppMessage.CreatedFolder({ id: ev.id, name: ev.name }),
            CreatedPage: (ev) => AppMessage.ClickedCreatePage({ folderId: ev.folderId }),
            RenamedFolder: (ev) => AppMessage.RenamedFolder({ folderId: ev.folderId, name: ev.name }),
            RenamedPage: (ev) => AppMessage.RenamedPage({ pageId: ev.pageId, title: ev.title }),
            DuplicatedPage: (ev) => AppMessage.DuplicatedPage({ pageId: ev.pageId }),
            DeletedPage: (ev) => AppMessage.DeletedPage({ pageId: ev.pageId }),
            DeletedFolder: (ev) => AppMessage.DeletedFolder({ folderId: ev.folderId }),
            MovedPageToFolder: (ev) =>
              AppMessage.MovedPageToFolder({ pageId: ev.pageId, folderId: ev.folderId }),
            ReorderedPage: (ev) =>
              AppMessage.ReorderedPage({
                pageId: ev.pageId,
                targetPageId: ev.targetPageId,
                position: ev.position,
              }),
            ReorderedFolder: (ev) =>
              AppMessage.ReorderedFolder({
                folderId: ev.folderId,
                targetFolderId: ev.targetFolderId,
                position: ev.position,
              }),
            OpenedSearch: () => AppMessage.OpenedSearchPalette(),
            ToggledTheme: () => AppMessage.ClickedToggleTheme(),
          }),
      }),
      header: Component.child(Header, {
        props: {
          page: activePage,
          folders: $.model.folders,
          scrolled: $.model.headerScrolled,
          sidebarOpen: $.model.sidebarOpen,
          saveStatus: $.model.saveStatus,
          connectionStatus: $.model.connectionStatus,
        },
        onEmit: (event): typeof AppMessage.Type =>
          HeaderEvents.match(event, {
            ToggledSidebar: () => AppMessage.ClickedToggleSidebar(),
            OpenedSearch: () => AppMessage.OpenedSearchPalette(),
            RetriedSave: () => AppMessage.RequestedSaveNow(),
          }),
      }),
      editorOverlays: Component.child(EditorOverlays, {
        key: activePage.id,
        props: {
          bubble: $.model.bubble,
          activeLink: $.model.activeLink,
          slash: $.model.slash,
          activeBlock: $.model.activeBlock,
          shortcutsEnabled: !$.model.searchOpen,
        },
        onEmit: (event): typeof AppMessage.Type =>
          EditorOverlaysEvents.match(event, {
            ToggledMark: (ev) => AppMessage.ToggledInlineMark({ mark: ev.mark }),
            SubmittedLink: (ev) => AppMessage.SubmittedLink({ href: ev.href }),
            RemovedLink: () => AppMessage.RemovedLink(),
            AddedBlock: (ev) => AppMessage.ClickedAddBlock({ blockIndex: ev.blockIndex }),
            SelectedSlashItem: (ev) =>
              AppMessage.SelectedSlashItem({ kind: ev.kind, from: ev.from, to: ev.to }),
            ClosedSlash: () => AppMessage.ClosedSlashPicker(),
            ConvertedBlock: (ev) =>
              AppMessage.ConvertedBlock({ blockIndex: ev.blockIndex, kind: ev.kind }),
            MovedBlock: (ev) =>
              AppMessage.MovedBlock({ blockIndex: ev.blockIndex, direction: ev.direction }),
            DuplicatedBlock: (ev) => AppMessage.DuplicatedBlock({ blockIndex: ev.blockIndex }),
            DeletedBlock: (ev) => AppMessage.DeletedBlock({ blockIndex: ev.blockIndex }),
          }),
      }),
      searchPalette:
        $.model.searchOpen &&
        Component.child(SearchPalette, {
          props: {
            pages: $.model.pages,
            folders: $.model.folders,
            activePageId: activePage.id,
          },
          onEmit: (event): typeof AppMessage.Type =>
            SearchPaletteEvents.match(event, {
              SelectedPage: (ev) => AppMessage.SelectedPage({ pageId: ev.pageId }),
              CreatedPage: (ev) =>
                AppMessage.ClickedCreatePage({ folderId: null, title: ev.title }),
              Closed: () => AppMessage.ClosedSearchPalette(),
            }),
        }),
    }
  },
}).make({
  subscriptions: (ctx) => [appShellShortcuts(ctx.model), workspaceEventsSubscription],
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
      const activePage = findPageById(loadedPages, preferredId) ?? loadedPages[0]!
      const samePageId = activePage.id === $.model.activePageId

      const nextModel: AppModel = {
        ...$.model,
        theme: snapshot.theme,
        folders: [...loadedFolders],
        pages: [...loadedPages],
        pageVersions:
          payload.loaded.versions.length > 0 ? [...payload.loaded.versions] : $.model.pageVersions,
        activePageId: activePage.id,
        saveStatus: "idle",
        savePending: false,
      }

      if (samePageId) {
        return $.set(nextModel).run(
          DispatchEditorAction.make({
            action: EditorAction.cases.LoadDoc.make({ doc: activePage.doc }),
          }),
        )
      }

      return nextModel
    },
    ReceivedWorkspaceEvent: ($, payload) =>
      WorkspaceEvent.match(payload.event, {
        Connected: () => {
          const wasDisconnected =
            $.model.connectionStatus === "reconnecting" || $.model.connectionStatus === "offline"

          if (!wasDisconnected) {
            return $.evolve({ connectionStatus: "connected" })
          }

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
          pendingRemoteRefresh: true,
        })
      }

      const nextActive = remoteActive ?? loadedPages[0]!
      const samePageId = nextActive.id === $.model.activePageId

      const activeDocChanged =
        samePageId && JSON.stringify(currentActive.doc) !== JSON.stringify(nextActive.doc)

      const nextModel: AppModel = {
        ...$.model,
        folders: [...loadedFolders],
        pages: [...loadedPages],
        pageVersions:
          payload.loaded.versions.length > 0 ? [...payload.loaded.versions] : $.model.pageVersions,
        activePageId: nextActive.id,
        pendingRemoteRefresh: false,
      }

      if (activeDocChanged) {
        return $.set(nextModel).run(
          DispatchEditorAction.make({
            action: EditorAction.cases.LoadDoc.make({ doc: nextActive.doc }),
          }),
        )
      }

      return nextModel
    },
    CompletedSave: ($, payload) =>
      WorkspaceSaveOutcome.match(payload.outcome, {
        LocalSaved: () => {
          const shouldRefresh = $.model.pendingRemoteRefresh && !$.model.savePending

          const next: AppModel = {
            ...$.model,
            saveStatus: "saved",
            pendingRemoteRefresh: shouldRefresh ? false : $.model.pendingRemoteRefresh,
          }

          return shouldRefresh ? $.set(next).run(refreshWorkspaceCmd()) : next
        },
        Synced: (synced) => {
          const shouldRefresh = $.model.pendingRemoteRefresh && !$.model.savePending
          const withPrimary = withPageVersion($.model.pageVersions, synced.pageId, synced.draftVersion)
          const extras = synced.updatedVersions ?? []

          const nextVersions = extras.reduce(
            (acc, entry) => withPageVersion(acc, entry.pageId, entry.version),
            withPrimary,
          )

          const next: AppModel = {
            ...$.model,
            saveStatus: "saved",
            conflict: null,
            pageVersions: nextVersions,
            pendingRemoteRefresh: shouldRefresh ? false : $.model.pendingRemoteRefresh,
          }

          return shouldRefresh ? $.set(next).run(refreshWorkspaceCmd()) : next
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
        pages: updatePageInList($.model.pages, conflict.pageId, (page) =>
          rebuildPage(page, { doc: conflict.serverDoc }),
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

      return $.set(next).run(
        DispatchEditorAction.make({
          action: EditorAction.cases.LoadDoc.make({ doc: conflict.serverDoc }),
        }),
      )
    },
    ResolvedConflictKeepLocal: ($) => {
      const conflict = $.model.conflict

      if (conflict === null) return $.model

      const next: AppModel = {
        ...$.model,
        pageVersions: withPageVersion(
          $.model.pageVersions,
          conflict.pageId,
          conflict.serverVersion,
        ),
        conflict: null,
        saveStatus: "saving",
        savePending: false,
      }

      return $.set(next).run(saveWorkspaceCmd(next))
    },
    FlushedDebouncedSave: ($) => {
      if (!$.model.savePending) return $.model

      const next: AppModel = {
        ...$.model,
        savePending: false,
        saveStatus: "saving",
      }

      return $.set(next).run(saveWorkspaceCmd(next))
    },
    RequestedSaveNow: ($) =>
      $.evolve({ savePending: false, saveStatus: "saving" }).run(saveWorkspaceCmd($.model)),
    // --- Workspace Chrome, Folders & Pages ---
    ClickedToggleTheme: ($) => {
      const next: AppModel = {
        ...$.model,
        theme: $.model.theme === "light" ? "dark" : "light",
        savePending: false,
        saveStatus: "saving",
      }

      return $.set(next).run(saveWorkspaceCmd(next))
    },
    ClickedToggleSidebar: ($) => $.evolve({ sidebarOpen: (open) => !open }),
    ChangedViewportMode: ($, payload) =>
      $.evolve({
        mobileViewport: payload.mobile,
        sidebarOpen: payload.mobile ? false : $.model.sidebarOpen,
      }),
    SelectedPage: ($, payload) => {
      const target = findPageById($.model.pages, payload.pageId)

      if (!target) return $.model

      const nextSidebarOpen = $.model.mobileViewport ? false : $.model.sidebarOpen

      if (target.id === $.model.activePageId) {
        return $.evolve({
          searchOpen: false,
          sidebarOpen: nextSidebarOpen,
        })
      }

      const next: AppModel = {
        ...$.model,
        searchOpen: false,
        sidebarOpen: nextSidebarOpen,
        activePageId: target.id,
        savePending: false,
        saveStatus: "saving",
        bubble: null,
        activeLink: null,
        slash: null,
        activeBlock: null,
      }

      return $.set(next).run(saveWorkspaceCmd(next))
    },
    ToggledFolder: ($, payload) => {
      const next: AppModel = {
        ...$.model,
        folders: $.model.folders.map((folder) =>
          folder.id === payload.folderId
            ? Folder.make({ id: folder.id, name: folder.name, isOpen: !folder.isOpen })
            : folder,
        ),
        savePending: false,
        saveStatus: "saving",
      }

      return $.set(next).run(saveWorkspaceCmd(next))
    },
    CreatedFolder: ($, payload) => {
      const folder = Folder.make({
        id: payload.id,
        name: payload.name,
        isOpen: true,
      })

      const next: AppModel = {
        ...$.model,
        folders: [...$.model.folders, folder],
        savePending: false,
        saveStatus: "saving",
      }

      return $.set(next).run(saveWorkspaceCmd(next))
    },
    ClickedCreatePage: ($, payload) => {
      const pageId = PageId.make(`page-${crypto.randomUUID()}`)
      const explicitTitle = payload.title?.trim() ?? ""

      const created = Page.make({
        id: pageId,
        folderId: payload.folderId,
        title: explicitTitle,
        doc: defaultEmptyDoc(),
      })

      const nextFolders =
        payload.folderId !== null
          ? $.model.folders.map((folder) =>
              folder.id === payload.folderId
                ? Folder.make({ id: folder.id, name: folder.name, isOpen: true })
                : folder,
            )
          : $.model.folders

      const next: AppModel = {
        ...$.model,
        searchOpen: false,
        sidebarOpen: $.model.mobileViewport ? false : $.model.sidebarOpen,
        titleFocusSeq: explicitTitle.length === 0 ? $.model.titleFocusSeq + 1 : $.model.titleFocusSeq,
        folders: [...nextFolders],
        pages: [created, ...$.model.pages],
        activePageId: created.id,
        bubble: null,
        activeLink: null,
        slash: null,
        activeBlock: null,
        savePending: false,
        saveStatus: "saving",
      }

      if (explicitTitle.length > 0) {
        return $.set(next).run(
          saveWorkspaceCmd(next),
          DispatchEditorAction.make({ action: EditorAction.cases.FocusStart.make({}) }),
        )
      }

      return $.set(next).run(saveWorkspaceCmd(next))
    },
    RenamedFolder: ($, payload) => {
      const next: AppModel = {
        ...$.model,
        folders: $.model.folders.map((folder) =>
          folder.id === payload.folderId
            ? Folder.make({ id: folder.id, name: payload.name, isOpen: folder.isOpen })
            : folder,
        ),
        savePending: false,
        saveStatus: "saving",
      }

      return $.set(next).run(saveWorkspaceCmd(next))
    },
    RenamedPage: ($, payload) => {
      const next: AppModel = {
        ...$.model,
        pages: updatePageInList($.model.pages, payload.pageId, (page) =>
          rebuildPage(page, { title: payload.title }),
        ),
        savePending: false,
        saveStatus: "saving",
      }

      return $.set(next).run(saveWorkspaceCmd(next))
    },
    DuplicatedPage: ($, payload) => {
      const source = findPageById($.model.pages, payload.pageId)

      if (!source) return $.model

      const duplicate = Page.make({
        id: PageId.make(`page-${crypto.randomUUID()}`),
        folderId: source.folderId,
        title: source.title.trim().length > 0 ? `${source.title} (Copy)` : "Untitled (Copy)",
        doc: source.doc,
      })

      const next: AppModel = {
        ...$.model,
        pages: [duplicate, ...$.model.pages],
        activePageId: duplicate.id,
        savePending: false,
        saveStatus: "saving",
      }

      return $.set(next).run(saveWorkspaceCmd(next))
    },
    DeletedPage: ($, payload) => {
      const target = findPageById($.model.pages, payload.pageId)

      if (!target) return $.model

      const title = target.title.trim().length > 0 ? target.title : "Untitled"

      const undoEntry = UndoEntry.make({
        label: `Deleted "${title}"`,
        folders: $.model.folders,
        pages: $.model.pages,
        activePageId: $.model.activePageId,
      })

      const remaining = $.model.pages.filter((page) => page.id !== payload.pageId)

      const fallbackPages =
        remaining.length > 0
          ? remaining
          : [
              Page.make({
                id: PageId.make(`page-${crypto.randomUUID()}`),
                folderId: null,
                title: "Untitled",
                doc: defaultEmptyDoc(),
              }),
            ]

      const nextActivePage =
        $.model.activePageId === payload.pageId
          ? fallbackPages[0]!
          : findPageById(fallbackPages, $.model.activePageId) ?? fallbackPages[0]!

      const next: AppModel = {
        ...$.model,
        pages: [...fallbackPages],
        activePageId: nextActivePage.id,
        undoEntry,
        savePending: false,
        saveStatus: "saving",
      }

      return $.set(next).run(saveWorkspaceCmd(next), ScheduleUndoDismiss.make())
    },
    DeletedFolder: ($, payload) => {
      const target = $.model.folders.find((folder) => folder.id === payload.folderId)

      if (!target) return $.model

      const undoEntry = UndoEntry.make({
        label: `Deleted folder "${target.name}"`,
        folders: $.model.folders,
        pages: $.model.pages,
        activePageId: $.model.activePageId,
      })

      const next: AppModel = {
        ...$.model,
        folders: $.model.folders.filter((folder) => folder.id !== payload.folderId),
        pages: $.model.pages.map((page) =>
          page.folderId === payload.folderId ? rebuildPage(page, { folderId: null }) : page,
        ),
        undoEntry,
        savePending: false,
        saveStatus: "saving",
      }

      return $.set(next).run(saveWorkspaceCmd(next), ScheduleUndoDismiss.make())
    },
    MovedPageToFolder: ($, payload) => {
      const next: AppModel = {
        ...$.model,
        folders:
          payload.folderId !== null
            ? $.model.folders.map((folder) =>
                folder.id === payload.folderId
                  ? Folder.make({ id: folder.id, name: folder.name, isOpen: true })
                  : folder,
              )
            : $.model.folders,
        pages: updatePageInList($.model.pages, payload.pageId, (page) =>
          rebuildPage(page, { folderId: payload.folderId }),
        ),
        savePending: false,
        saveStatus: "saving",
      }

      return $.set(next).run(saveWorkspaceCmd(next))
    },
    ReorderedPage: ($, payload) => {
      const targetPage = findPageById($.model.pages, payload.targetPageId)

      if (!targetPage || payload.pageId === payload.targetPageId) return $.model

      const targetFolderId = targetPage.folderId

      const next: AppModel = {
        ...$.model,
        folders:
          targetFolderId !== null
            ? $.model.folders.map((folder) =>
                folder.id === targetFolderId
                  ? Folder.make({ id: folder.id, name: folder.name, isOpen: true })
                  : folder,
              )
            : $.model.folders,
        pages: reorderPageInList(
          $.model.pages,
          payload.pageId,
          payload.targetPageId,
          payload.position,
        ),
        savePending: false,
        saveStatus: "saving",
      }

      return $.set(next).run(saveWorkspaceCmd(next))
    },
    ReorderedFolder: ($, payload) => {
      if (payload.folderId === payload.targetFolderId) return $.model

      const next: AppModel = {
        ...$.model,
        folders: reorderFolderInList(
          $.model.folders,
          payload.folderId,
          payload.targetFolderId,
          payload.position,
        ),
        savePending: false,
        saveStatus: "saving",
      }

      return $.set(next).run(saveWorkspaceCmd(next))
    },
    // --- Editor Content & ProseMirror Commands ---
    ChangedPageTitle: ($, payload) => {
      const next: AppModel = {
        ...$.model,
        pages: updatePageInList($.model.pages, $.model.activePageId, (page) =>
          rebuildPage(page, { title: payload.value }),
        ),
        savePending: true,
        saveStatus: $.model.saveStatus === "error" ? "error" : "idle",
      }

      return $.set(next).run(ScheduleDebouncedSave.make())
    },
    ReceivedEditorEvent: ($, payload) =>
      EditorEvent.match(payload.event, {
        DocChanged: (docEvent) => {
          const next: AppModel = {
            ...$.model,
            pages: updatePageInList($.model.pages, $.model.activePageId, (page) =>
              rebuildPage(page, { doc: docEvent.doc }),
            ),
            savePending: true,
            saveStatus: $.model.saveStatus === "error" ? "error" : "idle",
          }

          return $.set(next).run(ScheduleDebouncedSave.make())
        },
        SelectionChanged: (selEvent) =>
          $.evolve({
            bubble: selEvent.bubble,
            activeLink: selEvent.activeLink ?? null,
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
    ToggledInlineMark: ($, payload) =>
      $.run(
        DispatchEditorAction.make({
          action: EditorAction.cases.ToggleMark.make({ mark: payload.mark }),
        }),
      ),
    SubmittedLink: ($, payload) =>
      $.run(
        DispatchEditorAction.make({
          action: EditorAction.cases.SetLink.make({ href: payload.href.trim() }),
        }),
      ),
    RemovedLink: ($) =>
      $.run(
        DispatchEditorAction.make({
          action: EditorAction.cases.SetLink.make({ href: "" }),
        }),
      ),
    ClickedAddBlock: ($, payload) =>
      $.evolve({ slash: null }).run(
        DispatchEditorAction.make({
          action: EditorAction.cases.InsertBlock.make({
            kind: "paragraph",
            afterBlockIndex: payload.blockIndex,
          }),
        }),
      ),
    SelectedSlashItem: ($, payload) =>
      $.evolve({ slash: null }).run(
        DispatchEditorAction.make({
          action: EditorAction.cases.ApplySlashItem.make({
            kind: payload.kind,
            from: payload.from,
            to: payload.to,
          }),
        }),
      ),
    ClosedSlashPicker: ($) => $.evolve({ slash: null }),
    ConvertedBlock: ($, payload) =>
      $.run(
        DispatchEditorAction.make({
          action: EditorAction.cases.SetBlockType.make({
            kind: payload.kind,
            blockIndex: payload.blockIndex,
          }),
        }),
      ),
    MovedBlock: ($, payload) =>
      $.run(
        DispatchEditorAction.make({
          action: EditorAction.cases.MoveBlock.make({
            blockIndex: payload.blockIndex,
            direction: payload.direction,
          }),
        }),
      ),
    DuplicatedBlock: ($, payload) =>
      $.run(
        DispatchEditorAction.make({
          action: EditorAction.cases.DuplicateBlock.make({ blockIndex: payload.blockIndex }),
        }),
      ),
    DeletedBlock: ($, payload) =>
      $.run(
        DispatchEditorAction.make({
          action: EditorAction.cases.DeleteBlock.make({ blockIndex: payload.blockIndex }),
        }),
      ),
    FocusedEditorStart: ($) =>
      $.run(
        DispatchEditorAction.make({
          action: EditorAction.cases.FocusStart.make({}),
        }),
      ),
    FocusedPageTitle: ($) =>
      $.evolve({
        titleFocusSeq: $.model.titleFocusSeq + 1,
      }),
    ClickedCanvasTail: ($) =>
      $.run(
        DispatchEditorAction.make({
          action: EditorAction.cases.FocusEnd.make({}),
        }),
      ),
    // --- Overlays & Undo Toast ---
    OpenedSearchPalette: ($) =>
      $.evolve({
        searchOpen: true,
      }),
    ClosedSearchPalette: ($) => $.evolve({ searchOpen: false }),
    ClickedUndoDelete: ($) => {
      const entry = $.model.undoEntry

      if (entry === null) return $.model

      const restoredPage = findPageById(entry.pages, entry.activePageId) ?? entry.pages[0]!
      const samePageId = restoredPage.id === $.model.activePageId

      const next: AppModel = {
        ...$.model,
        folders: [...entry.folders],
        pages: [...entry.pages],
        activePageId: restoredPage.id,
        undoEntry: null,
        savePending: false,
        saveStatus: "saving",
      }

      const saveCmd = saveWorkspaceCmd(next)

      if (samePageId) {
        return $.set(next).run(
          saveCmd,
          DispatchEditorAction.make({
            action: EditorAction.cases.LoadDoc.make({ doc: restoredPage.doc }),
          }),
        )
      }

      return $.set(next).run(saveCmd)
    },
    DismissedUndoToast: ($) => $.evolve({ undoEntry: null }),
    PressedEscape: ($) => {
      if ($.model.searchOpen) return $.evolve({ searchOpen: false })

      return $.model
    },
  },
  view: (h, model) => renderAppShellView(h, model, h.children),
})

function hasPendingLocalEdit(model: AppModel): boolean {
  return model.savePending || model.saveStatus === "saving" || model.conflict !== null
}

function refreshWorkspaceCmd() {
  return RefreshWorkspace.make().pipe(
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
