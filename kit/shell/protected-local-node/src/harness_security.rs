use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};

use base64::Engine;
use napi_derive::napi;
use nimi_shell_protected_local::harness_security::{
    kill_job_process, list_workspace_directory, poll_job_process, read_job_output, run_job_process,
    secure_delete_file, secure_read_range, secure_write_file, spawn_job_process,
    verify_workspace_path, wait_job_process, HarnessJobProcessRequest, HarnessJobProcessResult,
    HarnessRunningJob, HarnessSecureDeleteRequest, HarnessSecureWriteRequest, HarnessSecurityError,
};
use serde_json::{json, Value as JsonValue};
use tokio::sync::Mutex;

use super::{
    NativeHarnessJobKillInput, NativeHarnessJobPollInput, NativeHarnessJobProcessInput,
    NativeHarnessJobReadOutputInput, NativeHarnessJobWaitInput, NativeHarnessSecureDeleteInput,
    NativeHarnessSecureReadInput, NativeHarnessSecureWriteInput, NativeHarnessVerifyPathInput,
    NativeJsonOutcome,
};

const MAX_ACTIVE_HARNESS_JOBS: usize = 32;
static HARNESS_JOBS: OnceLock<Mutex<HashMap<String, Arc<HarnessRunningJob>>>> = OnceLock::new();
static HARNESS_JOB_COUNTER: AtomicU64 = AtomicU64::new(1);

fn harness_jobs() -> &'static Mutex<HashMap<String, Arc<HarnessRunningJob>>> {
    HARNESS_JOBS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn security_error_outcome(error: HarnessSecurityError) -> NativeJsonOutcome {
    NativeJsonOutcome {
        status: "error".to_string(),
        value: None,
        reason_code: Some(error.reason_code().to_string()),
        runtime_reason_code: None,
        retryable: Some(false),
        reason_metadata: Some(json!({ "detail": error.detail() })),
        diagnostic: None,
    }
}

fn parse_env_map(env: Option<JsonValue>) -> Result<BTreeMap<String, String>, HarnessSecurityError> {
    let mut out = BTreeMap::new();
    let Some(value) = env else {
        return Ok(out);
    };
    let Some(map) = value.as_object() else {
        return Err(HarnessSecurityError::new(
            "invalid-env",
            "env must be a flat string-to-string object",
        ));
    };
    for (k, v) in map {
        let Some(s) = v.as_str() else {
            return Err(HarnessSecurityError::new(
                "invalid-env",
                format!("env value for '{k}' must be a string"),
            ));
        };
        out.insert(k.clone(), s.to_string());
    }
    Ok(out)
}

fn project_job_result(result: HarnessJobProcessResult) -> JsonValue {
    let b64 = base64::engine::general_purpose::STANDARD;
    json!({
        "pid": result.pid,
        "exitCode": result.exit_code,
        "timedOut": result.timed_out,
        "killed": result.killed,
        "stdoutBase64": b64.encode(&result.stdout),
        "stderrBase64": b64.encode(&result.stderr),
        "stdoutUtf8": String::from_utf8_lossy(&result.stdout),
        "stderrUtf8": String::from_utf8_lossy(&result.stderr),
        "stdoutTruncated": result.stdout_truncated,
        "stderrTruncated": result.stderr_truncated,
        "activeProcessesRemaining": result.active_processes_remaining,
    })
}

#[napi(js_name = "harnessRunJobProcess")]
pub async fn harness_run_job_process(input: NativeHarnessJobProcessInput) -> NativeJsonOutcome {
    let env = match parse_env_map(input.env) {
        Ok(env) => env,
        Err(err) => return security_error_outcome(err),
    };
    let request = HarnessJobProcessRequest {
        executable: input.executable,
        args: input.args,
        working_directory: input.working_directory,
        env,
        timeout_ms: u64::from(input.timeout_ms.unwrap_or(60_000)),
        max_output_bytes: input.max_output_bytes.unwrap_or(4 * 1024 * 1024) as usize,
    };
    match tokio::task::spawn_blocking(move || run_job_process(request)).await {
        Ok(Ok(result)) => NativeJsonOutcome::success(project_job_result(result)),
        Ok(Err(err)) => security_error_outcome(err),
        Err(_) => NativeJsonOutcome::host_reason("host-internal-error", false),
    }
}

