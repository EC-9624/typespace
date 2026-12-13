import { Effect, Schema } from "effect"
import { Command, UiSchema } from "effect/ui"
import {
  Folder,
  FolderId,
  Page,
  PageId,
  Theme,
  seedFolders,
  seedPages,
} from "@typespace/shared/domain/document"
import { canMoveFolderInto } from "@typespace/shared/domain/filesystem"
import {
  DirectoryLayout,
  WorkspaceView,
  directoryView,
  fileView,
  rootDirectoryView,
} from "@typespace/shared/domain/views"
import {
  PageVersionEntry,
  VersionConflictInfo,
  WorkspaceLoadResult,
  WorkspaceSaveOutcome,
  WorkspaceSnapshot,
  WorkspaceSyncService,
} from "@typespace/shared/domain/workspace"
import {
  ActiveBlockInfo,
  ActiveLinkInfo,
  BlockKind,
  EditorEvent,
  MarkName,
  SelectionBubbleInfo,
  SlashPickerInfo,
} from "../../editor/contract.ts"
import { WorkspaceEvent } from "../../services/workspace-events.ts"
import { ConnectionStatus, SaveStatus } from "../features/header/header.ts"

export const SAVE_DEBOUNCE_MS = 600

export const UndoEntry = Schema.Struct({
  label: Schema.String,
  folders: Schema.Array(Folder),
  pages: Schema.Array(Page),
  activePageId: PageId,
  activeView: Schema.optionalKey(WorkspaceView),
})

export const AppModel = Schema.Struct({
  theme: Theme,
  sidebarOpen: Schema.Boolean,
  mobileViewport: Schema.Boolean,
  titleFocusSeq: Schema.Finite,
  headerScrolled: Schema.Boolean,
  saveStatus: SaveStatus,
  savePending: Schema.Boolean,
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
  ToggledInlineMark: { mark: MarkName },
  SubmittedLink: { href: Schema.String },
  RemovedLink: {},
  ClickedAddBlock: { blockIndex: Schema.Finite },
  SelectedSlashItem: { kind: BlockKind, from: Schema.Finite, to: Schema.Finite },
  ClosedSlashPicker: {},
  ConvertedBlock: { blockIndex: Schema.Finite, kind: BlockKind },
  MovedBlock: { blockIndex: Schema.Finite, direction: Schema.Literals(["up", "down"]) },
  DuplicatedBlock: { blockIndex: Schema.Finite },
  DeletedBlock: { blockIndex: Schema.Finite },
  FocusedEditorStart: {},
  FocusedPageTitle: {},
  ClickedCanvasTail: {},
  OpenedSearchPalette: {},
  ClosedSearchPalette: {},
  ClickedUndoDelete: {},
  DismissedUndoToast: {},
  PressedEscape: {},
})

const makeWorkspaceLoader = Effect.gen(function* () {
  const sync = yield* WorkspaceSyncService

  return () =>
    sync.load.pipe(
      Effect.catchTag("WorkspaceStorageError", () =>
        Effect.succeed(WorkspaceLoadResult.make({ snapshot: null, versions: [] })),
      ),
    )
})

export class LoadWorkspace extends Command.Service<LoadWorkspace>()("Typespace.LoadWorkspace", {
  success: WorkspaceLoadResult,
}) {
  static readonly layer = this.toLayer(makeWorkspaceLoader)
}

