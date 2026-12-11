-- Add explicit sidebar ordering column for pages

ALTER TABLE pages ADD COLUMN sort_order integer NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS pages_ws_sort_idx
  ON pages (workspace_id, sort_order ASC, updated_at DESC)
  WHERE deleted_at IS NULL;
