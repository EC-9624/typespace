import { afterEach, describe, expect, it } from "@effect/vitest"
import { Effect, Exit, Layer, Match, Schema, Scope } from "effect"
import { Renderer, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { HtmlLocator, HtmlScene, TestHtmlHost } from "effect/ui/html/testing"
import { TestHost } from "effect/ui/testing"
import { Theme } from "../../../shared/domain/document.ts"
import { MountThemeSync, applyDocumentTheme } from "./theme-mount.ts"

const ThemeMsg = UiSchema.TaggedEnum({
  Toggle: {},
  SetState: {
    theme: Theme,
    deferInitialSync: Schema.Boolean,
  },
})

const ThemeHarness = Html.component({
  name: "ThemeHarness",
  props: Schema.Struct({
    initialTheme: Schema.optionalKey(Theme),
    initialDefer: Schema.optionalKey(Schema.Boolean),
  }),
  model: Schema.Struct({
    theme: Theme,
    deferInitialSync: Schema.Boolean,
  }),
  message: ThemeMsg,
}).make({
  init: ($) => ({
    theme: $.props.initialTheme ?? "light",
    deferInitialSync: $.props.initialDefer ?? false,
  }),
  update: ($, msg) =>
    Match.value(msg).pipe(
      Match.tag("Toggle", () =>
        $.evolve({ theme: (current) => (current === "light" ? "dark" : "light") }),
      ),
      Match.tag("SetState", (next) => ({
        theme: next.theme,
        deferInitialSync: next.deferInitialSync,
      })),
      Match.exhaustive,
    ),
  view: (h, model) =>
    h.div
      .onMount(
        model.deferInitialSync
          ? MountThemeSync({ theme: model.theme, deferInitialSync: true })
          : MountThemeSync({ theme: model.theme }),
      )
      .children(
        h.button
          .attr("type", "button")
          .on("click", () => ThemeMsg.Toggle())
          .children(`Theme: ${model.theme}`),
      ),
})

interface StubNode {
  readonly tag: string
  readonly children: Array<StubNode>
  parent: StubNode | null
}

function makeStubHost(): Renderer.Host<StubNode> {
  return {
    createElement: (tag) => ({ tag, children: [], parent: null }),
    createText: () => ({ tag: "#text", children: [], parent: null }),
    setText: () => undefined,
    setAttr: () => undefined,
    setProp: () => undefined,
    insertBefore: (parent, node, ref) => {
      node.parent = parent
      const index = ref === undefined ? -1 : parent.children.indexOf(ref)

      if (index === -1) {
        parent.children.push(node)

        return
      }

      parent.children.splice(index, 0, node)
    },
    remove: (node) => {
      const parent = node.parent

      if (parent) {
        const index = parent.children.indexOf(node)

        if (index !== -1) parent.children.splice(index, 1)
      }

      node.parent = null
    },
    parentOf: (node) => node.parent ?? undefined,
    nextOf: (node) => {
      const parent = node.parent

      if (parent === null) return undefined

      const index = parent.children.indexOf(node)

      return index === -1 ? undefined : parent.children[index + 1]
    },
    setEvents: () => undefined,
    elements: "any",
    controlled: new Set(),
    runsMounts: true,
  }
}

function makeLiveMountLayer() {
  return Layer.merge(
    Layer.provideMerge(Renderer.layer(makeStubHost()), TestHost.layer()),
    TestHtmlHost.layer(),
  )
}

function installFakeDocument() {
  const rootAttrs = new Map<string, string>()
  const metaAttrs = new Map<string, string>([["content", "light dark"]])
  const rafEntries = new Map<number, () => void>()
  const cancelledIds: Array<number> = []
  const counter = { nextId: 1 }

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
      const id = counter.nextId
      counter.nextId += 1
      rafEntries.set(id, cb)

      return id
    },
    configurable: true,
    writable: true,
  })

  Object.defineProperty(globalThis, "cancelAnimationFrame", {
    value: (id: number) => {
      cancelledIds.push(id)
      rafEntries.delete(id)
    },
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
    cancelledIds,
    pendingFrameCount: () => rafEntries.size,
    flushOneFrame: () => {
      const snapshot = Array.from(rafEntries.entries())
      rafEntries.clear()
      snapshot.forEach((entry) => entry[1]())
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

  it.effect("defers initial DOM sync while deferInitialSync is true and syncs once hydrated", () =>
    Effect.gen(function* () {
      const env = installFakeDocument()
      restoreHooks.push(env.restore)

      // Simulate index.html pre-boot script setting dark before workspace hydration.
      env.rootAttrs.set("data-theme", "dark")
      env.metaAttrs.set("content", "dark")

      const container: StubNode = { tag: "div", children: [], parent: null }

      yield* Effect.gen(function* () {
        const root = yield* Renderer.mount(
          ThemeHarness,
          { initialTheme: "light", initialDefer: true },
          container,
        )

        yield* TestHost.settle

        // Pre-boot dark theme must remain untouched while hydration is deferred.
        expect({
          theme: env.rootAttrs.get("data-theme"),
          switching: env.rootAttrs.get("data-theme-switching") ?? null,
        }).toEqual({ theme: "dark", switching: null })

        // Hydration finishes with stored dark theme and deferInitialSync=false.
        root.send(ThemeMsg.SetState({ theme: "dark", deferInitialSync: false }))
        yield* TestHost.settle

        expect({
          theme: env.rootAttrs.get("data-theme"),
          switching: env.rootAttrs.get("data-theme-switching") ?? null,
        }).toEqual({ theme: "dark", switching: null })

        // Subsequent explicit theme toggle freezes transitions across two animation frames.
        root.send(ThemeMsg.Toggle())
        yield* TestHost.settle

        expect({
          theme: env.rootAttrs.get("data-theme"),
          switching: env.rootAttrs.get("data-theme-switching"),
        }).toEqual({ theme: "light", switching: "true" })
      }).pipe(Effect.scoped, Effect.provide(makeLiveMountLayer()))
    }),
  )

  it.effect("cancels pending rAF on rapid toggles and cleans up switching attribute on unmount", () =>
    Effect.gen(function* () {
      const env = installFakeDocument()
      restoreHooks.push(env.restore)

      const container: StubNode = { tag: "div", children: [], parent: null }
      const mountScope = yield* Scope.make()

      yield* Effect.gen(function* () {
        const root = yield* Renderer.mount(ThemeHarness, {}, container).pipe(
          Scope.provide(mountScope),
        )

        yield* TestHost.settle

        root.send(ThemeMsg.Toggle())
        yield* TestHost.settle

        // Advance one frame only (first of double-rAF), then rapidly toggle back.
        env.flushOneFrame()
        expect(env.rootAttrs.get("data-theme-switching")).toBe("true")

        root.send(ThemeMsg.Toggle())
        yield* TestHost.settle

        expect(env.cancelledIds.length).toBeGreaterThanOrEqual(1)

        // Unmount before double-rAF completes must cancel remaining rAF and strip data-theme-switching.
        yield* Scope.close(mountScope, Exit.void)
        yield* TestHost.settle

        expect({
          switching: env.rootAttrs.get("data-theme-switching") ?? null,
          pendingFrames: env.pendingFrameCount(),
        }).toEqual({ switching: null, pendingFrames: 0 })
      }).pipe(Effect.provide(makeLiveMountLayer()))
    }),
  )
})

describe("applyDocumentTheme", () => {
  it("syncs documentElement data-theme and meta color-scheme without transition freeze when false", () => {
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
  })

  it("holds data-theme-switching across two animation frames before clearing it", () => {
    const env = installFakeDocument()
    restoreHooks.push(env.restore)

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

    // First rAF schedules the second frame; transitions stay paused through paint commit.
    env.flushOneFrame()
    expect(env.rootAttrs.get("data-theme-switching")).toBe("true")

    env.flushOneFrame()
    expect(env.rootAttrs.get("data-theme-switching")).toBeUndefined()
  })

  it("cancels scheduled frames through its returned cancel handle without global state leakage", () => {
    const env = installFakeDocument()
    restoreHooks.push(env.restore)

    const cancel = applyDocumentTheme("dark", true)
    cancel()

    expect({
      cancelled: env.cancelledIds.length,
      pending: env.pendingFrameCount(),
    }).toEqual({
      cancelled: 1,
      pending: 0,
    })
  })
})
