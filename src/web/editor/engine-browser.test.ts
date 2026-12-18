import { afterEach, describe, expect, it } from "@effect/vitest"
import { Deferred, Effect, Exit, Fiber, Layer, Option, Scope, Stream } from "effect"
import { EditorState, TextSelection, type Transaction } from "prosemirror-state"
import { TypespaceDoc } from "../../shared/domain/document.ts"
import { ClientMediaService, localMediaClientLayer } from "../services/media-client.ts"
import { BLOCK_DRAG_MIME, EditorAction, EditorEngineService, EditorEvent } from "./contract.ts"
import {
  type BrowserEditorView,
  type BrowserEditorViewProps,
  createEditorEngineBrowserLayer,
  editorEngineBrowserLayer,
} from "./engine-browser.ts"
import {
  FakeDomElement,
  installControlledFileReader,
  installFakeDom,
  installFakeFileReader,
} from "./test-helpers.ts"

const restoreHooks: Array<() => void> = []

afterEach(() => {
  while (restoreHooks.length > 0) {
    const fn = restoreHooks.pop()

    if (fn) fn()
  }
})

interface CoordsCall {
  readonly pos: number
  readonly side: number | undefined
}

interface FakeBrowserViewRecord {
  readonly view: BrowserEditorView
  readonly props: BrowserEditorViewProps
  readonly dom: HTMLElement
  readonly coordsCalls: Array<CoordsCall>
  readonly isDestroyed: () => boolean
  readonly setNextStateReadHook: (hook: () => void) => void
}

function createFakeBrowserViewHarness() {
  const created: Array<FakeBrowserViewRecord> = []

  const createView = (_container: HTMLElement, props: BrowserEditorViewProps): BrowserEditorView => {
    const dom = document.createElement("div")

    const stateBox = {
      state: props.state,
      destroyed: false,
      nextStateReadHook: Option.none<() => void>(),
    }

    const coordsCalls: Array<CoordsCall> = []

    const view: BrowserEditorView = {
      get state() {
        if (Option.isSome(stateBox.nextStateReadHook)) {
          const hook = stateBox.nextStateReadHook.value
          stateBox.nextStateReadHook = Option.none()
          hook()
        }

        return stateBox.state
      },
      dom,
      get isDestroyed() {
        return stateBox.destroyed
      },
      updateState(next: EditorState) {
        stateBox.state = next
      },
      focus() {},
      destroy() {
        stateBox.destroyed = true
      },
      endOfTextblock() {
        return true
      },
      coordsAtPos(pos: number, side?: number) {
        coordsCalls.push({ pos, side })

        return {
          left: 20 + pos * 8,
          right: 28 + pos * 8,
          top: 120,
          bottom: 140,
        }
      },
      nodeDOM() {
        return null
      },
      dispatch(tr: Transaction) {
        props.dispatchTransaction(tr)
      },
    }

    created.push({
      view,
      props,
      dom,
      coordsCalls,
      isDestroyed: () => stateBox.destroyed,
      setNextStateReadHook: (hook) => {
        stateBox.nextStateReadHook = Option.some(hook)
      },
    })

    return view
  }

  return {
    createView,
    latest: () => {
      const last = created[created.length - 1]

      if (!last) throw new Error("Expected at least one created browser view")

      return last
    },
  }
}

function setupBrowserHarness(mediaLayer: Layer.Layer<ClientMediaService> = localMediaClientLayer) {
  const env = installFakeDom()
  restoreHooks.push(env.restore)
  const harness = createFakeBrowserViewHarness()

  const layer = createEditorEngineBrowserLayer(harness.createView).pipe(Layer.provide(mediaLayer))

  return { env, harness, layer }
}

