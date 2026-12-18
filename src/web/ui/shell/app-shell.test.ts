import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Option, Queue, Schema, Stream } from "effect"
import { TestClock } from "effect/testing"
import { Component } from "effect/ui"
import { HtmlLocator, HtmlPlay, TestHtmlHost } from "effect/ui/html/testing"
import { Locator, Story, TestHost } from "effect/ui/testing"
import { WorkspaceChangeEvent } from "../../../shared/api/contracts.ts"
import {
  Folder,
  FolderId,
  Page,
  PageId,
  type Theme,
  TypespaceDoc,
  defaultWorkspaceId,
  directoryView,
  fileView,
  rootDirectoryView,
} from "../../../shared/domain/document.ts"
import {
  PageVersionEntry,
  VersionConflictInfo,
  WorkspaceLoadResult,
  WorkspaceSaveOutcome,
  WorkspaceSnapshot,
  WorkspaceStorageService,
} from "../../../shared/domain/workspace.ts"
import {
  ActiveBlockInfo,
  EditorAction,
  EditorEvent,
  SelectionBubbleInfo,
  SlashPickerInfo,
} from "../../editor/contract.ts"
import { editorEngineHeadlessLayer } from "../../editor/test-engine.ts"
import { inMemoryWorkspaceStorageLayer } from "../../services/test-workspace-storage.ts"
import {
  WorkspaceEvent,
  WorkspaceEventsClient,
  noopWorkspaceEventsLayer,
} from "../../services/workspace-events.ts"
import { localWorkspaceSyncLayer } from "../../services/workspace-sync.ts"
import { EditorOverlays, EditorOverlaysEvents } from "../features/editor-overlays/editor-overlays.ts"
import { SearchPalette, SearchPaletteEvents } from "../features/search-palette/search-palette.ts"
import { Sidebar, SidebarEvents } from "../features/sidebar/sidebar.ts"
import { DispatchEditorAction, editorLayer } from "../mount/editor-mount.ts"
import { DirectoryView, DirectoryViewEvents } from "../views/directory-view.ts"
import {
  AppMessage,
  LoadWorkspace,
  SAVE_DEBOUNCE_MS,
  SaveWorkspace,
  ScheduleDebouncedSave,
  ScheduleUndoDismiss,
} from "./app-model.ts"
import { AppShell } from "./app-shell.ts"

const emptyLoadedWorkspace = WorkspaceLoadResult.make({ snapshot: null, versions: [] })

const localSaved = WorkspaceSaveOutcome.cases.LocalSaved.make({})

function requirePage(pages: ReadonlyArray<Page>, index: number): Page {
  const page = pages[index]

  if (page === undefined) {
    expect.unreachable(`Expected page at index ${index}`)
  }

  return page
}

function requireFolder(folders: ReadonlyArray<Folder>, index: number): Folder {
  const folder = folders[index]

  if (folder === undefined) {
    expect.unreachable(`Expected folder at index ${index}`)
  }

  return folder
}

function requirePageById(pages: ReadonlyArray<Page>, id: PageId): Page {
  const page = pages.find((entry) => entry.id === id)

  if (page === undefined) {
    expect.unreachable(`Expected page ${id}`)
  }

  return page
}

function makeBootedStory() {
  return Effect.gen(function* () {
    const story = yield* Story.make(AppShell, {})

    story.resolve(LoadWorkspace, emptyLoadedWorkspace)

    return story
  })
}

function makeLiveTestLayer(
  initialSnapshot?: WorkspaceSnapshot,
  eventsLayer: Layer.Layer<WorkspaceEventsClient> = noopWorkspaceEventsLayer,
) {
  const storageLayer = inMemoryWorkspaceStorageLayer(initialSnapshot)
  const syncLayer = localWorkspaceSyncLayer.pipe(Layer.provideMerge(storageLayer))

  const workspaceCommandLayers = Layer.mergeAll(LoadWorkspace.layer, SaveWorkspace.layer).pipe(
    Layer.provideMerge(syncLayer),
  )

  return Layer.mergeAll(
    editorLayer(editorEngineHeadlessLayer),
    workspaceCommandLayers,
    eventsLayer,
    TestHost.layer(),
    TestHtmlHost.layer(),
  )
}

function makeRemoteLoadResult(options: {
  readonly theme?: Theme
  readonly folders: ReadonlyArray<Folder>
  readonly pages: ReadonlyArray<Page>
  readonly activePageId: PageId
  readonly versions: ReadonlyArray<{ readonly pageId: PageId; readonly version: number }>
}) {
  return WorkspaceLoadResult.make({
    snapshot: WorkspaceSnapshot.make({
      theme: options.theme ?? "light",
      folders: options.folders,
      pages: options.pages,
      activePageId: options.activePageId,
    }),
    versions: options.versions.map((entry) => PageVersionEntry.make(entry)),
  })
}

