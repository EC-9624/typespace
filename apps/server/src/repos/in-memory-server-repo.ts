import { Effect, Layer, Ref } from "effect"
import {
  FolderId,
  type PageId,
  type WorkspaceId,
  defaultWorkspaceId,
  extractPlainText,
  seedFolders,
  seedPages,
} from "@typespace/shared/domain/document"
import {
  type CreateFolderInput,
  type CreatePageInput,
  FolderRecord,
  PageRecord,
  type SavePageInput,
  type UpdateFolderInput,
  WorkspaceTree,
} from "@typespace/shared/api/contracts"
import { FolderNotFoundError, PageNotFoundError } from "@typespace/shared/domain/workspace"
import { ServerRepoService } from "../services.ts"
import {
  FolderParentDecision,
  FolderUpdateOutcome,
  SaveOutcome,
  normalizePageCreation,
  pageRecordToMeta,
  resolveFolderParentMove,
  resolveFolderUpdateOutcome,
  resolveSaveOutcome,
} from "./repo-helpers.ts"

interface StoredFolder {
  readonly record: FolderRecord
  readonly deletedAt: string | null
}

interface StoredPage {
  readonly record: PageRecord
  readonly deletedAt: string | null
}

interface InMemoryState {
  readonly folders: ReadonlyArray<StoredFolder>
  readonly pages: ReadonlyArray<StoredPage>
}

