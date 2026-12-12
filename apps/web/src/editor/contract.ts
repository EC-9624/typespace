import { Context, Effect, Match, Schema, Scope, Stream } from "effect"
import { redo, undo } from "prosemirror-history"
import { type Command, EditorState, TextSelection } from "prosemirror-state"
import { TypespaceDoc } from "@typespace/shared/domain/document"
import {
  BlockKind,
  applySlashItem,
  deleteTopLevelBlock,
  duplicateTopLevelBlock,
  focusDocumentEnd,
  focusDocumentStart,
  insertBlock,
  moveTopLevelBlock,
  reorderTopLevelBlock,
  setBlockType,
} from "./commands/block-commands.ts"
import { MarkName, applyLinkMark, toggleInlineMark } from "./commands/mark-commands.ts"
import { resizeImageBlock, toggleChecklistItem } from "./commands/media-commands.ts"
import { createEditorPlugins } from "./plugins.ts"
import { proseMirrorSchema } from "./schema.ts"

export { BlockKind, MarkName }

export const OverlayPlacement = Schema.Literals(["above", "below"])

export type OverlayPlacement = typeof OverlayPlacement.Type

export const SelectionBubbleInfo = Schema.Struct({
  from: Schema.Finite,
  to: Schema.Finite,
  x: Schema.Finite,
  y: Schema.Finite,
  placement: Schema.optionalKey(OverlayPlacement),
  marks: Schema.Array(MarkName),
  linkHref: Schema.NullOr(Schema.String),
})

export interface SelectionBubbleInfo extends Schema.Schema.Type<typeof SelectionBubbleInfo> {}

export const ActiveLinkInfo = Schema.Struct({
  from: Schema.Finite,
  to: Schema.Finite,
  href: Schema.String,
  x: Schema.Finite,
  y: Schema.Finite,
  placement: Schema.optionalKey(OverlayPlacement),
})

export interface ActiveLinkInfo extends Schema.Schema.Type<typeof ActiveLinkInfo> {}

export const SlashPickerInfo = Schema.Struct({
  query: Schema.String,
  from: Schema.Finite,
  to: Schema.Finite,
  x: Schema.Finite,
  y: Schema.Finite,
  placement: Schema.optionalKey(OverlayPlacement),
  blockIndex: Schema.Finite,
})

export interface SlashPickerInfo extends Schema.Schema.Type<typeof SlashPickerInfo> {}

export const ActiveBlockInfo = Schema.Struct({
  index: Schema.Finite,
  kind: BlockKind,
  blockCount: Schema.Finite,
  top: Schema.Finite,
  left: Schema.Finite,
  isEmpty: Schema.Boolean,
})

export interface ActiveBlockInfo extends Schema.Schema.Type<typeof ActiveBlockInfo> {}

export const EditorAction = Schema.TaggedUnion({
  LoadDoc: { doc: TypespaceDoc },
  InsertText: { text: Schema.String },
  ToggleMark: { mark: MarkName },
  SetLink: { href: Schema.String },
  SelectAll: {},
  SetBlockType: {
    kind: BlockKind,
    blockIndex: Schema.optionalKey(Schema.Finite),
  },
  InsertBlock: {
    kind: BlockKind,
    afterBlockIndex: Schema.optionalKey(Schema.Finite),
    id: Schema.optionalKey(Schema.String),
    src: Schema.optionalKey(Schema.String),
    caption: Schema.optionalKey(Schema.String),
    widthPct: Schema.optionalKey(Schema.Finite),
    language: Schema.optionalKey(Schema.String),
    checked: Schema.optionalKey(Schema.Boolean),
  },
  ApplySlashItem: {
    kind: BlockKind,
    from: Schema.optionalKey(Schema.Finite),
    to: Schema.optionalKey(Schema.Finite),
  },
  MoveBlock: {
    blockIndex: Schema.Finite,
    direction: Schema.Literals(["up", "down"]),
  },
  ReorderBlock: {
    fromIndex: Schema.Finite,
    toIndex: Schema.Finite,
  },
  DuplicateBlock: { blockIndex: Schema.Finite },
  DeleteBlock: { blockIndex: Schema.Finite },
  ToggleChecklist: { blockIndex: Schema.Finite },
  ResizeImage: {
    blockIndex: Schema.Finite,
    widthPct: Schema.Finite,
  },
  FocusStart: {},
  FocusEnd: {},
  Undo: {},
  Redo: {},
})