export class RefreshWorkspace extends Command.Service<RefreshWorkspace>()(
  "Typespace.RefreshWorkspace",
  {
    mode: "switch",
    success: WorkspaceLoadResult,
  },
) {
  static readonly layer = this.toLayer(makeWorkspaceLoader)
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

export function buildInitialModel(): AppModel {
  const initialPage = seedPages[0]
  const initialPageId = initialPage ? initialPage.id : PageId.make("page-1")

  return {
    theme: "light",
    sidebarOpen: true,
    mobileViewport: false,
    titleFocusSeq: 0,
    headerScrolled: false,
    saveStatus: "idle",
    savePending: false,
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

export function versionOfPage(model: AppModel, pageId: PageId): number {
  return model.pageVersions.find((entry) => entry.pageId === pageId)?.version ?? 1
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

export function findPageById(pages: ReadonlyArray<Page>, id: PageId): Page | undefined {
  return pages.find((page) => page.id === id)
}

export function findActivePage(model: AppModel): Page {
  return findPageById(model.pages, model.activePageId) ?? model.pages[0] ?? seedPages[0]!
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
  snapshot: WorkspaceSnapshot,
  folders: ReadonlyArray<Folder>,
  pages: ReadonlyArray<Page>,
  fallbackPageId: PageId,
): WorkspaceView {
  const savedView = snapshot.activeView

  if (savedView === undefined) return fileView(fallbackPageId)

  return WorkspaceView.match(savedView, {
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

export function rebuildPage(
  page: Page,
  patch: {
    readonly folderId?: FolderId | null | undefined
    readonly title?: string | undefined
    readonly doc?: Page["doc"] | undefined
  },
): Page {
  return Page.make({
    id: page.id,
    folderId: patch.folderId !== undefined ? patch.folderId : page.folderId,
    kind: page.kind,
    title: patch.title ?? page.title,
    doc: patch.doc ?? page.doc,
  })
}

export function updatePageInList(
  pages: ReadonlyArray<Page>,
  pageId: PageId,
  updater: (page: Page) => Page,
): Array<Page> {
  return pages.map((page) => (page.id === pageId ? updater(page) : page))
}

export function reorderPageInList(
  pages: ReadonlyArray<Page>,
  pageId: PageId,
  targetPageId: PageId,
  position: "before" | "after",
): Array<Page> {
  return moveById(pages, pageId, targetPageId, position, (source, target) =>
    rebuildPage(source, { folderId: target.folderId }),
  )
}

export function moveFolderToParent(
  folders: ReadonlyArray<Folder>,
  folderId: FolderId,
  parentId: FolderId | null,
): Array<Folder> {
  if (!canMoveFolderInto(folders, folderId, parentId)) return [...folders]

  return folders.map((folder) => {
    if (folder.id === folderId) {
      return Folder.make({
        id: folder.id,
        parentId,
        name: folder.name,
        isOpen: folder.isOpen,
      })
    }

    if (parentId !== null && folder.id === parentId) {
      return Folder.make({
        id: folder.id,
        parentId: folder.parentId,
        name: folder.name,
        isOpen: true,
      })
    }

    return folder
  })
}

export function reorderFolderInList(
  folders: ReadonlyArray<Folder>,
  folderId: FolderId,
  targetFolderId: FolderId,
  position: "before" | "after",
): Array<Folder> {
  const target = folders.find((folder) => folder.id === targetFolderId)

  if (!target || !canMoveFolderInto(folders, folderId, target.parentId)) {
    return [...folders]
  }

  return moveById(folders, folderId, targetFolderId, position, (source, dest) =>
    Folder.make({
      id: source.id,
      parentId: dest.parentId,
      name: source.name,
      isOpen: source.isOpen,
    }),
  )
}

function moveById<Item extends { readonly id: string }>(
  items: ReadonlyArray<Item>,
  sourceId: string,
  targetId: string,
  position: "before" | "after",
  transform: (source: Item, target: Item) => Item = (source) => source,
): Array<Item> {
  if (sourceId === targetId) return [...items]

  const source = items.find((item) => item.id === sourceId)
  const target = items.find((item) => item.id === targetId)

  if (!source || !target) return [...items]

  const remaining = items.filter((item) => item.id !== sourceId)
  const targetIdx = remaining.findIndex((item) => item.id === targetId)

  if (targetIdx === -1) return [...items]

  const insertAt = position === "before" ? targetIdx : targetIdx + 1
  const next = [...remaining]
  next.splice(insertAt, 0, transform(source, target))

  return next
}
