import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Option, Queue, Schema, Stream } from "effect"
import { TestClock } from "effect/testing"
import { Component } from "effect/ui"
import { HtmlLocator, HtmlPlay, TestHtmlHost } from "effect/ui/html/testing"
import { Locator, Story, TestHost } from "effect/ui/testing"
import { Folder, FolderId, Page, PageId, TypespaceDoc, defaultWorkspaceId } from "@typespace/shared/domain/document"
import { directoryView, fileView, rootDirectoryView } from "@typespace/shared/domain/views"
import { WorkspaceChangeEvent } from "@typespace/shared/api/contracts"
import {
  PageVersionEntry,
  VersionConflictInfo,
  WorkspaceLoadResult,
  WorkspaceSaveOutcome,
  WorkspaceSnapshot,
  WorkspaceStorageService,
} from "@typespace/shared/domain/workspace"
import {
  ActiveBlockInfo,
  EditorAction,
  EditorEvent,
  SelectionBubbleInfo,
  SlashPickerInfo,
} from "../../editor/contract.ts"
import { editorEngineHeadlessLayer } from "../../editor/engine-headless.ts"
import { inMemoryWorkspaceStorageLayer } from "../../services/local-storage-workspace.ts"
import {
  WorkspaceEvent,
  WorkspaceEventsClient,
  noopWorkspaceEventsLayer,
} from "../../services/workspace-events.ts"
import { localWorkspaceSyncLayer } from "../../services/workspace-sync.ts"
import { EditorOverlays, EditorOverlaysEvents } from "../features/editor-overlays/editor-overlays.ts"
import { Header, HeaderEvents } from "../features/header/header.ts"
import { SearchPalette, SearchPaletteEvents } from "../features/search-palette/search-palette.ts"
import { Sidebar, SidebarEvents } from "../features/sidebar/sidebar.ts"
import { DispatchEditorAction } from "../mount/editor-mount.ts"
import { DirectoryView, DirectoryViewEvents } from "../views/directory-view.ts"
import {
  AppMessage,
  LoadWorkspace,
  RefreshWorkspace,
  SAVE_DEBOUNCE_MS,
  SaveWorkspace,
  ScheduleDebouncedSave,
  ScheduleUndoDismiss,
} from "./app-model.ts"
import { AppShell } from "./app-shell.ts"

const emptyLoadedWorkspace = WorkspaceLoadResult.make({ snapshot: null, versions: [] })
const localSaved = WorkspaceSaveOutcome.cases.LocalSaved.make({})

function makeBootedStory() {
  return Effect.gen(function* () {
    const story = yield* Story.make(AppShell, {})

    story.resolve(LoadWorkspace, emptyLoadedWorkspace)

    return story
  })
}

function makeLiveTestLayer(initialSnapshot?: WorkspaceSnapshot) {
  const storageLayer = inMemoryWorkspaceStorageLayer(initialSnapshot)
  const syncLayer = localWorkspaceSyncLayer.pipe(Layer.provideMerge(storageLayer))
  const editorLayers = DispatchEditorAction.layer.pipe(Layer.provideMerge(editorEngineHeadlessLayer))

  const workspaceCommandLayers = Layer.mergeAll(
    LoadWorkspace.layer,
    RefreshWorkspace.layer,
    SaveWorkspace.layer,
  ).pipe(Layer.provideMerge(syncLayer))

  return Layer.mergeAll(
    editorLayers,
    workspaceCommandLayers,
    noopWorkspaceEventsLayer,
    TestHost.layer(),
    TestHtmlHost.layer(),
  )
}

function selectionOverlayEvent() {
  return AppMessage.ReceivedEditorEvent({
    event: EditorEvent.cases.SelectionChanged.make({
      bubble: SelectionBubbleInfo.make({
        from: 1,
        to: 5,
        x: 100,
        y: 80,
        marks: ["bold"],
        linkHref: "https://effect.website",
      }),
      slash: SlashPickerInfo.make({
        query: "call",
        from: 2,
        to: 7,
        x: 32,
        y: 110,
        blockIndex: 1,
      }),
      activeBlock: ActiveBlockInfo.make({
        index: 1,
        kind: "paragraph",
        blockCount: 2,
        top: 90,
        left: 0,
        isEmpty: false,
      }),
    }),
  })
}

describe("AppShell workspace and view toggles", () => {
  it.effect("toggles workspace theme via Sidebar event and persists the change", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()

      expect(story.model.theme).toBe("light")
      story.childEmit(Sidebar, SidebarEvents.ToggledTheme())
      expect(story.model.theme).toBe("dark")
      story.resolve(SaveWorkspace, localSaved)
    }),
  )

  it.effect("toggles sidebar and opens search from Sidebar or collapsed Header events", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()

      story.childEmit(Sidebar, SidebarEvents.OpenedSearch())
      expect(story.model.searchOpen).toBe(true)

      story.send(AppMessage.ClosedSearchPalette())
      story.childEmit(Header, HeaderEvents.ToggledSidebar())
      story.childEmit(Header, HeaderEvents.OpenedSearch())

      expect({
        sidebarOpen: story.model.sidebarOpen,
        searchOpen: story.model.searchOpen,
      }).toEqual({
        sidebarOpen: false,
        searchOpen: true,
      })
    }),
  )
})

