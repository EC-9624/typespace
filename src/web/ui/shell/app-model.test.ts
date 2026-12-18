import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Option, Schema } from "effect"
import { TestClock } from "effect/testing"
import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlPlay, TestHtmlHost } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import {
  Folder,
  FolderId,
  Page,
  PageId,
  TypespaceDoc,
  defaultFileKind,
  directoryView,
  fileView,
  rootDirectoryView,
  seedFolders,
  seedPages,
} from "../../../shared/domain/document.ts"
import {
  PageVersionEntry,
  WorkspaceLoadResult,
  WorkspaceSaveOutcome,
  WorkspaceStorageError,
  WorkspaceSyncService,
} from "../../../shared/domain/workspace.ts"
import {
  AppMessage,
  LoadWorkspace,
  SAVE_DEBOUNCE_MS,
  SaveWorkspace,
  ScheduleDebouncedSave,
  ScheduleUndoDismiss,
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

function makePage(id: string, title = "Sample", folderId: FolderId | null = null): Page {
  return Page.make({
    id: PageId.make(id),
    folderId,
    kind: defaultFileKind,
    title,
    doc: TypespaceDoc.make({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Body" }] }],
    }),
  })
}

describe("LoadWorkspace", () => {
  it.effect("loads workspace snapshot through WorkspaceSyncService and falls back cleanly on storage error", () =>
    Effect.gen(function* () {
      const Msg = UiSchema.TaggedEnum({
        Trigger: {},
        Done: { loaded: WorkspaceLoadResult },
      })

      const Harness = Html.component({
        name: "LoadWorkspaceHarness",
        model: Schema.Struct({ status: Schema.String }),
        message: Msg,
      }).make({
        init: () => ({ status: "idle" }),
        update: {
          Trigger: ($) =>
            $.run(LoadWorkspace.make().pipe(Command.map((loaded) => Msg.Done({ loaded })))),
          Done: ($, payload) =>
            $.evolve({
              status: payload.loaded.snapshot === null ? "empty" : payload.loaded.snapshot.theme,
            }),
        },
        view: (h, model) =>
          h.div.children(
            h.div.attr("role", "status").children(model.status),
            h.button.attr("type", "button").on("click", Msg.Trigger()).children("Load"),
          ),
      })

      const initialSnapshot = snapshotOf({ ...buildInitialModel(), theme: "dark" })

      const okSync = Layer.succeed(
        WorkspaceSyncService,
        WorkspaceSyncService.of({
          load: Effect.succeed(
            WorkspaceLoadResult.make({ snapshot: initialSnapshot, versions: [] }),
          ),
          save: () => Effect.succeed(WorkspaceSaveOutcome.cases.LocalSaved.make({})),
        }),
      )

      const failingSync = Layer.succeed(
        WorkspaceSyncService,
        WorkspaceSyncService.of({
          load: Effect.fail(new WorkspaceStorageError({ operation: "load", cause: new Error("io") })),
          save: () => Effect.succeed(WorkspaceSaveOutcome.cases.LocalSaved.make({})),
        }),
      )

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(Harness, {})

        yield* play.click("Load")
        yield* play.expect(HtmlLocator.role("status")).toHaveText("dark")
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            LoadWorkspace.layer.pipe(Layer.provide(okSync)),
            TestHost.layer(),
            TestHtmlHost.layer(),
          ),
        ),
      )

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(Harness, {})

        yield* play.click("Load")
        yield* play.expect(HtmlLocator.role("status")).toHaveText("empty")
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            LoadWorkspace.layer.pipe(Layer.provide(failingSync)),
            TestHost.layer(),
            TestHtmlHost.layer(),
          ),
        ),
      )
    }),
  )
})