export type EditorAction = typeof EditorAction.Type

export const EditorEvent = Schema.TaggedUnion({
  DocChanged: {
    doc: TypespaceDoc,
  },
  SelectionChanged: {
    bubble: Schema.NullOr(SelectionBubbleInfo),
    activeLink: Schema.optionalKey(Schema.NullOr(ActiveLinkInfo)),
    slash: Schema.NullOr(SlashPickerInfo),
    activeBlock: Schema.NullOr(ActiveBlockInfo),
  },
  FocusTitleRequested: {},
})

export type EditorEvent = typeof EditorEvent.Type

export const BLOCK_DRAG_MIME = "application/x-typespace-block"

export class EditorError extends Schema.TaggedError<EditorError, { readonly brand: unique symbol }>()(
  "EditorEngine.Error",
  {
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {}

interface EditorEngineInterface {
  readonly attach: (
    container: HTMLElement,
    initialDoc: TypespaceDoc,
  ) => Effect.Effect<void, EditorError, Scope.Scope>
  readonly dispatch: (action: EditorAction) => Effect.Effect<void, EditorError>
  readonly currentDoc: Effect.Effect<TypespaceDoc, EditorError>
  readonly events: Stream.Stream<EditorEvent>
}

export class EditorEngineService extends Context.Service<
  EditorEngineService,
  EditorEngineInterface
>()("@typespace/EditorEngine") {}

const decodeDoc = Schema.decodeUnknownEffect(TypespaceDoc)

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
    Match.tag("InsertText", (insertAction) => state.apply(state.tr.insertText(insertAction.text))),
    Match.tag("ToggleMark", (markAction) => toggleInlineMark(state, markAction.mark)),
    Match.tag("SetLink", (linkAction) => applyLinkMark(state, linkAction.href)),
    Match.tag("SelectAll", () => selectAllState(state)),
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
    Match.tag("ReorderBlock", (reorderAction) =>
      reorderTopLevelBlock(state, reorderAction.fromIndex, reorderAction.toIndex),
    ),
    Match.tag("DuplicateBlock", (dupAction) => duplicateTopLevelBlock(state, dupAction.blockIndex)),
    Match.tag("DeleteBlock", (delAction) => deleteTopLevelBlock(state, delAction.blockIndex)),
    Match.tag("ToggleChecklist", (checkAction) => toggleChecklistItem(state, checkAction.blockIndex)),
    Match.tag("ResizeImage", (resizeAction) =>
      resizeImageBlock(state, resizeAction.blockIndex, resizeAction.widthPct),
    ),
    Match.tag("FocusStart", () => focusDocumentStart(state)),
    Match.tag("FocusEnd", () => focusDocumentEnd(state)),
    Match.tag("Undo", () => runPmCommand(state, undo)),
    Match.tag("Redo", () => runPmCommand(state, redo)),
    Match.tag("LoadDoc", () => null),
    Match.exhaustive,
  )
}

function runPmCommand(state: EditorState, command: Command): EditorState | null {
  const results: Array<EditorState> = []

  command(state, (tr) => {
    results.push(state.apply(tr))
  })

  return results[0] ?? null
}

function selectAllState(state: EditorState): EditorState {
  if (state.doc.content.size === 0) return state

  const textSelection = TextSelection.between(
    state.doc.resolve(0),
    state.doc.resolve(state.doc.content.size),
  )

  return state.apply(state.tr.setSelection(textSelection))
}
