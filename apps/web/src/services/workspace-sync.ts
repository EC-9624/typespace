import { Effect, Layer, Option, Ref, Schema, Semaphore } from "effect"

import {
  Folder,
  type FolderId,
  Page,
  type PageId,
  type WorkspaceId,
  defaultWorkspaceId,
} from "@typespace/shared/domain/document"

import {
  PageVersionEntry,
  VersionConflictError,
  VersionConflictInfo,
  WorkspaceLoadResult,
  WorkspaceSaveOutcome,
  WorkspaceSnapshot,
  WorkspaceStorageError,
  WorkspaceStorageService,
  WorkspaceSyncService,
} from "@typespace/shared/domain/workspace"

import { TypespaceApiClient } from "./api-client.ts"

const LOAD_PAGE_CONCURRENCY = 8
const SORT_ORDER_STEP = 1024

interface SyncedFolderEntry {
  readonly folder: Folder
  readonly sortOrder: number
}

interface SyncedPageEntry {
  readonly title: string
  readonly folderId: FolderId | null
  readonly sortOrder: number
  readonly version: number
  readonly docJson: string
}

interface SyncState {
  readonly folders: Map<FolderId, SyncedFolderEntry>
  readonly pages: Map<PageId, SyncedPageEntry>
  readonly deletedPages: Map<PageId, SyncedPageEntry>
}

export const localWorkspaceSyncLayer: Layer.Layer<
  WorkspaceSyncService,
  never,
  WorkspaceStorageService
> = Layer.effect(
  WorkspaceSyncService,
  Effect.gen(function* () {
    const storage = yield* WorkspaceStorageService

    const load = Effect.gen(function* () {
      const maybe = yield* storage.load

      return WorkspaceLoadResult.make({
        snapshot: Option.isSome(maybe) ? maybe.value : null,
        versions: [],
      })
    }).pipe(Effect.withSpan("LocalWorkspaceSync.load"))

    const save = Effect.fn("LocalWorkspaceSync.save")(function* (args: {
      readonly snapshot: WorkspaceSnapshot
    }) {
      yield* storage.save(args.snapshot)

      return WorkspaceSaveOutcome.cases.LocalSaved.make({})
    })

    return WorkspaceSyncService.of({ load, save })
  }),
)

