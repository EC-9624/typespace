import { Effect, Exit, FiberSet, Layer, Option, Predicate, PubSub, Ref, Scope } from "effect"

import { type Attrs } from "prosemirror-model"

import { EditorState, TextSelection, type Transaction } from "prosemirror-state"

import { type DirectEditorProps, EditorView } from "prosemirror-view"

import { TypespaceDoc } from "../../shared/domain/document.ts"

import { isSafeImageUrl, isSafeLinkHref } from "../../shared/domain/url.ts"

import { ClientMediaService } from "../services/media-client.ts"

import { type ActiveTopLevelBlockInfo } from "./commands/block-commands.ts"

import { EditorAction, EditorEngineService, EditorError, EditorEvent } from "./contract.ts"

import { attachBlockDragDrop } from "./drag-drop.ts"

import {
  type BlockPoint,
  type OverlayPoint,
  applyPureStateAction,
  buildSelectionEvent,
  createEditorEngine,
  createStateFromDoc,
} from "./engine-core.ts"

import { createChecklistNodeView } from "./node-views/checklist-view.ts"

import { createImageNodeView } from "./node-views/image-view.ts"

import {
  type NodeViewClients,
  isImeComposingKey,
  uploadImageWithPreview,
  validateImageFile,
} from "./node-views/shared.ts"

const STICKY_HEADER_CLEARANCE_PX = 56
const BUBBLE_HALF_WIDTH_PX = 112
const BUBBLE_HEIGHT_PX = 48
const LINK_PILL_HALF_WIDTH_PX = 128
const LINK_PILL_HEIGHT_PX = 52
const SLASH_MENU_WIDTH_PX = 256
const SLASH_MENU_HEIGHT_PX = 328
const BLOCK_HOVER_EDGE_MARGIN_PX = 12

export interface BrowserEditorView {
  readonly state: EditorState
  readonly dom: HTMLElement
  readonly isDestroyed: boolean
  updateState(state: EditorState): void
  focus(): void
  destroy(): void
  endOfTextblock(dir: "up" | "down" | "left" | "right" | "forward" | "backward"): boolean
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
  dispatch(tr: Transaction): void
}

export interface BrowserEditorViewProps {
  readonly state: EditorState
  readonly nodeViews: NonNullable<DirectEditorProps["nodeViews"]>
  readonly dispatchTransaction: (tr: Transaction) => void
  readonly handleKeyDown: (view: BrowserEditorView, event: KeyboardEvent) => boolean
  readonly handlePaste: (view: BrowserEditorView, event: ClipboardEvent) => boolean
}

export type BrowserEditorViewFactory = (
  container: HTMLElement,
  props: BrowserEditorViewProps,
) => BrowserEditorView

interface BrowserOverlayFlags {
  hoveredBlockIndex: number | null
  pointerSelecting: boolean
  editorFocused: boolean
}

interface MountedBrowserEditor {
  view: BrowserEditorView | null
  container: HTMLElement | null
  docGen: number
  pasteAbort: AbortController | null
}

interface ViewBox {
  current: BrowserEditorView | null
}

interface RafState {
  id: number | null
}

function defaultCreateView(
  container: HTMLElement,
  props: BrowserEditorViewProps,
): BrowserEditorView {
  return new EditorView(container, props)
}