describe("SaveWorkspace", () => {
  it.effect("forwards save to WorkspaceSyncService and maps WorkspaceStorageError to SaveFailed", () =>
    Effect.gen(function* () {
      const Msg = UiSchema.TaggedEnum({
        Trigger: {},
        Done: { outcome: WorkspaceSaveOutcome },
      })

      const baseModel = buildInitialModel()

      const Harness = Html.component({
        name: "SaveWorkspaceHarness",
        model: Schema.Struct({ status: Schema.String }),
        message: Msg,
      }).make({
        init: () => ({ status: "idle" }),
        update: {
          Trigger: ($) =>
            $.run(
              SaveWorkspace.make({
                snapshot: snapshotOf(baseModel),
                pageId: baseModel.activePageId,
                expectedVersion: 1,
              }).pipe(Command.map((outcome) => Msg.Done({ outcome }))),
            ),
          Done: ($, payload) =>
            $.evolve({
              status: WorkspaceSaveOutcome.match(payload.outcome, {
                LocalSaved: () => "local",
                Synced: (synced) => `synced:${synced.draftVersion}`,
                Conflict: () => "conflict",
                SaveFailed: (failed) => `failed:${failed.reason}`,
              }),
            }),
        },
        view: (h, model) =>
          h.div.children(
            h.div.attr("role", "status").children(model.status),
            h.button.attr("type", "button").on("click", Msg.Trigger()).children("Save"),
          ),
      })

      const failingSync = Layer.succeed(
        WorkspaceSyncService,
        WorkspaceSyncService.of({
          load: Effect.succeed(WorkspaceLoadResult.make({ snapshot: null, versions: [] })),
          save: () =>
            Effect.fail(
              new WorkspaceStorageError({ operation: "http.saveWorkspace", cause: new Error("net") }),
            ),
        }),
      )

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(Harness, {})

        yield* play.click("Save")
        yield* play.expect(HtmlLocator.role("status")).toHaveText("failed:http.saveWorkspace")
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            SaveWorkspace.layer.pipe(Layer.provide(failingSync)),
            TestHost.layer(),
            TestHtmlHost.layer(),
          ),
        ),
      )
    }),
  )
})

describe("ScheduleDebouncedSave", () => {
  it.effect(`emits FlushedDebouncedSave after ${SAVE_DEBOUNCE_MS}ms`, () =>
    Effect.gen(function* () {
      const Harness = Html.component({
        name: "DebounceHarness",
        model: Schema.Struct({ flushed: Schema.Boolean }),
        message: AppMessage,
      }).make({
        init: ($) => $.set({ flushed: false }).run(ScheduleDebouncedSave.make()),
        update: ($, msg) =>
          AppMessage.guards.FlushedDebouncedSave(msg) ? $.evolve({ flushed: true }) : $.model,
        view: (h, model) =>
          h.div.attr("role", "status").children(model.flushed ? "flushed" : "waiting"),
      })

      const play = yield* HtmlPlay.make(Harness, {})

      yield* TestClock.adjust(`${SAVE_DEBOUNCE_MS - 10} millis`)
      yield* play.expect(HtmlLocator.role("status")).toHaveText("waiting")

      yield* TestClock.adjust("10 millis")
      yield* play.expect(HtmlLocator.role("status")).toHaveText("flushed")
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(TestHost.layer(), TestHtmlHost.layer()))),
  )
})

describe("ScheduleUndoDismiss", () => {
  it.effect("emits DismissedUndoToast after 5500ms", () =>
    Effect.gen(function* () {
      const Harness = Html.component({
        name: "UndoDismissHarness",
        model: Schema.Struct({ dismissed: Schema.Boolean }),
        message: AppMessage,
      }).make({
        init: ($) => $.set({ dismissed: false }).run(ScheduleUndoDismiss.make()),
        update: ($, msg) =>
          AppMessage.guards.DismissedUndoToast(msg) ? $.evolve({ dismissed: true }) : $.model,
        view: (h, model) =>
          h.div.attr("role", "status").children(model.dismissed ? "dismissed" : "visible"),
      })

      const play = yield* HtmlPlay.make(Harness, {})

      yield* TestClock.adjust("5400 millis")
      yield* play.expect(HtmlLocator.role("status")).toHaveText("visible")

      yield* TestClock.adjust("100 millis")
      yield* play.expect(HtmlLocator.role("status")).toHaveText("dismissed")
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(TestHost.layer(), TestHtmlHost.layer()))),
  )
})

