import { afterEach, describe, expect, it } from "@effect/vitest"
import { EditorState } from "prosemirror-state"
import { BLOCK_DRAG_MIME } from "./contract.ts"
import { attachBlockDragDrop } from "./drag-drop.ts"
import { proseMirrorSchema } from "./schema.ts"

class FakeClassList {
  private readonly tokens = new Set<string>()

  add(token: string) {
    this.tokens.add(token)
  }

  remove(token: string) {
    this.tokens.delete(token)
  }

  contains(token: string) {
    return this.tokens.has(token)
  }
}

class FakeElement extends EventTarget {
  readonly style: Record<string, string> = {}
  readonly attributes = new Map<string, string>()
  readonly appended: Array<HTMLElement> = []
  readonly children: Array<FakeElement> = []
  readonly classList = new FakeClassList()
  className = ""
  removed = false
  private rectTop = 0
  private rectBottom = 40

  setBounds(top: number, bottom: number) {
    this.rectTop = top
    this.rectBottom = bottom
  }

  getBoundingClientRect() {
    return {
      top: this.rectTop,
      bottom: this.rectBottom,
      left: 0,
      right: 600,
      width: 600,
      height: this.rectBottom - this.rectTop,
    }
  }

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value)
  }

  appendChild(node: HTMLElement) {
    this.appended.push(node)
  }

  addChild(child: FakeElement) {
    this.children.push(child)
  }

  contains(target: EventTarget | null): boolean {
    if (target === this) return true

    return this.children.some((child) => child.contains(target))
  }

  remove() {
    this.removed = true
  }
}

let activeRestore: (() => void) | null = null

afterEach(() => {
  if (activeRestore) {
    activeRestore()
    activeRestore = null
  }
})

function setupDragDropHarness(editable = true) {
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document")
  const prevHtmlElement = Object.getOwnPropertyDescriptor(globalThis, "HTMLElement")
  const prevNode = Object.getOwnPropertyDescriptor(globalThis, "Node")

  const container = new FakeElement()
  container.setBounds(100, 300)

  const viewDom = new FakeElement()
  const firstChild = new FakeElement()
  firstChild.setBounds(100, 140)
  const secondChild = new FakeElement()
  secondChild.setBounds(140, 200)
  viewDom.addChild(firstChild)
  viewDom.addChild(secondChild)

  const docNode = proseMirrorSchema.node("doc", null, [
    proseMirrorSchema.node("paragraph", null, [proseMirrorSchema.text("First")]),
    proseMirrorSchema.node("paragraph", null, [proseMirrorSchema.text("Second")]),
  ])

  let currentState = EditorState.create({ schema: proseMirrorSchema, doc: docNode })
  const reorderedStates: Array<EditorState> = []

  const guide = new FakeElement()

  Object.defineProperty(globalThis, "HTMLElement", {
    value: FakeElement,
    configurable: true,
    writable: true,
  })
  Object.defineProperty(globalThis, "Node", {
    value: FakeElement,
    configurable: true,
    writable: true,
  })
  Object.defineProperty(globalThis, "document", {
    value: { createElement: () => guide },
    configurable: true,
    writable: true,
  })

  activeRestore = () => {
    const entries = [
      ["document", prevDoc],
      ["HTMLElement", prevHtmlElement],
      ["Node", prevNode],
    ] as const

    for (const [key, desc] of entries) {
      if (desc) Object.defineProperty(globalThis, key, desc)
      else Reflect.deleteProperty(globalThis, key)
    }
  }

  const fakeView = {
    dom: viewDom,
    get state() {
      return currentState
    },
    updateState: (next: EditorState) => {
      currentState = next
    },
  }

  const dispose = attachBlockDragDrop({
    container,
    view: fakeView,
    isEditable: () => editable,
    onReordered: (next) => {
      reorderedStates.push(next)
    },
  })

  return {
    container,
    firstChild,
    guide,
    reorderedStates,
    currentState: () => currentState,
    dispose,
  }
}

function makeDragEvent(
  type: "dragover" | "dragleave" | "drop",
  options?: {
    readonly clientY?: number
    readonly mimeValue?: string
    readonly includeMimeType?: boolean
    readonly relatedTarget?: EventTarget | null
  },
) {
  const event = new Event(type, { cancelable: true })
  const hasMime = options?.includeMimeType ?? options?.mimeValue !== undefined

  const dataTransfer = {
    types: hasMime ? [BLOCK_DRAG_MIME] : [],
    dropEffect: "none",
    getData: (mime: string) => (mime === BLOCK_DRAG_MIME ? (options?.mimeValue ?? "") : ""),
  }

  Object.assign(event, {
    clientY: options?.clientY ?? 0,
    dataTransfer,
    relatedTarget: options?.relatedTarget ?? null,
  })

  return event
}

describe("attachBlockDragDrop", () => {
  it("positions the drop guide on dragover and hides it when dragleave exits container", () => {
    const harness = setupDragDropHarness(true)
    const dragOverEvent = makeDragEvent("dragover", { clientY: 110, includeMimeType: true })

    harness.container.dispatchEvent(dragOverEvent)
    expect(harness.guide.classList.contains("hidden")).toBe(false)
    expect(harness.guide.style.top).toBe("-1px")

    harness.container.dispatchEvent(makeDragEvent("dragleave", { relatedTarget: null }))
    expect(harness.guide.classList.contains("hidden")).toBe(true)
  })

  it("reorders top-level blocks on drop and notifies onReordered", () => {
    const harness = setupDragDropHarness(true)
    const dropEvent = makeDragEvent("drop", { clientY: 190, mimeValue: "0" })

    harness.container.dispatchEvent(dropEvent)

    expect(harness.reorderedStates.length).toBe(1)
    expect(harness.currentState().doc.child(0).textContent).toBe("Second")
    expect(harness.currentState().doc.child(1).textContent).toBe("First")
  })

  it("ignores drops when read-only and removes the drop guide on dispose", () => {
    const harness = setupDragDropHarness(false)

    harness.container.dispatchEvent(makeDragEvent("drop", { clientY: 190, mimeValue: "0" }))
    expect(harness.reorderedStates.length).toBe(0)

    harness.dispose()
    expect(harness.guide.removed).toBe(true)
  })
})