function selectionOverlayEvent(docId?: PageId) {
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
      activeLink: null,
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
      }),
      ...(docId !== undefined && { docId }),
    }),
  })
}

describe("AppShell", () => {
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
      story.send(AppMessage.ClickedToggleSidebar())
      story.send(AppMessage.OpenedSearchPalette())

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
          name: Schema.NonEmptyString.make("Folder 1"),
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
      const folder = requireFolder(story.model.folders, 0)

      story.childEmit(Sidebar, SidebarEvents.ToggledFolder({ folderId: folder.id }))

      expect(story.model.folders.find((f) => f.id === folder.id)?.isOpen).toBe(!folder.isOpen)
      story.resolve(SaveWorkspace, localSaved)
    }),
  )

  it.effect("unfiles pages when deleting a folder and restores them via Undo Toast while preserving concurrent edits", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const folderId = FolderId.make("fld-notes")
      const pageInFolder = story.model.pages.find((p) => p.folderId === folderId)

      if (pageInFolder === undefined) {
        expect.unreachable("Expected seeded page in fld-notes")
      }

      story.childEmit(Sidebar, SidebarEvents.DeletedFolder({ folderId }))
      story.resolve(SaveWorkspace, localSaved)

      // Concurrent edit to the unfiled page during the 5.5s undo window must survive Undo.
      story.childEmit(
        Sidebar,
        SidebarEvents.RenamedPage({ pageId: pageInFolder.id, title: "Edited During Undo Window" }),
      )
      story.resolve(SaveWorkspace, localSaved)

      story.send(AppMessage.ClickedUndoDelete())
      story.resolve(SaveWorkspace, localSaved)

      expect({
        folderPresent: story.model.folders.some((f) => f.id === folderId),
        pageFolderId: story.model.pages.find((p) => p.id === pageInFolder.id)?.folderId,
        pageTitle: story.model.pages.find((p) => p.id === pageInFolder.id)?.title,
        undoEntry: story.model.undoEntry,
        pendingTimers: story.pending.length,
      }).toEqual({
        folderPresent: true,
        pageFolderId: folderId,
        pageTitle: "Edited During Undo Window",
        undoEntry: null,
        pendingTimers: 0,
      })
    }),
  )

  it.effect("interrupts ScheduleUndoDismiss when the user dismisses the undo toast manually", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const folderId = FolderId.make("fld-notes")

      story.childEmit(Sidebar, SidebarEvents.DeletedFolder({ folderId }))
      story.resolve(SaveWorkspace, localSaved)
      story.send(AppMessage.DismissedUndoToast())

      expect({
        undoEntry: story.model.undoEntry,
        pendingTimers: story.pending.length,
        interruptedCount: story.interrupted.length,
      }).toEqual({
        undoEntry: null,
        pendingTimers: 0,
        interruptedCount: 1,
      })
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

      story.childEmit(
        DirectoryView,
        folderId,
        DirectoryViewEvents.ChangedLayout({ layout: "grid" }),
      )
      expect(story.model.directoryLayout).toBe("grid")
      story.resolve(SaveWorkspace, localSaved)

      story.send(AppMessage.SelectedDirectory({ folderId: null }))
      expect(story.model.activeView).toEqual(rootDirectoryView())
      story.resolve(SaveWorkspace, localSaved)

      story.childEmit(
        DirectoryView,
        "root",
        DirectoryViewEvents.SelectedPage({ pageId: initialPageId }),
      )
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
        hydrated: dirStory.model.hydrated,
        activeView: dirStory.model.activeView,
        directoryLayout: dirStory.model.directoryLayout,
      }).toEqual({
        hydrated: true,
        activeView: directoryView(savedFolder.id),
        directoryLayout: "grid",
      })

      const legacyStory = yield* Story.make(AppShell, {})

      legacyStory.resolve(
        LoadWorkspace,
        makeRemoteLoadResult({
          folders: [savedFolder],
          pages: [savedPage],
          activePageId: savedPage.id,
          versions: [{ pageId: savedPage.id, version: 1 }],
        }),
      )

      expect(legacyStory.model.activeView).toEqual(fileView(savedPage.id))
    }),
  )
})