export function createEditorEngineBrowserLayer(
  createView: BrowserEditorViewFactory = defaultCreateView,
) {
  return Layer.effect(
    EditorEngineService,
    Effect.gen(function* () {
      const mediaClient = yield* ClientMediaService
      const runPromise = yield* FiberSet.makeRuntimePromise<never>()

      const nodeViewClients: NodeViewClients = {
        uploadImage: (file) =>
          runPromise(mediaClient.uploadImage(file).pipe(Effect.map(Option.getOrNull))),
      }

      const mounted: MountedBrowserEditor = {
        view: null,
        container: null,
        docGen: 0,
        pasteAbort: null,
      }

      const overlayState: BrowserOverlayFlags = {
        hoveredBlockIndex: null,
        pointerSelecting: false,
        editorFocused: false,
      }

      return yield* createEditorEngine({
        spanPrefix: "EditorEngine.Browser",
        getState: (fallback) => (mounted.view ? mounted.view.state : fallback),
        buildSelection: (_state, docId) =>
          mounted.view && mounted.container
            ? buildBrowserSelectionEvent(mounted.view, mounted.container, overlayState, docId)
            : null,
        onActionApplied: (next, action) => {
          if (EditorAction.guards.LoadDoc(action)) {
            cancelPendingPaste(mounted)
            overlayState.pointerSelecting = false
          }

          if (mounted.view) {
            applyViewState(mounted.view, next)

            if (!EditorAction.guards.LoadDoc(action) && shouldFocusAfterAction(action, next)) {
              overlayState.editorFocused = true
              mounted.view.focus()
            }
          }

          overlayState.hoveredBlockIndex = null
        },
        attach: (core) =>
          Effect.fn("EditorEngine.Browser.attach")(function* (
            container: HTMLElement,
            docToLoad: TypespaceDoc,
            docId?: string,
          ) {
            const startState = yield* createStateFromDoc(docToLoad)

            const mountScope = yield* Effect.acquireRelease(
              Scope.make(),
              (scope) => Scope.close(scope, Exit.void),
            )

            // Acquire view, drag-drop, and DOM listeners inside a child scope so any setup
            // failure immediately tears down already-acquired resources without leaking `view`.
            yield* Effect.gen(function* () {
              const runAttached = yield* FiberSet.makeRuntime<never>()

              const forkSafe = <A, E>(effect: Effect.Effect<A, E>) =>
                runAttached(
                  effect.pipe(
                    Effect.tapError((cause) =>
                      Effect.logError("EditorEngine.Browser background effect failed", cause),
                    ),
                    Effect.ignore,
                  ),
                )

              const hoverRoot = container.parentElement ?? container

              const isFocusedInsideRoot = () =>
                typeof document !== "undefined" &&
                document.activeElement instanceof globalThis.Node &&
                hoverRoot.contains(document.activeElement)

              const commitViewState = (
                view: BrowserEditorView,
                next: EditorState,
                docChanged: boolean,
              ) => {
                applyViewState(view, next)
                forkSafe(core.publishState(next, docChanged))
              }

              const publishSelection = (view: BrowserEditorView) => {
                forkSafe(
                  Effect.gen(function* () {
                    const currentDocId = yield* Ref.get(core.docIdRef)

                    yield* PubSub.publish(
                      core.pubsub,
                      buildBrowserSelectionEvent(view, container, overlayState, currentDocId),
                    )
                  }),
                )
              }

              const viewBox: ViewBox = { current: null }

              const view = yield* Effect.acquireRelease(
                Effect.try({
                  try: () => {
                    const editorView = createView(container, {
                      state: startState,
                      nodeViews: {
                        checklist_item: (node, pmView, getPos) =>
                          createChecklistNodeView(node, pmView, getPos),
                        image_block: (node, pmView, getPos) =>
                          createImageNodeView(node, pmView, getPos, nodeViewClients),
                      },
                      dispatchTransaction(tr) {
                        const activeView = viewBox.current

                        if (!activeView || activeView.isDestroyed) return

                        const nextState = activeView.state.apply(tr)

                        if (tr.selectionSet || tr.docChanged) {
                          overlayState.hoveredBlockIndex = null

                          if (isFocusedInsideRoot()) {
                            overlayState.editorFocused = true
                          }
                        }

                        commitViewState(activeView, nextState, tr.docChanged)
                      },
                      handleKeyDown(editorView, event) {
                        return handleBrowserKeyDown(editorView, event, () => {
                          forkSafe(
                            PubSub.publish(core.pubsub, EditorEvent.cases.FocusTitleRequested.make({})),
                          )
                        })
                      },
                      handlePaste(editorView, event) {
                        return handleBrowserPaste({
                          view: editorView,
                          event,
                          mounted,
                          clients: nodeViewClients,
                          onCommit: (next) => {
                            commitViewState(editorView, next, true)
                          },
                        })
                      },
                    })

                    viewBox.current = editorView
                    syncEmptyDocAttr(editorView)

                    return editorView
                  },
                  catch: (cause) =>
                    new EditorError({ operation: "EditorEngine.Browser.attach", cause }),
                }),
                (editorView) =>
                  Effect.sync(() => {
                    if (mounted.view === editorView) {
                      cancelPendingPaste(mounted)
                      mounted.view = null
                      mounted.container = null
                    }

                    editorView.destroy()
                  }),
              )

              yield* Effect.acquireRelease(
                Effect.try({
                  try: () =>
                    attachBlockDragDrop({
                      container,
                      view,
                      onReordered: (next) => {
                        overlayState.hoveredBlockIndex = null
                        commitViewState(view, next, true)
                      },
                    }),
                  catch: (cause) =>
                    new EditorError({ operation: "EditorEngine.Browser.attachDragDrop", cause }),
                }),
                (cleanupDragDrop) => Effect.sync(cleanupDragDrop),
              )

              yield* Effect.acquireRelease(
                Effect.sync(() =>
                  attachBrowserDomListeners({
                    view,
                    container,
                    hoverRoot,
                    overlayState,
                    isFocusedInsideRoot,
                    publishSelection,
                  }),
                ),
                (cleanupListeners) => Effect.sync(cleanupListeners),
              )

              yield* Ref.set(core.stateRef, startState)
              yield* Ref.set(core.docIdRef, docId)
              cancelPendingPaste(mounted)
              mounted.view = view
              mounted.container = container
              overlayState.hoveredBlockIndex = null
              overlayState.pointerSelecting = false
              overlayState.editorFocused = isFocusedInsideRoot()
            }).pipe(
              Scope.provide(mountScope),
              Effect.onError(() => Scope.close(mountScope, Exit.void)),
            )
          }),
      })
    }),
  )
}

