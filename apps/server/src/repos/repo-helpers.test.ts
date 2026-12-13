import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import {
  Folder,
  FolderId,
  PageId,
  TypespaceDoc,
  defaultWorkspaceId,
} from "@typespace/shared/domain/document"
import { defaultFileKind } from "@typespace/shared/domain/file-kinds"
import { FolderRecord, PageRecord } from "@typespace/shared/api/contracts"
import {
  FolderNotFoundError,
  PageNotFoundError,
  VersionConflictError,
  WorkspaceStorageError,
} from "@typespace/shared/domain/workspace"
import {
  FolderParentDecision,
  FolderUpdateOutcome,
  SaveOutcome,
  normalizePageCreation,
  pageRecordToMeta,
  resolveFolderParentMove,
  resolveFolderUpdateOutcome,
  resolveSaveOutcome,
  tryStorage,
} from "./repo-helpers.ts"

describe("SaveOutcome", () => {
  it("constructs tagged variants for save outcomes", () => {
    const notFound = SaveOutcome.NotFound()

    expect(SaveOutcome.$is("NotFound")(notFound)).toBe(true)
  })
})

describe("FolderParentDecision", () => {
  it("constructs tagged variants for parent move decisions", () => {
    const apply = FolderParentDecision.Apply({ parentId: null })
    const missing = FolderParentDecision.MissingParent({ folderId: FolderId.make("missing") })

    expect({
      isApply: FolderParentDecision.$is("Apply")(apply),
      isMissing: FolderParentDecision.$is("MissingParent")(missing),
    }).toEqual({
      isApply: true,
      isMissing: true,
    })
  })
})

describe("FolderUpdateOutcome", () => {
  it("constructs tagged variants for folder update outcomes", () => {
    const notFound = FolderUpdateOutcome.NotFound({ folderId: FolderId.make("missing") })

    expect(FolderUpdateOutcome.$is("NotFound")(notFound)).toBe(true)
  })
})

describe("tryStorage", () => {
  it.effect("returns the synchronous callback result when it succeeds", () =>
    Effect.gen(function* () {
      const value = yield* tryStorage("getPage", () => 42)

      expect(value).toBe(42)
    }),
  )

  it.effect("wraps thrown errors in WorkspaceStorageError with the operation name", () =>
    Effect.gen(function* () {
      const err = yield* Effect.flip(
        tryStorage("savePage", () => {
          throw new Error("disk full")
        }),
      )

      expect(err).toBeInstanceOf(WorkspaceStorageError)
      expect(err.operation).toBe("savePage")
      expect(err.cause).toBeInstanceOf(Error)
    }),
  )
})

describe("resolveSaveOutcome", () => {
  const pageId = PageId.make("page-outcome")

  it.effect("succeeds with the saved result for Saved outcomes", () =>
    Effect.gen(function* () {
      const saved = {
        id: pageId,
        draftVersion: 2,
        updatedAt: "2026-12-12T00:00:00.000Z",
        workspaceId: defaultWorkspaceId,
      }

      const result = yield* resolveSaveOutcome(pageId, 1, SaveOutcome.Saved({ result: saved }))

      expect(result).toEqual(saved)
    }),
  )

  it.effect("fails with PageNotFoundError for NotFound outcomes", () =>
    Effect.gen(function* () {
      const err = yield* Effect.flip(resolveSaveOutcome(pageId, 1, SaveOutcome.NotFound()))

      expect(err).toBeInstanceOf(PageNotFoundError)
      expect(err.pageId).toBe(pageId)
    }),
  )

  it.effect("fails with VersionConflictError for Conflict outcomes", () =>
    Effect.gen(function* () {
      const serverDoc = TypespaceDoc.make({ type: "doc", content: [{ type: "paragraph" }] })

      const err = yield* Effect.flip(
        resolveSaveOutcome(
          pageId,
          1,
          SaveOutcome.Conflict({ serverVersion: 3, serverDoc }),
        ),
      )

      if (!(err instanceof VersionConflictError)) {
        expect.unreachable("Expected VersionConflictError")
      }

      expect({
        pageId: err.pageId,
        expectedVersion: err.expectedVersion,
        serverVersion: err.serverVersion,
        serverDoc: err.serverDoc,
      }).toEqual({
        pageId,
        expectedVersion: 1,
        serverVersion: 3,
        serverDoc,
      })
    }),
  )
})