describe("AppShell page management", () => {
  it.effect("creates a blank page, bumps titleFocusSeq, and resets titleFocusSeq when switching pages", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const folderId = FolderId.make("fld-notes")
      const existingPage = requirePage(story.model.pages, 1)

      story.childEmit(Sidebar, SidebarEvents.CreatedPage({ folderId }))
      const createdId = story.model.activePageId
      const focusSeqAfterCreate = story.model.titleFocusSeq
      story.resolve(SaveWorkspace, localSaved)

      story.childEmit(Sidebar, SidebarEvents.SelectedPage({ pageId: existingPage.id }))
      story.resolve(SaveWorkspace, localSaved)

      expect({
        createdFolderId: story.model.pages.find((p) => p.id === createdId)?.folderId,
        focusSeqAfterCreate,
        focusSeqAfterSwitch: story.model.titleFocusSeq,
      }).toEqual({
        createdFolderId: folderId,
        focusSeqAfterCreate: 1,
        focusSeqAfterSwitch: 0,
      })
    }),
  )

  it.effect("sets autoFocusEditorPageId on titled page creation without dispatching FocusStart and clears it on editor events", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()

      story.send(AppMessage.ClickedCreatePage({ folderId: null, title: "Meeting Notes" }))
      const createdId = story.model.activePageId

      expect({
        autoFocusEditorPageId: story.model.autoFocusEditorPageId,
        titleFocusSeq: story.model.titleFocusSeq,
        pendingCommands: story.pending.map((entry) => entry.command.name),
      }).toEqual({
        autoFocusEditorPageId: createdId,
        titleFocusSeq: 0,
        pendingCommands: ["Typespace.SaveWorkspace"],
      })
      story.resolve(SaveWorkspace, localSaved)

      story.send(selectionOverlayEvent(createdId))
      expect(story.model.autoFocusEditorPageId).toBeNull()
    }),
  )

  it.effect("clears autoFocusEditorPageId on DocChanged, blank page creation, and view switches", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const existingPage = requirePage(story.model.pages, 0)

      story.send(AppMessage.ClickedCreatePage({ folderId: null, title: "Draft One" }))
      const firstCreatedId = story.model.activePageId
      story.resolve(SaveWorkspace, localSaved)

      story.send(
        AppMessage.ReceivedEditorEvent({
          event: EditorEvent.cases.DocChanged.make({
            doc: TypespaceDoc.make({
              type: "doc",
              content: [{ type: "paragraph", content: [{ type: "text", text: "Typed" }] }],
            }),
            docId: firstCreatedId,
          }),
        }),
      )
      const afterDocChanged = story.model.autoFocusEditorPageId
      story.resolve(ScheduleDebouncedSave, AppMessage.FlushedDebouncedSave())
      story.resolve(SaveWorkspace, localSaved)

      story.send(AppMessage.ClickedCreatePage({ folderId: null, title: "Draft Two" }))
      story.resolve(SaveWorkspace, localSaved)
      story.send(AppMessage.SelectedPage({ pageId: existingPage.id }))
      const afterSelectedPage = story.model.autoFocusEditorPageId
      story.resolve(SaveWorkspace, localSaved)

      story.send(AppMessage.ClickedCreatePage({ folderId: null, title: "Draft Three" }))
      story.resolve(SaveWorkspace, localSaved)
      story.send(AppMessage.SelectedDirectory({ folderId: null }))
      const afterSelectedDirectory = story.model.autoFocusEditorPageId
      story.resolve(SaveWorkspace, localSaved)

      story.send(AppMessage.ClickedCreatePage({ folderId: null, title: "Draft Four" }))
      story.resolve(SaveWorkspace, localSaved)
      story.send(AppMessage.ClickedCreatePage({ folderId: null }))
      const afterBlankCreate = story.model.autoFocusEditorPageId
      story.resolve(SaveWorkspace, localSaved)

      expect({
        afterDocChanged,
        afterSelectedPage,
        afterSelectedDirectory,
        afterBlankCreate,
      }).toEqual({
        afterDocChanged: null,
        afterSelectedPage: null,
        afterSelectedDirectory: null,
        afterBlankCreate: null,
      })
    }),
  )

  it.effect("falls back to root when ClickedCreatePage receives an unknown folderId", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()

      story.send(AppMessage.ClickedCreatePage({ folderId: FolderId.make("fld-missing") }))
      const created = requirePageById(story.model.pages, story.model.activePageId)

      expect(created.folderId).toBeNull()
      story.resolve(SaveWorkspace, localSaved)
    }),
  )

  it.effect("switches active page, clears overlays, and persists", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const target = requirePage(story.model.pages, 1)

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

  it.effect("moves a page to root, ignores no-op/unknown moves, and reorders pages and folders", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const pageId = story.model.activePageId
      const targetPage = requirePage(story.model.pages, 2)
      const firstFolder = requireFolder(story.model.folders, 0)
      const secondFolder = requireFolder(story.model.folders, 1)

      // Unknown folderId is ignored without issuing a save.
      story.send(AppMessage.MovedPageToFolder({ pageId, folderId: FolderId.make("fld-unknown") }))
      expect(story.pending).toHaveLength(0)

      story.childEmit(Sidebar, SidebarEvents.MovedPageToFolder({ pageId, folderId: null }))
      story.resolve(SaveWorkspace, localSaved)

      // No-op move to the same folder is ignored.
      story.send(AppMessage.MovedPageToFolder({ pageId, folderId: null }))
      expect(story.pending).toHaveLength(0)

      story.childEmit(
        Sidebar,
        SidebarEvents.ReorderedPage({
          pageId,
          targetPageId: targetPage.id,
          position: "after",
        }),
      )
      story.resolve(SaveWorkspace, localSaved)

      story.childEmit(
        Sidebar,
        SidebarEvents.ReorderedFolder({
          folderId: secondFolder.id,
          targetFolderId: firstFolder.id,
          position: "before",
        }),
      )
      story.resolve(SaveWorkspace, localSaved)

      expect({
        movedFolderId: story.model.pages.find((p) => p.id === pageId)?.folderId,
        lastPageId: story.model.pages.at(-1)?.id,
        firstFolderId: story.model.folders[0]?.id,
      }).toEqual({
        movedFolderId: null,
        lastPageId: pageId,
        firstFolderId: secondFolder.id,
      })
    }),
  )

  it.effect("duplicates a page while resetting headerScrolled and closing mobile sidebar", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const source = requirePage(story.model.pages, 0)

      story.send(AppMessage.ChangedViewportMode({ mobile: true }))
      story.send(AppMessage.ClickedToggleSidebar())
      story.send(AppMessage.ScrolledWorkspace({ top: 120 }))

      story.childEmit(Sidebar, SidebarEvents.DuplicatedPage({ pageId: source.id }))
      const duplicatedId = story.model.activePageId

      expect({
        title: story.model.pages.find((p) => p.id === duplicatedId)?.title,
        headerScrolled: story.model.headerScrolled,
        sidebarOpen: story.model.sidebarOpen,
      }).toEqual({
        title: `${source.title} (Copy)`,
        headerScrolled: false,
        sidebarOpen: false,
      })
      story.resolve(SaveWorkspace, localSaved)
    }),
  )

  it.effect("deletes and restores a page via Undo Toast while preserving concurrent edits to other pages", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const firstPage = requirePage(story.model.pages, 0)
      const secondPage = requirePage(story.model.pages, 1)

      story.childEmit(Sidebar, SidebarEvents.DeletedPage({ pageId: firstPage.id }))
      story.resolve(SaveWorkspace, localSaved)

      // Concurrent edit on another page during the 5.5s undo window must survive Undo.
      story.childEmit(
        Sidebar,
        SidebarEvents.RenamedPage({ pageId: secondPage.id, title: "Updated Sibling" }),
      )
      story.resolve(SaveWorkspace, localSaved)

      story.send(AppMessage.ClickedUndoDelete())
      story.resolve(SaveWorkspace, localSaved)

      expect({
        restored: story.model.pages.some((p) => p.id === firstPage.id),
        activePageId: story.model.activePageId,
        siblingTitle: story.model.pages.find((p) => p.id === secondPage.id)?.title,
        pendingTimers: story.pending.length,
      }).toEqual({
        restored: true,
        activePageId: firstPage.id,
        siblingTitle: "Updated Sibling",
        pendingTimers: 0,
      })
    }),
  )

  it.effect("spawns a blank fallback page when deleting the last remaining page", () =>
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
        title: "",
        activeMatches: true,
      })
      story.resolve(ScheduleUndoDismiss, AppMessage.DismissedUndoToast())
    }),
  )
})

