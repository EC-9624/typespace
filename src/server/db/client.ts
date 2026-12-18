import { mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { Database } from "bun:sqlite"
import { type BunSQLiteDatabase, drizzle } from "drizzle-orm/bun-sqlite"
import { Context, Effect, Layer } from "effect"
import {
  defaultWorkspaceId,
  extractPlainText,
  seedFolders,
  seedPages,
} from "../../shared/domain/document.ts"
import type { WorkspaceStorageError } from "../../shared/domain/workspace.ts"
import { tryStorage, tryStoragePromise } from "../services.ts"
import { schema } from "./schema.ts"

const DEFAULT_USER_ID = "00000000-0000-4000-8000-000000000000"

const PAGE_SORT_INDEX_SQL = `
CREATE INDEX IF NOT EXISTS pages_ws_sort_idx
  ON pages (workspace_id, sort_order ASC, updated_at DESC)
  WHERE deleted_at IS NULL;
`

interface MigrationSpec {
  readonly version: number
  readonly url: URL
  readonly skipIfPageColumn?: string
  readonly fallbackSql?: string
}

const MIGRATIONS: ReadonlyArray<MigrationSpec> = [
  { version: 1, url: new URL("./migrations/001_init.sql", import.meta.url) },
  {
    version: 2,
    url: new URL("./migrations/002_page_sort_order.sql", import.meta.url),
    skipIfPageColumn: "sort_order",
    fallbackSql: PAGE_SORT_INDEX_SQL,
  },
  {
    version: 3,
    url: new URL("./migrations/003_file_kind.sql", import.meta.url),
    skipIfPageColumn: "kind",
  },
  { version: 4, url: new URL("./migrations/004_folder_indexes.sql", import.meta.url) },
]

type TypespaceDb = BunSQLiteDatabase<typeof schema>

export class DbService extends Context.Service<DbService, TypespaceDb>()("@typespace/Db") {}

export function isMemoryFilename(filename: string): boolean {
  const trimmed = filename.trim()

  if (trimmed.length === 0 || trimmed === ":memory:") return true

  if (!trimmed.startsWith("file:")) return false

  const target = trimmed.slice("file:".length)

  return (
    target === ":memory:" ||
    target.startsWith(":memory:?") ||
    /(?:[?&]|^)mode=memory(?:&|$)/i.test(target)
  )
}

export function sqliteDbLayer(
  filename = ":memory:",
): Layer.Layer<DbService, WorkspaceStorageError> {
  return Layer.effect(
    DbService,
    Effect.gen(function* () {
      const migrationSqls = yield* Effect.forEach(MIGRATIONS, (migration) =>
        tryStoragePromise("db.loadMigration", () => Bun.file(migration.url).text()).pipe(
          Effect.map((sql) => ({
            version: migration.version,
            sql,
            skipIfPageColumn: migration.skipIfPageColumn,
            fallbackSql: migration.fallbackSql,
          })),
        ),
      )

      const isMemory = isMemoryFilename(filename)

      if (!isMemory && !filename.startsWith("file:")) {
        yield* tryStorage("db.mkdir", () => mkdirSync(dirname(filename), { recursive: true }))
      }

      // Scoped resource: acquire only the SQLite handle so `client.close()` always runs if setup fails.
      const sqlite = yield* Effect.acquireRelease(
        tryStorage("db.open", () => new Database(filename, { create: true })),
        (client) => Effect.sync(() => client.close()),
      )

      yield* tryStorage("db.configure", () => {
        sqlite.run("PRAGMA busy_timeout = 5000;")

        if (!isMemory) {
          sqlite.run("PRAGMA journal_mode = WAL;")
          sqlite.run("PRAGMA synchronous = NORMAL;")
        }

        sqlite.run("PRAGMA foreign_keys = ON;")
      })

      yield* tryStorage("db.migrate", () => runMigrations(sqlite, migrationSqls))

      const db = drizzle(sqlite, { schema })

      yield* tryStorage("db.seed", () => seedDefaultWorkspace(db))

      return db
    }),
  )
}

function runMigrations(
  client: Database,
  migrations: ReadonlyArray<{
    readonly version: number
    readonly sql: string
    readonly skipIfPageColumn: string | undefined
    readonly fallbackSql: string | undefined
  }>,
) {
  client.transaction(() => {
    const row = client.query<{ readonly user_version: number }, []>("PRAGMA user_version;").get()
    const currentVersion = row?.user_version ?? 0

    migrations.forEach((migration) => {
      if (migration.version <= currentVersion) return

      if (
        migration.skipIfPageColumn !== undefined &&
        hasPageColumn(client, migration.skipIfPageColumn)
      ) {
        if (migration.fallbackSql !== undefined) {
          client.run(migration.fallbackSql)
        }

        client.run(`PRAGMA user_version = ${migration.version};`)

        return
      }

      client.run(migration.sql)
      client.run(`PRAGMA user_version = ${migration.version};`)
    })
  }).immediate()
}

function hasPageColumn(client: Database, columnName: string): boolean {
  const columns = client
    .query<{ readonly name: string }, []>("PRAGMA table_info(pages);")
    .all()

  return columns.some((column) => column.name === columnName)
}

function seedDefaultWorkspace(db: TypespaceDb) {
  db.transaction(
    (tx) => {
      tx.insert(schema.users)
        .values({
          id: DEFAULT_USER_ID,
          email: "local@typespace.dev",
          display_name: "Typespace Studio",
        })
        .onConflictDoNothing()
        .run()

      const inserted = tx
        .insert(schema.workspaces)
        .values({
          id: defaultWorkspaceId,
          owner_id: DEFAULT_USER_ID,
          name: "Typespace",
          default_theme: "light",
        })
        .onConflictDoNothing()
        .returning({ id: schema.workspaces.id })
        .get()

      if (!inserted) return

      const now = new Date()

      tx.insert(schema.folders)
        .values(
          seedFolders.map((folder, index) => ({
            id: folder.id,
            workspace_id: defaultWorkspaceId,
            parent_id: folder.parentId,
            name: folder.name,
            sort_order: index,
            is_open: folder.isOpen,
            updated_at: now,
          })),
        )
        .onConflictDoNothing()
        .run()

      tx.insert(schema.pages)
        .values(
          seedPages.map((page, index) => ({
            id: page.id,
            workspace_id: defaultWorkspaceId,
            folder_id: page.folderId,
            kind: page.kind,
            title: page.title,
            sort_order: index,
            draft_doc: page.doc,
            draft_version: 1,
            plain_text: extractPlainText(page.doc),
            updated_at: now,
          })),
        )
        .onConflictDoNothing()
        .run()
    },
    { behavior: "immediate" },
  )
}