describe("AppShell folder management", () => {
  it.effect("creates and renames a folder via Sidebar events", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const initialCount = story.model.folders.length
      const folderId = FolderId.make("fld-200")

      story.childEmit(
        Sidebar,
        SidebarEvents.CreatedFolder({
          id: folderId,
          name: Schema.NonEmptyString.make("Folder 3"),
          parentId: null,
        }),
      )
      expect(story.model.folders.length).toBe(initialCount + 1)
      story.resolve(SaveWorkspace, localSaved)

      story.childEmit(
        Sidebar,
        SidebarEvents.RenamedFolder({
          folderId,
          name: Schema.NonEmptyString.make("Research Notes"),
        }),
      )
      expect(story.model.folders.find((f) => f.id === folderId)?.name).toBe("Research Notes")
      story.resolve(SaveWorkspace, localSaved)
    }),
  )

  it.effect("toggles folder expansion state and persists it", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const folder = story.model.folders[0]

      if (!folder) throw new Error("Expected seeded folder")

      story.childEmit(Sidebar, SidebarEvents.ToggledFolder({ folderId: folder.id }))

      expect(story.model.folders.find((f) => f.id === folder.id)?.isOpen).toBe(!folder.isOpen)
      story.resolve(SaveWorkspace, localSaved)
    }),
  )

  it.effect("unfiles pages when deleting a folder and restores them via Undo Toast", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const folderId = FolderId.make("fld-notes")
      const pageInFolder = story.model.pages.find((p) => p.folderId === folderId)

      if (!pageInFolder) throw new Error("Expected seeded page in fld-notes")

      story.childEmit(Sidebar, SidebarEvents.DeletedFolder({ folderId }))

      expect({
        folderPresent: story.model.folders.some((f) => f.id === folderId),
        pageFolderId: story.model.pages.find((p) => p.id === pageInFolder.id)?.folderId,
        undoContainsFolder: story.model.undoEntry?.label.includes("Notes") ?? false,
      }).toEqual({
        folderPresent: false,
        pageFolderId: null,
        undoContainsFolder: true,
      })
      story.resolve(SaveWorkspace, localSaved)

      story.send(AppMessage.ClickedUndoDelete())

      expect({
        folderPresent: story.model.folders.some((f) => f.id === folderId),
        pageFolderId: story.model.pages.find((p) => p.id === pageInFolder.id)?.folderId,
        undoEntry: story.model.undoEntry,
      }).toEqual({
        folderPresent: true,
        pageFolderId: folderId,
        undoEntry: null,
      })
      story.resolve(SaveWorkspace, localSaved)
      story.resolve(DispatchEditorAction, Component.noop)
      story.resolve(ScheduleUndoDismiss, AppMessage.DismissedUndoToast())
    }),
  )

  it.effect("reparents nested children and switches active DirectoryView to parent on folder delete", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const parentId = FolderId.make("fld-projects")
      const childId = FolderId.make("fld-specs")
      const grandChildId = FolderId.make("fld-rfcs")

      story.childEmit(
        Sidebar,
        SidebarEvents.CreatedFolder({
          id: childId,
          name: Schema.NonEmptyString.make("Specs"),
          parentId,
        }),
      )
      story.resolve(SaveWorkspace, localSaved)

      story.childEmit(
        Sidebar,
        SidebarEvents.CreatedFolder({
          id: grandChildId,
          name: Schema.NonEmptyString.make("RFCs"),
          parentId: childId,
        }),
      )
      story.resolve(SaveWorkspace, localSaved)

      story.childEmit(Sidebar, SidebarEvents.CreatedPage({ folderId: childId }))
      const nestedPageId = story.model.activePageId
      story.resolve(SaveWorkspace, localSaved)

      story.childEmit(Sidebar, SidebarEvents.SelectedDirectory({ folderId: childId }))
      story.resolve(SaveWorkspace, localSaved)

      story.childEmit(Sidebar, SidebarEvents.DeletedFolder({ folderId: childId }))

      expect({
        deletedPresent: story.model.folders.some((f) => f.id === childId),
        grandChildParent: story.model.folders.find((f) => f.id === grandChildId)?.parentId,
        pageFolderId: story.model.pages.find((p) => p.id === nestedPageId)?.folderId,
        activeView: story.model.activeView,
      }).toEqual({
        deletedPresent: false,
        grandChildParent: parentId,
        pageFolderId: parentId,
        activeView: directoryView(parentId),
      })
      story.resolve(SaveWorkspace, localSaved)
      story.resolve(ScheduleUndoDismiss, AppMessage.DismissedUndoToast())
    }),
  )

  it.effect("moves folders to new parents cycle-safely via MovedFolderToParent", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const parentId = FolderId.make("fld-projects")
      const childId = FolderId.make("fld-notes")

      story.childEmit(
        Sidebar,
        SidebarEvents.MovedFolderToParent({ folderId: childId, parentId }),
      )
      expect(story.model.folders.find((f) => f.id === childId)?.parentId).toBe(parentId)
      story.resolve(SaveWorkspace, localSaved)

      story.childEmit(
        Sidebar,
        SidebarEvents.MovedFolderToParent({ folderId: parentId, parentId: childId }),
      )
      expect(story.model.folders.find((f) => f.id === parentId)?.parentId).toBeNull()
    }),
  )
})

