import { describe, expect, it } from "@effect/vitest"
import { Effect, Predicate, Schema } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import {
  Folder,
  FolderId,
  Page,
  PageId,
  TypespaceDoc,
  type WorkspaceView,
  defaultFileKind,
  directoryView,
  fileView,
  rootDirectoryView,
} from "../../../../shared/domain/document.ts"
import { FOLDER_DRAG_MIME, PAGE_DRAG_MIME } from "../../drag-drop.ts"
import { MountAutoFocus, MountMenuFocus } from "../../mount/a11y-mount.ts"
import {
  CopyPageMarkdown,
  ScheduleResetCopied,
  Sidebar,
  SidebarEvents,
  SidebarMessage,
} from "./sidebar.ts"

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
  readonly dismissMenus?: boolean
}) {
  return HtmlScene.make(Sidebar, {
    theme: options?.theme ?? "dark",
    folders: [...(options?.folders ?? [testFolder, emptyFolder])],
    pages: [...(options?.pages ?? [testPage])],
    activeView: options?.activeView ?? fileView(testPage.id),
    ...(options?.dismissMenus !== undefined && { dismissMenus: options.dismissMenus }),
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

  it.effect("creates a root folder with a deduplicated name in inline rename mode and commits RenamedFolder", () =>
    Effect.gen(function* () {
      const folderOne = Folder.make({
        id: FolderId.make("fld-existing-1"),
        parentId: null,
        name: "Folder 1",
        isOpen: true,
      })

      const scene = yield* makeSidebarScene({ folders: [folderOne, emptyFolder] })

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
        name: "Folder 2",
        parentId: null,
      })

      const createdFolder = Folder.make({
        id: createdEvent.id,
        parentId: null,
        name: "Folder 2",
        isOpen: true,
      })

      scene
        .emitted(createdEvent)
        .props({
          theme: "dark",
          folders: [folderOne, emptyFolder, createdFolder],
          pages: [testPage],
          activeView: fileView(testPage.id),
        })
        .expectMount(MountAutoFocus({ selectText: true }))
        .type(HtmlLocator.label("Rename Folder 2"), "Research Notes")
        .keydown(HtmlLocator.label("Rename Folder 2"), "Enter")
        .emitted(
          SidebarEvents.RenamedFolder({
            folderId: createdEvent.id,
            name: Schema.NonEmptyString.make("Research Notes"),
          }),
        )
    }).pipe(Effect.scoped),
  )

  it.effect("filters descendant targets in folder Move to and ignores same-parent Move to", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene({
        folders: [testFolder, nestedFolder, emptyFolder],
      })

      scene
        .click(HtmlLocator.role("button", { name: `Folder actions for ${testFolder.name}` }))
        .expectMount(MountMenuFocus({}))
        .expect(HtmlLocator.role("menuitemradio", { name: nestedFolder.name }))
        .toBeAbsent()
        .click(HtmlLocator.role("menuitemradio", { name: "Workspace (Root)" }))
        .expect(HtmlLocator.role("menu", { name: `Actions for ${testFolder.name}` }))
        .toBeAbsent()

      expect(scene.current.emitted).toEqual([])

      scene
        .click(HtmlLocator.role("button", { name: `Folder actions for ${testFolder.name}` }))
        .expectMount(MountMenuFocus({}))
        .click(HtmlLocator.role("menuitemradio", { name: emptyFolder.name }))
        .emitted(
          SidebarEvents.MovedFolderToParent({
            folderId: testFolder.id,
            parentId: emptyFolder.id,
          }),
        )
    }).pipe(Effect.scoped),
  )

  it.effect("creates subfolders, reorders sibling folders via Move up/down, and deletes folders from menu", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene({
        folders: [testFolder, nestedFolder, emptyFolder],
      })

      scene
        .click(HtmlLocator.role("button", { name: `Folder actions for ${emptyFolder.name}` }))
        .expectMount(MountMenuFocus({}))
        .click(HtmlLocator.role("menuitem", { name: "Move up" }))
        .emitted(
          SidebarEvents.ReorderedFolder({
            folderId: emptyFolder.id,
            targetFolderId: testFolder.id,
            position: "before",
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

  it.effect("dispatches page creation, search palette, and theme toggle", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene()

      scene
        .click(HtmlLocator.role("button", { name: "New page" }))
        .emitted(SidebarEvents.CreatedPage({ folderId: null }))
        .click(HtmlLocator.role("button", { name: "Search pages" }))
        .emitted(SidebarEvents.OpenedSearch())
        .click(HtmlLocator.role("button", { name: "Switch to light mode" }))
        .emitted(SidebarEvents.ToggledTheme())
    }).pipe(Effect.scoped),
  )

  it.effect("duplicates and moves pages from context menu while ignoring same-folder Move to", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene()

      scene
        .click(HtmlLocator.role("button", { name: `Page actions for ${testPage.title}` }))
        .expectMount(MountMenuFocus({}))
        .click(HtmlLocator.role("menuitem", { name: "Duplicate" }))
        .emitted(SidebarEvents.DuplicatedPage({ pageId: testPage.id }))
        .click(HtmlLocator.role("button", { name: `Page actions for ${testPage.title}` }))
        .expectMount(MountMenuFocus({}))
        .click(HtmlLocator.role("menuitemradio", { name: testFolder.name }))
        .expect(HtmlLocator.role("menu", { name: `Actions for ${testPage.title}` }))
        .toBeAbsent()

      expect(scene.current.emitted).toEqual([])

      scene
        .click(HtmlLocator.role("button", { name: `Page actions for ${testPage.title}` }))
        .expectMount(MountMenuFocus({}))
        .click(HtmlLocator.role("menuitemradio", { name: emptyFolder.name }))
        .emitted(SidebarEvents.MovedPageToFolder({ pageId: testPage.id, folderId: emptyFolder.id }))
    }).pipe(Effect.scoped),
  )

  it.effect("commits inline page renaming via Enter and reverts on Escape or empty input", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene()
      const input = HtmlLocator.label(`Rename ${testPage.title}`)

      scene
        .click(HtmlLocator.role("button", { name: `Page actions for ${testPage.title}` }))
        .expectMount(MountMenuFocus({}))
        .click(HtmlLocator.role("menuitem", { name: "Rename" }))
        .expectMount(MountAutoFocus({ selectText: true }))
        .expect(input)
        .toHaveAttribute("placeholder", "Untitled")
        .type(input, "   ")
        .keydown(input, "Enter")
        .expect(input)
        .toBeAbsent()

      expect(scene.current.emitted).toEqual([])

      scene
        .click(HtmlLocator.role("button", { name: `Page actions for ${testPage.title}` }))
        .expectMount(MountMenuFocus({}))
        .click(HtmlLocator.role("menuitem", { name: "Rename" }))
        .expectMount(MountAutoFocus({ selectText: true }))
        .type(input, "Renamed Note")
        .keydown(input, "Enter")
        .emitted(SidebarEvents.RenamedPage({ pageId: testPage.id, title: "Renamed Note" }))
    }).pipe(Effect.scoped),
  )

  it.effect("hides open context menu and backdrop when dismissMenus is true or target disappears", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene()

      scene
        .click(HtmlLocator.role("button", { name: `Page actions for ${testPage.title}` }))
        .expectMount(MountMenuFocus({}))
        .expect(Locator.testId("sidebar-menu-backdrop"))
        .toExist()
        .props({
          theme: "dark",
          folders: [testFolder, emptyFolder],
          pages: [testPage],
          activeView: fileView(testPage.id),
          dismissMenus: true,
        })
        .expect(Locator.testId("sidebar-menu-backdrop"))
        .toBeAbsent()
        .props({
          theme: "dark",
          folders: [Folder.make({ ...testFolder, isOpen: false }), emptyFolder],
          pages: [testPage],
          activeView: fileView(testPage.id),
          dismissMenus: false,
        })
        .expect(Locator.testId("sidebar-menu-backdrop"))
        .toBeAbsent()
    }).pipe(Effect.scoped),
  )

  it.effect("moves dropped pages and nested folders to Workspace root or bottom root drop zone", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene({
        folders: [testFolder, nestedFolder, emptyFolder],
      })

      scene
        .drop(HtmlLocator.role("button", { name: "Workspace" }), {
          data: { [PAGE_DRAG_MIME]: testPage.id },
        })
        .emitted(SidebarEvents.MovedPageToFolder({ pageId: testPage.id, folderId: null }))
        .drop(Locator.testId("sidebar-root-drop-zone"), {
          data: { [FOLDER_DRAG_MIME]: nestedFolder.id },
        })
        .emitted(SidebarEvents.MovedFolderToParent({ folderId: nestedFolder.id, parentId: null }))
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

  it.effect("moves pages into nested folders and reparents or reorders dropped folders while blocking cycles", () =>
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
  it.effect("shows Copied feedback and announces success when clipboard write succeeds", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene()

      scene
        .click(HtmlLocator.role("button", { name: `Page actions for ${testPage.title}` }))
        .expectMount(MountMenuFocus({}))
        .click(HtmlLocator.role("menuitem", { name: "Copy Markdown" }))
        .resolve(CopyPageMarkdown, SidebarMessage.CompletedCopy({ pageId: testPage.id }))
        .expect(HtmlLocator.role("menuitem", { name: "Copied" }))
        .toExist()
        .expect(HtmlLocator.role("status"))
        .toHaveText("Copied Markdown to clipboard")
        .resolve(ScheduleResetCopied, SidebarMessage.ResetCopied())
    }).pipe(Effect.scoped),
  )

  it.effect("shows Copy failed and announces failure when clipboard write fails", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene()

      scene
        .click(HtmlLocator.role("button", { name: `Page actions for ${testPage.title}` }))
        .expectMount(MountMenuFocus({}))
        .click(HtmlLocator.role("menuitem", { name: "Copy Markdown" }))
        .resolve(CopyPageMarkdown, SidebarMessage.FailedCopy({ pageId: testPage.id }))
        .expect(HtmlLocator.role("menuitem", { name: "Copy failed" }))
        .toExist()
        .expect(HtmlLocator.role("menuitem", { name: "Copied" }))
        .toBeAbsent()
        .expect(HtmlLocator.role("status"))
        .toHaveText("Could not copy Markdown to clipboard")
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
