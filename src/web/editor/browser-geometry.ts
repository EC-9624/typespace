import { Predicate } from "effect"
import { type EditorState } from "prosemirror-state"
import { type ActiveTopLevelBlockInfo } from "./commands/block-commands.ts"
import { EditorEvent } from "./contract.ts"
import { type BlockPoint, type OverlayPoint, buildSelectionEvent } from "./engine-core.ts"

const STICKY_HEADER_CLEARANCE_PX = 56
const BUBBLE_HALF_WIDTH_PX = 112
const BUBBLE_HEIGHT_PX = 48
const LINK_PILL_HALF_WIDTH_PX = 128
const LINK_PILL_HEIGHT_PX = 52
const SLASH_MENU_WIDTH_PX = 256
const SLASH_MENU_HEIGHT_PX = 328
const BLOCK_HOVER_EDGE_MARGIN_PX = 12

export interface MeasurableEditorView {
  readonly state: EditorState
  readonly dom: HTMLElement
  readonly isDestroyed: boolean
  coordsAtPos(
    pos: number,
    side?: number,
  ): {
    readonly left: number
    readonly right: number
    readonly top: number
    readonly bottom: number
  }
  nodeDOM(pos: number): globalThis.Node | null
}

export interface BrowserOverlayFlags {
  readonly hoveredBlockIndex: number | null
  readonly pointerSelecting: boolean
  readonly editorFocused: boolean
}

export function resolveHoveredBlockIndex(
  view: MeasurableEditorView,
  event: { readonly target: EventTarget | null; readonly clientY: number },
): number | null {
  const blocks = collectTopLevelBlockElements(view)

  if (blocks.length === 0) return null

  const target = event.target

  if (target instanceof globalThis.Node) {
    const directIndex = blocks.findIndex((block) => block.contains(target))

    if (directIndex >= 0) return directIndex
  }

  // When the pointer crosses CSS margin gaps between blocks inside `view.dom`, `event.target`
  // is `view.dom` itself. Snap vertically to the nearest block within document bounds instead
  // of clearing `hoveredBlockIndex` (which would flicker the gutter handle back to block 0).
  const clientY = event.clientY

  if (!Number.isFinite(clientY)) return null

  const rects = blocks.flatMap((block, index) => {
    const rect = block.getBoundingClientRect()

    if (rect.height <= 0) return []

    const dist =
      clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0

    return [{ index, rect, dist }]
  })

  const first = rects[0]
  const last = rects[rects.length - 1]

  if (first === undefined || last === undefined) return null

  if (
    clientY < first.rect.top - BLOCK_HOVER_EDGE_MARGIN_PX ||
    clientY > last.rect.bottom + BLOCK_HOVER_EDGE_MARGIN_PX
  ) {
    return null
  }

  return rects.reduce((best, entry) => (entry.dist < best.dist ? entry : best), first).index
}

export function buildBrowserSelectionEvent(
  view: MeasurableEditorView,
  container: HTMLElement,
  flags: BrowserOverlayFlags,
  docId?: string,
): EditorEvent {
  if (view.isDestroyed || !view.dom.isConnected) {
    return EditorEvent.cases.SelectionChanged.make({
      bubble: null,
      activeLink: null,
      slash: null,
      activeBlock: null,
      ...(docId !== undefined && { docId }),
    })
  }

  const containerRect = container.getBoundingClientRect()
  const viewport = resolveViewportBounds(container)
  const safeTop = viewport.top + STICKY_HEADER_CLEARANCE_PX

  return buildSelectionEvent(
    view.state,
    {
      canShowSelectionOverlays: flags.editorFocused && !flags.pointerSelecting,
      canShowSlash: flags.editorFocused,
      canShowActiveBlock: flags.editorFocused || flags.hoveredBlockIndex !== null,
      hoveredBlockIndex: flags.hoveredBlockIndex,
      measureBubble: (range) =>
        measureCenteredRangeAnchor(
          view,
          containerRect,
          range,
          BUBBLE_HALF_WIDTH_PX,
          "above",
          (edges) => isCoarsePointer() || edges.top - BUBBLE_HEIGHT_PX < safeTop,
        ),
      measureLink: (range) =>
        measureCenteredRangeAnchor(
          view,
          containerRect,
          range,
          LINK_PILL_HALF_WIDTH_PX,
          "below",
          (edges) =>
            viewport.bottom - edges.bottom < LINK_PILL_HEIGHT_PX &&
            edges.top - LINK_PILL_HEIGHT_PX >= safeTop,
        ),
      measureSlash: (slash) => measureSlashAnchor(view, containerRect, viewport, safeTop, slash.from),
      measureBlock: (block) => computeBlockCoords(view, containerRect, block),
    },
    docId,
  )
}