describe("AppShell save serialization and dirtyPageId", () => {
  it.effect("queues overlapping saves while saveInFlight is true and dispatches follow-up with fresh version", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const pageId = story.model.activePageId

      story.send(AppMessage.ChangedPageTitle({ value: "Draft v1" }))
      story.resolve(ScheduleDebouncedSave, AppMessage.FlushedDebouncedSave())

      // First save is now in flight.
      expect({
        saveInFlight: story.model.saveInFlight,
        pendingCount: story.pending.length,
      }).toEqual({
        saveInFlight: true,
        pendingCount: 1,
      })

      // Trigger a second save while first is still in flight: must queue, NOT start overlapping SaveWorkspace.
      story.send(AppMessage.ClickedToggleTheme())

      expect({
        saveQueued: story.model.saveQueued,
        pendingCount: story.pending.length,
      }).toEqual({
        saveQueued: true,
        pendingCount: 1,
      })

      // First save completes with version 2 -> follow-up SaveWorkspace immediately dispatches with expectedVersion 2.
      story.resolve(
        SaveWorkspace,
        WorkspaceSaveOutcome.cases.Synced.make({ pageId, draftVersion: 2 }),
      )

      story.expectExact(
        SaveWorkspace.make({
          snapshot: WorkspaceSnapshot.make({
            theme: "dark",
            folders: story.model.folders,
            pages: story.model.pages,
            activePageId: story.model.activePageId,
            activeView: story.model.activeView,
            directoryLayout: story.model.directoryLayout,
          }),
          pageId,
          expectedVersion: 2,
        }),
      )

      story.resolve(
        SaveWorkspace,
        WorkspaceSaveOutcome.cases.Synced.make({ pageId, draftVersion: 3 }),
      )

      expect({
        saveInFlight: story.model.saveInFlight,
        saveQueued: story.model.saveQueued,
        version: story.model.pageVersions.find((entry) => entry.pageId === pageId)?.version,
      }).toEqual({
        saveInFlight: false,
        saveQueued: false,
        version: 3,
      })
    }),
  )

  it.effect("flushes dirtyPageId with its own expectedVersion when switching pages before debounce expires", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const pageA = requirePage(story.model.pages, 0)
      const pageB = requirePage(story.model.pages, 1)

      // Bump pageA to version 4 so pageA (v4) differs from pageB (v1).
      story.send(AppMessage.ChangedPageTitle({ value: "Saved A" }))
      story.resolve(ScheduleDebouncedSave, AppMessage.FlushedDebouncedSave())
      story.resolve(
        SaveWorkspace,
        WorkspaceSaveOutcome.cases.Synced.make({ pageId: pageA.id, draftVersion: 4 }),
      )

      // Edit pageA again (debounced) then switch immediately to pageB.
      story.send(AppMessage.ChangedPageTitle({ value: "Unsaved A Edit" }))
      story.childEmit(Sidebar, SidebarEvents.SelectedPage({ pageId: pageB.id }))

      story.expectExact(
        SaveWorkspace.make({
          snapshot: WorkspaceSnapshot.make({
            theme: story.model.theme,
            folders: story.model.folders,
            pages: story.model.pages,
            activePageId: pageB.id,
            activeView: fileView(pageB.id),
            directoryLayout: story.model.directoryLayout,
          }),
          pageId: pageA.id,
          expectedVersion: 4,
        }),
      )

      story.resolve(
        SaveWorkspace,
        WorkspaceSaveOutcome.cases.Synced.make({ pageId: pageA.id, draftVersion: 5 }),
      )

      expect({
        activePageId: story.model.activePageId,
        dirtyPageId: story.model.dirtyPageId,
        pageAVersion: story.model.pageVersions.find((entry) => entry.pageId === pageA.id)?.version,
      }).toEqual({
        activePageId: pageB.id,
        dirtyPageId: null,
        pageAVersion: 5,
      })
    }),
  )

  it.effect("dispatches queued follow-up on SaveFailed and settles to error only when nothing is queued", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()

      story.send(AppMessage.ClickedToggleTheme())
      story.send(AppMessage.ChangedDirectoryLayout({ layout: "grid" }))

      story.resolve(
        SaveWorkspace,
        WorkspaceSaveOutcome.cases.SaveFailed.make({ reason: "transient" }),
      )

      expect({
        saveInFlight: story.model.saveInFlight,
        saveQueued: story.model.saveQueued,
        saveStatus: story.model.saveStatus,
      }).toEqual({
        saveInFlight: true,
        saveQueued: false,
        saveStatus: "saving",
      })

      story.resolve(
        SaveWorkspace,
        WorkspaceSaveOutcome.cases.SaveFailed.make({ reason: "still-offline" }),
      )

      expect({
        saveInFlight: story.model.saveInFlight,
        saveStatus: story.model.saveStatus,
      }).toEqual({
        saveInFlight: false,
        saveStatus: "error",
      })
    }),
  )
})

