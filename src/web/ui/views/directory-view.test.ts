import { describe, expect, it } from "@effect/vitest"
import { Effect, Predicate } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import {
  type DirectoryLayout,
  Folder,
  FolderId,
  Page,
  PageId,
  TypespaceDoc,
  defaultFileKind,
} from "../../../shared/domain/document.ts"
import { FOLDER_DRAG_MIME, PAGE_DRAG_MIME } from "../drag-drop.ts"
import { DirectoryView, DirectoryViewEvents } from "./directory-view.ts"

const rootFolderA = Folder.make({
  id: FolderId.make("fld-projects"),
  parentId: null,
  name: "Projects",
  isOpen: true,
})

const nestedFolder = Folder.make({
  id: FolderId.make("fld-specs"),
  parentId: rootFolderA.id,
  name: "Specs",
  isOpen: false,
})

const rootFolderB = Folder.make({
  id: FolderId.make("fld-archive"),
  parentId: null,
  name: "Archive",
  isOpen: false,
})

const rootPage = Page.make({
  id: PageId.make("page-root"),
  folderId: null,
  kind: defaultFileKind,
  title: "Scratchpad",
  doc: TypespaceDoc.make({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "Quick thoughts for today." }] }],
  }),
})

const projectPage = Page.make({
  id: PageId.make("page-brief"),
  folderId: rootFolderA.id,
  kind: defaultFileKind,
  title: "Project Brief",
  doc: TypespaceDoc.make({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "Milestones and goals." }] }],
  }),
})

function makeDirectoryScene(options?: {
  readonly folderId?: FolderId | null
  readonly folders?: ReadonlyArray<Folder>
  readonly pages?: ReadonlyArray<Page>
  readonly layout?: DirectoryLayout
}) {
  return HtmlScene.make(DirectoryView, {
    folderId: options?.folderId ?? null,
    folders: [...(options?.folders ?? [rootFolderA, nestedFolder, rootFolderB])],
    pages: [...(options?.pages ?? [rootPage, projectPage])],
    layout: options?.layout ?? "list",
  })
}

