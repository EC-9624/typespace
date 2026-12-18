import { type Command, EditorState, TextSelection } from "prosemirror-state"
import { type BlockNode, TypespaceDoc } from "../../shared/domain/document.ts"
import { type InteractiveNodeViewHost } from "./node-views/shared.ts"
import { createEditorPlugins } from "./plugins.ts"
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

export class FakeDomElement extends EventTarget {
  readonly tagName: string
  readonly namespaceURI: string | null
  readonly style: Record<string, string> = {}
  readonly attributes = new Map<string, string>()
  readonly childNodes: Array<FakeDomElement> = []
  readonly classList = new FakeClassList()
  readonly clientWidth = 680
  id = ""
  isConnected = true
  parentElement: FakeDomElement | null = null
  className = ""
  textContent = ""
  contentEditable = "true"
  value = ""
  type = ""
  accept = ""
  placeholder = ""
  title = ""
  src = ""
  alt = ""
  draggable = true
  disabled = false
  files: FileList | null = null
  removed = false
  private rectTop = 0
  private rectBottom = 40
  private rectLeft = 0
  private rectRight = 600

  constructor(tagName: string, namespaceURI: string | null = null) {
    super()
    this.tagName = tagName
    this.namespaceURI = namespaceURI
  }

  get children(): Array<FakeDomElement> {
    return this.childNodes
  }

  setBounds(top: number, bottom: number, left = 0, right = 600) {
    this.rectTop = top
    this.rectBottom = bottom
    this.rectLeft = left
    this.rectRight = right
  }

  getBoundingClientRect() {
    return {
      top: this.rectTop,
      bottom: this.rectBottom,
      left: this.rectLeft,
      right: this.rectRight,
      width: this.rectRight - this.rectLeft,
      height: this.rectBottom - this.rectTop,
    }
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

  appendChild<T extends FakeDomElement | HTMLElement>(child: T): T {
    if (child instanceof FakeDomElement) {
      child.parentElement = this
      this.childNodes.push(child)
    }

    return child
  }

  replaceChildren(...children: Array<FakeDomElement>) {
    this.childNodes.length = 0
    children.forEach((child) => {
      child.parentElement = this
    })
    this.childNodes.push(...children)
  }

  closest(selector: string): FakeDomElement | null {
    if (selector.startsWith("#") && this.id === selector.slice(1)) {
      return this
    }

    const attrMatch = /^\[([^=\]]+)=['"]([^'"]*)['"]\]$/.exec(selector)

    if (attrMatch !== null) {
      const attrName = attrMatch[1]
      const attrValue = attrMatch[2]

      if (attrName !== undefined && this.getAttribute(attrName) === attrValue) {
        return this
      }
    }

    return this.parentElement ? this.parentElement.closest(selector) : null
  }

  remove() {
    this.removed = true
  }

  focus() {}

  blur() {}

  click() {}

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

interface FakeDocument {
  activeElement: FakeDomElement | null
  readonly createElement: (tag: string) => FakeDomElement
  readonly createElementNS: (ns: string, tag: string) => FakeDomElement
}

export function installFakeDom() {
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, "document")
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, "window")
  const prevHtmlElement = Object.getOwnPropertyDescriptor(globalThis, "HTMLElement")
  const prevNode = Object.getOwnPropertyDescriptor(globalThis, "Node")
  const viewDom = new FakeDomElement("div")
  const created: Array<FakeDomElement> = []

  const fakeDoc: FakeDocument = {
    activeElement: null,
    createElement: (tag: string) => {
      const node = new FakeDomElement(tag)
      created.push(node)

      return node
    },
    createElementNS: (ns: string, tag: string) => {
      const node = new FakeDomElement(tag, ns)
      created.push(node)

      return node
    },
  }

  defineGlobal("HTMLElement", FakeDomElement)
  defineGlobal("Node", FakeDomElement)
  defineGlobal("document", fakeDoc)
  defineGlobal("window", new EventTarget())

  return {
    viewDom,
    created,
    setActiveElement: (el: HTMLElement | null) => {
      fakeDoc.activeElement = el instanceof FakeDomElement ? el : null
    },
    rootElement: () => {
      const first = created[0]

      if (!first) throw new Error("Expected at least one created DOM element")

      return first
    },
    restore: () => {
      restoreGlobalProperty("document", prevDoc)
      restoreGlobalProperty("window", prevWin)
      restoreGlobalProperty("HTMLElement", prevHtmlElement)
      restoreGlobalProperty("Node", prevNode)
    },
  }
}