#[napi(js_name = "harnessSpawnJobProcess")]
pub async fn harness_spawn_job_process(input: NativeHarnessJobProcessInput) -> NativeJsonOutcome {
    let env = match parse_env_map(input.env) {
        Ok(env) => env,
        Err(err) => return security_error_outcome(err),
    };
    {
        let registry = harness_jobs().lock().await;
        if registry.len() >= MAX_ACTIVE_HARNESS_JOBS {
            return NativeJsonOutcome::host_reason("resource-exhausted", false);
        }
    }
    let request = HarnessJobProcessRequest {
        executable: input.executable,
        args: input.args,
        working_directory: input.working_directory,
        env,
        timeout_ms: u64::from(input.timeout_ms.unwrap_or(60_000)),
        max_output_bytes: input.max_output_bytes.unwrap_or(4 * 1024 * 1024) as usize,
    };
    let spawned = match tokio::task::spawn_blocking(move || spawn_job_process(request)).await {
        Ok(Ok(job)) => Arc::new(job),
        Ok(Err(err)) => return security_error_outcome(err),
        Err(_) => return NativeJsonOutcome::host_reason("host-internal-error", false),
    };
    let pid = spawned.pid();
    let job_id = format!(
        "harness-job-{}",
        HARNESS_JOB_COUNTER.fetch_add(1, Ordering::Relaxed)
    );
    harness_jobs().lock().await.insert(job_id.clone(), spawned);
    NativeJsonOutcome::success(json!({ "jobId": job_id, "pid": pid }))
}

#[napi(js_name = "harnessWaitJobProcess")]
pub async fn harness_wait_job_process(input: NativeHarnessJobWaitInput) -> NativeJsonOutcome {
    let job = harness_jobs().lock().await.get(&input.job_id).cloned();
    let Some(job) = job else {
        return NativeJsonOutcome::host_reason("not-found", false);
    };
    let timeout_ms = u64::from(input.timeout_ms.unwrap_or(60_000));
    let job_for_wait = Arc::clone(&job);
    let outcome =
        tokio::task::spawn_blocking(move || wait_job_process(&job_for_wait, timeout_ms)).await;
    match outcome {
        Ok(Ok(result)) => {
            if result.active_processes_remaining == 0 {
                let mut registry = harness_jobs().lock().await;
                if registry
                    .get(&input.job_id)
                    .is_some_and(|existing| Arc::ptr_eq(existing, &job))
                {
                    registry.remove(&input.job_id);
                }
            }
            NativeJsonOutcome::success(project_job_result(result))
        }
        Ok(Err(err)) => security_error_outcome(err),
        Err(_) => NativeJsonOutcome::host_reason("host-internal-error", false),
    }
}

#[napi(js_name = "harnessKillJobProcess")]
pub async fn harness_kill_job_process(input: NativeHarnessJobKillInput) -> NativeJsonOutcome {
    let job = harness_jobs().lock().await.get(&input.job_id).cloned();
    let Some(job) = job else {
        return NativeJsonOutcome::host_reason("not-found", false);
    };
    let job_for_kill = Arc::clone(&job);
    match tokio::task::spawn_blocking(move || kill_job_process(&job_for_kill)).await {
        Ok(Ok(remaining)) => NativeJsonOutcome::success(json!({
            "killed": true,
            "activeProcessesRemaining": remaining,
        })),
        Ok(Err(err)) => security_error_outcome(err),
        Err(_) => NativeJsonOutcome::host_reason("host-internal-error", false),
    }
}

