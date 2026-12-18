import { afterEach, describe, expect, it } from "@effect/vitest"
import { EditorState, NodeSelection } from "prosemirror-state"
import { type BlockNode } from "../../shared/domain/document.ts"
import {
  type MeasurableEditorView,
  buildBrowserSelectionEvent,
  resolveHoveredBlockIndex,
} from "./browser-geometry.ts"
import { EditorEvent } from "./contract.ts"
import { FakeDomElement, installFakeDom, makeState, selectText } from "./test-helpers.ts"

const restoreHooks: Array<() => void> = []

afterEach(() => {
  while (restoreHooks.length > 0) {
    const fn = restoreHooks.pop()

    if (fn) fn()
  }
})

interface CoordsRect {
  readonly left: number
  readonly right: number
  readonly top: number
  readonly bottom: number
}

interface ViewOptions {
  readonly destroyed?: boolean
  readonly connected?: boolean
  readonly state?: EditorState
  readonly coordsAtPos?: (pos: number, side?: number) => CoordsRect
  readonly nodeDOM?: (pos: number) => globalThis.Node | null
}

function setBounds(el: HTMLElement, top: number, bottom: number, left = 0, right = 600) {
  if (el instanceof FakeDomElement) {
    el.setBounds(top, bottom, left, right)
  }
}

function makePointerEvent(target: globalThis.Node, clientY: number) {
  return { target, clientY }
}

function requireSelectionEvent(event: EditorEvent) {
  if (!EditorEvent.guards.SelectionChanged(event)) {
    throw new Error("Expected SelectionChanged event")
  }

  return event
}

function installMatchMedia(matches: boolean) {
  const prev = Object.getOwnPropertyDescriptor(window, "matchMedia")

  Object.defineProperty(window, "matchMedia", {
    value: () => ({ matches }),
    configurable: true,
    writable: true,
  })

  restoreHooks.push(() => {
    if (prev) {
      Object.defineProperty(window, "matchMedia", prev)

      return
    }

    Reflect.deleteProperty(window, "matchMedia")
  })
}

function makeView(content: ReadonlyArray<BlockNode>, options: ViewOptions = {}) {
  const state = options.state ?? makeState(content)
  const dom = document.createElement("div")

  if (options.connected === false && dom instanceof FakeDomElement) {
    dom.isConnected = false
  }

  const view: MeasurableEditorView = {
    state,
    dom,
    isDestroyed: options.destroyed ?? false,
    coordsAtPos:
      options.coordsAtPos ??
      ((pos: number) => ({
        left: 20 + pos * 8,
        right: 28 + pos * 8,
        top: 160,
        bottom: 180,
      })),
    nodeDOM: options.nodeDOM ?? (() => null),
  }

  return { view, dom }
}

function makeScrollHostedContainer(scrollTop: number, scrollBottom: number, containerTop = scrollTop) {
  const scrollHost = document.createElement("div")
  scrollHost.id = "workspace-scroll"
  setBounds(scrollHost, scrollTop, scrollBottom, 0, 600)

  const container = document.createElement("div")
  setBounds(container, containerTop, scrollBottom, 100, 500)
  scrollHost.appendChild(container)

  return { scrollHost, container }
}

