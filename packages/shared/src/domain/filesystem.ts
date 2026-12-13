import { Folder, type FolderId, Page, type PageId } from "./document.ts"
import { getFileKindDescriptor } from "./file-kinds.ts"
import { WorkspaceView } from "./views.ts"

export type BreadcrumbSegment =
  | { readonly kind: "root"; readonly label: string; readonly folderId: null }
  | { readonly kind: "folder"; readonly label: string; readonly folderId: FolderId }
  | { readonly kind: "file"; readonly label: string; readonly pageId: PageId }

export interface DirectoryChildren {
  readonly folders: ReadonlyArray<Folder>
  readonly pages: ReadonlyArray<Page>
}

export type SidebarTreeEntry =
  | {
      readonly kind: "folder"
      readonly folder: Folder
      readonly depth: number
      readonly hasChildren: boolean
    }
  | {
      readonly kind: "file"
      readonly page: Page
      readonly depth: number
    }

const ROOT_BREADCRUMB: BreadcrumbSegment = {
  kind: "root",
  label: "Workspace",
  folderId: null,
}

export function getFolderAncestors(
  folders: ReadonlyArray<Folder>,
  folderId: FolderId,
): ReadonlyArray<Folder> {
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const visited = new Set<FolderId>()
  const reversed: Array<Folder> = []

  collectAncestors(byId, folderId, visited, reversed)

  return reversed.toReversed()
}

export function getBreadcrumbSegments(
  folders: ReadonlyArray<Folder>,
  view: WorkspaceView,
  pages: ReadonlyArray<Page>,
): ReadonlyArray<BreadcrumbSegment> {
  return WorkspaceView.match(view, {
    Directory: (dir) => {
      if (dir.folderId === null) return [ROOT_BREADCRUMB]

      return [ROOT_BREADCRUMB, ...toFolderSegments(getFolderAncestors(folders, dir.folderId))]
    },
    File: (file) => {
      const page = pages.find((entry) => entry.id === file.pageId)

      if (!page) return [ROOT_BREADCRUMB]

      const folderSegments =
        page.folderId !== null ? toFolderSegments(getFolderAncestors(folders, page.folderId)) : []

      const trimmedTitle = page.title.trim()

      const label =
        trimmedTitle.length > 0
          ? trimmedTitle
          : getFileKindDescriptor(page.kind).placeholderTitle

      const fileSegment: BreadcrumbSegment = { kind: "file", label, pageId: page.id }

      return [ROOT_BREADCRUMB, ...folderSegments, fileSegment]
    },
  })
}

export function getDirectoryChildren(
  folders: ReadonlyArray<Folder>,
  pages: ReadonlyArray<Page>,
  folderId: FolderId | null,
): DirectoryChildren {
  return {
    folders: folders.filter((folder) => folder.parentId === folderId),
    pages: pages.filter((page) => page.folderId === folderId),
  }
}

export function getDescendantFolderIds(
  folders: ReadonlyArray<Folder>,
  folderId: FolderId,
): ReadonlySet<FolderId> {
  const childrenByParent = groupChildrenByParent(folders)
  const visited = new Set<FolderId>([folderId])
  const descendants = new Set<FolderId>()

  collectDescendants(childrenByParent, folderId, visited, descendants)

  return descendants
}

export function canMoveFolderInto(
  folders: ReadonlyArray<Folder>,
  folderId: FolderId,
  targetParentId: FolderId | null,
): boolean {
  if (!folders.some((folder) => folder.id === folderId)) return false

  if (targetParentId === null) return true

  if (targetParentId === folderId) return false

  if (!folders.some((folder) => folder.id === targetParentId)) return false

  return !getDescendantFolderIds(folders, folderId).has(targetParentId)
}