describe("AppShell editor bridge and overlays", () => {
  it.effect("syncs DocChanged events into the active page and ignores stale docId or Directory view events", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const activePage = requirePageById(story.model.pages, story.model.activePageId)
      const secondPage = requirePage(story.model.pages, 1)

      const staleDoc = TypespaceDoc.make({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Stale from page-2" }] }],
      })

      // Mismatched docId must be ignored.
      story.send(
        AppMessage.ReceivedEditorEvent({
          event: EditorEvent.cases.DocChanged.make({ doc: staleDoc, docId: secondPage.id }),
        }),
      )
      story.send(selectionOverlayEvent(secondPage.id))

      expect({
        docUnchanged:
          story.model.pages.find((p) => p.id === activePage.id)?.doc === activePage.doc,
        bubble: story.model.bubble,
      }).toEqual({
        docUnchanged: true,
        bubble: null,
      })

      const nextDoc = TypespaceDoc.make({
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 1 },
            content: [{ type: "text", text: "Top" }],
          },
          {
            type: "heading",
            attrs: { level: 2 },
            content: [{ type: "text", text: "Sub" }],
          },
        ],
      })

      story.send(
        AppMessage.ReceivedEditorEvent({
          event: EditorEvent.cases.DocChanged.make({ doc: nextDoc, docId: activePage.id }),
        }),
      )

      expect(story.model.pages.find((p) => p.id === activePage.id)?.doc).toEqual(nextDoc)
      story.resolve(ScheduleDebouncedSave, AppMessage.FlushedDebouncedSave())
      story.resolve(SaveWorkspace, localSaved)

      // In Directory view, DocChanged must also be ignored.
      story.send(AppMessage.SelectedDirectory({ folderId: null }))
      story.resolve(SaveWorkspace, localSaved)
      story.send(
        AppMessage.ReceivedEditorEvent({
          event: EditorEvent.cases.DocChanged.make({ doc: staleDoc, docId: activePage.id }),
        }),
      )
      expect(story.model.pages.find((p) => p.id === activePage.id)?.doc).toEqual(nextDoc)
    }),
  )

  it.effect("forwards EditorOverlays events as EditorActions and clears slash on insert or apply", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const pageKey = story.model.activePageId

      const cases: ReadonlyArray<{
        readonly event: typeof EditorOverlaysEvents.Type
        readonly expected: EditorAction
        readonly clearsSlash?: boolean
      }> = [
        {
          event: EditorOverlaysEvents.ToggledMark({ mark: "italic" }),
          expected: EditorAction.cases.ToggleMark.make({ mark: "italic" }),
        },
        {
          event: EditorOverlaysEvents.SubmittedLink({ href: " https://typespace.dev " }),
          expected: EditorAction.cases.SetLink.make({ href: "https://typespace.dev" }),
        },
        {
          event: EditorOverlaysEvents.RemovedLink(),
          expected: EditorAction.cases.SetLink.make({ href: "" }),
        },
        {
          event: EditorOverlaysEvents.SelectedSlashItem({ kind: "callout", from: 2, to: 7 }),
          expected: EditorAction.cases.ApplySlashItem.make({ kind: "callout", from: 2, to: 7 }),
          clearsSlash: true,
        },
        {
          event: EditorOverlaysEvents.AddedBlock({ blockIndex: 1 }),
          expected: EditorAction.cases.InsertBlock.make({
            kind: "paragraph",
            afterBlockIndex: 1,
          }),
          clearsSlash: true,
        },
        {
          event: EditorOverlaysEvents.ConvertedBlock({ blockIndex: 1, kind: "heading2" }),
          expected: EditorAction.cases.SetBlockType.make({ kind: "heading2", blockIndex: 1 }),
        },
        {
          event: EditorOverlaysEvents.MovedBlock({ blockIndex: 1, direction: "up" }),
          expected: EditorAction.cases.MoveBlock.make({ blockIndex: 1, direction: "up" }),
        },
        {
          event: EditorOverlaysEvents.DuplicatedBlock({ blockIndex: 0 }),
          expected: EditorAction.cases.DuplicateBlock.make({ blockIndex: 0 }),
        },
        {
          event: EditorOverlaysEvents.DeletedBlock({ blockIndex: 0 }),
          expected: EditorAction.cases.DeleteBlock.make({ blockIndex: 0 }),
        },
      ]

      const clearedSlashes = cases.map((entry) => {
        story.send(selectionOverlayEvent())
        story.childEmit(EditorOverlays, pageKey, entry.event)
        story.expectExact(DispatchEditorAction.make({ action: entry.expected }))
        story.resolve(DispatchEditorAction, Component.noop)

        return story.model.slash === null
      })

      expect(clearedSlashes).toEqual(cases.map((entry) => entry.clearsSlash === true))
    }),
  )

  it.effect("closes the sidebar automatically on mobile viewport and page selection", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const target = requirePage(story.model.pages, 1)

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

      story.childEmit(
        SearchPalette,
        SearchPaletteEvents.SelectedPage({ pageId: PageId.make("page-2") }),
      )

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

      expect({
        title: story.model.pages.find((p) => p.id === story.model.activePageId)?.title,
        autoFocusEditorPageId: story.model.autoFocusEditorPageId,
        pendingCommands: story.pending.map((entry) => entry.command.name),
      }).toEqual({
        title: "Sprint Ideas",
        autoFocusEditorPageId: story.model.activePageId,
        pendingCommands: ["Typespace.SaveWorkspace"],
      })
      story.resolve(SaveWorkspace, localSaved)
    }),
  )
})