#[napi(js_name = "harnessReadJobOutput")]
pub async fn harness_read_job_output(
    input: NativeHarnessJobReadOutputInput,
) -> NativeJsonOutcome {
    let job = harness_jobs().lock().await.get(&input.job_id).cloned();
    let Some(job) = job else {
        return NativeJsonOutcome::host_reason("not-found", false);
    };
    let timeout_ms = u64::from(input.timeout_ms.unwrap_or(250));
    match tokio::task::spawn_blocking(move || read_job_output(&job, timeout_ms)).await {
        Ok(read) => {
            let b64 = base64::engine::general_purpose::STANDARD;
            let chunks = read
                .chunks
                .into_iter()
                .map(|chunk| {
                    json!({
                        "stream": chunk.stream.as_str(),
                        "dataBase64": b64.encode(&chunk.bytes),
                    })
                })
                .collect::<Vec<_>>();
            NativeJsonOutcome::success(json!({
                "chunks": chunks,
                "stdoutTruncated": read.stdout_truncated,
                "stderrTruncated": read.stderr_truncated,
                "eof": read.eof,
            }))
        }
        Err(_) => NativeJsonOutcome::host_reason("host-internal-error", false),
    }
}

#[napi(js_name = "harnessPollJobProcess")]
pub async fn harness_poll_job_process(input: NativeHarnessJobPollInput) -> NativeJsonOutcome {
    let job = harness_jobs().lock().await.get(&input.job_id).cloned();
    let Some(job) = job else {
        return NativeJsonOutcome::host_reason("not-found", false);
    };
    let release_if_exited = input.release_if_exited.unwrap_or(false);
    let job_for_poll = Arc::clone(&job);
    match tokio::task::spawn_blocking(move || poll_job_process(&job_for_poll)).await {
        Ok(Ok(status)) => {
            if status.active_processes_remaining == 0
                && (job.is_wait_completed() || release_if_exited)
            {
                let mut registry = harness_jobs().lock().await;
                if registry
                    .get(&input.job_id)
                    .is_some_and(|existing| Arc::ptr_eq(existing, &job))
                {
                    registry.remove(&input.job_id);
                }
            }
            NativeJsonOutcome::success(json!({
                "pid": status.pid,
                "activeProcessesRemaining": status.active_processes_remaining,
                "exited": status.exited,
                "exitCode": status.exit_code,
                "killed": status.killed,
            }))
        }
        Ok(Err(err)) => security_error_outcome(err),
        Err(_) => NativeJsonOutcome::host_reason("host-internal-error", false),
    }
}

#[napi(js_name = "harnessVerifyWorkspacePath")]
pub async fn harness_verify_workspace_path(
    input: NativeHarnessVerifyPathInput,
) -> NativeJsonOutcome {
    let root = PathBuf::from(input.workspace_root);
    let rel = input.relative_path;
    let expect_dir = input.expect_directory.unwrap_or(false);
    match tokio::task::spawn_blocking(move || verify_workspace_path(&root, &rel, expect_dir)).await
    {
        Ok(Ok(verified)) => NativeJsonOutcome::success(json!({
            "canonicalWorkspaceRoot": verified.canonical_workspace_root,
            "finalPath": verified.final_path,
            "relativePath": verified.relative_path,
            "isDirectory": verified.is_directory,
            "sizeBytes": verified.size_bytes,
            "objectId": verified.object_id,
            "nNumberOfLinks": verified.n_number_of_links,
        })),
        Ok(Err(err)) => security_error_outcome(err),
        Err(_) => NativeJsonOutcome::host_reason("host-internal-error", false),
    }
}

#[napi(js_name = "harnessListWorkspaceDirectory")]
pub async fn harness_list_workspace_directory(
    input: NativeHarnessVerifyPathInput,
) -> NativeJsonOutcome {
    match tokio::task::spawn_blocking(move || {
        list_workspace_directory(&PathBuf::from(input.workspace_root), &input.relative_path)
    })
    .await
    {
        Ok(Ok(entries)) => NativeJsonOutcome::success(json!(entries
            .into_iter()
            .map(|(name, directory, size, mtime)| json!({"name":name,"directory":directory,"size":size,"mtimeMs":mtime}))
            .collect::<Vec<_>>())),
        Ok(Err(err)) => security_error_outcome(err),
        Err(_) => NativeJsonOutcome::host_reason("host-internal-error", false),
    }
}

