import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Option } from "effect"
import { PageId, seedFolders, seedPages } from "../../shared/domain/document.ts"
import { WorkspaceSnapshot, WorkspaceStorageError, WorkspaceStorageService } from "../../shared/domain/workspace.ts"
import { LocalStorageWorkspaceLayer, inMemoryWorkspaceStorageLayer } from "./local-storage-workspace.ts"

const sampleSnapshot = WorkspaceSnapshot.make({
  theme: "dark",
  folders: [...seedFolders],
  pages: [...seedPages],
  activePageId: PageId.make("page-1"),
})

function createMockStorage(
  backing: Map<string, string>,
  options: {
    readonly failGetItem?: boolean | undefined
    readonly failSetItem?: boolean | undefined
  } = {},
): Storage {
  return {
    get length() {
      return backing.size
    },
    clear() {
      backing.clear()
    },
    getItem(key: string) {
      if (options.failGetItem === true) {
        throw new Error("SecurityError")
      }

      return backing.get(key) ?? null
    },
    key(index: number) {
      return Array.from(backing.keys())[index] ?? null
    },
    removeItem(key: string) {
      backing.delete(key)
    },
    setItem(key: string, value: string) {
      if (options.failSetItem === true) {
        throw new Error("QuotaExceededError")
      }

      backing.set(key, value)
    },
  }
}

function withLocalStorageDescriptor<A, E, R>(
  descriptor: PropertyDescriptor,
  effect: Effect.Effect<A, E, R>,
) {
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage")
      Object.defineProperty(globalThis, "localStorage", descriptor)

      return previous
    }),
    () => effect,
    (previous) =>
      Effect.sync(() => {
        if (previous) {
          Object.defineProperty(globalThis, "localStorage", previous)

          return
        }

        Reflect.deleteProperty(globalThis, "localStorage")
      }),
  )
}

function withMockLocalStorage<A, E, R>(
  backing: Map<string, string>,
  effect: Effect.Effect<A, E, R>,
  options?: {
    readonly failGetItem?: boolean | undefined
    readonly failSetItem?: boolean | undefined
  },
) {
  return withLocalStorageDescriptor(
    {
      value: createMockStorage(backing, options),
      configurable: true,
      writable: true,
    },
    effect,
  )
}

describe("inMemoryWorkspaceStorageLayer", () => {
  it.effect("starts empty when unseeded and persists saved snapshots", () =>
    Effect.gen(function* () {
      const store = yield* WorkspaceStorageService
      const initial = yield* store.load

      expect(Option.isNone(initial)).toBe(true)

      yield* store.save(sampleSnapshot)
      const loaded = yield* store.load

      expect(Option.isSome(loaded)).toBe(true)
      expect(Option.getOrThrow(loaded)).toEqual(sampleSnapshot)
    }).pipe(Effect.provide(inMemoryWorkspaceStorageLayer())),
  )

  it.effect("returns the initial snapshot when seeded", () =>
    Effect.gen(function* () {
      const store = yield* WorkspaceStorageService
      const loaded = yield* store.load

      expect(Option.isSome(loaded)).toBe(true)

      const snapshot = Option.getOrThrow(loaded)

      expect(snapshot.theme).toBe("dark")
      expect(snapshot.pages).toHaveLength(seedPages.length)
    }).pipe(Effect.provide(inMemoryWorkspaceStorageLayer(sampleSnapshot))),
  )
})