export function httpWorkspaceSyncLayer(
  workspaceId: WorkspaceId = defaultWorkspaceId,
): Layer.Layer<WorkspaceSyncService, never, TypespaceApiClient | WorkspaceStorageService> {
  return Layer.effect(
    WorkspaceSyncService,
    Effect.gen(function* () {
      const client = yield* TypespaceApiClient
      const localBuffer = yield* WorkspaceStorageService
      // `syncRef` tracks the last server-confirmed state; `mutex` (Semaphore 1) serializes HTTP sync calls.

      const syncRef = yield* Ref.make<SyncState>({
        folders: new Map(),
        pages: new Map(),
        deletedPages: new Map(),
      })

      const mutex = yield* Semaphore.make(1)

      const markFolderRemoved = (folderId: FolderId) =>
        Ref.update(syncRef, (current) => {
          const folders = new Map(current.folders)
          const pages = new Map(current.pages)
          const removed = folders.get(folderId)

          const nextParentId =
            removed !== undefined && removed.folder.parentId !== folderId
              ? removed.folder.parentId
              : null

          folders.delete(folderId)

          folders.forEach((entry, id) => {
            if (entry.folder.parentId === folderId) {
              folders.set(id, {
                ...entry,
                folder: Folder.make({
                  id: entry.folder.id,
                  parentId: nextParentId,
                  name: entry.folder.name,
                  isOpen: entry.folder.isOpen,
                }),
              })
            }
          })

          pages.forEach((entry, pageId) => {
            if (entry.folderId === folderId) {
              pages.set(pageId, { ...entry, folderId: nextParentId })
            }
          })

          return { ...current, folders, pages }
        })

      const markFolderSynced = (folder: Folder, sortOrder: number) =>
        Ref.update(syncRef, (current) => {
          const folders = new Map(current.folders)
          folders.set(folder.id, { folder, sortOrder })

          return { ...current, folders }
        })

      const markPageRemoved = (pageId: PageId, softDeleted: boolean) =>
        Ref.update(syncRef, (current) => {
          const pages = new Map(current.pages)
          const deletedPages = new Map(current.deletedPages)
          const previous = pages.get(pageId)
          pages.delete(pageId)

          if (softDeleted && previous) {
            deletedPages.set(pageId, previous)
          }

          return { ...current, pages, deletedPages }
        })

      const markPageSynced = (pageId: PageId, entry: SyncedPageEntry) =>
        Ref.update(syncRef, (current) => {
          const pages = new Map(current.pages)
          const deletedPages = new Map(current.deletedPages)
          pages.set(pageId, entry)
          deletedPages.delete(pageId)

          return { ...current, pages, deletedPages }
        })

      // Hold `mutex` uninterruptibly so initial hydration populates `syncRef` atomically before any save runs.
      const load = Effect.uninterruptible(
        Semaphore.withPermit(mutex)(
          Effect.gen(function* () {
            const localFallback = yield* localBuffer.load.pipe(
              Effect.catchTag("WorkspaceStorageError", () => Effect.succeedNone),
            )

              return yield* Effect.gen(function* () {
                const tree = yield* client.workspaces.getTree({ params: { wsId: workspaceId } })

                const pageRecords = yield* Effect.forEach(
                  tree.pages,
                  (meta) => client.pages.get({ params: { id: meta.id } }),
                  { concurrency: LOAD_PAGE_CONCURRENCY },
                )

                const folders = tree.folders.map((folder) =>
                  Folder.make({
                    id: folder.id,
                    parentId: folder.parentId,
                    name: folder.name,
                    isOpen: folder.isOpen,
                  }),
                )

                const nextFolders = new Map<FolderId, SyncedFolderEntry>(
                  tree.folders.map((folder, idx) => [
                    folder.id,
                    { folder: folders[idx]!, sortOrder: folder.sortOrder },
                  ]),
                )

                if (pageRecords.length === 0) {
                  yield* Ref.set(syncRef, {
                    folders: nextFolders,
                    pages: new Map(),
                    deletedPages: new Map(),
                  })

                  return WorkspaceLoadResult.make({
                    snapshot: Option.getOrNull(localFallback),
                    versions: [],
                  })
                }

                const pages = pageRecords.map((record) =>
                  Page.make({
                    id: record.id,
                    folderId: record.folderId,
                    kind: record.kind,
                    title: record.title,
                    doc: record.draftDoc,
                  }),
                )

                const versions = pageRecords.map((record) =>
                  PageVersionEntry.make({ pageId: record.id, version: record.draftVersion }),
                )

                const nextPages = new Map<PageId, SyncedPageEntry>(
                  pageRecords.map((record) => [
                    record.id,
                    {
                      title: record.title,
                      folderId: record.folderId,
                      sortOrder: record.sortOrder,
                      version: record.draftVersion,
                      docJson: JSON.stringify(record.draftDoc),
                    },
                  ]),
                )

                yield* Ref.set(syncRef, {
                  folders: nextFolders,
                  pages: nextPages,
                  deletedPages: new Map(),
                })

                const preferredActive = Option.isSome(localFallback)
                  ? localFallback.value.activePageId
                  : null

                const activePageId =
                  preferredActive !== null && pages.some((page) => page.id === preferredActive)
                    ? preferredActive
                    : (pages[0]?.id ?? null)

                const localSnapshot = Option.getOrNull(localFallback)

                const snapshot = buildHydratedSnapshot({
                  localSnapshot,
                  folders,
                  pages,
                  activePageId,
                })

                return WorkspaceLoadResult.make({ snapshot, versions })
              }).pipe(
                Effect.orElseSucceed(() =>
                  WorkspaceLoadResult.make({
                    snapshot: Option.getOrNull(localFallback),
                    versions: [],
                  }),
                ),
              )
          }),
        ),
      ).pipe(Effect.withSpan("HttpWorkspaceSync.load"))

      const reconcileFolders = (snapshot: WorkspaceSnapshot) =>
        Effect.gen(function* () {
          const state = yield* Ref.get(syncRef)
          const targetIds = new Set(snapshot.folders.map((folder) => folder.id))
          const removedIds = Array.from(state.folders.keys()).filter((id) => !targetIds.has(id))

          yield* Effect.forEach(removedIds, (folderId) =>
            client.folders.remove({ params: { id: folderId } }).pipe(
              Effect.tap(() => markFolderRemoved(folderId)),
              Effect.catchTag("FolderNotFoundError", () => markFolderRemoved(folderId)),
            ),
          )

          const afterRemove = yield* Ref.get(syncRef)
          const existingOrders = new Map<FolderId, number>()

          afterRemove.folders.forEach((entry, id) => {
            existingOrders.set(id, entry.sortOrder)
          })

          const targetOrders = computeMinimalSortOrders(
            snapshot.folders.map((folder) => folder.id),
            existingOrders,
          )

          const orderedFolders = orderFoldersParentFirst(snapshot.folders)

          yield* Effect.forEach(orderedFolders, (folder) =>
            Effect.gen(function* () {
              const prev = afterRemove.folders.get(folder.id)
              const safeName = Schema.NonEmptyString.make(folder.name.trim() || "Untitled")
              const targetSortOrder = targetOrders.get(folder.id) ?? 0

              if (!prev) {
                const created = yield* client.folders.create({
                  payload: {
                    id: folder.id,
                    workspaceId,
                    name: safeName,
                    parentId: folder.parentId,
                  },
                })

                const needsPatch =
                  !folder.isOpen ||
                  created.sortOrder !== targetSortOrder ||
                  created.parentId !== folder.parentId

                if (needsPatch) {
                  yield* client.folders.update({
                    params: { id: folder.id },
                    payload: {
                      parentId: folder.parentId,
                      isOpen: folder.isOpen,
                      sortOrder: targetSortOrder,
                    },
                  })
                }

                yield* markFolderSynced(folder, needsPatch ? targetSortOrder : created.sortOrder)

                return
              }

              if (
                prev.folder.name !== folder.name ||
                prev.folder.parentId !== folder.parentId ||
                prev.folder.isOpen !== folder.isOpen ||
                prev.sortOrder !== targetSortOrder
              ) {
                yield* client.folders.update({
                  params: { id: folder.id },
                  payload: {
                    name: safeName,
                    parentId: folder.parentId,
                    isOpen: folder.isOpen,
                    sortOrder: targetSortOrder,
                  },
                })
                yield* markFolderSynced(folder, targetSortOrder)
              }
            }),
          )
        })

      const savePageRecord = (page: Page, expectedVersion: number, sortOrder: number) =>
        client.pages.save({
          params: { id: page.id },
          payload: {
            expectedVersion,
            folderId: page.folderId,
            title: page.title,
            sortOrder,
            draftDoc: page.doc,
          },
        })

      const reconcilePages = (snapshot: WorkspaceSnapshot, activePageId: PageId) =>
        Effect.gen(function* () {
          const state = yield* Ref.get(syncRef)
          const targetIds = new Set(snapshot.pages.map((page) => page.id))
          const removedIds = Array.from(state.pages.keys()).filter((id) => !targetIds.has(id))

          yield* Effect.forEach(removedIds, (removedId) =>
            client.pages.remove({ params: { id: removedId } }).pipe(
              Effect.tap(() => markPageRemoved(removedId, true)),
              Effect.catchTag("PageNotFoundError", () => markPageRemoved(removedId, false)),
            ),
          )

          const afterRemove = yield* Ref.get(syncRef)
          const existingOrders = new Map<PageId, number>()

          afterRemove.pages.forEach((entry, id) => {
            existingOrders.set(id, entry.sortOrder)
          })

          afterRemove.deletedPages.forEach((entry, id) => {
            if (targetIds.has(id)) {
              existingOrders.set(id, entry.sortOrder)
            }
          })

          const targetOrders = computeMinimalSortOrders(
            snapshot.pages.map((page) => page.id),
            existingOrders,
          )

          const newlyCreated = new Set<PageId>()

          yield* Effect.forEach(snapshot.pages, (page) =>
            Effect.gen(function* () {
              if (afterRemove.pages.has(page.id)) return

              const targetSortOrder = targetOrders.get(page.id) ?? 0
              const previousDeleted = afterRemove.deletedPages.get(page.id)

              if (previousDeleted !== undefined) {
                const restored = yield* client.pages.restore({ params: { id: page.id } })

                yield* markPageSynced(page.id, {
                  title: restored.title,
                  folderId: restored.folderId,
                  sortOrder: restored.sortOrder,
                  version: restored.draftVersion,
                  docJson: previousDeleted.docJson,
                })

                return
              }

              const created = yield* client.pages.create({
                payload: {
                  id: page.id,
                  workspaceId,
                  folderId: page.folderId,
                  kind: page.kind,
                  title: page.title,
                  sortOrder: targetSortOrder,
                  draftDoc: page.doc,
                },
              })

              yield* markPageSynced(page.id, {
                title: created.title,
                folderId: created.folderId,
                sortOrder: created.sortOrder,
                version: created.draftVersion,
                docJson: JSON.stringify(created.draftDoc),
              })
              newlyCreated.add(page.id)
            }),
          )

          const afterCreate = yield* Ref.get(syncRef)
          const updatedVersions: Array<PageVersionEntry> = []

          yield* Effect.forEach(snapshot.pages, (page) =>
            Effect.gen(function* () {
              if (page.id === activePageId || newlyCreated.has(page.id)) return

              const prev = afterCreate.pages.get(page.id)

              if (!prev) return

              const targetSortOrder = targetOrders.get(page.id) ?? prev.sortOrder
              const pageDocJson = JSON.stringify(page.doc)
              const docChanged = prev.docJson !== pageDocJson

              if (
                !docChanged &&
                prev.title === page.title &&
                prev.folderId === page.folderId &&
                prev.sortOrder === targetSortOrder
              ) {
                return
              }

              const basePayload = {
                expectedVersion: prev.version,
                folderId: page.folderId,
                title: page.title,
                sortOrder: targetSortOrder,
              }

              const saved = yield* client.pages.save({
                params: { id: page.id },
                payload: docChanged ? { ...basePayload, draftDoc: page.doc } : basePayload,
              })

              yield* markPageSynced(page.id, {
                title: page.title,
                folderId: page.folderId,
                sortOrder: targetSortOrder,
                version: saved.draftVersion,
                docJson: pageDocJson,
              })

              updatedVersions.push(
                PageVersionEntry.make({ pageId: saved.id, version: saved.draftVersion }),
              )
            }),
          )

          return { newlyCreated, targetOrders, updatedVersions }
        })

      const save = Effect.fn("HttpWorkspaceSync.save")(function* (args: {
        readonly snapshot: WorkspaceSnapshot
        readonly pageId: PageId
        readonly expectedVersion: number
      }) {
        yield* localBuffer
          .save(args.snapshot)
          .pipe(Effect.catchTag("WorkspaceStorageError", () => Effect.void))

        // `uninterruptible` prevents `SaveWorkspace` (`mode: "switch"`) from aborting mid-reconcile
        // after the debounce has flushed, keeping `syncRef` and server state consistent.
        return yield* Effect.uninterruptible(
          Semaphore.withPermit(mutex)(
            Effect.gen(function* () {
              yield* reconcileFolders(args.snapshot)
              const reconciled = yield* reconcilePages(args.snapshot, args.pageId)
              const activePage = args.snapshot.pages.find((page) => page.id === args.pageId)

              if (!activePage) {
                return WorkspaceSaveOutcome.cases.LocalSaved.make({})
              }

              const expectedVersion = reconciled.newlyCreated.has(activePage.id)
                ? 1
                : args.expectedVersion

              const activeSortOrder = reconciled.targetOrders.get(activePage.id) ?? 0

              return yield* savePageRecord(activePage, expectedVersion, activeSortOrder).pipe(
                Effect.tap((saved) =>
                  markPageSynced(activePage.id, {
                    title: activePage.title,
                    folderId: activePage.folderId,
                    sortOrder: activeSortOrder,
                    version: saved.draftVersion,
                    docJson: JSON.stringify(activePage.doc),
                  }),
                ),
                Effect.map((saved) => {
                  const base = { pageId: saved.id, draftVersion: saved.draftVersion }

                  return WorkspaceSaveOutcome.cases.Synced.make(
                    reconciled.updatedVersions.length > 0
                      ? { ...base, updatedVersions: reconciled.updatedVersions }
                      : base,
                  )
                }),
                Effect.catchIf(
                  (err): err is VersionConflictError => err instanceof VersionConflictError,
                  (conflict) =>
                    Effect.succeed(
                      WorkspaceSaveOutcome.cases.Conflict.make({
                        conflict: VersionConflictInfo.make({
                          pageId: conflict.pageId,
                          expectedVersion: conflict.expectedVersion,
                          serverVersion: conflict.serverVersion,
                          serverDoc: conflict.serverDoc,
                        }),
                      }),
                    ),
                ),
              )
            }).pipe(
              Effect.mapError(
                (cause) => new WorkspaceStorageError({ operation: "http.saveWorkspace", cause }),
              ),
            ),
          ),
        )
      })

      return WorkspaceSyncService.of({ load, save })
    }),
  )
}

