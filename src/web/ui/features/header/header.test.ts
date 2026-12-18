import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import {
  Folder,
  FolderId,
  Page,
  PageId,
  TypespaceDoc,
  defaultFileKind,
  directoryView,
  fileView,
} from "../../../../shared/domain/document.ts"
import { type BreadcrumbSegment, getBreadcrumbSegments } from "../../../../shared/domain/filesystem.ts"
import { type ConnectionStatus, type SaveStatus, renderHeader } from "./header.ts"

const HeaderAction = UiSchema.TaggedEnum({
  ToggledSidebar: {},
  OpenedSearch: {},
  RetriedSave: {},
  SelectedDirectory: { folderId: Schema.NullOr(FolderId) },
})

const projectsFolder = Folder.make({
  id: FolderId.make("fld-projects"),
  parentId: null,
  name: "Projects",
  isOpen: true,
})

const specsFolder = Folder.make({
  id: FolderId.make("fld-specs"),
  parentId: projectsFolder.id,
  name: "Specs",
  isOpen: true,
})

const briefPage = Page.make({
  id: PageId.make("page-brief"),
  folderId: specsFolder.id,
  kind: defaultFileKind,
  title: "Brief",
  doc: TypespaceDoc.make({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "Memo note." }] }],
  }),
})

const nestedFileBreadcrumbs = getBreadcrumbSegments(
  [projectsFolder, specsFolder],
  fileView(briefPage.id),
  [briefPage],
)

function makeHeaderScene(options?: {
  readonly breadcrumbs?: ReadonlyArray<BreadcrumbSegment>
  readonly scrolled?: boolean
  readonly sidebarOpen?: boolean
  readonly saveStatus?: SaveStatus
  readonly connectionStatus?: ConnectionStatus
}) {
  const Harness = Html.component({
    name: "HeaderHarness",
    model: Schema.Struct({}),
    message: HeaderAction,
    events: HeaderAction,
  }).make({
    init: () => ({}),
    update: ($, msg) => $.emit(msg),
    view: (h) =>
      renderHeader(h, {
        breadcrumbs: options?.breadcrumbs ?? nestedFileBreadcrumbs,
        scrolled: options?.scrolled ?? true,
        sidebarOpen: options?.sidebarOpen ?? true,
        saveStatus: options?.saveStatus ?? "idle",
        connectionStatus: options?.connectionStatus ?? "silent",
        onToggleSidebar: () => HeaderAction.ToggledSidebar(),
        onOpenSearch: () => HeaderAction.OpenedSearch(),
        onRetrySave: () => HeaderAction.RetriedSave(),
        onSelectDirectory: (folderId) => HeaderAction.SelectedDirectory({ folderId }),
      }),
  })

  return HtmlScene.make(Harness, {})
}

