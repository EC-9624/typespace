use std::path::PathBuf;

use crate::sync::{SyncError, SyncLoadResult, SyncSaveOutcome, WorkspaceSync};
use crate::workspace::WorkspaceData;

pub struct LocalSync {
    path: PathBuf,
}

impl LocalSync {
    pub fn new(path: PathBuf) -> Self {
        Self { path }
    }
}

impl WorkspaceSync for LocalSync {
    fn is_remote(&self) -> bool {
        false
    }

    fn client_id(&self) -> Option<&str> {
        None
    }

    fn load(&self) -> Result<SyncLoadResult, SyncError> {
        let data = WorkspaceData::load_from_path(&self.path).unwrap_or_else(WorkspaceData::seed);
        Ok(SyncLoadResult {
            data,
            from_remote: false,
        })
    }

    fn save(
        &self,
        snapshot: &WorkspaceData,
        _active_page_id: &str,
    ) -> Result<SyncSaveOutcome, SyncError> {
        snapshot.save_to_path(&self.path)?;
        Ok(SyncSaveOutcome::LocalSaved)
    }

    fn force_reload(&self) -> Result<Option<WorkspaceData>, SyncError> {
        Ok(WorkspaceData::load_from_path(&self.path))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn local_sync_saves_and_loads_atomically() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("typespace-local-sync-{nanos}"));
        let path = dir.join("workspace.json");
        let sync = LocalSync::new(path);

        let mut data = WorkspaceData::seed();
        data.pages[0].title = "Saved Locally".into();

        let outcome = sync.save(&data, &data.active_page_id).unwrap();
        assert_eq!(outcome, SyncSaveOutcome::LocalSaved);

        let loaded = sync.load().unwrap();
        assert!(!loaded.from_remote);
        assert_eq!(loaded.data.pages[0].title, "Saved Locally");

        let _ = fs::remove_dir_all(&dir);
    }
}