#[napi(js_name = "harnessSecureReadFile")]
pub async fn harness_secure_read_file(input: NativeHarnessSecureReadInput) -> NativeJsonOutcome {
    let root = PathBuf::from(input.workspace_root);
    let rel = input.relative_path;
    let max_bytes = input.max_bytes.unwrap_or(16 * 1024 * 1024) as usize;
    match tokio::task::spawn_blocking(move || {
        secure_read_range(&root, &rel, max_bytes, input.offset.map(|o| o as u64))
    })
    .await
    {
        Ok(Ok(result)) => NativeJsonOutcome::success(json!({
            "finalPath": result.final_path,
            "contentBase64": base64::engine::general_purpose::STANDARD.encode(&result.content),
            "sha256": result.sha256,
            "sizeBytes": result.size_bytes,
            "objectId": result.object_id,
            "nNumberOfLinks": result.n_number_of_links,
        })),
        Ok(Err(err)) => security_error_outcome(err),
        Err(_) => NativeJsonOutcome::host_reason("host-internal-error", false),
    }
}

#[napi(js_name = "harnessSecureWriteFile")]
pub async fn harness_secure_write_file(input: NativeHarnessSecureWriteInput) -> NativeJsonOutcome {
    let request = HarnessSecureWriteRequest {
        workspace_root: input.workspace_root,
        relative_path: input.relative_path,
        content: input.content.to_vec(),
        precondition_sha256: input.precondition_sha256,
        allow_create: input.allow_create.unwrap_or(false),
        must_not_exist: input.must_not_exist.unwrap_or(false),
        snapshot_path: input.snapshot_path,
        snapshot_root: input.snapshot_root,
    };
    match tokio::task::spawn_blocking(move || secure_write_file(request)).await {
        Ok(Ok(result)) => NativeJsonOutcome::success(json!({
            "finalPath": result.final_path,
            "sha256": result.sha256,
            "previousSha256": result.previous_sha256,
            "bytesWritten": result.bytes_written,
            "created": result.created,
            "snapshotWritten": result.snapshot_written,
        })),
        Ok(Err(err)) => security_error_outcome(err),
        Err(_) => NativeJsonOutcome::host_reason("host-internal-error", false),
    }
}

