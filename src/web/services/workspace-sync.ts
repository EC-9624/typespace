import { Effect, Layer, Option, Ref, Schema, Semaphore } from "effect"
import {
  Folder,
  type FolderId,
  Page,
  type PageId,
  type WorkspaceId,
  defaultWorkspaceId,
} from "../../shared/domain/document.ts"
import {
  PageVersionEntry,
  VersionConflictInfo,
  WorkspaceLoadResult,
  WorkspaceSaveOutcome,
  WorkspaceSnapshot,
  WorkspaceStorageError,
  WorkspaceStorageService,
  WorkspaceSyncService,
} from "../../shared/domain/workspace.ts"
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
                folder: Folder.make({ ...entry.folder, parentId: nextParentId }),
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

      const persistPage = (args: {
        readonly page: Page
        readonly expectedVersion: number
        readonly sortOrder: number
        readonly includeDoc: boolean
        readonly docJson?: string | undefined
      }) =>
        client.pages
          .save({
            params: { id: args.page.id },
            payload: {
              expectedVersion: args.expectedVersion,
              folderId: args.page.folderId,
              title: args.page.title,
              sortOrder: args.sortOrder,
              ...(args.includeDoc && { draftDoc: args.page.doc }),
            },
          })
          .pipe(
            Effect.tap((saved) =>
              markPageSynced(args.page.id, {
                title: args.page.title,
                folderId: args.page.folderId,
                sortOrder: args.sortOrder,
                version: saved.draftVersion,
                docJson: args.docJson ?? JSON.stringify(args.page.doc),
              }),
            ),
          )

      // Hold `mutex` uninterruptibly so initial hydration populates `syncRef` atomically before any save runs.
      const load = Effect.uninterruptible(
        Semaphore.withPermit(mutex)(
          Effect.gen(function* () {
            const localSnapshot: WorkspaceSnapshot | null = yield* localBuffer.load.pipe(
              Effect.map(Option.getOrNull),
              Effect.catchTag("WorkspaceStorageError", () => Effect.succeed(null)),
            )

            const serverData = yield* client.workspaces
              .getTree({ params: { wsId: workspaceId } })
              .pipe(
                Effect.flatMap((tree) =>
                  Effect.forEach(
                    tree.pages,
                    (meta) => client.pages.get({ params: { id: meta.id } }),
                    { concurrency: LOAD_PAGE_CONCURRENCY },
                  ).pipe(Effect.map((pageRecords) => ({ tree, pageRecords }))),
                ),
                Effect.option,
              )

            if (Option.isNone(serverData)) {
              return WorkspaceLoadResult.make({ snapshot: localSnapshot, versions: [] })
            }

            const tree = serverData.value.tree
            const pageRecords = serverData.value.pageRecords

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

              return WorkspaceLoadResult.make({ snapshot: localSnapshot, versions: [] })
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

            const preferredActive = localSnapshot?.activePageId ?? null

            const activePageId =
              preferredActive !== null && pages.some((page) => page.id === preferredActive)
                ? preferredActive
                : (pages[0]?.id ?? null)

            const snapshot = WorkspaceSnapshot.make({
              theme: localSnapshot?.theme ?? "light",
              folders,
              pages,
              activePageId,
              ...(localSnapshot?.activeView !== undefined && {
                activeView: localSnapshot.activeView,
              }),
              ...(localSnapshot?.directoryLayout !== undefined && {
                directoryLayout: localSnapshot.directoryLayout,
              }),
            })

            return WorkspaceLoadResult.make({ snapshot, versions })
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

          const targetOrders = computeMinimalSortOrders(
            snapshot.folders.map((folder) => folder.id),
            extractSortOrders(afterRemove.folders),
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
                    isOpen: folder.isOpen,
                    sortOrder: targetSortOrder,
                  },
                })

                yield* markFolderSynced(folder, created.sortOrder)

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
          const existingOrders = extractSortOrders(afterRemove.pages)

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
          const updatedVersions: Array<PageVersionEntry> = []

          const resolveExistingPage = (page: Page, targetSortOrder: number) =>
            Effect.gen(function* () {
              const existing = afterRemove.pages.get(page.id)

              if (existing !== undefined) return existing

              const previousDeleted = afterRemove.deletedPages.get(page.id)

              if (previousDeleted !== undefined) {
                const restored = yield* client.pages.restore({ params: { id: page.id } })

                const restoredEntry: SyncedPageEntry = {
                  title: restored.title,
                  folderId: restored.folderId,
                  sortOrder: restored.sortOrder,
                  version: restored.draftVersion,
                  docJson: previousDeleted.docJson,
                }

                yield* markPageSynced(page.id, restoredEntry)

                return restoredEntry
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

              return null
            })

          yield* Effect.forEach(snapshot.pages, (page) =>
            Effect.gen(function* () {
              const targetSortOrder = targetOrders.get(page.id) ?? 0
              const prev = yield* resolveExistingPage(page, targetSortOrder)

              if (prev === null || page.id === activePageId) return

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

              const saved = yield* persistPage({
                page,
                expectedVersion: prev.version,
                sortOrder: targetSortOrder,
                includeDoc: docChanged,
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

              return yield* persistPage({
                page: activePage,
                expectedVersion,
                sortOrder: activeSortOrder,
                includeDoc: true,
              }).pipe(
                Effect.map((saved) =>
                  WorkspaceSaveOutcome.cases.Synced.make({
                    pageId: saved.id,
                    draftVersion: saved.draftVersion,
                    ...(reconciled.updatedVersions.length > 0 && {
                      updatedVersions: reconciled.updatedVersions,
                    }),
                  }),
                ),
                Effect.catchTag("VersionConflictError", (conflict) =>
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

function extractSortOrders<Id extends string>(
  entries: ReadonlyMap<Id, { readonly sortOrder: number }>,
): Map<Id, number> {
  const orders = new Map<Id, number>()

  entries.forEach((entry, id) => {
    orders.set(id, entry.sortOrder)
  })

  return orders
}

function orderFoldersParentFirst(folders: ReadonlyArray<Folder>): ReadonlyArray<Folder> {
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const visited = new Set<FolderId>()
  const ordered: Array<Folder> = []

  const visit = (folder: Folder): void => {
    if (visited.has(folder.id)) return

    visited.add(folder.id)

    if (folder.parentId !== null) {
      const parent = byId.get(folder.parentId)

      if (parent !== undefined) {
        visit(parent)
      }
    }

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

  const firstInversionIndex = presentIds.findIndex(
    (id, index) =>
      index > 0 && existingOrders.get(presentIds[index - 1]!)! >= existingOrders.get(id)!,
  )

  if (firstInversionIndex === -1) {
    const placed = assignMissingOrders(orderedIds, existingOrders)

    if (placed !== null) return placed
  }

  if (firstInversionIndex !== -1) {
    const candidates = [presentIds[firstInversionIndex - 1]!, presentIds[firstInversionIndex]!]

    const placed = candidates.reduce<Map<Id, number> | null>((found, candidate) => {
      if (found !== null) return found

      const remaining = presentIds.filter((id) => id !== candidate)

      const isIncreasing = remaining.every(
        (id, index) =>
          index === 0 || existingOrders.get(remaining[index - 1]!)! < existingOrders.get(id)!,
      )

      if (!isIncreasing) return null

      const withoutMoved = new Map(existingOrders)
      withoutMoved.delete(candidate)

      return assignMissingOrders(orderedIds, withoutMoved)
    }, null)

    if (placed !== null) return placed
  }

  return new Map(orderedIds.map((id, index) => [id, index * SORT_ORDER_STEP]))
}

function assignMissingOrders<Id extends string>(
  orderedIds: ReadonlyArray<Id>,
  anchoredOrders: ReadonlyMap<Id, number>,
): Map<Id, number> | null {
  const nextAnchored = new Map<number, number>()

  orderedIds.reduceRight<number | null>((anchor, id, index) => {
    if (anchor !== null) {
      nextAnchored.set(index, anchor)
    }

    return anchoredOrders.get(id) ?? anchor
  }, null)

  const result = new Map<Id, number>()

  const placed = orderedIds.every((id, index) => {
    const existing = anchoredOrders.get(id)

    if (existing !== undefined) {
      result.set(id, existing)

      return true
    }

    const prev = index === 0 ? null : (result.get(orderedIds[index - 1]!) ?? null)
    const next = nextAnchored.get(index) ?? null

    const computed =
      prev === null
        ? next === null
          ? 0
          : next - SORT_ORDER_STEP
        : next === null
          ? prev + SORT_ORDER_STEP
          : Math.floor((prev + next) / 2)

    if ((prev !== null && computed <= prev) || (next !== null && computed >= next)) {
      return false
    }

    result.set(id, computed)

    return true
  })

  return placed ? result : null
}
