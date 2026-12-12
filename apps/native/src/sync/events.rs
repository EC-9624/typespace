use std::collections::VecDeque;
use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, Waker};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use serde::Deserialize;

use crate::config::SyncConfig;
use crate::sync::http_transport::{HttpClient, SseFrame};

const INITIAL_BACKOFF_MS: u64 = 1000;
const MAX_BACKOFF_MS: u64 = 15_000;
const SLEEP_SLICE_MS: u64 = 200;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceChangeEvent {
    #[serde(rename = "type")]
    pub kind: String,
    pub workspace_id: String,
    pub entity_id: String,
    pub version: Option<i64>,
    pub client_id: Option<String>,
    pub timestamp: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SseConnectionState {
    Connecting,
    Connected,
    Reconnecting,
    Disconnected,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SyncEvent {
    StateChanged(SseConnectionState),
    RemoteChange(WorkspaceChangeEvent),
}

/// Parse a raw SSE frame into a `SyncEvent`, filtering out echoed `workspace_change`
/// frames originated by `self_client_id`.
pub fn parse_sync_event_frame(frame: &SseFrame, self_client_id: &str) -> Option<SyncEvent> {
    match frame.event.as_str() {
        "connected" => Some(SyncEvent::StateChanged(SseConnectionState::Connected)),
        "workspace_change" => {
            let event: WorkspaceChangeEvent = serde_json::from_str(&frame.data).ok()?;
            if event.client_id.as_deref() == Some(self_client_id) {
                return None;
            }
            Some(SyncEvent::RemoteChange(event))
        }
        _ => None,
    }
}

struct ChannelInner<T> {
    queue: VecDeque<T>,
    closed: bool,
    waker: Option<Waker>,
}

pub struct AsyncSender<T> {
    inner: Arc<Mutex<ChannelInner<T>>>,
}

impl<T> AsyncSender<T> {
    pub fn send(&self, value: T) -> bool {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if guard.closed {
            return false;
        }
        guard.queue.push_back(value);
        if let Some(waker) = guard.waker.take() {
            drop(guard);
            waker.wake();
        }
        true
    }
}

impl<T> Drop for AsyncSender<T> {
    fn drop(&mut self) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.closed = true;
        if let Some(waker) = guard.waker.take() {
            drop(guard);
            waker.wake();
        }
    }
}

pub struct AsyncReceiver<T> {
    inner: Arc<Mutex<ChannelInner<T>>>,
}

impl<T> AsyncReceiver<T> {
    pub fn recv(&self) -> RecvFuture<'_, T> {
        RecvFuture {
            inner: &self.inner,
        }
    }
}

impl<T> Drop for AsyncReceiver<T> {
    fn drop(&mut self) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.closed = true;
        guard.waker = None;
    }
}

pub struct RecvFuture<'a, T> {
    inner: &'a Arc<Mutex<ChannelInner<T>>>,
}

impl<T> Future for RecvFuture<'_, T> {
    type Output = Option<T>;

    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(item) = guard.queue.pop_front() {
            return Poll::Ready(Some(item));
        }
        if guard.closed {
            return Poll::Ready(None);
        }
        guard.waker = Some(cx.waker().clone());
        Poll::Pending
    }
}

pub fn async_channel<T>() -> (AsyncSender<T>, AsyncReceiver<T>) {
    let inner = Arc::new(Mutex::new(ChannelInner {
        queue: VecDeque::new(),
        closed: false,
        waker: None,
    }));
    (
        AsyncSender {
            inner: Arc::clone(&inner),
        },
        AsyncReceiver { inner },
    )
}

/// Handle to the background SSE subscriber thread; signals clean shutdown on drop.
pub struct EventSubscription {
    stop: Arc<AtomicBool>,
    _handle: Option<JoinHandle<()>>,
}

impl Drop for EventSubscription {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}

pub fn spawn_sse_subscription(
    config: SyncConfig,
    client_id: String,
) -> (EventSubscription, AsyncReceiver<SyncEvent>) {
    let (tx, rx) = async_channel();
    let stop = Arc::new(AtomicBool::new(false));
    let stop_flag = Arc::clone(&stop);

    let handle = thread::Builder::new()
        .name("typespace-sse".into())
        .spawn(move || {
            run_sse_loop(config, client_id, tx, stop_flag);
        })
        .ok();

    (
        EventSubscription {
            stop,
            _handle: handle,
        },
        rx,
    )
}

