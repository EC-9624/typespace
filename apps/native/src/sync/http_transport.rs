use std::error::Error;
use std::fmt;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::Serialize;
use serde::de::DeserializeOwned;

const DEFAULT_CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
const DEFAULT_READ_TIMEOUT: Duration = Duration::from_secs(20);
const SSE_POLL_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Debug)]
pub enum TransportError {
    InvalidUrl(String),
    Io(io::Error),
    Protocol(String),
    Process(String),
}

impl fmt::Display for TransportError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidUrl(msg) => write!(f, "invalid URL: {msg}"),
            Self::Io(err) => write!(f, "network I/O error: {err}"),
            Self::Protocol(msg) => write!(f, "HTTP protocol error: {msg}"),
            Self::Process(msg) => write!(f, "HTTPS transport error: {msg}"),
        }
    }
}

impl Error for TransportError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Io(err) => Some(err),
            _ => None,
        }
    }
}

impl From<io::Error> for TransportError {
    fn from(err: io::Error) -> Self {
        Self::Io(err)
    }
}

#[derive(Clone, Debug)]
pub struct HttpResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl HttpResponse {
    pub fn header(&self, name: &str) -> Option<&str> {
        let lower = name.to_ascii_lowercase();
        self.headers
            .iter()
            .find(|(k, _)| *k == lower)
            .map(|(_, v)| v.as_str())
    }

