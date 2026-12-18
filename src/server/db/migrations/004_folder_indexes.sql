-- Add workspace/ordering and parent indexes for folders

CREATE INDEX IF NOT EXISTS folders_ws_sort_idx
  ON folders (workspace_id, sort_order ASC, updated_at ASC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS folders_ws_parent_idx
  ON folders (workspace_id, parent_id)
  WHERE deleted_at IS NULL;
