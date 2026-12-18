import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { Database } from "bun:sqlite"
import { describe, expect, it } from "@effect/vitest"
import { eq, sql } from "drizzle-orm"
import { Context, Effect, Exit, Layer, Scope } from "effect"
import {
  defaultFileKind,
  defaultWorkspaceId,
  seedFolders,
  seedPages,
} from "../../shared/domain/document.ts"
import { WorkspaceStorageError } from "../../shared/domain/workspace.ts"
import { DbService, isMemoryFilename, sqliteDbLayer } from "./client.ts"
import { folders, pages } from "./schema.ts"

const INIT_MIGRATION_URL = new URL("./migrations/001_init.sql", import.meta.url)
const SORT_ORDER_MIGRATION_URL = new URL("./migrations/002_page_sort_order.sql", import.meta.url)

function withTempDir<A, E, R>(use: (dir: string) => Effect.Effect<A, E, R>) {
  return Effect.acquireUseRelease(
    Effect.sync(() => mkdtempSync(path.join(tmpdir(), "typespace-db-"))),
    use,
    (dir) => Effect.sync(() => rmSync(dir, { recursive: true, force: true })),
  )
}

function withTempDbPath<A, E, R>(use: (dbPath: string) => Effect.Effect<A, E, R>) {
  return withTempDir((dir) => use(path.join(dir, "workspace.sqlite")))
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
        .query("INSERT OR IGNORE INTO users (id, email, display_name) VALUES (?, ?, ?)")
        .run("00000000-0000-4000-8000-000000000000", "local@typespace.dev", "Typespace Studio")

      sqlite
        .query(
          "INSERT OR IGNORE INTO workspaces (id, owner_id, name, default_theme) VALUES (?, ?, ?, ?)",
        )
        .run(
          defaultWorkspaceId,
          "00000000-0000-4000-8000-000000000000",
          "Typespace",
          "light",
        )

      sqlite
        .query(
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

function seedPreV2DatabaseWithSortOrderColumn(dbPath: string) {
  return Effect.gen(function* () {
    const initSql = yield* Effect.promise(() => Bun.file(INIT_MIGRATION_URL).text())

    yield* Effect.sync(() => {
      const sqlite = new Database(dbPath, { create: true })

      sqlite.run("PRAGMA foreign_keys = ON;")
      sqlite.run(initSql)
      sqlite.run("ALTER TABLE pages ADD COLUMN sort_order integer NOT NULL DEFAULT 0;")
      sqlite.run("PRAGMA user_version = 1;")
      sqlite.close()
    })
  })
}

describe("DbService", () => {
  it("exposes the @typespace/Db service key", () => {
    expect(DbService.key).toBe("@typespace/Db")
  })
})

describe("isMemoryFilename", () => {
  it("detects :memory:, blank strings, and SQLite URI memory modes", () => {
    expect({
      memory: isMemoryFilename(":memory:"),
      blank: isMemoryFilename("   "),
      fileMemory: isMemoryFilename("file::memory:?cache=shared"),
      modeMemory: isMemoryFilename("file:test.sqlite?mode=memory&cache=shared"),
      diskPath: isMemoryFilename("data/typespace.sqlite"),
      fileDisk: isMemoryFilename("file:data/typespace.sqlite?mode=rwc"),
    }).toEqual({
      memory: true,
      blank: true,
      fileMemory: true,
      modeMemory: true,
      diskPath: false,
      fileDisk: false,
    })
  })
})

describe("sqliteDbLayer", () => {
  it.effect("applies all migrations up to version 4 and creates folder indexes on a fresh database", () =>
    Effect.gen(function* () {
      const db = yield* DbService
      const versionRows = db.all<{ readonly user_version: number }>(sql`PRAGMA user_version;`)
      const pageColumns = db.all<{ readonly name: string }>(sql`PRAGMA table_info(pages);`)
      const folderIndexes = db.all<{ readonly name: string }>(sql`PRAGMA index_list(folders);`)

      expect({
        userVersion: versionRows[0]?.user_version,
        hasKindColumn: pageColumns.some((column) => column.name === "kind"),
        hasSortOrderColumn: pageColumns.some((column) => column.name === "sort_order"),
        hasFolderSortIdx: folderIndexes.some((idx) => idx.name === "folders_ws_sort_idx"),
        hasFolderParentIdx: folderIndexes.some((idx) => idx.name === "folders_ws_parent_idx"),
      }).toEqual({
        userVersion: 4,
        hasKindColumn: true,
        hasSortOrderColumn: true,
        hasFolderSortIdx: true,
        hasFolderParentIdx: true,
      })
    }).pipe(Effect.provide(sqliteDbLayer(":memory:"))),
  )

  it.effect("configures foreign_keys, busy_timeout, WAL, and NORMAL synchronous on disk databases", () =>
    withTempDbPath((dbPath) =>
      Effect.gen(function* () {
        const db = yield* DbService
        const foreignKeys = db.all<{ readonly foreign_keys: number }>(sql`PRAGMA foreign_keys;`)
        const busyTimeout = db.all<{ readonly timeout: number }>(sql`PRAGMA busy_timeout;`)
        const journalMode = db.all<{ readonly journal_mode: string }>(sql`PRAGMA journal_mode;`)
        const synchronous = db.all<{ readonly synchronous: number }>(sql`PRAGMA synchronous;`)

        expect({
          foreignKeys: foreignKeys[0]?.foreign_keys,
          busyTimeout: busyTimeout[0]?.timeout,
          journalMode: journalMode[0]?.journal_mode.toLowerCase(),
          synchronous: synchronous[0]?.synchronous,
        }).toEqual({
          foreignKeys: 1,
          busyTimeout: 5000,
          journalMode: "wal",
          synchronous: 1,
        })
      }).pipe(Effect.provide(sqliteDbLayer(dbPath))),
    ),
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

  it.effect("creates missing pages_ws_sort_idx when upgrading a pre-v2 database that already has sort_order", () =>
    withTempDbPath((dbPath) =>
      Effect.gen(function* () {
        yield* seedPreV2DatabaseWithSortOrderColumn(dbPath)

        const upgraded = yield* Effect.gen(function* () {
          const db = yield* DbService
          const versionRows = db.all<{ readonly user_version: number }>(sql`PRAGMA user_version;`)
          const pageIndexes = db.all<{ readonly name: string }>(sql`PRAGMA index_list(pages);`)

          return {
            userVersion: versionRows[0]?.user_version,
            hasSortIdx: pageIndexes.some((idx) => idx.name === "pages_ws_sort_idx"),
          }
        }).pipe(Effect.provide(sqliteDbLayer(dbPath)))

        expect(upgraded).toEqual({
          userVersion: 4,
          hasSortIdx: true,
        })
      }),
    ),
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
          userVersion: 4,
          rowCount: 1,
          title: "Pre-v3 Note",
          sortOrder: 7,
          draftVersion: 3,
          kind: defaultFileKind,
        })
      }),
    ),
  )

  it.effect("bumps user_version idempotently when pages.kind already exists", () =>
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
          firstVersion: 4,
          secondVersion: 4,
          kind: defaultFileKind,
        })
      }),
    ),
  )

  it.effect("does not re-seed default pages when reopening an existing persisted database", () =>
    withTempDbPath((dbPath) =>
      Effect.gen(function* () {
        yield* Effect.gen(function* () {
          const db = yield* DbService

          db.delete(pages).where(eq(pages.workspace_id, defaultWorkspaceId)).run()
        }).pipe(Effect.provide(sqliteDbLayer(dbPath)))

        const remainingPages = yield* Effect.gen(function* () {
          const db = yield* DbService

          return db.select().from(pages).all()
        }).pipe(Effect.provide(sqliteDbLayer(dbPath)))

        expect(remainingPages.length).toBe(0)
      }),
    ),
  )

  it.effect("creates nested parent directories for persisted databases", () =>
    withTempDir((dir) =>
      Effect.gen(function* () {
        const nestedPath = path.join(dir, "nested", "deep", "workspace.sqlite")

        const pageCount = yield* Effect.gen(function* () {
          const db = yield* DbService

          return db.select().from(pages).all().length
        }).pipe(Effect.provide(sqliteDbLayer(nestedPath)))

        const exists = yield* Effect.promise(() => Bun.file(nestedPath).exists())

        expect({ pageCount, exists }).toEqual({ pageCount: seedPages.length, exists: true })
      }),
    ),
  )

  it.effect("closes the underlying SQLite connection when the layer scope ends", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make()
      const context = yield* Layer.buildWithScope(sqliteDbLayer(":memory:"), scope)
      const db = Context.get(context, DbService)

      yield* Scope.close(scope, Exit.void)

      const queryAfterClose = yield* Effect.exit(
        Effect.try(() => db.select().from(pages).all()),
      )

      expect(Exit.isFailure(queryAfterClose)).toBe(true)
    }),
  )

  it.effect("surfaces typed WorkspaceStorageError when opening a corrupt database file", () =>
    withTempDbPath((dbPath) =>
      Effect.gen(function* () {
        yield* Effect.promise(() => Bun.write(dbPath, "not a valid sqlite file"))

        const err = yield* Effect.flip(
          Effect.asVoid(DbService).pipe(Effect.provide(sqliteDbLayer(dbPath))),
        )

        expect(err).toBeInstanceOf(WorkspaceStorageError)
      }),
    ),
  )
})
