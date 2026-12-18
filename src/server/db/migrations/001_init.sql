-- Typespace Initial SQLite Schema (Bun bun:sqlite + Drizzle)
-- PRAGMA foreign_keys = ON is enabled by client.ts before migrations run inside a transaction.

CREATE TABLE IF NOT EXISTS users (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  display_name text NOT NULL,
  created_at integer NOT NULL DEFAULT (unixepoch() * 1000)
);

CREATE TABLE IF NOT EXISTS workspaces (
  id text PRIMARY KEY,
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  default_theme text NOT NULL DEFAULT 'light' CHECK (default_theme IN ('light', 'dark')),
  created_at integer NOT NULL DEFAULT (unixepoch() * 1000)
);

CREATE TABLE IF NOT EXISTS folders (
  id text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  parent_id text REFERENCES folders(id) ON DELETE SET NULL,
  name text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  is_open integer NOT NULL DEFAULT 1,
  deleted_at integer,
  updated_at integer NOT NULL DEFAULT (unixepoch() * 1000)
);

CREATE TABLE IF NOT EXISTS media_assets (
  id text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  page_id text,
  storage_key text NOT NULL UNIQUE,
  public_url text NOT NULL,
  mime_type text NOT NULL,
  byte_size integer NOT NULL,
  width integer,
  height integer,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'orphaned')),
  created_at integer NOT NULL DEFAULT (unixepoch() * 1000)
);

CREATE TABLE IF NOT EXISTS pages (
  id text PRIMARY KEY,
  workspace_id text NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  folder_id text REFERENCES folders(id) ON DELETE SET NULL,
  title text NOT NULL DEFAULT '',
  draft_doc text NOT NULL,
  draft_version integer NOT NULL DEFAULT 1,
  plain_text text NOT NULL DEFAULT '',
  updated_at integer NOT NULL DEFAULT (unixepoch() * 1000),
  deleted_at integer
);

CREATE INDEX IF NOT EXISTS pages_ws_folder_idx
  ON pages (workspace_id, folder_id, updated_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS media_pending_idx
  ON media_assets (status, created_at)
  WHERE status IN ('pending', 'orphaned');