function buildHydratedSnapshot(args: {
  readonly localSnapshot: WorkspaceSnapshot | null
  readonly folders: ReadonlyArray<Folder>
  readonly pages: ReadonlyArray<Page>
  readonly activePageId: PageId | null
}): WorkspaceSnapshot {
  const theme = args.localSnapshot !== null ? args.localSnapshot.theme : "light"
  const savedView = args.localSnapshot?.activeView
  const savedLayout = args.localSnapshot?.directoryLayout

  if (savedView !== undefined && savedLayout !== undefined) {
    return WorkspaceSnapshot.make({
      theme,
      folders: [...args.folders],
      pages: [...args.pages],
      activePageId: args.activePageId,
      activeView: savedView,
      directoryLayout: savedLayout,
    })
  }

  if (savedView !== undefined) {
    return WorkspaceSnapshot.make({
      theme,
      folders: [...args.folders],
      pages: [...args.pages],
      activePageId: args.activePageId,
      activeView: savedView,
    })
  }

  if (savedLayout !== undefined) {
    return WorkspaceSnapshot.make({
      theme,
      folders: [...args.folders],
      pages: [...args.pages],
      activePageId: args.activePageId,
      directoryLayout: savedLayout,
    })
  }

  return WorkspaceSnapshot.make({
    theme,
    folders: [...args.folders],
    pages: [...args.pages],
    activePageId: args.activePageId,
  })
}