describe("AppShell directory views and breadcrumbs", () => {
  it.effect("switches to DirectoryView, clears overlays, toggles layout, and returns to FileView", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const initialPageId = story.model.activePageId
      const folderId = FolderId.make("fld-notes")

      story.send(selectionOverlayEvent())
      story.childEmit(Sidebar, SidebarEvents.SelectedDirectory({ folderId }))

      expect({
        activeView: story.model.activeView,
        bubble: story.model.bubble,
        slash: story.model.slash,
        activeBlock: story.model.activeBlock,
      }).toEqual({
        activeView: directoryView(folderId),
        bubble: null,
        slash: null,
        activeBlock: null,
      })
      story.resolve(SaveWorkspace, localSaved)

      story.childEmit(DirectoryView, folderId, DirectoryViewEvents.ChangedLayout({ layout: "grid" }))
      expect(story.model.directoryLayout).toBe("grid")
      story.resolve(SaveWorkspace, localSaved)

      story.childEmit(Header, HeaderEvents.SelectedDirectory({ folderId: null }))
      expect(story.model.activeView).toEqual(rootDirectoryView())
      story.resolve(SaveWorkspace, localSaved)

      story.childEmit(DirectoryView, "root", DirectoryViewEvents.SelectedPage({ pageId: initialPageId }))
      story.resolve(SaveWorkspace, localSaved)
    }),
  )

  it.effect("restores persisted activeView and directoryLayout or defaults legacy snapshots to fileView", () =>
    Effect.gen(function* () {
      const dirStory = yield* Story.make(AppShell, {})

      const savedFolder = Folder.make({
        id: FolderId.make("fld-restored"),
        parentId: null,
        name: "Restored",
        isOpen: true,
      })

      const savedPage = Page.make({
        id: PageId.make("page-restored"),
        folderId: savedFolder.id,
        kind: "note",
        title: "Restored Note",
        doc: TypespaceDoc.make({ type: "doc", content: [{ type: "paragraph" }] }),
      })

      dirStory.resolve(
        LoadWorkspace,
        WorkspaceLoadResult.make({
          snapshot: WorkspaceSnapshot.make({
            theme: "dark",
            folders: [savedFolder],
            pages: [savedPage],
            activePageId: savedPage.id,
            activeView: directoryView(savedFolder.id),
            directoryLayout: "grid",
          }),
          versions: [PageVersionEntry.make({ pageId: savedPage.id, version: 1 })],
        }),
      )

      expect({
        activeView: dirStory.model.activeView,
        directoryLayout: dirStory.model.directoryLayout,
      }).toEqual({
        activeView: directoryView(savedFolder.id),
        directoryLayout: "grid",
      })

      const legacyStory = yield* Story.make(AppShell, {})

      legacyStory.resolve(
        LoadWorkspace,
        WorkspaceLoadResult.make({
          snapshot: WorkspaceSnapshot.make({
            theme: "light",
            folders: [savedFolder],
            pages: [savedPage],
            activePageId: savedPage.id,
          }),
          versions: [PageVersionEntry.make({ pageId: savedPage.id, version: 1 })],
        }),
      )

      expect(legacyStory.model.activeView).toEqual(fileView(savedPage.id))
    }),
  )
})