describe("renderHeader", () => {
  it.effect("triggers sidebar toggle and stays quiet when idle with sidebar open", () =>
    Effect.gen(function* () {
      const scene = yield* makeHeaderScene({ sidebarOpen: true, saveStatus: "idle" })

      scene
        .expect(HtmlLocator.role("button", { name: "Search pages" }))
        .toBeAbsent()
        .expect(Locator.text("Saved"))
        .toBeAbsent()
        .expect(HtmlLocator.role("button", { name: "Toggle sidebar" }))
        .toHaveAttribute("aria-pressed", "true")
        .click(HtmlLocator.role("button", { name: "Toggle sidebar" }))
        .emitted(HeaderAction.ToggledSidebar())
    }).pipe(Effect.scoped),
  )

  it.effect("renders full clickable ancestor breadcrumbs for nested files and emits SelectedDirectory", () =>
    Effect.gen(function* () {
      const scene = yield* makeHeaderScene({ breadcrumbs: nestedFileBreadcrumbs })

      scene
        .expect(Locator.text("Brief"))
        .toHaveAttribute("aria-current", "page")
        .click(HtmlLocator.role("button", { name: "Specs" }))
        .emitted(HeaderAction.SelectedDirectory({ folderId: specsFolder.id }))
        .click(HtmlLocator.role("button", { name: "Projects" }))
        .emitted(HeaderAction.SelectedDirectory({ folderId: projectsFolder.id }))
        .click(HtmlLocator.role("button", { name: "Workspace" }))
        .emitted(HeaderAction.SelectedDirectory({ folderId: null }))
    }).pipe(Effect.scoped),
  )

  it.effect("marks the active directory as current page while keeping parent segments clickable", () =>
    Effect.gen(function* () {
      const dirBreadcrumbs = getBreadcrumbSegments(
        [projectsFolder, specsFolder],
        directoryView(specsFolder.id),
        [briefPage],
      )

      const scene = yield* makeHeaderScene({ breadcrumbs: dirBreadcrumbs })

      scene
        .expect(Locator.text("Specs"))
        .toHaveAttribute("aria-current", "page")
        .expect(HtmlLocator.role("button", { name: "Specs" }))
        .toBeAbsent()
        .click(HtmlLocator.role("button", { name: "Projects" }))
        .emitted(HeaderAction.SelectedDirectory({ folderId: projectsFolder.id }))
    }).pipe(Effect.scoped),
  )

  it.effect("shows a compact search button and unpressed toggle when the sidebar is collapsed", () =>
    Effect.gen(function* () {
      const scene = yield* makeHeaderScene({ sidebarOpen: false })

      scene
        .expect(HtmlLocator.role("button", { name: "Toggle sidebar" }))
        .toHaveAttribute("aria-pressed", "false")
        .click(HtmlLocator.role("button", { name: "Search pages" }))
        .emitted(HeaderAction.OpenedSearch())
    }).pipe(Effect.scoped),
  )

  it.effect("keeps header border transparent when scrolled is false and bordered when true", () =>
    Effect.gen(function* () {
      const topScene = yield* makeHeaderScene({ scrolled: false })

      topScene
        .expect(HtmlLocator.role("banner"))
        .toHaveAttribute("class", /border-transparent/)

      const scrolledScene = yield* makeHeaderScene({ scrolled: true })

      scrolledScene
        .expect(HtmlLocator.role("banner"))
        .toHaveAttribute("class", /border-\[var\(--ed-border\)\]/)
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

  it.effect("renders Retry save outside role=status using warning tokens when saveStatus is error", () =>
    Effect.gen(function* () {
      const scene = yield* makeHeaderScene({ saveStatus: "error" })
      const retryButton = HtmlLocator.role("button", { name: "Retry save" })

      scene
        .expect(HtmlLocator.role("status"))
        .toHaveText("Save failed")
        .expect(Locator.inside(HtmlLocator.role("status"), retryButton))
        .toBeAbsent()
        .expect(retryButton)
        .toHaveAttribute("class", /text-\[var\(--ed-warning\)\]/)
        .click(retryButton)
        .emitted(HeaderAction.RetriedSave())
    }).pipe(Effect.scoped),
  )

  it.effect("stays silent when connectionStatus is silent or connected", () =>
    Effect.gen(function* () {
      const silentScene = yield* makeHeaderScene({ connectionStatus: "silent" })

      silentScene
        .expect(Locator.text("Reconnecting…"))
        .toBeAbsent()
        .expect(Locator.text("Offline"))
        .toBeAbsent()

      const connectedScene = yield* makeHeaderScene({ connectionStatus: "connected" })

      connectedScene
        .expect(Locator.text("Reconnecting…"))
        .toBeAbsent()
        .expect(Locator.text("Offline"))
        .toBeAbsent()
    }).pipe(Effect.scoped),
  )

  it.effect("shows calm Reconnecting and Offline indicators without hiding save status", () =>
    Effect.gen(function* () {
      const reconnectingScene = yield* makeHeaderScene({
        connectionStatus: "reconnecting",
        saveStatus: "saved",
      })

      reconnectingScene
        .expect(Locator.text("Reconnecting…"))
        .toExist()
        .expect(Locator.text("Saved"))
        .toExist()

      const offlineScene = yield* makeHeaderScene({
        connectionStatus: "offline",
        saveStatus: "error",
      })

      offlineScene
        .expect(Locator.text("Offline"))
        .toExist()
        .expect(HtmlLocator.role("button", { name: "Retry save" }))
        .toExist()
    }).pipe(Effect.scoped),
  )
})
