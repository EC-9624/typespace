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
const decodeStoredSnapshotJson = Schema.decodeUnknownOption(StoredWorkspaceSnapshotJson)
const encodeSnapshotJson = Schema.encodeSync(StoredWorkspaceSnapshotJson)

export const LocalStorageWorkspaceLayer: Layer.Layer<WorkspaceStorageService> = Layer.sync(
  WorkspaceStorageService,
  () =>
    WorkspaceStorageService.of({
      load: Effect.gen(function* () {
        if (typeof globalThis.localStorage === "undefined") return Option.none()

        const raw = yield* Effect.try({
          try: () => globalThis.localStorage.getItem(STORAGE_KEY),
          catch: (cause) => new WorkspaceStorageError({ operation: "localStorage.getItem", cause }),
        })

        return raw === null ? Option.none() : decodeStoredSnapshotJson(raw)
      }).pipe(Effect.withSpan("LocalStorageWorkspace.load")),
      save: Effect.fn("LocalStorageWorkspace.save")(function* (snapshot: WorkspaceSnapshot) {
        if (typeof globalThis.localStorage === "undefined") return

        yield* Effect.try({
          try: () => {
            const encoded = encodeSnapshotJson(snapshot)

            globalThis.localStorage.setItem(STORAGE_KEY, encoded)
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