describe("AppShell page management", () => {
  it.effect("creates a page inside a folder and updates its metadata", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const folderId = FolderId.make("fld-notes")

      story.childEmit(Sidebar, SidebarEvents.CreatedPage({ folderId }))
      const createdId = story.model.activePageId

      story.resolve(SaveWorkspace, localSaved)

      story.send(AppMessage.ChangedPageTitle({ value: "Quiet Instruments" }))

      const created = story.model.pages.find((p) => p.id === createdId)

      expect({
        folderId: created?.folderId,
        title: created?.title,
        saveStatusDuringDebounce: story.model.saveStatus,
      }).toEqual({
        folderId,
        title: "Quiet Instruments",
        saveStatusDuringDebounce: "idle",
      })
      story.resolve(ScheduleDebouncedSave, AppMessage.FlushedDebouncedSave())
      story.resolve(SaveWorkspace, localSaved)
    }),
  )

  it.effect("switches active page, clears overlays, and persists", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const target = story.model.pages[1]

      if (!target) throw new Error("Expected second seeded page")

      story.send(selectionOverlayEvent())
      story.childEmit(Sidebar, SidebarEvents.SelectedPage({ pageId: target.id }))

      expect({
        activePageId: story.model.activePageId,
        bubble: story.model.bubble,
        slash: story.model.slash,
      }).toEqual({
        activePageId: target.id,
        bubble: null,
        slash: null,
      })
      story.resolve(SaveWorkspace, localSaved)
    }),
  )

  it.effect("moves a page to root or reorders pages and folders via Sidebar events", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const pageId = story.model.activePageId
      const targetPage = story.model.pages[2]!
      const firstFolder = story.model.folders[0]!
      const secondFolder = story.model.folders[1]!

      story.childEmit(Sidebar, SidebarEvents.MovedPageToFolder({ pageId, folderId: null }))

      expect(story.model.pages.find((p) => p.id === pageId)?.folderId).toBeNull()
      story.resolve(SaveWorkspace, localSaved)

      story.childEmit(
        Sidebar,
        SidebarEvents.ReorderedPage({
          pageId,
          targetPageId: targetPage.id,
          position: "after",
        }),
      )
      expect(story.model.pages.map((p) => p.id).at(-1)).toBe(pageId)
      story.resolve(SaveWorkspace, localSaved)

      story.childEmit(
        Sidebar,
        SidebarEvents.ReorderedFolder({
          folderId: secondFolder.id,
          targetFolderId: firstFolder.id,
          position: "before",
        }),
      )
      expect(story.model.folders[0]?.id).toBe(secondFolder.id)
      story.resolve(SaveWorkspace, localSaved)
    }),
  )

  it.effect("duplicates, deletes, and restores a page via Undo Toast", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const source = story.model.pages[0]

      if (!source) throw new Error("Expected seeded page")

      story.childEmit(Sidebar, SidebarEvents.DuplicatedPage({ pageId: source.id }))
      const duplicatedId = story.model.activePageId

      expect(story.model.pages.find((p) => p.id === duplicatedId)?.title).toBe(
        `${source.title} (Copy)`,
      )
      story.resolve(SaveWorkspace, localSaved)

      story.childEmit(Sidebar, SidebarEvents.DeletedPage({ pageId: duplicatedId }))
      expect(story.model.pages.some((p) => p.id === duplicatedId)).toBe(false)
      story.resolve(SaveWorkspace, localSaved)

      story.send(AppMessage.ClickedUndoDelete())
      expect({
        restored: story.model.pages.some((p) => p.id === duplicatedId),
        activePageId: story.model.activePageId,
      }).toEqual({
        restored: true,
        activePageId: duplicatedId,
      })
      story.resolve(SaveWorkspace, localSaved)
      story.resolve(ScheduleUndoDismiss, AppMessage.DismissedUndoToast())
    }),
  )

  it.effect("spawns a fallback Untitled page when deleting the last remaining page", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const idsToDelete = story.model.pages.map((p) => p.id)

      idsToDelete.forEach((pageId) => {
        story.childEmit(Sidebar, SidebarEvents.DeletedPage({ pageId }))
        story.resolve(SaveWorkspace, localSaved)
      })

      expect({
        count: story.model.pages.length,
        title: story.model.pages[0]?.title,
        activeMatches: story.model.activePageId === story.model.pages[0]?.id,
      }).toEqual({
        count: 1,
        title: "Untitled",
        activeMatches: true,
      })
      story.resolve(ScheduleUndoDismiss, AppMessage.DismissedUndoToast())
    }),
  )
})

