import { afterEach, describe, expect, it } from "@effect/vitest"
import { EditorState } from "prosemirror-state"
import { BLOCK_DRAG_MIME } from "./contract.ts"
import { attachBlockDragDrop } from "./drag-drop.ts"
import { FakeDomElement, installFakeDom, makeState } from "./test-helpers.ts"

const restoreHooks: Array<() => void> = []

afterEach(() => {
  while (restoreHooks.length > 0) {
    const fn = restoreHooks.pop()

    if (fn) fn()
  }
})

function setupDragDropHarness() {
  const env = installFakeDom()
  restoreHooks.push(env.restore)

  const container = new FakeDomElement("div")
  container.setBounds(100, 300)

  const firstChild = new FakeDomElement("p")
  firstChild.setBounds(100, 140)
  const secondChild = new FakeDomElement("p")
  secondChild.setBounds(140, 200)
  env.viewDom.appendChild(firstChild)
  env.viewDom.appendChild(secondChild)

  const viewState = {
    state: makeState([
      { type: "paragraph", content: [{ type: "text", text: "First" }] },
      { type: "paragraph", content: [{ type: "text", text: "Second" }] },
    ]),
  }

  const reorderedStates: Array<EditorState> = []

  const dispose = attachBlockDragDrop({
    container,
    view: {
      dom: env.viewDom,
      get state() {
        return viewState.state
      },
    },
    onReordered: (next) => {
      viewState.state = next
      reorderedStates.push(next)
    },
  })

  return {
    container,
    guide: env.rootElement(),
    reorderedStates,
    currentState: () => viewState.state,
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
    const harness = setupDragDropHarness()
    const dragOverEvent = makeDragEvent("dragover", { clientY: 110, includeMimeType: true })

    harness.container.dispatchEvent(dragOverEvent)
    expect(harness.guide.classList.contains("hidden")).toBe(false)
    expect(harness.guide.style.top).toBe("-1px")

    harness.container.dispatchEvent(makeDragEvent("dragleave", { relatedTarget: null }))
    expect(harness.guide.classList.contains("hidden")).toBe(true)
  })

  it("reorders top-level blocks on drop and notifies onReordered", () => {
    const harness = setupDragDropHarness()
    const dropEvent = makeDragEvent("drop", { clientY: 190, mimeValue: "0" })

    harness.container.dispatchEvent(dropEvent)

    expect(harness.reorderedStates.length).toBe(1)
    expect(harness.currentState().doc.child(0).textContent).toBe("Second")
    expect(harness.currentState().doc.child(1).textContent).toBe("First")
  })

  it("removes the drop guide and stops handling drops after dispose", () => {
    const harness = setupDragDropHarness()

    harness.dispose()
    harness.container.dispatchEvent(makeDragEvent("drop", { clientY: 190, mimeValue: "0" }))

    expect(harness.guide.removed).toBe(true)
    expect(harness.reorderedStates.length).toBe(0)
  })

  it("moves blocks upward on drop and ignores self-drops and whitespace MIME payloads", () => {
    const harness = setupDragDropHarness()

    harness.container.dispatchEvent(makeDragEvent("drop", { clientY: 110, mimeValue: "0" }))
    harness.container.dispatchEvent(makeDragEvent("drop", { clientY: 190, mimeValue: "   " }))
    expect(harness.reorderedStates.length).toBe(0)

    harness.container.dispatchEvent(makeDragEvent("drop", { clientY: 110, mimeValue: " 1 " }))

    expect(harness.reorderedStates.length).toBe(1)
    expect([
      harness.currentState().doc.child(0).textContent,
      harness.currentState().doc.child(1).textContent,
    ]).toEqual(["Second", "First"])
  })

  it("hides the drop guide when window dragend fires", () => {
    const harness = setupDragDropHarness()

    harness.container.dispatchEvent(makeDragEvent("dragover", { clientY: 110, includeMimeType: true }))
    expect(harness.guide.classList.contains("hidden")).toBe(false)

    window.dispatchEvent(new Event("dragend"))
    expect(harness.guide.classList.contains("hidden")).toBe(true)
  })
})