describe("DirectoryView", () => {
  it.effect("renders root Workspace contents in list view and navigates on subfolder or file click", () =>
    Effect.gen(function* () {
      const scene = yield* makeDirectoryScene({ folderId: null, layout: "list" })

      scene
        .expect(Locator.text("Workspace"))
        .toExist()
        .expect(Locator.text("2 items"))
        .toExist()
        .expect(Locator.text("Quick thoughts for today."))
        .toExist()
        .expect(Locator.text("Specs"))
        .toBeAbsent()
        .click(HtmlLocator.role("button", { name: /Projects/ }))
        .emitted(DirectoryViewEvents.SelectedDirectory({ folderId: rootFolderA.id }))
        .click(HtmlLocator.role("button", { name: /Scratchpad/ }))
        .emitted(DirectoryViewEvents.SelectedPage({ pageId: rootPage.id }))
    }).pipe(Effect.scoped),
  )

  it.effect("renders nested directory in grid layout and emits ChangedLayout when toggling layout", () =>
    Effect.gen(function* () {
      const scene = yield* makeDirectoryScene({ folderId: rootFolderA.id, layout: "grid" })

      scene
        .expect(Locator.text("Projects"))
        .toExist()
        .expect(Locator.text("Specs"))
        .toExist()
        .expect(Locator.text("Milestones and goals."))
        .toExist()
        .expect(HtmlLocator.role("button", { name: "Grid view" }))
        .toHaveAttribute("aria-pressed", "true")
        .click(HtmlLocator.role("button", { name: "List view" }))
        .emitted(DirectoryViewEvents.ChangedLayout({ layout: "list" }))
    }).pipe(Effect.scoped),
  )

  it.effect("creates notes and subfolders scoped to the active directory", () =>
    Effect.gen(function* () {
      const scene = yield* makeDirectoryScene({ folderId: rootFolderA.id })

      scene
        .click(HtmlLocator.role("button", { name: "New Note" }))
        .emitted(DirectoryViewEvents.CreatedPage({ folderId: rootFolderA.id }))
        .click(HtmlLocator.role("button", { name: "New Folder" }))

      const created = scene.current.emitted[0]

      if (!Predicate.isTagged(created, "CreatedFolder")) {
        expect.unreachable("Expected CreatedFolder event")
      }

      expect({
        startsWithFld: created.id.startsWith("fld-"),
        parentId: created.parentId,
      }).toEqual({
        startsWithFld: true,
        parentId: rootFolderA.id,
      })

      scene.emitted(created)
    }).pipe(Effect.scoped),
  )

  it.effect("moves dropped pages and folders into subfolders while rejecting cycle drops", () =>
    Effect.gen(function* () {
      const scene = yield* makeDirectoryScene({ folderId: null })

      scene
        .drop(HtmlLocator.role("button", { name: /Archive/ }), {
          data: { [PAGE_DRAG_MIME]: rootPage.id },
        })
        .emitted(
          DirectoryViewEvents.MovedPageToFolder({
            pageId: rootPage.id,
            folderId: rootFolderB.id,
          }),
        )
        .drop(HtmlLocator.role("button", { name: /Archive/ }), {
          data: { [FOLDER_DRAG_MIME]: rootFolderA.id },
        })
        .emitted(
          DirectoryViewEvents.MovedFolderToParent({
            folderId: rootFolderA.id,
            parentId: rootFolderB.id,
          }),
        )
        .drop(HtmlLocator.role("button", { name: /Projects/ }), {
          data: { [FOLDER_DRAG_MIME]: rootFolderA.id },
        })

      expect(scene.current.emitted).toEqual([])
    }).pipe(Effect.scoped),
  )

  it.effect("renders a calm empty state with create actions when directory has no direct children", () =>
    Effect.gen(function* () {
      const scene = yield* makeDirectoryScene({ folderId: rootFolderB.id })

      scene
        .expect(Locator.text("This folder is empty"))
        .toExist()
        .click(HtmlLocator.role("button", { name: "Create note" }))
        .emitted(DirectoryViewEvents.CreatedPage({ folderId: rootFolderB.id }))
    }).pipe(Effect.scoped),
  )

  it.effect("renders root empty state when Workspace has no folders or pages", () =>
    Effect.gen(function* () {
      const scene = yield* makeDirectoryScene({ folderId: null, folders: [], pages: [] })

      scene
        .expect(Locator.text("Workspace is empty"))
        .toExist()
        .click(HtmlLocator.role("button", { name: "Create note" }))
        .emitted(DirectoryViewEvents.CreatedPage({ folderId: null }))
    }).pipe(Effect.scoped),
  )

  it.effect("rejects multi-level descendant cycle drops", () =>
    Effect.gen(function* () {
      const deepFolder = Folder.make({
        id: FolderId.make("fld-rfcs"),
        parentId: nestedFolder.id,
        name: "RFCs",
        isOpen: false,
      })

      const scene = yield* makeDirectoryScene({
        folderId: nestedFolder.id,
        folders: [rootFolderA, nestedFolder, deepFolder],
      })

      scene.drop(HtmlLocator.role("button", { name: /RFCs/ }), {
        data: { [FOLDER_DRAG_MIME]: rootFolderA.id },
      })

      expect(scene.current.emitted).toEqual([])
    }).pipe(Effect.scoped),
  )

  it.effect("clears drag-over highlight when a malformed drop payload arrives", () =>
    Effect.gen(function* () {
      const scene = yield* makeDirectoryScene({ folderId: null })
      const archiveButton = HtmlLocator.role("button", { name: /Archive/ })

      scene
        .fire(archiveButton, "dragenter", {})
        .expect(archiveButton)
        .toHaveAttribute("class", /ring-\[var\(--ed-accent\)\]/)
        .drop(archiveButton, { data: { [FOLDER_DRAG_MIME]: "   " } })
        .expect(archiveButton)
        .toHaveAttribute("class", /^(?!.*ring-\[var\(--ed-accent\)\]).*$/)

      expect(scene.current.emitted).toEqual([])
    }).pipe(Effect.scoped),
  )

  it.effect("deduplicates default new folder names and falls back to root for dangling folderId", () =>
    Effect.gen(function* () {
      const existingFolderOne = Folder.make({
        id: FolderId.make("fld-one"),
        parentId: null,
        name: "Folder 1",
        isOpen: true,
      })

      const scene = yield* makeDirectoryScene({
        folderId: FolderId.make("fld-missing"),
        folders: [existingFolderOne],
        pages: [rootPage],
      })

      scene
        .expect(Locator.text("Workspace"))
        .toExist()
        .expect(Locator.text("Scratchpad"))
        .toExist()
        .click(HtmlLocator.role("button", { name: "New Folder" }))

      const created = scene.current.emitted[0]

      if (!Predicate.isTagged(created, "CreatedFolder")) {
        expect.unreachable("Expected CreatedFolder event")
      }

      expect({ name: created.name, parentId: created.parentId }).toEqual({
        name: "Folder 2",
        parentId: null,
      })
      scene.emitted(created)
    }).pipe(Effect.scoped),
  )
})
