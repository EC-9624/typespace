import { Effect, Schema } from "effect"
import { Command, UiSchema } from "effect/ui"
import {
  DirectoryLayout,
  Folder,
  FolderId,
  Page,
  PageId,
  Theme,
  WorkspaceView,
  defaultEmptyDoc,
  defaultFileKind,
  directoryView,
  fileView,
  rootDirectoryView,
  seedFolders,
  seedPages,
} from "../../../shared/domain/document.ts"
import { canMoveFolderInto, getFolderAncestors } from "../../../shared/domain/filesystem.ts"
import {
  PageVersionEntry,
  VersionConflictInfo,
  WorkspaceLoadResult,
  WorkspaceSaveOutcome,
  WorkspaceSnapshot,
  WorkspaceSyncService,
} from "../../../shared/domain/workspace.ts"
import {
  ActiveBlockInfo,
  ActiveLinkInfo,
  EditorAction,
  EditorEvent,
  SelectionBubbleInfo,
  SlashPickerInfo,
} from "../../editor/contract.ts"
import { WorkspaceEvent } from "../../services/workspace-events.ts"
import { ConnectionStatus, SaveStatus } from "../features/header/header.ts"

export const SAVE_DEBOUNCE_MS = 600

export const UndoTarget = Schema.TaggedUnion({
  Page: {
    page: Page,
    index: Schema.Finite,
    fallbackPageId: Schema.NullOr(PageId),
  },
  Folder: {
    folder: Folder,
    index: Schema.Finite,
    reparentedTo: Schema.NullOr(FolderId),
    childFolderIds: Schema.Array(FolderId),
    childPageIds: Schema.Array(PageId),
  },
})

export const UndoEntry = Schema.Struct({
  label: Schema.String,
  target: UndoTarget,
  activePageId: PageId,
  activeView: WorkspaceView,
})

export const AppModel = Schema.Struct({
  theme: Theme,
  hydrated: Schema.Boolean,
  sidebarOpen: Schema.Boolean,
  mobileViewport: Schema.Boolean,
  titleFocusSeq: Schema.Finite,
  autoFocusEditorPageId: Schema.NullOr(PageId),
  headerScrolled: Schema.Boolean,
  saveStatus: SaveStatus,
  savePending: Schema.Boolean,
  saveInFlight: Schema.Boolean,
  saveQueued: Schema.Boolean,
  dirtyPageId: Schema.NullOr(PageId),
  connectionStatus: ConnectionStatus,
  pendingRemoteRefresh: Schema.Boolean,
  folders: Schema.Array(Folder),
  pages: Schema.Array(Page),
  pageVersions: Schema.Array(PageVersionEntry),
  conflict: Schema.NullOr(VersionConflictInfo),
  activePageId: PageId,
  activeView: WorkspaceView,
  directoryLayout: DirectoryLayout,
  searchOpen: Schema.Boolean,
  undoEntry: Schema.NullOr(UndoEntry),
  bubble: Schema.NullOr(SelectionBubbleInfo),
  activeLink: Schema.NullOr(ActiveLinkInfo),
  slash: Schema.NullOr(SlashPickerInfo),
  activeBlock: Schema.NullOr(ActiveBlockInfo),
})

export interface AppModel extends Schema.Schema.Type<typeof AppModel> {}

// Each key becomes a constructor returning `{ _tag: key, ...args }` (no args needed for `{}` cases).
// `AppShell.make({ update })` dispatches incoming messages via `update[msg._tag]($, msg)`.
export const AppMessage = UiSchema.TaggedEnum({
  LoadedWorkspace: { loaded: WorkspaceLoadResult },
  ReceivedWorkspaceEvent: { event: WorkspaceEvent },
  RefreshedRemoteWorkspace: { loaded: WorkspaceLoadResult },
  FlushedDebouncedSave: {},
  CompletedSave: { outcome: WorkspaceSaveOutcome },
  ResolvedConflictReload: {},
  ResolvedConflictKeepLocal: {},
  RequestedSaveNow: {},
  ClickedToggleTheme: {},
  ClickedToggleSidebar: {},
  ChangedViewportMode: { mobile: Schema.Boolean },
  SelectedPage: { pageId: PageId },
  SelectedDirectory: { folderId: Schema.NullOr(FolderId) },
  ChangedDirectoryLayout: { layout: DirectoryLayout },
  ToggledFolder: { folderId: FolderId },
  CreatedFolder: {
    id: FolderId,
    name: Schema.NonEmptyString,
    parentId: Schema.NullOr(FolderId),
  },
  ClickedCreatePage: {
    folderId: Schema.NullOr(FolderId),
    title: Schema.optionalKey(Schema.String),
  },
  RenamedFolder: { folderId: FolderId, name: Schema.NonEmptyString },
  RenamedPage: { pageId: PageId, title: Schema.String },
  DuplicatedPage: { pageId: PageId },
  DeletedPage: { pageId: PageId },
  DeletedFolder: { folderId: FolderId },
  MovedPageToFolder: { pageId: PageId, folderId: Schema.NullOr(FolderId) },
  MovedFolderToParent: { folderId: FolderId, parentId: Schema.NullOr(FolderId) },
  ReorderedPage: {
    pageId: PageId,
    targetPageId: PageId,
    position: Schema.Literals(["before", "after"]),
  },
  ReorderedFolder: {
    folderId: FolderId,
    targetFolderId: FolderId,
    position: Schema.Literals(["before", "after"]),
  },
  ChangedPageTitle: { value: Schema.String },
  ReceivedEditorEvent: { event: EditorEvent },
  ScrolledWorkspace: { top: Schema.Finite },
  DispatchedEditorAction: {
    action: EditorAction,
    clearSlash: Schema.optionalKey(Schema.Boolean),
  },
  ClosedSlashPicker: {},
  OpenedSearchPalette: {},
  ClosedSearchPalette: {},
  ClickedUndoDelete: {},
  DismissedUndoToast: {},
})

