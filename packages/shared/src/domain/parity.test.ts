import path from "node:path"
import { describe, expect, it } from "@effect/vitest"
import { Schema } from "effect"
import {
  Page,
  PageId,
  TypespaceDoc,
  defaultWorkspaceId,
  extractPlainText,
  seedFolders,
} from "./document.ts"
import { exportPageToMarkdown } from "./export.ts"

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

const ParityFixtures = Schema.Struct({
  version: Schema.Literal(1),
  markdownExport: Schema.Array(MarkdownExportFixture),
  plainText: Schema.Array(PlainTextFixture),
  seedWorkspace: Schema.Struct({
    defaultWorkspaceId: Schema.NonEmptyString,
    folders: Schema.Array(SeedFolderFixture),
  }),
})

const fixturesPath = path.resolve(import.meta.dirname, "../../../../contracts/parity-fixtures.json")
const rawFixtures = await Bun.file(fixturesPath).text()
const fixtures = Schema.decodeUnknownSync(Schema.fromJsonString(ParityFixtures))(rawFixtures)

describe("contracts/parity-fixtures.json", () => {
  describe("markdownExport", () => {
    it.each(fixtures.markdownExport)("matches canonical markdown for $name", (fixture) => {
      const page = Page.make({
        id: PageId.make(`parity-${fixture.name}`),
        folderId: null,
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
})