describe("AppShell editor bridge and overlays", () => {
  it.effect("syncs DocChanged events into the active page", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()

      const nextDoc = TypespaceDoc.make({
        type: "doc",
        content: [
          { type: "heading", attrs: { id: "h-top", level: 1 }, content: [{ type: "text", text: "Top" }] },
          { type: "heading", attrs: { id: "h-sub", level: 2 }, content: [{ type: "text", text: "Sub" }] },
        ],
      })

      story.send(
        AppMessage.ReceivedEditorEvent({
          event: EditorEvent.cases.DocChanged.make({
            doc: nextDoc,
          }),
        }),
      )

      expect(story.model.pages.find((p) => p.id === story.model.activePageId)?.doc).toEqual(nextDoc)
      expect(story.model.saveStatus).toBe("idle")
      story.resolve(ScheduleDebouncedSave, AppMessage.FlushedDebouncedSave())
      story.resolve(SaveWorkspace, localSaved)
    }),
  )

  it.effect("dispatches inline mark toggles and link actions from EditorOverlays", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const pageKey = story.model.activePageId

      story.send(selectionOverlayEvent())

      story.childEmit(EditorOverlays, pageKey, EditorOverlaysEvents.ToggledMark({ mark: "italic" }))
      story.expectExact(
        DispatchEditorAction.make({
          action: EditorAction.cases.ToggleMark.make({ mark: "italic" }),
        }),
      )
      story.resolve(DispatchEditorAction, Component.noop)

      story.childEmit(
        EditorOverlays,
        pageKey,
        EditorOverlaysEvents.SubmittedLink({ href: "https://typespace.dev" }),
      )
      story.expectExact(
        DispatchEditorAction.make({
          action: EditorAction.cases.SetLink.make({ href: "https://typespace.dev" }),
        }),
      )
      story.resolve(DispatchEditorAction, Component.noop)

      story.childEmit(EditorOverlays, pageKey, EditorOverlaysEvents.RemovedLink())
      story.expectExact(
        DispatchEditorAction.make({
          action: EditorAction.cases.SetLink.make({ href: "" }),
        }),
      )
      story.resolve(DispatchEditorAction, Component.noop)
    }),
  )

  it.effect("dispatches ApplySlashItem and InsertBlock from EditorOverlays", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const pageKey = story.model.activePageId

      story.send(selectionOverlayEvent())

      story.childEmit(
        EditorOverlays,
        pageKey,
        EditorOverlaysEvents.SelectedSlashItem({ kind: "callout", from: 2, to: 7 }),
      )
      story.expectExact(
        DispatchEditorAction.make({
          action: EditorAction.cases.ApplySlashItem.make({ kind: "callout", from: 2, to: 7 }),
        }),
      )
      story.resolve(DispatchEditorAction, Component.noop)
      expect(story.model.slash).toBeNull()

      story.childEmit(EditorOverlays, pageKey, EditorOverlaysEvents.AddedBlock({ blockIndex: 1 }))
      story.expectExact(
        DispatchEditorAction.make({
          action: EditorAction.cases.InsertBlock.make({ kind: "paragraph", afterBlockIndex: 1 }),
        }),
      )
      story.resolve(DispatchEditorAction, Component.noop)
    }),
  )

  it.effect("dispatches block gutter convert, move, duplicate, and delete actions", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const pageKey = story.model.activePageId

      story.childEmit(
        EditorOverlays,
        pageKey,
        EditorOverlaysEvents.ConvertedBlock({ blockIndex: 1, kind: "heading2" }),
      )
      story.expectExact(
        DispatchEditorAction.make({
          action: EditorAction.cases.SetBlockType.make({ kind: "heading2", blockIndex: 1 }),
        }),
      )
      story.resolve(DispatchEditorAction, Component.noop)

      story.childEmit(
        EditorOverlays,
        pageKey,
        EditorOverlaysEvents.MovedBlock({ blockIndex: 1, direction: "up" }),
      )
      story.expectExact(
        DispatchEditorAction.make({
          action: EditorAction.cases.MoveBlock.make({ blockIndex: 1, direction: "up" }),
        }),
      )
      story.resolve(DispatchEditorAction, Component.noop)

      story.childEmit(EditorOverlays, pageKey, EditorOverlaysEvents.DuplicatedBlock({ blockIndex: 0 }))
      story.expectExact(
        DispatchEditorAction.make({
          action: EditorAction.cases.DuplicateBlock.make({ blockIndex: 0 }),
        }),
      )
      story.resolve(DispatchEditorAction, Component.noop)

      story.childEmit(EditorOverlays, pageKey, EditorOverlaysEvents.DeletedBlock({ blockIndex: 0 }))
      story.expectExact(
        DispatchEditorAction.make({
          action: EditorAction.cases.DeleteBlock.make({ blockIndex: 0 }),
        }),
      )
      story.resolve(DispatchEditorAction, Component.noop)
    }),
  )
  it.effect("closes the sidebar automatically on mobile viewport and page selection", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const target = story.model.pages[1]

      if (!target) throw new Error("Expected second seeded page")

      story.send(AppMessage.ChangedViewportMode({ mobile: true }))
      expect(story.model.sidebarOpen).toBe(false)

      story.send(AppMessage.ClickedToggleSidebar())
      expect(story.model.sidebarOpen).toBe(true)

      story.childEmit(Sidebar, SidebarEvents.SelectedPage({ pageId: target.id }))
      expect(story.model.sidebarOpen).toBe(false)
      story.resolve(SaveWorkspace, localSaved)
    }),
  )
})

describe("AppShell quick search palette", () => {
  it.effect("opens SearchPalette, jumps to a page, or creates a new note from a miss", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()

      story.send(AppMessage.OpenedSearchPalette())
      expect(story.model.searchOpen).toBe(true)

      story.childEmit(SearchPalette, SearchPaletteEvents.SelectedPage({ pageId: PageId.make("page-2") }))

      expect({
        searchOpen: story.model.searchOpen,
        activePageId: story.model.activePageId,
      }).toEqual({
        searchOpen: false,
        activePageId: PageId.make("page-2"),
      })
      story.resolve(SaveWorkspace, localSaved)

      story.send(AppMessage.OpenedSearchPalette())
      story.childEmit(SearchPalette, SearchPaletteEvents.CreatedPage({ title: "Sprint Ideas" }))

      expect(story.model.pages.find((p) => p.id === story.model.activePageId)?.title).toBe("Sprint Ideas")
      story.resolve(SaveWorkspace, localSaved)
      story.resolve(DispatchEditorAction, Component.noop)
    }),
  )
})