describe("resolveHoveredBlockIndex", () => {
  it("matches direct child targets, snaps across inter-block margin gaps, and returns null outside bounds", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const sample = makeView([
      { type: "paragraph", content: [{ type: "text", text: "One" }] },
      { type: "paragraph", content: [{ type: "text", text: "Two" }] },
    ])

    const child0 = document.createElement("p")
    setBounds(child0, 100, 130)
    const child1 = document.createElement("p")
    setBounds(child1, 150, 180)
    sample.dom.appendChild(child0)
    sample.dom.appendChild(child1)

    expect({
      direct: resolveHoveredBlockIndex(sample.view, makePointerEvent(child0, 115)),
      gapNearSecond: resolveHoveredBlockIndex(sample.view, makePointerEvent(sample.dom, 146)),
      belowDocument: resolveHoveredBlockIndex(sample.view, makePointerEvent(sample.dom, 240)),
    }).toEqual({
      direct: 0,
      gapNearSecond: 1,
      belowDocument: null,
    })
  })

  it("prefers view.nodeDOM block elements over view.dom.children when every top-level block resolves", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const state = makeState([
      { type: "paragraph", content: [{ type: "text", text: "One" }] },
      { type: "paragraph", content: [{ type: "text", text: "Two" }] },
    ])

    const block0 = document.createElement("p")
    setBounds(block0, 100, 130)
    const block1 = document.createElement("p")
    setBounds(block1, 150, 180)
    const secondOffset = state.doc.child(0).nodeSize

    const sample = makeView([], {
      state,
      nodeDOM: (pos) => (pos === 0 ? block0 : pos === secondOffset ? block1 : null),
    })

    const unrelatedDomChild = document.createElement("div")
    setBounds(unrelatedDomChild, 0, 50)
    sample.dom.appendChild(unrelatedDomChild)

    expect(resolveHoveredBlockIndex(sample.view, makePointerEvent(block1, 165))).toBe(1)
    expect(resolveHoveredBlockIndex(sample.view, makePointerEvent(sample.dom, 136))).toBe(0)
  })

  it("returns null for non-finite clientY or zero-height block rects", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const sample = makeView([{ type: "paragraph", content: [{ type: "text", text: "Hidden" }] }])
    const collapsed = document.createElement("p")
    setBounds(collapsed, 120, 120)
    sample.dom.appendChild(collapsed)

    expect(resolveHoveredBlockIndex(sample.view, makePointerEvent(sample.dom, Number.NaN))).toBeNull()
    expect(resolveHoveredBlockIndex(sample.view, makePointerEvent(sample.dom, 120))).toBeNull()
  })
})

