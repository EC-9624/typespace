import { Effect, Layer, Option, Ref, Result, Schema, Semaphore } from "effect"
import type { FolderRecord, PageRecord } from "../../shared/api/contracts.ts"
import {
  Folder,
  type FolderId,
  Page,
  type PageId,
  TypespaceDoc,
  type WorkspaceId,
  defaultWorkspaceId,
} from "../../shared/domain/document.ts"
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
} from "../../shared/domain/workspace.ts"
import { TypespaceApiClient } from "./api-client.ts"

const LOAD_PAGE_CONCURRENCY = 8
const SORT_ORDER_STEP = 1024

const isSameDoc = Schema.toEquivalence(TypespaceDoc)

interface SyncedFolderEntry {
  readonly folder: Folder
  readonly sortOrder: number
}

interface SyncedPageEntry {
  readonly title: string
  readonly folderId: FolderId | null
  readonly sortOrder: number
  readonly version: number
  readonly doc: TypespaceDoc
}

interface SyncState {
  readonly hasHydrated: boolean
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
        hasHydrated: false,
        folders: new Map(),
        pages: new Map(),
        deletedPages: new Map(),
      })

      const mutex = yield* Semaphore.make(1)

      const markFolderRemoved = (folderId: FolderId) =>
        Ref.update(syncRef, (current) => removeFolderFromSyncState(current, folderId))

      const markFolderSynced = (folder: Folder, sortOrder: number) =>
        Ref.update(syncRef, (current) => upsertFolderInSyncState(current, folder, sortOrder))

      const markPageRemoved = (pageId: PageId, softDeleted: boolean) =>
        Ref.update(syncRef, (current) => removePageFromSyncState(current, pageId, softDeleted))

      const markPageSynced = (pageId: PageId, entry: SyncedPageEntry) =>
        Ref.update(syncRef, (current) => upsertPageInSyncState(current, pageId, entry))

      const persistLocalBufferBestEffort = (snapshot: WorkspaceSnapshot, context: string) =>
        localBuffer.save(snapshot).pipe(
          Effect.catchTag("WorkspaceStorageError", (cause) =>
            Effect.logWarning(`${context} failed to persist local buffer`, cause),
          ),
        )

      const fetchPagesIgnoringMissing = (pageIds: ReadonlyArray<PageId>) =>
        Effect.forEach(
          pageIds,
          (id) =>
            client.pages.get({ params: { id } }).pipe(
              Effect.asSome,
              Effect.catchTag("PageNotFoundError", (err) =>
                Effect.logWarning("HttpWorkspaceSync skipped remotely deleted page", err).pipe(
                  Effect.as(Option.none<PageRecord>()),
                ),
              ),
            ),
          { concurrency: LOAD_PAGE_CONCURRENCY },
        ).pipe(
          Effect.map((entries) =>
            entries.flatMap((entry) => (Option.isSome(entry) ? [entry.value] : [])),
          ),
        )

      const persistPage = Effect.fn("HttpWorkspaceSync.persistPage")(function* (args: {
        readonly page: Page
        readonly expectedVersion: number
        readonly sortOrder: number
        readonly includeDoc: boolean
        readonly includeFolderId: boolean
        readonly includeTitle: boolean
        readonly includeSortOrder: boolean
        readonly fallbackFolderId: FolderId | null
      }) {
        const basePayload = {
          expectedVersion: args.expectedVersion,
          ...(args.includeTitle && { title: args.page.title }),
          ...(args.includeSortOrder && { sortOrder: args.sortOrder }),
          ...(args.includeDoc && { draftDoc: args.page.doc }),
        }

        const payload = {
          ...basePayload,
          ...(args.includeFolderId && { folderId: args.page.folderId }),
        }

        const savedResult = yield* client.pages
          .save({
            params: { id: args.page.id },
            payload,
          })
          .pipe(
            Effect.map((saved) => ({ saved, retriedWithoutFolder: false })),
            Effect.catchTag("FolderNotFoundError", (err) =>
              Effect.gen(function* () {
                yield* Effect.logWarning(
                  "HttpWorkspaceSync.persistPage target folder missing remotely; retrying without folderId",
                  err,
                )

                if (args.page.folderId !== null) {
                  yield* markFolderRemoved(args.page.folderId)
                }

                const retried = yield* client.pages.save({
                  params: { id: args.page.id },
                  payload: basePayload,
                })

                return { saved: retried, retriedWithoutFolder: true }
              }),
            ),
            Effect.tapErrorTag("PageNotFoundError", () => markPageRemoved(args.page.id, false)),
          )

        const syncedFolderId = savedResult.retriedWithoutFolder
          ? ((yield* Ref.get(syncRef)).pages.get(args.page.id)?.folderId ?? null)
          : args.includeFolderId
            ? args.page.folderId
            : args.fallbackFolderId

        yield* markPageSynced(args.page.id, {
          title: args.page.title,
          folderId: syncedFolderId,
          sortOrder: args.sortOrder,
          version: savedResult.saved.draftVersion,
          doc: args.page.doc,
        })

        return savedResult.saved
      })

      const hydrateMatchingEntities = Effect.fn("HttpWorkspaceSync.hydrateMatchingEntities")(
        function* (snapshot: WorkspaceSnapshot) {
          const tree = yield* client.workspaces.getTree({ params: { wsId: workspaceId } })
          const localFolderIds = new Set(snapshot.folders.map((folder) => folder.id))
          const localPagesById = new Map(snapshot.pages.map((page) => [page.id, page]))

          const matchingFolders = tree.folders.filter((record) => localFolderIds.has(record.id))

          const matchingPageIds = tree.pages.flatMap((meta) =>
            localPagesById.has(meta.id) ? [meta.id] : [],
          )

          const pageRecords = yield* fetchPagesIgnoringMissing(matchingPageIds)

          const seededFolders = new Map<FolderId, SyncedFolderEntry>(
            matchingFolders.map((record) => [
              record.id,
              { folder: toDomainFolder(record), sortOrder: record.sortOrder },
            ]),
          )

          const seededPages = new Map<PageId, SyncedPageEntry>(
            pageRecords.map((record) => {
              const localPage = localPagesById.get(record.id)

              const isUnchanged =
                localPage !== undefined &&
                localPage.title === record.title &&
                localPage.folderId === record.folderId &&
                !hasPageDocChanged(record.draftDoc, localPage.doc)

              // Avoid silently adopting bumped remote versions for offline-diverged non-active pages.
              const baselineVersion = isUnchanged ? record.draftVersion : 1

              return [
                record.id,
                {
                  title: record.title,
                  folderId: record.folderId,
                  sortOrder: record.sortOrder,
                  version: baselineVersion,
                  doc: record.draftDoc,
                },
              ]
            }),
          )

          const hasExtraRemoteEntities =
            matchingFolders.length < tree.folders.length ||
            matchingPageIds.length < tree.pages.length

          yield* Ref.set(syncRef, {
            hasHydrated: !hasExtraRemoteEntities,
            folders: seededFolders,
            pages: seededPages,
            deletedPages: new Map(),
          })
        },
      )

      const load = Semaphore.withPermit(mutex)(
        Effect.gen(function* () {
          const currentState = yield* Ref.get(syncRef)

          const localSnapshot: WorkspaceSnapshot | null = yield* localBuffer.load.pipe(
            Effect.map(Option.getOrNull),
            Effect.catchTag("WorkspaceStorageError", (cause) =>
              Effect.logWarning("HttpWorkspaceSync.load failed to read local buffer", cause).pipe(
                Effect.as(null),
              ),
            ),
          )

          const serverAttempt = yield* client.workspaces
            .getTree({ params: { wsId: workspaceId } })
            .pipe(
              Effect.flatMap((tree) =>
                fetchPagesIgnoringMissing(tree.pages.map((meta) => meta.id)).pipe(
                  Effect.map((pageRecords) => ({ tree, pageRecords })),
                ),
              ),
              Effect.result,
            )

          if (Result.isFailure(serverAttempt)) {
            const cause = serverAttempt.failure

            if (!currentState.hasHydrated) {
              yield* Effect.logWarning(
                "HttpWorkspaceSync.load server unreachable before hydration; falling back to local buffer",
                cause,
              )

              return WorkspaceLoadResult.make({ snapshot: localSnapshot, versions: [] })
            }

            yield* Effect.logWarning(
              "HttpWorkspaceSync.load server unreachable after hydration",
              cause,
            )

            return yield* new WorkspaceStorageError({ operation: "http.loadWorkspace", cause })
          }

          const tree = serverAttempt.success.tree
          const pageRecords = serverAttempt.success.pageRecords

          const nextFolders = new Map<FolderId, SyncedFolderEntry>(
            tree.folders.map((record) => [
              record.id,
              { folder: toDomainFolder(record), sortOrder: record.sortOrder },
            ]),
          )

          const folders = Array.from(nextFolders.values(), (entry) => entry.folder)
          const pages = pageRecords.map(toDomainPage)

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
                doc: record.draftDoc,
              },
            ]),
          )

          yield* Ref.set(syncRef, {
            hasHydrated: true,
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

          yield* persistLocalBufferBestEffort(snapshot, "HttpWorkspaceSync.load")

          return WorkspaceLoadResult.make({ snapshot, versions })
        }),
      ).pipe(Effect.withSpan("HttpWorkspaceSync.load"))

      const reconcileFolders = Effect.fn("HttpWorkspaceSync.reconcileFolders")(function* (
        snapshot: WorkspaceSnapshot,
      ) {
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
            const current = yield* Ref.get(syncRef)
            const prev = current.folders.get(folder.id)
            const safeName = Schema.NonEmptyString.make(folder.name.trim() || "Untitled")
            const targetSortOrder = targetOrders.get(folder.id) ?? 0

            const updateExistingFolder = (parentId: FolderId | null) =>
              client.folders
                .update({
                  params: { id: folder.id },
                  payload: {
                    name: safeName,
                    parentId,
                    isOpen: folder.isOpen,
                    sortOrder: targetSortOrder,
                  },
                })
                .pipe(
                  Effect.tap((updated) =>
                    markFolderSynced(toDomainFolder(updated), updated.sortOrder),
                  ),
                )

            if (!prev) {
              const created = yield* client.folders
                .create({
                  payload: {
                    id: folder.id,
                    workspaceId,
                    name: safeName,
                    parentId: folder.parentId,
                    isOpen: folder.isOpen,
                    sortOrder: targetSortOrder,
                  },
                })
                .pipe(
                  Effect.catchTag("EntityConflictError", () =>
                    updateExistingFolder(folder.parentId),
                  ),
                )

              yield* markFolderSynced(toDomainFolder(created), created.sortOrder)

              return
            }

            if (
              prev.folder.name === folder.name &&
              prev.folder.parentId === folder.parentId &&
              prev.folder.isOpen === folder.isOpen &&
              prev.sortOrder === targetSortOrder
            ) {
              return
            }

            yield* updateExistingFolder(folder.parentId).pipe(
              Effect.catchTag("FolderNotFoundError", (err) =>
                Effect.gen(function* () {
                  yield* Effect.logWarning(
                    "HttpWorkspaceSync.reconcileFolders missing remote folder",
                    err,
                  )

                  if (err.folderId === folder.id) {
                    yield* markFolderRemoved(folder.id)

                    return
                  }

                  if (folder.parentId !== null) {
                    yield* markFolderRemoved(folder.parentId)
                  }

                  yield* updateExistingFolder(null).pipe(
                    Effect.catchTag("FolderNotFoundError", () => markFolderRemoved(folder.id)),
                  )
                }),
              ),
            )
          }),
        )
      })

      const reconcilePages = Effect.fn("HttpWorkspaceSync.reconcilePages")(function* (
        snapshot: WorkspaceSnapshot,
        activePageId: PageId,
      ) {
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

        const newlyCreated = new Map<PageId, number>()
        const updatedVersions: Array<PageVersionEntry> = []

        const resolveExistingPage = (page: Page, targetSortOrder: number) =>
          Effect.gen(function* () {
            const existing = afterRemove.pages.get(page.id)

            if (existing !== undefined) return { entry: existing, restored: false }

            const previousDeleted = afterRemove.deletedPages.get(page.id)

            if (previousDeleted !== undefined) {
              const restored = yield* client.pages
                .restore({ params: { id: page.id } })
                .pipe(
                  Effect.catchTag("PageNotFoundError", (err) =>
                    Effect.logWarning(
                      "HttpWorkspaceSync.reconcilePages restore target missing; recreating page",
                      err,
                    ).pipe(Effect.as(null)),
                  ),
                )

              if (restored !== null) {
                const restoredEntry: SyncedPageEntry = {
                  title: restored.title,
                  folderId: restored.folderId,
                  sortOrder: restored.sortOrder,
                  version: restored.draftVersion,
                  doc: previousDeleted.doc,
                }

                yield* markPageSynced(page.id, restoredEntry)

                return { entry: restoredEntry, restored: true }
              }

              yield* markPageRemoved(page.id, false)
            }

            const created = yield* client.pages
              .create({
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
              .pipe(
                Effect.catchTag("EntityConflictError", () =>
                  client.pages.get({ params: { id: page.id } }).pipe(
                    Effect.flatMap((remote) =>
                      Effect.fail(
                        new VersionConflictError({
                          pageId: remote.id,
                          expectedVersion: 1,
                          serverVersion: remote.draftVersion,
                          serverDoc: remote.draftDoc,
                        }),
                      ),
                    ),
                  ),
                ),
              )

            yield* markPageSynced(page.id, {
              title: created.title,
              folderId: created.folderId,
              sortOrder: created.sortOrder,
              version: created.draftVersion,
              doc: created.draftDoc,
            })

            newlyCreated.set(page.id, created.draftVersion)

            if (page.id !== activePageId) {
              updatedVersions.push(
                PageVersionEntry.make({ pageId: created.id, version: created.draftVersion }),
              )
            }

            return { entry: null, restored: false }
          })

        yield* Effect.forEach(snapshot.pages, (page) =>
          Effect.gen(function* () {
            const targetSortOrder = targetOrders.get(page.id) ?? 0
            const resolved = yield* resolveExistingPage(page, targetSortOrder)
            const prev = resolved.entry

            if (prev === null || page.id === activePageId) return

            const docChanged = hasPageDocChanged(prev.doc, page.doc)
            const titleChanged = prev.title !== page.title
            const folderChanged = prev.folderId !== page.folderId
            const sortOrderChanged = prev.sortOrder !== targetSortOrder

            if (!docChanged && !titleChanged && !folderChanged && !sortOrderChanged) {
              if (resolved.restored) {
                updatedVersions.push(
                  PageVersionEntry.make({ pageId: page.id, version: prev.version }),
                )
              }

              return
            }

            const saved = yield* persistPage({
              page,
              expectedVersion: prev.version,
              sortOrder: targetSortOrder,
              includeDoc: docChanged,
              includeFolderId: folderChanged,
              includeTitle: titleChanged,
              includeSortOrder: sortOrderChanged,
              fallbackFolderId: prev.folderId,
            }).pipe(
              Effect.catchTag("PageNotFoundError", (err) =>
                Effect.logWarning(
                  "HttpWorkspaceSync.reconcilePages skipped remotely deleted non-active page",
                  err,
                ).pipe(Effect.as(null)),
              ),
            )

            if (saved !== null) {
              updatedVersions.push(
                PageVersionEntry.make({ pageId: saved.id, version: saved.draftVersion }),
              )
            }
          }),
        )

        return { newlyCreated, targetOrders, updatedVersions }
      })

      const save = Effect.fn("HttpWorkspaceSync.save")(function* (args: {
        readonly snapshot: WorkspaceSnapshot
        readonly pageId: PageId
        readonly expectedVersion: number
      }) {
        yield* persistLocalBufferBestEffort(args.snapshot, "HttpWorkspaceSync.save")

        return yield* Semaphore.withPermit(mutex)(
          Effect.gen(function* () {
            const stateBeforeSave = yield* Ref.get(syncRef)

            if (!stateBeforeSave.hasHydrated) {
              yield* hydrateMatchingEntities(args.snapshot)
            }

            yield* reconcileFolders(args.snapshot)
            const reconciled = yield* reconcilePages(args.snapshot, args.pageId)
            const activePage = args.snapshot.pages.find((page) => page.id === args.pageId)

            if (!activePage) {
              return WorkspaceSaveOutcome.cases.LocalSaved.make({})
            }

            const createdVersion = reconciled.newlyCreated.get(activePage.id)

            if (createdVersion !== undefined) {
              return makeSyncedOutcome(activePage.id, createdVersion, reconciled.updatedVersions)
            }

            const stateAfterReconcile = yield* Ref.get(syncRef)
            const syncedActive = stateAfterReconcile.pages.get(activePage.id)
            const activeSortOrder = reconciled.targetOrders.get(activePage.id) ?? 0

            if (syncedActive !== undefined) {
              const docChanged = hasPageDocChanged(syncedActive.doc, activePage.doc)
              const titleChanged = syncedActive.title !== activePage.title
              const folderChanged = syncedActive.folderId !== activePage.folderId
              const sortOrderChanged = syncedActive.sortOrder !== activeSortOrder
              const forceOverwrite = args.expectedVersion > syncedActive.version

              if (
                !docChanged &&
                !titleChanged &&
                !folderChanged &&
                !sortOrderChanged &&
                !forceOverwrite
              ) {
                return makeSyncedOutcome(
                  activePage.id,
                  syncedActive.version,
                  reconciled.updatedVersions,
                )
              }

              const saved = yield* persistPage({
                page: activePage,
                expectedVersion: args.expectedVersion,
                sortOrder: activeSortOrder,
                includeDoc: docChanged || forceOverwrite,
                includeFolderId: folderChanged,
                includeTitle: titleChanged || forceOverwrite,
                includeSortOrder: sortOrderChanged,
                fallbackFolderId: syncedActive.folderId,
              })

              return makeSyncedOutcome(saved.id, saved.draftVersion, reconciled.updatedVersions)
            }

            const saved = yield* persistPage({
              page: activePage,
              expectedVersion: args.expectedVersion,
              sortOrder: activeSortOrder,
              includeDoc: true,
              includeFolderId: true,
              includeTitle: true,
              includeSortOrder: true,
              fallbackFolderId: activePage.folderId,
            })

            return makeSyncedOutcome(saved.id, saved.draftVersion, reconciled.updatedVersions)
          }).pipe(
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
            Effect.mapError(
              (cause) => new WorkspaceStorageError({ operation: "http.saveWorkspace", cause }),
            ),
          ),
        )
      })

      return WorkspaceSyncService.of({ load, save })
    }),
  )
}

