import { Schema } from "effect"
import { FolderId, PageId } from "./document.ts"

export const DirectoryLayout = Schema.Literals(["list", "grid"])

export type DirectoryLayout = typeof DirectoryLayout.Type

export const WorkspaceView = Schema.TaggedUnion({
  Directory: { folderId: Schema.NullOr(FolderId) },
  File: { pageId: PageId },
})

export type WorkspaceView = typeof WorkspaceView.Type

export function rootDirectoryView(): WorkspaceView {
  return WorkspaceView.cases.Directory.make({ folderId: null })
}

export function directoryView(folderId: FolderId | null): WorkspaceView {
  return WorkspaceView.cases.Directory.make({ folderId })
}

export function fileView(pageId: PageId): WorkspaceView {
  return WorkspaceView.cases.File.make({ pageId })
}

export function isSameWorkspaceView(a: WorkspaceView, b: WorkspaceView): boolean {
  return WorkspaceView.match(a, {
    Directory: (left) =>
      WorkspaceView.match(b, {
        Directory: (right) => left.folderId === right.folderId,
        File: () => false,
      }),
    File: (left) =>
      WorkspaceView.match(b, {
        Directory: () => false,
        File: (right) => left.pageId === right.pageId,
      }),
  })
}
