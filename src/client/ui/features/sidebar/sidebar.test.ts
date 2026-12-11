import { describe, expect, it } from "@effect/vitest"
import { Effect, Predicate, Schema } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { Folder, FolderId, Page, PageId, TypespaceDoc } from "../../../../shared/domain/document.ts"
import { MountAutoFocus, MountMenuFocus } from "../../mount/a11y-mount.ts"
import {
  CopyPageMarkdown,
  FOLDER_DRAG_MIME,
  PAGE_DRAG_MIME,
  ScheduleResetCopied,
  Sidebar,
  SidebarEvents,
} from "./sidebar.ts"
import { SidebarMessage } from "./sidebar-view.ts"

const testFolder = Folder.make({ id: FolderId.make("fld-1"), name: "Notes", isOpen: true })
const emptyFolder = Folder.make({ id: FolderId.make("fld-empty"), name: "Archive", isOpen: true })

const testPage = Page.make({
  id: PageId.make("page-1"),
  folderId: testFolder.id,
  title: "Quiet Tools",
  doc: TypespaceDoc.make({ type: "doc", content: [{ type: "paragraph" }] }),
})

const secondPage = Page.make({
  id: PageId.make("page-2"),
  folderId: testFolder.id,
  title: "Second Note",
  doc: TypespaceDoc.make({ type: "doc", content: [{ type: "paragraph" }] }),
})

function makeSidebarScene(options?: {
  readonly theme?: "light" | "dark"
  readonly folders?: ReadonlyArray<Folder>
  readonly pages?: ReadonlyArray<Page>
}) {
  return HtmlScene.make(Sidebar, {
    theme: options?.theme ?? "dark",
    folders: [...(options?.folders ?? [testFolder, emptyFolder])],
    pages: [...(options?.pages ?? [testPage])],
    activePageId: testPage.id,
  })
}

describe("Sidebar", () => {
  it.effect("creates a folder with a unique UUID in inline rename mode and emits CreatedFolder + RenamedFolder", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene()

      scene.click(HtmlLocator.role("button", { name: "New folder" }))

      const createdEvent = scene.current.emitted[0]

      if (!Predicate.isTagged(createdEvent, "CreatedFolder")) {
        expect.unreachable("Expected CreatedFolder event")
      }

      expect(createdEvent.id.startsWith("fld-")).toBe(true)
      expect(createdEvent.name).toBe("Folder 3")

      const createdFolder = Folder.make({ id: createdEvent.id, name: "Folder 3", isOpen: true })

      scene
        .emitted(createdEvent)
        .props({
          theme: "dark",
          folders: [testFolder, emptyFolder, createdFolder],
          pages: [testPage],
          activePageId: testPage.id,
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

  it.effect("opens folder menu, shows Empty folder, and emits DeletedFolder", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene()

      scene
        .expect(Locator.text("Empty folder"))
        .toExist()
        .click(HtmlLocator.role("button", { name: `Folder actions for ${emptyFolder.name}` }))
        .expectMount(MountMenuFocus({}))
        .click(HtmlLocator.role("menuitem", { name: "Delete folder" }))
        .emitted(SidebarEvents.DeletedFolder({ folderId: emptyFolder.id }))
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
        .emitted(
          SidebarEvents.RenamedPage({ pageId: testPage.id, title: "Renamed Note" }),
        )
    }).pipe(Effect.scoped),
  )

  it.effect("moves a dropped page to root without rendering an Unfiled section and toggles theme", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene()

      scene
        .expect(Locator.text("Unfiled"))
        .toBeAbsent()
        .expect(Locator.text("Drop page here"))
        .toBeAbsent()
        .drop(HtmlLocator.role("navigation", { name: "Directories and pages" }), {
          data: { [PAGE_DRAG_MIME]: testPage.id },
        })
        .emitted(
          SidebarEvents.MovedPageToFolder({ pageId: testPage.id, folderId: null }),
        )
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

  it.effect("moves a page into a folder and reorders folders on drop", () =>
    Effect.gen(function* () {
      const scene = yield* makeSidebarScene()

      scene
        .drop(Locator.text("Empty folder"), {
          data: { [PAGE_DRAG_MIME]: testPage.id },
        })
        .emitted(
          SidebarEvents.MovedPageToFolder({ pageId: testPage.id, folderId: emptyFolder.id }),
        )
        .drop(Locator.text(testFolder.name), {
          data: { [FOLDER_DRAG_MIME]: emptyFolder.id },
          y: 24,
          height: 36,
        })
        .emitted(
          SidebarEvents.ReorderedFolder({
            folderId: emptyFolder.id,
            targetFolderId: testFolder.id,
            position: "after",
          }),
        )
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