export function reparentChildrenOnFolderDelete(
  folders: ReadonlyArray<Folder>,
  pages: ReadonlyArray<Page>,
  deletedFolderId: FolderId,
): DirectoryChildren {
  const target = folders.find((folder) => folder.id === deletedFolderId)

  if (!target) {
    return {
      folders: [...folders],
      pages: [...pages],
    }
  }

  const nextParentId = target.parentId === deletedFolderId ? null : target.parentId

  const nextFolders = folders.flatMap((folder) => {
    if (folder.id === deletedFolderId) return []

    if (folder.parentId === deletedFolderId) {
      return [
        Folder.make({
          id: folder.id,
          parentId: nextParentId,
          name: folder.name,
          isOpen: folder.isOpen,
        }),
      ]
    }

    return [folder]
  })

  const nextPages = pages.map((page) =>
    page.folderId === deletedFolderId
      ? Page.make({
          id: page.id,
          folderId: nextParentId,
          kind: page.kind,
          title: page.title,
          doc: page.doc,
        })
      : page,
  )

  return {
    folders: nextFolders,
    pages: nextPages,
  }
}

export function flattenSidebarTree(
  folders: ReadonlyArray<Folder>,
  pages: ReadonlyArray<Page>,
): ReadonlyArray<SidebarTreeEntry> {
  const folderIds = new Set(folders.map((folder) => folder.id))
  const childrenByParent = groupChildrenByParent(folders)
  const pagesByFolder = groupPagesByFolder(pages)
  const visited = new Set<FolderId>()
  const entries: Array<SidebarTreeEntry> = []

  const visitFolder = (folder: Folder, depth: number): void => {
    if (visited.has(folder.id)) return

    visited.add(folder.id)

    const childFolders = (childrenByParent.get(folder.id) ?? []).filter(
      (child) => !visited.has(child.id),
    )

    const childPages = pagesByFolder.get(folder.id) ?? []

    entries.push({
      kind: "folder",
      folder,
      depth,
      hasChildren: childFolders.length > 0 || childPages.length > 0,
    })

    if (!folder.isOpen) return

    childFolders.forEach((child) => {
      visitFolder(child, depth + 1)
    })

    childPages.forEach((page) => {
      entries.push({ kind: "file", page, depth: depth + 1 })
    })
  }

  folders.forEach((folder) => {
    if (folder.parentId === null || !folderIds.has(folder.parentId)) {
      visitFolder(folder, 0)
    }
  })

  pages.forEach((page) => {
    if (page.folderId === null || !folderIds.has(page.folderId)) {
      entries.push({ kind: "file", page, depth: 0 })
    }
  })

  return entries
}

function collectAncestors(
  byId: ReadonlyMap<FolderId, Folder>,
  currentId: FolderId | null,
  visited: Set<FolderId>,
  out: Array<Folder>,
): void {
  if (currentId === null || visited.has(currentId)) return

  const folder = byId.get(currentId)

  if (!folder) return

  visited.add(currentId)
  out.push(folder)
  collectAncestors(byId, folder.parentId, visited, out)
}

function toFolderSegments(ancestors: ReadonlyArray<Folder>): ReadonlyArray<BreadcrumbSegment> {
  return ancestors.map((folder) => ({
    kind: "folder",
    label: folder.name,
    folderId: folder.id,
  }))
}

function groupChildrenByParent(
  folders: ReadonlyArray<Folder>,
): ReadonlyMap<FolderId, ReadonlyArray<Folder>> {
  const grouped = new Map<FolderId, Array<Folder>>()

  folders.forEach((folder) => {
    if (folder.parentId === null) return

    const existing = grouped.get(folder.parentId)

    if (existing) {
      existing.push(folder)

      return
    }

    grouped.set(folder.parentId, [folder])
  })

  return grouped
}

function groupPagesByFolder(
  pages: ReadonlyArray<Page>,
): ReadonlyMap<FolderId, ReadonlyArray<Page>> {
  const grouped = new Map<FolderId, Array<Page>>()

  pages.forEach((page) => {
    if (page.folderId === null) return

    const existing = grouped.get(page.folderId)

    if (existing) {
      existing.push(page)

      return
    }

    grouped.set(page.folderId, [page])
  })

  return grouped
}

function collectDescendants(
  childrenByParent: ReadonlyMap<FolderId, ReadonlyArray<Folder>>,
  currentId: FolderId,
  visited: Set<FolderId>,
  out: Set<FolderId>,
): void {
  const children = childrenByParent.get(currentId) ?? []

  children.forEach((child) => {
    if (visited.has(child.id)) return

    visited.add(child.id)
    out.add(child.id)
    collectDescendants(childrenByParent, child.id, visited, out)
  })
}
