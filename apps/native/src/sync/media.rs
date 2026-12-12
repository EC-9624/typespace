use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::config::SyncConfig;
use crate::sync::http_transport::HttpClient;
use crate::sync::{SyncError, decode_json, ensure_2xx};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PresignMediaRequest {
    workspace_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    page_id: Option<String>,
    mime_type: String,
    byte_size: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PresignMediaResponse {
    asset_id: String,
    upload_url: String,
    public_url: String,
}

pub struct MediaClient {
    config: SyncConfig,
    http: HttpClient,
    cache_dir: PathBuf,
}

impl MediaClient {
    pub fn new(config: SyncConfig, client_id: Option<String>, cache_dir: PathBuf) -> Self {
        let http = HttpClient::new(config.api_token.clone(), client_id);
        Self {
            config,
            http,
            cache_dir,
        }
    }

    pub fn is_remote(&self) -> bool {
        self.config.is_remote()
    }

    /// Resolve a relative `/media/...` path against `api_url`, or pass through an
    /// absolute `http://`/`https://` URL.
    pub fn resolve_media_url(&self, src: &str) -> Option<String> {
        if src.starts_with("http://") || src.starts_with("https://") {
            return Some(src.to_owned());
        }
        if src.starts_with("/media/") {
            return self.config.resolve_url(src);
        }
        None
    }

    /// Deterministic, traversal-safe local cache path for a media URL or `/media/...` key.
    pub fn cache_path_for_url(&self, src: &str) -> PathBuf {
        let hash = fnv1a_64(src.as_bytes());
        let ext = extract_safe_extension(src).unwrap_or("img");
        self.cache_dir.join(format!("{hash:016x}.{ext}"))
    }

    pub fn cached_local_path(&self, src: &str) -> Option<PathBuf> {
        let path = self.cache_path_for_url(src);
        path.is_file().then_some(path)
    }

    pub fn cache_bytes(&self, src: &str, bytes: &[u8]) -> Result<PathBuf, std::io::Error> {
        fs::create_dir_all(&self.cache_dir)?;
        let path = self.cache_path_for_url(src);
        let tmp = path.with_extension("tmp");
        fs::write(&tmp, bytes)?;
        fs::rename(&tmp, &path)?;
        Ok(path)
    }

    /// Upload image bytes via `POST /api/media/presign` -> `PUT <uploadUrl>` -> `POST /api/media/:id/confirm`,
    /// immediately caching the bytes locally under `cache_dir` so GPUI renders without re-downloading.
    pub fn upload_image(
        &self,
        bytes: &[u8],
        fallback_ext: &str,
        page_id: Option<&str>,
    ) -> Result<(String, PathBuf), SyncError> {
        let base_url = self
            .config
            .normalized_api_url()
            .ok_or_else(|| SyncError::Decode("media upload requires remote api_url".into()))?;
        let (mime_type, _) = detect_mime_and_ext(bytes, fallback_ext);

        let presign_resp = self.http.post_json(
            &format!("{base_url}/api/media/presign"),
            &PresignMediaRequest {
                workspace_id: self.config.workspace_id.clone(),
                page_id: page_id.map(str::to_owned),
                mime_type: mime_type.to_owned(),
                byte_size: bytes.len(),
            },
        )?;
        let presigned: PresignMediaResponse =
            decode_json(&presign_resp, &[200, 201], "invalid presign response")?;

        let upload_url = self
            .config
            .resolve_url(&presigned.upload_url)
            .ok_or_else(|| SyncError::Decode(format!("invalid uploadUrl: {}", presigned.upload_url)))?;

        let put_resp = self.http.put_bytes(&upload_url, mime_type, bytes)?;
        ensure_2xx(&put_resp)?;

        let confirm_resp = self
            .http
            .post_empty(&format!("{base_url}/api/media/{}/confirm", presigned.asset_id))?;
        ensure_2xx(&confirm_resp)?;

        let cached_path = self
            .cache_bytes(&presigned.public_url, bytes)
            .unwrap_or_else(|_| self.cache_path_for_url(&presigned.public_url));

        Ok((presigned.public_url, cached_path))
    }

    /// Download a remote or `/media/...` image once and persist it in `media-cache/`.
    pub fn fetch_and_cache(&self, src: &str) -> Result<PathBuf, SyncError> {
        if let Some(existing) = self.cached_local_path(src) {
            return Ok(existing);
        }
        let target_url = self
            .resolve_media_url(src)
            .ok_or_else(|| SyncError::Decode(format!("cannot resolve media URL: {src}")))?;
        let resp = self.http.get(&target_url)?;
        ensure_2xx(&resp)?;
        if resp.body.is_empty() {
            return Err(SyncError::Decode("empty media response body".into()));
        }
        if let Some(ct) = resp.header("content-type")
            && ct.to_ascii_lowercase().starts_with("text/html")
        {
            return Err(SyncError::Decode(format!(
                "unexpected HTML response for media URL: {src}"
            )));
        }
        let path = self
            .cache_bytes(src, &resp.body)
            .map_err(crate::workspace::SaveError::Io)?;
        Ok(path)
    }
}

/// Inspect image magic bytes first (matching `apps/server/src/features/media/media-service.ts`),
/// falling back to the filename extension when magic bytes are unrecognized.
pub fn detect_mime_and_ext(bytes: &[u8], fallback_ext: &str) -> (&'static str, &'static str) {
    if bytes.len() >= 8 && bytes[..8] == [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A] {
        return ("image/png", "png");
    }
    if bytes.len() >= 3 && bytes[..3] == [0xFF, 0xD8, 0xFF] {
        return ("image/jpeg", "jpg");
    }
    if bytes.len() >= 6 && (&bytes[..6] == b"GIF87a" || &bytes[..6] == b"GIF89a") {
        return ("image/gif", "gif");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return ("image/webp", "webp");
    }
    if bytes.len() >= 12
        && &bytes[4..8] == b"ftyp"
        && matches!(&bytes[8..12], b"avif" | b"avis" | b"mif1")
    {
        return ("image/avif", "avif");
    }

    match fallback_ext.trim_start_matches('.').to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => ("image/jpeg", "jpg"),
        "webp" => ("image/webp", "webp"),
        "gif" => ("image/gif", "gif"),
        "avif" => ("image/avif", "avif"),
        _ => ("image/png", "png"),
    }
}

