import { describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { TypespaceDoc, rootDirectoryView } from "../../../shared/domain/document.ts"
import { VersionConflictInfo } from "../../../shared/domain/workspace.ts"
import { EditorAction } from "../../editor/contract.ts"
import { MountTitleField } from "../mount/a11y-mount.ts"
import { MountProseMirror } from "../mount/editor-mount.ts"
import { MountThemeSync } from "../mount/theme-mount.ts"
import { AppMessage, type AppModel, buildInitialModel, findActivePage } from "./app-model.ts"
import { renderAppShellView } from "./app-shell-view.ts"

function makeViewScene(overrides?: Partial<AppModel>) {
  const model: AppModel = { ...buildInitialModel(), ...overrides }

  const Harness = Html.component({
    name: "AppShellViewHarness",
    model: Schema.Struct({}),
    message: AppMessage,
    events: AppMessage,
  }).make({
    init: () => ({}),
    update: ($, msg) => $.emit(msg),
    view: (h) =>
      renderAppShellView(h, model, {
        sidebar: () => h.div.attr("data-testid", "slot-sidebar").children("Sidebar Slot"),
        directoryView: () => h.div.attr("data-testid", "slot-directory").children("Directory Slot"),
        editorOverlays: () => h.div.attr("data-testid", "slot-overlays").children("Overlays Slot"),
        searchPalette: () =>
          model.searchOpen
            ? h.div.attr("data-testid", "slot-search").children("Search Slot")
            : false,
      }),
  })

  return { model, sceneEffect: HtmlScene.make(Harness, {}) }
}

describe("renderAppShellView", () => {
  it.effect("passes deferInitialSync to MountThemeSync based on model.hydrated", () =>
    Effect.gen(function* () {
      const unhydrated = makeViewScene({ hydrated: false, theme: "dark" })
      const unhydratedPage = findActivePage(unhydrated.model)
      const unhydratedScene = yield* unhydrated.sceneEffect

      unhydratedScene
        .expectMount(MountThemeSync({ theme: "dark", deferInitialSync: true }))
        .expectMount(MountTitleField({ value: unhydratedPage.title, focusSeq: 0 }))
        .expectMount(
          MountProseMirror({ pageId: unhydratedPage.id, initialDoc: unhydratedPage.doc }),
        )

      const hydrated = makeViewScene({ hydrated: true, theme: "light" })
      const hydratedPage = findActivePage(hydrated.model)
      const hydratedScene = yield* hydrated.sceneEffect

      hydratedScene
        .expectMount(MountThemeSync({ theme: "light", deferInitialSync: false }))
        .expectMount(MountTitleField({ value: hydratedPage.title, focusSeq: 0 }))
        .expectMount(MountProseMirror({ pageId: hydratedPage.id, initialDoc: hydratedPage.doc }))
    }).pipe(Effect.scoped),
  )

  it.effect("renders Directory slot in Directory view and marks background inert when search is open", () =>
    Effect.gen(function* () {
      const setup = makeViewScene({
        hydrated: true,
        activeView: rootDirectoryView(),
        searchOpen: true,
      })

      const scene = yield* setup.sceneEffect

      scene
        .expectMount(MountThemeSync({ theme: "light", deferInitialSync: false }))
        .expect(Locator.testId("slot-directory"))
        .toExist()
        .expect(Locator.testId("slot-search"))
        .toExist()
        .expect(Locator.text("Skip to directory"))
        .toHaveAttribute("inert", "")
        .expect(Locator.text("Skip to directory"))
        .toHaveAttribute("aria-hidden", "true")
    }).pipe(Effect.scoped),
  )

  it.effect("guards title textarea keydown for modifiers and mid-title ArrowDown while forwarding Enter and end ArrowDown", () =>
    Effect.gen(function* () {
      const setup = makeViewScene({ hydrated: true })
      const activePage = findActivePage(setup.model)
      const scene = yield* setup.sceneEffect
      const titleInput = HtmlLocator.label("Page title")

      scene
        .expectMount(MountThemeSync({ theme: "light", deferInitialSync: false }))
        .expectMount(MountTitleField({ value: activePage.title, focusSeq: 0 }))
        .expectMount(MountProseMirror({ pageId: activePage.id, initialDoc: activePage.doc }))
        .keydown(titleInput, "ArrowDown", { shift: true })
        .expectIgnored()
        .keydown(titleInput, "ArrowDown", { selectionStart: 1, selectionEnd: 1 })
        .expectIgnored()
        .keydown(titleInput, "ArrowDown", {
          selectionStart: activePage.title.length,
          selectionEnd: activePage.title.length,
        })
        .emitted(
          AppMessage.DispatchedEditorAction({
            action: EditorAction.cases.FocusStart.make({}),
          }),
        )
        .keydown(titleInput, "Enter")
        .emitted(
          AppMessage.DispatchedEditorAction({
            action: EditorAction.cases.FocusStart.make({}),
          }),
        )
    }).pipe(Effect.scoped),
  )

  it.effect("renders conflict banner actions for a conflicted active page", () =>
    Effect.gen(function* () {
      const base = buildInitialModel()
      const activePage = findActivePage(base)

      const setup = makeViewScene({
        hydrated: true,
        conflict: VersionConflictInfo.make({
          pageId: activePage.id,
          expectedVersion: 1,
          serverVersion: 2,
          serverDoc: TypespaceDoc.make({ type: "doc", content: [{ type: "paragraph" }] }),
        }),
      })

      const scene = yield* setup.sceneEffect

      scene
        .expectMount(MountThemeSync({ theme: "light", deferInitialSync: false }))
        .expectMount(MountTitleField({ value: activePage.title, focusSeq: 0 }))
        .expectMount(MountProseMirror({ pageId: activePage.id, initialDoc: activePage.doc }))
        .expect(HtmlLocator.role("alert"))
        .toExist()
        .click(HtmlLocator.role("button", { name: "Reload latest" }))
        .emitted(AppMessage.ResolvedConflictReload())
        .click(HtmlLocator.role("button", { name: "Keep local copy" }))
        .emitted(AppMessage.ResolvedConflictKeepLocal())
    }).pipe(Effect.scoped),
  )
})
