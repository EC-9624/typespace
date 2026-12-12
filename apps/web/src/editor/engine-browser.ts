import { Effect, Layer, Option, Predicate, PubSub, Ref, Stream } from "effect"

import { type Attrs } from "prosemirror-model"

import { EditorState, TextSelection } from "prosemirror-state"

import { EditorView } from "prosemirror-view"

import { MAX_MEDIA_BYTE_SIZE } from "@typespace/shared/api/contracts"

import { TypespaceDoc } from "@typespace/shared/domain/document"

import { ClientMediaService } from "../services/media-client.ts"

import { blockKindFromNode } from "./commands/block-commands.ts"

import { isSafeLinkHref } from "./commands/mark-commands.ts"

import {
  ActiveBlockInfo,
  ActiveLinkInfo,
  EditorAction,
  EditorEngineService,
  EditorEvent,
  SelectionBubbleInfo,
  SlashPickerInfo,
  applyPureStateAction,
  createStateFromDoc,
  serializeState,
} from "./contract.ts"

import { attachBlockDragDrop } from "./drag-drop.ts"

import { createChecklistNodeView } from "./node-views/checklist-view.ts"

import { createImageNodeView } from "./node-views/image-view.ts"

import { type NodeViewClients, readFileAsDataUrl } from "./node-views/shared.ts"

import {
  type ActiveTopLevelBlockInfo,
  detectSlashQuery,
  findActiveTopLevelBlock,
  inspectActiveLink,
  inspectSelectionMarks,
} from "./plugins.ts"

const STICKY_HEADER_CLEARANCE_PX = 56
const BUBBLE_HALF_WIDTH_PX = 112
const BUBBLE_HEIGHT_PX = 48
const LINK_PILL_HALF_WIDTH_PX = 128
const LINK_PILL_HEIGHT_PX = 52
const SLASH_MENU_WIDTH_PX = 256
const SLASH_MENU_HEIGHT_PX = 328

const PASTABLE_IMAGE_MIMES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/gif",
])

interface BrowserOverlayFlags {
  readonly hoveredBlockIndex: number | null
  readonly pointerSelecting: boolean
  readonly editorFocused: boolean
}