describe("AppShell optimistic-locking conflict resolution", () => {
  it.effect("reloads serverDoc and updates draftVersion on ResolvedConflictReload", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const pageId = story.model.activePageId

      const serverDoc = TypespaceDoc.make({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "From another tab" }] }],
      })

      story.send(
        AppMessage.CompletedSave({
          outcome: WorkspaceSaveOutcome.cases.Conflict.make({
            conflict: VersionConflictInfo.make({
              pageId,
              expectedVersion: 1,
              serverVersion: 3,
              serverDoc,
            }),
          }),
        }),
      )

      expect(story.model.conflict?.serverVersion).toBe(3)

      story.send(AppMessage.ResolvedConflictReload())
      story.expectExact(
        DispatchEditorAction.make({
          action: EditorAction.cases.LoadDoc.make({ doc: serverDoc }),
        }),
      )
      story.resolve(DispatchEditorAction, Component.noop)

      expect({
        conflict: story.model.conflict,
        doc: story.model.pages.find((p) => p.id === pageId)?.doc,
        version: story.model.pageVersions.find((v) => v.pageId === pageId)?.version,
      }).toEqual({
        conflict: null,
        doc: serverDoc,
        version: 3,
      })
    }),
  )

  it.effect("adopts serverVersion and re-saves local copy on ResolvedConflictKeepLocal", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const pageId = story.model.activePageId

      const serverDoc = TypespaceDoc.make({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Server copy" }] }],
      })

      story.send(
        AppMessage.CompletedSave({
          outcome: WorkspaceSaveOutcome.cases.Conflict.make({
            conflict: VersionConflictInfo.make({
              pageId,
              expectedVersion: 1,
              serverVersion: 4,
              serverDoc,
            }),
          }),
        }),
      )

      story.send(AppMessage.ResolvedConflictKeepLocal())
      story.resolve(
        SaveWorkspace,
        WorkspaceSaveOutcome.cases.Synced.make({ pageId, draftVersion: 5 }),
      )

      expect({
        conflict: story.model.conflict,
        version: story.model.pageVersions.find((v) => v.pageId === pageId)?.version,
      }).toEqual({
        conflict: null,
        version: 5,
      })
    }),
  )

  it.effect("marks saveStatus as error on SaveFailed and retries when Header emits RetriedSave", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const pageId = story.model.activePageId

      story.send(AppMessage.ChangedPageTitle({ value: "Unsynced Draft" }))
      story.resolve(ScheduleDebouncedSave, AppMessage.FlushedDebouncedSave())
      story.resolve(
        SaveWorkspace,
        WorkspaceSaveOutcome.cases.SaveFailed.make({ reason: "http.saveWorkspace" }),
      )

      const statusAfterFailure = story.model.saveStatus

      story.childEmit(Header, HeaderEvents.RetriedSave())
      const statusWhileRetrying = story.model.saveStatus

      story.resolve(
        SaveWorkspace,
        WorkspaceSaveOutcome.cases.Synced.make({ pageId, draftVersion: 2 }),
      )

      expect({
        statusAfterFailure,
        statusWhileRetrying,
        statusAfterRetry: story.model.saveStatus,
      }).toEqual({
        statusAfterFailure: "error",
        statusWhileRetrying: "saving",
        statusAfterRetry: "saved",
      })
    }),
  )
})