    pub fn body_text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }

    pub fn json<T: DeserializeOwned>(&self) -> Result<T, serde_json::Error> {
        serde_json::from_slice(&self.body)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SseFrame {
    pub event: String,
    pub data: String,
}

#[derive(Clone, Debug)]
pub struct HttpClient {
    auth_token: Option<String>,
    client_id: Option<String>,
    connect_timeout: Duration,
    read_timeout: Duration,
}

impl HttpClient {
    pub fn new(auth_token: Option<String>, client_id: Option<String>) -> Self {
        Self {
            auth_token,
            client_id,
            connect_timeout: DEFAULT_CONNECT_TIMEOUT,
            read_timeout: DEFAULT_READ_TIMEOUT,
        }
    }

    #[cfg(test)]
    pub fn with_timeouts(mut self, connect: Duration, read: Duration) -> Self {
        self.connect_timeout = connect;
        self.read_timeout = read;
        self
    }

    pub fn request(
        &self,
        method: &str,
        url: &str,
        extra_headers: &[(&str, &str)],
        body: Option<&[u8]>,
    ) -> Result<HttpResponse, TransportError> {
        let parsed = ParsedUrl::parse(url)?;
        let headers = self.build_headers(extra_headers);
        match parsed.scheme {
            Scheme::Http => self.send_http1(method, &parsed, &headers, body),
            Scheme::Https => self.send_https_curl(method, url, &headers, body),
        }
    }

    pub fn get(&self, url: &str) -> Result<HttpResponse, TransportError> {
        self.request("GET", url, &[], None)
    }

    pub fn post_json<T: Serialize>(
        &self,
        url: &str,
        payload: &T,
    ) -> Result<HttpResponse, TransportError> {
        let bytes = serde_json::to_vec(payload)
            .map_err(|err| TransportError::Protocol(format!("JSON encode failed: {err}")))?;
        self.request("POST", url, &[("Content-Type", "application/json")], Some(&bytes))
    }

    pub fn post_empty(&self, url: &str) -> Result<HttpResponse, TransportError> {
        self.request("POST", url, &[], Some(&[]))
    }

    pub fn patch_json<T: Serialize>(
        &self,
        url: &str,
        payload: &T,
    ) -> Result<HttpResponse, TransportError> {
        let bytes = serde_json::to_vec(payload)
            .map_err(|err| TransportError::Protocol(format!("JSON encode failed: {err}")))?;
        self.request("PATCH", url, &[("Content-Type", "application/json")], Some(&bytes))
    }

    pub fn delete(&self, url: &str) -> Result<HttpResponse, TransportError> {
        self.request("DELETE", url, &[], None)
    }

    pub fn put_bytes(
        &self,
        url: &str,
        content_type: &str,
        bytes: &[u8],
    ) -> Result<HttpResponse, TransportError> {
        self.request("PUT", url, &[("Content-Type", content_type)], Some(bytes))
    }

    pub fn open_sse_stream(&self, url: &str) -> Result<SseStream, TransportError> {
        let parsed = ParsedUrl::parse(url)?;
        let headers = self.build_headers(&[
            ("Accept", "text/event-stream"),
            ("Cache-Control", "no-cache"),
        ]);
        match parsed.scheme {
            Scheme::Http => self.open_http1_sse(&parsed, &headers),
            Scheme::Https => self.open_https_curl_sse(url, &headers),
        }
    }

    fn build_headers(&self, extra: &[(&str, &str)]) -> Vec<(String, String)> {
        let mut headers = Vec::with_capacity(extra.len() + 2);
        if let Some(token) = &self.auth_token {
            headers.push(("Authorization".to_owned(), format!("Bearer {token}")));
        }
        if let Some(cid) = &self.client_id {
            headers.push(("x-typespace-client-id".to_owned(), cid.clone()));
        }
        for (k, v) in extra {
            headers.push(((*k).to_owned(), (*v).to_owned()));
        }
        headers
    }

    fn send_http1(
        &self,
        method: &str,
        url: &ParsedUrl,
        headers: &[(String, String)],
        body: Option<&[u8]>,
    ) -> Result<HttpResponse, TransportError> {
        validate_header_list(headers)?;
        let mut stream = connect_tcp(&url.socket_addr_string(), self.connect_timeout)?;
        stream.set_read_timeout(Some(self.read_timeout))?;
        stream.set_write_timeout(Some(self.read_timeout))?;

        write_http1_request(&mut stream, method, url, headers, body)?;

        let mut reader = BufReader::new(stream);
        let (status, resp_headers) = read_response_head(&mut reader)?;

        let body_bytes = if matches!(status, 100..=199 | 204 | 304) || method == "HEAD" {
            Vec::new()
        } else if is_chunked(&resp_headers) {
            read_chunked_body(&mut reader)?
        } else if let Some(len) = content_length(&resp_headers)? {
            let mut buf = vec![0u8; len];
            reader.read_exact(&mut buf)?;
            buf
        } else {
            let mut buf = Vec::new();
            reader.read_to_end(&mut buf)?;
            buf
        };

        Ok(HttpResponse {
            status,
            headers: resp_headers,
            body: body_bytes,
        })
    }

    fn send_https_curl(
        &self,
        method: &str,
        url: &str,
        headers: &[(String, String)],
        body: Option<&[u8]>,
    ) -> Result<HttpResponse, TransportError> {
        validate_header_list(headers)?;
        let mut cmd = Command::new("curl");
        cmd.arg("-sS")
            .arg("-i")
            .arg("--http1.1")
            .arg("-X")
            .arg(method)
            .arg("--connect-timeout")
            .arg(self.connect_timeout.as_secs().max(1).to_string())
            .arg("--max-time")
            .arg(self.read_timeout.as_secs().max(1).to_string());

        for (k, v) in headers {
            cmd.arg("-H").arg(format!("{k}: {v}"));
        }

        if body.is_some() {
            cmd.arg("--data-binary").arg("@-").stdin(Stdio::piped());
        } else {
            cmd.stdin(Stdio::null());
        }

        cmd.arg(url).stdout(Stdio::piped()).stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .map_err(|err| TransportError::Process(format!("failed to spawn curl: {err}")))?;

        if let Some(payload) = body
            && let Some(mut stdin) = child.stdin.take()
        {
            stdin.write_all(payload)?;
        }

        let output = child
            .wait_with_output()
            .map_err(|err| TransportError::Process(format!("curl failed: {err}")))?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
            return Err(TransportError::Process(if stderr.is_empty() {
                format!("curl exited with status {}", output.status)
            } else {
                stderr
            }));
        }

        parse_raw_http_response(&output.stdout)
    }

    fn open_http1_sse(
        &self,
        url: &ParsedUrl,
        headers: &[(String, String)],
    ) -> Result<SseStream, TransportError> {
        validate_header_list(headers)?;
        let mut stream = connect_tcp(&url.socket_addr_string(), self.connect_timeout)?;
        stream.set_read_timeout(Some(self.read_timeout))?;
        stream.set_write_timeout(Some(self.read_timeout))?;

        write_http1_request(&mut stream, "GET", url, headers, None)?;

        let mut reader = BufReader::new(stream);
        let (status, resp_headers) = read_response_head(&mut reader)?;
        if status != 200 {
            return Err(TransportError::Protocol(format!(
                "SSE endpoint returned HTTP {status}"
            )));
        }

        reader.get_ref().set_read_timeout(Some(SSE_POLL_TIMEOUT))?;
        let chunked = is_chunked(&resp_headers);
        let source = if chunked {
            SseSource::Chunked(ChunkedLineReader::new(reader))
        } else {
            SseSource::Raw {
                reader,
                pending: Vec::new(),
            }
        };
        Ok(SseStream {
            source,
            parser: SseFrameParser::default(),
            eof: false,
        })
    }

    fn open_https_curl_sse(
        &self,
        url: &str,
        headers: &[(String, String)],
    ) -> Result<SseStream, TransportError> {
        validate_header_list(headers)?;
        let mut cmd = Command::new("curl");
        cmd.arg("-sS")
            .arg("-N")
            .arg("--no-buffer")
            .arg("--fail")
            .arg("--connect-timeout")
            .arg(self.connect_timeout.as_secs().max(1).to_string());

        for (k, v) in headers {
            cmd.arg("-H").arg(format!("{k}: {v}"));
        }

        cmd.arg(url)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());

        let mut child = cmd
            .spawn()
            .map_err(|err| TransportError::Process(format!("failed to spawn curl SSE: {err}")))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| TransportError::Process("curl SSE missing stdout".into()))?;

        Ok(SseStream {
            source: SseSource::CurlChild {
                child,
                reader: BufReader::new(stdout),
            },
            parser: SseFrameParser::default(),
            eof: false,
        })
    }
}

