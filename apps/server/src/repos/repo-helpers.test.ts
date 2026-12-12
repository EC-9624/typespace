import { describe, expect, it } from "@effect/vitest"
import { PageId, TypespaceDoc, defaultWorkspaceId } from "@typespace/shared/domain/document"
import { PageRecord } from "@typespace/shared/api/contracts"
import {
  normalizePageCreation,
  pageRecordToMeta,
  toStorageError,
} from "./repo-helpers.ts"

describe("toStorageError", () => {
  it("wraps storage failure causes with the failing operation name", () => {
    const err = toStorageError("savePage", new Error("disk full"))

    expect(err.operation).toBe("savePage")
    expect(err.cause).toBeInstanceOf(Error)
  })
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