describe("buildInitialModel", () => {
  it("initializes unhydrated seed workspace with idle save flags and File view", () => {
    const model = buildInitialModel()
    const firstSeed = Option.getOrThrow(Option.fromNullishOr(seedPages[0]))

    expect(model.pages).toHaveLength(seedPages.length)
    expect({
      theme: model.theme,
      hydrated: model.hydrated,
      autoFocusEditorPageId: model.autoFocusEditorPageId,
      saveInFlight: model.saveInFlight,
      saveQueued: model.saveQueued,
      dirtyPageId: model.dirtyPageId,
      folderCount: model.folders.length,
      versions: model.pageVersions.map((entry) => entry.version),
      activePageId: model.activePageId,
      activeView: model.activeView,
      directoryLayout: model.directoryLayout,
    }).toEqual({
      theme: "light",
      hydrated: false,
      autoFocusEditorPageId: null,
      saveInFlight: false,
      saveQueued: false,
      dirtyPageId: null,
      folderCount: seedFolders.length,
      versions: seedPages.map(() => 1),
      activePageId: firstSeed.id,
      activeView: fileView(firstSeed.id),
      directoryLayout: "list",
    })
  })
})

describe("withPageVersion", () => {
  it("updates an existing version entry or appends a new entry without mutating input", () => {
    const firstId = PageId.make("page-1")
    const secondId = PageId.make("page-2")
    const initial = [PageVersionEntry.make({ pageId: firstId, version: 1 })]

    const updatedExisting = withPageVersion(initial, firstId, 3)
    const appendedNew = withPageVersion(updatedExisting, secondId, 2)

    expect(initial[0]?.version).toBe(1)
    expect(updatedExisting).toEqual([PageVersionEntry.make({ pageId: firstId, version: 3 })])
    expect(appendedNew).toEqual([
      PageVersionEntry.make({ pageId: firstId, version: 3 }),
      PageVersionEntry.make({ pageId: secondId, version: 2 }),
    ])
  })
})

describe("findActivePage", () => {
  it("returns the active page and falls back to the first page if activePageId is absent", () => {
    const base = buildInitialModel()
    const customPage = makePage("page-x", "First Custom")

    const withCustom = {
      ...base,
      pages: [customPage],
      activePageId: PageId.make("unknown-id"),
    }

    expect(findActivePage(base).id).toBe(base.activePageId)
    expect(findActivePage(withCustom).id).toBe(customPage.id)
  })
})

describe("snapshotOf", () => {
  it("extracts workspace persistence fields including activeView and directoryLayout", () => {
    const model = buildInitialModel()

    const snapshot = snapshotOf({
      ...model,
      theme: "dark",
      activeView: rootDirectoryView(),
      directoryLayout: "grid",
    })

    expect({
      theme: snapshot.theme,
      activePageId: snapshot.activePageId,
      activeView: snapshot.activeView,
      directoryLayout: snapshot.directoryLayout,
      pagesLen: snapshot.pages.length,
    }).toEqual({
      theme: "dark",
      activePageId: model.activePageId,
      activeView: rootDirectoryView(),
      directoryLayout: "grid",
      pagesLen: model.pages.length,
    })
  })
})

describe("resolveActiveView", () => {
  it("defaults to fileView(fallbackPageId) when activeView is undefined", () => {
    const pageA = makePage("page-a", "Alpha")

    expect(resolveActiveView(undefined, [], [pageA], pageA.id)).toEqual(fileView(pageA.id))
  })

  it("restores valid directory/file views and falls back when targets are missing", () => {
    const folderA = Folder.make({
      id: FolderId.make("fld-a"),
      parentId: null,
      name: "Alpha",
      isOpen: true,
    })

    const pageA = makePage("page-a", "Alpha")

    expect({
      validDir: resolveActiveView(directoryView(folderA.id), [folderA], [pageA], pageA.id),
      missingDir: resolveActiveView(
        directoryView(FolderId.make("fld-gone")),
        [folderA],
        [pageA],
        pageA.id,
      ),
      missingFile: resolveActiveView(
        fileView(PageId.make("page-gone")),
        [folderA],
        [pageA],
        pageA.id,
      ),
    }).toEqual({
      validDir: directoryView(folderA.id),
      missingDir: rootDirectoryView(),
      missingFile: fileView(pageA.id),
    })
  })
})