export type AppMessage = typeof AppMessage.Type

export class LoadWorkspace extends Command.Service<LoadWorkspace>()("Typespace.LoadWorkspace", {
  mode: "switch",
  success: WorkspaceLoadResult,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const sync = yield* WorkspaceSyncService

      return () =>
        sync.load.pipe(
          Effect.catchTag("WorkspaceStorageError", (cause) =>
            Effect.logWarning("Workspace load failed", cause).pipe(
              Effect.as(WorkspaceLoadResult.make({ snapshot: null, versions: [] })),
            ),
          ),
        )
    }),
  )
}

// `mode: "switch"` auto-cancels any previous 600ms debounce when a newer keystroke arrives.
export const ScheduleDebouncedSave = Command.make(
  "Typespace.ScheduleDebouncedSave",
  { mode: "switch" },
  () => Effect.sleep(`${SAVE_DEBOUNCE_MS} millis`).pipe(Effect.as(AppMessage.FlushedDebouncedSave())),
)

// `Command.Service` bridges pure `update` transitions to async Effect services.
export class SaveWorkspace extends Command.Service<SaveWorkspace>()("Typespace.SaveWorkspace", {
  args: {
    snapshot: WorkspaceSnapshot,
    pageId: PageId,
    expectedVersion: Schema.Finite,
  },
  mode: "switch",
  success: WorkspaceSaveOutcome,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const sync = yield* WorkspaceSyncService

      return (args) =>
        sync
          .save({
            snapshot: args.snapshot,
            pageId: args.pageId,
            expectedVersion: args.expectedVersion,
          })
          .pipe(
            Effect.catchTag("WorkspaceStorageError", (cause) =>
              Effect.logWarning("Workspace save failed", cause).pipe(
                Effect.as(WorkspaceSaveOutcome.cases.SaveFailed.make({ reason: cause.operation })),
              ),
            ),
          )
    }),
  )
}

// `mode: "switch"` resets the 5.5s auto-dismiss timer if another delete happens before it expires.
export const ScheduleUndoDismiss = Command.make("Typespace.ScheduleUndoDismiss", { mode: "switch" }, () =>
  Effect.sleep("5500 millis").pipe(Effect.as(AppMessage.DismissedUndoToast())),
)

const fallbackSeedPage =
  seedPages[0] ??
  Page.make({
    id: PageId.make("page-1"),
    folderId: null,
    kind: defaultFileKind,
    title: "",
    doc: defaultEmptyDoc(),
  })

function readInitialTheme(): Theme {
  if (typeof document === "undefined") return "light"

  return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light"
}

export function buildInitialModel(): AppModel {
  const initialPageId = fallbackSeedPage.id

  return {
    theme: readInitialTheme(),
    hydrated: false,
    sidebarOpen: true,
    mobileViewport: false,
    titleFocusSeq: 0,
    autoFocusEditorPageId: null,
    headerScrolled: false,
    saveStatus: "idle",
    savePending: false,
    saveInFlight: false,
    saveQueued: false,
    dirtyPageId: null,
    connectionStatus: "silent",
    pendingRemoteRefresh: false,
    folders: [...seedFolders],
    pages: [...seedPages],
    pageVersions: seedPages.map((page) => PageVersionEntry.make({ pageId: page.id, version: 1 })),
    conflict: null,
    activePageId: initialPageId,
    activeView: fileView(initialPageId),
    directoryLayout: "list",
    searchOpen: false,
    undoEntry: null,
    bubble: null,
    activeLink: null,
    slash: null,
    activeBlock: null,
  }
}

