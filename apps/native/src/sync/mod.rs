pub mod events;
pub mod http;
pub mod http_transport;
pub mod local;
pub mod media;

use std::error::Error;
use std::fmt;
use std::sync::Arc;

use serde::de::DeserializeOwned;
use serde_json::Value;

use crate::config::SyncConfig;
use crate::sync::http::HttpSync;
use crate::sync::http_transport::{HttpResponse, TransportError};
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

pub(crate) fn ensure_status(resp: &HttpResponse, allowed: &[u16]) -> Result<(), SyncError> {
    if allowed.contains(&resp.status) {
        Ok(())
    } else {
        Err(SyncError::HttpStatus {
            status: resp.status,
            body: resp.body_text(),
        })
    }
}

pub(crate) fn ensure_2xx(resp: &HttpResponse) -> Result<(), SyncError> {
    if (200..300).contains(&resp.status) {
        Ok(())
    } else {
        Err(SyncError::HttpStatus {
            status: resp.status,
            body: resp.body_text(),
        })
    }
}

pub(crate) fn decode_json<T: DeserializeOwned>(
    resp: &HttpResponse,
    allowed: &[u16],
    context: &str,
) -> Result<T, SyncError> {
    ensure_status(resp, allowed)?;
    resp.json()
        .map_err(|err| SyncError::Decode(format!("{context}: {err}")))
}

#[cfg(test)]
pub(crate) mod test_util {
    use std::io::{BufRead, BufReader, Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::path::PathBuf;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::thread;
    use std::time::{Duration, SystemTime, UNIX_EPOCH};

    use serde_json::Value;

    static TEMP_DIR_SEQ: AtomicU64 = AtomicU64::new(1);

    pub(crate) fn temp_test_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let seq = TEMP_DIR_SEQ.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!("typespace-{tag}-{nanos}-{seq}"))
    }

    pub(crate) struct MockRequest {
        pub method: String,
        pub path: String,
        pub head: String,
        pub body: Vec<u8>,
    }

    pub(crate) fn read_http_request(stream: &TcpStream) -> Option<MockRequest> {
        let mut reader = BufReader::new(stream.try_clone().ok()?);
        let mut head = String::new();
        let mut req_line = String::new();
        if reader.read_line(&mut req_line).ok()? == 0 {
            return None;
        }
        let mut parts = req_line.split_whitespace();
        let method = parts.next().unwrap_or("").to_owned();
        let path = parts.next().unwrap_or("").to_owned();
        head.push_str(&req_line);

        let mut content_len = 0usize;
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line).ok()? == 0 {
                break;
            }
            if line.to_ascii_lowercase().starts_with("content-length:") {
                content_len = line
                    .split_once(':')
                    .map(|(_, v)| v.trim().parse().unwrap_or(0))
                    .unwrap_or(0);
            }
            head.push_str(&line);
            if line == "\r\n" || line == "\n" {
                break;
            }
        }

        let mut body = vec![0u8; content_len];
        if content_len > 0 {
            let _ = reader.read_exact(&mut body);
        }
        Some(MockRequest {
            method,
            path,
            head,
            body,
        })
    }

    pub(crate) fn format_http_response(status: u16, content_type: &str, body: &[u8]) -> Vec<u8> {
        let mut out = format!(
            "HTTP/1.1 {status} OK\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        )
        .into_bytes();
        out.extend_from_slice(body);
        out
    }

    pub(crate) fn json_http_response(status: u16, value: &Value) -> Vec<u8> {
        let payload = serde_json::to_vec(value).expect("serialize mock json");
        format_http_response(status, "application/json", &payload)
    }

    pub(crate) struct MockHttpServer {
        pub base_url: String,
        stop: Arc<AtomicBool>,
    }

    impl Drop for MockHttpServer {
        fn drop(&mut self) {
            self.stop.store(true, Ordering::Relaxed);
        }
    }

    pub(crate) fn spawn_mock_http_server(
        mut handler: impl FnMut(MockRequest) -> Vec<u8> + Send + 'static,
    ) -> MockHttpServer {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock http server");
        listener.set_nonblocking(true).expect("set nonblocking");
        let port = listener.local_addr().expect("local addr").port();
        let stop = Arc::new(AtomicBool::new(false));
        let stop_flag = Arc::clone(&stop);

        thread::spawn(move || {
            while !stop_flag.load(Ordering::Relaxed) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        let _ = stream.set_nonblocking(false);
                        let Some(req) = read_http_request(&stream) else {
                            continue;
                        };
                        let resp = handler(req);
                        let _ = stream.write_all(&resp);
                        let _ = stream.flush();
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(5));
                    }
                    Err(_) => break,
                }
            }
        });

        MockHttpServer {
            base_url: format!("http://127.0.0.1:{port}"),
            stop,
        }
    }
}