function makeSyncedOutcome(
  pageId: PageId,
  draftVersion: number,
  updatedVersions: ReadonlyArray<PageVersionEntry>,
): WorkspaceSaveOutcome {
  return WorkspaceSaveOutcome.cases.Synced.make({
    pageId,
    draftVersion,
    ...(updatedVersions.length > 0 && { updatedVersions: [...updatedVersions] }),
  })
}

function hasPageDocChanged(previousDoc: TypespaceDoc, nextDoc: TypespaceDoc): boolean {
  return previousDoc !== nextDoc && !isSameDoc(previousDoc, nextDoc)
}

function toDomainFolder(record: FolderRecord): Folder {
  return Folder.make({
    id: record.id,
    parentId: record.parentId,
    name: record.name,
    isOpen: record.isOpen,
  })
}

function toDomainPage(record: PageRecord): Page {
  return Page.make({
    id: record.id,
    folderId: record.folderId,
    kind: record.kind,
    title: record.title,
    doc: record.draftDoc,
  })
}

function removeFolderFromSyncState(current: SyncState, folderId: FolderId): SyncState {
  const folders = new Map(current.folders)
  const pages = new Map(current.pages)
  const removed = folders.get(folderId)

  const nextParentId =
    removed !== undefined && removed.folder.parentId !== folderId ? removed.folder.parentId : null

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
}