describe("AppShell live remote events and connection status", () => {
  const remoteChangePayload = WorkspaceEvent.cases.RemoteChange.make({
    event: WorkspaceChangeEvent.make({
      type: "page_saved",
      workspaceId: defaultWorkspaceId,
      entityId: "page-1",
      version: 2,
      clientId: "other-tab",
      timestamp: "2026-12-12T16:00:00.000Z",
    }),
  })

  it.effect("refreshes workspace on RemoteChange when idle and only loads editor doc if active page doc changed", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const activePage = story.model.pages.find((p) => p.id === story.model.activePageId)!
      const secondPage = story.model.pages[1]!

      // 1. Remote edit on a non-active page -> updates list without dispatching LoadDoc
      const updatedSecondPage = Page.make({ ...secondPage, title: "Updated Remotely" })

      story.subscription(
        "Typespace.WorkspaceEvents",
        AppMessage.ReceivedWorkspaceEvent({ event: remoteChangePayload }),
      )
      story.resolve(
        RefreshWorkspace,
        WorkspaceLoadResult.make({
          snapshot: WorkspaceSnapshot.make({
            theme: "dark",
            folders: story.model.folders,
            pages: story.model.pages.map((p) => (p.id === secondPage.id ? updatedSecondPage : p)),
            activePageId: secondPage.id,
          }),
          versions: [PageVersionEntry.make({ pageId: secondPage.id, version: 2 })],
        }),
      )

      expect({
        secondTitle: story.model.pages.find((p) => p.id === secondPage.id)?.title,
        activePageId: story.model.activePageId,
        theme: story.model.theme,
      }).toEqual({
        secondTitle: "Updated Remotely",
        activePageId: activePage.id,
        theme: "light",
      })

      // 2. Remote edit on the active page's doc -> updates doc and dispatches LoadDoc
      const remoteDoc = TypespaceDoc.make({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Edited on desktop" }] }],
      })

      const updatedActivePage = Page.make({ ...activePage, doc: remoteDoc })

      story.subscription(
        "Typespace.WorkspaceEvents",
        AppMessage.ReceivedWorkspaceEvent({ event: remoteChangePayload }),
      )
      story.resolve(
        RefreshWorkspace,
        WorkspaceLoadResult.make({
          snapshot: WorkspaceSnapshot.make({
            theme: "light",
            folders: story.model.folders,
            pages: story.model.pages.map((p) => (p.id === activePage.id ? updatedActivePage : p)),
            activePageId: activePage.id,
          }),
          versions: [PageVersionEntry.make({ pageId: activePage.id, version: 3 })],
        }),
      )

      story.expectExact(
        DispatchEditorAction.make({
          action: EditorAction.cases.LoadDoc.make({ doc: remoteDoc }),
        }),
      )
      story.resolve(DispatchEditorAction, Component.noop)

      expect({
        doc: story.model.pages.find((p) => p.id === activePage.id)?.doc,
        version: story.model.pageVersions.find((v) => v.pageId === activePage.id)?.version,
      }).toEqual({
        doc: remoteDoc,
        version: 3,
      })
    }),
  )

  it.effect("defers remote refresh while user has unsaved local edits and runs it after save settles", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const activeId = story.model.activePageId
      const otherPage = story.model.pages[1]!

      story.send(AppMessage.ChangedPageTitle({ value: "Typing In Progress" }))
      story.subscription(
        "Typespace.WorkspaceEvents",
        AppMessage.ReceivedWorkspaceEvent({ event: remoteChangePayload }),
      )

      expect({
        title: story.model.pages.find((p) => p.id === activeId)?.title,
        pendingRemoteRefresh: story.model.pendingRemoteRefresh,
      }).toEqual({
        title: "Typing In Progress",
        pendingRemoteRefresh: true,
      })

      story.resolve(ScheduleDebouncedSave, AppMessage.FlushedDebouncedSave())
      story.resolve(
        SaveWorkspace,
        WorkspaceSaveOutcome.cases.Synced.make({ pageId: activeId, draftVersion: 2 }),
      )

      const updatedOther = Page.make({ ...otherPage, title: "Deferred Remote Title" })

      story.resolve(
        RefreshWorkspace,
        WorkspaceLoadResult.make({
          snapshot: WorkspaceSnapshot.make({
            theme: "light",
            folders: story.model.folders,
            pages: story.model.pages.map((p) => (p.id === otherPage.id ? updatedOther : p)),
            activePageId: activeId,
          }),
          versions: [PageVersionEntry.make({ pageId: activeId, version: 2 })],
        }),
      )

      expect({
        pendingRemoteRefresh: story.model.pendingRemoteRefresh,
        otherTitle: story.model.pages.find((p) => p.id === otherPage.id)?.title,
      }).toEqual({
        pendingRemoteRefresh: false,
        otherTitle: "Deferred Remote Title",
      })
    }),
  )

  it.effect("tracks connection status transitions and refreshes after recovering from disconnect", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()

      const initialStatus = story.model.connectionStatus

      story.subscription(
        "Typespace.WorkspaceEvents",
        AppMessage.ReceivedWorkspaceEvent({ event: WorkspaceEvent.cases.Connected.make({}) }),
      )
      const afterConnect = story.model.connectionStatus

      story.subscription(
        "Typespace.WorkspaceEvents",
        AppMessage.ReceivedWorkspaceEvent({ event: WorkspaceEvent.cases.Reconnecting.make({}) }),
      )
      const afterReconnecting = story.model.connectionStatus

      story.subscription(
        "Typespace.WorkspaceEvents",
        AppMessage.ReceivedWorkspaceEvent({ event: WorkspaceEvent.cases.Offline.make({}) }),
      )
      const afterOffline = story.model.connectionStatus

      story.subscription(
        "Typespace.WorkspaceEvents",
        AppMessage.ReceivedWorkspaceEvent({ event: WorkspaceEvent.cases.Connected.make({}) }),
      )
      story.resolve(RefreshWorkspace, emptyLoadedWorkspace)

      expect({
        initialStatus,
        afterConnect,
        afterReconnecting,
        afterOffline,
        afterRecover: story.model.connectionStatus,
      }).toEqual({
        initialStatus: "silent",
        afterConnect: "connected",
        afterReconnecting: "reconnecting",
        afterOffline: "offline",
        afterRecover: "connected",
      })
    }),
  )

  it.effect("preserves in-progress local edits if user starts typing while a remote refresh is in flight", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const activePage = story.model.pages.find((p) => p.id === story.model.activePageId)!
      const secondPage = story.model.pages[1]!

      story.subscription(
        "Typespace.WorkspaceEvents",
        AppMessage.ReceivedWorkspaceEvent({ event: remoteChangePayload }),
      )

      // User starts typing before RefreshWorkspace returns
      story.send(AppMessage.ChangedPageTitle({ value: "Local Typing" }))

      const remoteActive = Page.make({ ...activePage, title: "Remote Overwrite" })
      const remoteSecond = Page.make({ ...secondPage, title: "Sibling Updated" })

      story.resolve(
        RefreshWorkspace,
        WorkspaceLoadResult.make({
          snapshot: WorkspaceSnapshot.make({
            theme: "light",
            folders: story.model.folders,
            pages: story.model.pages.map((p) => {
              if (p.id === activePage.id) return remoteActive

              if (p.id === secondPage.id) return remoteSecond

              return p
            }),
            activePageId: activePage.id,
          }),
          versions: [
            PageVersionEntry.make({ pageId: activePage.id, version: 5 }),
            PageVersionEntry.make({ pageId: secondPage.id, version: 2 }),
          ],
        }),
      )

      expect({
        activeTitle: story.model.pages.find((p) => p.id === activePage.id)?.title,
        activeVersion: story.model.pageVersions.find((v) => v.pageId === activePage.id)?.version,
        secondTitle: story.model.pages.find((p) => p.id === secondPage.id)?.title,
        pendingRemoteRefresh: story.model.pendingRemoteRefresh,
      }).toEqual({
        activeTitle: "Local Typing",
        activeVersion: 1,
        secondTitle: "Sibling Updated",
        pendingRemoteRefresh: true,
      })

      story.resolve(ScheduleDebouncedSave, AppMessage.FlushedDebouncedSave())
      story.resolve(SaveWorkspace, localSaved)
      story.resolve(RefreshWorkspace, emptyLoadedWorkspace)
    }),
  )
})

