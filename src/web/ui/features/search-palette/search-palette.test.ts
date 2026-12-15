import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import {
  Folder,
  FolderId,
  Page,
  PageId,
  TypespaceDoc,
  defaultFileKind,
} from "../../../../shared/domain/document.ts"
import { MountModalTrap, MountScrollActiveOption } from "../../mount/a11y-mount.ts"
import { SearchPalette, SearchPaletteEvents, searchPages } from "./search-palette.ts"

const folderNotes = Folder.make({ id: FolderId.make("fld-1"), parentId: null, name: "Field Notes", isOpen: true })

const pageAlpha = Page.make({
  id: PageId.make("page-a"),
  folderId: folderNotes.id,
  kind: defaultFileKind,
  title: "Quiet Architecture",
  doc: TypespaceDoc.make({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "Body mentions prose." }] }],
  }),
})

const pageBeta = Page.make({
  id: PageId.make("page-b"),
  folderId: null,
  kind: defaultFileKind,
  title: "SQLite Engine",
  doc: TypespaceDoc.make({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "Quiet indexing details." }] }],
  }),
})

function makePaletteScene() {
  return HtmlScene.make(SearchPalette, {
    pages: [pageAlpha, pageBeta],
    folders: [folderNotes],
    activePageId: pageAlpha.id,
  })
}

describe("searchPages", () => {
  it("ranks title matches above body matches", () => {
    const hits = searchPages([pageBeta, pageAlpha], [folderNotes], "quiet")

    expect(hits.map((hit) => hit.page.id)).toEqual([pageAlpha.id, pageBeta.id])
  })

  it("matches folder names and body prose case-insensitively", () => {
    expect(searchPages([pageAlpha, pageBeta], [folderNotes], "FIELD").map((h) => h.page.id)).toEqual([
      pageAlpha.id,
    ])
    expect(
      searchPages([pageAlpha, pageBeta], [folderNotes], "indexing").map((h) => h.page.id),
    ).toEqual([pageBeta.id])
  })

  it("collapses multi-block preview snippets into a single clean line", () => {
    const multiBlockPage = Page.make({
      id: PageId.make("page-multi"),
      folderId: null,
      kind: defaultFileKind,
      title: "Multi",
      doc: TypespaceDoc.make({
        type: "doc",
        content: [
          { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Overview" }] },
          { type: "paragraph", content: [{ type: "text", text: "Details below." }] },
        ],
      }),
    })

    const hits = searchPages([multiBlockPage], [], "")

    expect(hits[0]?.snippet).toBe("Overview Details below.")
  })
})

describe("SearchPalette", () => {
  it.effect("filters pages as the user types and emits SelectedPage on click", () =>
    Effect.gen(function* () {
      const scene = yield* makePaletteScene()

      scene
        .expectMount(MountModalTrap({}))
        .expectMount(MountScrollActiveOption({ activeIndex: 0 }))
        .type(HtmlLocator.label("Search pages"), "sqlite")
        .click(HtmlLocator.role("option"))
        .emitted(SearchPaletteEvents.SelectedPage({ pageId: pageBeta.id }))
    }).pipe(Effect.scoped),
  )

  it.effect("supports keyboard selection and displays empty state on misses", () =>
    Effect.gen(function* () {
      const scene = yield* makePaletteScene()
      const input = HtmlLocator.label("Search pages")

      scene
        .expectMount(MountModalTrap({}))
        .expectMount(MountScrollActiveOption({ activeIndex: 0 }))
        .keydown(input, "ArrowDown")
        .keydown(input, "Enter")
        .emitted(SearchPaletteEvents.SelectedPage({ pageId: pageBeta.id }))
        .type(input, "nonexistent-xyz")
        .expect(Locator.text("No matching pages"))
        .toExist()
        .keydown(input, "Enter")
        .emitted(SearchPaletteEvents.CreatedPage({ title: "nonexistent-xyz" }))
    }).pipe(Effect.scoped),
  )

  it.effect("clears the query via the Clear button when text is entered", () =>
    Effect.gen(function* () {
      const scene = yield* makePaletteScene()
      const input = HtmlLocator.label("Search pages")

      scene
        .expectMount(MountModalTrap({}))
        .expectMount(MountScrollActiveOption({ activeIndex: 0 }))
        .expect(HtmlLocator.role("button", { name: "Clear search" }))
        .toBeAbsent()
        .type(input, "sqlite")
        .click(HtmlLocator.role("button", { name: "Clear search" }))
        .expect(input)
        .toHaveValue("")
        .expect(HtmlLocator.role("button", { name: "Clear search" }))
        .toBeAbsent()
    }).pipe(Effect.scoped),
  )

  it.effect("does not emit Closed when clicking inside the dialog surface", () =>
    Effect.gen(function* () {
      const scene = yield* makePaletteScene()

      scene
        .expectMount(MountModalTrap({}))
        .expectMount(MountScrollActiveOption({ activeIndex: 0 }))
        .expect(HtmlLocator.role("dialog", { name: "Search workspace" }))
        .toHaveAttribute("aria-modal", "true")
        .click(HtmlLocator.role("dialog", { name: "Search workspace" }))
        .expectIgnored()
    }).pipe(Effect.scoped),
  )

  it.effect("emits Closed on Escape, close button, or backdrop click", () =>
    Effect.gen(function* () {
      const scene = yield* makePaletteScene()

      scene
        .expectMount(MountModalTrap({}))
        .expectMount(MountScrollActiveOption({ activeIndex: 0 }))
        .expect(HtmlLocator.role("combobox", { name: "Search pages" }))
        .toHaveAttribute("aria-activedescendant", `typespace-search-opt-${pageAlpha.id}`)
        .keydown(HtmlLocator.label("Search pages"), "Escape")
        .emitted(SearchPaletteEvents.Closed())
        .click(HtmlLocator.role("button", { name: "Close search" }))
        .emitted(SearchPaletteEvents.Closed())
        .click(Locator.testId("search-palette-backdrop"))
        .emitted(SearchPaletteEvents.Closed())
    }).pipe(Effect.scoped),
  )
})
