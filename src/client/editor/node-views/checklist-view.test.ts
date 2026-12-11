import { afterEach, describe, expect, it } from "@effect/vitest"
import { EditorState } from "prosemirror-state"
import { DecorationSet } from "prosemirror-view"
import { proseMirrorSchema } from "../schema.ts"
import { createChecklistNodeView } from "./checklist-view.ts"
import { type InteractiveNodeViewHost } from "./shared.ts"

class FakeDomElement extends EventTarget {
  readonly tagName: string
  readonly style: Record<string, string> = {}
  readonly attributes = new Map<string, string>()
  readonly childNodes: Array<FakeDomElement> = []
  readonly clientWidth = 680
  className = ""
  textContent = ""
  contentEditable = "true"
  type = ""

  constructor(tagName: string) {
    super()
    this.tagName = tagName
  }

  setAttribute(name: string, val: string) {
    this.attributes.set(name, val)
  }

  getAttribute(name: string) {
    return this.attributes.get(name) ?? null
  }

  appendChild(child: FakeDomElement) {
    this.childNodes.push(child)

    return child
  }

  replaceChildren(...children: Array<FakeDomElement>) {
    this.childNodes.length = 0
    this.childNodes.push(...children)
  }

  contains(target: EventTarget | null): boolean {
    if (target === this) return true

    return this.childNodes.some((child) => child.contains(target))
  }
}

function findDescendant(
  root: FakeDomElement,
  predicate: (el: FakeDomElement) => boolean,
): FakeDomElement | null {
  if (predicate(root)) return root

  const found = root.childNodes.map((child) => findDescendant(child, predicate)).find(Boolean)

  return found ?? null
}

function installFakeDom() {
  const prevDocDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document")
  const viewDom = new FakeDomElement("div")
  const created: Array<FakeDomElement> = []

  const fakeDoc = {
    activeElement: null,
    createElement: (tag: string) => {
      const el = new FakeDomElement(tag)
      created.push(el)

      return el
    },
    createElementNS: (_ns: string, tag: string) => {
      const el = new FakeDomElement(tag)
      created.push(el)

      return el
    },
  }

  Object.defineProperty(globalThis, "document", {
    value: fakeDoc,
    configurable: true,
    writable: true,
  })

  return {
    viewDom,
    rootElement: () => {
      const first = created[0]

      if (!first) throw new Error("Expected at least one created DOM element")

      return first
    },
    restore: () => {
      if (prevDocDescriptor) {
        Object.defineProperty(globalThis, "document", prevDocDescriptor)
      }

      if (!prevDocDescriptor) {
        Reflect.deleteProperty(globalThis, "document")
      }
    },
  }
}

function makeFakeHost(viewDom: FakeDomElement, docState: EditorState) {
  const viewState = { state: docState }

  const host: InteractiveNodeViewHost = {
    dom: viewDom,
    get state() {
      return viewState.state
    },
    dispatch: (tr) => {
      viewState.state = viewState.state.apply(tr)
    },
  }

  return { host, getState: () => viewState.state }
}

const restoreHooks: Array<() => void> = []

afterEach(() => {
  while (restoreHooks.length > 0) {
    const fn = restoreHooks.pop()

    if (fn) fn()
  }
})

describe("createChecklistNodeView", () => {
  it("toggles checked state on click for mouse and keyboard activation", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const node = proseMirrorSchema.nodes.checklist_item!.create({ checked: false })

    const state = EditorState.create({
      schema: proseMirrorSchema,
      doc: proseMirrorSchema.nodes.doc!.create(null, [node]),
    })

    const fake = makeFakeHost(env.viewDom, state)
    const nodeView = createChecklistNodeView(node, fake.host, () => 0)
    const root = env.rootElement()
    const checkbox = findDescendant(root, (el) => el.getAttribute("role") === "checkbox")

    checkbox?.dispatchEvent(new Event("click"))

    const checkedNode = fake.getState().doc.child(0)
    expect(checkedNode.attrs.checked).toBe(true)

    nodeView.update?.(checkedNode, [], DecorationSet.empty)
    checkbox?.dispatchEvent(new Event("click"))
    expect(fake.getState().doc.child(0).attrs.checked).toBe(false)

    nodeView.destroy?.()
  })

  it("syncs visual attributes when update() receives a modified checklist_item", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const initialNode = proseMirrorSchema.nodes.checklist_item!.create({ checked: false })
    const updatedNode = proseMirrorSchema.nodes.checklist_item!.create({ checked: true })

    const state = EditorState.create({
      schema: proseMirrorSchema,
      doc: proseMirrorSchema.nodes.doc!.create(null, [initialNode]),
    })

    const fake = makeFakeHost(env.viewDom, state)
    const nodeView = createChecklistNodeView(initialNode, fake.host, () => 0)
    const root = env.rootElement()
    const checkbox = findDescendant(root, (el) => el.getAttribute("role") === "checkbox")

    const accepted = nodeView.update?.(updatedNode, [], DecorationSet.empty)

    expect(accepted).toBe(true)
    expect(root.getAttribute("data-checked")).toBe("true")
    expect(checkbox?.getAttribute("aria-checked")).toBe("true")

    nodeView.destroy?.()
  })
})
