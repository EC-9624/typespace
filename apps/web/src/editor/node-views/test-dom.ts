import { EditorState } from "prosemirror-state"
import { type InteractiveNodeViewHost } from "./shared.ts"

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

export class FakeDomElement extends EventTarget {
  readonly tagName: string
  readonly style: Record<string, string> = {}
  readonly attributes = new Map<string, string>()
  readonly childNodes: Array<FakeDomElement> = []
  readonly classList = new FakeClassList()
  readonly clientWidth = 680
  className = ""
  textContent = ""
  contentEditable = "true"
  value = ""
  type = ""
  accept = ""
  placeholder = ""
  src = ""
  alt = ""
  draggable = true
  disabled = false
  files: FileList | null = null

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

  removeAttribute(name: string) {
    this.attributes.delete(name)
  }

  appendChild(child: FakeDomElement) {
    this.childNodes.push(child)

    return child
  }

  replaceChildren(...children: Array<FakeDomElement>) {
    this.childNodes.length = 0
    this.childNodes.push(...children)
  }

  focus() {}

  blur() {}

  contains(target: EventTarget | null): boolean {
    if (target === this) return true

    return this.childNodes.some((child) => child.contains(target))
  }
}

export function findDescendant(
  root: FakeDomElement,
  predicate: (el: FakeDomElement) => boolean,
): FakeDomElement | null {
  if (predicate(root)) return root

  const found = root.childNodes.map((child) => findDescendant(child, predicate)).find(Boolean)

  return found ?? null
}

export function installFakeDom() {
  const prevDocDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document")
  const prevWinDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window")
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

  Object.defineProperty(globalThis, "window", {
    value: new EventTarget(),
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
      restoreGlobalProperty("document", prevDocDescriptor)
      restoreGlobalProperty("window", prevWinDescriptor)
    },
  }
}

export function makeFakeHost(viewDom: FakeDomElement, docState: EditorState) {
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

function restoreGlobalProperty(key: string, descriptor: PropertyDescriptor | undefined): void {
  if (descriptor) {
    Object.defineProperty(globalThis, key, descriptor)

    return
  }

  Reflect.deleteProperty(globalThis, key)
}