describe("resolveFolderParentMove", () => {
  const rootId = FolderId.make("fld-root")
  const childId = FolderId.make("fld-child")
  const grandChildId = FolderId.make("fld-grandchild")
  const siblingId = FolderId.make("fld-sibling")

  const tree: ReadonlyArray<Folder> = [
    Folder.make({ id: rootId, parentId: null, name: "Root", isOpen: true }),
    Folder.make({ id: childId, parentId: rootId, name: "Child", isOpen: true }),
    Folder.make({ id: grandChildId, parentId: childId, name: "Grandchild", isOpen: true }),
    Folder.make({ id: siblingId, parentId: null, name: "Sibling", isOpen: true }),
  ]

  it("keeps the current parent when parentId is omitted", () => {
    const decision = resolveFolderParentMove(tree, childId, rootId, undefined)

    expect(decision).toEqual(FolderParentDecision.Apply({ parentId: rootId }))
  })

  it("applies valid parent moves including moving back to root", () => {
    const movedUnderSibling = resolveFolderParentMove(tree, childId, rootId, siblingId)
    const movedToRoot = resolveFolderParentMove(tree, childId, rootId, null)

    expect({ movedUnderSibling, movedToRoot }).toEqual({
      movedUnderSibling: FolderParentDecision.Apply({ parentId: siblingId }),
      movedToRoot: FolderParentDecision.Apply({ parentId: null }),
    })
  })

  it("returns MissingParent when the requested target folder does not exist", () => {
    const missingId = FolderId.make("fld-missing")
    const decision = resolveFolderParentMove(tree, childId, rootId, missingId)

    expect(decision).toEqual(FolderParentDecision.MissingParent({ folderId: missingId }))
  })

  it("preserves current parentId when moving a folder into itself or a descendant", () => {
    const intoSelf = resolveFolderParentMove(tree, childId, rootId, childId)
    const intoDescendant = resolveFolderParentMove(tree, rootId, null, grandChildId)

    expect({ intoSelf, intoDescendant }).toEqual({
      intoSelf: FolderParentDecision.Apply({ parentId: rootId }),
      intoDescendant: FolderParentDecision.Apply({ parentId: null }),
    })
  })
})

describe("resolveFolderUpdateOutcome", () => {
  const folderId = FolderId.make("fld-outcome")

  it.effect("succeeds with the updated FolderRecord for Updated outcomes", () =>
    Effect.gen(function* () {
      const record = FolderRecord.make({
        id: folderId,
        workspaceId: defaultWorkspaceId,
        parentId: null,
        name: "Specs",
        sortOrder: 1,
        isOpen: true,
        updatedAt: "2026-12-12T00:00:00.000Z",
      })

      const result = yield* resolveFolderUpdateOutcome(FolderUpdateOutcome.Updated({ record }))

      expect(result).toEqual(record)
    }),
  )

  it.effect("fails with FolderNotFoundError for NotFound outcomes", () =>
    Effect.gen(function* () {
      const err = yield* Effect.flip(
        resolveFolderUpdateOutcome(FolderUpdateOutcome.NotFound({ folderId })),
      )

      expect(err).toBeInstanceOf(FolderNotFoundError)
      expect(err.folderId).toBe(folderId)
    }),
  )
})

describe("normalizePageCreation", () => {
  it("normalizes omitted CreatePageInput fields with defaults including file kind", () => {
    const pageId = PageId.make("page-abc-123456")

    const normalized = normalizePageCreation({
      id: pageId,
      workspaceId: defaultWorkspaceId,
      folderId: null,
      title: "Quiet Tools",
    })

    expect({
      id: normalized.id,
      kind: normalized.kind,
      title: normalized.title,
      blockCount: normalized.doc.content.length,
      plainText: normalized.plainText,
    }).toEqual({
      id: pageId,
      kind: defaultFileKind,
      title: "Quiet Tools",
      blockCount: 1,
      plainText: "",
    })
  })

  it("preserves explicit file kind when provided", () => {
    const normalized = normalizePageCreation({
      workspaceId: defaultWorkspaceId,
      folderId: null,
      kind: "note",
      title: "Typed Note",
    })

    expect(normalized.kind).toBe("note")
  })
})

describe("pageRecordToMeta", () => {
  it("strips document bodies and returns PageMeta fields", () => {
    const doc = TypespaceDoc.make({ type: "doc", content: [{ type: "paragraph" }] })

    const record = PageRecord.make({
      id: PageId.make("page-meta"),
      workspaceId: defaultWorkspaceId,
      folderId: null,
      kind: defaultFileKind,
      title: "Meta Post",
      sortOrder: 4,
      draftVersion: 3,
      updatedAt: "2026-12-08T00:00:00.000Z",
      draftDoc: doc,
      plainText: "",
    })

    const meta = pageRecordToMeta(record)

    expect(meta).toEqual({
      id: record.id,
      workspaceId: record.workspaceId,
      folderId: null,
      kind: defaultFileKind,
      title: "Meta Post",
      sortOrder: 4,
      draftVersion: 3,
      updatedAt: "2026-12-08T00:00:00.000Z",
    })
    expect("draftDoc" in meta).toBe(false)
  })
})
