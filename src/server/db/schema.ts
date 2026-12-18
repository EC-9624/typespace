import { desc, sql } from "drizzle-orm"
import {
  type AnySQLiteColumn,
  check,
  index,
  integer,
  sqliteTable,
  text,
} from "drizzle-orm/sqlite-core"
import type { FileKind, TypespaceDoc } from "../../shared/domain/document.ts"

const users = sqliteTable("users", {
  id: text().primaryKey(),
  email: text().notNull().unique(),
  display_name: text().notNull(),
  created_at: integer({ mode: "timestamp_ms" })
    .notNull()
    .default(sql`(unixepoch() * 1000)`),
})

const workspaces = sqliteTable(
  "workspaces",
  {
    id: text().primaryKey(),
    owner_id: text()
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text().notNull(),
    default_theme: text({ enum: ["light", "dark"] })
      .notNull()
      .default("light"),
    created_at: integer({ mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    check("workspaces_default_theme_check", sql`${table.default_theme} in ('light', 'dark')`),
  ],
)

export const folders = sqliteTable(
  "folders",
  {
    id: text().primaryKey(),
    workspace_id: text()
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    parent_id: text().references((): AnySQLiteColumn => folders.id, { onDelete: "set null" }),
    name: text().notNull(),
    sort_order: integer().notNull().default(0),
    is_open: integer({ mode: "boolean" }).notNull().default(true),
    deleted_at: integer({ mode: "timestamp_ms" }),
    updated_at: integer({ mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    index("folders_ws_sort_idx")
      .on(table.workspace_id, table.sort_order, table.updated_at)
      .where(sql`${table.deleted_at} is null`),
    index("folders_ws_parent_idx")
      .on(table.workspace_id, table.parent_id)
      .where(sql`${table.deleted_at} is null`),
  ],
)

export const media_assets = sqliteTable(
  "media_assets",
  {
    id: text().primaryKey(),
    workspace_id: text()
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    page_id: text(),
    storage_key: text().notNull().unique(),
    public_url: text().notNull(),
    mime_type: text().notNull(),
    byte_size: integer().notNull(),
    width: integer(),
    height: integer(),
    status: text({ enum: ["pending", "ready", "orphaned"] })
      .notNull()
      .default("pending"),
    created_at: integer({ mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
  },
  (table) => [
    check("media_assets_status_check", sql`${table.status} in ('pending', 'ready', 'orphaned')`),
    index("media_pending_idx")
      .on(table.status, table.created_at)
      .where(sql`${table.status} in ('pending', 'orphaned')`),
  ],
)

export const pages = sqliteTable(
  "pages",
  {
    id: text().primaryKey(),
    workspace_id: text()
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    folder_id: text().references(() => folders.id, { onDelete: "set null" }),
    kind: text().$type<FileKind>().notNull().default("note"),
    title: text().notNull().default(""),
    sort_order: integer().notNull().default(0),
    draft_doc: text({ mode: "json" }).$type<TypespaceDoc>().notNull(),
    draft_version: integer().notNull().default(1),
    plain_text: text().notNull().default(""),
    updated_at: integer({ mode: "timestamp_ms" })
      .notNull()
      .default(sql`(unixepoch() * 1000)`),
    deleted_at: integer({ mode: "timestamp_ms" }),
  },
  (table) => [
    index("pages_ws_folder_idx")
      .on(table.workspace_id, table.folder_id, desc(table.updated_at))
      .where(sql`${table.deleted_at} is null`),
    index("pages_ws_sort_idx")
      .on(table.workspace_id, table.sort_order, desc(table.updated_at))
      .where(sql`${table.deleted_at} is null`),
  ],
)

export const schema = {
  users,
  workspaces,
  folders,
  media_assets,
  pages,
}