function orderFoldersParentFirst(folders: ReadonlyArray<Folder>): ReadonlyArray<Folder> {
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const visited = new Set<FolderId>()
  const visiting = new Set<FolderId>()
  const ordered: Array<Folder> = []

  const visit = (folder: Folder): void => {
    if (visited.has(folder.id) || visiting.has(folder.id)) return

    visiting.add(folder.id)

    if (folder.parentId !== null) {
      const parent = byId.get(folder.parentId)

      if (parent !== undefined) {
        visit(parent)
      }
    }

    visiting.delete(folder.id)
    visited.add(folder.id)
    ordered.push(folder)
  }

  folders.forEach((folder) => {
    visit(folder)
  })

  return ordered
}

function computeMinimalSortOrders<Id extends string>(
  orderedIds: ReadonlyArray<Id>,
  existingOrders: ReadonlyMap<Id, number>,
): Map<Id, number> {
  const presentIds = orderedIds.filter((id) => existingOrders.has(id))

  if (isStrictlyIncreasing(presentIds, existingOrders)) {
    const placed = assignMissingOrders(orderedIds, existingOrders)

    if (placed !== null) return placed
  }

  const singleMoved = findSingleMovedItem(presentIds, existingOrders)

  if (singleMoved !== null) {
    const withoutMoved = new Map(existingOrders)
    withoutMoved.delete(singleMoved)
    const placed = assignMissingOrders(orderedIds, withoutMoved)

    if (placed !== null) return placed
  }

  const reindexed = new Map<Id, number>()

  orderedIds.forEach((id, index) => {
    reindexed.set(id, index * SORT_ORDER_STEP)
  })

  return reindexed
}

