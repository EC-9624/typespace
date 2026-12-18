import { Effect, Ref, Stream } from "effect"
import { Command, Component, Mount } from "effect/ui"
import { PageId, TypespaceDoc } from "../../../shared/domain/document.ts"
import { EditorAction, EditorEngineService, EditorEvent } from "../../editor/contract.ts"

// Sends imperative editor commands from pure `effect/ui` `update` handlers into ProseMirror.
export class DispatchEditorAction extends Command.Service<DispatchEditorAction>()(
  "Typespace.DispatchEditorAction",
  {
    args: { action: EditorAction },
    success: Component.Noop,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const engine = yield* EditorEngineService

      return (input) =>
        engine.dispatch(input.action).pipe(
          Effect.tapError((cause) => Effect.logError("DispatchEditorAction failed", cause)),
          Effect.ignore,
        )
    }),
  )
}

// DOM lifecycle bridge: attaches ProseMirror when the host `<div>` mounts, reloads on `pageId`
// changes via `changes`, and streams `EditorEvent`s back into `AppShell` until unmount.
export const MountProseMirror = Mount.makeStream(
  "Typespace.ProseMirror",
  {
    args: {
      pageId: PageId,
      initialDoc: TypespaceDoc,
    },
  },
  (node: HTMLElement, initialArgs, changes): Stream.Stream<EditorEvent, never, EditorEngineService> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const engine = yield* EditorEngineService
        const prevPageIdRef = yield* Ref.make(initialArgs.pageId)

        const attached = yield* engine.attach(node, initialArgs.initialDoc, initialArgs.pageId).pipe(
          Effect.as(true),
          Effect.catchTag("EditorEngine.Error", (err) =>
            Effect.logError("ProseMirror mount failed", err).pipe(Effect.as(false)),
          ),
        )

        if (!attached) {
          return Stream.empty
        }

        const watchChanges = changes.pipe(
          Stream.tap((next) =>
            Effect.gen(function* () {
              const prevPageId = yield* Ref.getAndSet(prevPageIdRef, next.pageId)

              if (next.pageId !== prevPageId) {
                yield* engine
                  .dispatch(
                    EditorAction.cases.LoadDoc.make({ doc: next.initialDoc, docId: next.pageId }),
                  )
                  .pipe(
                    Effect.catchTag("EditorEngine.Error", (err) =>
                      Effect.logError("ProseMirror LoadDoc failed", err),
                    ),
                  )
              }
            }),
          ),
          Stream.drain,
        )

        // Fork `watchChanges` alongside the event stream so both stop cleanly when the mount unmounts.
        return engine.events.pipe(Stream.drainFork(watchChanges))
      }),
    ),
)