describe("updateById", () => {
  it("updates only the targeted item while preserving siblings", () => {
    const pageA = makePage("page-a", "Alpha")
    const pageB = makePage("page-b", "Beta")

    const next = updateById([pageA, pageB], pageB.id, (page) =>
      Page.make({ ...page, title: "Beta Updated" }),
    )

    expect(next[0]?.title).toBe("Alpha")
    expect(next[1]?.title).toBe("Beta Updated")
  })
})

describe("reorderPageInList", () => {
  it("moves a page before or after a target page and adopts the target folderId", () => {
    const folderA = FolderId.make("fld-a")
    const folderB = FolderId.make("fld-b")
    const p1 = makePage("page-1", "One", folderA)
    const p2 = makePage("page-2", "Two", folderA)
    const p3 = makePage("page-3", "Three", folderB)

    const moved = reorderPageInList([p1, p2, p3], p3.id, p1.id, "before")

    expect(moved?.map((p) => p.id)).toEqual([p3.id, p1.id, p2.id])
    expect(moved?.[0]?.folderId).toBe(folderA)
    expect(reorderPageInList([p1, p2], p1.id, p1.id, "after")).toBeNull()
  })
})

describe("openFolderAncestors", () => {
  it("expands the target folder and every collapsed ancestor up to the root", () => {
    const grand = Folder.make({ id: FolderId.make("f-g"), parentId: null, name: "Grand", isOpen: false })
    const parent = Folder.make({ id: FolderId.make("f-p"), parentId: grand.id, name: "Parent", isOpen: false })
    const sibling = Folder.make({ id: FolderId.make("f-s"), parentId: null, name: "Sibling", isOpen: false })

    const opened = openFolderAncestors([grand, parent, sibling], parent.id)

    expect(opened.map((folder) => ({ id: folder.id, isOpen: folder.isOpen }))).toEqual([
      { id: grand.id, isOpen: true },
      { id: parent.id, isOpen: true },
      { id: sibling.id, isOpen: false },
    ])
  })
})

describe("moveFolderToParent", () => {
  it("moves a folder under a nested parent, expands ancestors, and returns null on no-op or cycle", () => {
    const grand = Folder.make({ id: FolderId.make("f-g"), parentId: null, name: "Grand", isOpen: false })
    const parent = Folder.make({ id: FolderId.make("f-p"), parentId: grand.id, name: "Parent", isOpen: false })
    const child = Folder.make({ id: FolderId.make("f-c"), parentId: null, name: "Child", isOpen: true })

    const nested = Option.getOrThrow(
      Option.fromNullishOr(moveFolderToParent([grand, parent, child], child.id, parent.id)),
    )

    expect({
      childParent: nested.find((f) => f.id === child.id)?.parentId,
      grandOpen: nested.find((f) => f.id === grand.id)?.isOpen,
      parentOpen: nested.find((f) => f.id === parent.id)?.isOpen,
      cyclic: moveFolderToParent(nested, parent.id, child.id),
      sameParent: moveFolderToParent(nested, child.id, parent.id),
    }).toEqual({
      childParent: parent.id,
      grandOpen: true,
      parentOpen: true,
      cyclic: null,
      sameParent: null,
    })
  })
})

describe("reorderFolderInList", () => {
  it("reorders folders before or after target and returns null for cyclic or self moves", () => {
    const f1 = Folder.make({ id: FolderId.make("f-1"), parentId: null, name: "One", isOpen: true })

    const f2 = Folder.make({
      id: FolderId.make("f-2"),
      parentId: f1.id,
      name: "Two",
      isOpen: true,
    })

    const f3 = Folder.make({
      id: FolderId.make("f-3"),
      parentId: null,
      name: "Three",
      isOpen: true,
    })

    const moved = reorderFolderInList([f1, f2, f3], f3.id, f2.id, "after")

    expect(moved?.map((f) => ({ id: f.id, parentId: f.parentId }))).toEqual([
      { id: f1.id, parentId: null },
      { id: f2.id, parentId: f1.id },
      { id: f3.id, parentId: f1.id },
    ])
    expect(reorderFolderInList([f1, f2, f3], f1.id, f2.id, "before")).toBeNull()
    expect(reorderFolderInList([f1, f2, f3], f1.id, f1.id, "after")).toBeNull()
  })
})
