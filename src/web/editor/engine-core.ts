import { Effect, Match, PubSub, Ref, Schema, Scope, Stream } from "effect"

import { EditorState } from "prosemirror-state"

import { TypespaceDoc, defaultEmptyDoc } from "../../shared/domain/document.ts"

import {
  type SlashQueryRange,
  applySlashItem,
  deleteTopLevelBlock,
  detectSlashQueryRange,
  duplicateTopLevelBlock,
  focusDocumentEnd,
  focusDocumentStart,
  insertBlock,
  moveTopLevelBlock,
  setBlockType,
} from "./commands/block-commands.ts"

import { applyLinkMark, toggleInlineMark } from "./commands/mark-commands.ts"

import {
  ActiveBlockInfo,
  ActiveLinkInfo,
  EditorAction,
  EditorEngineService,
  EditorError,
  EditorEvent,
  SelectionBubbleInfo,
  SlashPickerInfo,
} from "./contract.ts"

import {
  type ActiveLinkRange,
  type ActiveTopLevelBlockInfo,
  type SelectionMarksInfo,
  createEditorPlugins,
  findActiveTopLevelBlock,
  inspectActiveLink,
  inspectSelectionMarks,
} from "./plugins.ts"

import { proseMirrorSchema } from "./schema.ts"

export interface OverlayPoint {
  readonly x: number
  readonly y: number
  readonly placement?: "above" | "below"
}

export interface BlockPoint {
  readonly top: number
  readonly left: number
}

export interface SelectionGeometry {
  readonly canShowSelectionOverlays?: boolean
  readonly canShowSlash?: boolean
  readonly hoveredBlockIndex?: number | null
  readonly measureBubble: (range: SelectionMarksInfo) => OverlayPoint
  readonly measureLink: (range: ActiveLinkRange) => OverlayPoint
  readonly measureSlash: (slash: SlashQueryRange) => OverlayPoint
  readonly measureBlock: (block: ActiveTopLevelBlockInfo) => BlockPoint
}

export interface EditorEngineCore {
  readonly stateRef: Ref.Ref<EditorState>
  readonly pubsub: PubSub.PubSub<EditorEvent>
  readonly publishState: (next: EditorState, docChanged: boolean) => Effect.Effect<void, EditorError>
}

export interface EditorEngineHooks {
  readonly spanPrefix?: string
  readonly attach?: (
    core: EditorEngineCore,
  ) => (
    container: HTMLElement,
    initialDoc: TypespaceDoc,
  ) => Effect.Effect<void, EditorError, Scope.Scope>
  readonly getState?: (fallback: EditorState) => EditorState
  readonly onActionApplied?: (next: EditorState, action: EditorAction) => void
  readonly buildSelection?: (state: EditorState) => EditorEvent | null
}

const decodeDoc = Schema.decodeUnknownEffect(TypespaceDoc)
const ZERO_OVERLAY: OverlayPoint = { x: 0, y: 0 }
const ZERO_BLOCK: BlockPoint = { top: 0, left: 0 }

const HEADLESS_GEOMETRY: SelectionGeometry = {
  measureBubble: () => ZERO_OVERLAY,
  measureLink: () => ZERO_OVERLAY,
  measureSlash: () => ZERO_OVERLAY,
  measureBlock: () => ZERO_BLOCK,
}

export function createStateFromDoc(doc: TypespaceDoc) {
  return Effect.try({
    try: () =>
      EditorState.create({
        schema: proseMirrorSchema,
        doc: proseMirrorSchema.nodeFromJSON(doc),
        plugins: [...createEditorPlugins()],
      }),
    catch: (cause) => new EditorError({ operation: "EditorEngine.createStateFromDoc", cause }),
  })
}

export function serializeState(state: EditorState) {
  return decodeDoc(state.doc.toJSON()).pipe(
    Effect.mapError((cause) => new EditorError({ operation: "EditorEngine.serializeState", cause })),
  )
}

export function applyPureStateAction(state: EditorState, action: EditorAction): EditorState | null {
  return Match.value(action).pipe(
    Match.tag("ToggleMark", (markAction) => toggleInlineMark(state, markAction.mark)),
    Match.tag("SetLink", (linkAction) => applyLinkMark(state, linkAction.href)),
    Match.tag("SetBlockType", (blockAction) => setBlockType(state, blockAction.kind, blockAction.blockIndex)),
    Match.tag("InsertBlock", (insertBlockAction) => insertBlock(state, insertBlockAction)),
    Match.tag("ApplySlashItem", (slashAction) => {
      const range =
        slashAction.from !== undefined && slashAction.to !== undefined
          ? { from: slashAction.from, to: slashAction.to }
          : undefined

      return applySlashItem(state, slashAction.kind, range)
    }),
    Match.tag("MoveBlock", (moveAction) =>
      moveTopLevelBlock(state, moveAction.blockIndex, moveAction.direction),
    ),
    Match.tag("DuplicateBlock", (dupAction) => duplicateTopLevelBlock(state, dupAction.blockIndex)),
    Match.tag("DeleteBlock", (delAction) => deleteTopLevelBlock(state, delAction.blockIndex)),
    Match.tag("FocusStart", () => focusDocumentStart(state)),
    Match.tag("FocusEnd", () => focusDocumentEnd(state)),
    Match.tag("LoadDoc", () => null),
    Match.exhaustive,
  )
}