describe("AppShell optimistic-locking conflict resolution", () => {
  it.effect("resets save state, interrupts debounce on Conflict, and converges via LoadDoc + refresh on Reload", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const pageId = story.model.activePageId

      const serverDoc = TypespaceDoc.make({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "From another tab" }] }],
      })

      story.send(AppMessage.ChangedPageTitle({ value: "Local Draft" }))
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

      expect({
        saveStatus: story.model.saveStatus,
        savePending: story.model.savePending,
        saveInFlight: story.model.saveInFlight,
        saveQueued: story.model.saveQueued,
        serverVersion: story.model.conflict?.serverVersion,
      }).toEqual({
        saveStatus: "idle",
        savePending: false,
        saveInFlight: false,
        saveQueued: false,
        serverVersion: 3,
      })

      story.send(AppMessage.ResolvedConflictReload())
      story.expectExact(
        DispatchEditorAction.make({
          action: EditorAction.cases.LoadDoc.make({ doc: serverDoc, docId: pageId }),
        }),
        LoadWorkspace.make(),
      )
      story.resolve(DispatchEditorAction, Component.noop)
      story.resolve(LoadWorkspace, emptyLoadedWorkspace)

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

  it.effect("keeps conflict on Page A when Page B syncs, and clears conflict when Page A is deleted", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const pageA = requirePage(story.model.pages, 0)
      const pageB = requirePage(story.model.pages, 1)

      const serverDoc = TypespaceDoc.make({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Server A" }] }],
      })

      story.send(
        AppMessage.CompletedSave({
          outcome: WorkspaceSaveOutcome.cases.Conflict.make({
            conflict: VersionConflictInfo.make({
              pageId: pageA.id,
              expectedVersion: 1,
              serverVersion: 3,
              serverDoc,
            }),
          }),
        }),
      )

      // Syncing pageB must NOT clear pageA's conflict.
      story.send(
        AppMessage.CompletedSave({
          outcome: WorkspaceSaveOutcome.cases.Synced.make({ pageId: pageB.id, draftVersion: 2 }),
        }),
      )
      expect(story.model.conflict?.pageId).toBe(pageA.id)

      // Deleting pageA clears its conflict so SSE isn't frozen forever.
      story.childEmit(Sidebar, SidebarEvents.DeletedPage({ pageId: pageA.id }))
      story.resolve(SaveWorkspace, localSaved)
      story.resolve(ScheduleUndoDismiss, AppMessage.DismissedUndoToast())
      expect(story.model.conflict).toBeNull()
    }),
  )

  it.effect("marks saveStatus as error on SaveFailed and retries on RequestedSaveNow", () =>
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

      story.send(AppMessage.RequestedSaveNow())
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

  it.effect("queues early SSE RemoteChange before initial LoadWorkspace hydrates and drains it after hydration", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(AppShell, {})

      // RemoteChange arrives BEFORE initial LoadWorkspace resolves -> must NOT interrupt LoadWorkspace.
      story.subscription(
        "Typespace.WorkspaceEvents",
        AppMessage.ReceivedWorkspaceEvent({ event: remoteChangePayload }),
      )

      expect({
        hydrated: story.model.hydrated,
        pendingRemoteRefresh: story.model.pendingRemoteRefresh,
        interrupted: story.interrupted.length,
      }).toEqual({
        hydrated: false,
        pendingRemoteRefresh: true,
        interrupted: 0,
      })

      // Initial LoadWorkspace resolves -> hydrates and immediately dispatches follow-up refresh.
      story.resolve(LoadWorkspace, emptyLoadedWorkspace)

      expect({
        hydrated: story.model.hydrated,
        pendingRemoteRefresh: story.model.pendingRemoteRefresh,
        pendingLoads: story.pending.length,
      }).toEqual({
        hydrated: true,
        pendingRemoteRefresh: false,
        pendingLoads: 1,
      })

      story.resolve(LoadWorkspace, emptyLoadedWorkspace)
    }),
  )

  it.effect("refreshes workspace on RemoteChange when idle and only loads editor doc if active page doc changed", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const activePage = requirePageById(story.model.pages, story.model.activePageId)
      const secondPage = requirePage(story.model.pages, 1)

      const updatedSecondPage = Page.make({ ...secondPage, title: "Updated Remotely" })

      story.subscription(
        "Typespace.WorkspaceEvents",
        AppMessage.ReceivedWorkspaceEvent({ event: remoteChangePayload }),
      )
      story.resolve(
        LoadWorkspace,
        makeRemoteLoadResult({
          theme: "dark",
          folders: story.model.folders,
          pages: story.model.pages.map((p) => (p.id === secondPage.id ? updatedSecondPage : p)),
          activePageId: secondPage.id,
          versions: [{ pageId: secondPage.id, version: 2 }],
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

      const remoteDoc = TypespaceDoc.make({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Edited on desktop" }] }],
      })

      const updatedActivePage = Page.make({ ...activePage, doc: remoteDoc })

      story.send(selectionOverlayEvent(activePage.id))
      story.subscription(
        "Typespace.WorkspaceEvents",
        AppMessage.ReceivedWorkspaceEvent({ event: remoteChangePayload }),
      )
      story.resolve(
        LoadWorkspace,
        makeRemoteLoadResult({
          folders: story.model.folders,
          pages: story.model.pages.map((p) => (p.id === activePage.id ? updatedActivePage : p)),
          activePageId: activePage.id,
          versions: [{ pageId: activePage.id, version: 3 }],
        }),
      )

      story.expectExact(
        DispatchEditorAction.make({
          action: EditorAction.cases.LoadDoc.make({ doc: remoteDoc, docId: activePage.id }),
        }),
      )
      story.resolve(DispatchEditorAction, Component.noop)

      expect({
        doc: story.model.pages.find((p) => p.id === activePage.id)?.doc,
        version: story.model.pageVersions.find((v) => v.pageId === activePage.id)?.version,
        bubble: story.model.bubble,
      }).toEqual({
        doc: remoteDoc,
        version: 3,
        bubble: null,
      })
    }),
  )

  it.effect("defers remote refresh while user has unsaved local edits and runs it after save settles", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const activeId = story.model.activePageId
      const otherPage = requirePage(story.model.pages, 1)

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
        LoadWorkspace,
        makeRemoteLoadResult({
          folders: story.model.folders,
          pages: story.model.pages.map((p) => (p.id === otherPage.id ? updatedOther : p)),
          activePageId: activeId,
          versions: [{ pageId: activeId, version: 2 }],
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

  it.effect("defers an in-flight remote refresh without overwriting local edits until save completes", () =>
    Effect.gen(function* () {
      const story = yield* makeBootedStory()
      const activePage = requirePageById(story.model.pages, story.model.activePageId)
      const secondPage = requirePage(story.model.pages, 1)

      story.subscription(
        "Typespace.WorkspaceEvents",
        AppMessage.ReceivedWorkspaceEvent({ event: remoteChangePayload }),
      )

      // User starts editing before LoadWorkspace returns.
      story.send(AppMessage.ChangedPageTitle({ value: "Local Typing" }))

      const remoteActive = Page.make({ ...activePage, title: "Remote Overwrite" })
      const remoteSecond = Page.make({ ...secondPage, title: "Sibling Updated" })

      story.resolve(
        LoadWorkspace,
        makeRemoteLoadResult({
          folders: story.model.folders,
          pages: story.model.pages.map((p) => {
            if (p.id === activePage.id) return remoteActive

            if (p.id === secondPage.id) return remoteSecond

            return p
          }),
          activePageId: activePage.id,
          versions: [
            { pageId: activePage.id, version: 5 },
            { pageId: secondPage.id, version: 2 },
          ],
        }),
      )

      expect({
        activeTitle: story.model.pages.find((p) => p.id === activePage.id)?.title,
        secondTitle: story.model.pages.find((p) => p.id === secondPage.id)?.title,
        pendingRemoteRefresh: story.model.pendingRemoteRefresh,
      }).toEqual({
        activeTitle: "Local Typing",
        secondTitle: secondPage.title,
        pendingRemoteRefresh: true,
      })

      story.resolve(ScheduleDebouncedSave, AppMessage.FlushedDebouncedSave())
      story.resolve(SaveWorkspace, localSaved)
      story.resolve(
        LoadWorkspace,
        makeRemoteLoadResult({
          folders: story.model.folders,
          pages: story.model.pages.map((p) => (p.id === secondPage.id ? remoteSecond : p)),
          activePageId: activePage.id,
          versions: [{ pageId: secondPage.id, version: 2 }],
        }),
      )

      expect({
        secondTitle: story.model.pages.find((p) => p.id === secondPage.id)?.title,
        pendingRemoteRefresh: story.model.pendingRemoteRefresh,
      }).toEqual({
        secondTitle: "Sibling Updated",
        pendingRemoteRefresh: false,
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
      story.resolve(LoadWorkspace, emptyLoadedWorkspace)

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
        folders: [
          {
            id: FolderId.make("fld-saved"),
            parentId: null,
            name: "Persisted Folder",
            isOpen: true,
          },
        ],
        pages: [
          {
            id: PageId.make("page-saved"),
            folderId: FolderId.make("fld-saved"),
            kind: "note",
            title: "Loaded Page",
            doc: TypespaceDoc.make({
              type: "doc",
              content: [
                {
                  type: "heading",
                  attrs: { level: 1 },
                  content: [{ type: "text", text: "Section One" }],
                },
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

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(AppShell, {})

        yield* Queue.offer(eventQueue, WorkspaceEvent.cases.Reconnecting.make({}))
        yield* TestClock.adjust("0 millis")
        yield* play.expect(Locator.text("Reconnecting…")).toExist()

        yield* Queue.offer(eventQueue, WorkspaceEvent.cases.Connected.make({}))
        yield* TestClock.adjust("0 millis")
        yield* play.expect(Locator.text("Reconnecting…")).toBeAbsent()
      }).pipe(Effect.scoped, Effect.provide(makeLiveTestLayer(undefined, testEventsLayer)))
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
