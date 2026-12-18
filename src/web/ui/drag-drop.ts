import { Option, Schema } from "effect"
import { FolderId, PageId } from "../../shared/domain/document.ts"

export const PAGE_DRAG_MIME = "application/x-typespace-page"

export const FOLDER_DRAG_MIME = "application/x-typespace-folder"

type DraggedItem =
  | { readonly kind: "folder"; readonly id: FolderId }
  | { readonly kind: "page"; readonly id: PageId }

const decodeFolderIdOption = Schema.decodeUnknownOption(FolderId)

const decodePageIdOption = Schema.decodeUnknownOption(PageId)

export function decodeDraggedItem(data: Readonly<Record<string, string>>): DraggedItem | null {
  const folderId = decodeFolderIdOption(data[FOLDER_DRAG_MIME]?.trim())

  if (Option.isSome(folderId)) return { kind: "folder", id: folderId.value }

  const pageId = decodePageIdOption(data[PAGE_DRAG_MIME]?.trim())

  if (Option.isSome(pageId)) return { kind: "page", id: pageId.value }

  return null
}