describe("LocalStorageWorkspaceLayer", () => {
  it.effect("no-ops cleanly when globalThis.localStorage is unavailable", () =>
    withLocalStorageDescriptor(
      { value: undefined, configurable: true, writable: true },
      Effect.gen(function* () {
        const store = yield* WorkspaceStorageService

        yield* store.save(sampleSnapshot)
        const loaded = yield* store.load

        expect(Option.isNone(loaded)).toBe(true)
      }).pipe(Effect.provide(Layer.fresh(LocalStorageWorkspaceLayer))),
    ),
  )

  it.effect("round-trips valid snapshots under typespace_studio_v2", () => {
    const backing = new Map<string, string>()

    return withMockLocalStorage(
      backing,
      Effect.gen(function* () {
        const store = yield* WorkspaceStorageService

        yield* store.save(sampleSnapshot)
        expect(backing.has("typespace_studio_v2")).toBe(true)

        const loaded = yield* store.load
        const snapshot = Option.getOrThrow(loaded)

        expect({
          theme: snapshot.theme,
          activePageId: snapshot.activePageId,
          folderCount: snapshot.folders.length,
          pageCount: snapshot.pages.length,
        }).toEqual({
          theme: "dark",
          activePageId: "page-1",
          folderCount: seedFolders.length,
          pageCount: seedPages.length,
        })
      }).pipe(Effect.provide(Layer.fresh(LocalStorageWorkspaceLayer))),
    )
  })

  it.effect("normalizes legacy stored snapshots missing folder parentId and page kind", () => {
    const legacyPayload = JSON.stringify({
      theme: "light",
      folders: [{ id: "fld-legacy", name: "Legacy Folder", isOpen: true }],
      pages: [
        {
          id: "page-legacy",
          folderId: "fld-legacy",
          title: "Legacy Note",
          doc: { type: "doc", content: [{ type: "paragraph" }] },
        },
      ],
      activePageId: "page-legacy",
    })

    const backing = new Map<string, string>([["typespace_studio_v2", legacyPayload]])

    return withMockLocalStorage(
      backing,
      Effect.gen(function* () {
        const store = yield* WorkspaceStorageService
        const loaded = yield* store.load
        const snapshot = Option.getOrThrow(loaded)

        expect({
          folderParentId: snapshot.folders[0]?.parentId,
          pageKind: snapshot.pages[0]?.kind,
          activePageId: snapshot.activePageId,
        }).toEqual({
          folderParentId: null,
          pageKind: "note",
          activePageId: "page-legacy",
        })
      }).pipe(Effect.provide(Layer.fresh(LocalStorageWorkspaceLayer))),
    )
  })

  it.effect("recovers to Option.none() on corrupted JSON or schema mismatch", () => {
    const backing = new Map<string, string>([["typespace_studio_v2", "{corrupted json"]])

    return withMockLocalStorage(
      backing,
      Effect.gen(function* () {
        const store = yield* WorkspaceStorageService

        expect(Option.isNone(yield* store.load)).toBe(true)

        backing.set("typespace_studio_v2", JSON.stringify({ theme: "neon", pages: [] }))
        expect(Option.isNone(yield* store.load)).toBe(true)
      }).pipe(Effect.provide(Layer.fresh(LocalStorageWorkspaceLayer))),
    )
  })

  it.effect("fails with WorkspaceStorageError when localStorage.setItem throws", () => {
    const backing = new Map<string, string>()

    return withMockLocalStorage(
      backing,
      Effect.gen(function* () {
        const store = yield* WorkspaceStorageService
        const err = yield* Effect.flip(store.save(sampleSnapshot))

        expect(err).toBeInstanceOf(WorkspaceStorageError)
        expect(err.operation).toBe("localStorage.setItem")
      }).pipe(Effect.provide(Layer.fresh(LocalStorageWorkspaceLayer))),
      { failSetItem: true },
    )
  })

  it.effect("fails with WorkspaceStorageError when localStorage.getItem throws", () => {
    const backing = new Map<string, string>()

    return withMockLocalStorage(
      backing,
      Effect.gen(function* () {
        const store = yield* WorkspaceStorageService
        const err = yield* Effect.flip(store.load)

        expect(err).toBeInstanceOf(WorkspaceStorageError)
        expect(err.operation).toBe("localStorage.getItem")
      }).pipe(Effect.provide(Layer.fresh(LocalStorageWorkspaceLayer))),
      { failGetItem: true },
    )
  })

  it.effect("fails with WorkspaceStorageError when accessing globalThis.localStorage throws SecurityError on load", () =>
    withLocalStorageDescriptor(
      {
        get() {
          throw new DOMException("The operation is insecure.", "SecurityError")
        },
        configurable: true,
      },
      Effect.gen(function* () {
        const store = yield* WorkspaceStorageService
        const err = yield* Effect.flip(store.load)

        expect(err).toBeInstanceOf(WorkspaceStorageError)
        expect(err.operation).toBe("localStorage.access")
      }).pipe(Effect.provide(Layer.fresh(LocalStorageWorkspaceLayer))),
    ),
  )

  it.effect("fails with WorkspaceStorageError when accessing globalThis.localStorage throws SecurityError on save", () =>
    withLocalStorageDescriptor(
      {
        get() {
          throw new DOMException("The operation is insecure.", "SecurityError")
        },
        configurable: true,
      },
      Effect.gen(function* () {
        const store = yield* WorkspaceStorageService
        const err = yield* Effect.flip(store.save(sampleSnapshot))

        expect(err).toBeInstanceOf(WorkspaceStorageError)
        expect(err.operation).toBe("localStorage.access")
      }).pipe(Effect.provide(Layer.fresh(LocalStorageWorkspaceLayer))),
    ),
  )
})