function makeFakeResizeObserver() {
  const prev = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver")
  const callbacks: Array<() => void> = []

  class MockResizeObserver {
    constructor(cb: () => void) {
      callbacks.push(cb)
    }

    observe() {}

    disconnect() {}
  }

  Object.defineProperty(globalThis, "ResizeObserver", {
    value: MockResizeObserver,
    configurable: true,
    writable: true,
  })

  return {
    trigger: () => {
      callbacks.forEach((cb) => cb())
    },
    restore: () => {
      if (prev) {
        Object.defineProperty(globalThis, "ResizeObserver", prev)

        return
      }

      Reflect.deleteProperty(globalThis, "ResizeObserver")
    },
  }
}

function setFakeBounds(el: HTMLElement, top: number, bottom: number) {
  if (el instanceof FakeDomElement) {
    el.setBounds(top, bottom)
  }
}

function makeKeyEvent(init: {
  readonly key: string
  readonly defaultPrevented?: boolean
  readonly isComposing?: boolean
}): KeyboardEvent {
  const event: KeyboardEvent = Object.assign(Object.create(null), {
    key: init.key,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    ctrlKey: false,
    isComposing: init.isComposing ?? false,
    keyCode: 0,
    defaultPrevented: init.defaultPrevented ?? false,
    preventDefault() {
      Object.defineProperty(event, "defaultPrevented", { value: true, configurable: true })
    },
  })

  return event
}

function makePasteEvent(files: ReadonlyArray<File>): ClipboardEvent {
  const fileList: FileList = {
    length: files.length,
    item: (index: number) => files[index] ?? null,
    [Symbol.iterator]: () => files.values(),
  }

  files.forEach((file, idx) => {
    Object.defineProperty(fileList, idx, { value: file, enumerable: true })
  })

  const event: ClipboardEvent = Object.assign(Object.create(null), {
    defaultPrevented: false,
    preventDefault() {
      Object.defineProperty(event, "defaultPrevented", { value: true, configurable: true })
    },
    clipboardData: { files: fileList },
  })

  return event
}

function makeContainer(): HTMLElement {
  return document.createElement("div")
}

function makeTextDoc(text: string): TypespaceDoc {
  return TypespaceDoc.make({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  })
}

function collectUntilSentinel<E>(
  engine: EditorEngineService["Service"],
  run: () => Effect.Effect<void, E>,
) {
  return Effect.gen(function* () {
    const sentinelDocId = "__sentinel__"

    const fiber = yield* engine.events.pipe(
      Stream.takeUntil(
        (ev) => EditorEvent.guards.SelectionChanged(ev) && ev.docId === sentinelDocId,
      ),
      Stream.runCollect,
      Effect.forkChild({ startImmediately: true }),
    )

    yield* run()

    yield* engine.dispatch(
      EditorAction.cases.LoadDoc.make({
        doc: TypespaceDoc.make({ type: "doc", content: [{ type: "paragraph" }] }),
        docId: sentinelDocId,
      }),
    )

    const allEvents = yield* Fiber.join(fiber)

    return allEvents.slice(0, -1)
  })
}

describe("editorEngineBrowserLayer", () => {
  it.effect("handles headless dispatch actions before attach", () =>
    Effect.gen(function* () {
      const engine = yield* EditorEngineService

      yield* engine.dispatch(EditorAction.cases.SetBlockType.make({ kind: "callout", blockIndex: 0 }))
      const doc = yield* engine.currentDoc

      expect(doc.content[0]?.type).toBe("callout")
    }).pipe(Effect.provide(editorEngineBrowserLayer.pipe(Layer.provide(localMediaClientLayer)))),
  )
})