describe("SaveWorkspace debounce with TestClock", () => {
  it.effect(`waits ${SAVE_DEBOUNCE_MS}ms before persisting debounced title edits`, () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(AppShell, {})
      const storage = yield* WorkspaceStorageService

      yield* play.type(HtmlLocator.label("Page title"), "Debounced Title")

      yield* TestClock.adjust(`${SAVE_DEBOUNCE_MS - 50} millis`)
      expect(Option.isNone(yield* storage.load)).toBe(true)

      yield* TestClock.adjust("50 millis")

      const saved = yield* storage.load

      expect(Option.getOrThrow(saved).pages[0]?.title).toBe("Debounced Title")
    }).pipe(Effect.scoped, Effect.provide(makeLiveTestLayer())),
  )
})

describe("AppShell HtmlPlay integration", () => {
  it.effect("hydrates a persisted snapshot and saves theme changes through real service layers", () =>
    Effect.gen(function* () {
      const initialSnapshot = WorkspaceSnapshot.make({
        theme: "dark",
        folders: [{ id: FolderId.make("fld-saved"), parentId: null, name: "Persisted Folder", isOpen: true }],
        pages: [
          {
            id: PageId.make("page-saved"),
            folderId: FolderId.make("fld-saved"),
            kind: "note",
            title: "Loaded Page",
            doc: TypespaceDoc.make({
              type: "doc",
              content: [
                { type: "heading", attrs: { id: "h-saved", level: 1 }, content: [{ type: "text", text: "Section One" }] },
              ],
            }),
          },
        ],
        activePageId: PageId.make("page-saved"),
      })

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(AppShell, {})

        yield* play.click("Light mode")

        const storage = yield* WorkspaceStorageService
        const snapshot = Option.getOrThrow(yield* storage.load)

        expect({ theme: snapshot.theme, title: snapshot.pages[0]?.title }).toEqual({
          theme: "light",
          title: "Loaded Page",
        })
      }).pipe(Effect.scoped, Effect.provide(makeLiveTestLayer(initialSnapshot)))
    }),
  )

  it.effect("renders calm connection indicator and clears it on reconnect via WorkspaceEventsClient subscription", () =>
    Effect.gen(function* () {
      const eventQueue = yield* Queue.unbounded<WorkspaceEvent>()

      const testEventsLayer = Layer.succeed(
        WorkspaceEventsClient,
        WorkspaceEventsClient.of({
          stream: Stream.fromQueue(eventQueue),
        }),
      )

      const storageLayer = inMemoryWorkspaceStorageLayer()
      const syncLayer = localWorkspaceSyncLayer.pipe(Layer.provideMerge(storageLayer))
      const editorLayers = DispatchEditorAction.layer.pipe(Layer.provideMerge(editorEngineHeadlessLayer))

      const workspaceCommandLayers = Layer.mergeAll(
        LoadWorkspace.layer,
        RefreshWorkspace.layer,
        SaveWorkspace.layer,
      ).pipe(Layer.provideMerge(syncLayer))

      const liveLayer = Layer.mergeAll(
        editorLayers,
        workspaceCommandLayers,
        testEventsLayer,
        TestHost.layer(),
        TestHtmlHost.layer(),
      )

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(AppShell, {})

        yield* Queue.offer(eventQueue, WorkspaceEvent.cases.Reconnecting.make({}))
        yield* TestClock.adjust("0 millis")
        yield* play.expect(Locator.text("Reconnecting…")).toExist()

        yield* Queue.offer(eventQueue, WorkspaceEvent.cases.Connected.make({}))
        yield* TestClock.adjust("0 millis")
        yield* play.expect(Locator.text("Reconnecting…")).toBeAbsent()
      }).pipe(Effect.scoped, Effect.provide(liveLayer))
    }),
  )

  it.effect("switches between DirectoryView and FileView cleanly through HtmlPlay, mounting and unmounting ProseMirror", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(AppShell, {})

      yield* play.expect(HtmlLocator.label("Page title")).toExist()
      yield* play.click(HtmlLocator.role("button", { name: "Projects" }))
      yield* play.expect(HtmlLocator.label("Page title")).toBeAbsent()
      yield* play.expect(HtmlLocator.role("button", { name: "Grid view" })).toExist()

      yield* play.click(HtmlLocator.role("button", { name: "Grid view" }))
      yield* play.click(
        Locator.inside(
          HtmlLocator.role("list", { name: "Directory contents" }),
          HtmlLocator.role("button", { name: /Project Brief/ }),
        ),
      )
      yield* play.expect(HtmlLocator.label("Page title")).toExist()
      yield* play.expect(HtmlLocator.role("button", { name: "Grid view" })).toBeAbsent()
    }).pipe(Effect.scoped, Effect.provide(makeLiveTestLayer())),
  )
})