describe("buildBrowserSelectionEvent", () => {
  it("clears all overlays when the view is destroyed or disconnected from the DOM", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const container = document.createElement("div")

    const destroyed = makeView([{ type: "paragraph", content: [{ type: "text", text: "Gone" }] }], {
      destroyed: true,
    })

    const disconnected = makeView(
      [{ type: "paragraph", content: [{ type: "text", text: "Detached" }] }],
      { connected: false },
    )

    const flags = { hoveredBlockIndex: 0, pointerSelecting: false, editorFocused: true }

    const destroyedEvent = requireSelectionEvent(
      buildBrowserSelectionEvent(destroyed.view, container, flags, "doc-gone"),
    )

    const disconnectedEvent = requireSelectionEvent(
      buildBrowserSelectionEvent(disconnected.view, container, flags, "doc-detached"),
    )

    expect({
      destroyedBlock: destroyedEvent.activeBlock,
      destroyedDocId: destroyedEvent.docId,
      disconnectedBlock: disconnectedEvent.activeBlock,
      disconnectedDocId: disconnectedEvent.docId,
    }).toEqual({
      destroyedBlock: null,
      destroyedDocId: "doc-gone",
      disconnectedBlock: null,
      disconnectedDocId: "doc-detached",
    })
  })

  it("hides activeBlock when unfocused without hover and shows it when hovered", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const container = document.createElement("div")
    const live = makeView([{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }])

    const idleEvent = requireSelectionEvent(
      buildBrowserSelectionEvent(
        live.view,
        container,
        { hoveredBlockIndex: null, pointerSelecting: false, editorFocused: false },
        "doc-idle",
      ),
    )

    const hoveredEvent = requireSelectionEvent(
      buildBrowserSelectionEvent(
        live.view,
        container,
        { hoveredBlockIndex: 0, pointerSelecting: false, editorFocused: false },
        "doc-hover",
      ),
    )

    expect(idleEvent.activeBlock).toBeNull()
    expect(hoveredEvent.activeBlock?.index).toBe(0)
  })

  it("clamps bubble horizontally within container bounds and places above when clearance allows", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const host = makeScrollHostedContainer(0, 800, 100)

    const baseState = selectText(
      makeState([{ type: "paragraph", content: [{ type: "text", text: "Selected" }] }]),
      1,
      9,
    )

    const leftEdge = makeView([], {
      state: baseState,
      coordsAtPos: () => ({ left: 105, right: 115, top: 220, bottom: 240 }),
    })

    const rightEdge = makeView([], {
      state: baseState,
      coordsAtPos: () => ({ left: 485, right: 495, top: 220, bottom: 240 }),
    })

    const flags = { hoveredBlockIndex: null, pointerSelecting: false, editorFocused: true }

    const leftEvent = requireSelectionEvent(
      buildBrowserSelectionEvent(leftEdge.view, host.container, flags, "doc-sel"),
    )

    const rightEvent = requireSelectionEvent(
      buildBrowserSelectionEvent(rightEdge.view, host.container, flags, "doc-sel"),
    )

    expect({
      leftX: leftEvent.bubble?.x,
      leftY: leftEvent.bubble?.y,
      leftPlacement: leftEvent.bubble?.placement,
      rightX: rightEvent.bubble?.x,
    }).toEqual({
      leftX: 112,
      leftY: 112,
      leftPlacement: "above",
      rightX: 288,
    })
  })

  it("flips bubble below near the sticky header or on a coarse pointer", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const host = makeScrollHostedContainer(0, 800, 0)

    const baseState = selectText(
      makeState([{ type: "paragraph", content: [{ type: "text", text: "Selected" }] }]),
      1,
      9,
    )

    const nearHeader = makeView([], {
      state: baseState,
      coordsAtPos: () => ({ left: 260, right: 320, top: 80, bottom: 100 }),
    })

    const ampleRoom = makeView([], {
      state: baseState,
      coordsAtPos: () => ({ left: 260, right: 320, top: 300, bottom: 320 }),
    })

    const flags = { hoveredBlockIndex: null, pointerSelecting: false, editorFocused: true }

    const nearHeaderEvent = requireSelectionEvent(
      buildBrowserSelectionEvent(nearHeader.view, host.container, flags),
    )

    installMatchMedia(true)

    const coarseEvent = requireSelectionEvent(
      buildBrowserSelectionEvent(ampleRoom.view, host.container, flags),
    )

    expect(nearHeaderEvent.bubble?.placement).toBe("below")
    expect(coarseEvent.bubble?.placement).toBe("below")
  })

  it("suppresses bubble and activeLink while pointerSelecting is true", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const container = document.createElement("div")

    const rangeView = makeView([], {
      state: selectText(
        makeState([{ type: "paragraph", content: [{ type: "text", text: "Selected" }] }]),
        1,
        9,
      ),
    })

    const linkView = makeView([], {
      state: selectText(
        makeState([
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "Docs",
                marks: [{ type: "link", attrs: { href: "https://typespace.dev" } }],
              },
            ],
          },
        ]),
        3,
      ),
    })

    const flags = { hoveredBlockIndex: null, pointerSelecting: true, editorFocused: true }

    const rangeEvent = requireSelectionEvent(
      buildBrowserSelectionEvent(rangeView.view, container, flags),
    )

    const linkEvent = requireSelectionEvent(
      buildBrowserSelectionEvent(linkView.view, container, flags),
    )

    expect(rangeEvent.bubble).toBeNull()
    expect(linkEvent.activeLink).toBeNull()
  })

  it("places activeLink below by default and flips above near viewport bottom only when safeTop allows", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const linkState = selectText(
      makeState([
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Docs",
              marks: [{ type: "link", attrs: { href: "https://typespace.dev" } }],
            },
          ],
        },
      ]),
      3,
    )

    const tallHost = makeScrollHostedContainer(0, 600, 0)
    const crampedHost = makeScrollHostedContainer(0, 130, 0)
    const flags = { hoveredBlockIndex: null, pointerSelecting: false, editorFocused: true }

    const midLink = makeView([], {
      state: linkState,
      coordsAtPos: () => ({ left: 220, right: 260, top: 200, bottom: 220 }),
    })

    const bottomLink = makeView([], {
      state: linkState,
      coordsAtPos: () => ({ left: 220, right: 260, top: 550, bottom: 570 }),
    })

    const crampedLink = makeView([], {
      state: linkState,
      coordsAtPos: () => ({ left: 220, right: 260, top: 90, bottom: 110 }),
    })

    const midEvent = requireSelectionEvent(
      buildBrowserSelectionEvent(midLink.view, tallHost.container, flags),
    )

    const bottomEvent = requireSelectionEvent(
      buildBrowserSelectionEvent(bottomLink.view, tallHost.container, flags),
    )

    const crampedEvent = requireSelectionEvent(
      buildBrowserSelectionEvent(crampedLink.view, crampedHost.container, flags),
    )

    expect({
      mid: midEvent.activeLink?.placement,
      bottom: bottomEvent.activeLink?.placement,
      cramped: crampedEvent.activeLink?.placement,
    }).toEqual({
      mid: "below",
      bottom: "above",
      cramped: "below",
    })
  })

  it("anchors slash menu below with horizontal clamping and flips above when bottom space is tight", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const host = makeScrollHostedContainer(0, 600, 50)

    const slashState = selectText(
      makeState([{ type: "paragraph", content: [{ type: "text", text: "Hi /call" }] }]),
      9,
    )

    const flags = { hoveredBlockIndex: null, pointerSelecting: false, editorFocused: true }

    const topSlash = makeView([], {
      state: slashState,
      coordsAtPos: () => ({ left: 450, right: 458, top: 150, bottom: 170 }),
    })

    const bottomSlash = makeView([], {
      state: slashState,
      coordsAtPos: () => ({ left: 160, right: 168, top: 520, bottom: 540 }),
    })

    const topEvent = requireSelectionEvent(
      buildBrowserSelectionEvent(topSlash.view, host.container, flags),
    )

    const bottomEvent = requireSelectionEvent(
      buildBrowserSelectionEvent(bottomSlash.view, host.container, flags),
    )

    expect({
      topX: topEvent.slash?.x,
      topY: topEvent.slash?.y,
      topPlacement: topEvent.slash?.placement,
      bottomY: bottomEvent.slash?.y,
      bottomPlacement: bottomEvent.slash?.placement,
    }).toEqual({
      topX: 144,
      topY: 126,
      topPlacement: "below",
      bottomY: 464,
      bottomPlacement: "above",
    })
  })

  it("computes activeBlock coords from nodeDOM rect when present and probes block.pos for atom fallbacks", () => {
    const env = installFakeDom()
    restoreHooks.push(env.restore)

    const container = document.createElement("div")
    setBounds(container, 100, 500, 40, 640)

    const blockEl = document.createElement("p")
    setBounds(blockEl, 180, 210, 64, 540)

    const domView = makeView([{ type: "paragraph", content: [{ type: "text", text: "Mapped" }] }], {
      nodeDOM: (pos) => (pos === 0 ? blockEl : null),
    })

    const atomBase = makeState([
      { type: "paragraph", content: [{ type: "text", text: "Intro" }] },
      { type: "horizontal_rule" },
      { type: "paragraph", content: [{ type: "text", text: "After" }] },
    ])

    const hrPos = atomBase.doc.child(0).nodeSize
    const atomState = atomBase.apply(atomBase.tr.setSelection(NodeSelection.create(atomBase.doc, hrPos)))
    const probedPositions: Array<number> = []

    const atomView = makeView([], {
      state: atomState,
      coordsAtPos: (pos) => {
        probedPositions.push(pos)

        return { left: 52, right: 60, top: 240, bottom: 250 }
      },
    })

    const flags = { hoveredBlockIndex: null, pointerSelecting: false, editorFocused: true }
    const domEvent = requireSelectionEvent(buildBrowserSelectionEvent(domView.view, container, flags))
    const atomEvent = requireSelectionEvent(buildBrowserSelectionEvent(atomView.view, container, flags))

    expect({ top: domEvent.activeBlock?.top, left: domEvent.activeBlock?.left }).toEqual({
      top: 80,
      left: 24,
    })
    expect(probedPositions).toEqual([hrPos])
    expect({ top: atomEvent.activeBlock?.top, left: atomEvent.activeBlock?.left }).toEqual({
      top: 140,
      left: 12,
    })
  })
})
