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
import { schema } from "./schema.ts"

const DEFAULT_USER_ID = "00000000-0000-4000-8000-000000000000"

interface MigrationSpec {
  readonly version: number
  readonly url: URL
  readonly skipIfPageColumn?: string
}

const MIGRATIONS: ReadonlyArray<MigrationSpec> = [
  { version: 1, url: new URL("./migrations/001_init.sql", import.meta.url) },
  {
    version: 2,
    url: new URL("./migrations/002_page_sort_order.sql", import.meta.url),
    skipIfPageColumn: "sort_order",
  },
  {
    version: 3,
    url: new URL("./migrations/003_file_kind.sql", import.meta.url),
    skipIfPageColumn: "kind",
  },
]

export type TypespaceDb = BunSQLiteDatabase<typeof schema>

export class DbService extends Context.Service<DbService, TypespaceDb>()("@typespace/Db") {}

export function sqliteDbLayer(filename = ":memory:"): Layer.Layer<DbService> {
  return Layer.effect(
    DbService,
    Effect.gen(function* () {
      const migrationSqls = yield* Effect.forEach(MIGRATIONS, (migration) =>
        Effect.promise(() => Bun.file(migration.url).text()).pipe(
          Effect.map((sql) => ({
            version: migration.version,
            sql,
            skipIfPageColumn: migration.skipIfPageColumn,
          })),
        ),
      )

      // Scoped resource: SQLite opens once per layer and closes automatically when the server/test scope ends.
      const sqlite = yield* Effect.acquireRelease(
        Effect.sync(() => {
          if (filename !== ":memory:" && !filename.startsWith("file:")) {
            mkdirSync(dirname(filename), { recursive: true })
          }

          const client = new Database(filename, { create: true })

          client.run("PRAGMA busy_timeout = 5000;")

          if (filename !== ":memory:") {
            client.run("PRAGMA journal_mode = WAL;")
            client.run("PRAGMA synchronous = NORMAL;")
          }

          client.run("PRAGMA foreign_keys = ON;")
          runMigrations(client, migrationSqls)

          return client
        }),
        (client) => Effect.sync(() => client.close()),
      )

      const db = drizzle(sqlite, { schema })

      yield* Effect.sync(() => seedDefaultWorkspace(db))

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
  }>,
) {
  const row = client.prepare<{ readonly user_version: number }, []>("PRAGMA user_version;").get()
  const currentVersion = row?.user_version ?? 0

  migrations.forEach((migration) => {
    if (migration.version <= currentVersion) return

    if (
      migration.skipIfPageColumn !== undefined &&
      hasPageColumn(client, migration.skipIfPageColumn)
    ) {
      client.run(`PRAGMA user_version = ${migration.version};`)

      return
    }

    client.transaction(() => {
      client.run(migration.sql)
      client.run(`PRAGMA user_version = ${migration.version};`)
    })()
  })
}

function hasPageColumn(client: Database, columnName: string): boolean {
  const columns = client
    .prepare<{ readonly name: string }, []>("PRAGMA table_info(pages);")
    .all()

  return columns.some((column) => column.name === columnName)
}

function seedDefaultWorkspace(db: TypespaceDb) {
  db.insert(schema.users)
    .values({
      id: DEFAULT_USER_ID,
      email: "local@typespace.dev",
      display_name: "Typespace Studio",
    })
    .onConflictDoNothing()
    .run()

  const inserted = db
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

  db.transaction((tx) => {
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
  })
}