export const editorEngineBrowserLayer = Layer.effect(
  EditorEngineService,
  Effect.gen(function* () {
    const mediaClient = yield* ClientMediaService
    const services = yield* Effect.context()
    const runSync = Effect.runSyncWith(services)
    const runFork = Effect.runForkWith(services)
    const runPromise = Effect.runPromiseWith(services)

    const nodeViewClients: NodeViewClients = {
      uploadImage: (file) =>
        runPromise(mediaClient.uploadImage(file).pipe(Effect.map(Option.getOrNull))),
    }

    const initialDoc = TypespaceDoc.make({
      type: "doc",
      content: [{ type: "paragraph" }],
    })

    const initialState = yield* createStateFromDoc(initialDoc)
    const stateRef = yield* Ref.make(initialState)
    const viewRef = yield* Ref.make<Option.Option<EditorView>>(Option.none())
    const containerRef = yield* Ref.make<Option.Option<HTMLElement>>(Option.none())
    const hoveredBlockRef = yield* Ref.make<number | null>(null)
    const pointerSelectingRef = yield* Ref.make(false)
    const editorFocusedRef = yield* Ref.make(false)
    // `pubsub` broadcasts ProseMirror transactions to `MountProseMirror` as a reactive `Stream<EditorEvent>`.
    const pubsub = yield* PubSub.unbounded<EditorEvent>()

    const readOverlayFlags = (): BrowserOverlayFlags => ({
      hoveredBlockIndex: runSync(Ref.get(hoveredBlockRef)),
      pointerSelecting: runSync(Ref.get(pointerSelectingRef)),
      editorFocused: runSync(Ref.get(editorFocusedRef)),
    })

    const publishSelection = (view: EditorView, container: HTMLElement) => {
      const event = buildBrowserSelectionEvent(view, container, readOverlayFlags())

      runFork(PubSub.publish(pubsub, event))
    }

    const publishStateAndEvents = Effect.fn("EditorEngine.Browser.publishStateAndEvents")(function* (
      next: EditorState,
      docChanged: boolean,
    ) {
      yield* Ref.set(stateRef, next)

      if (docChanged) {
        const doc = yield* serializeState(next)

        yield* PubSub.publish(
          pubsub,
          EditorEvent.cases.DocChanged.make({ doc }),
        )
      }

      const maybeView = yield* Ref.get(viewRef)
      const maybeContainer = yield* Ref.get(containerRef)

      if (Option.isSome(maybeView) && Option.isSome(maybeContainer)) {
        const flags: BrowserOverlayFlags = {
          hoveredBlockIndex: yield* Ref.get(hoveredBlockRef),
          pointerSelecting: yield* Ref.get(pointerSelectingRef),
          editorFocused: yield* Ref.get(editorFocusedRef),
        }

        yield* PubSub.publish(
          pubsub,
          buildBrowserSelectionEvent(maybeView.value, maybeContainer.value, flags),
        )
      }
    })

    const attach = Effect.fn("EditorEngine.Browser.attach")(function* (
      container: HTMLElement,
      docToLoad: TypespaceDoc,
    ) {
      const startState = yield* createStateFromDoc(docToLoad)

      yield* Ref.set(stateRef, startState)
      yield* Ref.set(containerRef, Option.some(container))
      yield* Ref.set(hoveredBlockRef, null)
      yield* Ref.set(pointerSelectingRef, false)

      // Scoped resource: ProseMirror view & DOM listeners are torn down automatically when the mount unmounts.
      yield* Effect.acquireRelease(
        Effect.gen(function* () {
          const hoverRoot = container.parentElement ?? container

          const isFocusedInsideRoot = () =>
            typeof document !== "undefined" &&
            document.activeElement instanceof globalThis.Node &&
            hoverRoot.contains(document.activeElement)

          yield* Ref.set(editorFocusedRef, isFocusedInsideRoot())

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
              view.updateState(nextState)
              syncEmptyDocAttr(view)

              if (tr.selectionSet || tr.docChanged) {
                runSync(Ref.set(hoveredBlockRef, null))

                if (isFocusedInsideRoot()) {
                  runSync(Ref.set(editorFocusedRef, true))
                }
              }

              runFork(publishStateAndEvents(nextState, tr.docChanged))
            },
          })

          syncEmptyDocAttr(view)

          const onPointerMove = (event: PointerEvent) => {
            const blockIndex = findBlockIndexFromTarget(view, event.target)
            const prevHovered = runSync(Ref.get(hoveredBlockRef))

            if (blockIndex === prevHovered) return

            runSync(Ref.set(hoveredBlockRef, blockIndex))
            publishSelection(view, container)
          }

          const onPointerDown = (event: PointerEvent) => {
            if (event.button !== 0) return

            runSync(Ref.set(pointerSelectingRef, true))
          }

          const onPointerRelease = () => {
            const wasSelecting = runSync(Ref.get(pointerSelectingRef))

            if (!wasSelecting) return

            runSync(Ref.set(pointerSelectingRef, false))

            if (isFocusedInsideRoot()) {
              runSync(Ref.set(editorFocusedRef, true))
            }

            publishSelection(view, container)
          }

          const onFocusIn = () => {
            const wasFocused = runSync(Ref.get(editorFocusedRef))

            if (wasFocused) return

            runSync(Ref.set(editorFocusedRef, true))
            publishSelection(view, container)
          }

          const onFocusOut = (event: FocusEvent) => {
            if (
              event.relatedTarget instanceof globalThis.Node &&
              hoverRoot.contains(event.relatedTarget)
            ) {
              return
            }

            const wasFocused = runSync(Ref.get(editorFocusedRef))

            if (!wasFocused) return

            runSync(Ref.set(editorFocusedRef, false))
            publishSelection(view, container)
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
            runFork(PubSub.publish(pubsub, EditorEvent.cases.FocusTitleRequested.make({})))
          }

          const onPaste = (event: ClipboardEvent) => {
            const files = event.clipboardData?.files

            if (!files || files.length === 0) return

            const imageFile = Array.from(files).find(
              (file) =>
                PASTABLE_IMAGE_MIMES.has(file.type) &&
                file.size > 0 &&
                file.size <= MAX_MEDIA_BYTE_SIZE,
            )

            if (!imageFile) return

            event.preventDefault()
            event.stopPropagation()

            void readFileAsDataUrl(imageFile)
              .then(async (dataUrl) => {
                if (view.isDestroyed) return

                const inserted = applyPureStateAction(
                  view.state,
                  EditorAction.cases.InsertBlock.make({
                    kind: "image_block",
                    src: dataUrl,
                  }),
                )

                if (inserted === null) return

                view.updateState(inserted)
                syncEmptyDocAttr(view)
                runFork(publishStateAndEvents(inserted, true))

                const publicUrl = await nodeViewClients.uploadImage(imageFile)

                if (publicUrl === null || publicUrl.length === 0 || view.isDestroyed) return

                const latest = replaceImageSrc(view.state, dataUrl, publicUrl)

                if (latest === null) return

                view.updateState(latest)
                runFork(publishStateAndEvents(latest, true))
              })
              .catch(() => undefined)
          }

          const onMouseLeave = (event: MouseEvent) => {
            if (
              event.relatedTarget instanceof globalThis.Node &&
              hoverRoot.contains(event.relatedTarget)
            ) {
              return
            }

            const prevHovered = runSync(Ref.get(hoveredBlockRef))

            if (prevHovered === null) return

            runSync(Ref.set(hoveredBlockRef, null))
            publishSelection(view, container)
          }

          const cleanupDragDrop = attachBlockDragDrop({
            container,
            view,
            isEditable: () => true,
            onReordered: (next) => {
              runFork(publishStateAndEvents(next, true))
            },
          })

          view.dom.addEventListener("pointermove", onPointerMove)
          view.dom.addEventListener("pointerdown", onPointerDown)
          view.dom.addEventListener("click", onLinkClick)
          view.dom.addEventListener("auxclick", onLinkAuxClick)
          view.dom.addEventListener("keydown", onEditorKeyDown)
          view.dom.addEventListener("paste", onPaste)
          hoverRoot.addEventListener("mouseleave", onMouseLeave)
          hoverRoot.addEventListener("focusin", onFocusIn)
          hoverRoot.addEventListener("focusout", onFocusOut)
          window.addEventListener("pointerup", onPointerRelease)
          window.addEventListener("pointercancel", onPointerRelease)

          yield* Ref.set(viewRef, Option.some(view))

          return {
            view,
            hoverRoot,
            onPointerMove,
            onPointerDown,
            onPointerRelease,
            onFocusIn,
            onFocusOut,
            onLinkClick,
            onLinkAuxClick,
            onEditorKeyDown,
            onPaste,
            onMouseLeave,
            cleanupDragDrop,
          }
        }),
        (resource) =>
          Effect.gen(function* () {
            resource.view.dom.removeEventListener("pointermove", resource.onPointerMove)
            resource.view.dom.removeEventListener("pointerdown", resource.onPointerDown)
            resource.view.dom.removeEventListener("click", resource.onLinkClick)
            resource.view.dom.removeEventListener("auxclick", resource.onLinkAuxClick)
            resource.view.dom.removeEventListener("keydown", resource.onEditorKeyDown)
            resource.view.dom.removeEventListener("paste", resource.onPaste)
            resource.hoverRoot.removeEventListener("mouseleave", resource.onMouseLeave)
            resource.hoverRoot.removeEventListener("focusin", resource.onFocusIn)
            resource.hoverRoot.removeEventListener("focusout", resource.onFocusOut)
            window.removeEventListener("pointerup", resource.onPointerRelease)
            window.removeEventListener("pointercancel", resource.onPointerRelease)
            resource.cleanupDragDrop()
            yield* Ref.set(viewRef, Option.none())
            yield* Ref.set(containerRef, Option.none())
            resource.view.destroy()
          }),
      )
    })

    const dispatch = Effect.fn("EditorEngine.Browser.dispatch")(function* (action: EditorAction) {
      const maybeView = yield* Ref.get(viewRef)
      const current = Option.isSome(maybeView) ? maybeView.value.state : yield* Ref.get(stateRef)

      if (EditorAction.guards.LoadDoc(action)) {
        const next = yield* createStateFromDoc(action.doc)

        if (Option.isSome(maybeView)) {
          maybeView.value.updateState(next)
          syncEmptyDocAttr(maybeView.value)
        }

        yield* Ref.set(hoveredBlockRef, null)
        yield* Ref.set(pointerSelectingRef, false)
        yield* publishStateAndEvents(next, false)

        return
      }

      const next = applyPureStateAction(current, action)

      if (next === null) return

      if (Option.isSome(maybeView)) {
        maybeView.value.updateState(next)
        syncEmptyDocAttr(maybeView.value)

        if (
          EditorAction.guards.FocusStart(action) ||
          EditorAction.guards.FocusEnd(action) ||
          ((EditorAction.guards.InsertBlock(action) || EditorAction.guards.ApplySlashItem(action)) &&
            next.selection instanceof TextSelection)
        ) {
          yield* Ref.set(editorFocusedRef, true)
          maybeView.value.focus()
        }
      }

      yield* Ref.set(hoveredBlockRef, null)
      yield* publishStateAndEvents(next, !next.doc.eq(current.doc))
    })

    const currentDoc = Effect.gen(function* () {
      const maybeView = yield* Ref.get(viewRef)
      const current = Option.isSome(maybeView) ? maybeView.value.state : yield* Ref.get(stateRef)

      return yield* serializeState(current)
    }).pipe(Effect.withSpan("EditorEngine.Browser.currentDoc"))

    return EditorEngineService.of({
      attach,
      dispatch,
      currentDoc,
      events: Stream.fromPubSub(pubsub),
    })
  }),
)

