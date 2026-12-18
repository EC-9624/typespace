import { Effect, Match, Schema } from "effect"
import { EditorState } from "prosemirror-state"
import { TypespaceDoc, defaultEmptyDoc } from "../../shared/domain/document.ts"
import {
  type ActiveTopLevelBlockInfo,
  type SlashQueryRange,
  applySlashItem,
  deleteTopLevelBlock,
  detectSlashQueryRange,
  duplicateTopLevelBlock,
  findActiveTopLevelBlock,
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
  EditorError,
  EditorEvent,
  SelectionBubbleInfo,
  SlashPickerInfo,
} from "./contract.ts"
import {
  type ActiveLinkRange,
  type SelectionMarksInfo,
  createEditorPlugins,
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
  readonly canShowActiveBlock?: boolean
  readonly hoveredBlockIndex?: number | null
  readonly measureBubble: (range: SelectionMarksInfo) => OverlayPoint
  readonly measureLink: (range: ActiveLinkRange) => OverlayPoint
  readonly measureSlash: (slash: SlashQueryRange) => OverlayPoint
  readonly measureBlock: (block: ActiveTopLevelBlockInfo) => BlockPoint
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
    try: () => {
      const normalized = doc.content.length === 0 ? defaultEmptyDoc() : doc
      const pmDoc = proseMirrorSchema.nodeFromJSON(normalized)
      pmDoc.check()

      return EditorState.create({
        schema: proseMirrorSchema,
        doc: pmDoc,
        plugins: [...createEditorPlugins()],
      })
    },
    catch: (cause) => new EditorError({ operation: "EditorEngine.createStateFromDoc", cause }),
  })
}

export function serializeState(state: EditorState) {
  return decodeDoc(state.doc.toJSON()).pipe(
    Effect.mapError((cause) => new EditorError({ operation: "EditorEngine.serializeState", cause })),
  )
}

export function applyAction(
  state: EditorState,
  action: EditorAction,
): Effect.Effect<EditorState | null, EditorError> {
  return Match.value(action).pipe(
    Match.tag("LoadDoc", (loadAction) => createStateFromDoc(loadAction.doc)),
    Match.tag("ToggleMark", (markAction) => Effect.succeed(toggleInlineMark(state, markAction.mark))),
    Match.tag("SetLink", (linkAction) => Effect.succeed(applyLinkMark(state, linkAction.href))),
    Match.tag("SetBlockType", (blockAction) =>
      Effect.succeed(setBlockType(state, blockAction.kind, blockAction.blockIndex)),
    ),
    Match.tag("InsertBlock", (insertBlockAction) =>
      Effect.succeed(insertBlock(state, insertBlockAction)),
    ),
    Match.tag("ApplySlashItem", (slashAction) => {
      const range =
        slashAction.from !== undefined && slashAction.to !== undefined
          ? { from: slashAction.from, to: slashAction.to }
          : undefined

      return Effect.succeed(applySlashItem(state, slashAction.kind, range))
    }),
    Match.tag("MoveBlock", (moveAction) =>
      Effect.succeed(moveTopLevelBlock(state, moveAction.blockIndex, moveAction.direction)),
    ),
    Match.tag("DuplicateBlock", (dupAction) =>
      Effect.succeed(duplicateTopLevelBlock(state, dupAction.blockIndex)),
    ),
    Match.tag("DeleteBlock", (delAction) =>
      Effect.succeed(deleteTopLevelBlock(state, delAction.blockIndex)),
    ),
    Match.tag("FocusStart", () => Effect.succeed(focusDocumentStart(state))),
    Match.tag("FocusEnd", () => Effect.succeed(focusDocumentEnd(state))),
    Match.exhaustive,
  )
}

export function buildSelectionEvent(
  state: EditorState,
  geometry: SelectionGeometry = HEADLESS_GEOMETRY,
  docId?: string,
): EditorEvent {
  const canShowSelection = geometry.canShowSelectionOverlays ?? true
  const canShowSlash = geometry.canShowSlash ?? true
  const canShowActiveBlock = geometry.canShowActiveBlock ?? true
  const marksInfo = canShowSelection ? inspectSelectionMarks(state) : null
  const slashInfo = canShowSlash ? detectSlashQueryRange(state) : null

  const activeLinkInfo =
    canShowSelection && marksInfo === null && slashInfo === null ? inspectActiveLink(state) : null

  const activeBlockInfo = canShowActiveBlock
    ? findActiveTopLevelBlock(state, geometry.hoveredBlockIndex)
    : null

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
    ...(docId !== undefined && { docId }),
  })
}
