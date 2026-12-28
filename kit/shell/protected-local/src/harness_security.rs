use std::collections::{BTreeMap, VecDeque};
use std::fmt::{Display, Formatter};
use std::path::Path;
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HarnessSecurityError {
    reason_code: String,
    detail: String,
}

impl HarnessSecurityError {
    pub fn new(reason_code: impl Into<String>, detail: impl Into<String>) -> Self {
        Self {
            reason_code: reason_code.into(),
            detail: detail.into(),
        }
    }

    pub fn reason_code(&self) -> &str {
        self.reason_code.as_str()
    }

    pub fn detail(&self) -> &str {
        self.detail.as_str()
    }
}

impl Display for HarnessSecurityError {
    fn fmt(&self, f: &mut Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.reason_code, self.detail)
    }
}

impl std::error::Error for HarnessSecurityError {}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HarnessJobProcessRequest {
    pub executable: String,
    pub args: Vec<String>,
    pub working_directory: String,
    /// Explicit minimal environment allowlist. Parent environment is never inherited.
    pub env: BTreeMap<String, String>,
    pub timeout_ms: u64,
    pub max_output_bytes: usize,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HarnessJobProcessResult {
    pub pid: u32,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub killed: bool,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub stdout_truncated: bool,
    pub stderr_truncated: bool,
    pub active_processes_remaining: u32,
}

pub const DEFAULT_MAX_JOB_OUTPUT_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_HARD_JOB_OUTPUT_BYTES: usize = 32 * 1024 * 1024;
const MAX_READ_OUTPUT_BATCH_BYTES: usize = 256 * 1024;
const MAX_READ_OUTPUT_WAIT_MS: u64 = 5_000;
const INITIAL_BACKPRESSURE_WAIT_MS: u64 = 150;
const ACTIVE_READER_BACKPRESSURE_WAIT_MS: u64 = 2_000;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum HarnessJobOutputStream {
    Stdout,
    Stderr,
}

impl HarnessJobOutputStream {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Stdout => "stdout",
            Self::Stderr => "stderr",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HarnessJobOutputChunk {
    pub stream: HarnessJobOutputStream,
    pub bytes: Vec<u8>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HarnessJobOutputRead {
    pub chunks: Vec<HarnessJobOutputChunk>,
    pub stdout_truncated: bool,
    pub stderr_truncated: bool,
    pub eof: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HarnessJobProcessStatus {
    pub pid: u32,
    pub active_processes_remaining: u32,
    pub exited: bool,
    pub exit_code: Option<i32>,
    pub killed: bool,
}

struct OutputQueueState {
    chunks: VecDeque<HarnessJobOutputChunk>,
    stdout_queued: usize,
    stderr_queued: usize,
    stdout_truncated: bool,
    stderr_truncated: bool,
    stdout_eof: bool,
    stderr_eof: bool,
    reader_attached: bool,
    backpressure_timed_out: bool,
    closed: bool,
}

pub(crate) struct HarnessJobOutputBuffer {
    max_output_bytes: usize,
    state: Mutex<OutputQueueState>,
    available: Condvar,
    space_available: Condvar,
}

impl HarnessJobOutputBuffer {
    pub(crate) fn new(max_output_bytes: usize) -> Self {
        let cap = if max_output_bytes == 0 {
            DEFAULT_MAX_JOB_OUTPUT_BYTES
        } else {
            max_output_bytes.min(MAX_HARD_JOB_OUTPUT_BYTES)
        };
        Self {
            max_output_bytes: cap,
            state: Mutex::new(OutputQueueState {
                chunks: VecDeque::new(),
                stdout_queued: 0,
                stderr_queued: 0,
                stdout_truncated: false,
                stderr_truncated: false,
                stdout_eof: false,
                stderr_eof: false,
                reader_attached: false,
                backpressure_timed_out: false,
                closed: false,
            }),
            available: Condvar::new(),
            space_available: Condvar::new(),
        }
    }

    fn stream_queued(state: &OutputQueueState, stream: HarnessJobOutputStream) -> usize {
        match stream {
            HarnessJobOutputStream::Stdout => state.stdout_queued,
            HarnessJobOutputStream::Stderr => state.stderr_queued,
        }
    }

    pub(crate) fn push_chunk(&self, stream: HarnessJobOutputStream, data: &[u8]) {
        self.push_chunk_internal(stream, data, true);
    }

    #[cfg(test)]
    pub(crate) fn push_chunk_nonblocking(&self, stream: HarnessJobOutputStream, data: &[u8]) {
        self.push_chunk_internal(stream, data, false);
    }

    fn push_chunk_internal(
        &self,
        stream: HarnessJobOutputStream,
        data: &[u8],
        allow_backpressure: bool,
    ) {
        if data.is_empty() {
            return;
        }
        let mut state_guard = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if state_guard.closed {
            return;
        }
        // Apply bounded backpressure when unread memory is full so active streaming
        // consumers can drain fast output bursts (>4 MiB) without dropping bytes.
        // Once a single backpressure window expires without the reader freeing space
        // (whether before first read or after a reader stopped consuming), latch
        // `backpressure_timed_out` so subsequent chunks switch immediately to
        // tail-preserving eviction until the reader actively resumes `read_chunks()`.
        if allow_backpressure
            && data.len() <= self.max_output_bytes
            && !state_guard.backpressure_timed_out
            && Self::stream_queued(&state_guard, stream) + data.len() > self.max_output_bytes
        {
            let initial_budget = if state_guard.reader_attached {
                Duration::from_millis(ACTIVE_READER_BACKPRESSURE_WAIT_MS)
            } else {
                Duration::from_millis(INITIAL_BACKPRESSURE_WAIT_MS)
            };
            let mut deadline = Instant::now() + initial_budget;
            let mut extended_for_reader = state_guard.reader_attached;
            while !state_guard.closed
                && Self::stream_queued(&state_guard, stream) + data.len() > self.max_output_bytes
            {
                if state_guard.reader_attached && !extended_for_reader {
                    extended_for_reader = true;
                    deadline = Instant::now() + Duration::from_millis(ACTIVE_READER_BACKPRESSURE_WAIT_MS);
                }
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    state_guard.backpressure_timed_out = true;
                    break;
                }
                let (guard, timeout_result) = self
                    .space_available
                    .wait_timeout(state_guard, remaining)
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                state_guard = guard;
                if timeout_result.timed_out() && (!state_guard.reader_attached || extended_for_reader)
                {
                    state_guard.backpressure_timed_out = true;
                    break;
                }
            }
            if state_guard.closed {
                return;
            }
        }
        let state = &mut *state_guard;
        let (queued, truncated) = match stream {
            HarnessJobOutputStream::Stdout => {
                (&mut state.stdout_queued, &mut state.stdout_truncated)
            }
            HarnessJobOutputStream::Stderr => {
                (&mut state.stderr_queued, &mut state.stderr_truncated)
            }
        };
        // Bound in-flight unread memory per stream to `max_output_bytes`. Reading
        // chunks frees capacity so streaming consumers receive full long output
        // without silent truncation; if unread output overflows before being read,
        // evict oldest unread bytes of that stream to preserve the newest tail.
        if data.len() >= self.max_output_bytes {
            let had_queued = *queued > 0;
            if had_queued {
                state.chunks.retain(|chunk| chunk.stream != stream);
                *queued = 0;
            }
            if had_queued || data.len() > self.max_output_bytes {
                *truncated = true;
            }
            let tail = &data[data.len() - self.max_output_bytes..];
            state.chunks.push_back(HarnessJobOutputChunk {
                stream,
                bytes: tail.to_vec(),
            });
            *queued = tail.len();
            self.available.notify_all();
            return;
        }
        if *queued + data.len() > self.max_output_bytes {
            let mut excess = (*queued + data.len()) - self.max_output_bytes;
            *truncated = true;
            let mut idx = 0usize;
            while excess > 0 && idx < state.chunks.len() {
                if state.chunks[idx].stream != stream {
                    idx += 1;
                    continue;
                }
                let chunk_len = state.chunks[idx].bytes.len();
                if chunk_len <= excess {
                    state.chunks.remove(idx);
                    excess -= chunk_len;
                    *queued = queued.saturating_sub(chunk_len);
                } else {
                    state.chunks[idx].bytes.drain(..excess);
                    *queued = queued.saturating_sub(excess);
                    excess = 0;
                }
            }
        }
        state.chunks.push_back(HarnessJobOutputChunk {
            stream,
            bytes: data.to_vec(),
        });
        *queued += data.len();
        self.available.notify_all();
    }

    pub(crate) fn mark_eof(&self, stream: HarnessJobOutputStream) {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        match stream {
            HarnessJobOutputStream::Stdout => state.stdout_eof = true,
            HarnessJobOutputStream::Stderr => state.stderr_eof = true,
        }
        if state.stdout_eof && state.stderr_eof {
            self.available.notify_all();
        }
    }

    pub(crate) fn read_chunks(&self, wait_timeout_ms: u64) -> HarnessJobOutputRead {
        let wait_timeout = Duration::from_millis(wait_timeout_ms.min(MAX_READ_OUTPUT_WAIT_MS));
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !state.reader_attached || state.backpressure_timed_out {
            state.reader_attached = true;
            state.backpressure_timed_out = false;
            self.space_available.notify_all();
        }
        if state.chunks.is_empty()
            && !state.closed
            && !(state.stdout_eof && state.stderr_eof)
            && !wait_timeout.is_zero()
        {
            let deadline = Instant::now() + wait_timeout;
            while state.chunks.is_empty()
                && !state.closed
                && !(state.stdout_eof && state.stderr_eof)
            {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break;
                }
                let (guard, timeout_result) = self
                    .available
                    .wait_timeout(state, remaining)
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                state = guard;
                if timeout_result.timed_out() {
                    break;
                }
            }
        }
        let mut chunks = Vec::new();
        let mut batch_bytes = 0usize;
        while let Some(front) = state.chunks.front() {
            if !chunks.is_empty() && batch_bytes + front.bytes.len() > MAX_READ_OUTPUT_BATCH_BYTES {
                break;
            }
            if let Some(chunk) = state.chunks.pop_front() {
                match chunk.stream {
                    HarnessJobOutputStream::Stdout => {
                        state.stdout_queued = state.stdout_queued.saturating_sub(chunk.bytes.len());
                    }
                    HarnessJobOutputStream::Stderr => {
                        state.stderr_queued = state.stderr_queued.saturating_sub(chunk.bytes.len());
                    }
                }
                batch_bytes += chunk.bytes.len();
                chunks.push(chunk);
            }
        }
        if !chunks.is_empty() {
            self.space_available.notify_all();
        }
        let eof = state.chunks.is_empty() && (state.closed || (state.stdout_eof && state.stderr_eof));
        HarnessJobOutputRead {
            chunks,
            stdout_truncated: state.stdout_truncated,
            stderr_truncated: state.stderr_truncated,
            eof,
        }
    }

    pub(crate) fn finish_and_drain(
        &self,
        drain_timeout: Duration,
    ) -> (Vec<u8>, Vec<u8>, bool, bool) {
        let mut state = self
            .state
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        if !(state.stdout_eof && state.stderr_eof) && !drain_timeout.is_zero() {
            let deadline = Instant::now() + drain_timeout;
            while !(state.stdout_eof && state.stderr_eof) {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break;
                }
                let (guard, timeout_result) = self
                    .available
                    .wait_timeout(state, remaining)
                    .unwrap_or_else(std::sync::PoisonError::into_inner);
                state = guard;
                if timeout_result.timed_out() {
                    break;
                }
            }
        }
        state.closed = true;
        state.stdout_queued = 0;
        state.stderr_queued = 0;
        let mut stdout = Vec::new();
        let mut stderr = Vec::new();
        while let Some(chunk) = state.chunks.pop_front() {
            match chunk.stream {
                HarnessJobOutputStream::Stdout => stdout.extend_from_slice(&chunk.bytes),
                HarnessJobOutputStream::Stderr => stderr.extend_from_slice(&chunk.bytes),
            }
        }
        let stdout_truncated = state.stdout_truncated;
        let stderr_truncated = state.stderr_truncated;
        self.available.notify_all();
        self.space_available.notify_all();
        (stdout, stderr, stdout_truncated, stderr_truncated)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HarnessVerifiedPath {
    pub canonical_workspace_root: String,
    pub final_path: String,
    pub relative_path: String,
    pub is_directory: bool,
    pub size_bytes: u64,
    pub n_number_of_links: u32,
    pub object_id: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HarnessSecureReadResult {
    pub final_path: String,
    pub content: Vec<u8>,
    pub sha256: String,
    pub size_bytes: u64,
    pub n_number_of_links: u32,
    pub object_id: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HarnessSecureWriteRequest {
    pub workspace_root: String,
    pub relative_path: String,
    pub content: Vec<u8>,
    pub precondition_sha256: Option<String>,
    pub allow_create: bool,
    pub must_not_exist: bool,
    pub snapshot_path: Option<String>,
    pub snapshot_root: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HarnessSecureWriteResult {
    pub final_path: String,
    pub sha256: String,
    pub previous_sha256: Option<String>,
    pub bytes_written: u64,
    pub created: bool,
    pub snapshot_written: bool,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HarnessSecureDeleteRequest {
    pub workspace_root: String,
    pub relative_path: String,
    pub precondition_sha256: Option<String>,
    pub snapshot_path: Option<String>,
    pub snapshot_root: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct HarnessSecureDeleteResult {
    pub final_path: String,
    pub previous_sha256: String,
    pub snapshot_written: bool,
}

fn forbidden_path_char(ch: char) -> bool {
    ch.is_control()
        || matches!(ch, '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}')
}

// Check the caller's path before canonicalization or opening a handle. Extended
// Win32 paths are constructed internally only after this boundary.
pub(crate) fn validate_workspace_root(root: &Path) -> Result<(), HarnessSecurityError> {
    let invalid =
        || HarnessSecurityError::new("invalid-workspace-root", "choose a local project directory");
    let raw = root.to_str().ok_or_else(invalid)?;
    if !root.is_absolute() || raw.starts_with("//") || raw.chars().any(forbidden_path_char) {
        return Err(invalid());
    }
    #[cfg(windows)]
    let tail = match root.components().next() {
        Some(std::path::Component::Prefix(prefix))
            if matches!(prefix.kind(), std::path::Prefix::Disk(_)) =>
        {
            &raw[2..]
        }
        _ => return Err(invalid()),
    };
    #[cfg(not(windows))]
    let tail = raw;
    if root.parent().is_none()
        || tail.contains(':')
        || tail.split(['/', '\\']).any(|segment| {
            segment == ".."
                || (segment != "." && segment.ends_with(['.', ' ']))
                || is_windows_reserved_device_name(segment)
        })
    {
        return Err(invalid());
    }
    if is_sensitive_relative_path(raw) {
        return Err(HarnessSecurityError::new(
            "sensitive-path-rejected",
            "protected workspace directory",
        ));
    }
    Ok(())
}

// @nimi-authority: rule.nimi.harness.assistant.security-gates
pub fn validate_relative_workspace_path(
    raw: &str,
    allow_root: bool,
) -> Result<Vec<String>, HarnessSecurityError> {
    if raw.is_empty() {
        return Err(HarnessSecurityError::new(
            "invalid-path",
            "path must not be empty",
        ));
    }
    if raw.chars().any(forbidden_path_char) {
        return Err(HarnessSecurityError::new(
            "invalid-path",
            "path contains control characters or NUL",
        ));
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(HarnessSecurityError::new(
            "invalid-path",
            "path must not be whitespace",
        ));
    }
    if raw.starts_with('@') || trimmed.starts_with('@') {
        return Err(HarnessSecurityError::new(
            "invalid-path",
            "leading '@' syntax is rejected",
        ));
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("file:") || lower.starts_with("file://") {
        return Err(HarnessSecurityError::new(
            "invalid-path",
            "file:// URI scheme is rejected",
        ));
    }
    if raw.starts_with(r"\\?\")
        || raw.starts_with(r"\\.\")
        || raw.starts_with(r"\??\")
        || raw.starts_with(r"\\")
        || raw.starts_with("//")
        || raw.starts_with('/')
        || raw.starts_with('\\')
    {
        return Err(HarnessSecurityError::new(
            "invalid-path",
            "absolute, UNC, and device-prefixed paths are rejected",
        ));
    }
    if raw.contains(':') {
        return Err(HarnessSecurityError::new(
            "invalid-path",
            "colon (drive prefix or NTFS alternate data stream) is rejected",
        ));
    }
    if allow_root && (raw == "." || raw == "./" || raw == r".\") {
        return Ok(Vec::new());
    }

    let mut segments = Vec::new();
    for segment in raw.split(['/', '\\']) {
        if segment.is_empty() {
            return Err(HarnessSecurityError::new(
                "invalid-path",
                "empty path segment or trailing separator is rejected",
            ));
        }
        if segment == "." {
            continue;
        }
        if segment == ".." {
            return Err(HarnessSecurityError::new(
                "workspace-escape",
                "parent directory traversal '..' is rejected",
            ));
        }
        if segment.ends_with('.') || segment.ends_with(' ') {
            return Err(HarnessSecurityError::new(
                "invalid-path",
                "Windows trailing dot or space in path segment is rejected",
            ));
        }
        if is_windows_reserved_device_name(segment) {
            return Err(HarnessSecurityError::new(
                "invalid-path",
                "Windows reserved device name is rejected",
            ));
        }
        segments.push(segment.to_string());
    }

    if segments.is_empty() && !allow_root {
        return Err(HarnessSecurityError::new(
            "invalid-path",
            "path must identify a file within the workspace",
        ));
    }
    Ok(segments)
}

fn is_windows_reserved_device_name(segment: &str) -> bool {
    let stem = segment.split('.').next().unwrap_or(segment);
    matches!(
        stem.to_ascii_uppercase().as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

pub fn is_sensitive_relative_path(relative_posix: &str) -> bool {
    let norm = relative_posix
        .replace('\\', "/")
        .trim_start_matches('/')
        .to_lowercase();
    if norm.is_empty() {
        return false;
    }
    let parts: Vec<&str> = norm
        .split('/')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if parts.is_empty() {
        return false;
    }
    if parts
        .iter()
        .any(|p| matches!(*p, ".ssh" | ".aws" | ".gnupg" | ".kube"))
    {
        return true;
    }
    let name = *parts.last().unwrap_or(&"");
    if name == ".env"
        || name == ".envrc"
        || (name.starts_with(".env")
            && !matches!(name, ".env.example" | ".env.sample" | ".env.template"))
    {
        return true;
    }
    if [
        ".pem",
        ".key",
        ".p12",
        ".pfx",
        ".jks",
        ".keystore",
        ".kdbx",
        ".ppk",
    ]
    .iter()
    .any(|ext| name.ends_with(ext))
    {
        return true;
    }
    if matches!(
        name,
        ".npmrc"
            | ".pypirc"
            | ".netrc"
            | "_netrc"
            | "credentials.json"
            | "service-account.json"
            | "secret.json"
            | "secrets.json"
            | "secret.yaml"
            | "secrets.yaml"
            | "secret.yml"
            | "secrets.yml"
            | "secret.toml"
            | "secrets.toml"
            | "secret.txt"
            | "secrets.txt"
            | "secret.ini"
            | "secrets.ini"
    ) {
        return true;
    }
    if name.starts_with("id_rsa") || name.starts_with("id_ed25519") || name.starts_with("id_ecdsa")
    {
        return true;
    }
    false
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

#[cfg(target_os = "windows")]
pub use crate::windows_harness_security::{
    kill_job_process, list_workspace_directory, poll_job_process, read_job_output, run_job_process,
    secure_delete_file, secure_read_file, secure_read_range, secure_write_file, spawn_job_process,
    verify_workspace_path, wait_job_process, HarnessRunningJob,
};

#[cfg(not(target_os = "windows"))]
#[cfg_attr(unix, allow(unsafe_code))] // POSIX descriptor and process-group operations call libc.
mod non_windows_fallback {
    use super::*;
    use std::io::{Read, Seek, SeekFrom, Write};
    use std::process::{Command, Stdio};
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{Duration, Instant};

    #[cfg(unix)]
    static BREAK_ON_WRITE_COUNTER: AtomicU64 = AtomicU64::new(1);

    #[cfg(unix)]
    use std::os::unix::fs::MetadataExt;
    #[cfg(unix)]
    use std::os::unix::process::CommandExt;

    #[cfg(unix)]
    extern "C" {
        fn kill(pid: i32, sig: i32) -> i32;
    }

    const UNIX_GROUP_DRAIN_TIMEOUT: Duration = Duration::from_secs(2);

    struct UnixJobProcessState {
        child: Option<std::process::Child>,
        exit_code: Option<i32>,
        leader_reaped: bool,
        group_drained: bool,
    }

    struct WaitCompletionGuard<'a>(&'a AtomicBool);

    impl Drop for WaitCompletionGuard<'_> {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }

    pub struct HarnessRunningJob {
        pid: u32,
        process_state: Arc<Mutex<UnixJobProcessState>>,
        killed: Arc<AtomicBool>,
        wait_started: AtomicBool,
        wait_completed: AtomicBool,
        output: Arc<HarnessJobOutputBuffer>,
    }

    impl HarnessRunningJob {
        pub fn pid(&self) -> u32 {
            self.pid
        }

        pub fn is_wait_completed(&self) -> bool {
            self.wait_completed.load(Ordering::SeqCst)
        }
    }

    impl Drop for HarnessRunningJob {
        fn drop(&mut self) {
            let drained = self
                .process_state
                .lock()
                .map(|state| state.group_drained)
                .unwrap_or(false);
            if !drained {
                let _ = kill_job_process(self);
            }
        }
    }

    fn spawn_stream_drainer<R: Read + Send + 'static>(
        mut reader: R,
        stream: HarnessJobOutputStream,
        output: Arc<HarnessJobOutputBuffer>,
    ) {
        std::thread::spawn(move || {
            let mut buf = [0_u8; 8192];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                    Ok(n) => {
                        output.push_chunk(stream, &buf[..n]);
                    }
                }
            }
            output.mark_eof(stream);
        });
    }

    fn signal_kill_process_group(pid: u32) {
        #[cfg(unix)]
        {
            if pid > 0 && pid <= i32::MAX as u32 {
                // SIGKILL (9) to the isolated process group (-pgid) kills child + all descendants.
                unsafe {
                    kill(-(pid as i32), 9);
                }
            }
        }
        #[cfg(not(unix))]
        {
            let _ = pid;
        }
    }

    fn probe_process_group_alive(pid: u32) -> u32 {
        #[cfg(unix)]
        {
            if pid > 0 && pid <= i32::MAX as u32 {
                let probe = unsafe { kill(-(pid as i32), 0) };
                if probe == 0 {
                    return 1;
                }
                if std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH) {
                    return 0;
                }
                // EPERM or any non-ESRCH error fails closed as active process remaining.
                return 1;
            }
        }
        #[cfg(not(unix))]
        {
            let _ = pid;
        }
        0
    }

    pub fn spawn_job_process(
        request: HarnessJobProcessRequest,
    ) -> Result<HarnessRunningJob, HarnessSecurityError> {
        let mut cmd = Command::new(&request.executable);
        cmd.args(&request.args)
            .env_clear()
            .envs(&request.env)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        #[cfg(unix)]
        {
            use std::os::fd::AsRawFd;
            let dir =
                open_anchored_parent_dir_unix(Path::new(&request.working_directory), &[], false)?;
            cmd.process_group(0);
            unsafe {
                cmd.pre_exec(move || {
                    if libc::fchdir(dir.as_raw_fd()) == 0 {
                        Ok(())
                    } else {
                        Err(std::io::Error::last_os_error())
                    }
                });
            }
        }
        #[cfg(not(unix))]
        cmd.current_dir(&request.working_directory);
        let mut child = cmd
            .spawn()
            .map_err(|err| HarnessSecurityError::new("process-spawn-failed", err.to_string()))?;
        let pid = child.id();
        let output = Arc::new(HarnessJobOutputBuffer::new(request.max_output_bytes));
        if let Some(stdout) = child.stdout.take() {
            spawn_stream_drainer(stdout, HarnessJobOutputStream::Stdout, Arc::clone(&output));
        } else {
            output.mark_eof(HarnessJobOutputStream::Stdout);
        }
        if let Some(stderr) = child.stderr.take() {
            spawn_stream_drainer(stderr, HarnessJobOutputStream::Stderr, Arc::clone(&output));
        } else {
            output.mark_eof(HarnessJobOutputStream::Stderr);
        }
        Ok(HarnessRunningJob {
            pid,
            process_state: Arc::new(Mutex::new(UnixJobProcessState {
                child: Some(child),
                exit_code: None,
                leader_reaped: false,
                group_drained: false,
            })),
            killed: Arc::new(AtomicBool::new(false)),
            wait_started: AtomicBool::new(false),
            wait_completed: AtomicBool::new(false),
            output,
        })
    }

    pub fn read_job_output(job: &HarnessRunningJob, wait_timeout_ms: u64) -> HarnessJobOutputRead {
        job.output.read_chunks(wait_timeout_ms)
    }

    pub fn poll_job_process(
        job: &HarnessRunningJob,
    ) -> Result<HarnessJobProcessStatus, HarnessSecurityError> {
        let mut state = job
            .process_state
            .lock()
            .map_err(|_| HarnessSecurityError::new("process-lock-poisoned", "lock poisoned"))?;
        let killed = job.killed.load(Ordering::SeqCst);
        if state.group_drained {
            return Ok(HarnessJobProcessStatus {
                pid: job.pid,
                active_processes_remaining: 0,
                exited: true,
                exit_code: state.exit_code,
                killed,
            });
        }
        if let Some(child) = state.child.as_mut() {
            match child.try_wait() {
                Ok(Some(status)) => {
                    if !state.leader_reaped {
                        state.exit_code = status.code();
                        state.leader_reaped = true;
                    }
                    state.child = None;
                }
                Ok(None) => {
                    return Ok(HarnessJobProcessStatus {
                        pid: job.pid,
                        active_processes_remaining: 1,
                        exited: false,
                        exit_code: None,
                        killed,
                    });
                }
                Err(err) => {
                    return Err(HarnessSecurityError::new(
                        "process-wait-failed",
                        err.to_string(),
                    ));
                }
            }
        }
        let remaining = probe_process_group_alive(job.pid);
        if remaining == 0 {
            state.group_drained = true;
        }
        Ok(HarnessJobProcessStatus {
            pid: job.pid,
            active_processes_remaining: remaining,
            exited: true,
            exit_code: state.exit_code,
            killed,
        })
    }

    pub fn kill_job_process(job: &HarnessRunningJob) -> Result<u32, HarnessSecurityError> {
        job.killed.store(true, Ordering::SeqCst);
        let (_, remaining) = finish_process_group(job, UNIX_GROUP_DRAIN_TIMEOUT)?;
        Ok(remaining)
    }

    fn finish_process_group(
        job: &HarnessRunningJob,
        drain_timeout: Duration,
    ) -> Result<(Option<i32>, u32), HarnessSecurityError> {
        let deadline = Instant::now() + drain_timeout;
        let mut signaled = false;
        loop {
            let mut state = job.process_state.lock().map_err(|_| {
                HarnessSecurityError::new("process-lock-poisoned", "lock poisoned")
            })?;
            if state.group_drained {
                return Ok((state.exit_code, 0));
            }
            if !signaled {
                // Safe because !group_drained guarantees either the unreaped leader
                // or at least one surviving descendant still pins this process group ID.
                signal_kill_process_group(job.pid);
                signaled = true;
            }
            if let Some(child) = state.child.as_mut() {
                match child.try_wait() {
                    Ok(Some(status)) => {
                        if !state.leader_reaped {
                            state.exit_code = status.code();
                            state.leader_reaped = true;
                        }
                        state.child = None;
                    }
                    Ok(None) => {
                        if Instant::now() >= deadline {
                            return Ok((state.exit_code, 1));
                        }
                        drop(state);
                        std::thread::sleep(Duration::from_millis(10));
                        continue;
                    }
                    Err(err) => {
                        return Err(HarnessSecurityError::new(
                            "process-wait-failed",
                            err.to_string(),
                        ));
                    }
                }
            }
            if probe_process_group_alive(job.pid) == 0 {
                state.group_drained = true;
                return Ok((state.exit_code, 0));
            }
            if Instant::now() >= deadline {
                return Ok((state.exit_code, 1));
            }
            drop(state);
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    #[cfg(unix)]
    fn child_exited(child: &mut std::process::Child) -> std::io::Result<bool> {
        let mut info = unsafe { std::mem::zeroed::<libc::siginfo_t>() };
        let rc = unsafe {
            libc::waitid(
                libc::P_PID,
                child.id(),
                &mut info,
                libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
            )
        };
        if rc == 0 {
            return Ok(unsafe { info.si_pid() } != 0);
        }
        let err = std::io::Error::last_os_error();
        if err.kind() == std::io::ErrorKind::Interrupted {
            return Ok(false);
        }
        Err(err)
    }

    #[cfg(not(unix))]
    fn child_exited(child: &mut std::process::Child) -> std::io::Result<bool> {
        Ok(child.try_wait()?.is_some())
    }

    pub fn wait_job_process(
        job: &HarnessRunningJob,
        timeout_ms: u64,
    ) -> Result<HarnessJobProcessResult, HarnessSecurityError> {
        if job.wait_started.swap(true, Ordering::SeqCst) {
            return Err(HarnessSecurityError::new(
                "process-already-waited",
                "process handle already waited",
            ));
        }
        let _wait_done = WaitCompletionGuard(&job.wait_completed);
        let deadline = if timeout_ms > 0 {
            Some(Instant::now() + Duration::from_millis(timeout_ms))
        } else {
            None
        };
        let mut timed_out = false;
        loop {
            if job.killed.load(Ordering::SeqCst) {
                break;
            }
            if let Some(dl) = deadline {
                if Instant::now() >= dl {
                    timed_out = true;
                    break;
                }
            }
            let leader_done = {
                let mut state = job.process_state.lock().map_err(|_| {
                    HarnessSecurityError::new("process-lock-poisoned", "lock poisoned")
                })?;
                if state.group_drained || state.leader_reaped {
                    true
                } else if let Some(child) = state.child.as_mut() {
                    child_exited(child).map_err(|err| {
                        HarnessSecurityError::new("process-wait-failed", err.to_string())
                    })?
                } else {
                    true
                }
            };
            if leader_done {
                break;
            }
            std::thread::sleep(Duration::from_millis(15));
        }

        let killed = job.killed.load(Ordering::SeqCst);
        let (exit_code, active_processes_remaining) =
            finish_process_group(job, UNIX_GROUP_DRAIN_TIMEOUT)?;

        let drain_timeout = if active_processes_remaining > 0 {
            Duration::from_millis(500)
        } else {
            Duration::from_secs(5)
        };
        let (stdout, stderr, stdout_truncated, stderr_truncated) =
            job.output.finish_and_drain(drain_timeout);

        Ok(HarnessJobProcessResult {
            pid: job.pid,
            exit_code,
            timed_out,
            killed,
            stdout,
            stderr,
            stdout_truncated,
            stderr_truncated,
            active_processes_remaining,
        })
    }

    pub fn run_job_process(
        request: HarnessJobProcessRequest,
    ) -> Result<HarnessJobProcessResult, HarnessSecurityError> {
        let timeout_ms = request.timeout_ms;
        let job = spawn_job_process(request)?;
        wait_job_process(&job, timeout_ms)
    }

    #[cfg(not(unix))]
    fn ensure_no_symlinks_in_chain(
        root: &Path,
        segments: &[String],
        require_all_exist: bool,
    ) -> Result<(), HarnessSecurityError> {
        let mut current = root.to_path_buf();
        for seg in segments {
            current.push(seg);
            match std::fs::symlink_metadata(&current) {
                Ok(meta) => {
                    if meta.file_type().is_symlink() {
                        return Err(HarnessSecurityError::new(
                            "reparse-point-rejected",
                            format!("symlink rejected at segment '{seg}'"),
                        ));
                    }
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound && !require_all_exist => {
                    return Ok(());
                }
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                    return Err(HarnessSecurityError::new("not-found", err.to_string()));
                }
                Err(err) => {
                    return Err(HarnessSecurityError::new("stat-failed", err.to_string()));
                }
            }
        }
        Ok(())
    }

    #[cfg(not(unix))]
    fn canonical_rel_posix(root: &Path, final_path: &Path) -> Result<String, HarnessSecurityError> {
        let rel = final_path.strip_prefix(root).map_err(|_| {
            HarnessSecurityError::new("workspace-escape", "resolved path escapes workspace root")
        })?;
        Ok(rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join("/"))
    }

    #[cfg(not(unix))]
    fn verify_segments_match_posix(
        expected_segments: &[String],
        canonical_rel: &str,
    ) -> Result<(), HarnessSecurityError> {
        let actual: Vec<&str> = if canonical_rel.is_empty() {
            Vec::new()
        } else {
            canonical_rel.split('/').collect()
        };
        if actual.len() != expected_segments.len() {
            return Err(HarnessSecurityError::new(
                "path-alias-rejected",
                format!("resolved path '{canonical_rel}' does not match requested segments"),
            ));
        }
        for (exp, act) in expected_segments.iter().zip(actual.iter()) {
            #[cfg(target_os = "macos")]
            let matched = exp.to_lowercase() == act.to_lowercase();
            #[cfg(not(target_os = "macos"))]
            let matched = exp == act;
            if !matched {
                return Err(HarnessSecurityError::new(
                    "path-alias-rejected",
                    format!("resolved segment '{act}' does not match requested '{exp}'"),
                ));
            }
        }
        Ok(())
    }

    fn meta_nlink(meta: &std::fs::Metadata) -> u32 {
        #[cfg(unix)]
        {
            meta.nlink() as u32
        }
        #[cfg(not(unix))]
        {
            let _ = meta;
            1
        }
    }

    fn check_nlink_one(meta: &std::fs::Metadata) -> Result<u32, HarnessSecurityError> {
        let nlink = meta_nlink(meta);
        if nlink != 1 {
            return Err(HarnessSecurityError::new(
                "hardlink-rejected",
                format!("hardlink rejected (nlink = {nlink}, must be 1)"),
            ));
        }
        Ok(nlink)
    }

    #[cfg(unix)]
    fn break_on_write_unix(
        parent_fd: i32,
        leaf_c: &std::ffi::CStr,
        expected_dev_ino: (u64, u64),
        create_mode: u32,
        content: &[u8],
    ) -> Result<(), HarnessSecurityError> {
        use std::ffi::CString;
        use std::os::unix::io::FromRawFd;

        let mut tmp_c: Option<CString> = None;
        let mut tmp_fd: i32 = -1;
        for _ in 0..32 {
            let seq = BREAK_ON_WRITE_COUNTER.fetch_add(1, Ordering::Relaxed);
            let candidate_name = format!(".nimi-bow-{}-{seq}.tmp", std::process::id());
            let candidate_c = CString::new(candidate_name.as_bytes()).map_err(|_| {
                HarnessSecurityError::new("write-failed", "temp filename contains NUL")
            })?;
            let fd = unsafe {
                libc::openat(
                    parent_fd,
                    candidate_c.as_ptr(),
                    libc::O_WRONLY
                        | libc::O_CREAT
                        | libc::O_EXCL
                        | libc::O_NONBLOCK
                        | libc::O_NOFOLLOW
                        | libc::O_CLOEXEC,
                    create_mode as libc::c_uint,
                )
            };
            if fd >= 0 {
                tmp_fd = fd;
                tmp_c = Some(candidate_c);
                break;
            }
            let err = std::io::Error::last_os_error();
            if err.kind() == std::io::ErrorKind::AlreadyExists {
                continue;
            }
            return Err(HarnessSecurityError::new("write-failed", err.to_string()));
        }
        let Some(tmp_c) = tmp_c else {
            return Err(HarnessSecurityError::new(
                "write-failed",
                "unable to allocate unique sibling temp file for break-on-write",
            ));
        };
        let cleanup_tmp = || unsafe {
            let _ = libc::unlinkat(parent_fd, tmp_c.as_ptr(), 0);
        };
        {
            let mut tmp_file = unsafe { std::fs::File::from_raw_fd(tmp_fd) };
            let tmp_meta = match tmp_file.metadata() {
                Ok(m) => m,
                Err(err) => {
                    drop(tmp_file);
                    cleanup_tmp();
                    return Err(HarnessSecurityError::new("write-failed", err.to_string()));
                }
            };
            if !tmp_meta.is_file() || check_nlink_one(&tmp_meta).is_err() {
                drop(tmp_file);
                cleanup_tmp();
                return Err(HarnessSecurityError::new(
                    "hardlink-rejected",
                    "break-on-write temp file failed regular-file/nlink verification",
                ));
            }
            if let Err(err) = tmp_file.write_all(content).and_then(|_| tmp_file.sync_all()) {
                drop(tmp_file);
                cleanup_tmp();
                return Err(HarnessSecurityError::new("write-failed", err.to_string()));
            }
        }

        // Re-verify target directory entry still refers to the exact same regular-file inode
        // before atomically replacing it, preventing symlink/file swap races.
        let mut st: libc::stat = unsafe { std::mem::zeroed() };
        let rc = unsafe {
            libc::fstatat(
                parent_fd,
                leaf_c.as_ptr(),
                &mut st,
                libc::AT_SYMLINK_NOFOLLOW,
            )
        };
        if rc != 0
            || (st.st_mode & libc::S_IFMT) != libc::S_IFREG
            || (st.st_dev as u64, st.st_ino as u64) != expected_dev_ino
        {
            cleanup_tmp();
            return Err(HarnessSecurityError::new(
                "precondition-failed",
                "target file changed before break-on-write atomic replace",
            ));
        }

        if unsafe { libc::renameat(parent_fd, tmp_c.as_ptr(), parent_fd, leaf_c.as_ptr()) } != 0 {
            let err = std::io::Error::last_os_error();
            cleanup_tmp();
            return Err(HarnessSecurityError::new("write-failed", err.to_string()));
        }
        Ok(())
    }

    #[cfg(target_os = "macos")]
    fn remove_verified_entry(
        workspace: &Path,
        parent: i32,
        leaf: &std::ffi::CStr,
        root: Option<&str>,
        expected: (u64, u64),
    ) -> Result<(), HarnessSecurityError> {
        use std::ffi::CString;
        use std::os::fd::AsRawFd;
        let private = root.filter(|v| !v.is_empty()).ok_or_else(|| {
            HarnessSecurityError::new(
                "snapshot-root-required",
                "deletion needs a private custody directory",
            )
        })?;
        use std::ffi::CStr;
        use std::os::fd::{FromRawFd, OwnedFd};
        use std::os::unix::ffi::OsStrExt;
        use std::os::unix::fs::MetadataExt;

        let snapshot_dir = std::fs::File::from(open_anchored_parent_dir_unix(
            Path::new(private),
            &[],
            false,
        )?);
        let mut staging_path = None;
        let custody = if snapshot_dir
            .metadata()
            .map_err(|e| HarnessSecurityError::new("snapshot-root-invalid", e.to_string()))?
            .dev()
            == expected.0
        {
            OwnedFd::from(snapshot_dir)
        } else {
            extern "C" {
                fn nimi_open_delete_staging(
                    parent: i32,
                    workspace: *const libc::c_char,
                    path: *mut libc::c_char,
                    capacity: usize,
                ) -> i32;
            }
            let workspace = CString::new(workspace.as_os_str().as_bytes()).map_err(|_| {
                HarnessSecurityError::new("invalid-workspace-root", "root contains NUL")
            })?;
            let mut path = [0 as libc::c_char; libc::PATH_MAX as usize];
            let fd = unsafe {
                nimi_open_delete_staging(parent, workspace.as_ptr(), path.as_mut_ptr(), path.len())
            };
            if fd < 0 {
                return Err(HarnessSecurityError::new(
                    "private-staging-unavailable",
                    std::io::Error::last_os_error().to_string(),
                ));
            }
            staging_path = Some(std::path::PathBuf::from(std::ffi::OsStr::from_bytes(
                unsafe { CStr::from_ptr(path.as_ptr()) }.to_bytes(),
            )));
            unsafe { OwnedFd::from_raw_fd(fd) }
        };
        let private = staging_path.as_deref().unwrap_or(Path::new(private));
        let mut nonce = [0u8; 16];
        unsafe {
            libc::arc4random_buf(nonce.as_mut_ptr().cast(), nonce.len());
        }
        let name = format!("pending-delete-{}", u128::from_ne_bytes(nonce));
        let held = CString::new(name.as_str()).unwrap();
        let dest = custody.as_raw_fd();
        // Take exclusive custody before choosing whether to unlink. Never unlink a name in
        // the mutable workspace after checking its inode.
        let claim = unsafe {
            libc::renameatx_np(
                parent,
                leaf.as_ptr(),
                dest,
                held.as_ptr(),
                libc::RENAME_EXCL,
            )
        };
        if claim != 0 {
            let err = std::io::Error::last_os_error();
            if let Some(path) = &staging_path {
                let _ = std::fs::remove_dir(path);
            }
            return Err(HarnessSecurityError::new("delete-failed", err.to_string()));
        }
        let mut st: libc::stat = unsafe { std::mem::zeroed() };
        let checked =
            unsafe { libc::fstatat(dest, held.as_ptr(), &mut st, libc::AT_SYMLINK_NOFOLLOW) };
        if checked != 0
            || (st.st_dev as u64, st.st_ino as u64) != expected
            || (st.st_mode & libc::S_IFMT) != libc::S_IFREG
        {
            let restored = unsafe {
                libc::renameatx_np(
                    dest,
                    held.as_ptr(),
                    parent,
                    leaf.as_ptr(),
                    libc::RENAME_EXCL,
                )
            };
            if restored == 0 {
                if let Some(path) = &staging_path {
                    let _ = std::fs::remove_dir(path);
                }
            }
            return Err(HarnessSecurityError::new(
                "precondition-failed",
                if restored == 0 {
                    "Target changed before deletion; the displaced entry was restored.".to_owned()
                } else {
                    format!(
                        "Target changed. The displaced entry was preserved at {}",
                        Path::new(private).join(name).display()
                    )
                },
            ));
        }
        if unsafe { libc::unlinkat(dest, held.as_ptr(), 0) } != 0 {
            return Err(HarnessSecurityError::new(
                "delete-failed",
                format!(
                    "File retained in custody at {}",
                    Path::new(private).join(name).display()
                ),
            ));
        }
        if let Some(path) = staging_path {
            let _ = std::fs::remove_dir(path);
        }
        Ok(())
    }

    #[cfg(unix)]
    fn open_anchored_parent_dir_unix(
        root: &Path,
        parent_segments: &[String],
        create_missing: bool,
    ) -> Result<std::os::unix::io::OwnedFd, HarnessSecurityError> {
        use std::ffi::CString;
        use std::os::unix::ffi::OsStrExt;
        use std::os::unix::io::{AsRawFd, FromRawFd, OwnedFd};

        #[cfg(target_os = "macos")]
        let root = anchored_root(root)
            .map_err(|err| HarnessSecurityError::new("invalid-workspace-root", err.to_string()))?;
        let root_c = CString::new(root.as_os_str().as_bytes()).map_err(|_| {
            HarnessSecurityError::new("invalid-workspace-root", "root path contains NUL")
        })?;
        #[cfg(target_os = "macos")]
        let no_links = libc::O_NOFOLLOW_ANY;
        #[cfg(not(target_os = "macos"))]
        let no_links = libc::O_NOFOLLOW;
        let root_fd = unsafe {
            libc::open(
                root_c.as_ptr(),
                no_links | libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC,
            )
        };
        if root_fd < 0 {
            return Err(HarnessSecurityError::new(
                "invalid-workspace-root",
                std::io::Error::last_os_error().to_string(),
            ));
        }
        let mut dir_fd = unsafe { OwnedFd::from_raw_fd(root_fd) };
        for seg in parent_segments {
            let seg_c = CString::new(seg.as_bytes())
                .map_err(|_| HarnessSecurityError::new("invalid-path", "segment contains NUL"))?;
            let next_fd = unsafe {
                libc::openat(
                    dir_fd.as_raw_fd(),
                    seg_c.as_ptr(),
                    libc::O_RDONLY
                        | libc::O_DIRECTORY
                        | libc::O_NONBLOCK
                        | libc::O_NOFOLLOW
                        | libc::O_CLOEXEC,
                )
            };
            if next_fd >= 0 {
                dir_fd = unsafe { OwnedFd::from_raw_fd(next_fd) };
                continue;
            }
            let err = std::io::Error::last_os_error();
            if err.raw_os_error() == Some(libc::ELOOP) {
                return Err(HarnessSecurityError::new(
                    "reparse-point-rejected",
                    format!("symlink rejected at parent segment '{seg}'"),
                ));
            }
            if err.kind() == std::io::ErrorKind::NotFound && create_missing {
                let mk = unsafe { libc::mkdirat(dir_fd.as_raw_fd(), seg_c.as_ptr(), 0o755) };
                if mk < 0 {
                    let mk_err = std::io::Error::last_os_error();
                    if mk_err.kind() != std::io::ErrorKind::AlreadyExists {
                        return Err(HarnessSecurityError::new(
                            "write-failed",
                            mk_err.to_string(),
                        ));
                    }
                }
                let created_fd = unsafe {
                    libc::openat(
                        dir_fd.as_raw_fd(),
                        seg_c.as_ptr(),
                        libc::O_RDONLY
                            | libc::O_DIRECTORY
                            | libc::O_NONBLOCK
                            | libc::O_NOFOLLOW
                            | libc::O_CLOEXEC,
                    )
                };
                if created_fd < 0 {
                    let open_err = std::io::Error::last_os_error();
                    if open_err.raw_os_error() == Some(libc::ELOOP) {
                        return Err(HarnessSecurityError::new(
                            "reparse-point-rejected",
                            format!("symlink rejected at parent segment '{seg}'"),
                        ));
                    }
                    return Err(HarnessSecurityError::new(
                        "write-failed",
                        open_err.to_string(),
                    ));
                }
                dir_fd = unsafe { OwnedFd::from_raw_fd(created_fd) };
                continue;
            }
            return Err(HarnessSecurityError::new(
                if err.kind() == std::io::ErrorKind::NotFound {
                    "not-found"
                } else {
                    "open-failed"
                },
                err.to_string(),
            ));
        }
        Ok(dir_fd)
    }

    fn anchored_root(path: impl AsRef<Path>) -> std::io::Result<std::path::PathBuf> {
        #[cfg(target_os = "macos")]
        {
            let path = path.as_ref();
            if !path.is_absolute()
                || path
                    .components()
                    .any(|c| matches!(c, std::path::Component::ParentDir))
            {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    "absolute canonical workspace root required",
                ));
            }
            // These system-owned links are aliases of directories on the macOS data volume.
            // Resolve only the alias, leaving every workspace-controlled component to openat.
            for alias in ["/var", "/tmp", "/etc"] {
                if let Ok(tail) = path.strip_prefix(alias) {
                    let canonical = std::fs::canonicalize(alias)?;
                    return Ok(canonical.join(tail));
                }
            }
            Ok(path.to_owned())
        }
        #[cfg(not(target_os = "macos"))]
        std::fs::canonicalize(path)
    }

    fn workspace_directory(path: &Path) -> Result<std::path::PathBuf, HarnessSecurityError> {
        validate_workspace_root(path)?;
        let root = anchored_root(path)
            .map_err(|err| HarnessSecurityError::new("invalid-workspace-root", err.to_string()))?;
        if std::env::home_dir().is_some_and(|home| home == root || root == home.join("Library"))
            || [
                "/System",
                "/etc",
                "/private/etc",
                "/usr",
                "/bin",
                "/sbin",
                "/dev",
                "/proc",
                "/sys",
                "/Library",
            ]
            .iter()
            .any(|dir| root.starts_with(dir))
            || is_sensitive_relative_path(&root.to_string_lossy())
        {
            return Err(HarnessSecurityError::new(
                "invalid-workspace-root",
                "choose a local project directory",
            ));
        }
        Ok(root)
    }

    fn write_snapshot_file_posix(
        snapshot_root: Option<&str>,
        snapshot_path: &str,
        bytes: &[u8],
    ) -> Result<(), HarnessSecurityError> {
        let Some(root_str) = snapshot_root.map(str::trim).filter(|s| !s.is_empty()) else {
            return Err(HarnessSecurityError::new(
                "snapshot-root-required",
                "snapshot_root is required whenever snapshot_path is provided",
            ));
        };
        let raw_path = Path::new(snapshot_path);
        let root = anchored_root(root_str)
            .map_err(|err| HarnessSecurityError::new("snapshot-failed", err.to_string()))?;
        let rel = raw_path
            .strip_prefix(Path::new(root_str))
            .or_else(|_| raw_path.strip_prefix(&root))
            .map_err(|_| {
                HarnessSecurityError::new(
                    "snapshot-escape",
                    "snapshot_path escapes declared snapshot_root",
                )
            })?;
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        let segments = validate_relative_workspace_path(&rel_str, false)?;
        let leaf = segments.last().ok_or_else(|| {
            HarnessSecurityError::new("snapshot-failed", "snapshot path missing leaf")
        })?;
        #[cfg(unix)]
        let mut f = {
            use std::ffi::CString;
            use std::os::unix::io::{AsRawFd, FromRawFd};
            let parent_fd =
                open_anchored_parent_dir_unix(&root, &segments[..segments.len() - 1], true)?;
            let leaf_c = CString::new(leaf.as_bytes())
                .map_err(|_| HarnessSecurityError::new("snapshot-failed", "leaf contains NUL"))?;
            let fd = unsafe {
                libc::openat(
                    parent_fd.as_raw_fd(),
                    leaf_c.as_ptr(),
                    libc::O_WRONLY
                        | libc::O_CREAT
                        | libc::O_NONBLOCK
                        | libc::O_NOFOLLOW
                        | libc::O_CLOEXEC,
                    0o600 as libc::c_uint,
                )
            };
            if fd < 0 {
                let err = std::io::Error::last_os_error();
                if err.raw_os_error() == Some(libc::ELOOP) {
                    return Err(HarnessSecurityError::new(
                        "reparse-point-rejected",
                        "snapshot target is a symlink",
                    ));
                }
                return Err(HarnessSecurityError::new(
                    "snapshot-failed",
                    err.to_string(),
                ));
            }
            unsafe { std::fs::File::from_raw_fd(fd) }
        };
        #[cfg(not(unix))]
        let mut f = {
            let mut out = root;
            for seg in &segments {
                out.push(seg);
            }
            std::fs::OpenOptions::new()
                .write(true)
                .create(true)
                .open(&out)
                .map_err(|err| HarnessSecurityError::new("snapshot-failed", err.to_string()))?
        };
        let meta = f
            .metadata()
            .map_err(|err| HarnessSecurityError::new("snapshot-failed", err.to_string()))?;
        if !meta.is_file() {
            return Err(HarnessSecurityError::new(
                "snapshot-failed",
                "snapshot target is not a regular file",
            ));
        }
        check_nlink_one(&meta)?;
        f.set_len(0)
            .and_then(|_| f.seek(SeekFrom::Start(0)))
            .and_then(|_| f.write_all(bytes))
            .and_then(|_| f.sync_all())
            .map_err(|err| HarnessSecurityError::new("snapshot-failed", err.to_string()))?;
        Ok(())
    }

    #[cfg(unix)]
    fn unix_fstat_dev_ino(meta: &std::fs::Metadata) -> (u64, u64) {
        use std::os::unix::fs::MetadataExt;
        (meta.dev(), meta.ino())
    }

    pub fn verify_workspace_path(
        workspace_root: &Path,
        relative_path: &str,
        expect_directory: bool,
    ) -> Result<HarnessVerifiedPath, HarnessSecurityError> {
        let segments = validate_relative_workspace_path(relative_path, expect_directory)?;
        let root = workspace_directory(workspace_root)?;
        let lexical_rel = segments.join("/");
        if is_sensitive_relative_path(&lexical_rel) {
            return Err(HarnessSecurityError::new(
                "sensitive-path-rejected",
                format!("access to sensitive file '{lexical_rel}' is blocked"),
            ));
        }

        #[cfg(unix)]
        {
            use std::ffi::CString;
            use std::os::unix::io::{AsRawFd, FromRawFd, IntoRawFd};

            let (file, final_path) = if segments.is_empty() {
                let root_fd = open_anchored_parent_dir_unix(&root, &[], false)?;
                (
                    unsafe { std::fs::File::from_raw_fd(root_fd.into_raw_fd()) },
                    root.clone(),
                )
            } else {
                let parent_fd =
                    open_anchored_parent_dir_unix(&root, &segments[..segments.len() - 1], false)?;
                let leaf = &segments[segments.len() - 1];
                let leaf_c = CString::new(leaf.as_bytes())
                    .map_err(|_| HarnessSecurityError::new("invalid-path", "leaf contains NUL"))?;
                let flags = if expect_directory {
                    libc::O_RDONLY
                        | libc::O_DIRECTORY
                        | libc::O_NONBLOCK
                        | libc::O_NOFOLLOW
                        | libc::O_CLOEXEC
                } else {
                    libc::O_RDONLY | libc::O_NONBLOCK | libc::O_NOFOLLOW | libc::O_CLOEXEC
                };
                let fd = unsafe { libc::openat(parent_fd.as_raw_fd(), leaf_c.as_ptr(), flags) };
                if fd < 0 {
                    let err = std::io::Error::last_os_error();
                    let raw = err.raw_os_error();
                    if raw == Some(libc::ELOOP) {
                        return Err(HarnessSecurityError::new(
                            "reparse-point-rejected",
                            "target is a symbolic link",
                        ));
                    }
                    if raw == Some(libc::ENOTDIR) {
                        return Err(HarnessSecurityError::new(
                            "not-directory",
                            "target is not a directory",
                        ));
                    }
                    if err.kind() == std::io::ErrorKind::NotFound {
                        return Err(HarnessSecurityError::new("not-found", err.to_string()));
                    }
                    return Err(HarnessSecurityError::new("open-failed", err.to_string()));
                }
                let mut target = root.clone();
                for seg in &segments {
                    target.push(seg);
                }
                (unsafe { std::fs::File::from_raw_fd(fd) }, target)
            };
            let meta = file
                .metadata()
                .map_err(|err| HarnessSecurityError::new("stat-failed", err.to_string()))?;
            if expect_directory && !meta.is_dir() {
                return Err(HarnessSecurityError::new(
                    "not-directory",
                    "target is not a directory",
                ));
            }
            let mut n_number_of_links = 1;
            if !expect_directory {
                if meta.is_dir() {
                    return Err(HarnessSecurityError::new(
                        "is-directory",
                        "target is a directory",
                    ));
                }
                if !meta.is_file() {
                    return Err(HarnessSecurityError::new(
                        "invalid-file-type",
                        "target is not a regular file",
                    ));
                }
                n_number_of_links = meta_nlink(&meta);
            }
            return Ok(HarnessVerifiedPath {
                canonical_workspace_root: root.to_string_lossy().into_owned(),
                final_path: final_path.to_string_lossy().into_owned(),
                relative_path: lexical_rel,
                is_directory: meta.is_dir(),
                size_bytes: meta.len(),
                object_id: metadata_identity(&meta),
                n_number_of_links,
            });
        }

        #[cfg(not(unix))]
        {
            ensure_no_symlinks_in_chain(&root, &segments, true)?;
            let mut target = root.clone();
            for seg in &segments {
                target.push(seg);
            }
            let final_path = std::fs::canonicalize(&target)
                .map_err(|err| HarnessSecurityError::new("not-found", err.to_string()))?;
            let canonical_rel = canonical_rel_posix(&root, &final_path)?;
            verify_segments_match_posix(&segments, &canonical_rel)?;
            if !expect_directory && is_sensitive_relative_path(&canonical_rel) {
                return Err(HarnessSecurityError::new(
                    "sensitive-path-rejected",
                    format!("access to sensitive file '{canonical_rel}' is blocked"),
                ));
            }
            let meta = std::fs::symlink_metadata(&final_path)
                .map_err(|err| HarnessSecurityError::new("stat-failed", err.to_string()))?;
            if meta.file_type().is_symlink() {
                return Err(HarnessSecurityError::new(
                    "reparse-point-rejected",
                    "target is a symbolic link",
                ));
            }
            if expect_directory && !meta.is_dir() {
                return Err(HarnessSecurityError::new(
                    "not-directory",
                    "target is not a directory",
                ));
            }
            let mut n_number_of_links = 1;
            if !expect_directory {
                if meta.is_dir() {
                    return Err(HarnessSecurityError::new(
                        "is-directory",
                        "target is a directory",
                    ));
                }
                n_number_of_links = meta_nlink(&meta);
            }
            Ok(HarnessVerifiedPath {
                canonical_workspace_root: root.to_string_lossy().into_owned(),
                final_path: final_path.to_string_lossy().into_owned(),
                relative_path: canonical_rel,
                is_directory: meta.is_dir(),
                size_bytes: meta.len(),
                object_id: metadata_identity(&meta),
                n_number_of_links,
            })
        }
    }

    #[cfg(unix)]
    fn metadata_identity(meta: &std::fs::Metadata) -> String {
        use std::os::unix::fs::MetadataExt;
        format!("{}:{}", meta.dev(), meta.ino())
    }

    #[cfg(not(unix))]
    fn metadata_identity(_: &std::fs::Metadata) -> String {
        String::new()
    }

    #[cfg(unix)]
    pub fn list_workspace_directory(
        root: &Path,
        relative: &str,
    ) -> Result<Vec<(String, bool, u64, i64)>, HarnessSecurityError> {
        use std::ffi::CStr;
        use std::os::fd::{AsRawFd, IntoRawFd};
        let segments = validate_relative_workspace_path(relative, true)?;
        let root = workspace_directory(root)?;
        if is_sensitive_relative_path(relative) {
            return Err(HarnessSecurityError::new(
                "sensitive-path-rejected",
                "protected directory",
            ));
        }
        let fd = open_anchored_parent_dir_unix(&root, &segments, false)?;
        let dir = unsafe { libc::fdopendir(fd.as_raw_fd()) };
        if dir.is_null() {
            return Err(HarnessSecurityError::new(
                "open-failed",
                std::io::Error::last_os_error().to_string(),
            ));
        }
        let owned = fd.into_raw_fd();
        let mut entries = Vec::new();
        loop {
            let entry = unsafe { libc::readdir(dir) };
            if entry.is_null() {
                break;
            }
            let name = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) };
            let Ok(text) = name.to_str() else { continue };
            if text == "." || text == ".." || is_sensitive_relative_path(text) {
                continue;
            }
            let mut st = unsafe { std::mem::zeroed::<libc::stat>() };
            if unsafe { libc::fstatat(owned, name.as_ptr(), &mut st, libc::AT_SYMLINK_NOFOLLOW) }
                != 0
            {
                continue;
            }
            let kind = st.st_mode & libc::S_IFMT;
            if kind == libc::S_IFDIR || kind == libc::S_IFREG {
                entries.push((
                    text.to_owned(),
                    kind == libc::S_IFDIR,
                    st.st_size.max(0) as u64,
                    st.st_mtime.saturating_mul(1000),
                ));
            }
        }
        unsafe { libc::closedir(dir) };
        Ok(entries)
    }

    pub fn secure_read_file(
        workspace_root: &Path,
        relative_path: &str,
        max_bytes: usize,
    ) -> Result<HarnessSecureReadResult, HarnessSecurityError> {
        secure_read_range(workspace_root, relative_path, max_bytes, None)
    }

    pub fn secure_read_range(
        workspace_root: &Path,
        relative_path: &str,
        max_bytes: usize,
        offset: Option<u64>,
    ) -> Result<HarnessSecureReadResult, HarnessSecurityError> {
        let segments = validate_relative_workspace_path(relative_path, false)?;
        let root = workspace_directory(workspace_root)?;
        let lexical_rel = segments.join("/");
        if is_sensitive_relative_path(&lexical_rel) {
            return Err(HarnessSecurityError::new(
                "sensitive-path-rejected",
                format!("access to sensitive file '{lexical_rel}' is blocked"),
            ));
        }

        #[cfg(unix)]
        let (mut file, final_path_str) = {
            use std::ffi::CString;
            use std::os::unix::io::{AsRawFd, FromRawFd};

            let parent_fd =
                open_anchored_parent_dir_unix(&root, &segments[..segments.len() - 1], false)?;
            let leaf = &segments[segments.len() - 1];
            let leaf_c = CString::new(leaf.as_bytes())
                .map_err(|_| HarnessSecurityError::new("invalid-path", "leaf contains NUL"))?;
            let fd = unsafe {
                libc::openat(
                    parent_fd.as_raw_fd(),
                    leaf_c.as_ptr(),
                    libc::O_RDONLY | libc::O_NONBLOCK | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                )
            };
            if fd < 0 {
                let err = std::io::Error::last_os_error();
                if err.raw_os_error() == Some(libc::ELOOP) {
                    return Err(HarnessSecurityError::new(
                        "reparse-point-rejected",
                        "target is a symbolic link",
                    ));
                }
                if err.kind() == std::io::ErrorKind::NotFound {
                    return Err(HarnessSecurityError::new("not-found", err.to_string()));
                }
                return Err(HarnessSecurityError::new("read-failed", err.to_string()));
            }
            let mut target = root.clone();
            for seg in &segments {
                target.push(seg);
            }
            (
                unsafe { std::fs::File::from_raw_fd(fd) },
                target.to_string_lossy().into_owned(),
            )
        };

        #[cfg(not(unix))]
        let (mut file, final_path_str) = {
            let verified = verify_workspace_path(workspace_root, relative_path, false)?;
            let f = std::fs::OpenOptions::new()
                .read(true)
                .open(&verified.final_path)
                .map_err(|err| HarnessSecurityError::new("read-failed", err.to_string()))?;
            (f, verified.final_path)
        };

        let meta = file
            .metadata()
            .map_err(|err| HarnessSecurityError::new("stat-failed", err.to_string()))?;
        if meta.is_dir() {
            return Err(HarnessSecurityError::new(
                "is-directory",
                "target is a directory",
            ));
        }
        if !meta.is_file() {
            return Err(HarnessSecurityError::new(
                "invalid-file-type",
                "target is not a regular file",
            ));
        }
        let nlink = meta_nlink(&meta);
        if offset.is_none() && meta.len() > max_bytes as u64 {
            return Err(HarnessSecurityError::new(
                "file-too-large",
                "file exceeds maximum allowed read size",
            ));
        }
        let mut content = Vec::new();
        if let Some(start) = offset {
            file.seek(SeekFrom::Start(start))
                .map_err(|e| HarnessSecurityError::new("read-failed", e.to_string()))?;
        }
        let limit = if offset.is_some() {
            max_bytes as u64
        } else {
            (max_bytes as u64).saturating_add(1)
        };
        file.take(limit)
            .read_to_end(&mut content)
            .map_err(|err| HarnessSecurityError::new("read-failed", err.to_string()))?;
        if content.len() > max_bytes {
            return Err(HarnessSecurityError::new(
                "file-too-large",
                "file exceeds maximum allowed read size",
            ));
        }
        let sha256 = sha256_hex(&content);
        Ok(HarnessSecureReadResult {
            final_path: final_path_str,
            size_bytes: meta.len(),
            object_id: metadata_identity(&meta),
            content,
            sha256,
            n_number_of_links: nlink,
        })
    }

    pub fn secure_write_file(
        request: HarnessSecureWriteRequest,
    ) -> Result<HarnessSecureWriteResult, HarnessSecurityError> {
        let segments = validate_relative_workspace_path(&request.relative_path, false)?;
        let root = workspace_directory(Path::new(&request.workspace_root))?;
        let lexical_rel = segments.join("/");
        if is_sensitive_relative_path(&lexical_rel) {
            return Err(HarnessSecurityError::new(
                "sensitive-path-rejected",
                format!("write to sensitive file '{lexical_rel}' is blocked"),
            ));
        }
        let mut target = root.clone();
        for seg in &segments {
            target.push(seg);
        }

        #[cfg(unix)]
        {
            use std::ffi::CString;
            use std::os::unix::io::{AsRawFd, FromRawFd};

            let parent_fd = open_anchored_parent_dir_unix(
                &root,
                &segments[..segments.len() - 1],
                request.allow_create
                    && request
                        .precondition_sha256
                        .as_deref()
                        .unwrap_or("")
                        .is_empty(),
            )?;
            let leaf = &segments[segments.len() - 1];
            let leaf_c = CString::new(leaf.as_bytes())
                .map_err(|_| HarnessSecurityError::new("invalid-path", "leaf contains NUL"))?;

            // Try opening existing file via anchored parent FD WITHOUT O_TRUNC so regular-file,
            // CAS precondition, and break-on-write checks ALL succeed BEFORE any mutation!
            if !request.must_not_exist {
                let mut opened_read_only = false;
                let mut fd = unsafe {
                    libc::openat(
                        parent_fd.as_raw_fd(),
                        leaf_c.as_ptr(),
                        libc::O_RDWR | libc::O_NONBLOCK | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                    )
                };
                let mut initial_open_err: Option<std::io::Error> = None;
                if fd < 0 {
                    let err = std::io::Error::last_os_error();
                    if matches!(err.raw_os_error(), Some(libc::EACCES | libc::EROFS)) {
                        let ro_fd = unsafe {
                            libc::openat(
                                parent_fd.as_raw_fd(),
                                leaf_c.as_ptr(),
                                libc::O_RDONLY
                                    | libc::O_NONBLOCK
                                    | libc::O_NOFOLLOW
                                    | libc::O_CLOEXEC,
                            )
                        };
                        if ro_fd >= 0 {
                            fd = ro_fd;
                            opened_read_only = true;
                        }
                    }
                    if fd < 0 {
                        initial_open_err = Some(err);
                    }
                }
                if fd >= 0 {
                    let mut f = unsafe { std::fs::File::from_raw_fd(fd) };
                    let meta = f
                        .metadata()
                        .map_err(|err| HarnessSecurityError::new("stat-failed", err.to_string()))?;
                    if meta.is_dir() {
                        return Err(HarnessSecurityError::new(
                            "is-directory",
                            "target is a directory",
                        ));
                    }
                    if !meta.is_file() {
                        return Err(HarnessSecurityError::new(
                            "invalid-file-type",
                            "target is not a regular file",
                        ));
                    }
                    let nlink = meta_nlink(&meta);
                    if opened_read_only && nlink == 1 {
                        return Err(HarnessSecurityError::new(
                            "write-failed",
                            "permission denied opening non-hardlinked read-only file",
                        ));
                    }
                    let mut existing_bytes = Vec::new();
                    (&f).take(64 * 1024 * 1024 + 1)
                        .read_to_end(&mut existing_bytes)
                        .map_err(|err| HarnessSecurityError::new("read-failed", err.to_string()))?;
                    if existing_bytes.len() > 64 * 1024 * 1024 {
                        return Err(HarnessSecurityError::new(
                            "file-too-large",
                            "existing file exceeds 64MiB write limit",
                        ));
                    }
                    let existing_sha = sha256_hex(&existing_bytes);
                    if let Some(expected) = request.precondition_sha256.as_deref() {
                        if !expected.is_empty() && expected != existing_sha {
                            return Err(HarnessSecurityError::new(
                                "precondition-failed",
                                "file hash mismatch before write",
                            ));
                        }
                    }
                    let mut snapshot_written = false;
                    if let Some(snap) = request.snapshot_path.as_deref() {
                        write_snapshot_file_posix(
                            request.snapshot_root.as_deref(),
                            snap,
                            &existing_bytes,
                        )?;
                        snapshot_written = true;
                    }
                    if nlink > 1 {
                        // Break-on-write: never mutate a shared hardlink inode (e.g. pnpm store).
                        // Keep `f` open across break_on_write_unix so (st_dev, st_ino) cannot be
                        // recycled mid-write before the atomic renameat completes.
                        let expected_dev_ino = unix_fstat_dev_ino(&meta);
                        let create_mode = (meta.mode() & 0o777) | 0o600;
                        break_on_write_unix(
                            parent_fd.as_raw_fd(),
                            &leaf_c,
                            expected_dev_ino,
                            create_mode,
                            &request.content,
                        )?;
                        drop(f);
                    } else {
                        f.seek(SeekFrom::Start(0))
                            .and_then(|_| f.set_len(0))
                            .and_then(|_| f.write_all(&request.content))
                            .and_then(|_| f.sync_all())
                            .map_err(|err| {
                                HarnessSecurityError::new("write-failed", err.to_string())
                            })?;
                    }
                    return Ok(HarnessSecureWriteResult {
                        final_path: target.to_string_lossy().into_owned(),
                        sha256: sha256_hex(&request.content),
                        previous_sha256: Some(existing_sha),
                        bytes_written: request.content.len() as u64,
                        created: false,
                        snapshot_written,
                    });
                }
                let open_err = initial_open_err.unwrap_or_else(std::io::Error::last_os_error);
                if open_err.raw_os_error() == Some(libc::ELOOP) {
                    return Err(HarnessSecurityError::new(
                        "reparse-point-rejected",
                        "target is a symbolic link",
                    ));
                }
                if open_err.raw_os_error() == Some(libc::EISDIR) {
                    return Err(HarnessSecurityError::new(
                        "is-directory",
                        "target is a directory",
                    ));
                }
                if open_err.kind() != std::io::ErrorKind::NotFound {
                    return Err(HarnessSecurityError::new(
                        "write-failed",
                        open_err.to_string(),
                    ));
                }
            }

            if !request.allow_create {
                return Err(HarnessSecurityError::new(
                    "not-found",
                    "target file does not exist and allow_create is false",
                ));
            }
            if let Some(expected) = request.precondition_sha256.as_deref() {
                if !expected.is_empty() {
                    return Err(HarnessSecurityError::new(
                        "precondition-failed",
                        "expected existing file hash, but target file does not exist",
                    ));
                }
            }

            let new_fd = unsafe {
                libc::openat(
                    parent_fd.as_raw_fd(),
                    leaf_c.as_ptr(),
                    libc::O_WRONLY
                        | libc::O_CREAT
                        | libc::O_EXCL
                        | libc::O_NONBLOCK
                        | libc::O_NOFOLLOW
                        | libc::O_CLOEXEC,
                    0o600 as libc::c_uint,
                )
            };
            if new_fd < 0 {
                let err = std::io::Error::last_os_error();
                if err.kind() == std::io::ErrorKind::AlreadyExists {
                    return Err(HarnessSecurityError::new(
                        "already-exists",
                        "target file already exists",
                    ));
                }
                if err.raw_os_error() == Some(libc::ELOOP) {
                    return Err(HarnessSecurityError::new(
                        "reparse-point-rejected",
                        "target is a symbolic link",
                    ));
                }
                return Err(HarnessSecurityError::new("write-failed", err.to_string()));
            }
            let mut f = unsafe { std::fs::File::from_raw_fd(new_fd) };
            // The leaf may already have changed owner. Never clean it up by its old name.
            let meta_after = f
                .metadata()
                .map_err(|err| HarnessSecurityError::new("write-failed", err.to_string()))?;
            if !meta_after.is_file() || check_nlink_one(&meta_after).is_err() {
                return Err(HarnessSecurityError::new(
                    "hardlink-rejected",
                    "newly created file failed regular-file/nlink verification",
                ));
            }
            f.write_all(&request.content)
                .and_then(|_| f.sync_all())
                .map_err(|err| HarnessSecurityError::new("write-failed", err.to_string()))?;
            return Ok(HarnessSecureWriteResult {
                final_path: target.to_string_lossy().into_owned(),
                sha256: sha256_hex(&request.content),
                previous_sha256: None,
                bytes_written: request.content.len() as u64,
                created: true,
                snapshot_written: false,
            });
        }

        #[cfg(not(unix))]
        {
            ensure_no_symlinks_in_chain(&root, &segments, false)?;
            if segments.len() > 1 {
                let mut dir = root.clone();
                for seg in &segments[..segments.len() - 1] {
                    dir.push(seg);
                    match std::fs::symlink_metadata(&dir) {
                        Ok(meta) => {
                            if meta.file_type().is_symlink() {
                                return Err(HarnessSecurityError::new(
                                    "reparse-point-rejected",
                                    format!("symlink rejected at parent segment '{seg}'"),
                                ));
                            }
                            if !meta.is_dir() {
                                return Err(HarnessSecurityError::new(
                                    "not-directory",
                                    format!("parent segment '{seg}' is not a directory"),
                                ));
                            }
                        }
                        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                            if !request.allow_create {
                                return Err(HarnessSecurityError::new(
                                    "not-found",
                                    "parent directory does not exist and allow_create is false",
                                ));
                            }
                            std::fs::create_dir(&dir).map_err(|e| {
                                HarnessSecurityError::new("write-failed", e.to_string())
                            })?;
                        }
                        Err(err) => {
                            return Err(HarnessSecurityError::new("stat-failed", err.to_string()));
                        }
                    }
                }
                let parent_real = std::fs::canonicalize(&dir)
                    .map_err(|err| HarnessSecurityError::new("write-failed", err.to_string()))?;
                let _ = canonical_rel_posix(&root, &parent_real)?;
            }

            if !request.must_not_exist {
                match std::fs::OpenOptions::new()
                    .read(true)
                    .write(true)
                    .open(&target)
                {
                    Ok(mut f) => {
                        let meta = f.metadata().map_err(|err| {
                            HarnessSecurityError::new("stat-failed", err.to_string())
                        })?;
                        if !meta.is_file() {
                            return Err(HarnessSecurityError::new(
                                "is-directory",
                                "target is not a regular file",
                            ));
                        }
                        let _ = meta_nlink(&meta);
                        let final_path = std::fs::canonicalize(&target).map_err(|err| {
                            HarnessSecurityError::new("write-failed", err.to_string())
                        })?;
                        let canonical_rel = canonical_rel_posix(&root, &final_path)?;
                        verify_segments_match_posix(&segments, &canonical_rel)?;
                        if is_sensitive_relative_path(&canonical_rel) {
                            return Err(HarnessSecurityError::new(
                                "sensitive-path-rejected",
                                format!("write to sensitive file '{canonical_rel}' is blocked"),
                            ));
                        }
                        let mut existing_bytes = Vec::new();
                        (&f).take(64 * 1024 * 1024 + 1)
                            .read_to_end(&mut existing_bytes)
                            .map_err(|err| {
                                HarnessSecurityError::new("read-failed", err.to_string())
                            })?;
                        if existing_bytes.len() > 64 * 1024 * 1024 {
                            return Err(HarnessSecurityError::new(
                                "file-too-large",
                                "existing file exceeds 64MiB write limit",
                            ));
                        }
                        let existing_sha = sha256_hex(&existing_bytes);
                        if let Some(expected) = request.precondition_sha256.as_deref() {
                            if !expected.is_empty() && expected != existing_sha {
                                return Err(HarnessSecurityError::new(
                                    "precondition-failed",
                                    "file hash mismatch before write",
                                ));
                            }
                        }
                        let mut snapshot_written = false;
                        if let Some(snap) = request.snapshot_path.as_deref() {
                            write_snapshot_file_posix(
                                request.snapshot_root.as_deref(),
                                snap,
                                &existing_bytes,
                            )?;
                            snapshot_written = true;
                        }
                        f.seek(SeekFrom::Start(0))
                            .and_then(|_| f.set_len(0))
                            .and_then(|_| f.write_all(&request.content))
                            .and_then(|_| f.sync_all())
                            .map_err(|err| {
                                HarnessSecurityError::new("write-failed", err.to_string())
                            })?;
                        return Ok(HarnessSecureWriteResult {
                            final_path: final_path.to_string_lossy().into_owned(),
                            sha256: sha256_hex(&request.content),
                            previous_sha256: Some(existing_sha),
                            bytes_written: request.content.len() as u64,
                            created: false,
                            snapshot_written,
                        });
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
                    Err(err) => {
                        return Err(HarnessSecurityError::new("write-failed", err.to_string()));
                    }
                }
            }

            if !request.allow_create {
                return Err(HarnessSecurityError::new(
                    "not-found",
                    "target file does not exist and allow_create is false",
                ));
            }
            if let Some(expected) = request.precondition_sha256.as_deref() {
                if !expected.is_empty() {
                    return Err(HarnessSecurityError::new(
                        "precondition-failed",
                        "expected existing file hash, but target file does not exist",
                    ));
                }
            }

            let mut f = std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&target)
                .map_err(|err| {
                    if err.kind() == std::io::ErrorKind::AlreadyExists {
                        HarnessSecurityError::new("already-exists", err.to_string())
                    } else {
                        HarnessSecurityError::new("write-failed", err.to_string())
                    }
                })?;
            let final_path = std::fs::canonicalize(&target)
                .map_err(|err| HarnessSecurityError::new("write-failed", err.to_string()))?;
            f.write_all(&request.content)
                .and_then(|_| f.sync_all())
                .map_err(|err| HarnessSecurityError::new("write-failed", err.to_string()))?;
            Ok(HarnessSecureWriteResult {
                final_path: final_path.to_string_lossy().into_owned(),
                sha256: sha256_hex(&request.content),
                previous_sha256: None,
                bytes_written: request.content.len() as u64,
                created: true,
                snapshot_written: false,
            })
        }
    }

    pub fn secure_delete_file(
        request: HarnessSecureDeleteRequest,
    ) -> Result<HarnessSecureDeleteResult, HarnessSecurityError> {
        let segments = validate_relative_workspace_path(&request.relative_path, false)?;
        let root = workspace_directory(Path::new(&request.workspace_root))?;
        let lexical_rel = segments.join("/");
        if is_sensitive_relative_path(&lexical_rel) {
            return Err(HarnessSecurityError::new(
                "sensitive-path-rejected",
                format!("delete of sensitive file '{lexical_rel}' is blocked"),
            ));
        }

        #[cfg(unix)]
        {
            use std::ffi::CString;
            use std::os::unix::io::{AsRawFd, FromRawFd};

            let parent_fd =
                open_anchored_parent_dir_unix(&root, &segments[..segments.len() - 1], false)?;
            let leaf = &segments[segments.len() - 1];
            let leaf_c = CString::new(leaf.as_bytes())
                .map_err(|_| HarnessSecurityError::new("invalid-path", "leaf contains NUL"))?;
            let fd = unsafe {
                libc::openat(
                    parent_fd.as_raw_fd(),
                    leaf_c.as_ptr(),
                    libc::O_RDONLY | libc::O_NONBLOCK | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                )
            };
            if fd < 0 {
                let err = std::io::Error::last_os_error();
                if err.raw_os_error() == Some(libc::ELOOP) {
                    return Err(HarnessSecurityError::new(
                        "reparse-point-rejected",
                        "target is a symbolic link",
                    ));
                }
                if err.kind() == std::io::ErrorKind::NotFound {
                    return Err(HarnessSecurityError::new("not-found", err.to_string()));
                }
                return Err(HarnessSecurityError::new("delete-failed", err.to_string()));
            }
            let file = unsafe { std::fs::File::from_raw_fd(fd) };
            let meta = file
                .metadata()
                .map_err(|err| HarnessSecurityError::new("stat-failed", err.to_string()))?;
            if meta.is_dir() {
                return Err(HarnessSecurityError::new(
                    "is-directory",
                    "target is a directory",
                ));
            }
            if !meta.is_file() {
                return Err(HarnessSecurityError::new(
                    "invalid-file-type",
                    "target is not a regular file",
                ));
            }
            let (open_dev, open_ino) = unix_fstat_dev_ino(&meta);
            let mut content = Vec::new();
            (&file)
                .take(64 * 1024 * 1024 + 1)
                .read_to_end(&mut content)
                .map_err(|err| HarnessSecurityError::new("read-failed", err.to_string()))?;
            if content.len() > 64 * 1024 * 1024 {
                return Err(HarnessSecurityError::new(
                    "file-too-large",
                    "target file exceeds 64MiB delete limit",
                ));
            }
            let sha = sha256_hex(&content);
            if let Some(expected) = request.precondition_sha256.as_deref() {
                if !expected.is_empty() && expected != sha {
                    return Err(HarnessSecurityError::new(
                        "precondition-failed",
                        "file hash mismatch before delete",
                    ));
                }
            }
            let mut snapshot_written = false;
            if let Some(snap) = request.snapshot_path.as_deref() {
                write_snapshot_file_posix(request.snapshot_root.as_deref(), snap, &content)?;
                snapshot_written = true;
            }
            #[cfg(target_os = "macos")]
            remove_verified_entry(
                &root,
                parent_fd.as_raw_fd(),
                &leaf_c,
                request.snapshot_root.as_deref(),
                (open_dev, open_ino),
            )?;
            #[cfg(not(target_os = "macos"))]
            {
                // Verify directory entry still points to the exact same (st_dev, st_ino) before unlinkat.
                let mut st: libc::stat = unsafe { std::mem::zeroed() };
                let rc = unsafe {
                    libc::fstatat(
                        parent_fd.as_raw_fd(),
                        leaf_c.as_ptr(),
                        &mut st,
                        libc::AT_SYMLINK_NOFOLLOW,
                    )
                };
                if rc != 0 {
                    return Err(HarnessSecurityError::new(
                        "delete-failed",
                        std::io::Error::last_os_error().to_string(),
                    ));
                }
                if (st.st_dev as u64) != open_dev || (st.st_ino as u64) != open_ino {
                    return Err(HarnessSecurityError::new(
                        "precondition-failed",
                        "target file inode changed before delete",
                    ));
                }
                let unlink_rc =
                    unsafe { libc::unlinkat(parent_fd.as_raw_fd(), leaf_c.as_ptr(), 0) };
                if unlink_rc != 0 {
                    return Err(HarnessSecurityError::new(
                        "delete-failed",
                        std::io::Error::last_os_error().to_string(),
                    ));
                }
            }
            let mut target = root.clone();
            for seg in &segments {
                target.push(seg);
            }
            return Ok(HarnessSecureDeleteResult {
                final_path: target.to_string_lossy().into_owned(),
                previous_sha256: sha,
                snapshot_written,
            });
        }

        #[cfg(not(unix))]
        {
            let read = secure_read_file(
                Path::new(&request.workspace_root),
                &request.relative_path,
                64 * 1024 * 1024,
            )?;
            if let Some(expected) = request.precondition_sha256.as_deref() {
                if !expected.is_empty() && expected != read.sha256 {
                    return Err(HarnessSecurityError::new(
                        "precondition-failed",
                        "file hash mismatch before delete",
                    ));
                }
            }
            let mut snapshot_written = false;
            if let Some(snap) = request.snapshot_path.as_deref() {
                write_snapshot_file_posix(request.snapshot_root.as_deref(), snap, &read.content)?;
                snapshot_written = true;
            }
            std::fs::remove_file(&read.final_path)
                .map_err(|err| HarnessSecurityError::new("delete-failed", err.to_string()))?;
            Ok(HarnessSecureDeleteResult {
                final_path: read.final_path,
                previous_sha256: read.sha256,
                snapshot_written,
            })
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub use non_windows_fallback::{
    kill_job_process, list_workspace_directory, poll_job_process, read_job_output, run_job_process,
    secure_delete_file, secure_read_file, secure_read_range, secure_write_file, spawn_job_process,
    verify_workspace_path, wait_job_process, HarnessRunningJob,
};

#[cfg(test)]
mod lexical_tests {
    use super::*;

    #[test]
    fn workspace_roots_must_be_local_before_filesystem_access() {
        let base = std::env::temp_dir();
        assert!(validate_workspace_root(&base.join("scripts").join("project")).is_ok());
        for bad in [
            "relative",
            "//server/share",
            r"\\server\share",
            r"\\?\C:\project",
            r"\\.\C:\project",
            "file:///tmp",
        ] {
            assert!(validate_workspace_root(Path::new(bad)).is_err(), "{bad}");
        }
        for bad in [
            "notes:meta",
            "tail.",
            "tail ",
            "bidi\u{202e}name",
            "control\nname",
            "CON",
            "..",
            ".SSH",
            ".kube",
        ] {
            assert!(
                validate_workspace_root(&base.join(bad).join("project")).is_err(),
                "{bad}"
            );
        }
    }

    #[test]
    fn rejects_adversarial_path_syntax() {
        for bad in [
            "",
            "   ",
            "@src/index.ts",
            "file:///C:/Windows/System32",
            "FILE://localhost/c$/foo",
            r"\\?\C:\foo",
            r"\\.\pipe\foo",
            r"\??\C:\foo",
            r"\\server\share\file.txt",
            "/etc/passwd",
            r"\Windows\win.ini",
            "C:/foo.txt",
            "foo.txt:Zone.Identifier",
            "dir/file.txt:ads",
            "../secret.env",
            "a/../../secret.env",
            "trailing-dot.",
            "dir/trailing-space ",
            "CON",
            "dir/nul.txt",
            "COM1.log",
            "LPT9",
            "bad\0name.txt",
            "bad\nname.txt",
        ] {
            assert!(
                validate_relative_workspace_path(bad, false).is_err(),
                "must reject adversarial path: {bad:?}"
            );
        }
        assert_eq!(
            validate_relative_workspace_path("src/app/main.ts", false).unwrap(),
            vec!["src", "app", "main.ts"]
        );
        assert_eq!(
            validate_relative_workspace_path(".", true).unwrap(),
            Vec::<String>::new()
        );
    }
}

#[cfg(test)]
mod job_streaming_and_lifecycle_tests {
    use super::*;
    use std::time::Duration;
    #[cfg(unix)]
    use std::time::Instant;

    #[test]
    fn output_buffer_enforces_per_stream_bounds_and_order() {
        let buf = HarnessJobOutputBuffer::new(8);
        // Without reading in between, unread overflow preserves the newest 8-byte tail
        // per stream and marks truncated=true.
        buf.push_chunk_nonblocking(HarnessJobOutputStream::Stdout, b"12345");
        buf.push_chunk_nonblocking(HarnessJobOutputStream::Stderr, b"abc");
        buf.push_chunk_nonblocking(HarnessJobOutputStream::Stdout, b"67890");
        buf.push_chunk_nonblocking(HarnessJobOutputStream::Stderr, b"defghijk");

        let read1 = buf.read_chunks(0);
        assert!(!read1.eof);
        assert!(read1.stdout_truncated);
        assert!(read1.stderr_truncated);
        let out: Vec<u8> = read1
            .chunks
            .iter()
            .filter(|c| c.stream == HarnessJobOutputStream::Stdout)
            .flat_map(|c| c.bytes.iter().copied())
            .collect();
        let err: Vec<u8> = read1
            .chunks
            .iter()
            .filter(|c| c.stream == HarnessJobOutputStream::Stderr)
            .flat_map(|c| c.bytes.iter().copied())
            .collect();
        assert_eq!(out, b"34567890");
        assert_eq!(err, b"defghijk");

        // Reading freed queued capacity, so subsequent streaming pushes arrive intact.
        buf.push_chunk(HarnessJobOutputStream::Stdout, b"TAIL_END");
        let read_tail = buf.read_chunks(0);
        let tail_out: Vec<u8> = read_tail
            .chunks
            .iter()
            .filter(|c| c.stream == HarnessJobOutputStream::Stdout)
            .flat_map(|c| c.bytes.iter().copied())
            .collect();
        assert_eq!(tail_out, b"TAIL_END");

        buf.mark_eof(HarnessJobOutputStream::Stdout);
        buf.mark_eof(HarnessJobOutputStream::Stderr);
        let read2 = buf.read_chunks(0);
        assert!(read2.eof);
        assert!(read2.chunks.is_empty());

        let (tail_out, tail_err, out_trunc, err_trunc) =
            buf.finish_and_drain(Duration::from_millis(50));
        assert!(tail_out.is_empty());
        assert!(tail_err.is_empty());
        assert!(out_trunc);
        assert!(err_trunc);
    }

    #[test]
    fn output_buffer_streaming_reads_free_capacity_without_truncation() {
        let buf = HarnessJobOutputBuffer::new(8);
        let mut collected = Vec::new();
        for piece in [b"aaaa1111".as_slice(), b"bbbb2222", b"cccc3333", b"DONE"] {
            buf.push_chunk(HarnessJobOutputStream::Stdout, piece);
            let read = buf.read_chunks(0);
            assert!(!read.stdout_truncated);
            for chunk in read.chunks {
                collected.extend_from_slice(&chunk.bytes);
            }
        }
        assert_eq!(collected, b"aaaa1111bbbb2222cccc3333DONE");
    }

    #[cfg(unix)]
    #[test]
    fn streaming_output_arrives_before_long_running_command_exits() {
        let workspace = std::env::temp_dir();
        let job = spawn_job_process(HarnessJobProcessRequest {
            executable: "/bin/sh".to_string(),
            args: vec![
                "-c".to_string(),
                "echo FIRST_LIVE_CHUNK; echo FIRST_LIVE_ERR >&2; /bin/sleep 1.0; echo FINAL_CHUNK"
                    .to_string(),
            ],
            working_directory: workspace.to_string_lossy().into_owned(),
            env: BTreeMap::new(),
            timeout_ms: 10_000,
            max_output_bytes: 65_536,
        })
        .expect("spawn job");

        let mut streamed_out = String::new();
        let mut streamed_err = String::new();
        let mut saw_live_before_exit = false;
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            let batch = read_job_output(&job, 200);
            for chunk in batch.chunks {
                match chunk.stream {
                    HarnessJobOutputStream::Stdout => {
                        streamed_out.push_str(&String::from_utf8_lossy(&chunk.bytes));
                    }
                    HarnessJobOutputStream::Stderr => {
                        streamed_err.push_str(&String::from_utf8_lossy(&chunk.bytes));
                    }
                }
            }
            if streamed_out.contains("FIRST_LIVE_CHUNK")
                && streamed_err.contains("FIRST_LIVE_ERR")
            {
                let status = poll_job_process(&job).expect("poll running job");
                assert!(
                    !status.exited,
                    "first stdout/stderr chunks must stream BEFORE command exits"
                );
                assert!(
                    status.active_processes_remaining >= 1,
                    "running command must report active_processes_remaining >= 1"
                );
                saw_live_before_exit = true;
                break;
            }
            if batch.eof {
                break;
            }
        }
        assert!(
            saw_live_before_exit,
            "expected live stdout/stderr chunks before command exit (out={streamed_out:?}, err={streamed_err:?})"
        );

        let result = wait_job_process(&job, 10_000).expect("wait job");
        streamed_out.push_str(&String::from_utf8_lossy(&result.stdout));
        streamed_err.push_str(&String::from_utf8_lossy(&result.stderr));
        assert_eq!(result.exit_code, Some(0));
        assert_eq!(result.active_processes_remaining, 0);
        assert!(streamed_out.contains("FIRST_LIVE_CHUNK"));
        assert!(streamed_out.contains("FINAL_CHUNK"));
        assert!(streamed_err.contains("FIRST_LIVE_ERR"));
    }

    #[cfg(unix)]
    #[test]
    fn poll_job_process_tracks_lingering_grandchild_until_real_os_exit() {
        let workspace = std::env::temp_dir();
        // Keep the grandchild alive until the test has observed the leader's
        // exit. A fixed sleep can elapse before the test thread runs again.
        let hold = workspace.join(format!("nimi-lingering-child-{}", std::process::id()));
        std::fs::File::create_new(&hold).expect("create grandchild gate");
        let job = spawn_job_process(HarnessJobProcessRequest {
            executable: "/bin/sh".to_string(),
            args: vec![
                "-c".to_string(),
                r#"(i=0; while [ -f "$1" ] && [ "$i" -lt 500 ]; do /bin/sleep 0.02; i=$((i+1)); done) & exit 0"#.to_string(),
                "watch-gate".to_string(),
                hold.to_string_lossy().into_owned(),
            ],
            working_directory: workspace.to_string_lossy().into_owned(),
            env: BTreeMap::new(),
            timeout_ms: 10_000,
            max_output_bytes: 4_096,
        })
        .expect("spawn job with lingering grandchild");

        let mut saw_exited_leader_with_live_grandchild = false;
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            let status = poll_job_process(&job).expect("poll job");
            if status.exited && status.active_processes_remaining > 0 {
                saw_exited_leader_with_live_grandchild = true;
                break;
            }
            if status.exited && status.active_processes_remaining == 0 {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        std::fs::remove_file(hold).expect("release grandchild");
        assert!(
            saw_exited_leader_with_live_grandchild,
            "expected leader to exit while grandchild remained active in OS process group"
        );

        let mut drained = false;
        let drain_deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < drain_deadline {
            let status = poll_job_process(&job).expect("poll lingering grandchild");
            if status.active_processes_remaining == 0 {
                assert!(status.exited);
                assert_eq!(status.exit_code, Some(0));
                drained = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        assert!(
            drained,
            "expected poll_job_process to observe active_processes_remaining == 0 once grandchild exits"
        );
    }

    #[cfg(unix)]
    #[test]
    fn bounded_output_cap_preserves_tail_without_blocking_child() {
        let workspace = std::env::temp_dir();
        // 1) Non-streaming wait_job_process keeps unread memory bounded to 256 bytes,
        //    sets stdout_truncated=true, and preserves the trailing completion marker.
        let job = spawn_job_process(HarnessJobProcessRequest {
            executable: "/bin/sh".to_string(),
            args: vec![
                "-c".to_string(),
                "i=0; while [ $i -lt 400 ]; do printf '0123456789abcdef0123456789abcdef'; i=$((i+1)); done; printf 'END_MARKER'" // pragma: allowlist secret
                    .to_string(),
            ],
            working_directory: workspace.to_string_lossy().into_owned(),
            env: BTreeMap::new(),
            timeout_ms: 10_000,
            max_output_bytes: 256,
        })
        .expect("spawn bounded job");

        let result = wait_job_process(&job, 10_000).expect("wait bounded job");
        assert_eq!(result.exit_code, Some(0));
        assert_eq!(result.stdout.len(), 256);
        assert!(result.stdout_truncated);
        assert!(
            String::from_utf8_lossy(&result.stdout).ends_with("END_MARKER"),
            "expected tail-preserving cap to retain END_MARKER"
        );

        // 2) Streaming reader drains continuously past max_output_bytes and receives
        //    the final marker cleanly without losing the tail.
        let stream_job = spawn_job_process(HarnessJobProcessRequest {
            executable: "/bin/sh".to_string(),
            args: vec![
                "-c".to_string(),
                "i=0; while [ $i -lt 400 ]; do printf '0123456789abcdef0123456789abcdef'; i=$((i+1)); done; printf 'STREAM_END_MARKER'" // pragma: allowlist secret
                    .to_string(),
            ],
            working_directory: workspace.to_string_lossy().into_owned(),
            env: BTreeMap::new(),
            timeout_ms: 10_000,
            max_output_bytes: 4_096,
        })
        .expect("spawn streaming long job");

        let mut collected = Vec::new();
        loop {
            let batch = read_job_output(&stream_job, 200);
            for chunk in batch.chunks {
                if chunk.stream == HarnessJobOutputStream::Stdout {
                    collected.extend_from_slice(&chunk.bytes);
                }
            }
            if batch.eof {
                break;
            }
        }
        let stream_result = wait_job_process(&stream_job, 10_000).expect("wait streaming long job");
        collected.extend_from_slice(&stream_result.stdout);
        assert_eq!(stream_result.exit_code, Some(0));
        assert!(
            collected.len() > 4_096,
            "expected streaming consumer to receive more than queue cap (got {} bytes)",
            collected.len()
        );
        assert!(
            String::from_utf8_lossy(&collected).ends_with("STREAM_END_MARKER"),
            "expected streaming output to preserve final STREAM_END_MARKER"
        );
    }

    #[cfg(unix)]
    #[test]
    fn abandoned_reader_latches_backpressure_timeout_and_preserves_tail() {
        let workspace = std::env::temp_dir();
        // Emit ~512 KiB into a 4 KiB buffer, read ONLY the first batch, then stop reading.
        // Backpressure must time out at most ONCE (~2s) instead of waiting 2s per 8 KiB chunk,
        // completing well before timeout while preserving the trailing completion marker.
        let started = Instant::now();
        let job = spawn_job_process(HarnessJobProcessRequest {
            executable: "/bin/sh".to_string(),
            args: vec![
                "-c".to_string(),
                "i=0; while [ $i -lt 16000 ]; do printf '0123456789abcdef0123456789abcdef'; i=$((i+1)); done; printf 'ABANDONED_READER_TAIL'" // pragma: allowlist secret
                    .to_string(),
            ],
            working_directory: workspace.to_string_lossy().into_owned(),
            env: BTreeMap::new(),
            timeout_ms: 8_000,
            max_output_bytes: 4_096,
        })
        .expect("spawn job for abandoned reader test");

        // Attach reader with a single batch, then stop consuming.
        let first = read_job_output(&job, 1_000);
        assert!(!first.chunks.is_empty(), "expected initial batch");

        let result = wait_job_process(&job, 8_000).expect("wait job after abandoned reader");
        let elapsed = started.elapsed();
        assert_eq!(result.exit_code, Some(0));
        assert!(!result.timed_out, "abandoned reader must not cause command timeout");
        assert!(
            elapsed < Duration::from_secs(5),
            "expected single backpressure latch (<5s), took {:?}",
            elapsed
        );
        assert!(result.stdout_truncated);
        assert!(
            String::from_utf8_lossy(&result.stdout).ends_with("ABANDONED_READER_TAIL"),
            "expected tail-preserving eviction to keep ABANDONED_READER_TAIL"
        );
    }

    #[cfg(unix)]
    #[test]
    fn hardlink_read_list_and_break_on_write_preserves_external_target_and_rejects_escaping_symlink()
    {
        use std::os::unix::fs::{MetadataExt, PermissionsExt};

        let base = std::env::temp_dir().join(format!(
            "nimi-harness-hardlink-bow-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let workspace = base.join("ws");
        let store = base.join("pnpm-store");
        let snap_root = base.join("snapshots");
        std::fs::create_dir_all(&workspace).unwrap();
        std::fs::create_dir_all(&store).unwrap();
        std::fs::create_dir_all(&snap_root).unwrap();

        let store_file = store.join("pkg-index.js");
        std::fs::write(&store_file, b"export const v = 1;\n").unwrap();
        // Simulate read-only pnpm store file (0o444) hardlinked into workspace!
        std::fs::set_permissions(&store_file, std::fs::Permissions::from_mode(0o444)).unwrap();
        let ws_hardlink = workspace.join("linked.js");
        std::fs::hard_link(&store_file, &ws_hardlink).unwrap();

        // 1. Listing & verifying & reading hardlink inside workspace MUST succeed.
        let listed = list_workspace_directory(&workspace, ".").unwrap();
        assert!(listed.iter().any(|(name, is_dir, ..)| name == "linked.js" && !is_dir));
        let verified = verify_workspace_path(&workspace, "linked.js", false).unwrap();
        assert_eq!(verified.n_number_of_links, 2);
        let read = secure_read_file(&workspace, "linked.js", 4096).unwrap();
        assert_eq!(read.content, b"export const v = 1;\n");
        assert_eq!(read.n_number_of_links, 2);

        // 2. Precondition mismatch MUST fail closed without breaking link or writing snapshot.
        let snap_file = snap_root.join("before.bak");
        let mismatch = secure_write_file(HarnessSecureWriteRequest {
            workspace_root: workspace.to_string_lossy().into_owned(),
            relative_path: "linked.js".to_string(),
            content: b"export const v = 999;\n".to_vec(),
            precondition_sha256: Some("0000".to_string()),
            allow_create: false,
            must_not_exist: false,
            snapshot_path: Some(snap_file.to_string_lossy().into_owned()),
            snapshot_root: Some(snap_root.to_string_lossy().into_owned()),
        })
        .unwrap_err();
        assert_eq!(mismatch.reason_code(), "precondition-failed");
        assert!(!snap_file.exists());

        // 3. Valid write performs break-on-write: replaces workspace entry with new nlink==1 inode
        //    while leaving the external pnpm-store hardlink COMPLETELY UNTOUCHED!
        let old_ino = std::fs::symlink_metadata(&ws_hardlink).unwrap().ino();
        let written = secure_write_file(HarnessSecureWriteRequest {
            workspace_root: workspace.to_string_lossy().into_owned(),
            relative_path: "linked.js".to_string(),
            content: b"export const v = 2;\n".to_vec(),
            precondition_sha256: Some(read.sha256.clone()),
            allow_create: false,
            must_not_exist: false,
            snapshot_path: Some(snap_file.to_string_lossy().into_owned()),
            snapshot_root: Some(snap_root.to_string_lossy().into_owned()),
        })
        .unwrap();
        assert!(!written.created);
        assert!(written.snapshot_written);
        assert_eq!(std::fs::read(&snap_file).unwrap(), b"export const v = 1;\n");

        // External hardlink target MUST be untouched and now nlink == 1!
        assert_eq!(std::fs::read(&store_file).unwrap(), b"export const v = 1;\n");
        assert_eq!(std::fs::symlink_metadata(&store_file).unwrap().nlink(), 1);

        // Workspace file MUST have new content, new inode, and nlink == 1!
        let post_meta = std::fs::symlink_metadata(&ws_hardlink).unwrap();
        assert_eq!(post_meta.nlink(), 1);
        assert_ne!(post_meta.ino(), old_ino);
        let read_after = secure_read_file(&workspace, "linked.js", 4096).unwrap();
        assert_eq!(read_after.content, b"export const v = 2;\n");
        assert_eq!(read_after.n_number_of_links, 1);

        // 4. Symlink escaping workspace MUST STILL be rejected!
        let escaping_symlink = workspace.join("escape-link.js");
        std::os::unix::fs::symlink(&store_file, &escaping_symlink).unwrap();
        let sym_read = secure_read_file(&workspace, "escape-link.js", 4096).unwrap_err();
        assert_eq!(sym_read.reason_code(), "reparse-point-rejected");
        let sym_write = secure_write_file(HarnessSecureWriteRequest {
            workspace_root: workspace.to_string_lossy().into_owned(),
            relative_path: "escape-link.js".to_string(),
            content: b"pwned".to_vec(),
            precondition_sha256: None,
            allow_create: true,
            must_not_exist: false,
            snapshot_path: None,
            snapshot_root: None,
        })
        .unwrap_err();
        assert_eq!(sym_write.reason_code(), "reparse-point-rejected");

        let _ = std::fs::set_permissions(&store_file, std::fs::Permissions::from_mode(0o644));
        let _ = std::fs::remove_dir_all(&base);
    }
}
