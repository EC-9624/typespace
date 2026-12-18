import { Effect, Layer, Schema, Stream } from "effect"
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
        engine
          .dispatch(input.action)
          .pipe(
            Effect.catchTag("EditorEngine.Error", (cause) =>
              Effect.logError("DispatchEditorAction failed", cause),
            ),
          )
    }),
  )
}

// Bundles an EditorEngineService implementation with its DispatchEditorAction command handler.
export function editorLayer<E, R>(engineLayer: Layer.Layer<EditorEngineService, E, R>) {
  return DispatchEditorAction.layer.pipe(Layer.provideMerge(engineLayer))
}

// DOM lifecycle bridge: attaches ProseMirror when the keyed host `<div>` mounts and streams
// `EditorEvent`s back into `AppShell` until unmount (page switches remount cleanly by `pageId` key).
export const MountProseMirror = Mount.makeStream(
  "Typespace.ProseMirror",
  {
    args: {
      pageId: PageId,
      initialDoc: TypespaceDoc,
      autoFocus: Schema.optionalKey(Schema.Boolean),
    },
  },
  (node: HTMLElement, initialArgs): Stream.Stream<EditorEvent, never, EditorEngineService> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const engine = yield* EditorEngineService

        return yield* engine.attach(node, initialArgs.initialDoc, initialArgs.pageId).pipe(
          Effect.tap(() =>
            initialArgs.autoFocus === true
              ? engine.dispatch(EditorAction.cases.FocusStart.make({}))
              : Effect.void,
          ),
          Effect.as(engine.events),
          Effect.catchTag("EditorEngine.Error", (err) =>
            Effect.logError("ProseMirror mount failed", err).pipe(Effect.as(Stream.empty)),
          ),
        )
      }),
    ),
)
