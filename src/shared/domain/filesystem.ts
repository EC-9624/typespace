import {
  Folder,
  type FolderId,
  Page,
  type PageId,
  WorkspaceView,
  displayPageTitle,
} from "./document.ts"

export type BreadcrumbSegment =
  | { readonly kind: "root"; readonly label: string; readonly folderId: null }
  | { readonly kind: "folder"; readonly label: string; readonly folderId: FolderId }
  | { readonly kind: "file"; readonly label: string; readonly pageId: PageId }

interface DirectoryChildren {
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

      const fileSegment: BreadcrumbSegment = {
        kind: "file",
        label: displayPageTitle(page.title),
        pageId: page.id,
      }

      return [ROOT_BREADCRUMB, ...folderSegments, fileSegment]
    },
  })
}

export function getDirectoryChildren(
  folders: ReadonlyArray<Folder>,
  pages: ReadonlyArray<Page>,
  folderId: FolderId | null,
): DirectoryChildren {
  if (folderId === null) {
    const folderIds = new Set(folders.map((folder) => folder.id))

    return {
      folders: folders.filter(
        (folder) => folder.parentId === null || !folderIds.has(folder.parentId),
      ),
      pages: pages.filter((page) => page.folderId === null || !folderIds.has(page.folderId)),
    }
  }

  return {
    folders: folders.filter((folder) => folder.parentId === folderId),
    pages: pages.filter((page) => page.folderId === folderId),
  }
}

export function canMoveFolderInto(
  folders: ReadonlyArray<Folder>,
  folderId: FolderId,
  targetParentId: FolderId | null,
): boolean {
  if (!folders.some((folder) => folder.id === folderId)) return false

  if (targetParentId === null) return true

  if (targetParentId === folderId) return false

  const targetAncestors = getFolderAncestors(folders, targetParentId)

  return targetAncestors.length > 0 && !targetAncestors.some((folder) => folder.id === folderId)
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

  const remainingFolderIds = new Set(
    folders.flatMap((folder) => (folder.id === deletedFolderId ? [] : [folder.id])),
  )

  const nextParentId =
    target.parentId !== null && remainingFolderIds.has(target.parentId) ? target.parentId : null

  const nextFolders = folders.flatMap((folder) => {
    if (folder.id === deletedFolderId) return []

    if (folder.parentId === deletedFolderId) {
      return [
        Folder.make({
          ...folder,
          parentId: nextParentId === folder.id ? null : nextParentId,
        }),
      ]
    }

    return [folder]
  })

  const nextPages = pages.map((page) =>
    page.folderId === deletedFolderId ? Page.make({ ...page, folderId: nextParentId }) : page,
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
  const childrenByParent = groupByFolderId(folders, (folder) => folder.parentId)
  const pagesByFolder = groupByFolderId(pages, (page) => page.folderId)
  const reachableFolderIds = collectReachableFolderIds(folders, folderIds, childrenByParent)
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
    if (page.folderId === null || !reachableFolderIds.has(page.folderId)) {
      entries.push({ kind: "file", page, depth: 0 })
    }
  })

  return entries
}

function collectReachableFolderIds(
  folders: ReadonlyArray<Folder>,
  folderIds: ReadonlySet<FolderId>,
  childrenByParent: ReadonlyMap<FolderId, ReadonlyArray<Folder>>,
): ReadonlySet<FolderId> {
  const reachable = new Set<FolderId>()

  const mark = (folderId: FolderId): void => {
    if (reachable.has(folderId)) return

    reachable.add(folderId)

    const children = childrenByParent.get(folderId) ?? []

    children.forEach((child) => {
      mark(child.id)
    })
  }

  folders.forEach((folder) => {
    if (folder.parentId === null || !folderIds.has(folder.parentId)) {
      mark(folder.id)
    }
  })

  return reachable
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

function groupByFolderId<T>(
  items: ReadonlyArray<T>,
  getFolderId: (item: T) => FolderId | null,
): ReadonlyMap<FolderId, ReadonlyArray<T>> {
  const grouped = new Map<FolderId, Array<T>>()

  items.forEach((item) => {
    const folderId = getFolderId(item)

    if (folderId === null) return

    const existing = grouped.get(folderId)

    if (existing) {
      existing.push(item)

      return
    }

    grouped.set(folderId, [item])
  })

  return grouped
}
