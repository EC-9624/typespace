import { Effect, Layer, Option, Ref } from "effect"
import { type WorkspaceSnapshot, WorkspaceStorageService } from "../../shared/domain/workspace.ts"

export function inMemoryWorkspaceStorageLayer(
  initial?: WorkspaceSnapshot,
): Layer.Layer<WorkspaceStorageService> {
  return Layer.effect(
    WorkspaceStorageService,
    Effect.gen(function* () {
      const store = yield* Ref.make(Option.fromUndefinedOr(initial))

      return WorkspaceStorageService.of({
        load: Ref.get(store),
        save: (snapshot) => Ref.set(store, Option.some(snapshot)),
      })
    }),
  )
}