fn run_sse_loop(
    config: SyncConfig,
    client_id: String,
    tx: AsyncSender<SyncEvent>,
    stop: Arc<AtomicBool>,
) {
    let Some(base_url) = config.normalized_api_url().map(str::to_owned) else {
        let _ = tx.send(SyncEvent::StateChanged(SseConnectionState::Disconnected));
        return;
    };
    let events_url = format!("{base_url}/api/workspaces/{}/events", config.workspace_id);
    let http = HttpClient::new(config.api_token.clone(), Some(client_id.clone()));
    let mut backoff_ms = INITIAL_BACKOFF_MS;
    let mut ever_connected = false;

    while !stop.load(Ordering::Relaxed) {
        let state = if ever_connected {
            SseConnectionState::Reconnecting
        } else {
            SseConnectionState::Connecting
        };
        if !tx.send(SyncEvent::StateChanged(state)) {
            return;
        }

        match http.open_sse_stream(&events_url) {
            Ok(mut stream) => {
                ever_connected = true;
                backoff_ms = INITIAL_BACKOFF_MS;
                if !tx.send(SyncEvent::StateChanged(SseConnectionState::Connected)) {
                    return;
                }

                loop {
                    if stop.load(Ordering::Relaxed) {
                        return;
                    }
                    match stream.next_frame(&stop) {
                        Ok(Some(frame)) => {
                            if let Some(event) = parse_sync_event_frame(&frame, &client_id)
                                && !tx.send(event)
                            {
                                return;
                            }
                        }
                        Ok(None) | Err(_) => break,
                    }
                }
            }
            Err(_) => {
                if !tx.send(SyncEvent::StateChanged(SseConnectionState::Reconnecting)) {
                    return;
                }
            }
        }

        if !sleep_interruptible(backoff_ms, &stop) {
            return;
        }
        backoff_ms = (backoff_ms * 2).min(MAX_BACKOFF_MS);
    }
}

fn sleep_interruptible(total_ms: u64, stop: &AtomicBool) -> bool {
    let mut remaining = total_ms;
    while remaining > 0 {
        if stop.load(Ordering::Relaxed) {
            return false;
        }
        let step = remaining.min(SLEEP_SLICE_MS);
        thread::sleep(Duration::from_millis(step));
        remaining -= step;
    }
    !stop.load(Ordering::Relaxed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[test]
    fn parses_connected_and_filters_self_echoed_workspace_changes() {
        let connected = SseFrame {
            event: "connected".into(),
            data: r#"{"workspaceId":"ws-1"}"#.into(),
        };
        assert_eq!(
            parse_sync_event_frame(&connected, "native-1"),
            Some(SyncEvent::StateChanged(SseConnectionState::Connected))
        );

        let own_echo = SseFrame {
            event: "workspace_change".into(),
            data: r#"{"type":"page_saved","workspaceId":"ws-1","entityId":"p1","version":3,"clientId":"native-1","timestamp":"2026-01-01T00:00:00Z"}"#.into(),
        };
        assert_eq!(parse_sync_event_frame(&own_echo, "native-1"), None);

        let peer_change = SseFrame {
            event: "workspace_change".into(),
            data: r#"{"type":"page_saved","workspaceId":"ws-1","entityId":"p1","version":4,"clientId":"web-9","timestamp":"2026-01-01T00:00:05Z"}"#.into(),
        };
        match parse_sync_event_frame(&peer_change, "native-1") {
            Some(SyncEvent::RemoteChange(ev)) => {
                assert_eq!(ev.kind, "page_saved");
                assert_eq!(ev.entity_id, "p1");
                assert_eq!(ev.version, Some(4));
                assert_eq!(ev.client_id.as_deref(), Some("web-9"));
            }
            other => panic!("expected RemoteChange, got {other:?}"),
        }

        let malformed = SseFrame {
            event: "workspace_change".into(),
            data: "{not json".into(),
        };
        assert_eq!(parse_sync_event_frame(&malformed, "native-1"), None);
    }

    #[test]
    fn subscription_receives_peer_events_and_skips_own_client_id() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind sse mock");
        let port = listener.local_addr().expect("addr").port();

        thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf);
                let payload = concat!(
                    "HTTP/1.1 200 OK\r\n",
                    "Content-Type: text/event-stream\r\n",
                    "\r\n",
                    "event: connected\n",
                    "data: {\"workspaceId\":\"ws-1\"}\n\n",
                    ": keepalive\n\n",
                    "event: workspace_change\n",
                    "data: {\"type\":\"page_saved\",\"workspaceId\":\"ws-1\",\"entityId\":\"p1\",\"version\":2,\"clientId\":\"native-self\",\"timestamp\":\"2026-01-01T00:00:00Z\"}\n\n",
                    "event: workspace_change\n",
                    "data: {\"type\":\"folder_created\",\"workspaceId\":\"ws-1\",\"entityId\":\"f2\",\"version\":null,\"clientId\":\"web-peer\",\"timestamp\":\"2026-01-01T00:00:01Z\"}\n\n",
                );
                let _ = stream.write_all(payload.as_bytes());
                let _ = stream.flush();
                thread::sleep(Duration::from_millis(50));
            }
        });

        let cfg = SyncConfig {
            api_url: Some(format!("http://127.0.0.1:{port}")),
            api_token: None,
            workspace_id: "ws-1".into(),
        };
        let (sub, rx) = spawn_sse_subscription(cfg, "native-self".into());

        // Drain channel via a simple spin/block poll using std waker
        let mut received_remote = None;
        for _ in 0..8 {
            let mut guard = rx.inner.lock().unwrap();
            while let Some(ev) = guard.queue.pop_front() {
                if let SyncEvent::RemoteChange(change) = ev {
                    received_remote = Some(change);
                }
            }
            drop(guard);
            if received_remote.is_some() {
                break;
            }
            thread::sleep(Duration::from_millis(30));
        }

        let change = received_remote.expect("expected peer workspace_change");
        assert_eq!(change.kind, "folder_created");
        assert_eq!(change.entity_id, "f2");
        assert_eq!(change.client_id.as_deref(), Some("web-peer"));
        drop(sub);
    }
}