function upsertFolderInSyncState(
  current: SyncState,
  folder: Folder,
  sortOrder: number,
): SyncState {
  const folders = new Map(current.folders)
  folders.set(folder.id, { folder, sortOrder })

  return { ...current, folders }
}

function removePageFromSyncState(
  current: SyncState,
  pageId: PageId,
  softDeleted: boolean,
): SyncState {
  const pages = new Map(current.pages)
  const deletedPages = new Map(current.deletedPages)
  const previous = pages.get(pageId)
  pages.delete(pageId)

  if (softDeleted && previous !== undefined) {
    deletedPages.set(pageId, previous)
  }

  return { ...current, pages, deletedPages }
}

function upsertPageInSyncState(
  current: SyncState,
  pageId: PageId,
  entry: SyncedPageEntry,
): SyncState {
  const pages = new Map(current.pages)
  const deletedPages = new Map(current.deletedPages)
  pages.set(pageId, entry)
  deletedPages.delete(pageId)

  return { ...current, pages, deletedPages }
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
  const present = orderedIds.flatMap((id) => {
    const order = existingOrders.get(id)

    return order !== undefined ? [{ id, order }] : []
  })

  const firstInversionIndex = findFirstInversionIndex(present)

  if (firstInversionIndex === -1) {
    const placed = assignMissingOrders(orderedIds, existingOrders)

    if (placed !== null) return placed
  }

  if (firstInversionIndex !== -1) {
    const prevEntry = present[firstInversionIndex - 1]
    const currEntry = present[firstInversionIndex]

    const candidates = [
      ...(prevEntry !== undefined ? [prevEntry.id] : []),
      ...(currEntry !== undefined ? [currEntry.id] : []),
    ]

    const placed = candidates.reduce<Map<Id, number> | null>((found, candidate) => {
      if (found !== null) return found

      const remaining = present.filter((entry) => entry.id !== candidate)

      if (findFirstInversionIndex(remaining) !== -1) return null

      const withoutMoved = new Map(existingOrders)
      withoutMoved.delete(candidate)

      return assignMissingOrders(orderedIds, withoutMoved)
    }, null)

    if (placed !== null) return placed
  }

  return new Map(orderedIds.map((id, index) => [id, index * SORT_ORDER_STEP]))
}

function findFirstInversionIndex(entries: ReadonlyArray<{ readonly order: number }>): number {
  return entries.findIndex((entry, index) => {
    const prev = entries[index - 1]

    return prev !== undefined && prev.order >= entry.order
  })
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

    const prevId = index > 0 ? orderedIds[index - 1] : undefined
    const prev = prevId !== undefined ? (result.get(prevId) ?? null) : null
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