export const InMemoryServerRepoLayer: Layer.Layer<ServerRepoService> = Layer.effect(
  ServerRepoService,
  Effect.gen(function* () {
    const stateRef = yield* Ref.make<InMemoryState>(makeInitialState())

    const getWorkspaceTree = Effect.fn("InMemoryServerRepo.getWorkspaceTree")(function* (
      workspaceId: WorkspaceId,
    ) {
      const state = yield* Ref.get(stateRef)

      const folders = state.folders
        .flatMap((entry) =>
          entry.deletedAt === null && entry.record.workspaceId === workspaceId
            ? [entry.record]
            : [],
        )
        .toSorted((a, b) => a.sortOrder - b.sortOrder)

      const pages = state.pages
        .flatMap((entry) =>
          entry.deletedAt === null && entry.record.workspaceId === workspaceId
            ? [pageRecordToMeta(entry.record)]
            : [],
        )
        .toSorted(
          (a, b) => a.sortOrder - b.sortOrder || b.updatedAt.localeCompare(a.updatedAt),
        )

      return WorkspaceTree.make({ folders, pages })
    })

    const getPage = Effect.fn("InMemoryServerRepo.getPage")(function* (id: PageId) {
      const state = yield* Ref.get(stateRef)

      const found = state.pages.find(
        (entry) => entry.record.id === id && entry.deletedAt === null,
      )

      if (!found) {
        return yield* new PageNotFoundError({ pageId: id })
      }

      return found.record
    })

    const createPage = Effect.fn("InMemoryServerRepo.createPage")(function* (
      input: CreatePageInput,
    ) {
      const normalized = normalizePageCreation(input)
      const now = new Date().toISOString()

      return yield* Ref.modify(stateRef, (state) => {
        const existing = state.pages.find((entry) => entry.record.id === normalized.id)

        if (existing && existing.deletedAt === null) {
          return [existing.record, state] as const
        }

        const record = PageRecord.make({
          id: normalized.id,
          workspaceId: input.workspaceId,
          folderId: input.folderId,
          kind: normalized.kind,
          title: normalized.title,
          sortOrder: input.sortOrder ?? nextSortOrder(state.pages, input.workspaceId),
          draftVersion: 1,
          updatedAt: now,
          draftDoc: normalized.doc,
          plainText: normalized.plainText,
        })

        const nextPages = existing
          ? state.pages.map((entry) =>
              entry.record.id === normalized.id ? { record, deletedAt: null } : entry,
            )
          : [...state.pages, { record, deletedAt: null }]

        return [record, { folders: state.folders, pages: nextPages }] as const
      })
    })

    const savePage = Effect.fn("InMemoryServerRepo.savePage")(function* (
      id: PageId,
      input: SavePageInput,
    ) {
      const now = new Date().toISOString()

      const outcome = yield* Ref.modify(stateRef, (state): readonly [SaveOutcome, InMemoryState] => {
        const current = state.pages.find(
          (entry) => entry.record.id === id && entry.deletedAt === null,
        )

        if (!current) {
          return [SaveOutcome.NotFound(), state]
        }

        if (current.record.draftVersion !== input.expectedVersion) {
          return [
            SaveOutcome.Conflict({
              serverVersion: current.record.draftVersion,
              serverDoc: current.record.draftDoc,
            }),
            state,
          ]
        }

        const nextVersion = input.expectedVersion + 1
        const nextFolderId = input.folderId !== undefined ? input.folderId : current.record.folderId
        const nextTitle = input.title ?? current.record.title
        const nextSortOrder = input.sortOrder ?? current.record.sortOrder
        const nextDoc = input.draftDoc ?? current.record.draftDoc
        const plainText = extractPlainText(nextDoc)

        const updatedRecord = PageRecord.make({
          ...current.record,
          folderId: nextFolderId,
          title: nextTitle,
          sortOrder: nextSortOrder,
          draftVersion: nextVersion,
          updatedAt: now,
          draftDoc: nextDoc,
          plainText,
        })

        const nextPages = state.pages.map((entry) =>
          entry.record.id === id ? { record: updatedRecord, deletedAt: null } : entry,
        )

        return [
          SaveOutcome.Saved({
            result: {
              id,
              draftVersion: nextVersion,
              updatedAt: now,
              workspaceId: current.record.workspaceId,
            },
          }),
          {
            folders: state.folders,
            pages: nextPages,
          },
        ]
      })

      return yield* resolveSaveOutcome(id, input.expectedVersion, outcome)
    })

    const softDeletePage = Effect.fn("InMemoryServerRepo.softDeletePage")(function* (id: PageId) {
      const now = new Date().toISOString()

      const deleted = yield* Ref.modify(stateRef, (state) => {
        const current = state.pages.find(
          (entry) => entry.record.id === id && entry.deletedAt === null,
        )

        if (!current) {
          return [null, state] as const
        }

        const updatedRecord = PageRecord.make({
          ...current.record,
          updatedAt: now,
        })

        return [
          {
            id,
            deletedAt: now,
            workspaceId: current.record.workspaceId,
          },
          {
            folders: state.folders,
            pages: state.pages.map((entry) =>
              entry.record.id === id ? { record: updatedRecord, deletedAt: now } : entry,
            ),
          },
        ] as const
      })

      if (deleted === null) {
        return yield* new PageNotFoundError({ pageId: id })
      }

      return deleted
    })

    const restorePage = Effect.fn("InMemoryServerRepo.restorePage")(function* (id: PageId) {
      const now = new Date().toISOString()

      const restored = yield* Ref.modify(stateRef, (state) => {
        const current = state.pages.find((entry) => entry.record.id === id)

        if (!current) {
          return [null, state] as const
        }

        const updatedRecord = PageRecord.make({
          ...current.record,
          updatedAt: now,
        })

        return [
          pageRecordToMeta(updatedRecord),
          {
            folders: state.folders,
            pages: state.pages.map((entry) =>
              entry.record.id === id ? { record: updatedRecord, deletedAt: null } : entry,
            ),
          },
        ] as const
      })

      if (restored === null) {
        return yield* new PageNotFoundError({ pageId: id })
      }

      return restored
    })

    const createFolder = Effect.fn("InMemoryServerRepo.createFolder")(function* (
      input: CreateFolderInput,
    ) {
      const id = input.id ?? FolderId.make(crypto.randomUUID())
      const now = new Date().toISOString()

      return yield* Ref.modify(stateRef, (state) => {
        const existing = state.folders.find((entry) => entry.record.id === id)

        if (existing && existing.deletedAt === null) {
          return [existing.record, state] as const
        }

        const requestedParentId = input.parentId ?? null

        const parentExists =
          requestedParentId !== null &&
          requestedParentId !== id &&
          state.folders.some(
            (entry) =>
              entry.deletedAt === null &&
              entry.record.workspaceId === input.workspaceId &&
              entry.record.id === requestedParentId,
          )

        const record = FolderRecord.make({
          id,
          workspaceId: input.workspaceId,
          parentId: parentExists ? requestedParentId : null,
          name: input.name,
          sortOrder: nextSortOrder(state.folders, input.workspaceId),
          isOpen: true,
          updatedAt: now,
        })

        const nextFolders = existing
          ? state.folders.map((entry) =>
              entry.record.id === id ? { record, deletedAt: null } : entry,
            )
          : [...state.folders, { record, deletedAt: null }]

        return [record, { folders: nextFolders, pages: state.pages }] as const
      })
    })

    const updateFolder = Effect.fn("InMemoryServerRepo.updateFolder")(function* (
      id: FolderId,
      input: UpdateFolderInput,
    ) {
      const now = new Date().toISOString()

      const outcome = yield* Ref.modify(
        stateRef,
        (state): readonly [FolderUpdateOutcome, InMemoryState] => {
          const current = state.folders.find(
            (entry) => entry.record.id === id && entry.deletedAt === null,
          )

          if (!current) {
            return [FolderUpdateOutcome.NotFound({ folderId: id }), state]
          }

          const workspaceFolders =
            input.parentId !== undefined
              ? state.folders.flatMap((entry) =>
                  entry.deletedAt === null &&
                  entry.record.workspaceId === current.record.workspaceId
                    ? [entry.record]
                    : [],
                )
              : []

          const parentDecision = resolveFolderParentMove(
            workspaceFolders,
            id,
            current.record.parentId,
            input.parentId,
          )

          return FolderParentDecision.$match(parentDecision, {
            MissingParent: (missing) =>
              [FolderUpdateOutcome.NotFound({ folderId: missing.folderId }), state] as const,
            Apply: (decision) => {
              const updatedRecord = FolderRecord.make({
                ...current.record,
                parentId: decision.parentId,
                name: input.name ?? current.record.name,
                sortOrder: input.sortOrder ?? current.record.sortOrder,
                isOpen: input.isOpen ?? current.record.isOpen,
                updatedAt: now,
              })

              return [
                FolderUpdateOutcome.Updated({ record: updatedRecord }),
                {
                  folders: state.folders.map((entry) =>
                    entry.record.id === id ? { record: updatedRecord, deletedAt: null } : entry,
                  ),
                  pages: state.pages,
                },
              ] as const
            },
          })
        },
      )

      return yield* resolveFolderUpdateOutcome(outcome)
    })

    const deleteFolder = Effect.fn("InMemoryServerRepo.deleteFolder")(function* (id: FolderId) {
      const now = new Date().toISOString()

      const deleted = yield* Ref.modify(stateRef, (state) => {
        const current = state.folders.find(
          (entry) => entry.record.id === id && entry.deletedAt === null,
        )

        if (!current) {
          return [null, state] as const
        }

        const nextParentId = current.record.parentId === id ? null : current.record.parentId

        const nextFolders = state.folders.map((entry) => {
          if (entry.record.id === id) {
            return {
              record: FolderRecord.make({
                ...entry.record,
                updatedAt: now,
              }),
              deletedAt: now,
            }
          }

          if (entry.deletedAt !== null || entry.record.parentId !== id) {
            return entry
          }

          return {
            deletedAt: null,
            record: FolderRecord.make({
              ...entry.record,
              parentId: nextParentId,
              updatedAt: now,
            }),
          }
        })

        const nextPages = state.pages.map((entry) => {
          if (entry.deletedAt !== null || entry.record.folderId !== id) {
            return entry
          }

          return {
            deletedAt: null,
            record: PageRecord.make({
              ...entry.record,
              folderId: nextParentId,
              updatedAt: now,
            }),
          }
        })

        return [
          {
            id,
            deletedAt: now,
            workspaceId: current.record.workspaceId,
          },
          {
            folders: nextFolders,
            pages: nextPages,
          },
        ] as const
      })

      if (deleted === null) {
        return yield* new FolderNotFoundError({ folderId: id })
      }

      return deleted
    })

    return ServerRepoService.of({
      getWorkspaceTree,
      getPage,
      createPage,
      savePage,
      softDeletePage,
      restorePage,
      createFolder,
      updateFolder,
      deleteFolder,
    })
  }),
)