pub struct SseStream {
    source: SseSource,
    parser: SseFrameParser,
    eof: bool,
}

enum SseSource {
    Raw {
        reader: BufReader<TcpStream>,
        pending: Vec<u8>,
    },
    Chunked(ChunkedLineReader<BufReader<TcpStream>>),
    CurlChild {
        child: Child,
        reader: BufReader<std::process::ChildStdout>,
    },
}

impl Drop for SseSource {
    fn drop(&mut self) {
        if let Self::CurlChild { child, .. } = self {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl SseStream {
    /// Read the next complete SSE frame, returning `Ok(None)` on clean EOF or stop signal.
    pub fn next_frame(&mut self, stop: &AtomicBool) -> Result<Option<SseFrame>, TransportError> {
        if self.eof {
            return Ok(None);
        }
        loop {
            if stop.load(Ordering::Relaxed) {
                return Ok(None);
            }
            match self.read_line_interruptible(stop)? {
                LineRead::Line(line) => {
                    if let Some(frame) = self.parser.feed_line(&line) {
                        return Ok(Some(frame));
                    }
                }
                LineRead::Eof => {
                    self.eof = true;
                    return Ok(self.parser.flush());
                }
                LineRead::Stopped => {
                    return Ok(None);
                }
            }
        }
    }

    fn read_line_interruptible(&mut self, stop: &AtomicBool) -> Result<LineRead, TransportError> {
        match &mut self.source {
            SseSource::Raw { reader, pending } => read_buffered_line(reader, pending, stop),
            SseSource::Chunked(chunked) => chunked.read_line(stop),
            SseSource::CurlChild { reader, .. } => {
                let mut line = String::new();
                match reader.read_line(&mut line) {
                    Ok(0) => Ok(LineRead::Eof),
                    Ok(_) => Ok(LineRead::Line(trim_crlf(&line).to_owned())),
                    Err(err) => Err(TransportError::Io(err)),
                }
            }
        }
    }
}

enum LineRead {
    Line(String),
    Eof,
    Stopped,
}

fn read_buffered_line<R: BufRead>(
    reader: &mut R,
    pending: &mut Vec<u8>,
    stop: &AtomicBool,
) -> Result<LineRead, TransportError> {
    loop {
        if stop.load(Ordering::Relaxed) {
            return Ok(LineRead::Stopped);
        }
        match reader.fill_buf() {
            Ok(&[]) => {
                if pending.is_empty() {
                    return Ok(LineRead::Eof);
                }
                let raw = std::mem::take(pending);
                let text = String::from_utf8_lossy(&raw);
                return Ok(LineRead::Line(trim_crlf(&text).to_owned()));
            }
            Ok(available) => {
                if let Some(nl_pos) = available.iter().position(|&b| b == b'\n') {
                    pending.extend_from_slice(&available[..=nl_pos]);
                    reader.consume(nl_pos + 1);
                    let raw = std::mem::take(pending);
                    let text = String::from_utf8_lossy(&raw);
                    return Ok(LineRead::Line(trim_crlf(&text).to_owned()));
                }
                pending.extend_from_slice(available);
                let len = available.len();
                reader.consume(len);
            }
            Err(err) if is_timeout_or_interrupt(&err) => continue,
            Err(err) => return Err(TransportError::Io(err)),
        }
    }
}

/// Incremental HTTP/1.1 `Transfer-Encoding: chunked` line reader that preserves
/// partial state across `WouldBlock`/`TimedOut` socket reads so SSE frames stream
/// immediately without buffering lag.
struct ChunkedLineReader<R> {
    reader: R,
    chunk_remaining: usize,
    expect_chunk_crlf: bool,
    eof: bool,
    size_line_buf: Vec<u8>,
    line_buf: Vec<u8>,
    pending_cr_lf: Vec<u8>,
}

impl<R: BufRead> ChunkedLineReader<R> {
    fn new(reader: R) -> Self {
        Self {
            reader,
            chunk_remaining: 0,
            expect_chunk_crlf: false,
            eof: false,
            size_line_buf: Vec::new(),
            line_buf: Vec::new(),
            pending_cr_lf: Vec::new(),
        }
    }

    fn read_line(&mut self, stop: &AtomicBool) -> Result<LineRead, TransportError> {
        loop {
            if let Some(nl_pos) = self.line_buf.iter().position(|&b| b == b'\n') {
                let raw: Vec<u8> = self.line_buf.drain(..=nl_pos).collect();
                let text = String::from_utf8_lossy(&raw);
                return Ok(LineRead::Line(trim_crlf(&text).to_owned()));
            }

            if self.eof {
                if self.line_buf.is_empty() {
                    return Ok(LineRead::Eof);
                }
                let raw = std::mem::take(&mut self.line_buf);
                let text = String::from_utf8_lossy(&raw);
                return Ok(LineRead::Line(trim_crlf(&text).to_owned()));
            }

            if stop.load(Ordering::Relaxed) {
                return Ok(LineRead::Stopped);
            }

            if self.chunk_remaining == 0 {
                if self.expect_chunk_crlf {
                    match read_buffered_line(&mut self.reader, &mut self.pending_cr_lf, stop)? {
                        LineRead::Line(_) => {
                            self.expect_chunk_crlf = false;
                        }
                        LineRead::Eof => {
                            self.eof = true;
                            continue;
                        }
                        LineRead::Stopped => return Ok(LineRead::Stopped),
                    }
                }
                match read_buffered_line(&mut self.reader, &mut self.size_line_buf, stop)? {
                    LineRead::Line(size_line) => {
                        let size_hex = size_line.split(';').next().unwrap_or("").trim();
                        if size_hex.is_empty() {
                            continue;
                        }
                        let size = usize::from_str_radix(size_hex, 16).map_err(|_| {
                            TransportError::Protocol(format!("invalid chunk size: {size_hex}"))
                        })?;
                        if size == 0 {
                            self.eof = true;
                        } else {
                            self.chunk_remaining = size;
                            self.expect_chunk_crlf = true;
                        }
                    }
                    LineRead::Eof => {
                        self.eof = true;
                    }
                    LineRead::Stopped => return Ok(LineRead::Stopped),
                }
                continue;
            }

            match self.reader.fill_buf() {
                Ok(&[]) => {
                    self.eof = true;
                }
                Ok(available) => {
                    let take = available.len().min(self.chunk_remaining);
                    self.line_buf.extend_from_slice(&available[..take]);
                    self.reader.consume(take);
                    self.chunk_remaining -= take;
                }
                Err(err) if is_timeout_or_interrupt(&err) => continue,
                Err(err) => return Err(TransportError::Io(err)),
            }
        }
    }
}

#[derive(Default)]
pub struct SseFrameParser {
    event: Option<String>,
    data_lines: Vec<String>,
}

impl SseFrameParser {
    pub fn feed_line(&mut self, line: &str) -> Option<SseFrame> {
        if line.is_empty() {
            return self.flush();
        }
        if line.starts_with(':') {
            return None;
        }
        let (field, value) = match line.split_once(':') {
            Some((f, v)) => (f, v.strip_prefix(' ').unwrap_or(v)),
            None => (line, ""),
        };
        match field {
            "event" => {
                self.event = Some(value.to_owned());
            }
            "data" => {
                self.data_lines.push(value.to_owned());
            }
            _ => {}
        }
        None
    }

    pub fn flush(&mut self) -> Option<SseFrame> {
        if self.data_lines.is_empty() {
            self.event = None;
            return None;
        }
        let event = self.event.take().unwrap_or_else(|| "message".to_owned());
        let data = std::mem::take(&mut self.data_lines).join("\n");
        Some(SseFrame { event, data })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Scheme {
    Http,
    Https,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct ParsedUrl {
    scheme: Scheme,
    host: String,
    port: u16,
    host_header: String,
    path_and_query: String,
}

impl ParsedUrl {
    fn parse(raw: &str) -> Result<Self, TransportError> {
        if raw.contains('\r') || raw.contains('\n') {
            return Err(TransportError::InvalidUrl("URL contains control characters".into()));
        }
        let (scheme, rest, default_port) = if let Some(r) = raw.strip_prefix("http://") {
            (Scheme::Http, r, 80u16)
        } else if let Some(r) = raw.strip_prefix("https://") {
            (Scheme::Https, r, 443u16)
        } else {
            return Err(TransportError::InvalidUrl(format!(
                "unsupported scheme in {raw}"
            )));
        };

        let (authority, path_and_query) = match rest.find(['/', '?']) {
            Some(idx) => {
                let auth = &rest[..idx];
                let tail = &rest[idx..];
                let pq = if tail.starts_with('?') {
                    format!("/{tail}")
                } else {
                    tail.to_owned()
                };
                (auth, pq)
            }
            None => (rest, "/".to_owned()),
        };

        if authority.is_empty() {
            return Err(TransportError::InvalidUrl("missing host".into()));
        }

        let (host, port, explicit_port) = if let Some(after_open) = authority.strip_prefix('[') {
            let close = after_open
                .find(']')
                .ok_or_else(|| TransportError::InvalidUrl("unclosed IPv6 bracket".into()))?;
            let host_inner = &after_open[..close];
            let remainder = &after_open[close + 1..];
            if let Some(port_str) = remainder.strip_prefix(':') {
                let port = port_str
                    .parse::<u16>()
                    .map_err(|_| TransportError::InvalidUrl(format!("invalid port: {port_str}")))?;
                (format!("[{host_inner}]"), port, true)
            } else if remainder.is_empty() {
                (format!("[{host_inner}]"), default_port, false)
            } else {
                return Err(TransportError::InvalidUrl(format!(
                    "invalid IPv6 authority: {authority}"
                )));
            }
        } else if let Some((h, port_str)) = authority.rsplit_once(':') {
            let port = port_str
                .parse::<u16>()
                .map_err(|_| TransportError::InvalidUrl(format!("invalid port: {port_str}")))?;
            (h.to_owned(), port, true)
        } else {
            (authority.to_owned(), default_port, false)
        };

        if host.is_empty() {
            return Err(TransportError::InvalidUrl("empty host".into()));
        }

        let host_header = if explicit_port && port != default_port {
            format!("{host}:{port}")
        } else {
            host.clone()
        };

        Ok(Self {
            scheme,
            host,
            port,
            host_header,
            path_and_query,
        })
    }

    fn socket_addr_string(&self) -> String {
        format!("{}:{}", self.host, self.port)
    }
}

fn connect_tcp(addr: &str, timeout: Duration) -> Result<TcpStream, TransportError> {
    let addrs: Vec<_> = addr.to_socket_addrs()?.collect();
    if addrs.is_empty() {
        return Err(TransportError::InvalidUrl(format!(
            "unable to resolve {addr}"
        )));
    }
    let mut last_err = None;
    for sock in addrs {
        match TcpStream::connect_timeout(&sock, timeout) {
            Ok(stream) => return Ok(stream),
            Err(err) => last_err = Some(err),
        }
    }
    Err(TransportError::Io(last_err.unwrap_or_else(|| {
        io::Error::new(io::ErrorKind::NotConnected, "connection failed")
    })))
}

fn validate_header_list(headers: &[(String, String)]) -> Result<(), TransportError> {
    for (k, v) in headers {
        if k.contains('\r') || k.contains('\n') || v.contains('\r') || v.contains('\n') {
            return Err(TransportError::Protocol(
                "header contains invalid newline characters".into(),
            ));
        }
    }
    Ok(())
}

fn write_http1_request(
    stream: &mut TcpStream,
    method: &str,
    url: &ParsedUrl,
    headers: &[(String, String)],
    body: Option<&[u8]>,
) -> Result<(), TransportError> {
    let mut head = format!(
        "{method} {} HTTP/1.1\r\nHost: {}\r\nConnection: close\r\nUser-Agent: typespace-gpui/0.1.0\r\n",
        url.path_and_query, url.host_header
    );
    for (k, v) in headers {
        head.push_str(k);
        head.push_str(": ");
        head.push_str(v);
        head.push_str("\r\n");
    }
    if let Some(bytes) = body {
        head.push_str(&format!("Content-Length: {}\r\n", bytes.len()));
    }
    head.push_str("\r\n");

    stream.write_all(head.as_bytes())?;
    if let Some(bytes) = body
        && !bytes.is_empty()
    {
        stream.write_all(bytes)?;
    }
    stream.flush()?;
    Ok(())
}

fn read_response_head<R: BufRead>(
    reader: &mut R,
) -> Result<(u16, Vec<(String, String)>), TransportError> {
    let mut status_line = String::new();
    let n = reader.read_line(&mut status_line)?;
    if n == 0 {
        return Err(TransportError::Protocol("unexpected EOF reading status line".into()));
    }
    let status = parse_status_line(&status_line)?;
    let mut headers = Vec::new();
    loop {
        let mut line = String::new();
        let read = reader.read_line(&mut line)?;
        if read == 0 {
            break;
        }
        let trimmed = trim_crlf(&line);
        if trimmed.is_empty() {
            break;
        }
        if let Some((name, value)) = trimmed.split_once(':') {
            headers.push((name.trim().to_ascii_lowercase(), value.trim().to_owned()));
        }
    }
    Ok((status, headers))
}

fn parse_status_line(line: &str) -> Result<u16, TransportError> {
    let trimmed = trim_crlf(line);
    let mut parts = trimmed.split_whitespace();
    let version = parts
        .next()
        .ok_or_else(|| TransportError::Protocol(format!("empty status line: {trimmed}")))?;
    if !version.starts_with("HTTP/") {
        return Err(TransportError::Protocol(format!(
            "unexpected HTTP version: {version}"
        )));
    }
    let code_str = parts
        .next()
        .ok_or_else(|| TransportError::Protocol(format!("missing status code: {trimmed}")))?;
    code_str
        .parse::<u16>()
        .map_err(|_| TransportError::Protocol(format!("invalid status code: {code_str}")))
}

fn is_chunked(headers: &[(String, String)]) -> bool {
    headers.iter().any(|(k, v)| {
        k == "transfer-encoding" && v.to_ascii_lowercase().contains("chunked")
    })
}

fn content_length(headers: &[(String, String)]) -> Result<Option<usize>, TransportError> {
    for (k, v) in headers {
        if k == "content-length" {
            let parsed = v.parse::<usize>().map_err(|_| {
                TransportError::Protocol(format!("invalid Content-Length: {v}"))
            })?;
            return Ok(Some(parsed));
        }
    }
    Ok(None)
}

fn read_chunked_body<R: BufRead>(reader: &mut R) -> Result<Vec<u8>, TransportError> {
    let mut out = Vec::new();
    loop {
        let mut size_line = String::new();
        if reader.read_line(&mut size_line)? == 0 {
            break;
        }
        let size_hex = trim_crlf(&size_line).split(';').next().unwrap_or("").trim();
        if size_hex.is_empty() {
            continue;
        }
        let size = usize::from_str_radix(size_hex, 16)
            .map_err(|_| TransportError::Protocol(format!("invalid chunk size: {size_hex}")))?;
        if size == 0 {
            // Drain trailer lines until empty line.
            loop {
                let mut trailer = String::new();
                if reader.read_line(&mut trailer)? == 0 || trim_crlf(&trailer).is_empty() {
                    break;
                }
            }
            break;
        }
        let start = out.len();
        out.resize(start + size, 0);
        reader.read_exact(&mut out[start..])?;
        let mut crlf = String::new();
        let _ = reader.read_line(&mut crlf)?;
    }
    Ok(out)
}

fn parse_raw_http_response(raw: &[u8]) -> Result<HttpResponse, TransportError> {
    let mut slice = raw;
    loop {
        let Some(split) = find_header_end(slice) else {
            return Err(TransportError::Protocol(
                "missing HTTP header terminator in curl response".into(),
            ));
        };
        let head_bytes = &slice[..split.0];
        let body_slice = &slice[split.1..];

        let mut cursor = io::Cursor::new(head_bytes);
        let (status, headers) = read_response_head(&mut cursor)?;
        if (100..200).contains(&status) {
            slice = body_slice;
            continue;
        }
        return Ok(HttpResponse {
            status,
            headers,
            body: body_slice.to_vec(),
        });
    }
}

fn find_header_end(bytes: &[u8]) -> Option<(usize, usize)> {
    if let Some(pos) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
        return Some((pos + 2, pos + 4));
    }
    if let Some(pos) = bytes.windows(2).position(|w| w == b"\n\n") {
        return Some((pos + 1, pos + 2));
    }
    None
}

fn trim_crlf(s: &str) -> &str {
    s.trim_end_matches(['\r', '\n'])
}

fn is_timeout_or_interrupt(err: &io::Error) -> bool {
    matches!(
        err.kind(),
        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut | io::ErrorKind::Interrupted
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::thread;

    use serde_json::{Value, json};

    fn spawn_single_response_server(
        handler: impl FnOnce(String, Vec<u8>) -> Vec<u8> + Send + 'static,
    ) -> (String, thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind test listener");
        let port = listener.local_addr().expect("local addr").port();
        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept");
            let mut reader = BufReader::new(stream.try_clone().expect("clone stream"));
            let mut head = String::new();
            let mut content_len = 0usize;
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).expect("read req line") == 0 {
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
                reader.read_exact(&mut body).expect("read req body");
            }
            let resp = handler(head, body);
            stream.write_all(&resp).expect("write response");
            stream.flush().expect("flush");
        });
        (format!("http://127.0.0.1:{port}"), handle)
    }

    #[test]
    fn parses_http_and_https_urls() {
        let u = ParsedUrl::parse("http://127.0.0.1:3001/api/pages?limit=10").unwrap();
        assert_eq!(u.scheme, Scheme::Http);
        assert_eq!(u.host, "127.0.0.1");
        assert_eq!(u.port, 3001);
        assert_eq!(u.host_header, "127.0.0.1:3001");
        assert_eq!(u.path_and_query, "/api/pages?limit=10");

        let v6 = ParsedUrl::parse("http://[::1]:8080/health").unwrap();
        assert_eq!(v6.socket_addr_string(), "[::1]:8080");
        assert_eq!(v6.path_and_query, "/health");

        let https = ParsedUrl::parse("https://notes.example.com").unwrap();
        assert_eq!(https.scheme, Scheme::Https);
        assert_eq!(https.port, 443);
        assert_eq!(https.path_and_query, "/");
    }

    #[test]
    fn get_sends_auth_and_client_id_headers_and_decodes_json() {
        let (base, handle) = spawn_single_response_server(|head, _| {
            assert!(head.starts_with("GET /api/workspaces/ws-1/tree HTTP/1.1\r\n"));
            assert!(head.contains("Authorization: Bearer tok-123\r\n"));
            assert!(head.contains("x-typespace-client-id: native-42\r\n"));
            let body = r#"{"folders":[],"pages":[]}"#;
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            )
            .into_bytes()
        });

        let client = HttpClient::new(Some("tok-123".into()), Some("native-42".into()));
        let resp = client.get(&format!("{base}/api/workspaces/ws-1/tree")).unwrap();
        assert_eq!(resp.status, 200);
        assert_eq!(resp.header("content-type"), Some("application/json"));
        let val: Value = resp.json().unwrap();
        assert_eq!(val, json!({ "folders": [], "pages": [] }));
        handle.join().unwrap();
    }

    #[test]
    fn decodes_chunked_response_and_handles_409_conflict_body() {
        let conflict = r#"{"_tag":"VersionConflictError","pageId":"p1","expectedVersion":1,"serverVersion":2,"serverDoc":{"type":"doc","content":[]}}"#;
        let split = conflict.len() / 2;
        let part1 = &conflict[..split];
        let part2 = &conflict[split..];

        let (base, handle) = spawn_single_response_server(move |head, body| {
            assert!(head.starts_with("PATCH /api/pages/p1 HTTP/1.1\r\n"));
            let parsed: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(parsed["expectedVersion"], 1);
            format!(
                "HTTP/1.1 409 Conflict\r\nTransfer-Encoding: chunked\r\nContent-Type: application/json\r\n\r\n{:x}\r\n{part1}\r\n{:x}\r\n{part2}\r\n0\r\n\r\n",
                part1.len(),
                part2.len()
            )
            .into_bytes()
        });

        let client = HttpClient::new(None, Some("native-1".into()));
        let resp = client
            .patch_json(&format!("{base}/api/pages/p1"), &json!({ "expectedVersion": 1 }))
            .unwrap();
        assert_eq!(resp.status, 409);
        let parsed: Value = resp.json().unwrap();
        assert_eq!(parsed["serverVersion"], 2);
        handle.join().unwrap();
    }

    #[test]
    fn put_binary_bytes_and_204_empty_response() {
        let png_bytes: Vec<u8> = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 1, 2, 3];
        let expected = png_bytes.clone();
        let (base, handle) = spawn_single_response_server(move |head, body| {
            assert!(head.starts_with("PUT /api/media/upload/asset-1 HTTP/1.1\r\n"));
            assert!(head.contains("Content-Type: image/png\r\n"));
            assert_eq!(body, expected);
            b"HTTP/1.1 204 No Content\r\n\r\n".to_vec()
        });

        let client = HttpClient::new(None, None);
        let resp = client
            .put_bytes(&format!("{base}/api/media/upload/asset-1"), "image/png", &png_bytes)
            .unwrap();
        assert_eq!(resp.status, 204);
        assert!(resp.body.is_empty());
        handle.join().unwrap();
    }

    #[test]
    fn streams_sse_frames_over_chunked_http() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind sse listener");
        let port = listener.local_addr().expect("local addr").port();
        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept sse");
            let mut buf = [0u8; 1024];
            let _ = stream.read(&mut buf);

            let chunks = [
                "event: connected\ndata: {\"workspaceId\":\"ws-1\"}\n\n",
                ": keepalive\n\n",
                "event: workspace_change\ndata: {\"type\":\"page_saved\",\"workspaceId\":\"ws-1\",\"entityId\":\"p1\",\"version\":2,\"clientId\":\"web-1\",\"timestamp\":\"2026-01-01T00:00:00Z\"}\n\n",
            ];
            stream
                .write_all(
                    b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nTransfer-Encoding: chunked\r\n\r\n",
                )
                .unwrap();
            for chunk in chunks {
                let framed = format!("{:x}\r\n{chunk}\r\n", chunk.len());
                stream.write_all(framed.as_bytes()).unwrap();
                stream.flush().unwrap();
            }
            stream.write_all(b"0\r\n\r\n").unwrap();
            stream.flush().unwrap();
        });

        let client = HttpClient::new(None, Some("native-1".into()))
            .with_timeouts(Duration::from_secs(2), Duration::from_secs(2));
        let mut sse = client
            .open_sse_stream(&format!("http://127.0.0.1:{port}/api/workspaces/ws-1/events"))
            .unwrap();
        let stop = AtomicBool::new(false);

        let f1 = sse.next_frame(&stop).unwrap().expect("connected frame");
        assert_eq!(f1.event, "connected");
        assert_eq!(f1.data, r#"{"workspaceId":"ws-1"}"#);

        let f2 = sse.next_frame(&stop).unwrap().expect("workspace_change frame");
        assert_eq!(f2.event, "workspace_change");
        assert!(f2.data.contains("page_saved"));

        assert_eq!(sse.next_frame(&stop).unwrap(), None);
        handle.join().unwrap();
    }

    #[test]
    fn parses_raw_curl_response_with_100_continue_and_multiline_sse_data() {
        let raw = concat!(
            "HTTP/1.1 100 Continue\r\n\r\n",
            "HTTP/1.1 200 OK\r\n",
            "Content-Type: application/json\r\n",
            "\r\n",
            r#"{"ok":true}"#
        );
        let resp = parse_raw_http_response(raw.as_bytes()).unwrap();
        assert_eq!(resp.status, 200);
        assert_eq!(resp.header("content-type"), Some("application/json"));
        assert_eq!(resp.body_text(), r#"{"ok":true}"#);

        let mut parser = SseFrameParser::default();
        assert!(parser.feed_line(": keepalive").is_none());
        assert!(parser.feed_line("event: workspace_change").is_none());
        assert!(parser.feed_line("data: line1").is_none());
        assert!(parser.feed_line("data: line2").is_none());
        let frame = parser.feed_line("").expect("flushed multiline frame");
        assert_eq!(frame.event, "workspace_change");
        assert_eq!(frame.data, "line1\nline2");
    }
}
