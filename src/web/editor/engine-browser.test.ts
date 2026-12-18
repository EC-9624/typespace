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
  readonly getFocusCount: () => number
  readonly isDestroyed: () => boolean
  readonly setEndOfTextblock: (value: boolean) => void
}

function createFakeBrowserViewHarness() {
  const created: Array<FakeBrowserViewRecord> = []

  const createView = (_container: HTMLElement, props: BrowserEditorViewProps): BrowserEditorView => {
    const dom = document.createElement("div")
    const stateBox = { state: props.state, destroyed: false, focusCount: 0, endOfTextblock: true }
    const coordsCalls: Array<CoordsCall> = []

    const view: BrowserEditorView = {
      get state() {
        return stateBox.state
      },
      dom,
      get isDestroyed() {
        return stateBox.destroyed
      },
      updateState(next: EditorState) {
        stateBox.state = next
      },
      focus() {
        stateBox.focusCount += 1
      },
      destroy() {
        stateBox.destroyed = true
      },
      endOfTextblock() {
        return stateBox.endOfTextblock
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
      getFocusCount: () => stateBox.focusCount,
      isDestroyed: () => stateBox.destroyed,
      setEndOfTextblock: (value) => {
        stateBox.endOfTextblock = value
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
    created,
  }
}

function makeFakeResizeObserver() {
  const prev = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver")
  const callbacks: Array<() => void> = []
  const state = { disconnected: 0 }

  class MockResizeObserver {
    private readonly cb: () => void

    constructor(cb: () => void) {
      this.cb = cb
      callbacks.push(cb)
    }

    observe() {}

    disconnect() {
      state.disconnected += 1
    }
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
    disconnectedCount: () => state.disconnected,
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
    const env = installFakeDom()
    restoreHooks.push(env.restore)
    const harness = createFakeBrowserViewHarness()

    const layer = createEditorEngineBrowserLayer(harness.createView).pipe(
      Layer.provide(localMediaClientLayer),
    )

    return Effect.gen(function* () {
      const engine = yield* EditorEngineService
      const scopeA = yield* Scope.make()
      const scopeB = yield* Scope.make()

      const emptyDoc = TypespaceDoc.make({ type: "doc", content: [{ type: "paragraph" }] })

      const secondDoc = TypespaceDoc.make({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Second mount" }] }],
      })

      yield* engine.attach(makeContainer(), emptyDoc, "doc-a").pipe(Scope.provide(scopeA))
      const firstView = harness.latest()
      const emptyAttrOnFirst = firstView.dom.getAttribute("data-empty")

      yield* engine.attach(makeContainer(), secondDoc, "doc-b").pipe(Scope.provide(scopeB))
      const secondView = harness.latest()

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
    }).pipe(Effect.provide(layer))
  })

  it.effect("handles ArrowUp via EditorProps.handleKeyDown and respects event.defaultPrevented", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)
    const harness = createFakeBrowserViewHarness()

    const layer = createEditorEngineBrowserLayer(harness.createView).pipe(
      Layer.provide(localMediaClientLayer),
    )

    return Effect.gen(function* () {
      const engine = yield* EditorEngineService

      const doc = TypespaceDoc.make({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Top line" }] }],
      })

      yield* engine.attach(makeContainer(), doc, "page-1")
      const record = harness.latest()

      const alreadyHandled = makeKeyEvent({ key: "ArrowUp", defaultPrevented: true })
      const composing = makeKeyEvent({ key: "ArrowUp", isComposing: true })
      const skippedHandled = record.props.handleKeyDown(record.view, alreadyHandled)
      const skippedComposing = record.props.handleKeyDown(record.view, composing)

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
    }).pipe(Effect.scoped, Effect.provide(layer))
  })

  it.effect("uploads pasted image through handlePaste and swaps preview src with safe publicUrl", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)
    restoreHooks.push(installFakeFileReader("data:image/png;base64,PASTE"))

    const harness = createFakeBrowserViewHarness()

    const mediaLayer = Layer.succeed(
      ClientMediaService,
      ClientMediaService.of({
        uploadImage: () => Effect.succeedSome("/media/ws-1/pasted.png"),
      }),
    )

    const layer = createEditorEngineBrowserLayer(harness.createView).pipe(Layer.provide(mediaLayer))

    return Effect.gen(function* () {
      const engine = yield* EditorEngineService

      const initialDoc = TypespaceDoc.make({ type: "doc", content: [{ type: "paragraph" }] })

      yield* engine.attach(makeContainer(), initialDoc, "page-paste")
      const record = harness.latest()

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
    }).pipe(Effect.scoped, Effect.provide(layer))
  })

  it.effect("cancels in-flight paste FileReader and upload on LoadDoc so Page A never writes into Page B", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)
    const reader = installControlledFileReader()
    restoreHooks.push(reader.restore)

    const harness = createFakeBrowserViewHarness()

    return Effect.gen(function* () {
      const uploadStarted = yield* Deferred.make<void>()
      const uploadGate = yield* Deferred.make<Option.Option<string>>()

      const mediaLayer = Layer.succeed(
        ClientMediaService,
        ClientMediaService.of({
          uploadImage: () =>
            Effect.gen(function* () {
              yield* Deferred.succeed(uploadStarted, undefined)

              return yield* Deferred.await(uploadGate)
            }),
        }),
      )

      const layer = createEditorEngineBrowserLayer(harness.createView).pipe(Layer.provide(mediaLayer))

      return yield* Effect.gen(function* () {
        const engine = yield* EditorEngineService

        const pageA = TypespaceDoc.make({
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "Page A" }] }],
        })

        const pageB = TypespaceDoc.make({
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "Page B" }] }],
        })

        yield* engine.attach(makeContainer(), pageA, "page-a")
        const record = harness.latest()

        record.props.handlePaste(
          record.view,
          makePasteEvent([new File([new Uint8Array([1])], "a.png", { type: "image/png" })]),
        )

        yield* engine.dispatch(EditorAction.cases.LoadDoc.make({ doc: pageB, docId: "page-b" }))
        const abortedDuringRead = reader.abortCount()

        reader.finish("data:image/png;base64,LATE")
        const docAfterAbort = yield* engine.currentDoc

        record.props.handlePaste(
          record.view,
          makePasteEvent([new File([new Uint8Array([2])], "b.png", { type: "image/png" })]),
        )
        reader.finish("data:image/png;base64,PAGEB")
        yield* Deferred.await(uploadStarted)

        yield* engine.dispatch(EditorAction.cases.LoadDoc.make({ doc: pageA, docId: "page-a" }))
        yield* Deferred.succeed(uploadGate, Option.some("/media/ws-1/stale-b.png"))
        yield* Effect.promise(() => Promise.resolve())

        const finalDoc = yield* engine.currentDoc

        expect(abortedDuringRead).toBe(1)
        expect(docAfterAbort).toEqual(pageB)
        expect(finalDoc).toEqual(pageA)
      }).pipe(Effect.scoped, Effect.provide(layer))
    })
  })

  it.effect("reorders blocks via drag-drop onReordered and clears hoveredBlockIndex", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)
    const harness = createFakeBrowserViewHarness()

    const layer = createEditorEngineBrowserLayer(harness.createView).pipe(
      Layer.provide(localMediaClientLayer),
    )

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
      const record = harness.latest()

      const child0 = document.createElement("p")
      setFakeBounds(child0, 100, 140)
      const child1 = document.createElement("p")
      setFakeBounds(child1, 140, 200)
      record.dom.appendChild(child0)
      record.dom.appendChild(child1)

      const moveEvent = Object.defineProperty(new Event("pointermove"), "target", { value: child1 })
      record.dom.dispatchEvent(moveEvent)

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
    }).pipe(Effect.scoped, Effect.provide(layer))
  })

  it.effect("measures range end with coordsAtPos(pos, -1), republishes on ResizeObserver/scroll, and clears pointerSelecting on window blur", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)
    const resizeObs = makeFakeResizeObserver()
    restoreHooks.push(resizeObs.restore)

    const harness = createFakeBrowserViewHarness()

    const layer = createEditorEngineBrowserLayer(harness.createView).pipe(
      Layer.provide(localMediaClientLayer),
    )

    return Effect.gen(function* () {
      const engine = yield* EditorEngineService
      const scrollHost = document.createElement("div")
      scrollHost.id = "workspace-scroll"
      const container = document.createElement("div")
      scrollHost.appendChild(container)

      const doc = TypespaceDoc.make({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "Selected" }] }],
      })

      yield* engine.attach(container, doc, "page-geo")
      const record = harness.latest()

      const selectedState = record.view.state.apply(
        record.view.state.tr.setSelection(TextSelection.create(record.view.state.doc, 1, 9)),
      )

      record.view.updateState(selectedState)

      const fiber = yield* engine.events.pipe(
        Stream.filter(EditorEvent.guards.SelectionChanged),
        Stream.take(4),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      )

      scrollHost.dispatchEvent(new Event("focusin"))

      const pointerDown = Object.assign(new Event("pointerdown"), { button: 0 })
      record.dom.dispatchEvent(pointerDown)
      window.dispatchEvent(new Event("blur"))

      resizeObs.trigger()
      scrollHost.dispatchEvent(new Event("scroll"))

      const selectionEvents = yield* Fiber.join(fiber)
      const withBubble = selectionEvents.find((ev) => ev.bubble !== null)

      expect(selectionEvents.length).toBe(4)
      expect(withBubble?.bubble).not.toBeNull()
      expect(record.coordsCalls.some((call) => call.pos === 9 && call.side === -1)).toBe(true)
    }).pipe(Effect.scoped, Effect.provide(layer))
  })

  it.effect("destroys the ProseMirror view if drag-drop setup fails during attach", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)
    const harness = createFakeBrowserViewHarness()

    const layer = createEditorEngineBrowserLayer(harness.createView).pipe(
      Layer.provide(localMediaClientLayer),
    )

    return Effect.gen(function* () {
      const engine = yield* EditorEngineService
      const brokenContainer = document.createElement("div")

      brokenContainer.appendChild = () => {
        throw new Error("DOM append failure")
      }

      const doc = TypespaceDoc.make({ type: "doc", content: [{ type: "paragraph" }] })
      const exit = yield* Effect.exit(engine.attach(brokenContainer, doc))

      expect(Exit.isFailure(exit)).toBe(true)
      expect(harness.latest().isDestroyed()).toBe(true)
    }).pipe(Effect.scoped, Effect.provide(layer))
  })

  it.effect("snaps hover across inter-block margin gaps and hides gutter below blocks when unfocused", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)
    const harness = createFakeBrowserViewHarness()

    const layer = createEditorEngineBrowserLayer(harness.createView).pipe(
      Layer.provide(localMediaClientLayer),
    )

    return Effect.gen(function* () {
      const engine = yield* EditorEngineService
      const hoverRoot = document.createElement("div")
      const container = document.createElement("div")
      hoverRoot.appendChild(container)
      setFakeBounds(container, 100, 420)

      const doc = TypespaceDoc.make({
        type: "doc",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "Top" }] },
          { type: "paragraph", content: [{ type: "text", text: "Middle" }] },
          { type: "callout", content: [{ type: "text", text: "Bottom" }] },
        ],
      })

      yield* engine.attach(container, doc, "page-hover")
      const record = harness.latest()

      const child0 = document.createElement("p")
      setFakeBounds(child0, 100, 130)
      const child1 = document.createElement("p")
      setFakeBounds(child1, 146, 176)
      const child2 = document.createElement("div")
      setFakeBounds(child2, 200, 250)
      record.dom.appendChild(child0)
      record.dom.appendChild(child1)
      record.dom.appendChild(child2)

      const fiber = yield* engine.events.pipe(
        Stream.filter(EditorEvent.guards.SelectionChanged),
        Stream.take(3),
        Stream.runCollect,
        Effect.forkChild({ startImmediately: true }),
      )

      // 1. Direct hover on block 1
      const hoverBlock1 = Object.assign(new Event("pointermove"), { clientY: 160 })
      Object.defineProperty(hoverBlock1, "target", { value: child1 })
      record.dom.dispatchEvent(hoverBlock1)

      // 2. Pointer crosses the 24px margin gap (176..200) between block 1 and block 2:
      // target is view.dom, closer to block 2 (y=194 -> dist 6 to block 2 vs dist 18 to block 1)
      const gapToBlock2 = Object.assign(new Event("pointermove"), { clientY: 194 })
      Object.defineProperty(gapToBlock2, "target", { value: record.dom })
      record.dom.dispatchEvent(gapToBlock2)

      // 3. Pointer moves well below the last block into empty 28vh canvas space while unfocused
      const belowDoc = Object.assign(new Event("pointermove"), { clientY: 320 })
      Object.defineProperty(belowDoc, "target", { value: record.dom })
      record.dom.dispatchEvent(belowDoc)

      const events = yield* Fiber.join(fiber)

      expect(events.map((ev) => ev.activeBlock?.index ?? null)).toEqual([1, 2, null])
    }).pipe(Effect.scoped, Effect.provide(layer))
  })
})
