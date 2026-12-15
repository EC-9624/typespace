import { Effect, Layer, Option, Predicate, PubSub, Ref } from "effect"

import { type Attrs } from "prosemirror-model"

import { EditorState, TextSelection } from "prosemirror-state"

import { EditorView } from "prosemirror-view"

import { TypespaceDoc } from "../../shared/domain/document.ts"

import { isSafeLinkHref } from "../../shared/domain/url.ts"

import { ClientMediaService } from "../services/media-client.ts"

import { EditorAction, EditorEngineService, EditorEvent } from "./contract.ts"

import { attachBlockDragDrop } from "./drag-drop.ts"

import {
  type BlockPoint,
  type EditorEngineCore,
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
  uploadImageWithPreview,
  validateImageFile,
} from "./node-views/shared.ts"

import { type ActiveTopLevelBlockInfo } from "./plugins.ts"

const STICKY_HEADER_CLEARANCE_PX = 56
const BUBBLE_HALF_WIDTH_PX = 112
const BUBBLE_HEIGHT_PX = 48
const LINK_PILL_HALF_WIDTH_PX = 128
const LINK_PILL_HEIGHT_PX = 52
const SLASH_MENU_WIDTH_PX = 256
const SLASH_MENU_HEIGHT_PX = 328

interface BrowserOverlayFlags {
  hoveredBlockIndex: number | null
  pointerSelecting: boolean
  editorFocused: boolean
}

interface MountedBrowserEditor {
  view: EditorView | null
  container: HTMLElement | null
}

