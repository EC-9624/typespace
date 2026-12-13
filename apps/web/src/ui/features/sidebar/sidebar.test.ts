import { describe, expect, it } from "@effect/vitest"
import { Effect, Predicate, Schema } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { Folder, FolderId, Page, PageId, TypespaceDoc } from "@typespace/shared/domain/document"
import { defaultFileKind } from "@typespace/shared/domain/file-kinds"
import {
  type WorkspaceView,
  directoryView,
  fileView,
  rootDirectoryView,
} from "@typespace/shared/domain/views"
import { MountAutoFocus, MountMenuFocus } from "@typespace/ui/a11y-mount"
import {
  CopyPageMarkdown,
  FOLDER_DRAG_MIME,
  PAGE_DRAG_MIME,
  ScheduleResetCopied,
  Sidebar,
  SidebarEvents,
} from "./sidebar.ts"
import { SidebarMessage } from "./sidebar-view.ts"

const testFolder = Folder.make({
  id: FolderId.make("fld-1"),
  parentId: null,
  name: "Notes",
  isOpen: true,
})

const nestedFolder = Folder.make({
  id: FolderId.make("fld-sub"),
  parentId: testFolder.id,
  name: "Specs",
  isOpen: true,
})

const emptyFolder = Folder.make({
  id: FolderId.make("fld-empty"),
  parentId: null,
  name: "Archive",
  isOpen: true,
})

const testPage = Page.make({
  id: PageId.make("page-1"),
  folderId: testFolder.id,
  kind: defaultFileKind,
  title: "Quiet Tools",
  doc: TypespaceDoc.make({ type: "doc", content: [{ type: "paragraph" }] }),
})

const secondPage = Page.make({
  id: PageId.make("page-2"),
  folderId: testFolder.id,
  kind: defaultFileKind,
  title: "Second Note",
  doc: TypespaceDoc.make({ type: "doc", content: [{ type: "paragraph" }] }),
})

function makeSidebarScene(options?: {
  readonly theme?: "light" | "dark"
  readonly folders?: ReadonlyArray<Folder>
  readonly pages?: ReadonlyArray<Page>
  readonly activeView?: WorkspaceView
}) {
  return HtmlScene.make(Sidebar, {
    theme: options?.theme ?? "dark",
    folders: [...(options?.folders ?? [testFolder, emptyFolder])],
    pages: [...(options?.pages ?? [testPage])],
    activeView: options?.activeView ?? fileView(testPage.id),
  })
}

