import { afterEach, describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { Mount, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlScene } from "effect/ui/html/testing"
import {
  MountDocumentTitle,
  MountTitleField,
  MountViewportMode,
  applyDocumentTitle,
  formatDocumentTitle,
} from "./a11y-mount.ts"

const EmptyMsg = UiSchema.TaggedEnum({
  Noop: {},
})

function installFakeDocument() {
  const fakeDoc = {
    title: "Typespace",
  }

  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document")

  Object.defineProperty(globalThis, "document", {
    value: fakeDoc,
    configurable: true,
    writable: true,
  })

  const restore = () => {
    if (prevDoc) Object.defineProperty(globalThis, "document", prevDoc)

    if (!prevDoc) Reflect.deleteProperty(globalThis, "document")
  }

  return { fakeDoc, restore }
}

const restoreHooks: Array<() => void> = []

afterEach(() => {
  while (restoreHooks.length > 0) {
    const fn = restoreHooks.pop()

    if (fn) fn()
  }
})

describe("MountDocumentTitle", () => {
  it.effect("registers MountDocumentTitle with the active page title", () =>
    Effect.gen(function* () {
      const Harness = Html.component({
        name: "DocumentTitleHarness",
        model: Schema.Struct({}),
        message: EmptyMsg,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) => h.div.onMount(MountDocumentTitle({ title: "Daily Memo" })),
      })

      const scene = yield* HtmlScene.make(Harness, {})

      scene.expectMount(MountDocumentTitle({ title: "Daily Memo" }))
    }).pipe(Effect.scoped),
  )
})

describe("MountTitleField", () => {
  it.effect("registers MountTitleField on the page title textarea", () =>
    Effect.gen(function* () {
      const Harness = Html.component({
        name: "TitleFieldHarness",
        model: Schema.Struct({}),
        message: EmptyMsg,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) => h.textarea.onMount(MountTitleField({ value: "Notes", focusSeq: 1 })),
      })

      const scene = yield* HtmlScene.make(Harness, {})

      scene.expectMount(MountTitleField({ value: "Notes", focusSeq: 1 }))
    }).pipe(Effect.scoped),
  )
})

describe("MountViewportMode", () => {
  it.effect("registers MountViewportMode stream mount on the shell root", () =>
    Effect.gen(function* () {
      const Harness = Html.component({
        name: "ViewportModeHarness",
        model: Schema.Struct({}),
        message: EmptyMsg,
      }).make({
        init: () => ({}),
        update: ($) => $.model,
        view: (h) => h.div.onMount(MountViewportMode({}).pipe(Mount.map(() => EmptyMsg.Noop()))),
      })

      const scene = yield* HtmlScene.make(Harness, {})

      scene.expectMount(MountViewportMode({}))
    }).pipe(Effect.scoped),
  )
})

describe("formatDocumentTitle", () => {
  it("formats non-empty titles and falls back to Untitled", () => {
    expect(formatDocumentTitle("Architecture Notes")).toBe("Architecture Notes — Typespace")
    expect(formatDocumentTitle("   ")).toBe("Untitled — Typespace")
  })
})

describe("applyDocumentTitle", () => {
  it("updates document.title with the formatted page title", () => {
    const env = installFakeDocument()
    restoreHooks.push(env.restore)

    applyDocumentTitle("Sprint Plan")
    expect(env.fakeDoc.title).toBe("Sprint Plan — Typespace")
  })
})
