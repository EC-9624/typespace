import { Effect, Exit, FiberSet, Layer, Option, PubSub, Ref, Scope, Semaphore, Stream } from "effect"
import { type Attrs } from "prosemirror-model"
import { EditorState, TextSelection, type Transaction } from "prosemirror-state"
import { type DirectEditorProps, EditorView } from "prosemirror-view"
import { TypespaceDoc, defaultEmptyDoc } from "../../shared/domain/document.ts"
import { isSafeLinkHref } from "../../shared/domain/url.ts"
import { ClientMediaService } from "../services/media-client.ts"
import {
  type MeasurableEditorView,
  buildBrowserSelectionEvent,
  resolveHoveredBlockIndex,
} from "./browser-geometry.ts"
import { insertBlock } from "./commands/block-commands.ts"
import { EditorAction, EditorEngineService, EditorError, EditorEvent } from "./contract.ts"
import { attachBlockDragDrop } from "./drag-drop.ts"
import { applyAction, createStateFromDoc, serializeState } from "./engine-core.ts"
import { createChecklistNodeView } from "./node-views/checklist-view.ts"
import { createImageNodeView } from "./node-views/image-view.ts"
import {
  type NodeViewClients,
  isImeComposingKey,
  uploadImageWithPreview,
  validateImageFile,
} from "./node-views/shared.ts"