#[napi(js_name = "harnessSecureDeleteFile")]
pub async fn harness_secure_delete_file(
    input: NativeHarnessSecureDeleteInput,
) -> NativeJsonOutcome {
    let request = HarnessSecureDeleteRequest {
        workspace_root: input.workspace_root,
        relative_path: input.relative_path,
        precondition_sha256: input.precondition_sha256,
        snapshot_path: input.snapshot_path,
        snapshot_root: input.snapshot_root,
    };
    match tokio::task::spawn_blocking(move || secure_delete_file(request)).await {
        Ok(Ok(result)) => NativeJsonOutcome::success(json!({
            "finalPath": result.final_path,
            "previousSha256": result.previous_sha256,
            "snapshotWritten": result.snapshot_written,
        })),
        Ok(Err(err)) => security_error_outcome(err),
        Err(_) => NativeJsonOutcome::host_reason("host-internal-error", false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use std::time::{Duration, Instant};

    #[tokio::test]
    async fn missing_job_id_fails_closed_with_not_found_never_zero_remaining() {
        let missing_id = "harness-job-nonexistent-fail-closed".to_string();

        let kill_res = harness_kill_job_process(NativeHarnessJobKillInput {
            job_id: missing_id.clone(),
        })
        .await;
        assert_eq!(kill_res.status, "error");
        assert_eq!(kill_res.reason_code.as_deref(), Some("not-found"));
        assert!(kill_res.value.is_none());

        let poll_res = harness_poll_job_process(NativeHarnessJobPollInput {
            job_id: missing_id.clone(),
            release_if_exited: Some(true),
        })
        .await;
        assert_eq!(poll_res.status, "error");
        assert_eq!(poll_res.reason_code.as_deref(), Some("not-found"));

        let read_res = harness_read_job_output(NativeHarnessJobReadOutputInput {
            job_id: missing_id.clone(),
            timeout_ms: Some(10),
        })
        .await;
        assert_eq!(read_res.status, "error");
        assert_eq!(read_res.reason_code.as_deref(), Some("not-found"));

        let wait_res = harness_wait_job_process(NativeHarnessJobWaitInput {
            job_id: missing_id,
            timeout_ms: Some(10),
        })
        .await;
        assert_eq!(wait_res.status, "error");
        assert_eq!(wait_res.reason_code.as_deref(), Some("not-found"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn registry_retains_live_job_while_processes_remain_and_removes_only_at_zero() {
        let workspace = std::env::temp_dir().to_string_lossy().into_owned();
        let spawned = harness_spawn_job_process(NativeHarnessJobProcessInput {
            executable: "/bin/sh".to_string(),
            args: vec!["-c".to_string(), "/bin/sleep 0.5 & exit 0".to_string()],
            working_directory: workspace,
            env: None,
            timeout_ms: Some(10_000),
            max_output_bytes: Some(4096),
        })
        .await;
        assert_eq!(spawned.status, "ok");
        let job_id = spawned
            .value
            .as_ref()
            .and_then(|v| v.get("jobId"))
            .and_then(|v| v.as_str())
            .expect("jobId")
            .to_string();

        let mut saw_retained_with_active_grandchild = false;
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            let polled = harness_poll_job_process(NativeHarnessJobPollInput {
                job_id: job_id.clone(),
                release_if_exited: Some(true),
            })
            .await;
            assert_eq!(polled.status, "ok");
            let val = polled.value.expect("poll value");
            let exited = val["exited"].as_bool().unwrap_or(false);
            let remaining = val["activeProcessesRemaining"].as_u64().unwrap_or(0);
            if exited && remaining > 0 {
                assert!(
                    harness_jobs().lock().await.contains_key(&job_id),
                    "job_id MUST remain in harness_jobs while activeProcessesRemaining > 0"
                );
                saw_retained_with_active_grandchild = true;
                break;
            }
            if exited && remaining == 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert!(
            saw_retained_with_active_grandchild,
            "expected to observe exited leader with live grandchild retained in harness_jobs"
        );

        let mut drained = false;
        let drain_deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < drain_deadline {
            let polled = harness_poll_job_process(NativeHarnessJobPollInput {
                job_id: job_id.clone(),
                release_if_exited: Some(true),
            })
            .await;
            assert_eq!(polled.status, "ok");
            let val = polled.value.expect("poll value");
            if val["activeProcessesRemaining"].as_u64() == Some(0) {
                drained = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert!(drained, "expected OS poll to confirm 0 active processes");
        assert!(
            !harness_jobs().lock().await.contains_key(&job_id),
            "job_id must be removed from harness_jobs once OS confirms 0 active processes"
        );

        // Subsequent kill/poll on removed job_id must fail closed with not-found.
        let post_kill = harness_kill_job_process(NativeHarnessJobKillInput {
            job_id: job_id.clone(),
        })
        .await;
        assert_eq!(post_kill.status, "error");
        assert_eq!(post_kill.reason_code.as_deref(), Some("not-found"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn kill_job_process_never_removes_record_before_poll_confirms_zero() {
        let workspace = std::env::temp_dir().to_string_lossy().into_owned();
        let spawned = harness_spawn_job_process(NativeHarnessJobProcessInput {
            executable: "/bin/sh".to_string(),
            args: vec!["-c".to_string(), "/bin/sleep 5 & exit 0".to_string()],
            working_directory: workspace,
            env: None,
            timeout_ms: Some(10_000),
            max_output_bytes: Some(4096),
        })
        .await;
        assert_eq!(spawned.status, "ok");
        let job_id = spawned
            .value
            .as_ref()
            .and_then(|v| v.get("jobId"))
            .and_then(|v| v.as_str())
            .expect("jobId")
            .to_string();

        // Wait until the leader exits while the grandchild stays alive.
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            let polled = harness_poll_job_process(NativeHarnessJobPollInput {
                job_id: job_id.clone(),
                release_if_exited: Some(false),
            })
            .await;
            assert_eq!(polled.status, "ok");
            let val = polled.value.expect("poll value");
            if val["exited"].as_bool() == Some(true)
                && val["activeProcessesRemaining"].as_u64().unwrap_or(0) > 0
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }

        // Simulate an in-flight onAbort killJobProcess finishing with remaining == 0:
        // harness_kill_job_process MUST NOT remove job_id so the freeze poller can
        // observe activeProcessesRemaining == 0 instead of hitting not-found.
        let killed = harness_kill_job_process(NativeHarnessJobKillInput {
            job_id: job_id.clone(),
        })
        .await;
        assert_eq!(killed.status, "ok");
        assert_eq!(
            killed.value.as_ref().and_then(|v| v["activeProcessesRemaining"].as_u64()),
            Some(0)
        );
        assert!(
            harness_jobs().lock().await.contains_key(&job_id),
            "harness_kill_job_process must retain job_id for explicit wait/poll reaping"
        );

        let polled = harness_poll_job_process(NativeHarnessJobPollInput {
            job_id: job_id.clone(),
            release_if_exited: Some(true),
        })
        .await;
        assert_eq!(polled.status, "ok");
        assert_eq!(
            polled.value.as_ref().and_then(|v| v["activeProcessesRemaining"].as_u64()),
            Some(0)
        );
        assert!(
            !harness_jobs().lock().await.contains_key(&job_id),
            "harness_poll_job_process must remove job_id once OS confirms 0 active processes"
        );

        let post_poll = harness_poll_job_process(NativeHarnessJobPollInput {
            job_id,
            release_if_exited: Some(true),
        })
        .await;
        assert_eq!(post_poll.status, "error");
        assert_eq!(post_poll.reason_code.as_deref(), Some("not-found"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn streaming_read_job_output_delivers_chunks_before_command_exit() {
        let workspace = std::env::temp_dir().to_string_lossy().into_owned();
        let spawned = harness_spawn_job_process(NativeHarnessJobProcessInput {
            executable: "/bin/sh".to_string(),
            args: vec![
                "-c".to_string(),
                "echo NAPI_STREAM_EARLY; /bin/sleep 0.8; echo NAPI_STREAM_LATE".to_string(),
            ],
            working_directory: workspace,
            env: None,
            timeout_ms: Some(10_000),
            max_output_bytes: Some(65_536),
        })
        .await;
        assert_eq!(spawned.status, "ok");
        let job_id = spawned
            .value
            .as_ref()
            .and_then(|v| v.get("jobId"))
            .and_then(|v| v.as_str())
            .expect("jobId")
            .to_string();

        let b64 = base64::engine::general_purpose::STANDARD;
        let mut received = String::new();
        let mut saw_early_while_running = false;
        let deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < deadline {
            let batch = harness_read_job_output(NativeHarnessJobReadOutputInput {
                job_id: job_id.clone(),
                timeout_ms: Some(200),
            })
            .await;
            assert_eq!(batch.status, "ok");
            let val = batch.value.expect("read value");
            if let Some(chunks) = val["chunks"].as_array() {
                for chunk in chunks {
                    if let Some(raw_b64) = chunk["dataBase64"].as_str() {
                        let bytes = b64.decode(raw_b64).expect("decode base64");
                        received.push_str(&String::from_utf8_lossy(&bytes));
                    }
                }
            }
            if received.contains("NAPI_STREAM_EARLY") {
                let status = harness_poll_job_process(NativeHarnessJobPollInput {
                    job_id: job_id.clone(),
                    release_if_exited: Some(false),
                })
                .await;
                assert_eq!(status.status, "ok");
                let status_val = status.value.expect("status");
                assert_eq!(status_val["exited"].as_bool(), Some(false));
                assert!(status_val["activeProcessesRemaining"].as_u64().unwrap_or(0) >= 1);
                saw_early_while_running = true;
                break;
            }
            if val["eof"].as_bool() == Some(true) {
                break;
            }
        }
        assert!(
            saw_early_while_running,
            "expected NAPI_STREAM_EARLY to arrive while process was still running"
        );

        let waited = harness_wait_job_process(NativeHarnessJobWaitInput {
            job_id: job_id.clone(),
            timeout_ms: Some(10_000),
        })
        .await;
        assert_eq!(waited.status, "ok");
        let waited_val = waited.value.expect("wait value");
        assert_eq!(waited_val["exitCode"].as_i64(), Some(0));
        assert_eq!(waited_val["activeProcessesRemaining"].as_u64(), Some(0));
        received.push_str(waited_val["stdoutUtf8"].as_str().unwrap_or(""));
        assert!(received.contains("NAPI_STREAM_LATE"));
        assert!(!harness_jobs().lock().await.contains_key(&job_id));
    }
}