function collectTopLevelBlockElements(view: MeasurableEditorView): ReadonlyArray<HTMLElement> {
  const fromDoc: Array<HTMLElement> = []

  view.state.doc.forEach((_node, offset) => {
    const domNode = view.nodeDOM(offset)

    if (domNode instanceof HTMLElement) {
      fromDoc.push(domNode)
    }
  })

  if (fromDoc.length === view.state.doc.childCount && fromDoc.length > 0) {
    return fromDoc
  }

  return Array.from(view.dom.children).filter(
    (child): child is HTMLElement => child instanceof HTMLElement,
  )
}

function resolveViewportBounds(container: HTMLElement) {
  const scrollContainer = container.closest("#workspace-scroll")

  if (scrollContainer instanceof HTMLElement) {
    const rect = scrollContainer.getBoundingClientRect()

    return { top: rect.top, bottom: rect.bottom }
  }

  return {
    top: 0,
    bottom: typeof window !== "undefined" ? window.innerHeight : 800,
  }
}

function clampHorizontalCenter(rawX: number, containerWidth: number, halfWidth: number): number {
  if (containerWidth <= 0) return rawX

  const inset = Math.min(halfWidth, containerWidth / 2)

  return Math.min(containerWidth - inset, Math.max(inset, rawX))
}

function measureCenteredRangeAnchor(
  view: MeasurableEditorView,
  containerRect: DOMRect,
  range: { readonly from: number; readonly to: number },
  halfWidth: number,
  prefer: "above" | "below",
  shouldFlip: (edges: { readonly top: number; readonly bottom: number }) => boolean,
): OverlayPoint {
  const maxPos = view.state.doc.content.size
  const startCoords = view.coordsAtPos(Math.max(0, Math.min(range.from, maxPos)))
  const endCoords = view.coordsAtPos(Math.max(0, Math.min(range.to, maxPos)), -1)
  const top = Math.min(startCoords.top, endCoords.top)
  const bottom = Math.max(startCoords.bottom, endCoords.bottom)
  const rawX = (startCoords.left + endCoords.right) / 2 - containerRect.left
  const x = clampHorizontalCenter(rawX, containerRect.width, halfWidth)
  const flipped = shouldFlip({ top, bottom })
  const placement = flipped ? (prefer === "above" ? "below" : "above") : prefer
  const y = placement === "below" ? bottom - containerRect.top + 8 : top - containerRect.top - 8

  return { x, y, placement }
}

function measureSlashAnchor(
  view: MeasurableEditorView,
  containerRect: DOMRect,
  viewport: { readonly top: number; readonly bottom: number },
  safeTop: number,
  from: number,
): OverlayPoint {
  const coords = view.coordsAtPos(Math.max(0, Math.min(from, view.state.doc.content.size)))
  const rawX = coords.left - containerRect.left

  const x =
    containerRect.width > 0
      ? Math.min(Math.max(0, containerRect.width - SLASH_MENU_WIDTH_PX), Math.max(0, rawX))
      : rawX

  const spaceBelow = viewport.bottom - coords.bottom
  const spaceAbove = coords.top - safeTop
  const placeAbove = spaceBelow < SLASH_MENU_HEIGHT_PX && spaceAbove > spaceBelow
  const y = placeAbove ? coords.top - containerRect.top - 6 : coords.bottom - containerRect.top + 6

  return { x, y, placement: placeAbove ? "above" : "below" }
}

function computeBlockCoords(
  view: MeasurableEditorView,
  containerRect: DOMRect,
  block: ActiveTopLevelBlockInfo,
): BlockPoint {
  const domNode = view.nodeDOM(block.pos)

  if (domNode instanceof HTMLElement) {
    const blockRect = domNode.getBoundingClientRect()

    return {
      top: blockRect.top - containerRect.top,
      left: blockRect.left - containerRect.left,
    }
  }

  const blockNode = view.state.doc.nodeAt(block.pos)

  const probePos = blockNode?.isAtom
    ? block.pos
    : Math.min(block.pos + 1, view.state.doc.content.size)

  const coords = view.coordsAtPos(probePos)

  return {
    top: coords.top - containerRect.top,
    left: coords.left - containerRect.left,
  }
}

function isCoarsePointer(): boolean {
  return (
    typeof window !== "undefined" &&
    Predicate.isFunction(window.matchMedia) &&
    window.matchMedia("(pointer: coarse)").matches
  )
}
