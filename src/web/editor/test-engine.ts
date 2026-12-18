import { Effect, Layer, PubSub, Ref, Semaphore, Stream } from "effect"
import { TypespaceDoc, defaultEmptyDoc } from "../../shared/domain/document.ts"
import { EditorAction, EditorEngineService, EditorEvent } from "./contract.ts"
import {
  applyAction,
  buildSelectionEvent,
  createStateFromDoc,
  serializeState,
} from "./engine-core.ts"

export const editorEngineHeadlessLayer = Layer.effect(
  EditorEngineService,
  Effect.gen(function* () {
    const initialState = yield* createStateFromDoc(defaultEmptyDoc())
    const stateRef = yield* Ref.make(initialState)
    const docIdRef = yield* Ref.make<string | undefined>(undefined)
    const semaphore = yield* Semaphore.make(1)
    const pubsub = yield* Effect.acquireRelease(PubSub.unbounded<EditorEvent>(), PubSub.shutdown)

    const attach = Effect.fn("EditorEngine.Headless.attach")(function* (
      _container: HTMLElement,
      initialDoc: TypespaceDoc,
      docId?: string,
    ) {
      yield* semaphore.withPermit(
        Effect.gen(function* () {
          const startState = yield* createStateFromDoc(initialDoc)

          yield* Ref.set(stateRef, startState)
          yield* Ref.set(docIdRef, docId)
        }),
      )
    })

    const dispatch = Effect.fn("EditorEngine.Headless.dispatch")(function* (action: EditorAction) {
      yield* semaphore.withPermit(
        Effect.gen(function* () {
          const current = yield* Ref.get(stateRef)
          const next = yield* applyAction(current, action)

          if (next === null) return

          const isLoad = EditorAction.guards.LoadDoc(action)
          const docId = isLoad ? action.docId : yield* Ref.get(docIdRef)
          const docChanged = !isLoad && !next.doc.eq(current.doc)
          const serializedDoc = docChanged ? yield* serializeState(next) : null

          yield* Ref.set(stateRef, next)
          yield* Ref.set(docIdRef, docId)

          if (serializedDoc !== null) {
            yield* PubSub.publish(
              pubsub,
              EditorEvent.cases.DocChanged.make({
                doc: serializedDoc,
                ...(docId !== undefined && { docId }),
              }),
            )
          }

          yield* PubSub.publish(pubsub, buildSelectionEvent(next, undefined, docId))
        }),
      )
    })

    const currentDoc = semaphore
      .withPermit(
        Effect.gen(function* () {
          const current = yield* Ref.get(stateRef)

          return yield* serializeState(current)
        }),
      )
      .pipe(Effect.withSpan("EditorEngine.Headless.currentDoc"))

    return EditorEngineService.of({
      attach,
      dispatch,
      currentDoc,
      events: Stream.fromPubSub(pubsub),
    })
  }),
)