function nextSortOrder(
  entries: ReadonlyArray<{
    readonly deletedAt: string | null
    readonly record: { readonly workspaceId: WorkspaceId; readonly sortOrder: number }
  }>,
  workspaceId: WorkspaceId,
): number {
  const activeSortOrders = entries.flatMap((entry) =>
    entry.deletedAt === null && entry.record.workspaceId === workspaceId
      ? [entry.record.sortOrder]
      : [],
  )

  return activeSortOrders.length > 0 ? Math.max(...activeSortOrders) + 1 : 0
}

function makeInitialState(): InMemoryState {
  const now = new Date().toISOString()

  const initialFolders: ReadonlyArray<StoredFolder> = seedFolders.map((folder, index) => ({
    record: FolderRecord.make({
      id: folder.id,
      workspaceId: defaultWorkspaceId,
      parentId: folder.parentId,
      name: folder.name,
      sortOrder: index,
      isOpen: folder.isOpen,
      updatedAt: now,
    }),
    deletedAt: null,
  }))

  const initialPages: ReadonlyArray<StoredPage> = seedPages.map((page, index) => ({
    record: PageRecord.make({
      id: page.id,
      workspaceId: defaultWorkspaceId,
      folderId: page.folderId,
      kind: page.kind,
      title: page.title,
      sortOrder: index,
      draftVersion: 1,
      updatedAt: now,
      draftDoc: page.doc,
      plainText: extractPlainText(page.doc),
    }),
    deletedAt: null,
  }))

  return {
    folders: initialFolders,
    pages: initialPages,
  }
}