describe("Sidebar", () => {
  it.effect("renders a clickable Workspace root row and highlights it when viewing root directory", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene({ activeView: rootDirectoryView() })

      scene
        .expect(HtmlLocator.role("button", { name: "Workspace" }))
        .toHaveAttribute("aria-current", "page")
        .click(HtmlLocator.role("button", { name: "Workspace" }))
        .emitted(SidebarEvents.SelectedDirectory({ folderId: null }))
    }).pipe(Effect.scoped),
  )

  it.effect("splits folder clicks so chevron toggles expansion while folder name selects DirectoryView", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene({
        folders: [testFolder, nestedFolder, emptyFolder],
        activeView: directoryView(testFolder.id),
      })

      scene
        .expect(HtmlLocator.role("button", { name: testFolder.name }))
        .toHaveAttribute("aria-current", "page")
        .expect(HtmlLocator.role("button", { name: nestedFolder.name }))
        .toExist()
        .click(HtmlLocator.role("button", { name: `Collapse ${testFolder.name}` }))
        .emitted(SidebarEvents.ToggledFolder({ folderId: testFolder.id }))
        .click(HtmlLocator.role("button", { name: nestedFolder.name }))
        .emitted(SidebarEvents.SelectedDirectory({ folderId: nestedFolder.id }))
    }).pipe(Effect.scoped),
  )

  it.effect("creates a root folder with a unique UUID in inline rename mode and emits CreatedFolder + RenamedFolder", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene()

      scene.click(HtmlLocator.role("button", { name: "New folder" }))

      const createdEvent = scene.current.emitted[0]

      if (!Predicate.isTagged(createdEvent, "CreatedFolder")) {
        expect.unreachable("Expected CreatedFolder event")
      }

      expect({
        startsWithFld: createdEvent.id.startsWith("fld-"),
        name: createdEvent.name,
        parentId: createdEvent.parentId,
      }).toEqual({
        startsWithFld: true,
        name: "Folder 3",
        parentId: null,
      })

      const createdFolder = Folder.make({
        id: createdEvent.id,
        parentId: null,
        name: "Folder 3",
        isOpen: true,
      })

      scene
        .emitted(createdEvent)
        .props({
          theme: "dark",
          folders: [testFolder, emptyFolder, createdFolder],
          pages: [testPage],
          activeView: fileView(testPage.id),
        })
        .expectMount(MountAutoFocus({ selectText: true }))
        .type(HtmlLocator.label("Rename Folder 3"), "Research Notes")
        .keydown(HtmlLocator.label("Rename Folder 3"), "Enter")
        .emitted(
          SidebarEvents.RenamedFolder({
            folderId: createdEvent.id,
            name: Schema.NonEmptyString.make("Research Notes"),
          }),
        )
    }).pipe(Effect.scoped),
  )

  it.effect("supports New subfolder, filtered Move to, and Delete inside folder actions menu", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene({
        folders: [testFolder, nestedFolder, emptyFolder],
      })

      scene
        .click(HtmlLocator.role("button", { name: `Folder actions for ${testFolder.name}` }))
        .expectMount(MountMenuFocus({}))
        .expect(HtmlLocator.role("menuitemradio", { name: nestedFolder.name }))
        .toBeAbsent()
        .expect(HtmlLocator.role("menuitemradio", { name: "Workspace (Root)" }))
        .toExist()
        .click(HtmlLocator.role("menuitemradio", { name: emptyFolder.name }))
        .emitted(
          SidebarEvents.MovedFolderToParent({
            folderId: testFolder.id,
            parentId: emptyFolder.id,
          }),
        )
        .click(HtmlLocator.role("button", { name: `Folder actions for ${testFolder.name}` }))
        .expectMount(MountMenuFocus({}))
        .click(HtmlLocator.role("menuitem", { name: "New subfolder" }))

      const createdSub = scene.current.emitted[0]

      if (!Predicate.isTagged(createdSub, "CreatedFolder")) {
        expect.unreachable("Expected CreatedFolder event for subfolder")
      }

      expect(createdSub.parentId).toBe(testFolder.id)

      scene
        .emitted(createdSub)
        .click(HtmlLocator.role("button", { name: `Folder actions for ${emptyFolder.name}` }))
        .expectMount(MountMenuFocus({}))
        .click(HtmlLocator.role("menuitem", { name: "Delete" }))
        .emitted(SidebarEvents.DeletedFolder({ folderId: emptyFolder.id }))
    }).pipe(Effect.scoped),
  )

  it.effect("dispatches page creation and search palette from the sidebar header", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene()

      scene
        .click(HtmlLocator.role("button", { name: "New page" }))
        .emitted(SidebarEvents.CreatedPage({ folderId: null }))
        .click(HtmlLocator.role("button", { name: "Search pages" }))
        .emitted(SidebarEvents.OpenedSearch())
    }).pipe(Effect.scoped),
  )

  it.effect("opens page menu locally and emits DuplicatedPage and MovedPageToFolder", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene()

      scene
        .click(HtmlLocator.role("button", { name: `Page actions for ${testPage.title}` }))
        .expectMount(MountMenuFocus({}))
        .click(HtmlLocator.role("menuitem", { name: "Duplicate" }))
        .emitted(SidebarEvents.DuplicatedPage({ pageId: testPage.id }))
        .expect(HtmlLocator.role("menu", { name: `Actions for ${testPage.title}` }))
        .toBeAbsent()
        .click(HtmlLocator.role("button", { name: `Page actions for ${testPage.title}` }))
        .expectMount(MountMenuFocus({}))
        .click(HtmlLocator.role("menuitemradio", { name: emptyFolder.name }))
        .emitted(SidebarEvents.MovedPageToFolder({ pageId: testPage.id, folderId: emptyFolder.id }))
    }).pipe(Effect.scoped),
  )

  it.effect("commits or cancels inline page renaming via Enter and Escape", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene()

      scene
        .click(HtmlLocator.role("button", { name: `Page actions for ${testPage.title}` }))
        .expectMount(MountMenuFocus({}))
        .click(HtmlLocator.role("menuitem", { name: "Rename" }))
        .expectMount(MountAutoFocus({ selectText: true }))

      const input = HtmlLocator.label(`Rename ${testPage.title}`)

      scene
        .type(input, "Discarded")
        .keydown(input, "Escape")
        .expect(HtmlLocator.label(`Rename ${testPage.title}`))
        .toBeAbsent()
        .click(HtmlLocator.role("button", { name: `Page actions for ${testPage.title}` }))
        .expectMount(MountMenuFocus({}))
        .click(HtmlLocator.role("menuitem", { name: "Rename" }))
        .expectMount(MountAutoFocus({ selectText: true }))
        .type(input, "Renamed Note")
        .keydown(input, "Enter")
        .emitted(SidebarEvents.RenamedPage({ pageId: testPage.id, title: "Renamed Note" }))
    }).pipe(Effect.scoped),
  )

  it.effect("moves dropped pages and nested folders to Workspace root and toggles theme", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene({
        folders: [testFolder, nestedFolder, emptyFolder],
      })

      scene
        .expect(Locator.text("Unfiled"))
        .toBeAbsent()
        .drop(HtmlLocator.role("button", { name: "Workspace" }), {
          data: { [PAGE_DRAG_MIME]: testPage.id },
        })
        .emitted(SidebarEvents.MovedPageToFolder({ pageId: testPage.id, folderId: null }))
        .drop(HtmlLocator.role("button", { name: "Workspace" }), {
          data: { [FOLDER_DRAG_MIME]: nestedFolder.id },
        })
        .emitted(SidebarEvents.MovedFolderToParent({ folderId: nestedFolder.id, parentId: null }))
        .click(HtmlLocator.role("button", { name: "Switch to light mode" }))
        .emitted(SidebarEvents.ToggledTheme())
    }).pipe(Effect.scoped),
  )

  it.effect("reorders pages when dropping onto another page or clicking Move up in menu", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene({ pages: [testPage, secondPage] })

      scene
        .drop(Locator.text(testPage.title), {
          data: { [PAGE_DRAG_MIME]: secondPage.id },
          y: 2,
          height: 28,
        })
        .emitted(
          SidebarEvents.ReorderedPage({
            pageId: secondPage.id,
            targetPageId: testPage.id,
            position: "before",
          }),
        )
        .click(HtmlLocator.role("button", { name: `Page actions for ${secondPage.title}` }))
        .expectMount(MountMenuFocus({}))
        .click(HtmlLocator.role("menuitem", { name: "Move up" }))
        .emitted(
          SidebarEvents.ReorderedPage({
            pageId: secondPage.id,
            targetPageId: testPage.id,
            position: "before",
          }),
        )
    }).pipe(Effect.scoped),
  )

  it.effect("supports moving pages into nested folders, reparenting folders, cycle blocking, and edge reordering", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene({
        folders: [testFolder, nestedFolder, emptyFolder],
      })

      scene
        .drop(Locator.text(nestedFolder.name), {
          data: { [PAGE_DRAG_MIME]: testPage.id },
        })
        .emitted(SidebarEvents.MovedPageToFolder({ pageId: testPage.id, folderId: nestedFolder.id }))
        .drop(Locator.text(testFolder.name), {
          data: { [FOLDER_DRAG_MIME]: emptyFolder.id },
          y: 18,
          height: 36,
        })
        .emitted(
          SidebarEvents.MovedFolderToParent({
            folderId: emptyFolder.id,
            parentId: testFolder.id,
          }),
        )
        .drop(Locator.text(testFolder.name), {
          data: { [FOLDER_DRAG_MIME]: emptyFolder.id },
          y: 32,
          height: 36,
        })
        .emitted(
          SidebarEvents.ReorderedFolder({
            folderId: emptyFolder.id,
            targetFolderId: testFolder.id,
            position: "after",
          }),
        )
        .drop(Locator.text(nestedFolder.name), {
          data: { [FOLDER_DRAG_MIME]: testFolder.id },
          y: 18,
          height: 36,
        })

      expect(scene.current.emitted).toEqual([])
    }).pipe(Effect.scoped),
  )
})