export const editorEngineBrowserLayer = Layer.effect(
  EditorEngineService,
  Effect.gen(function* () {
    const mediaClient = yield* ClientMediaService
    const services = yield* Effect.context()
    const runFork = Effect.runForkWith(services)
    const runPromise = Effect.runPromiseWith(services)

    const nodeViewClients: NodeViewClients = {
      uploadImage: (file) =>
        runPromise(mediaClient.uploadImage(file).pipe(Effect.map(Option.getOrNull))),
    }

    const mounted: MountedBrowserEditor = {
      view: null,
      container: null,
    }

    const overlayState: BrowserOverlayFlags = {
      hoveredBlockIndex: null,
      pointerSelecting: false,
      editorFocused: false,
    }

    const applyViewState = (view: EditorView, next: EditorState) => {
      view.updateState(next)
      syncEmptyDocAttr(view)
    }

    const commitViewState = (
      core: EditorEngineCore,
      view: EditorView,
      next: EditorState,
      docChanged: boolean,
    ) => {
      applyViewState(view, next)
      runFork(core.publishState(next, docChanged))
    }

    return yield* createEditorEngine({
      spanPrefix: "EditorEngine.Browser",
      getState: (fallback) => (mounted.view ? mounted.view.state : fallback),
      buildSelection: () =>
        mounted.view && mounted.container
          ? buildBrowserSelectionEvent(mounted.view, mounted.container, overlayState)
          : null,
      onActionApplied: (next, action) => {
        if (mounted.view) {
          applyViewState(mounted.view, next)

          if (!EditorAction.guards.LoadDoc(action) && shouldFocusAfterAction(action, next)) {
            overlayState.editorFocused = true
            mounted.view.focus()
          }
        }

        overlayState.hoveredBlockIndex = null

        if (EditorAction.guards.LoadDoc(action)) {
          overlayState.pointerSelecting = false
        }
      },
      attach: (core) =>
        Effect.fn("EditorEngine.Browser.attach")(function* (
          container: HTMLElement,
          docToLoad: TypespaceDoc,
        ) {
          const startState = yield* createStateFromDoc(docToLoad)

          yield* Ref.set(core.stateRef, startState)
          overlayState.hoveredBlockIndex = null
          overlayState.pointerSelecting = false

          const publishSelection = (view: EditorView) => {
            runFork(PubSub.publish(core.pubsub, buildBrowserSelectionEvent(view, container, overlayState)))
          }

          // Scoped resource: ProseMirror view & DOM listeners are torn down automatically when the mount unmounts.
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              const hoverRoot = container.parentElement ?? container

              const isFocusedInsideRoot = () =>
                typeof document !== "undefined" &&
                document.activeElement instanceof globalThis.Node &&
                hoverRoot.contains(document.activeElement)

              overlayState.editorFocused = isFocusedInsideRoot()

              const view = new EditorView(container, {
                state: startState,
                nodeViews: {
                  checklist_item: (node, editorView, getPos) =>
                    createChecklistNodeView(node, editorView, getPos),
                  image_block: (node, editorView, getPos) =>
                    createImageNodeView(node, editorView, getPos, nodeViewClients),
                },
                dispatchTransaction(tr) {
                  const nextState = view.state.apply(tr)

                  if (tr.selectionSet || tr.docChanged) {
                    overlayState.hoveredBlockIndex = null

                    if (isFocusedInsideRoot()) {
                      overlayState.editorFocused = true
                    }
                  }

                  commitViewState(core, view, nextState, tr.docChanged)
                },
              })

              syncEmptyDocAttr(view)

              const onPointerMove = (event: PointerEvent) => {
                const target = event.target

                const index =
                  target instanceof globalThis.Node
                    ? Array.from(view.dom.children).findIndex((child) => child.contains(target))
                    : -1

                const blockIndex = index >= 0 ? index : null

                if (blockIndex === overlayState.hoveredBlockIndex) return

                overlayState.hoveredBlockIndex = blockIndex
                publishSelection(view)
              }

              const onPointerDown = (event: PointerEvent) => {
                if (event.button !== 0) return

                overlayState.pointerSelecting = true
              }

              const onPointerRelease = () => {
                if (!overlayState.pointerSelecting) return

                overlayState.pointerSelecting = false

                if (isFocusedInsideRoot()) {
                  overlayState.editorFocused = true
                }

                publishSelection(view)
              }

              const onFocusIn = () => {
                if (overlayState.editorFocused) return

                overlayState.editorFocused = true
                publishSelection(view)
              }

              const onFocusOut = (event: FocusEvent) => {
                if (
                  event.relatedTarget instanceof globalThis.Node &&
                  hoverRoot.contains(event.relatedTarget)
                ) {
                  return
                }

                if (!overlayState.editorFocused) return

                overlayState.editorFocused = false
                publishSelection(view)
              }

              const onLinkClick = (event: MouseEvent) => {
                if (!(event.metaKey || event.ctrlKey)) return

                openLinkFromEvent(event)
              }

              const onLinkAuxClick = (event: MouseEvent) => {
                if (event.button !== 1) return

                openLinkFromEvent(event)
              }

              const onEditorKeyDown = (event: KeyboardEvent) => {
                if (
                  event.key !== "ArrowUp" ||
                  event.shiftKey ||
                  event.altKey ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.isComposing
                ) {
                  return
                }

                if (
                  !view.state.selection.empty ||
                  !(view.state.selection instanceof TextSelection) ||
                  view.state.selection.$from.depth < 1 ||
                  view.state.selection.$from.index(0) !== 0
                ) {
                  return
                }

                if (!view.endOfTextblock("up")) return

                event.preventDefault()
                runFork(PubSub.publish(core.pubsub, EditorEvent.cases.FocusTitleRequested.make({})))
              }

              const onPaste = (event: ClipboardEvent) => {
                const files = event.clipboardData?.files

                if (!files || files.length === 0) return

                const imageFile = Array.from(files).find((file) => validateImageFile(file) === null)

                if (!imageFile) return

                event.preventDefault()
                event.stopPropagation()

                void uploadImageWithPreview(imageFile, nodeViewClients, {
                  onPreview: (dataUrl) => {
                    if (view.isDestroyed) return

                    const inserted = applyPureStateAction(
                      view.state,
                      EditorAction.cases.InsertBlock.make({
                        kind: "image_block",
                        src: dataUrl,
                      }),
                    )

                    if (inserted === null) return

                    commitViewState(core, view, inserted, true)
                  },
                  isStillCurrent: () => !view.isDestroyed,
                  onUploaded: (publicUrl, dataUrl) => {
                    const latest = replaceImageSrc(view.state, dataUrl, publicUrl)

                    if (latest === null) return

                    commitViewState(core, view, latest, true)
                  },
                })
              }

              const onMouseLeave = (event: MouseEvent) => {
                if (
                  event.relatedTarget instanceof globalThis.Node &&
                  hoverRoot.contains(event.relatedTarget)
                ) {
                  return
                }

                if (overlayState.hoveredBlockIndex === null) return

                overlayState.hoveredBlockIndex = null
                publishSelection(view)
              }

              const cleanupDragDrop = attachBlockDragDrop({
                container,
                view,
                onReordered: (next) => {
                  commitViewState(core, view, next, true)
                },
              })

              const listeners = new AbortController()
              const signal = listeners.signal

              view.dom.addEventListener("pointermove", onPointerMove, { signal })
              view.dom.addEventListener("pointerdown", onPointerDown, { signal })
              view.dom.addEventListener("click", onLinkClick, { signal })
              view.dom.addEventListener("auxclick", onLinkAuxClick, { signal })
              view.dom.addEventListener("keydown", onEditorKeyDown, { signal })
              view.dom.addEventListener("paste", onPaste, { signal })
              hoverRoot.addEventListener("mouseleave", onMouseLeave, { signal })
              hoverRoot.addEventListener("focusin", onFocusIn, { signal })
              hoverRoot.addEventListener("focusout", onFocusOut, { signal })
              window.addEventListener("pointerup", onPointerRelease, { signal })
              window.addEventListener("pointercancel", onPointerRelease, { signal })

              mounted.view = view
              mounted.container = container

              return { view, listeners, cleanupDragDrop }
            }),
            (resource) =>
              Effect.sync(() => {
                resource.listeners.abort()
                resource.cleanupDragDrop()
                mounted.view = null
                mounted.container = null
                resource.view.destroy()
              }),
          )
        }),
    })
  }),
)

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
  view: EditorView,
  containerRect: DOMRect,
  range: { readonly from: number; readonly to: number },
  halfWidth: number,
  prefer: "above" | "below",
  shouldFlip: (edges: { readonly top: number; readonly bottom: number }) => boolean,
): OverlayPoint {
  const maxPos = view.state.doc.content.size
  const startCoords = view.coordsAtPos(Math.min(range.from, maxPos))
  const endCoords = view.coordsAtPos(Math.min(range.to, maxPos))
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
  view: EditorView,
  containerRect: DOMRect,
  viewport: { readonly top: number; readonly bottom: number },
  safeTop: number,
  from: number,
): OverlayPoint {
  const coords = view.coordsAtPos(Math.min(from, view.state.doc.content.size))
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
  view: EditorView,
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
  view: EditorView,
  container: HTMLElement,
  flags: BrowserOverlayFlags,
): EditorEvent {
  if (view.isDestroyed || !view.dom.isConnected) {
    return EditorEvent.cases.SelectionChanged.make({
      bubble: null,
      activeLink: null,
      slash: null,
      activeBlock: null,
    })
  }

  const containerRect = container.getBoundingClientRect()
  const viewport = resolveViewportBounds(container)
  const safeTop = viewport.top + STICKY_HEADER_CLEARANCE_PX

  return buildSelectionEvent(view.state, {
    canShowSelectionOverlays: flags.editorFocused && !flags.pointerSelecting,
    canShowSlash: flags.editorFocused,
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
  })
}

function syncEmptyDocAttr(view: EditorView): void {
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
