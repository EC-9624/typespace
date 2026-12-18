import { describe, expect, it } from "@effect/vitest"
import { FolderId, PageId } from "../../shared/domain/document.ts"
import { FOLDER_DRAG_MIME, PAGE_DRAG_MIME, decodeDraggedItem } from "./drag-drop.ts"

describe("decodeDraggedItem", () => {
  it("decodes folder drag payloads", () => {
    const folderId = FolderId.make("fld-notes")

    expect(decodeDraggedItem({ [FOLDER_DRAG_MIME]: folderId })).toEqual({
      kind: "folder",
      id: folderId,
    })
  })

  it("decodes page drag payloads", () => {
    const pageId = PageId.make("page-1")

    expect(decodeDraggedItem({ [PAGE_DRAG_MIME]: pageId })).toEqual({
      kind: "page",
      id: pageId,
    })
  })

  it("prefers folder payloads when both MIME keys are present", () => {
    const folderId = FolderId.make("fld-notes")
    const pageId = PageId.make("page-1")

    expect(
      decodeDraggedItem({
        [FOLDER_DRAG_MIME]: folderId,
        [PAGE_DRAG_MIME]: pageId,
      }),
    ).toEqual({
      kind: "folder",
      id: folderId,
    })
  })

  it("returns null for empty or unrecognized drag payloads", () => {
    expect(decodeDraggedItem({})).toBeNull()
    expect(decodeDraggedItem({ [PAGE_DRAG_MIME]: "" })).toBeNull()
    expect(decodeDraggedItem({ "text/plain": "hello" })).toBeNull()
  })

  it("trims MIME strings and rejects whitespace-only IDs", () => {
    const folderId = FolderId.make("fld-notes")

    expect(decodeDraggedItem({ [FOLDER_DRAG_MIME]: "   " })).toBeNull()
    expect(decodeDraggedItem({ [PAGE_DRAG_MIME]: " \t\n " })).toBeNull()
    expect(decodeDraggedItem({ [FOLDER_DRAG_MIME]: `  ${folderId}  ` })).toEqual({
      kind: "folder",
      id: folderId,
    })
  })
})
