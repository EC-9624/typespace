import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { Database } from "bun:sqlite"
import { describe, expect, it } from "@effect/vitest"
import { sql } from "drizzle-orm"
import { Effect } from "effect"
import {
  defaultFileKind,
  defaultWorkspaceId,
  seedFolders,
  seedPages,
} from "../../shared/domain/document.ts"
import { DbService, sqliteDbLayer } from "./client.ts"
import { folders, pages } from "./schema.ts"

const INIT_MIGRATION_URL = new URL("./migrations/001_init.sql", import.meta.url)
const SORT_ORDER_MIGRATION_URL = new URL("./migrations/002_page_sort_order.sql", import.meta.url)

function withTempDbPath<A, E, R>(use: (dbPath: string) => Effect.Effect<A, E, R>) {
  return Effect.acquireUseRelease(
    Effect.sync(() => mkdtempSync(path.join(tmpdir(), "typespace-db-"))),
    (dir) => use(path.join(dir, "workspace.sqlite")),
    (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
  )
}

function seedPreV3Database(dbPath: string, withKindColumn = false) {
  return Effect.gen(function* () {
    const initSql = yield* Effect.promise(() => Bun.file(INIT_MIGRATION_URL).text())
    const sortOrderSql = yield* Effect.promise(() => Bun.file(SORT_ORDER_MIGRATION_URL).text())

    yield* Effect.sync(() => {
      const sqlite = new Database(dbPath, { create: true })

      sqlite.run("PRAGMA foreign_keys = ON;")
      sqlite.run(initSql)
      sqlite.run(sortOrderSql)

      if (withKindColumn) {
        sqlite.run("ALTER TABLE pages ADD COLUMN kind TEXT NOT NULL DEFAULT 'note';")
      }

      sqlite.run("PRAGMA user_version = 2;")

      sqlite
        .prepare("INSERT OR IGNORE INTO users (id, email, display_name) VALUES (?, ?, ?)")
        .run("00000000-0000-4000-8000-000000000000", "local@typespace.dev", "Typespace Studio")

      sqlite
        .prepare(
          "INSERT OR IGNORE INTO workspaces (id, owner_id, name, default_theme) VALUES (?, ?, ?, ?)",
        )
        .run(
          defaultWorkspaceId,
          "00000000-0000-4000-8000-000000000000",
          "Typespace",
          "light",
        )

      sqlite
        .prepare(
          `INSERT INTO pages
            (id, workspace_id, folder_id, title, sort_order, draft_doc, draft_version, plain_text)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "legacy-page-1",
          defaultWorkspaceId,
          null,
          "Pre-v3 Note",
          7,
          JSON.stringify({ type: "doc", content: [{ type: "paragraph" }] }),
          3,
          "Existing content",
        )

      sqlite.close()
    })
  })
}

describe("DbService", () => {
  it("exposes the @typespace/Db service key", () => {
    expect(DbService.key).toBe("@typespace/Db")
  })
})

describe("sqliteDbLayer", () => {
  it.effect("applies all migrations up to version 3 on a fresh database", () =>
    Effect.gen(function* () {
      const db = yield* DbService
      const versionRows = db.all<{ readonly user_version: number }>(sql`PRAGMA user_version;`)
      const columns = db.all<{ readonly name: string }>(sql`PRAGMA table_info(pages);`)

      expect({
        userVersion: versionRows[0]?.user_version,
        hasKindColumn: columns.some((column) => column.name === "kind"),
        hasSortOrderColumn: columns.some((column) => column.name === "sort_order"),
      }).toEqual({
        userVersion: 3,
        hasKindColumn: true,
        hasSortOrderColumn: true,
      })
    }).pipe(Effect.provide(sqliteDbLayer(":memory:"))),
  )

  it.effect("seeds default workspace folders and pages on a brand-new database", () =>
    Effect.gen(function* () {
      const db = yield* DbService
      const folderRows = db.select().from(folders).all()
      const pageRows = db.select().from(pages).all()

      expect({
        folderCount: folderRows.length,
        pageCount: pageRows.length,
      }).toEqual({
        folderCount: seedFolders.length,
        pageCount: seedPages.length,
      })
    }).pipe(Effect.provide(sqliteDbLayer(":memory:"))),
  )

  it.effect("upgrades a pre-v3 database cleanly while preserving existing pages with kind='note'", () =>
    withTempDbPath((dbPath) =>
      Effect.gen(function* () {
        yield* seedPreV3Database(dbPath)

        const upgraded = yield* Effect.gen(function* () {
          const db = yield* DbService
          const versionRows = db.all<{ readonly user_version: number }>(sql`PRAGMA user_version;`)
          const rows = db.select().from(pages).all()

          return {
            userVersion: versionRows[0]?.user_version,
            rows,
          }
        }).pipe(Effect.provide(sqliteDbLayer(dbPath)))

        const existing = upgraded.rows.find((row) => row.id === "legacy-page-1")

        expect({
          userVersion: upgraded.userVersion,
          rowCount: upgraded.rows.length,
          title: existing?.title,
          sortOrder: existing?.sort_order,
          draftVersion: existing?.draft_version,
          kind: existing?.kind,
        }).toEqual({
          userVersion: 3,
          rowCount: 1,
          title: "Pre-v3 Note",
          sortOrder: 7,
          draftVersion: 3,
          kind: defaultFileKind,
        })
      }),
    ),
  )

  it.effect("bumps user_version to 3 idempotently when pages.kind already exists", () =>
    withTempDbPath((dbPath) =>
      Effect.gen(function* () {
        yield* seedPreV3Database(dbPath, true)

        const firstOpen = yield* Effect.gen(function* () {
          const db = yield* DbService
          const versionRows = db.all<{ readonly user_version: number }>(sql`PRAGMA user_version;`)
          const rows = db.select().from(pages).all()

          return {
            userVersion: versionRows[0]?.user_version,
            kind: rows[0]?.kind,
          }
        }).pipe(Effect.provide(sqliteDbLayer(dbPath)))

        const secondOpen = yield* Effect.gen(function* () {
          const db = yield* DbService
          const versionRows = db.all<{ readonly user_version: number }>(sql`PRAGMA user_version;`)

          return versionRows[0]?.user_version
        }).pipe(Effect.provide(sqliteDbLayer(dbPath)))

        expect({
          firstVersion: firstOpen.userVersion,
          secondVersion: secondOpen,
          kind: firstOpen.kind,
        }).toEqual({
          firstVersion: 3,
          secondVersion: 3,
          kind: defaultFileKind,
        })
      }),
    ),
  )
})
