import { Effect, Layer, PubSub, Ref, Stream } from "effect"

import { EditorState } from "prosemirror-state"

import { TypespaceDoc } from "@typespace/shared/domain/document"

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

import {
  detectSlashQuery,
  findActiveTopLevelBlock,
  inspectActiveLink,
  inspectSelectionMarks,
} from "./plugins.ts"

export const editorEngineHeadlessLayer = Layer.effect(
  EditorEngineService,
  Effect.gen(function* () {
    const initialDoc = TypespaceDoc.make({
      type: "doc",
      content: [{ type: "paragraph" }],
    })

    const initialState = yield* createStateFromDoc(initialDoc)
    const stateRef = yield* Ref.make(initialState)
    const pubsub = yield* PubSub.unbounded<EditorEvent>()

    const publishState = Effect.fn("EditorEngine.Test.publishState")(function* (
      next: EditorState,
      emitDoc: boolean,
    ) {
      yield* Ref.set(stateRef, next)

      if (emitDoc) {
        const doc = yield* serializeState(next)

        yield* PubSub.publish(
          pubsub,
          EditorEvent.cases.DocChanged.make({ doc }),
        )
      }

      yield* PubSub.publish(pubsub, buildHeadlessSelectionEvent(next))
    })

    const attach = Effect.fn("EditorEngine.Test.attach")(function* () {
      return yield* Effect.void
    })

    const dispatch = Effect.fn("EditorEngine.Test.dispatch")(function* (action: EditorAction) {
      const current = yield* Ref.get(stateRef)

      if (EditorAction.guards.LoadDoc(action)) {
        const next = yield* createStateFromDoc(action.doc)

        yield* publishState(next, false)

        return
      }

      const next = applyPureStateAction(current, action)

      if (next === null) return

      const docChanged = !next.doc.eq(current.doc)

      yield* publishState(next, docChanged)
    })

    const currentDoc = Effect.gen(function* () {
      const current = yield* Ref.get(stateRef)

      return yield* serializeState(current)
    }).pipe(Effect.withSpan("EditorEngine.Test.currentDoc"))

    return EditorEngineService.of({
      attach,
      dispatch,
      currentDoc,
      events: Stream.fromPubSub(pubsub),
    })
  }),
)

function buildHeadlessSelectionEvent(state: EditorState): EditorEvent {
  const marksInfo = inspectSelectionMarks(state, state.doc)
  const activeLinkInfo = inspectActiveLink(state)
  const slashInfo = detectSlashQuery(state)
  const activeBlockInfo = findActiveTopLevelBlock(state)

  return EditorEvent.cases.SelectionChanged.make({
    bubble:
      marksInfo !== null
        ? SelectionBubbleInfo.make({
            from: marksInfo.from,
            to: marksInfo.to,
            x: 0,
            y: 0,
            marks: [...marksInfo.marks],
            linkHref: marksInfo.linkHref,
          })
        : null,
    activeLink:
      marksInfo === null && slashInfo === null && activeLinkInfo !== null
        ? ActiveLinkInfo.make({
            from: activeLinkInfo.from,
            to: activeLinkInfo.to,
            href: activeLinkInfo.href,
            x: 0,
            y: 0,
          })
        : null,
    slash:
      slashInfo !== null
        ? SlashPickerInfo.make({
            query: slashInfo.query,
            from: slashInfo.from,
            to: slashInfo.to,
            x: 0,
            y: 0,
            blockIndex: slashInfo.blockIndex,
          })
        : null,
    activeBlock:
      activeBlockInfo !== null
        ? ActiveBlockInfo.make({
            index: activeBlockInfo.index,
            kind: activeBlockInfo.kind,
            blockCount: activeBlockInfo.blockCount,
            top: 0,
            left: 0,
            isEmpty: activeBlockInfo.isEmpty,
          })
        : null,
  })
}