pub fn is_supported_image_extension(path: &Path) -> Option<String> {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(str::to_ascii_lowercase)?;
    matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "avif" | "bmp" | "tiff" | "tif"
    )
    .then_some(ext)
}

fn extract_safe_extension(src: &str) -> Option<&'static str> {
    let without_query = src.split(['?', '#']).next().unwrap_or(src);
    let last_segment = without_query.rsplit('/').next().unwrap_or("");
    let (_, ext) = last_segment.rsplit_once('.')?;
    match ext.to_ascii_lowercase().as_str() {
        "png" => Some("png"),
        "jpg" | "jpeg" => Some("jpg"),
        "webp" => Some("webp"),
        "gif" => Some("gif"),
        "avif" => Some("avif"),
        "bmp" => Some("bmp"),
        _ => None,
    }
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    use serde_json::json;

    use crate::sync::test_util::{
        format_http_response, json_http_response, spawn_mock_http_server, temp_test_dir,
    };

    #[test]
    fn detects_magic_bytes_and_builds_safe_cache_paths() {
        let png = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00];
        assert_eq!(detect_mime_and_ext(&png, "jpg"), ("image/png", "png"));

        let jpg = [0xFF, 0xD8, 0xFF, 0xE0];
        assert_eq!(detect_mime_and_ext(&jpg, "png"), ("image/jpeg", "jpg"));

        let cache_dir = temp_test_dir("media-cache-paths");
        let client = MediaClient::new(
            SyncConfig {
                api_url: Some("http://127.0.0.1:3001".into()),
                api_token: None,
                workspace_id: "ws-1".into(),
            },
            None,
            cache_dir.clone(),
        );
        assert_eq!(
            client.resolve_media_url("/media/ws-1/abc.png").as_deref(),
            Some("http://127.0.0.1:3001/media/ws-1/abc.png")
        );
        let p = client.cache_path_for_url("/media/ws-1/../../evil.png");
        assert_eq!(p.parent(), Some(cache_dir.as_path()));
        assert_eq!(p.extension().and_then(|s| s.to_str()), Some("png"));
    }

    #[test]
    fn presign_upload_confirm_and_fetch_cache_roundtrip() {
        let uploaded_bytes: Arc<Mutex<Vec<u8>>> = Arc::new(Mutex::new(Vec::new()));
        let confirmed = Arc::new(AtomicBool::new(false));
        let uploaded_clone = Arc::clone(&uploaded_bytes);
        let confirmed_clone = Arc::clone(&confirmed);

        let server = spawn_mock_http_server(move |req| match (req.method.as_str(), req.path.as_str()) {
            ("POST", "/api/media/presign") => json_http_response(
                201,
                &json!({
                    "assetId": "asset-99",
                    "storageKey": "ws-1/asset-99.png",
                    "uploadUrl": "/api/media/upload/asset-99",
                    "publicUrl": "/media/ws-1/asset-99.png"
                }),
            ),
            ("PUT", "/api/media/upload/asset-99") => {
                *uploaded_clone.lock().unwrap() = req.body;
                b"HTTP/1.1 204 No Content\r\n\r\n".to_vec()
            }
            ("POST", "/api/media/asset-99/confirm") => {
                confirmed_clone.store(true, Ordering::Relaxed);
                json_http_response(
                    200,
                    &json!({
                        "id": "asset-99",
                        "workspaceId": "ws-1",
                        "pageId": null,
                        "storageKey": "ws-1/asset-99.png",
                        "publicUrl": "/media/ws-1/asset-99.png",
                        "mimeType": "image/png",
                        "byteSize": uploaded_clone.lock().unwrap().len(),
                        "width": null,
                        "height": null,
                        "status": "ready",
                        "createdAt": "2026-01-01T00:00:00Z"
                    }),
                )
            }
            ("GET", "/media/ws-1/asset-99.png") => {
                let bytes = uploaded_clone.lock().unwrap().clone();
                format_http_response(200, "image/png", &bytes)
            }
            _ => b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n".to_vec(),
        });

        let cache_dir = temp_test_dir("media-cache-upload");
        let cfg = SyncConfig {
            api_url: Some(server.base_url.clone()),
            api_token: None,
            workspace_id: "ws-1".into(),
        };
        let client = MediaClient::new(cfg.clone(), Some("native-1".into()), cache_dir.clone());
        let png = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 42, 43];

        let (public_url, cached_path) = client.upload_image(&png, "png", Some("p1")).unwrap();
        assert_eq!(public_url, "/media/ws-1/asset-99.png");
        assert!(confirmed.load(Ordering::Relaxed));
        assert_eq!(*uploaded_bytes.lock().unwrap(), png);
        assert_eq!(fs::read(&cached_path).unwrap(), png);

        // Second client with fresh cache downloads from GET /media/...
        let cache_dir2 = temp_test_dir("media-cache-download");
        let client2 = MediaClient::new(cfg, Some("native-2".into()), cache_dir2.clone());
        let downloaded = client2.fetch_and_cache(&public_url).unwrap();
        assert_eq!(fs::read(&downloaded).unwrap(), png);

        drop(server);
        let _ = fs::remove_dir_all(&cache_dir);
        let _ = fs::remove_dir_all(&cache_dir2);
    }
}
