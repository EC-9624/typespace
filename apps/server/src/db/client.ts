import { mkdirSync } from "node:fs"
import { dirname } from "node:path"
import { Database } from "bun:sqlite"
import { type BunSQLiteDatabase, drizzle } from "drizzle-orm/bun-sqlite"
import { Context, Effect, Layer } from "effect"
import { defaultWorkspaceId } from "@typespace/shared/domain/document"
import { schema } from "./schema.ts"

const DEFAULT_USER_ID = "00000000-0000-4000-8000-000000000000"

const MIGRATIONS: ReadonlyArray<{ readonly version: number; readonly url: URL }> = [
  { version: 1, url: new URL("./migrations/001_init.sql", import.meta.url) },
  { version: 2, url: new URL("./migrations/002_page_sort_order.sql", import.meta.url) },
  { version: 3, url: new URL("./migrations/003_file_kind.sql", import.meta.url) },
]

export type TypespaceDb = BunSQLiteDatabase<typeof schema>

export class DbService extends Context.Service<DbService, TypespaceDb>()("@typespace/Db") {}

export function sqliteDbLayer(filename = ":memory:"): Layer.Layer<DbService> {
  return Layer.effect(
    DbService,
    Effect.gen(function* () {
      const migrationSqls = yield* Effect.forEach(MIGRATIONS, (migration) =>
        Effect.promise(() => Bun.file(migration.url).text()).pipe(
          Effect.map((sql) => ({ version: migration.version, sql })),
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
          seedDefaultWorkspace(client)

          return client
        }),
        (client) => Effect.sync(() => client.close()),
      )

      return drizzle(sqlite, { schema })
    }),
  )
}

function runMigrations(
  client: Database,
  migrations: ReadonlyArray<{ readonly version: number; readonly sql: string }>,
) {
  const row = client.prepare<{ readonly user_version: number }, []>("PRAGMA user_version;").get()
  const currentVersion = row?.user_version ?? 0

  migrations.forEach((migration) => {
    if (migration.version <= currentVersion) return

    if (migration.version === 2 && hasPageColumn(client, "sort_order")) {
      client.run(`PRAGMA user_version = ${migration.version};`)

      return
    }

    if (migration.version === 3 && hasPageColumn(client, "kind")) {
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

function seedDefaultWorkspace(client: Database) {
  client
    .prepare(
      "INSERT OR IGNORE INTO users (id, email, display_name) VALUES (?, ?, ?)",
    )
    .run(DEFAULT_USER_ID, "local@typespace.dev", "Typespace Studio")

  client
    .prepare(
      "INSERT OR IGNORE INTO workspaces (id, owner_id, name, default_theme) VALUES (?, ?, ?, ?)",
    )
    .run(defaultWorkspaceId, DEFAULT_USER_ID, "Typespace", "light")
}
