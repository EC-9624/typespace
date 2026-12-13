import { describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Locator } from "effect/ui/testing"
import { FolderId, TypespaceDoc } from "@typespace/shared/domain/document"
import { FILE_TYPE_REGISTRY } from "@typespace/shared/domain/file-kinds"
import { directoryView, fileView } from "@typespace/shared/domain/views"
import { VersionConflictInfo } from "@typespace/shared/domain/workspace"
import { MountTitleField } from "../mount/a11y-mount.ts"
import { MountProseMirror } from "../mount/editor-mount.ts"
import { AppMessage, AppModel, buildInitialModel } from "../shell/app-model.ts"
import { FILE_RENDERER_REGISTRY, getFileRenderer, renderWorkspaceView } from "./view-registry.ts"

const ViewRouterHarnessProps = Schema.Struct({
  model: AppModel,
})

const ViewRouterHarness = Html.component({
  name: "ViewRouterHarness",
  props: ViewRouterHarnessProps,
  model: Schema.Struct({}),
  message: AppMessage,
  events: AppMessage,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) =>
    h.div.children(
      renderWorkspaceView({
        h,
        model: h.props.model,
        directoryView: () => h.div.attr("data-testid", "directory-slot").children("Directory Slot"),
        editorOverlays: () => h.div.attr("data-testid", "overlays-slot").children("Overlays Slot"),
      }),
    ),
})

describe("FILE_RENDERER_REGISTRY", () => {
  it("registers a renderer for every canonical file kind in FILE_TYPE_REGISTRY", () => {
    const registeredKinds = Object.keys(FILE_RENDERER_REGISTRY)
    const canonicalKinds = FILE_TYPE_REGISTRY.map((entry) => entry.kind)

    expect(registeredKinds).toEqual(canonicalKinds)
    expect(FILE_RENDERER_REGISTRY.note.kind).toBe("note")
  })
})

describe("getFileRenderer", () => {
  it("returns the registered renderer entry for a file kind", () => {
    const renderer = getFileRenderer("note")

    expect(renderer).toBe(FILE_RENDERER_REGISTRY.note)
    expect(renderer.kind).toBe("note")
  })
})

describe("renderWorkspaceView", () => {
  it.effect("dispatches Directory views to the directory slot without mounting ProseMirror", () =>
    Effect.gen(function* () {
      const base = buildInitialModel()

      const model: AppModel = {
        ...base,
        activeView: directoryView(FolderId.make("fld-notes")),
      }

      const scene = yield* HtmlScene.make(ViewRouterHarness, { model })

      scene
        .expect(Locator.text("Directory Slot"))
        .toExist()
        .expect(HtmlLocator.label("Page title"))
        .toBeAbsent()
        .expect(Locator.text("Overlays Slot"))
        .toBeAbsent()
    }).pipe(Effect.scoped),
  )

  it.effect("dispatches File views to FILE_RENDERER_REGISTRY[page.kind] and mounts editor canvas", () =>
    Effect.gen(function* () {
      const base = buildInitialModel()
      const page = base.pages[0]!

      const model: AppModel = {
        ...base,
        activePageId: page.id,
        activeView: fileView(page.id),
      }

      const scene = yield* HtmlScene.make(ViewRouterHarness, { model })

      scene
        .expect(Locator.text("Directory Slot"))
        .toBeAbsent()
        .expect(Locator.text("Overlays Slot"))
        .toExist()
        .expectMount(MountTitleField({ value: page.title, focusSeq: model.titleFocusSeq }))
        .expectMount(MountProseMirror({ pageId: page.id, initialDoc: page.doc }))
        .type(HtmlLocator.label("Page title"), "Updated Title")
        .emitted(AppMessage.ChangedPageTitle({ value: "Updated Title" }))
    }).pipe(Effect.scoped),
  )

  it.effect("renders the conflict banner on matching note files and emits conflict resolution messages", () =>
    Effect.gen(function* () {
      const base = buildInitialModel()
      const page = base.pages[0]!

      const model: AppModel = {
        ...base,
        activePageId: page.id,
        activeView: fileView(page.id),
        conflict: VersionConflictInfo.make({
          pageId: page.id,
          expectedVersion: 1,
          serverVersion: 2,
          serverDoc: TypespaceDoc.make({ type: "doc", content: [{ type: "paragraph" }] }),
        }),
      }

      const scene = yield* HtmlScene.make(ViewRouterHarness, { model })

      scene
        .expectMount(MountTitleField({ value: page.title, focusSeq: model.titleFocusSeq }))
        .expectMount(MountProseMirror({ pageId: page.id, initialDoc: page.doc }))
        .expect(HtmlLocator.role("alert"))
        .toExist()
        .click(HtmlLocator.role("button", { name: "Reload latest" }))
        .emitted(AppMessage.ResolvedConflictReload())
        .click(HtmlLocator.role("button", { name: "Keep local copy" }))
        .emitted(AppMessage.ResolvedConflictKeepLocal())
    }).pipe(Effect.scoped),
  )
})