describe("createEditorEngineBrowserLayer", () => {
  it.effect("mounts, cleans up on scope close, and guards release against newer attach", () => {
    const ctx = setupBrowserHarness()

    return Effect.gen(function* () {
      const engine = yield* EditorEngineService
      const scopeA = yield* Scope.make()
      const scopeB = yield* Scope.make()

      const emptyDoc = TypespaceDoc.make({ type: "doc", content: [{ type: "paragraph" }] })

      yield* engine.attach(makeContainer(), emptyDoc, "doc-a").pipe(Scope.provide(scopeA))
      const firstView = ctx.harness.latest()
      const emptyAttrOnFirst = firstView.dom.getAttribute("data-empty")

      yield* engine
        .attach(makeContainer(), makeTextDoc("Second mount"), "doc-b")
        .pipe(Scope.provide(scopeB))
      const secondView = ctx.harness.latest()

      yield* Scope.close(scopeA, Exit.void)
      yield* engine.dispatch(EditorAction.cases.SetBlockType.make({ kind: "callout", blockIndex: 0 }))
      const docAfterClosingA = yield* engine.currentDoc

      yield* Scope.close(scopeB, Exit.void)

      expect({
        emptyAttrOnFirst,
        firstDestroyed: firstView.isDestroyed(),
        secondDestroyed: secondView.isDestroyed(),
      }).toEqual({
        emptyAttrOnFirst: "true",
        firstDestroyed: true,
        secondDestroyed: true,
      })
      expect(docAfterClosingA.content[0]?.type).toBe("callout")
    }).pipe(Effect.provide(ctx.layer))
  })

  it.effect("preserves the last edited document in currentDoc after detaching the active session", () => {
    const ctx = setupBrowserHarness()

    return Effect.gen(function* () {
      const engine = yield* EditorEngineService
      const mountScope = yield* Scope.make()

      yield* engine
        .attach(makeContainer(), makeTextDoc("Persisted"), "doc-persist")
        .pipe(Scope.provide(mountScope))

      yield* engine.dispatch(EditorAction.cases.SetBlockType.make({ kind: "callout", blockIndex: 0 }))
      yield* Scope.close(mountScope, Exit.void)

      const afterDetach = yield* engine.currentDoc

      expect(afterDetach).toEqual(
        TypespaceDoc.make({
          type: "doc",
          content: [{ type: "callout", content: [{ type: "text", text: "Persisted" }] }],
        }),
      )
    }).pipe(Effect.provide(ctx.layer))
  })

  it.effect("destroys the ProseMirror view if drag-drop setup fails during attach", () => {
    const ctx = setupBrowserHarness()

    return Effect.gen(function* () {
      const engine = yield* EditorEngineService
      const brokenContainer = document.createElement("div")

      brokenContainer.appendChild = () => {
        throw new Error("DOM append failure")
      }

      const doc = TypespaceDoc.make({ type: "doc", content: [{ type: "paragraph" }] })
      const exit = yield* Effect.exit(engine.attach(brokenContainer, doc))

      expect(Exit.isFailure(exit)).toBe(true)
      expect(ctx.harness.latest().isDestroyed()).toBe(true)
    }).pipe(Effect.scoped, Effect.provide(ctx.layer))
  })

  it.effect("handles ArrowUp via handleKeyDown and ignores defaultPrevented or IME composing events", () => {
    const ctx = setupBrowserHarness()

    return Effect.gen(function* () {
      const engine = yield* EditorEngineService

      yield* engine.attach(makeContainer(), makeTextDoc("Top line"), "page-1")
      const record = ctx.harness.latest()

      const skippedHandled = record.props.handleKeyDown(
        record.view,
        makeKeyEvent({ key: "ArrowUp", defaultPrevented: true }),
      )

      const skippedComposing = record.props.handleKeyDown(
        record.view,
        makeKeyEvent({ key: "ArrowUp", isComposing: true }),
      )

      const fiber = yield* engine.events.pipe(
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      )

      const arrowUp = makeKeyEvent({ key: "ArrowUp" })
      const handled = record.props.handleKeyDown(record.view, arrowUp)
      const events = yield* Fiber.join(fiber)

      expect({
        skippedHandled,
        skippedComposing,
        handled,
        prevented: arrowUp.defaultPrevented,
      }).toEqual({
        skippedHandled: false,
        skippedComposing: false,
        handled: true,
        prevented: true,
      })
      expect(events.map((ev) => ev._tag)).toEqual(["FocusTitleRequested"])
    }).pipe(Effect.scoped, Effect.provide(ctx.layer))
  })

  it.effect("uploads pasted image through handlePaste and swaps preview src with safe publicUrl", () => {
    restoreHooks.push(installFakeFileReader("data:image/png;base64,PASTE"))

    const mediaLayer = Layer.succeed(
      ClientMediaService,
      ClientMediaService.of({
        uploadImage: () => Effect.succeedSome("/media/ws-1/pasted.png"),
      }),
    )

    const ctx = setupBrowserHarness(mediaLayer)

    return Effect.gen(function* () {
      const engine = yield* EditorEngineService
      const initialDoc = TypespaceDoc.make({ type: "doc", content: [{ type: "paragraph" }] })

      yield* engine.attach(makeContainer(), initialDoc, "page-paste")
      const record = ctx.harness.latest()

      const fiber = yield* engine.events.pipe(
        Stream.filter(EditorEvent.guards.DocChanged),
        Stream.take(2),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      )

      const pasteEvent = makePasteEvent([
        new File([new Uint8Array([1, 2, 3])], "clip.png", { type: "image/png" }),
      ])

      const handled = record.props.handlePaste(record.view, pasteEvent)
      const docChanges = yield* Fiber.join(fiber)

      expect(handled).toBe(true)
      expect(
        docChanges.map((ev) => ({
          docId: ev.docId,
          src: ev.doc.content[0]?.attrs?.src,
        })),
      ).toEqual([
        { docId: "page-paste", src: "data:image/png;base64,PASTE" },
        { docId: "page-paste", src: "/media/ws-1/pasted.png" },
      ])
    }).pipe(Effect.scoped, Effect.provide(ctx.layer))
  })

  it.effect("aborts in-flight paste FileReader on LoadDoc without writing into the new page", () => {
    const reader = installControlledFileReader()
    restoreHooks.push(reader.restore)
    const ctx = setupBrowserHarness()

    return Effect.gen(function* () {
      const engine = yield* EditorEngineService
      const pageA = makeTextDoc("Page A")
      const pageB = makeTextDoc("Page B")

      yield* engine.attach(makeContainer(), pageA, "page-a")
      const record = ctx.harness.latest()

      record.props.handlePaste(
        record.view,
        makePasteEvent([new File([new Uint8Array([1])], "a.png", { type: "image/png" })]),
      )

      yield* engine.dispatch(EditorAction.cases.LoadDoc.make({ doc: pageB, docId: "page-b" }))
      reader.finish("data:image/png;base64,LATE")

      const docAfterAbort = yield* engine.currentDoc

      expect(reader.abortCount()).toBe(1)
      expect(docAfterAbort).toEqual(pageB)
    }).pipe(Effect.scoped, Effect.provide(ctx.layer))
  })

  it.effect("interrupts in-flight paste upload via AbortSignal on LoadDoc", () =>
    Effect.gen(function* () {
      const reader = installControlledFileReader()
      restoreHooks.push(reader.restore)

      const uploadStarted = yield* Deferred.make<void>()
      const uploadInterrupted = yield* Deferred.make<void>()

      const mediaLayer = Layer.succeed(
        ClientMediaService,
        ClientMediaService.of({
          uploadImage: () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(uploadStarted, undefined)

              return yield* Effect.never
            }).pipe(
              Effect.onInterrupt(() =>
                Deferred.succeed(uploadInterrupted, undefined).pipe(Effect.asVoid),
              ),
            ),
        }),
      )

      const ctx = setupBrowserHarness(mediaLayer)

      return yield* Effect.gen(function* () {
        const engine = yield* EditorEngineService
        const pageA = makeTextDoc("Page A")
        const pageB = makeTextDoc("Page B")

        yield* engine.attach(makeContainer(), pageA, "page-a")
        const record = ctx.harness.latest()

        record.props.handlePaste(
          record.view,
          makePasteEvent([new File([new Uint8Array([1])], "a.png", { type: "image/png" })]),
        )
        reader.finish("data:image/png;base64,PAGEA")

        yield* Deferred.await(uploadStarted)
        yield* engine.dispatch(EditorAction.cases.LoadDoc.make({ doc: pageB, docId: "page-b" }))
        yield* Deferred.await(uploadInterrupted)

        expect(yield* engine.currentDoc).toEqual(pageB)
        expect(yield* Deferred.isDone(uploadInterrupted)).toBe(true)
      }).pipe(Effect.scoped, Effect.provide(ctx.layer))
    }),
  )

  it.effect("interrupts in-flight paste upload when the attached session unmounts", () =>
    Effect.gen(function* () {
      const reader = installControlledFileReader()
      restoreHooks.push(reader.restore)

      const uploadStarted = yield* Deferred.make<void>()
      const uploadInterrupted = yield* Deferred.make<void>()

      const mediaLayer = Layer.succeed(
        ClientMediaService,
        ClientMediaService.of({
          uploadImage: () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(uploadStarted, undefined)

              return yield* Effect.never
            }).pipe(
              Effect.onInterrupt(() =>
                Deferred.succeed(uploadInterrupted, undefined).pipe(Effect.asVoid),
              ),
            ),
        }),
      )

      const ctx = setupBrowserHarness(mediaLayer)

      return yield* Effect.gen(function* () {
        const engine = yield* EditorEngineService
        const mountScope = yield* Scope.make()

        yield* engine
          .attach(makeContainer(), makeTextDoc("Unmount"), "page-unmount")
          .pipe(Scope.provide(mountScope))
        const record = ctx.harness.latest()

        record.props.handlePaste(
          record.view,
          makePasteEvent([new File([new Uint8Array([1])], "u.png", { type: "image/png" })]),
        )
        reader.finish("data:image/png;base64,UNMOUNT")

        yield* Deferred.await(uploadStarted)
        yield* Scope.close(mountScope, Exit.void)
        yield* Deferred.await(uploadInterrupted)

        expect(yield* Deferred.isDone(uploadInterrupted)).toBe(true)
      }).pipe(Effect.provide(ctx.layer))
    }),
  )

  it.effect("suppresses stale async onCommit when LoadDoc advances the page before commit acquires semaphore", () => {
    const ctx = setupBrowserHarness()

    return Effect.gen(function* () {
      const engine = yield* EditorEngineService
      const pageA = makeTextDoc("Page A")
      const pageB = makeTextDoc("Page B")

      yield* engine.attach(makeContainer(), pageA, "page-a")
      const record = ctx.harness.latest()

      const events = yield* collectUntilSentinel(engine, () =>
        Effect.gen(function* () {
          record.setNextStateReadHook(() => {
            const staleTr = record.view.state.tr.insertText(" edited", 1)
            record.props.dispatchTransaction(staleTr)
          })

          yield* engine.dispatch(EditorAction.cases.LoadDoc.make({ doc: pageB, docId: "page-b" }))
        }),
      )

      expect(events.filter(EditorEvent.guards.DocChanged)).toEqual([])
      expect(events.map((ev) => (EditorEvent.guards.SelectionChanged(ev) ? ev.docId : ev._tag))).toEqual([
        "page-b",
      ])
    }).pipe(Effect.scoped, Effect.provide(ctx.layer))
  })

  it.effect("suppresses events from superseded or unmounted sessions", () => {
    const ctx = setupBrowserHarness()

    return Effect.gen(function* () {
      const engine = yield* EditorEngineService
      const scopeA = yield* Scope.make()
      const scopeB = yield* Scope.make()

      yield* engine
        .attach(makeContainer(), makeTextDoc("Session A"), "doc-a")
        .pipe(Scope.provide(scopeA))
      const staleRecord = ctx.harness.latest()

      yield* engine
        .attach(makeContainer(), makeTextDoc("Session B"), "doc-b")
        .pipe(Scope.provide(scopeB))

      const childA = document.createElement("p")
      setFakeBounds(childA, 100, 140)
      staleRecord.dom.appendChild(childA)

      const events = yield* collectUntilSentinel(engine, () =>
        Effect.gen(function* () {
          staleRecord.props.handleKeyDown(staleRecord.view, makeKeyEvent({ key: "ArrowUp" }))

          const hoverEvent = Object.defineProperty(new Event("pointermove"), "target", {
            value: childA,
          })

          staleRecord.dom.dispatchEvent(hoverEvent)
          staleRecord.props.dispatchTransaction(staleRecord.view.state.tr.insertText("stale", 1))

          yield* Scope.close(scopeA, Exit.void)
          staleRecord.props.handleKeyDown(staleRecord.view, makeKeyEvent({ key: "ArrowUp" }))
        }),
      )

      yield* Scope.close(scopeB, Exit.void)

      expect(events).toEqual([])
    }).pipe(Effect.provide(ctx.layer))
  })

  it.effect("clears sticky hoveredBlockIndex on focusout after mouseleave while block gutter was focused", () => {
    const ctx = setupBrowserHarness()

    return Effect.gen(function* () {
      const engine = yield* EditorEngineService
      const hoverRoot = document.createElement("div")
      const container = document.createElement("div")
      const gutter = document.createElement("div")
      gutter.setAttribute("data-block-gutter", "true")
      const gutterBtn = document.createElement("button")
      gutter.appendChild(gutterBtn)
      hoverRoot.appendChild(container)
      hoverRoot.appendChild(gutter)

      const doc = TypespaceDoc.make({
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "First" }] },
          { type: "paragraph", content: [{ type: "text", text: "Second" }] },
        ],
      })

      yield* engine.attach(container, doc, "page-gutter")
      const record = ctx.harness.latest()

      const child0 = document.createElement("p")
      setFakeBounds(child0, 100, 130)
      const child1 = document.createElement("p")
      setFakeBounds(child1, 140, 170)
      record.dom.appendChild(child0)
      record.dom.appendChild(child1)

      const events = yield* collectUntilSentinel(engine, () =>
        Effect.sync(() => {
          hoverRoot.dispatchEvent(new Event("pointerenter"))

          const hoverSecond = Object.assign(new Event("pointermove"), { clientY: 155 })
          Object.defineProperty(hoverSecond, "target", { value: child1 })
          record.dom.dispatchEvent(hoverSecond)

          hoverRoot.dispatchEvent(new Event("focusin"))
          ctx.env.setActiveElement(gutterBtn)
          hoverRoot.dispatchEvent(new Event("mouseleave"))

          ctx.env.setActiveElement(null)
          hoverRoot.dispatchEvent(new Event("focusout"))
        }),
      )

      const blockIndices = events
        .filter(EditorEvent.guards.SelectionChanged)
        .map((ev) => ev.activeBlock?.index ?? null)

      expect(blockIndices).toEqual([1, 1, null])
    }).pipe(Effect.scoped, Effect.provide(ctx.layer))
  })

  it.effect("reorders blocks via drag-drop onReordered", () => {
    const ctx = setupBrowserHarness()

    return Effect.gen(function* () {
      const engine = yield* EditorEngineService
      const container = document.createElement("div")
      setFakeBounds(container, 100, 300)

      const doc = TypespaceDoc.make({
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "First" }] },
          { type: "paragraph", content: [{ type: "text", text: "Second" }] },
        ],
      })

      yield* engine.attach(container, doc, "page-dnd")
      const record = ctx.harness.latest()

      const child0 = document.createElement("p")
      setFakeBounds(child0, 100, 140)
      const child1 = document.createElement("p")
      setFakeBounds(child1, 140, 200)
      record.dom.appendChild(child0)
      record.dom.appendChild(child1)

      const fiber = yield* engine.events.pipe(
        Stream.filter(EditorEvent.guards.DocChanged),
        Stream.take(1),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      )

      const dropEvent = new Event("drop", { cancelable: true })

      Object.assign(dropEvent, {
        clientY: 190,
        dataTransfer: {
          types: [BLOCK_DRAG_MIME],
          getData: (mime: string) => (mime === BLOCK_DRAG_MIME ? "0" : ""),
        },
      })

      container.dispatchEvent(dropEvent)
      const changes = yield* Fiber.join(fiber)
      const reorderedDoc = yield* engine.currentDoc

      expect(changes.length).toBe(1)
      expect(
        reorderedDoc.content.map((block) =>
          block.content?.[0]?.type === "text" ? block.content[0].text : "",
        ),
      ).toEqual(["Second", "First"])
    }).pipe(Effect.scoped, Effect.provide(ctx.layer))
  })

  it.effect("republishes overlays on ResizeObserver and #workspace-scroll with coordsAtPos(end, -1)", () => {
    const ctx = setupBrowserHarness()
    const resizeObs = makeFakeResizeObserver()
    restoreHooks.push(resizeObs.restore)

    return Effect.gen(function* () {
      const engine = yield* EditorEngineService
      const scrollHost = document.createElement("div")
      scrollHost.id = "workspace-scroll"
      const container = document.createElement("div")
      scrollHost.appendChild(container)

      yield* engine.attach(container, makeTextDoc("Selected"), "page-geo")
      const record = ctx.harness.latest()

      const selectedState = record.view.state.apply(
        record.view.state.tr.setSelection(TextSelection.create(record.view.state.doc, 1, 9)),
      )

      record.view.updateState(selectedState)

      const events = yield* collectUntilSentinel(engine, () =>
        Effect.sync(() => {
          scrollHost.dispatchEvent(new Event("focusin"))
          resizeObs.trigger()
          scrollHost.dispatchEvent(new Event("scroll"))
        }),
      )

      const selectionEvents = events.filter(EditorEvent.guards.SelectionChanged)

      expect(selectionEvents.length).toBe(3)
      expect(record.coordsCalls.some((call) => call.pos === 9 && call.side === -1)).toBe(true)
    }).pipe(Effect.scoped, Effect.provide(ctx.layer))
  })

  it.effect("clears pointerSelecting on window blur and dragend to restore selection bubble", () => {
    const ctx = setupBrowserHarness()

    return Effect.gen(function* () {
      const engine = yield* EditorEngineService
      const host = document.createElement("div")
      const container = document.createElement("div")
      host.appendChild(container)

      yield* engine.attach(container, makeTextDoc("Selected"), "page-drag")
      const record = ctx.harness.latest()

      const selectedState = record.view.state.apply(
        record.view.state.tr.setSelection(TextSelection.create(record.view.state.doc, 1, 9)),
      )

      record.view.updateState(selectedState)

      const events = yield* collectUntilSentinel(engine, () =>
        Effect.sync(() => {
          host.dispatchEvent(new Event("focusin"))

          record.dom.dispatchEvent(Object.assign(new Event("pointerdown"), { button: 0 }))
          window.dispatchEvent(new Event("blur"))

          record.dom.dispatchEvent(Object.assign(new Event("pointerdown"), { button: 0 }))
          window.dispatchEvent(new Event("dragend"))
        }),
      )

      const bubbles = events
        .filter(EditorEvent.guards.SelectionChanged)
        .map((ev) => ev.bubble !== null)

      expect(bubbles).toEqual([true, true, true])
    }).pipe(Effect.scoped, Effect.provide(ctx.layer))
  })
})
