use std::fs;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::workspace::app_data_dir;

pub const DEFAULT_WORKSPACE_ID: &str = "00000000-0000-4000-8000-000000000001";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncConfig {
    #[serde(default)]
    pub api_url: Option<String>,
    #[serde(default)]
    pub api_token: Option<String>,
    #[serde(default = "default_workspace_id")]
    pub workspace_id: String,
}

impl Default for SyncConfig {
    fn default() -> Self {
        Self {
            api_url: None,
            api_token: None,
            workspace_id: default_workspace_id(),
        }
    }
}

pub fn default_workspace_id() -> String {
    DEFAULT_WORKSPACE_ID.to_owned()
}

impl SyncConfig {
    /// Load sync configuration from `app_data_dir()/config.json` (if present),
    /// overlaid with environment variables `TYPESPACE_API_URL`, `TYPESPACE_API_TOKEN`,
    /// and `TYPESPACE_WORKSPACE_ID`.
    pub fn load() -> Self {
        Self::load_from_dir_and_env(&app_data_dir(), |key| std::env::var(key).ok())
    }

    pub fn load_from_dir_and_env<F>(dir: &Path, mut env_get: F) -> Self
    where
        F: FnMut(&str) -> Option<String>,
    {
        let mut config = Self::load_from_file(&dir.join("config.json")).unwrap_or_default();

        if let Some(raw_url) = env_get("TYPESPACE_API_URL") {
            config.api_url = normalize_optional_url(raw_url);
        } else {
            config.api_url = config.api_url.and_then(normalize_optional_url);
        }

        if let Some(raw_token) = env_get("TYPESPACE_API_TOKEN") {
            config.api_token = normalize_optional_nonempty(raw_token);
        } else {
            config.api_token = config.api_token.and_then(normalize_optional_nonempty);
        }

        if let Some(raw_ws) = env_get("TYPESPACE_WORKSPACE_ID") {
            config.workspace_id = normalize_workspace_id(raw_ws);
        } else {
            config.workspace_id = normalize_workspace_id(config.workspace_id);
        }

        config
    }

    fn load_from_file(path: &Path) -> Option<Self> {
        let bytes = fs::read(path).ok()?;
        serde_json::from_slice::<Self>(&bytes).ok()
    }

    pub fn is_remote(&self) -> bool {
        self.api_url.is_some()
    }

    pub fn normalized_api_url(&self) -> Option<&str> {
        self.api_url.as_deref()
    }

    /// Resolve a relative API/media path (starting with `/`) against `api_url`,
    /// or return an absolute `http://`/`https://` URL unchanged.
    pub fn resolve_url(&self, path_or_url: &str) -> Option<String> {
        if path_or_url.starts_with("http://") || path_or_url.starts_with("https://") {
            return Some(path_or_url.to_owned());
        }
        if path_or_url.starts_with('/') {
            let base = self.api_url.as_deref()?;
            return Some(format!("{}{path_or_url}", base.trim_end_matches('/')));
        }
        None
    }
}

fn normalize_optional_nonempty(raw: String) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_owned())
    }
}

fn normalize_optional_url(raw: String) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_owned())
    }
}

fn normalize_workspace_id(raw: String) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        default_workspace_id()
    } else {
        trimmed.to_owned()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_test_dir(tag: &str) -> std::path::PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("typespace-config-{tag}-{nanos}"));
        fs::create_dir_all(&dir).expect("create temp test dir");
        dir
    }

    #[test]
    fn defaults_to_local_only_mode_with_default_workspace_id() {
        let dir = temp_test_dir("defaults");
        let cfg = SyncConfig::load_from_dir_and_env(&dir, |_| None);
        assert!(!cfg.is_remote());
        assert_eq!(cfg.api_url, None);
        assert_eq!(cfg.api_token, None);
        assert_eq!(cfg.workspace_id, DEFAULT_WORKSPACE_ID);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn loads_config_json_and_normalizes_trailing_slash() {
        let dir = temp_test_dir("file");
        fs::write(
            dir.join("config.json"),
            r#"{
                "api_url": "http://127.0.0.1:3001/",
                "api_token": "secret-token",
                "workspace_id": "ws-custom"
            }"#,
        )
        .expect("write config.json");

        let cfg = SyncConfig::load_from_dir_and_env(&dir, |_| None);
        assert!(cfg.is_remote());
        assert_eq!(cfg.normalized_api_url(), Some("http://127.0.0.1:3001"));
        assert_eq!(cfg.api_token.as_deref(), Some("secret-token"));
        assert_eq!(cfg.workspace_id, "ws-custom");
        assert_eq!(
            cfg.resolve_url("/media/ws/img.png").as_deref(),
            Some("http://127.0.0.1:3001/media/ws/img.png")
        );
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn env_vars_override_config_file_and_empty_url_disables_remote() {
        let dir = temp_test_dir("env-override");
        fs::write(
            dir.join("config.json"),
            r#"{
                "api_url": "http://file-host:3001",
                "api_token": "file-token",
                "workspace_id": "ws-file"
            }"#,
        )
        .expect("write config.json");

        let mut env = HashMap::new();
        env.insert("TYPESPACE_API_URL", "https://notes.example.com/".to_owned());
        env.insert("TYPESPACE_API_TOKEN", "env-token".to_owned());
        env.insert("TYPESPACE_WORKSPACE_ID", "ws-env".to_owned());

        let cfg = SyncConfig::load_from_dir_and_env(&dir, |k| env.get(k).cloned());
        assert_eq!(cfg.normalized_api_url(), Some("https://notes.example.com"));
        assert_eq!(cfg.api_token.as_deref(), Some("env-token"));
        assert_eq!(cfg.workspace_id, "ws-env");

        let mut empty_env = HashMap::new();
        empty_env.insert("TYPESPACE_API_URL", "   ".to_owned());
        empty_env.insert("TYPESPACE_API_TOKEN", String::new());
        empty_env.insert("TYPESPACE_WORKSPACE_ID", String::new());
        let local_cfg = SyncConfig::load_from_dir_and_env(&dir, |k| empty_env.get(k).cloned());
        assert!(!local_cfg.is_remote());
        assert_eq!(local_cfg.api_token, None);
        assert_eq!(local_cfg.workspace_id, DEFAULT_WORKSPACE_ID);

        let _ = fs::remove_dir_all(&dir);
    }
}