export interface BrowserEditorView extends MeasurableEditorView {
  updateState(state: EditorState): void
  focus(): void
  destroy(): void
  endOfTextblock(dir: "up" | "down" | "left" | "right" | "forward" | "backward"): boolean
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

interface MutableBrowserOverlayFlags {
  hoveredBlockIndex: number | null
  pointerSelecting: boolean
  editorFocused: boolean
}

interface BrowserSession {
  readonly view: BrowserEditorView
  readonly container: HTMLElement
  readonly overlayState: MutableBrowserOverlayFlags
  docId: string | undefined
  docGen: number
  pasteAbort: AbortController | null
}

export function createEditorEngineBrowserLayer(
  createView: BrowserEditorViewFactory = (container, props) => new EditorView(container, props),
) {
  return Layer.effect(
    EditorEngineService,
    Effect.gen(function* () {
      const mediaClient = yield* ClientMediaService
      const initialState = yield* createStateFromDoc(defaultEmptyDoc())
      const fallbackStateRef = yield* Ref.make(initialState)
      const sessionRef = yield* Ref.make<BrowserSession | null>(null)
      const semaphore = yield* Semaphore.make(1)
      const pubsub = yield* Effect.acquireRelease(PubSub.unbounded<EditorEvent>(), PubSub.shutdown)

      const publishSessionUnlocked = Effect.fn("EditorEngine.Browser.publish")(function* (
        session: BrowserSession,
        serializedDoc: TypespaceDoc | null,
        docId: string | undefined = session.docId,
      ) {
        if (serializedDoc !== null) {
          yield* PubSub.publish(
            pubsub,
            EditorEvent.cases.DocChanged.make({
              doc: serializedDoc,
              ...(docId !== undefined && { docId }),
            }),
          )
        }

        yield* PubSub.publish(
          pubsub,
          buildBrowserSelectionEvent(session.view, session.container, session.overlayState, docId),
        )
      })

      const attach = Effect.fn("EditorEngine.Browser.attach")(function* (
        container: HTMLElement,
        initialDoc: TypespaceDoc,
        docId?: string,
      ) {
        yield* semaphore.withPermit(
          Effect.gen(function* () {
            const session = yield* mountBrowserSession({
              container,
              initialDoc,
              docId,
              createView,
              uploadImage: (file) => mediaClient.uploadImage(file).pipe(Effect.map(Option.getOrNull)),
              onCommit: (activeSession, next, docChanged) => {
                const committedDocId = activeSession.docId
                const committedDocGen = activeSession.docGen

                return semaphore.withPermit(
                  Effect.gen(function* () {
                    const current = yield* Ref.get(sessionRef)

                    if (
                      current !== activeSession ||
                      activeSession.view.isDestroyed ||
                      activeSession.docGen !== committedDocGen
                    ) {
                      return
                    }

                    const serializedDoc = docChanged ? yield* serializeState(next) : null

                    yield* publishSessionUnlocked(activeSession, serializedDoc, committedDocId)
                  }),
                )
              },
              onSelectionChange: (activeSession) =>
                semaphore.withPermit(
                  Effect.gen(function* () {
                    const current = yield* Ref.get(sessionRef)

                    if (current !== activeSession || activeSession.view.isDestroyed) return

                    yield* publishSessionUnlocked(activeSession, null)
                  }),
                ),
              onFocusTitle: (activeSession) =>
                semaphore.withPermit(
                  Effect.gen(function* () {
                    const current = yield* Ref.get(sessionRef)

                    if (current !== activeSession || activeSession.view.isDestroyed) return

                    yield* PubSub.publish(pubsub, EditorEvent.cases.FocusTitleRequested.make({}))
                  }),
                ),
            })

            // Register this session for the mount's Scope lifetime, snapshotting state on detach.
            yield* Effect.acquireRelease(Ref.set(sessionRef, session), () =>
              semaphore.withPermit(
                Effect.gen(function* () {
                  const current = yield* Ref.get(sessionRef)

                  if (current !== session) return

                  yield* Ref.set(fallbackStateRef, session.view.state)
                  yield* Ref.set(sessionRef, null)
                }),
              ),
            )
          }),
        )
      })

      const dispatch = Effect.fn("EditorEngine.Browser.dispatch")(function* (action: EditorAction) {
        yield* semaphore.withPermit(
          Effect.gen(function* () {
            const session = yield* Ref.get(sessionRef)

            if (session === null) {
              const current = yield* Ref.get(fallbackStateRef)
              const next = yield* applyAction(current, action)

              if (next !== null) yield* Ref.set(fallbackStateRef, next)

              return
            }

            const current = session.view.state
            const next = yield* applyAction(current, action)

            if (next === null) return

            const isLoad = EditorAction.guards.LoadDoc(action)
            const docChanged = !isLoad && !next.doc.eq(current.doc)
            const serializedDoc = docChanged ? yield* serializeState(next) : null

            if (isLoad) {
              session.docId = action.docId
              cancelPendingPaste(session)
              session.overlayState.pointerSelecting = false
            }

            session.overlayState.hoveredBlockIndex = null
            applyViewState(session.view, next)

            if (!isLoad && shouldFocusAfterAction(action, next)) {
              session.overlayState.editorFocused = true
              session.view.focus()
            }

            yield* publishSessionUnlocked(session, serializedDoc)
          }),
        )
      })

      const currentDoc = semaphore
        .withPermit(
          Effect.gen(function* () {
            const session = yield* Ref.get(sessionRef)
            const state = session ? session.view.state : yield* Ref.get(fallbackStateRef)

            return yield* serializeState(state)
          }),
        )
        .pipe(Effect.withSpan("EditorEngine.Browser.currentDoc"))

      return EditorEngineService.of({
        attach,
        dispatch,
        currentDoc,
        events: Stream.fromPubSub(pubsub),
      })
    }),
  )
}

export const editorEngineBrowserLayer = createEditorEngineBrowserLayer()

function mountBrowserSession(args: {
  readonly container: HTMLElement
  readonly initialDoc: TypespaceDoc
  readonly docId: string | undefined
  readonly createView: BrowserEditorViewFactory
  readonly uploadImage: (file: File) => Effect.Effect<string | null>
  readonly onCommit: (
    session: BrowserSession,
    next: EditorState,
    docChanged: boolean,
  ) => Effect.Effect<void, EditorError>
  readonly onSelectionChange: (session: BrowserSession) => Effect.Effect<void>
  readonly onFocusTitle: (session: BrowserSession) => Effect.Effect<void>
}): Effect.Effect<BrowserSession, EditorError, Scope.Scope> {
  return Effect.gen(function* () {
    const startState = yield* createStateFromDoc(args.initialDoc)

    // Roll back partially acquired DOM resources atomically if any setup step fails.
    const sessionScope = yield* Effect.acquireRelease(
      Scope.make(),
      (scope) => Scope.close(scope, Exit.void),
    )

    return yield* Effect.gen(function* () {
      const runBackground = yield* FiberSet.makeRuntime<never>()
      const runUploadPromise = yield* FiberSet.makeRuntimePromise<never>()
      const hoverRoot = args.container.parentElement ?? args.container

      const forkSafe = <A, E>(effect: Effect.Effect<A, E>): void => {
        runBackground(
          effect.pipe(
            Effect.tapError((cause) =>
              Effect.logError("EditorEngine.Browser background effect failed", cause),
            ),
            Effect.ignore,
          ),
        )
      }

      const nodeViewClients: NodeViewClients = {
        uploadImage: (file, signal) =>
          runUploadPromise(args.uploadImage(file), signal !== undefined ? { signal } : undefined),
      }

      const isFocusedInsideRoot = () =>
        typeof document !== "undefined" &&
        document.activeElement instanceof globalThis.Node &&
        hoverRoot.contains(document.activeElement)

      const overlayState: MutableBrowserOverlayFlags = {
        hoveredBlockIndex: null,
        pointerSelecting: false,
        editorFocused: isFocusedInsideRoot(),
      }

      const sessionBox = { current: Option.none<BrowserSession>() }

      const commit = (session: BrowserSession, next: EditorState, docChanged: boolean) => {
        applyViewState(session.view, next)
        forkSafe(args.onCommit(session, next, docChanged))
      }

      const view = yield* Effect.acquireRelease(
        Effect.try({
          try: () => {
            const editorView = args.createView(args.container, {
              state: startState,
              nodeViews: {
                checklist_item: (node, pmView, getPos) =>
                  createChecklistNodeView(node, pmView, getPos),
                image_block: (node, pmView, getPos) =>
                  createImageNodeView(node, pmView, getPos, nodeViewClients),
              },
              dispatchTransaction(tr) {
                const activeSession = Option.getOrNull(sessionBox.current)

                if (!activeSession || activeSession.view.isDestroyed) return

                const nextState = activeSession.view.state.apply(tr)

                if (tr.selectionSet || tr.docChanged) {
                  overlayState.hoveredBlockIndex = null

                  if (isFocusedInsideRoot()) {
                    overlayState.editorFocused = true
                  }
                }

                commit(activeSession, nextState, tr.docChanged)
              },
              handleKeyDown(editorView, event) {
                const activeSession = Option.getOrNull(sessionBox.current)

                if (!activeSession || activeSession.view.isDestroyed) return false

                return handleBrowserKeyDown(editorView, event, () =>
                  forkSafe(args.onFocusTitle(activeSession)),
                )
              },
              handlePaste(_editorView, event) {
                const activeSession = Option.getOrNull(sessionBox.current)

                if (!activeSession || activeSession.view.isDestroyed) return false

                return handleBrowserPaste({
                  session: activeSession,
                  event,
                  clients: nodeViewClients,
                  onCommit: (next) => {
                    commit(activeSession, next, true)
                  },
                })
              },
            })

            syncEmptyDocAttr(editorView)

            return editorView
          },
          catch: (cause) =>
            new EditorError({ operation: "EditorEngine.Browser.attach", cause }),
        }),
        (editorView) =>
          Effect.sync(() => {
            if (Option.isSome(sessionBox.current)) {
              cancelPendingPaste(sessionBox.current.value)
            }

            editorView.destroy()
          }),
      )

      const session: BrowserSession = {
        view,
        container: args.container,
        overlayState,
        docId: args.docId,
        docGen: 0,
        pasteAbort: null,
      }

      sessionBox.current = Option.some(session)

      yield* Effect.acquireRelease(
        Effect.try({
          try: () =>
            attachBlockDragDrop({
              container: args.container,
              view,
              onReordered: (next) => {
                if (session.view.isDestroyed) return

                overlayState.hoveredBlockIndex = null
                commit(session, next, true)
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
            session,
            hoverRoot,
            isFocusedInsideRoot,
            onSelectionChange: () => forkSafe(args.onSelectionChange(session)),
          }),
        ),
        (cleanupListeners) => Effect.sync(cleanupListeners),
      )

      return session
    }).pipe(
      Scope.provide(sessionScope),
      Effect.onError(() => Scope.close(sessionScope, Exit.void)),
    )
  })
}

function cancelPendingPaste(session: BrowserSession): void {
  session.docGen += 1
  session.pasteAbort?.abort()
  session.pasteAbort = null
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
  readonly session: BrowserSession
  readonly event: ClipboardEvent
  readonly clients: NodeViewClients
  readonly onCommit: (next: EditorState) => void
}): boolean {
  const files = args.event.clipboardData?.files

  if (!files || files.length === 0) return false

  const imageFile = Array.from(files).find((file) => validateImageFile(file) === null)

  if (!imageFile) return false

  args.event.preventDefault()

  if (args.session.pasteAbort === null) {
    args.session.pasteAbort = new AbortController()
  }

  const pasteSignal = args.session.pasteAbort.signal
  const expectedGen = args.session.docGen

  void uploadImageWithPreview(imageFile, args.clients, {
    signal: pasteSignal,
    isStillCurrent: () =>
      !args.session.view.isDestroyed && !pasteSignal.aborted && args.session.docGen === expectedGen,
    onPreview: (dataUrl) => {
      const inserted = insertBlock(args.session.view.state, {
        kind: "image_block",
        src: dataUrl,
      })

      if (inserted === null) return

      args.onCommit(inserted)
    },
    onUploaded: (publicUrl, dataUrl) => {
      const latest = replaceImageSrc(args.session.view.state, dataUrl, publicUrl)

      if (latest === null) return

      args.onCommit(latest)
    },
  })

  return true
}

function attachBrowserDomListeners(args: {
  readonly session: BrowserSession
  readonly hoverRoot: HTMLElement
  readonly isFocusedInsideRoot: () => boolean
  readonly onSelectionChange: () => void
}): () => void {
  const view = args.session.view
  const overlayState = args.session.overlayState

  const listenerState = {
    rafId: Option.none<number>(),
    pointerInsideRoot: false,
  }

  const scheduleOverlayRepublish = () => {
    if (
      view.isDestroyed ||
      (!overlayState.editorFocused && overlayState.hoveredBlockIndex === null)
    ) {
      return
    }

    if (Option.isSome(listenerState.rafId)) return

    if (typeof requestAnimationFrame === "undefined") {
      args.onSelectionChange()

      return
    }

    listenerState.rafId = Option.some(
      requestAnimationFrame(() => {
        listenerState.rafId = Option.none()

        if (view.isDestroyed) return

        args.onSelectionChange()
      }),
    )
  }

  const onPointerEnter = () => {
    listenerState.pointerInsideRoot = true
  }

  const onPointerMove = (event: PointerEvent) => {
    listenerState.pointerInsideRoot = true
    const blockIndex = resolveHoveredBlockIndex(view, event)

    if (blockIndex === overlayState.hoveredBlockIndex) return

    overlayState.hoveredBlockIndex = blockIndex
    args.onSelectionChange()
  }

  const onPointerDown = (event: PointerEvent) => {
    if (event.button !== 0) return

    overlayState.pointerSelecting = true
  }

  const onPointerRelease = () => {
    if (!overlayState.pointerSelecting) return

    overlayState.pointerSelecting = false

    if (args.isFocusedInsideRoot()) {
      overlayState.editorFocused = true
    }

    args.onSelectionChange()
  }

  const onFocusIn = () => {
    if (overlayState.editorFocused) return

    overlayState.editorFocused = true
    args.onSelectionChange()
  }

  const onFocusOut = (event: FocusEvent) => {
    if (
      event.relatedTarget instanceof globalThis.Node &&
      args.hoverRoot.contains(event.relatedTarget)
    ) {
      return
    }

    const focusChanged = overlayState.editorFocused
    const hoverChanged = !listenerState.pointerInsideRoot && overlayState.hoveredBlockIndex !== null

    if (!focusChanged && !hoverChanged) return

    overlayState.editorFocused = false

    if (hoverChanged) {
      overlayState.hoveredBlockIndex = null
    }

    args.onSelectionChange()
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

    listenerState.pointerInsideRoot = false

    if (isFocusInsideBlockGutter(args.hoverRoot)) return

    if (overlayState.hoveredBlockIndex === null) return

    overlayState.hoveredBlockIndex = null
    args.onSelectionChange()
  }

  const listeners = new AbortController()
  const signal = listeners.signal

  view.dom.addEventListener("pointermove", onPointerMove, { signal })
  view.dom.addEventListener("pointerdown", onPointerDown, { signal })
  view.dom.addEventListener("click", onLinkClick, { signal })
  view.dom.addEventListener("auxclick", onLinkAuxClick, { signal })
  args.hoverRoot.addEventListener("pointerenter", onPointerEnter, { signal })
  args.hoverRoot.addEventListener("mouseleave", onMouseLeave, { signal })
  args.hoverRoot.addEventListener("focusin", onFocusIn, { signal })
  args.hoverRoot.addEventListener("focusout", onFocusOut, { signal })

  if (typeof window !== "undefined") {
    window.addEventListener("pointerup", onPointerRelease, { signal })
    window.addEventListener("pointercancel", onPointerRelease, { signal })
    window.addEventListener("dragend", onPointerRelease, { signal })
    window.addEventListener("blur", onPointerRelease, { signal })
  }

  const scrollContainer = args.session.container.closest("#workspace-scroll")

  if (scrollContainer instanceof HTMLElement) {
    scrollContainer.addEventListener("scroll", scheduleOverlayRepublish, {
      passive: true,
      signal,
    })
  }

  const resizeObserver =
    typeof ResizeObserver !== "undefined" ? new ResizeObserver(scheduleOverlayRepublish) : null

  resizeObserver?.observe(args.session.container)

  return () => {
    listeners.abort()
    resizeObserver?.disconnect()

    if (Option.isSome(listenerState.rafId) && typeof cancelAnimationFrame !== "undefined") {
      cancelAnimationFrame(listenerState.rafId.value)
      listenerState.rafId = Option.none()
    }
  }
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

  if (!isSafeLinkHref(href) || typeof window === "undefined") return

  window.open(href, "_blank", "noopener,noreferrer")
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

function replaceImageSrc(
  state: EditorState,
  currentSrc: string,
  nextSrc: string,
): EditorState | null {
  const matches: Array<{ readonly pos: number; readonly attrs: Attrs }> = []

  state.doc.forEach((node, offset) => {
    if (matches.length > 0) return

    if (node.type.name === "image_block" && node.attrs.src === currentSrc) {
      matches.push({ pos: offset, attrs: node.attrs })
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
