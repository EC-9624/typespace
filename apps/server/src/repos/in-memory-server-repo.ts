import { Effect, Layer, Option, Ref } from "effect"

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
  type PageMeta,
  PageRecord,
  type SavePageInput,
  SavePageResult,
  SoftDeleteResult,
  type UpdateFolderInput,
  WorkspaceTree,
} from "@typespace/shared/api/contracts"

import {
  FolderNotFoundError,
  PageNotFoundError,
  VersionConflictError,
} from "@typespace/shared/domain/workspace"

import { type RepoSoftDeleteResult, ServerRepoService } from "../services.ts"

import {
  SaveOutcome,
  normalizePageCreation,
  pageRecordToMeta,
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

        const activeSortOrders = state.pages.flatMap((entry) =>
          entry.deletedAt === null && entry.record.workspaceId === input.workspaceId
            ? [entry.record.sortOrder]
            : [],
        )

        const maxSortOrder =
          activeSortOrders.length > 0 ? Math.max(...activeSortOrders) : -1

        const record = PageRecord.make({
          id: normalized.id,
          workspaceId: input.workspaceId,
          folderId: input.folderId,
          title: normalized.title,
          sortOrder: input.sortOrder ?? maxSortOrder + 1,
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

        const nextState: InMemoryState = {
          folders: state.folders,
          pages: nextPages,
        }

        return [record, nextState] as const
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

        const nextFolderId =
          input.folderId !== undefined ? input.folderId : current.record.folderId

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
              ...SavePageResult.make({
                id,
                draftVersion: nextVersion,
                updatedAt: now,
              }),
              workspaceId: current.record.workspaceId,
            },
          }),
          {
            folders: state.folders,
            pages: nextPages,
          },
        ]
      })

      return yield* SaveOutcome.$match(outcome, {
        Saved: (saved) => Effect.succeed(saved.result),
        NotFound: () => Effect.fail(new PageNotFoundError({ pageId: id })),
        Conflict: (conflict) =>
          Effect.fail(
            new VersionConflictError({
              pageId: id,
              expectedVersion: input.expectedVersion,
              serverVersion: conflict.serverVersion,
              serverDoc: conflict.serverDoc,
            }),
          ),
      })
    })

    const softDeletePage = Effect.fn("InMemoryServerRepo.softDeletePage")(function* (id: PageId) {
      const now = new Date().toISOString()

      const deletedOption = yield* Ref.modify(stateRef, (state) => {
        const current = state.pages.find(
          (entry) => entry.record.id === id && entry.deletedAt === null,
        )

        if (!current) {
          return [Option.none<RepoSoftDeleteResult>(), state] as const
        }

        const updatedRecord = PageRecord.make({
          ...current.record,
          updatedAt: now,
        })

        return [
          Option.some({
            ...SoftDeleteResult.make({ id, deletedAt: now }),
            workspaceId: current.record.workspaceId,
          }),
          {
            folders: state.folders,
            pages: state.pages.map((entry) =>
              entry.record.id === id ? { record: updatedRecord, deletedAt: now } : entry,
            ),
          },
        ] as const
      })

      if (Option.isNone(deletedOption)) {
        return yield* new PageNotFoundError({ pageId: id })
      }

      return deletedOption.value
    })

    const restorePage = Effect.fn("InMemoryServerRepo.restorePage")(function* (id: PageId) {
      const now = new Date().toISOString()

      const restoredOption = yield* Ref.modify(stateRef, (state) => {
        const current = state.pages.find((entry) => entry.record.id === id)

        if (!current) {
          return [Option.none<PageMeta>(), state] as const
        }

        const updatedRecord = PageRecord.make({
          ...current.record,
          updatedAt: now,
        })

        return [
          Option.some(pageRecordToMeta(updatedRecord)),
          {
            folders: state.folders,
            pages: state.pages.map((entry) =>
              entry.record.id === id ? { record: updatedRecord, deletedAt: null } : entry,
            ),
          },
        ] as const
      })

      if (Option.isNone(restoredOption)) {
        return yield* new PageNotFoundError({ pageId: id })
      }

      return restoredOption.value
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

        const activeSortOrders = state.folders.flatMap((entry) =>
          entry.deletedAt === null && entry.record.workspaceId === input.workspaceId
            ? [entry.record.sortOrder]
            : [],
        )

        const maxSortOrder =
          activeSortOrders.length > 0 ? Math.max(...activeSortOrders) : -1

        const record = FolderRecord.make({
          id,
          workspaceId: input.workspaceId,
          parentId: input.parentId ?? null,
          name: input.name,
          sortOrder: maxSortOrder + 1,
          isOpen: true,
          updatedAt: now,
        })

        const nextFolders = existing
          ? state.folders.map((entry) =>
              entry.record.id === id ? { record, deletedAt: null } : entry,
            )
          : [...state.folders, { record, deletedAt: null }]

        return [
          record,
          {
            folders: nextFolders,
            pages: state.pages,
          },
        ] as const
      })
    })

    const updateFolder = Effect.fn("InMemoryServerRepo.updateFolder")(function* (
      id: FolderId,
      input: UpdateFolderInput,
    ) {
      const now = new Date().toISOString()

      const updatedOption = yield* Ref.modify(stateRef, (state) => {
        const current = state.folders.find(
          (entry) => entry.record.id === id && entry.deletedAt === null,
        )

        if (!current) {
          return [Option.none<FolderRecord>(), state] as const
        }

        const updatedRecord = FolderRecord.make({
          ...current.record,
          name: input.name ?? current.record.name,
          sortOrder: input.sortOrder ?? current.record.sortOrder,
          isOpen: input.isOpen ?? current.record.isOpen,
          updatedAt: now,
        })

        return [
          Option.some(updatedRecord),
          {
            folders: state.folders.map((entry) =>
              entry.record.id === id ? { record: updatedRecord, deletedAt: null } : entry,
            ),
            pages: state.pages,
          },
        ] as const
      })

      if (Option.isNone(updatedOption)) {
        return yield* new FolderNotFoundError({ folderId: id })
      }

      return updatedOption.value
    })

    const deleteFolder = Effect.fn("InMemoryServerRepo.deleteFolder")(function* (id: FolderId) {
      const now = new Date().toISOString()

      const deletedOption = yield* Ref.modify(stateRef, (state) => {
        const current = state.folders.find(
          (entry) => entry.record.id === id && entry.deletedAt === null,
        )

        if (!current) {
          return [Option.none<RepoSoftDeleteResult>(), state] as const
        }

        const updatedFolder = FolderRecord.make({
          ...current.record,
          updatedAt: now,
        })

        const nextFolders = state.folders.map((entry) =>
          entry.record.id === id ? { record: updatedFolder, deletedAt: now } : entry,
        )

        const nextPages = state.pages.map((entry) => {
          if (entry.deletedAt !== null || entry.record.folderId !== id) {
            return entry
          }

          return {
            deletedAt: null,
            record: PageRecord.make({
              ...entry.record,
              folderId: null,
              updatedAt: now,
            }),
          }
        })

        return [
          Option.some({
            ...SoftDeleteResult.make({ id, deletedAt: now }),
            workspaceId: current.record.workspaceId,
          }),
          {
            folders: nextFolders,
            pages: nextPages,
          },
        ] as const
      })

      if (Option.isNone(deletedOption)) {
        return yield* new FolderNotFoundError({ folderId: id })
      }

      return deletedOption.value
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

function makeInitialState(): InMemoryState {
  const now = new Date().toISOString()

  const initialFolders: ReadonlyArray<StoredFolder> = seedFolders.map((folder, index) => ({
    record: FolderRecord.make({
      id: folder.id,
      workspaceId: defaultWorkspaceId,
      parentId: null,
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