function openLinkFromEvent(event: MouseEvent): void {
  if (!(event.target instanceof Element)) return

  const anchor = event.target.closest("a[href]")

  if (!(anchor instanceof HTMLAnchorElement)) return

  const href = anchor.getAttribute("href") ?? ""

  if (!isSafeLinkHref(href)) return

  event.preventDefault()
  event.stopPropagation()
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

function computeBlockCoords(
  view: EditorView,
  container: HTMLElement,
  block: ActiveTopLevelBlockInfo,
) {
  const containerRect = container.getBoundingClientRect()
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

  const state = view.state
  const containerRect = container.getBoundingClientRect()
  const viewport = resolveViewportBounds(container)
  const safeTop = viewport.top + STICKY_HEADER_CLEARANCE_PX
  const marksInfo = flags.editorFocused && !flags.pointerSelecting ? inspectSelectionMarks(state, state.doc) : null
  const slashInfo = flags.editorFocused ? detectSlashQuery(state) : null

  const activeLinkRange =
    flags.editorFocused && !flags.pointerSelecting && marksInfo === null && slashInfo === null
      ? inspectActiveLink(state)
      : null

  const selectionBlock = findActiveTopLevelBlock(state)

  const resolvedBlock: ActiveTopLevelBlockInfo | null = (() => {
    if (
      flags.hoveredBlockIndex !== null &&
      flags.hoveredBlockIndex >= 0 &&
      flags.hoveredBlockIndex < state.doc.childCount
    ) {
      const children = state.doc.content.content
      const targetNode = children[flags.hoveredBlockIndex]

      if (targetNode) {
        const pos = children.slice(0, flags.hoveredBlockIndex).reduce((acc, child) => acc + child.nodeSize, 0)

        return {
          index: flags.hoveredBlockIndex,
          pos,
          nodeSize: targetNode.nodeSize,
          kind: blockKindFromNode(targetNode),
          blockCount: state.doc.childCount,
          isEmpty: targetNode.content.size === 0,
        }
      }
    }

    return selectionBlock
  })()

  const bubble =
    marksInfo !== null
      ? (() => {
          const fromPos = Math.min(marksInfo.from, state.doc.content.size)
          const toPos = Math.min(marksInfo.to, state.doc.content.size)
          const startCoords = view.coordsAtPos(fromPos)
          const endCoords = view.coordsAtPos(toPos)
          const topEdge = Math.min(startCoords.top, endCoords.top)
          const bottomEdge = Math.max(startCoords.bottom, endCoords.bottom)
          const rawX = (startCoords.left + endCoords.right) / 2 - containerRect.left
          const clampedX = clampHorizontalCenter(rawX, containerRect.width, BUBBLE_HALF_WIDTH_PX)
          const placeBelow = isCoarsePointer() || topEdge - BUBBLE_HEIGHT_PX < safeTop
          const y = placeBelow ? bottomEdge - containerRect.top + 8 : topEdge - containerRect.top - 8

          return SelectionBubbleInfo.make({
            from: marksInfo.from,
            to: marksInfo.to,
            x: clampedX,
            y,
            placement: placeBelow ? "below" : "above",
            marks: [...marksInfo.marks],
            linkHref: marksInfo.linkHref,
          })
        })()
      : null

  const activeLink =
    activeLinkRange !== null
      ? (() => {
          const fromPos = Math.min(activeLinkRange.from, state.doc.content.size)
          const toPos = Math.min(activeLinkRange.to, state.doc.content.size)
          const startCoords = view.coordsAtPos(fromPos)
          const endCoords = view.coordsAtPos(toPos)
          const rawX = (startCoords.left + endCoords.right) / 2 - containerRect.left
          const clampedX = clampHorizontalCenter(rawX, containerRect.width, LINK_PILL_HALF_WIDTH_PX)
          const placeAbove = viewport.bottom - endCoords.bottom < LINK_PILL_HEIGHT_PX

          const y = placeAbove
            ? startCoords.top - containerRect.top - 8
            : endCoords.bottom - containerRect.top + 8

          return ActiveLinkInfo.make({
            from: activeLinkRange.from,
            to: activeLinkRange.to,
            href: activeLinkRange.href,
            x: clampedX,
            y,
            placement: placeAbove ? "above" : "below",
          })
        })()
      : null

  const slash =
    slashInfo !== null
      ? (() => {
          const pos = Math.min(slashInfo.from, state.doc.content.size)
          const coords = view.coordsAtPos(pos)
          const rawX = coords.left - containerRect.left

          const clampedX =
            containerRect.width > 0
              ? Math.min(Math.max(0, containerRect.width - SLASH_MENU_WIDTH_PX), Math.max(0, rawX))
              : rawX

          const spaceBelow = viewport.bottom - coords.bottom
          const spaceAbove = coords.top - safeTop
          const placeAbove = spaceBelow < SLASH_MENU_HEIGHT_PX && spaceAbove > spaceBelow
          const y = placeAbove ? coords.top - containerRect.top - 6 : coords.bottom - containerRect.top + 6

          return SlashPickerInfo.make({
            query: slashInfo.query,
            from: slashInfo.from,
            to: slashInfo.to,
            x: clampedX,
            y,
            placement: placeAbove ? "above" : "below",
            blockIndex: slashInfo.blockIndex,
          })
        })()
      : null

  const activeBlock =
    resolvedBlock !== null
      ? (() => {
          const coords = computeBlockCoords(view, container, resolvedBlock)

          return ActiveBlockInfo.make({
            index: resolvedBlock.index,
            kind: resolvedBlock.kind,
            blockCount: resolvedBlock.blockCount,
            top: coords.top,
            left: coords.left,
            isEmpty: resolvedBlock.isEmpty,
          })
        })()
      : null

  return EditorEvent.cases.SelectionChanged.make({
    bubble,
    activeLink,
    slash,
    activeBlock,
  })
}

function findBlockIndexFromTarget(view: EditorView, target: EventTarget | null): number | null {
  if (!(target instanceof globalThis.Node)) return null

  const findDirectChild = (node: globalThis.Node | null): globalThis.Node | null => {
    if (node === null || node === view.dom) return null

    if (node.parentNode === view.dom) return node

    return findDirectChild(node.parentNode)
  }

  const directChild = findDirectChild(target)

  if (directChild === null) return null

  const children = Array.from(view.dom.children)
  const index = children.findIndex((el) => el === directChild)

  return index >= 0 ? index : null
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