describe("CopyPageMarkdown", () => {
  it.effect("copies page markdown from the sidebar page menu and shows Copied feedback", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene()

      scene
        .click(HtmlLocator.role("button", { name: `Page actions for ${testPage.title}` }))
        .expectMount(MountMenuFocus({}))
        .click(HtmlLocator.role("menuitem", { name: "Copy Markdown" }))
        .resolve(CopyPageMarkdown, SidebarMessage.CompletedCopy({ pageId: testPage.id }))
        .expect(HtmlLocator.role("menuitem", { name: "Copied" }))
        .toExist()
        .resolve(ScheduleResetCopied, SidebarMessage.ResetCopied())
    }).pipe(Effect.scoped),
  )
})

describe("ScheduleResetCopied", () => {
  it.effect("resets Copied label back to Copy Markdown after the reset command resolves", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene()

      scene
        .click(HtmlLocator.role("button", { name: `Page actions for ${testPage.title}` }))
        .expectMount(MountMenuFocus({}))
        .click(HtmlLocator.role("menuitem", { name: "Copy Markdown" }))
        .resolve(CopyPageMarkdown, SidebarMessage.CompletedCopy({ pageId: testPage.id }))
        .resolve(ScheduleResetCopied, SidebarMessage.ResetCopied())
        .expect(HtmlLocator.role("menuitem", { name: "Copy Markdown" }))
        .toExist()
    }).pipe(Effect.scoped),
  )
})
