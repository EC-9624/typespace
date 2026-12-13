import { Effect, Layer, Option, Ref, Schema } from "effect"
import { Folder, FolderId, Page, PageId, Theme, TypespaceDoc } from "@typespace/shared/domain/document"
import { FileKind, defaultFileKind } from "@typespace/shared/domain/file-kinds"
import { DirectoryLayout, WorkspaceView } from "@typespace/shared/domain/views"
import { WorkspaceSnapshot, WorkspaceStorageError, WorkspaceStorageService } from "@typespace/shared/domain/workspace"

const STORAGE_KEY = "typespace_studio_v2"

const StoredFolder = Schema.Struct({
  id: FolderId,
  parentId: Schema.optionalKey(Schema.NullOr(FolderId)),
  name: Schema.NonEmptyString,
  isOpen: Schema.Boolean,
})

const StoredPage = Schema.Struct({
  id: PageId,
  folderId: Schema.NullOr(FolderId),
  kind: Schema.optionalKey(FileKind),
  title: Schema.String,
  doc: TypespaceDoc,
})

const StoredWorkspaceSnapshot = Schema.Struct({
  theme: Theme,
  folders: Schema.Array(StoredFolder),
  pages: Schema.Array(StoredPage),
  activePageId: Schema.NullOr(PageId),
  activeView: Schema.optionalKey(WorkspaceView),
  directoryLayout: Schema.optionalKey(DirectoryLayout),
})

const StoredWorkspaceSnapshotJson = Schema.fromJsonString(StoredWorkspaceSnapshot)
const WorkspaceSnapshotJson = Schema.fromJsonString(WorkspaceSnapshot)
const decodeStoredSnapshotJson = Schema.decodeUnknownOption(StoredWorkspaceSnapshotJson)
const encodeSnapshotJson = Schema.encodeSync(WorkspaceSnapshotJson)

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

        return raw === null ? Option.none() : Option.map(decodeStoredSnapshotJson(raw), normalizeStoredSnapshot)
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

export function inMemoryWorkspaceStorageLayer(initial?: WorkspaceSnapshot): Layer.Layer<WorkspaceStorageService> {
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

function normalizeStoredSnapshot(
  stored: typeof StoredWorkspaceSnapshot.Type,
): WorkspaceSnapshot {
  return WorkspaceSnapshot.make({
    ...stored,
    folders: stored.folders.map((folder) =>
      Folder.make({
        id: folder.id,
        parentId: folder.parentId ?? null,
        name: folder.name,
        isOpen: folder.isOpen,
      }),
    ),
    pages: stored.pages.map((page) =>
      Page.make({
        id: page.id,
        folderId: page.folderId,
        kind: page.kind ?? defaultFileKind,
        title: page.title,
        doc: page.doc,
      }),
    ),
  })
}
