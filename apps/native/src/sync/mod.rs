pub mod events;
pub mod http;
pub mod http_transport;
pub mod local;
pub mod media;

use std::error::Error;
use std::fmt;
use std::sync::Arc;

use serde_json::Value;

use crate::config::SyncConfig;
use crate::sync::http::HttpSync;
use crate::sync::http_transport::TransportError;
use crate::sync::local::LocalSync;
use crate::workspace::{SaveError, WorkspaceData, storage_path};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PageVersion {
    pub page_id: String,
    pub draft_version: i64,
}

#[derive(Clone, Debug, PartialEq)]
pub struct VersionConflict {
    pub page_id: String,
    pub expected_version: i64,
    pub server_version: i64,
    pub server_doc: Value,
}

#[derive(Clone, Debug, PartialEq)]
pub enum SyncSaveOutcome {
    LocalSaved,
    Synced {
        page_id: String,
        draft_version: i64,
        updated_versions: Vec<PageVersion>,
    },
    Conflict(VersionConflict),
}

#[derive(Clone, Debug)]
pub struct SyncLoadResult {
    pub data: WorkspaceData,
    pub from_remote: bool,
}

#[derive(Debug)]
pub enum SyncError {
    LocalIo(SaveError),
    Transport(TransportError),
    HttpStatus { status: u16, body: String },
    Decode(String),
}

impl SyncError {
    pub fn is_offline(&self) -> bool {
        matches!(self, Self::Transport(_))
    }
}

impl fmt::Display for SyncError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::LocalIo(err) => write!(f, "local storage error: {err}"),
            Self::Transport(err) => write!(f, "{err}"),
            Self::HttpStatus { status, body } => {
                if body.is_empty() {
                    write!(f, "server returned HTTP {status}")
                } else {
                    write!(f, "server returned HTTP {status}: {body}")
                }
            }
            Self::Decode(msg) => write!(f, "response decode error: {msg}"),
        }
    }
}

impl Error for SyncError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::LocalIo(err) => Some(err),
            Self::Transport(err) => Some(err),
            _ => None,
        }
    }
}

impl From<SaveError> for SyncError {
    fn from(err: SaveError) -> Self {
        Self::LocalIo(err)
    }
}

impl From<TransportError> for SyncError {
    fn from(err: TransportError) -> Self {
        Self::Transport(err)
    }
}

pub trait WorkspaceSync: Send + Sync {
    fn is_remote(&self) -> bool;
    fn client_id(&self) -> Option<&str>;
    fn load(&self) -> Result<SyncLoadResult, SyncError>;
    fn save(
        &self,
        snapshot: &WorkspaceData,
        active_page_id: &str,
    ) -> Result<SyncSaveOutcome, SyncError>;
    fn force_reload(&self) -> Result<Option<WorkspaceData>, SyncError>;
}

pub fn create_workspace_sync(config: &SyncConfig) -> Arc<dyn WorkspaceSync> {
    let path = storage_path();
    if config.is_remote() {
        Arc::new(HttpSync::new(config.clone(), path))
    } else {
        Arc::new(LocalSync::new(path))
    }
}