function isStrictlyIncreasing<Id extends string>(
  ids: ReadonlyArray<Id>,
  orders: ReadonlyMap<Id, number>,
): boolean {
  return ids.every((id, index) => {
    if (index === 0) return true

    const prev = orders.get(ids[index - 1]!)
    const curr = orders.get(id)

    return prev !== undefined && curr !== undefined && prev < curr
  })
}

function findSingleMovedItem<Id extends string>(
  presentIds: ReadonlyArray<Id>,
  orders: ReadonlyMap<Id, number>,
): Id | null {
  if (presentIds.length <= 1) return null

  const candidate = presentIds.find((id) =>
    isStrictlyIncreasing(
      presentIds.filter((other) => other !== id),
      orders,
    ),
  )

  return candidate ?? null
}

function assignMissingOrders<Id extends string>(
  orderedIds: ReadonlyArray<Id>,
  anchoredOrders: ReadonlyMap<Id, number>,
): Map<Id, number> | null {
  const result = new Map<Id, number>()

  orderedIds.forEach((id) => {
    const existing = anchoredOrders.get(id)

    if (existing !== undefined) {
      result.set(id, existing)
    }
  })

  const missingIndices = orderedIds.flatMap((id, index) =>
    anchoredOrders.has(id) ? [] : [index],
  )

  const allPlaced = missingIndices.every((index) => {
    const prevOrder = findAssignedOrder(orderedIds.slice(0, index), result, "last")
    const nextOrder = findAssignedOrder(orderedIds.slice(index + 1), result, "first")
    const computed = computeOrderBetween(prevOrder, nextOrder)

    if (computed === null) return false

    result.set(orderedIds[index]!, computed)

    return true
  })

  if (!allPlaced) return null

  return isStrictlyIncreasing(orderedIds, result) ? result : null
}

function findAssignedOrder<Id extends string>(
  slice: ReadonlyArray<Id>,
  assigned: ReadonlyMap<Id, number>,
  direction: "first" | "last",
): number | null {
  const match =
    direction === "last"
      ? slice.findLast((id) => assigned.has(id))
      : slice.find((id) => assigned.has(id))

  return match !== undefined ? (assigned.get(match) ?? null) : null
}

function computeOrderBetween(prev: number | null, next: number | null): number | null {
  if (prev === null) return next === null ? 0 : next - SORT_ORDER_STEP

  if (next === null) return prev + SORT_ORDER_STEP

  return next - prev > 1 ? Math.floor((prev + next) / 2) : null
}
