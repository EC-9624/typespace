import { describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { Folder, FolderId, Page, PageId, TypespaceDoc } from "../../../../shared/domain/document.ts"
import { Header, HeaderEvents, type SaveStatus } from "./header.ts"

const testFolder = Folder.make({ id: FolderId.make("fld-1"), name: "Notes", isOpen: true })

const testPage = Page.make({
  id: PageId.make("page-1"),
  folderId: testFolder.id,
  title: "Quiet Tools",
  doc: TypespaceDoc.make({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "Memo note." }] }],
  }),
})

function makeHeaderScene(options?: {
  readonly sidebarOpen?: boolean
  readonly saveStatus?: SaveStatus
}) {
  return HtmlScene.make(Header, {
    page: testPage,
    folders: [testFolder],
    scrolled: true,
    sidebarOpen: options?.sidebarOpen ?? true,
    saveStatus: options?.saveStatus ?? "idle",
  })
}

describe("Header", () => {
  it.effect("triggers sidebar toggle and stays quiet when idle with sidebar open", () =>
    Effect.gen(function* () {
      const scene = yield* makeHeaderScene({ sidebarOpen: true, saveStatus: "idle" })

      scene
        .expect(HtmlLocator.role("button", { name: "Search pages" }))
        .toBeAbsent()
        .expect(Locator.text("Saved"))
        .toBeAbsent()
        .click(HtmlLocator.role("button", { name: "Hide sidebar" }))
        .emitted(HeaderEvents.ToggledSidebar())
    }).pipe(Effect.scoped),
  )

  it.effect("shows a compact search button on the left when the sidebar is collapsed", () =>
    Effect.gen(function* () {
      const scene = yield* makeHeaderScene({ sidebarOpen: false })

      scene
        .click(HtmlLocator.role("button", { name: "Search pages" }))
        .emitted(HeaderEvents.OpenedSearch())
    }).pipe(Effect.scoped),
  )

  it.effect("shows Saving indicator while saveStatus is saving and Saved when saved", () =>
    Effect.gen(function* () {
      const savingScene = yield* makeHeaderScene({ saveStatus: "saving" })

      savingScene.expect(Locator.text("Saving…")).toExist()

      const savedScene = yield* makeHeaderScene({ saveStatus: "saved" })

      savedScene.expect(Locator.text("Saved")).toExist()
    }).pipe(Effect.scoped),
  )

  it.effect("renders a clickable Retry save button when saveStatus is error", () =>
    Effect.gen(function* () {
      const scene = yield* makeHeaderScene({ saveStatus: "error" })

      scene
        .click(HtmlLocator.role("button", { name: "Retry save" }))
        .emitted(HeaderEvents.RetriedSave())
    }).pipe(Effect.scoped),
  )
})