export function withPageVersion(
  versions: ReadonlyArray<PageVersionEntry>,
  pageId: PageId,
  version: number,
): Array<PageVersionEntry> {
  const exists = versions.some((entry) => entry.pageId === pageId)

  if (!exists) {
    return [...versions, PageVersionEntry.make({ pageId, version })]
  }

  return versions.map((entry) =>
    entry.pageId === pageId ? PageVersionEntry.make({ pageId, version }) : entry,
  )
}

export function findActivePage(model: AppModel): Page {
  return (
    model.pages.find((page) => page.id === model.activePageId) ??
    model.pages[0] ??
    fallbackSeedPage
  )
}

export function snapshotOf(model: AppModel): WorkspaceSnapshot {
  return WorkspaceSnapshot.make({
    theme: model.theme,
    folders: model.folders,
    pages: model.pages,
    activePageId: model.activePageId,
    activeView: model.activeView,
    directoryLayout: model.directoryLayout,
  })
}

export function resolveActiveView(
  view: WorkspaceView | undefined,
  folders: ReadonlyArray<Folder>,
  pages: ReadonlyArray<Page>,
  fallbackPageId: PageId,
): WorkspaceView {
  if (view === undefined) return fileView(fallbackPageId)

  return WorkspaceView.match(view, {
    Directory: (dir) => {
      if (dir.folderId === null) return rootDirectoryView()

      return folders.some((folder) => folder.id === dir.folderId)
        ? directoryView(dir.folderId)
        : rootDirectoryView()
    },
    File: (file) =>
      pages.some((page) => page.id === file.pageId)
        ? fileView(file.pageId)
        : fileView(fallbackPageId),
  })
}

export function updateById<Item extends { readonly id: string }>(
  items: ReadonlyArray<Item>,
  id: Item["id"],
  updater: (item: Item) => Item,
): Array<Item> {
  return items.map((item) => (item.id === id ? updater(item) : item))
}

export function reorderPageInList(
  pages: ReadonlyArray<Page>,
  pageId: PageId,
  targetPageId: PageId,
  position: "before" | "after",
): Array<Page> | null {
  return moveById(pages, pageId, targetPageId, position, (source, target) =>
    Page.make({ ...source, folderId: target.folderId }),
  )
}

export function openFolderAncestors(
  folders: ReadonlyArray<Folder>,
  folderId: FolderId | null,
): Array<Folder> {
  if (folderId === null) return [...folders]

  const ancestorIds = new Set(getFolderAncestors(folders, folderId).map((folder) => folder.id))

  if (ancestorIds.size === 0) return [...folders]

  return folders.map((folder) =>
    ancestorIds.has(folder.id) && !folder.isOpen ? Folder.make({ ...folder, isOpen: true }) : folder,
  )
}

export function moveFolderToParent(
  folders: ReadonlyArray<Folder>,
  folderId: FolderId,
  parentId: FolderId | null,
): Array<Folder> | null {
  if (!canMoveFolderInto(folders, folderId, parentId)) return null

  const current = folders.find((folder) => folder.id === folderId)

  if (!current || current.parentId === parentId) return null

  const reparented = folders.map((folder) =>
    folder.id === folderId ? Folder.make({ ...folder, parentId }) : folder,
  )

  return openFolderAncestors(reparented, parentId)
}

export function reorderFolderInList(
  folders: ReadonlyArray<Folder>,
  folderId: FolderId,
  targetFolderId: FolderId,
  position: "before" | "after",
): Array<Folder> | null {
  const target = folders.find((folder) => folder.id === targetFolderId)

  if (!target || !canMoveFolderInto(folders, folderId, target.parentId)) return null

  return moveById(folders, folderId, targetFolderId, position, (source, dest) =>
    Folder.make({ ...source, parentId: dest.parentId }),
  )
}

function moveById<Item extends { readonly id: string }>(
  items: ReadonlyArray<Item>,
  sourceId: string,
  targetId: string,
  position: "before" | "after",
  transform: (source: Item, target: Item) => Item,
): Array<Item> | null {
  if (sourceId === targetId) return null

  const source = items.find((item) => item.id === sourceId)
  const target = items.find((item) => item.id === targetId)

  if (!source || !target) return null

  const remaining = items.filter((item) => item.id !== sourceId)
  const targetIdx = remaining.findIndex((item) => item.id === targetId)

  if (targetIdx === -1) return null

  const insertAt = position === "before" ? targetIdx : targetIdx + 1
  const next = [...remaining]
  next.splice(insertAt, 0, transform(source, target))

  return next
}