export const editorEngineBrowserLayer = createEditorEngineBrowserLayer()

function cancelPendingPaste(mounted: MountedBrowserEditor): void {
  mounted.docGen += 1
  mounted.pasteAbort?.abort()
  mounted.pasteAbort = null
}

function applyViewState(view: BrowserEditorView, next: EditorState): void {
  view.updateState(next)
  syncEmptyDocAttr(view)
}

function handleBrowserKeyDown(
  view: BrowserEditorView,
  event: KeyboardEvent,
  onFocusTitle: () => void,
): boolean {
  if (event.defaultPrevented) return false

  if (
    event.key !== "ArrowUp" ||
    event.shiftKey ||
    event.altKey ||
    event.metaKey ||
    event.ctrlKey ||
    isImeComposingKey(event)
  ) {
    return false
  }

  if (
    !view.state.selection.empty ||
    !(view.state.selection instanceof TextSelection) ||
    view.state.selection.$from.depth < 1 ||
    view.state.selection.$from.index(0) !== 0
  ) {
    return false
  }

  if (!view.endOfTextblock("up")) return false

  event.preventDefault()
  onFocusTitle()

  return true
}

function handleBrowserPaste(args: {
  readonly view: BrowserEditorView
  readonly event: ClipboardEvent
  readonly mounted: MountedBrowserEditor
  readonly clients: NodeViewClients
  readonly onCommit: (next: EditorState) => void
}): boolean {
  const files = args.event.clipboardData?.files

  if (!files || files.length === 0) return false

  const imageFile = Array.from(files).find((file) => validateImageFile(file) === null)

  if (!imageFile) return false

  args.event.preventDefault()

  if (args.mounted.pasteAbort === null) {
    args.mounted.pasteAbort = new AbortController()
  }

  const pasteSignal = args.mounted.pasteAbort.signal
  const expectedGen = args.mounted.docGen

  const isStillCurrent = () =>
    !args.view.isDestroyed &&
    !pasteSignal.aborted &&
    args.mounted.docGen === expectedGen &&
    args.mounted.view === args.view

  void uploadImageWithPreview(imageFile, args.clients, {
    signal: pasteSignal,
    isStillCurrent,
    onPreview: (dataUrl) => {
      if (!isStillCurrent()) return

      const inserted = applyPureStateAction(
        args.view.state,
        EditorAction.cases.InsertBlock.make({
          kind: "image_block",
          src: dataUrl,
        }),
      )

      if (inserted === null) return

      args.onCommit(inserted)
    },
    onUploaded: (publicUrl, dataUrl) => {
      if (!isStillCurrent() || !isSafeImageUrl(publicUrl)) return

      const latest = replaceImageSrc(args.view.state, dataUrl, publicUrl.trim())

      if (latest === null) return

      args.onCommit(latest)
    },
  })

  return true
}

