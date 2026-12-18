import { Context, Effect, Schema, Scope, Stream } from "effect"
import { BlockKind } from "../../shared/domain/blocks.ts"
import { TypespaceDoc } from "../../shared/domain/document.ts"

export const MarkName = Schema.Literals(["bold", "italic", "underline", "strike", "code", "highlight"])

export type MarkName = typeof MarkName.Type

const OverlayPlacement = Schema.Literals(["above", "below"])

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
})

export interface ActiveBlockInfo extends Schema.Schema.Type<typeof ActiveBlockInfo> {}

export const EditorAction = Schema.TaggedUnion({
  LoadDoc: {
    doc: TypespaceDoc,
    docId: Schema.optionalKey(Schema.String),
  },
  ToggleMark: { mark: MarkName },
  SetLink: { href: Schema.String },
  SetBlockType: {
    kind: BlockKind,
    blockIndex: Schema.optionalKey(Schema.Finite),
  },
  InsertBlock: {
    kind: BlockKind,
    afterBlockIndex: Schema.optionalKey(Schema.Finite),
    src: Schema.optionalKey(Schema.String),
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
  DuplicateBlock: { blockIndex: Schema.Finite },
  DeleteBlock: { blockIndex: Schema.Finite },
  FocusStart: {},
  FocusEnd: {},
})

export type EditorAction = typeof EditorAction.Type

export const EditorEvent = Schema.TaggedUnion({
  DocChanged: {
    doc: TypespaceDoc,
    docId: Schema.optionalKey(Schema.String),
  },
  SelectionChanged: {
    bubble: Schema.NullOr(SelectionBubbleInfo),
    activeLink: Schema.NullOr(ActiveLinkInfo),
    slash: Schema.NullOr(SlashPickerInfo),
    activeBlock: Schema.NullOr(ActiveBlockInfo),
    docId: Schema.optionalKey(Schema.String),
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
    docId?: string,
  ) => Effect.Effect<void, EditorError, Scope.Scope>
  readonly dispatch: (action: EditorAction) => Effect.Effect<void, EditorError>
  readonly currentDoc: Effect.Effect<TypespaceDoc, EditorError>
  readonly events: Stream.Stream<EditorEvent>
}

export class EditorEngineService extends Context.Service<
  EditorEngineService,
  EditorEngineInterface
>()("@typespace/EditorEngine") {}