export function buildSelectionEvent(
  state: EditorState,
  geometry: SelectionGeometry = HEADLESS_GEOMETRY,
): EditorEvent {
  const canShowSelection = geometry.canShowSelectionOverlays ?? true
  const canShowSlash = geometry.canShowSlash ?? true
  const marksInfo = canShowSelection ? inspectSelectionMarks(state) : null
  const slashInfo = canShowSlash ? detectSlashQueryRange(state) : null

  const activeLinkInfo =
    canShowSelection && marksInfo === null && slashInfo === null ? inspectActiveLink(state) : null

  const activeBlockInfo = findActiveTopLevelBlock(state, geometry.hoveredBlockIndex)

  return EditorEvent.cases.SelectionChanged.make({
    bubble:
      marksInfo !== null
        ? SelectionBubbleInfo.make({
            from: marksInfo.from,
            to: marksInfo.to,
            ...geometry.measureBubble(marksInfo),
            marks: [...marksInfo.marks],
            linkHref: marksInfo.linkHref,
          })
        : null,
    activeLink:
      activeLinkInfo !== null
        ? ActiveLinkInfo.make({
            from: activeLinkInfo.from,
            to: activeLinkInfo.to,
            href: activeLinkInfo.href,
            ...geometry.measureLink(activeLinkInfo),
          })
        : null,
    slash:
      slashInfo !== null
        ? SlashPickerInfo.make({
            query: slashInfo.query,
            from: slashInfo.from,
            to: slashInfo.to,
            ...geometry.measureSlash(slashInfo),
            blockIndex: slashInfo.blockIndex,
          })
        : null,
    activeBlock:
      activeBlockInfo !== null
        ? ActiveBlockInfo.make({
            index: activeBlockInfo.index,
            kind: activeBlockInfo.kind,
            blockCount: activeBlockInfo.blockCount,
            ...geometry.measureBlock(activeBlockInfo),
          })
        : null,
  })
}

export function createEditorEngine(hooks?: EditorEngineHooks) {
  return Effect.gen(function* () {
    const spanPrefix = hooks?.spanPrefix ?? "EditorEngine"
    const initialState = yield* createStateFromDoc(defaultEmptyDoc())
    const stateRef = yield* Ref.make(initialState)
    const pubsub = yield* PubSub.unbounded<EditorEvent>()

    const publishState = Effect.fn(`${spanPrefix}.publishState`)(function* (
      next: EditorState,
      docChanged: boolean,
    ) {
      yield* Ref.set(stateRef, next)

      if (docChanged) {
        const doc = yield* serializeState(next)

        yield* PubSub.publish(pubsub, EditorEvent.cases.DocChanged.make({ doc }))
      }

      const selectionEvent = hooks?.buildSelection
        ? hooks.buildSelection(next)
        : buildSelectionEvent(next)

      if (selectionEvent !== null) {
        yield* PubSub.publish(pubsub, selectionEvent)
      }
    })

    const core: EditorEngineCore = {
      stateRef,
      pubsub,
      publishState,
    }

    const attach = hooks?.attach
      ? hooks.attach(core)
      : Effect.fn(`${spanPrefix}.attach`)(function* () {
          return yield* Effect.void
        })

    const readCurrentState = Effect.gen(function* () {
      const fallback = yield* Ref.get(stateRef)

      return hooks?.getState ? hooks.getState(fallback) : fallback
    })

    const dispatch = Effect.fn(`${spanPrefix}.dispatch`)(function* (action: EditorAction) {
      const current = yield* readCurrentState

      if (EditorAction.guards.LoadDoc(action)) {
        const next = yield* createStateFromDoc(action.doc)

        hooks?.onActionApplied?.(next, action)
        yield* publishState(next, false)

        return
      }

      const next = applyPureStateAction(current, action)

      if (next === null) return

      hooks?.onActionApplied?.(next, action)
      yield* publishState(next, !next.doc.eq(current.doc))
    })

    const currentDoc = Effect.gen(function* () {
      const current = yield* readCurrentState

      return yield* serializeState(current)
    }).pipe(Effect.withSpan(`${spanPrefix}.currentDoc`))

    return EditorEngineService.of({
      attach,
      dispatch,
      currentDoc,
      events: Stream.fromPubSub(pubsub),
    })
  })
}