function attachBrowserDomListeners(args: {
  readonly view: BrowserEditorView
  readonly container: HTMLElement
  readonly hoverRoot: HTMLElement
  readonly overlayState: BrowserOverlayFlags
  readonly isFocusedInsideRoot: () => boolean
  readonly publishSelection: (view: BrowserEditorView) => void
}): () => void {
  const rafState: RafState = { id: null }

  const scheduleOverlayRepublish = () => {
    if (
      args.view.isDestroyed ||
      (!args.overlayState.editorFocused && args.overlayState.hoveredBlockIndex === null)
    ) {
      return
    }

    if (rafState.id !== null) return

    if (typeof requestAnimationFrame === "undefined") {
      args.publishSelection(args.view)

      return
    }

    rafState.id = requestAnimationFrame(() => {
      rafState.id = null

      if (args.view.isDestroyed) return

      args.publishSelection(args.view)
    })
  }

  const onPointerMove = (event: PointerEvent) => {
    const blockIndex = resolveHoveredBlockIndex(args.view, event)

    if (blockIndex === args.overlayState.hoveredBlockIndex) return

    args.overlayState.hoveredBlockIndex = blockIndex
    args.publishSelection(args.view)
  }

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return

    args.overlayState.pointerSelecting = true
  }

  const onPointerRelease = () => {
    if (!args.overlayState.pointerSelecting) return

    args.overlayState.pointerSelecting = false

    if (args.isFocusedInsideRoot()) {
      args.overlayState.editorFocused = true
    }

    args.publishSelection(args.view)
  }

  const onFocusIn = () => {
    if (args.overlayState.editorFocused) return

    args.overlayState.editorFocused = true
    args.publishSelection(args.view)
  }

  const onFocusOut = (event: FocusEvent) => {
    if (
      event.relatedTarget instanceof globalThis.Node &&
      args.hoverRoot.contains(event.relatedTarget)
    ) {
      return
    }

    if (!args.overlayState.editorFocused) return

    args.overlayState.editorFocused = false
    args.publishSelection(args.view)
  }

  const onLinkClick = (event: MouseEvent) => {
    if (!(event.metaKey || event.ctrlKey)) return

    openLinkFromEvent(event)
  }

  const onLinkAuxClick = (event: MouseEvent) => {
    if (event.button !== 1) return

    openLinkFromEvent(event)
  }

  const onMouseLeave = (event: MouseEvent) => {
    if (
      event.relatedTarget instanceof globalThis.Node &&
      args.hoverRoot.contains(event.relatedTarget)
    ) {
      return
    }

    if (isFocusInsideBlockGutter(args.hoverRoot)) return

    if (args.overlayState.hoveredBlockIndex === null) return

    args.overlayState.hoveredBlockIndex = null
    args.publishSelection(args.view)
  }

  const listeners = new AbortController()
  const signal = listeners.signal

  args.view.dom.addEventListener("pointermove", onPointerMove, { signal })
  args.view.dom.addEventListener("pointerdown", onPointerDown, { signal })
  args.view.dom.addEventListener("click", onLinkClick, { signal })
  args.view.dom.addEventListener("auxclick", onLinkAuxClick, { signal })
  args.hoverRoot.addEventListener("mouseleave", onMouseLeave, { signal })
  args.hoverRoot.addEventListener("focusin", onFocusIn, { signal })
  args.hoverRoot.addEventListener("focusout", onFocusOut, { signal })

  if (typeof window !== "undefined") {
    window.addEventListener("pointerup", onPointerRelease, { signal })
    window.addEventListener("pointercancel", onPointerRelease, { signal })
    window.addEventListener("blur", onPointerRelease, { signal })
  }

  const scrollContainer = args.container.closest("#workspace-scroll")

  if (scrollContainer instanceof HTMLElement) {
    scrollContainer.addEventListener("scroll", scheduleOverlayRepublish, {
      passive: true,
      signal,
    })
  }

  const resizeObserver =
    typeof ResizeObserver !== "undefined" ? new ResizeObserver(scheduleOverlayRepublish) : null

  resizeObserver?.observe(args.container)

  return () => {
    listeners.abort()
    resizeObserver?.disconnect()

    if (rafState.id !== null && typeof cancelAnimationFrame !== "undefined") {
      cancelAnimationFrame(rafState.id)
      rafState.id = null
    }
  }
}

