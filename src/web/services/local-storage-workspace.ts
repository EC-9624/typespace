import { Effect, Layer, Option, Ref, Schema } from "effect"
import { Folder, Page, defaultFileKind } from "../../shared/domain/document.ts"
import {
  WorkspaceSnapshot,
  WorkspaceStorageError,
  WorkspaceStorageService,
} from "../../shared/domain/workspace.ts"

const STORAGE_KEY = "typespace_studio_v2"

const StoredFolder = Schema.Struct({
  ...Folder.fields,
  parentId: Folder.fields.parentId.pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
})

const StoredPage = Schema.Struct({
  ...Page.fields,
  kind: Page.fields.kind.pipe(Schema.withDecodingDefaultKey(Effect.succeed(defaultFileKind))),
})

const StoredWorkspaceSnapshot = Schema.Struct({
  ...WorkspaceSnapshot.fields,
  folders: Schema.Array(StoredFolder),
  pages: Schema.Array(StoredPage),
})

const StoredWorkspaceSnapshotJson = Schema.fromJsonString(StoredWorkspaceSnapshot)
const decodeStoredSnapshotJson = Schema.decodeUnknownEffect(StoredWorkspaceSnapshotJson)
const encodeSnapshotJson = Schema.encodeEffect(StoredWorkspaceSnapshotJson)

const readBrowserLocalStorage: Effect.Effect<Option.Option<Storage>, WorkspaceStorageError> =
  Effect.try({
    try: () => Option.fromUndefinedOr(globalThis.localStorage),
    catch: (cause) => new WorkspaceStorageError({ operation: "localStorage.access", cause }),
  })

export const LocalStorageWorkspaceLayer: Layer.Layer<WorkspaceStorageService> = Layer.sync(
  WorkspaceStorageService,
  () =>
    WorkspaceStorageService.of({
      load: Effect.gen(function* () {
        const maybeStorage = yield* readBrowserLocalStorage

        if (Option.isNone(maybeStorage)) return Option.none()

        const storage = maybeStorage.value

        const raw = yield* Effect.try({
          try: () => storage.getItem(STORAGE_KEY),
          catch: (cause) => new WorkspaceStorageError({ operation: "localStorage.getItem", cause }),
        })

        if (raw === null) return Option.none()

        return yield* decodeStoredSnapshotJson(raw).pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("LocalStorageWorkspace.load failed to decode stored snapshot", cause),
          ),
          Effect.option,
        )
      }).pipe(Effect.withSpan("LocalStorageWorkspace.load")),
      save: Effect.fn("LocalStorageWorkspace.save")(function* (snapshot: WorkspaceSnapshot) {
        const maybeStorage = yield* readBrowserLocalStorage

        if (Option.isNone(maybeStorage)) return

        const storage = maybeStorage.value

        const encoded = yield* encodeSnapshotJson(snapshot).pipe(
          Effect.mapError(
            (cause) => new WorkspaceStorageError({ operation: "localStorage.encode", cause }),
          ),
        )

        yield* Effect.try({
          try: () => {
            storage.setItem(STORAGE_KEY, encoded)
          },
          catch: (cause) => new WorkspaceStorageError({ operation: "localStorage.setItem", cause }),
        })
      }),
    }),
)

export function inMemoryWorkspaceStorageLayer(
  initial?: WorkspaceSnapshot,
): Layer.Layer<WorkspaceStorageService> {
  return Layer.effect(
    WorkspaceStorageService,
    Effect.gen(function* () {
      const store = yield* Ref.make(Option.fromUndefinedOr(initial))

      const load = Ref.get(store).pipe(Effect.withSpan("InMemoryWorkspace.load"))

      const save = Effect.fn("InMemoryWorkspace.save")(function* (snapshot: WorkspaceSnapshot) {
        yield* Ref.set(store, Option.some(snapshot))
      })

      return WorkspaceStorageService.of({ load, save })
    }),
  )
}
