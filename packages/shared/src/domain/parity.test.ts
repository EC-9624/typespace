import path from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Schema } from "effect"
import {
  Folder,
  FolderId,
  Page,
  PageId,
  TypespaceDoc,
  defaultEmptyDoc,
  defaultWorkspaceId,
  extractPlainText,
  seedFolders,
} from "./document.ts"
import { exportPageToMarkdown } from "./export.ts"
import { FileKind, defaultFileKind } from "./file-kinds.ts"
import {
  canMoveFolderInto,
  getFolderAncestors,
  reparentChildrenOnFolderDelete,
} from "./filesystem.ts"

const MarkdownExportFixture = Schema.Struct({
  name: Schema.NonEmptyString,
  title: Schema.String,
  doc: TypespaceDoc,
  expectedMarkdown: Schema.String,
})

const PlainTextFixture = Schema.Struct({
  name: Schema.NonEmptyString,
  doc: TypespaceDoc,
  expectedTokens: Schema.Array(Schema.String),
  expectEmpty: Schema.Boolean,
})

const SeedFolderFixture = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  isOpen: Schema.Boolean,
})

const FilesystemFolderFixture = Schema.Struct({
  id: FolderId,
  parentId: Schema.NullOr(FolderId),
  name: Schema.NonEmptyString,
  isOpen: Schema.Boolean,
})

const FilesystemPageFixture = Schema.Struct({
  id: PageId,
  folderId: Schema.NullOr(FolderId),
  kind: FileKind,
  title: Schema.String,
})

const AncestorChainCase = Schema.Struct({
  folderId: FolderId,
  expectedIds: Schema.Array(FolderId),
})

const CanMoveFolderCase = Schema.Struct({
  folderId: FolderId,
  targetParentId: Schema.NullOr(FolderId),
  expected: Schema.Boolean,
})

const DeleteReparentCase = Schema.Struct({
  deletedFolderId: FolderId,
  expectedFolders: Schema.Array(
    Schema.Struct({
      id: FolderId,
      parentId: Schema.NullOr(FolderId),
    }),
  ),
  expectedPages: Schema.Array(
    Schema.Struct({
      id: PageId,
      folderId: Schema.NullOr(FolderId),
    }),
  ),
})

const ParityFixtures = Schema.Struct({
  version: Schema.Literal(1),
  markdownExport: Schema.Array(MarkdownExportFixture),
  plainText: Schema.Array(PlainTextFixture),
  seedWorkspace: Schema.Struct({
    defaultWorkspaceId: Schema.NonEmptyString,
    folders: Schema.Array(SeedFolderFixture),
  }),
  filesystemTree: Schema.Struct({
    folders: Schema.Array(FilesystemFolderFixture),
    pages: Schema.Array(FilesystemPageFixture),
    ancestorChainCases: Schema.Array(AncestorChainCase),
    canMoveFolderCases: Schema.Array(CanMoveFolderCase),
    deleteReparentCase: DeleteReparentCase,
  }),
})

const fixturesPath = path.resolve(import.meta.dirname, "../../../../contracts/parity-fixtures.json")
const rawFixtures = await Bun.file(fixturesPath).text()
const fixtures = Schema.decodeSync(Schema.fromJsonString(ParityFixtures))(rawFixtures)

const treeFolders: ReadonlyArray<Folder> = fixtures.filesystemTree.folders.map((folder) =>
  Folder.make({
    id: folder.id,
    parentId: folder.parentId,
    name: folder.name,
    isOpen: folder.isOpen,
  }),
)

const treePages: ReadonlyArray<Page> = fixtures.filesystemTree.pages.map((page) =>
  Page.make({
    id: page.id,
    folderId: page.folderId,
    kind: page.kind,
    title: page.title,
    doc: defaultEmptyDoc(),
  }),
)

describe("contracts/parity-fixtures.json", () => {
  describe("markdownExport", () => {
    it.each(fixtures.markdownExport)("matches canonical markdown for $name", (fixture) => {
      const page = Page.make({
        id: PageId.make(`parity-${fixture.name}`),
        folderId: null,
        kind: defaultFileKind,
        title: fixture.title,
        doc: fixture.doc,
      })

      expect(exportPageToMarkdown(page)).toBe(fixture.expectedMarkdown)
    })
  })

  describe("plainText", () => {
    it.each(fixtures.plainText)("matches searchable plain-text tokens for $name", (fixture) => {
      const actual = extractPlainText(fixture.doc)
      const missingTokens = fixture.expectedTokens.filter((token) => !actual.includes(token))

      expect({
        isEmpty: actual.trim().length === 0,
        missingTokens,
      }).toEqual({
        isEmpty: fixture.expectEmpty,
        missingTokens: [],
      })
    })
  })

  describe("seedWorkspace", () => {
    it("matches canonical defaultWorkspaceId and seedFolders", () => {
      expect({
        defaultWorkspaceId,
        folders: seedFolders.map((folder) => ({
          id: folder.id,
          name: folder.name,
          isOpen: folder.isOpen,
        })),
      }).toEqual(fixtures.seedWorkspace)
    })
  })

  describe("filesystemTree", () => {
    it.each(fixtures.filesystemTree.ancestorChainCases)(
      "computes canonical root-to-leaf ancestors for $folderId",
      (fixtureCase) => {
        const ancestors = getFolderAncestors(treeFolders, fixtureCase.folderId)

        expect(ancestors.map((folder) => folder.id)).toEqual(fixtureCase.expectedIds)
      },
    )

    it.each(fixtures.filesystemTree.canMoveFolderCases)(
      "validates canMoveFolderInto($folderId -> $targetParentId)",
      (fixtureCase) => {
        expect(canMoveFolderInto(treeFolders, fixtureCase.folderId, fixtureCase.targetParentId)).toBe(
          fixtureCase.expected,
        )
      },
    )

    it("reparents direct child folders and pages to deleted folder parentId", () => {
      const reparentCase = fixtures.filesystemTree.deleteReparentCase

      const result = reparentChildrenOnFolderDelete(
        treeFolders,
        treePages,
        reparentCase.deletedFolderId,
      )

      expect({
        folders: result.folders.map((folder) => ({ id: folder.id, parentId: folder.parentId })),
        pages: result.pages.map((page) => ({ id: page.id, folderId: page.folderId })),
      }).toEqual({
        folders: reparentCase.expectedFolders,
        pages: reparentCase.expectedPages,
      })
    })
  })
})