function collectTopLevelBlockElements(view: BrowserEditorView): ReadonlyArray<HTMLElement> {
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

function verticalDistanceToRect(clientY: number, rect: DOMRect): number {
  if (clientY < rect.top) return rect.top - clientY

  if (clientY > rect.bottom) return clientY - rect.bottom

  return 0
}

function resolveHoveredBlockIndex(view: BrowserEditorView, event: PointerEvent): number | null {
  const blocks = collectTopLevelBlockElements(view)

  if (blocks.length === 0) return null

  const target = event.target

  if (target instanceof globalThis.Node) {
    const directIndex = blocks.findIndex((block) => block.contains(target))

    if (directIndex >= 0) return directIndex
  }

  // When the pointer crosses CSS margin gaps between blocks inside `view.dom`, `event.target`
  // is `view.dom` itself. Snap vertically to the nearest block within the document bounds instead
  // of clearing `hoveredBlockIndex` (which would flicker the gutter handle back to block 0).
  const clientY = event.clientY

  if (!Number.isFinite(clientY)) return null

  const rects = blocks.flatMap((block, index) => {
    const rect = block.getBoundingClientRect()

    if (rect.height <= 0 && rect.bottom <= rect.top) return []

    return [{ index, rect }]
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

  const nearest = rects.reduce((best, entry) => {
    const bestDist = verticalDistanceToRect(clientY, best.rect)
    const entryDist = verticalDistanceToRect(clientY, entry.rect)

    return entryDist < bestDist ? entry : best
  }, first)

  return nearest.index
}

function isFocusInsideBlockGutter(hoverRoot: HTMLElement): boolean {
  if (typeof document === "undefined") return false

  const active = document.activeElement

  if (!(active instanceof HTMLElement)) return false

  return hoverRoot.contains(active) && active.closest("[data-block-gutter='true']") !== null
}

function shouldFocusAfterAction(action: EditorAction, next: EditorState): boolean {
  return (
    EditorAction.guards.FocusStart(action) ||
    EditorAction.guards.FocusEnd(action) ||
    ((EditorAction.guards.InsertBlock(action) || EditorAction.guards.ApplySlashItem(action)) &&
      next.selection instanceof TextSelection)
  )
}

function openLinkFromEvent(event: MouseEvent): void {
  if (!(event.target instanceof Element)) return

  const anchor = event.target.closest("a[href]")

  if (!(anchor instanceof HTMLAnchorElement)) return

  const href = anchor.getAttribute("href") ?? ""

  event.preventDefault()
  event.stopPropagation()

  if (!isSafeLinkHref(href)) return

  window.open(href, "_blank", "noopener,noreferrer")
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
  view: BrowserEditorView,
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
  view: BrowserEditorView,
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
  view: BrowserEditorView,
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

  const probePos = Math.min(block.pos + 1, view.state.doc.content.size)
  const coords = view.coordsAtPos(probePos)

  return {
    top: coords.top - containerRect.top,
    left: coords.left - containerRect.left,
  }
}

function buildBrowserSelectionEvent(
  view: BrowserEditorView,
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
          (edges) => viewport.bottom - edges.bottom < LINK_PILL_HEIGHT_PX,
        ),
      measureSlash: (slash) => measureSlashAnchor(view, containerRect, viewport, safeTop, slash.from),
      measureBlock: (block) => computeBlockCoords(view, containerRect, block),
    },
    docId,
  )
}

function syncEmptyDocAttr(view: BrowserEditorView): void {
  const doc = view.state.doc

  const isEmpty =
    doc.childCount === 1 &&
    doc.child(0).type.name === "paragraph" &&
    doc.child(0).content.size === 0

  if (isEmpty) {
    view.dom.setAttribute("data-empty", "true")

    return
  }

  view.dom.removeAttribute("data-empty")
}

function isCoarsePointer(): boolean {
  return (
    typeof window !== "undefined" &&
    Predicate.isFunction(window.matchMedia) &&
    window.matchMedia("(pointer: coarse)").matches
  )
}

function replaceImageSrc(state: EditorState, currentSrc: string, nextSrc: string): EditorState | null {
  const matches: Array<{ readonly pos: number; readonly attrs: Attrs }> = []

  state.doc.descendants((node, pos) => {
    if (matches.length === 0 && node.type.name === "image_block" && node.attrs.src === currentSrc) {
      matches.push({ pos, attrs: node.attrs })
    }
  })

  const found = matches[0]

  if (!found) return null

  const tr = state.tr.setNodeMarkup(found.pos, undefined, {
    ...found.attrs,
    src: nextSrc,
  })

  tr.setMeta("addToHistory", false)

  return state.apply(tr)
}
