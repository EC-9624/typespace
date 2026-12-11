import { afterEach, describe, expect, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing"
import { Theme } from "../../../shared/domain/document.ts"
import { MountThemeSync, applyDocumentTheme } from "./theme-mount.ts"

const ThemeMsg = UiSchema.TaggedEnum({
  Toggle: {},
})

const ThemeHarness = Html.component({
  name: "ThemeHarness",
  model: Schema.Struct({ theme: Theme }),
  message: ThemeMsg,
}).make({
  init: () => ({ theme: "light" as const }),
  update: {
    Toggle: ($) => $.evolve({ theme: (current) => (current === "light" ? "dark" : "light") }),
  },
  view: (h, model) =>
    h.div
      .onMount(MountThemeSync({ theme: model.theme }))
      .children(
        h.button
          .attr("type", "button")
          .on("click", () => ThemeMsg.Toggle())
          .children(`Theme: ${model.theme}`),
      ),
})

function installFakeDocument() {
  const rootAttrs = new Map<string, string>()
  const metaAttrs = new Map<string, string>([["content", "light dark"]])
  const rafQueue: Array<() => void> = []

  const fakeMeta = {
    getAttribute: (name: string) => metaAttrs.get(name) ?? null,
    setAttribute: (name: string, value: string) => {
      metaAttrs.set(name, value)
    },
  }

  const fakeRoot = {
    get offsetHeight() {
      return 800
    },
    getAttribute: (name: string) => rootAttrs.get(name) ?? null,
    setAttribute: (name: string, value: string) => {
      rootAttrs.set(name, value)
    },
    removeAttribute: (name: string) => {
      rootAttrs.delete(name)
    },
  }

  const fakeDoc = {
    documentElement: fakeRoot,
    querySelector: (selector: string) =>
      selector === 'meta[name="color-scheme"]' ? fakeMeta : null,
  }

  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document")
  const prevRaf = Object.getOwnPropertyDescriptor(globalThis, "requestAnimationFrame")
  const prevCaf = Object.getOwnPropertyDescriptor(globalThis, "cancelAnimationFrame")

  Object.defineProperty(globalThis, "document", {
    value: fakeDoc,
    configurable: true,
    writable: true,
  })

  Object.defineProperty(globalThis, "requestAnimationFrame", {
    value: (cb: () => void) => {
      rafQueue.push(cb)

      return rafQueue.length
    },
    configurable: true,
    writable: true,
  })

  Object.defineProperty(globalThis, "cancelAnimationFrame", {
    value: () => undefined,
    configurable: true,
    writable: true,
  })

  const restore = () => {
    if (prevDoc) Object.defineProperty(globalThis, "document", prevDoc)

    if (!prevDoc) Reflect.deleteProperty(globalThis, "document")

    if (prevRaf) Object.defineProperty(globalThis, "requestAnimationFrame", prevRaf)

    if (!prevRaf) Reflect.deleteProperty(globalThis, "requestAnimationFrame")

    if (prevCaf) Object.defineProperty(globalThis, "cancelAnimationFrame", prevCaf)

    if (!prevCaf) Reflect.deleteProperty(globalThis, "cancelAnimationFrame")
  }

  return {
    rootAttrs,
    metaAttrs,
    flushRaf: () => {
      while (rafQueue.length > 0) {
        const next = rafQueue.shift()

        if (next) next()
      }
    },
    restore,
  }
}

const restoreHooks: Array<() => void> = []

afterEach(() => {
  while (restoreHooks.length > 0) {
    const fn = restoreHooks.pop()

    if (fn) fn()
  }
})

describe("MountThemeSync", () => {
  it.effect("issues MountThemeSync with updated theme args when toggled", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(ThemeHarness, {})

      scene
        .expectMount(MountThemeSync({ theme: "light" }))
        .click(HtmlLocator.role("button", { name: "Theme: light" }))
        .expectMount(MountThemeSync({ theme: "dark" }))
    }).pipe(Effect.scoped),
  )
})

describe("applyDocumentTheme", () => {
  it("syncs documentElement data-theme and meta color-scheme and freezes transitions for one frame", () => {
    const env = installFakeDocument()
    restoreHooks.push(env.restore)

    applyDocumentTheme("light", false)

    expect({
      theme: env.rootAttrs.get("data-theme"),
      meta: env.metaAttrs.get("content"),
      switching: env.rootAttrs.get("data-theme-switching") ?? null,
    }).toEqual({
      theme: "light",
      meta: "light",
      switching: null,
    })

    applyDocumentTheme("dark", true)

    expect({
      theme: env.rootAttrs.get("data-theme"),
      meta: env.metaAttrs.get("content"),
      switching: env.rootAttrs.get("data-theme-switching"),
    }).toEqual({
      theme: "dark",
      meta: "dark",
      switching: "true",
    })

    env.flushRaf()
    expect(env.rootAttrs.get("data-theme-switching")).toBeUndefined()
  })
})