export function installFakeFileReader(result: string | null | Error): () => void {
  const prev = Object.getOwnPropertyDescriptor(globalThis, "FileReader")

  class MockFileReader {
    result: string | ArrayBuffer | null = null
    error: Error | null = null
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    onabort: (() => void) | null = null

    abort() {
      this.onabort?.()
    }

    readAsDataURL() {
      if (result instanceof Error) {
        this.error = result
        this.onerror?.()

        return
      }

      this.result = result
      this.onload?.()
    }
  }

  defineGlobal("FileReader", MockFileReader)

  return () => {
    restoreGlobalProperty("FileReader", prev)
  }
}

export function installControlledFileReader() {
  const prev = Object.getOwnPropertyDescriptor(globalThis, "FileReader")

  class ControlledReader {
    result: string | ArrayBuffer | null = null
    error: Error | null = null
    onload: (() => void) | null = null
    onerror: (() => void) | null = null
    onabort: (() => void) | null = null
    aborted = false

    abort() {
      this.aborted = true
      state.abortCount += 1
      this.onabort?.()
    }

    readAsDataURL() {
      state.active = this
    }
  }

  interface ControlledReaderState {
    active: ControlledReader | null
    abortCount: number
  }

  const state: ControlledReaderState = { active: null, abortCount: 0 }

  defineGlobal("FileReader", ControlledReader)

  return {
    finish: (value: string | null) => {
      const reader = state.active

      if (!reader || reader.aborted) return

      reader.result = value
      reader.onload?.()
    },
    fail: (error: Error) => {
      const reader = state.active

      if (!reader || reader.aborted) return

      reader.error = error
      reader.onerror?.()
    },
    abortCount: () => state.abortCount,
    restore: () => {
      restoreGlobalProperty("FileReader", prev)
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

export function makeState(content: ReadonlyArray<BlockNode>): EditorState {
  const doc = TypespaceDoc.make({
    type: "doc",
    content: [...content],
  })

  return EditorState.create({
    schema: proseMirrorSchema,
    doc: proseMirrorSchema.nodeFromJSON(doc),
    plugins: [...createEditorPlugins()],
  })
}

export function selectText(state: EditorState, from: number, to = from): EditorState {
  return state.apply(state.tr.setSelection(TextSelection.create(state.doc, from, to)))
}

export function requireState(
  next: EditorState | null,
  message = "Expected command to produce a next EditorState",
): EditorState {
  return requireValue(next, message)
}

export function requireValue<A>(value: A | null, message: string): A {
  if (value === null) {
    throw new Error(message)
  }

  return value
}

export function runCommand(state: EditorState, command: Command): EditorState | null {
  const results: Array<EditorState> = []

  command(state, (tr) => {
    results.push(state.apply(tr))
  })

  return results[0] ?? null
}

export function firstTextLeaf(doc: TypespaceDoc) {
  const leaf = doc.content[0]?.content?.[0]

  if (!leaf || leaf.type !== "text") {
    throw new Error("Expected first inline leaf to be text")
  }

  return leaf
}

function defineGlobal<T>(key: string, value: T): void {
  Object.defineProperty(globalThis, key, {
    value,
    configurable: true,
    writable: true,
  })
}

function restoreGlobalProperty(key: string, descriptor: PropertyDescriptor | undefined): void {
  if (descriptor) {
    Object.defineProperty(globalThis, key, descriptor)

    return
  }

  Reflect.deleteProperty(globalThis, key)
}
