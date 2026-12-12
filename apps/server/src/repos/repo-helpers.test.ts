import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { PageId, TypespaceDoc, defaultWorkspaceId } from "@typespace/shared/domain/document"
import { PageRecord } from "@typespace/shared/api/contracts"
import {
  PageNotFoundError,
  VersionConflictError,
  WorkspaceStorageError,
} from "@typespace/shared/domain/workspace"
import {
  SaveOutcome,
  normalizePageCreation,
  pageRecordToMeta,
  resolveSaveOutcome,
  tryStorage,
} from "./repo-helpers.ts"

describe("SaveOutcome", () => {
  it("constructs tagged variants for save outcomes", () => {
    const notFound = SaveOutcome.NotFound()

    expect(SaveOutcome.$is("NotFound")(notFound)).toBe(true)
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

describe("normalizePageCreation", () => {
  it("normalizes omitted CreatePageInput fields with defaults", () => {
    const pageId = PageId.make("page-abc-123456")

    const normalized = normalizePageCreation({
      id: pageId,
      workspaceId: defaultWorkspaceId,
      folderId: null,
      title: "Quiet Tools",
    })

    expect({
      id: normalized.id,
      title: normalized.title,
      blockCount: normalized.doc.content.length,
      plainText: normalized.plainText,
    }).toEqual({
      id: pageId,
      title: "Quiet Tools",
      blockCount: 1,
      plainText: "",
    })
  })
})

describe("pageRecordToMeta", () => {
  it("strips document bodies and returns PageMeta fields", () => {
    const doc = TypespaceDoc.make({ type: "doc", content: [{ type: "paragraph" }] })

    const record = PageRecord.make({
      id: PageId.make("page-meta"),
      workspaceId: defaultWorkspaceId,
      folderId: null,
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
      title: "Meta Post",
      sortOrder: 4,
      draftVersion: 3,
      updatedAt: "2026-12-08T00:00:00.000Z",
    })
    expect("draftDoc" in meta).toBe(false)
  })
})
