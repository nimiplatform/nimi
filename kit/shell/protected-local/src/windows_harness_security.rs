use std::collections::BTreeMap;
use std::ffi::{c_void, OsStr};
use std::mem::{size_of, zeroed};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{
    CloseHandle, GetLastError, SetHandleInformation, ERROR_ACCESS_DENIED, ERROR_ALREADY_EXISTS,
    ERROR_FILE_EXISTS, ERROR_FILE_NOT_FOUND, ERROR_INVALID_FUNCTION, ERROR_INVALID_PARAMETER,
    ERROR_NOT_SUPPORTED, ERROR_PATH_NOT_FOUND, GENERIC_READ, GENERIC_WRITE, HANDLE,
    HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE, WAIT_OBJECT_0, WAIT_TIMEOUT,
};
use windows_sys::Win32::Globalization::{CompareStringOrdinal, CSTR_EQUAL};
use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, FileDispositionInfo, FileDispositionInfoEx, FileRenameInfoEx, FlushFileBuffers,
    GetFileInformationByHandle, GetFinalPathNameByHandleW, ReadFile, SetEndOfFile,
    SetFileInformationByHandle, SetFilePointerEx, WriteFile, BY_HANDLE_FILE_INFORMATION,
    CREATE_NEW, DELETE, FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_NORMAL,
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_BEGIN, FILE_DISPOSITION_INFO, FILE_DISPOSITION_INFO_EX,
    FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_LIST_DIRECTORY,
    FILE_NAME_NORMALIZED, FILE_RENAME_INFO, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
    OPEN_EXISTING, VOLUME_NAME_DOS,
};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectBasicAccountingInformation,
    JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject,
    TerminateJobObject, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};
use windows_sys::Win32::System::Pipes::CreatePipe;
use windows_sys::Win32::System::Threading::{
    CreateProcessW, DeleteProcThreadAttributeList, GetExitCodeProcess,
    InitializeProcThreadAttributeList, ResumeThread, TerminateProcess, UpdateProcThreadAttribute,
    WaitForSingleObject, CREATE_NO_WINDOW, CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT,
    EXTENDED_STARTUPINFO_PRESENT, LPPROC_THREAD_ATTRIBUTE_LIST, PROCESS_INFORMATION,
    PROC_THREAD_ATTRIBUTE_HANDLE_LIST, STARTF_USESTDHANDLES, STARTUPINFOEXW,
};

use crate::harness_security::{
    is_sensitive_relative_path, sha256_hex, validate_relative_workspace_path, validate_workspace_root,
    HarnessJobOutputBuffer, HarnessJobOutputRead, HarnessJobOutputStream,
    HarnessJobProcessRequest, HarnessJobProcessResult, HarnessJobProcessStatus,
    HarnessSecureDeleteRequest, HarnessSecureDeleteResult, HarnessSecureReadResult,
    HarnessSecureWriteRequest, HarnessSecureWriteResult, HarnessSecurityError,
    HarnessVerifiedPath,
};

const JOB_EXIT_POLL_TIMEOUT_MS: u64 = 5_000;
const FILE_RENAME_FLAG_POSIX_SEMANTICS: u32 = 0x0000_0002;
const FILE_RENAME_FLAG_IGNORE_READONLY_ATTRIBUTE: u32 = 0x0000_0040;
const FILE_DISPOSITION_FLAG_DELETE: u32 = 0x0000_0001;
const FILE_DISPOSITION_FLAG_POSIX_SEMANTICS: u32 = 0x0000_0002;
const FILE_DISPOSITION_FLAG_IGNORE_READONLY_ATTRIBUTE: u32 = 0x0000_0010;
static BREAK_ON_WRITE_COUNTER: AtomicU64 = AtomicU64::new(1);

fn mark_handle_for_delete(raw: HANDLE) {
    let disp = FILE_DISPOSITION_INFO { DeleteFile: true };
    unsafe {
        let _ = SetFileInformationByHandle(
            raw,
            FileDispositionInfo,
            (&disp as *const FILE_DISPOSITION_INFO).cast(),
            size_of::<FILE_DISPOSITION_INFO>() as u32,
        );
    }
}

fn mark_handle_for_posix_delete(raw: HANDLE) {
    let disp_ex = FILE_DISPOSITION_INFO_EX {
        Flags: FILE_DISPOSITION_FLAG_DELETE
            | FILE_DISPOSITION_FLAG_POSIX_SEMANTICS
            | FILE_DISPOSITION_FLAG_IGNORE_READONLY_ATTRIBUTE,
    };
    let ok = unsafe {
        SetFileInformationByHandle(
            raw,
            FileDispositionInfoEx,
            (&disp_ex as *const FILE_DISPOSITION_INFO_EX).cast(),
            size_of::<FILE_DISPOSITION_INFO_EX>() as u32,
        )
    };
    if ok == 0 {
        mark_handle_for_delete(raw);
    }
}

fn rename_open_handle_ex(
    handle: HANDLE,
    target_extended: &Path,
    flags: u32,
) -> Result<(), u32> {
    let name_u16: Vec<u16> = target_extended.as_os_str().encode_wide().collect();
    if name_u16.is_empty() || name_u16.contains(&0) {
        return Err(ERROR_INVALID_PARAMETER);
    }
    let name_bytes = u32::try_from(name_u16.len() * size_of::<u16>())
        .map_err(|_| ERROR_INVALID_PARAMETER)?;
    let name_offset = std::mem::offset_of!(FILE_RENAME_INFO, FileName);
    let total_bytes = name_offset + (name_u16.len() + 1) * size_of::<u16>();
    let total_bytes_u32 = u32::try_from(total_bytes).map_err(|_| ERROR_INVALID_PARAMETER)?;
    let mut storage = vec![0_u64; total_bytes.div_ceil(size_of::<u64>())];
    let info_ptr = storage.as_mut_ptr().cast::<FILE_RENAME_INFO>();
    unsafe {
        (*info_ptr).Anonymous.Flags = flags;
        (*info_ptr).RootDirectory = std::ptr::null_mut();
        (*info_ptr).FileNameLength = name_bytes;
        let dst_name = std::ptr::addr_of_mut!((*info_ptr).FileName).cast::<u16>();
        std::ptr::copy_nonoverlapping(name_u16.as_ptr(), dst_name, name_u16.len());
        *dst_name.add(name_u16.len()) = 0;
    }
    let ok = unsafe {
        SetFileInformationByHandle(
            handle,
            FileRenameInfoEx,
            storage.as_ptr().cast(),
            total_bytes_u32,
        )
    };
    if ok != 0 {
        Ok(())
    } else {
        Err(unsafe { GetLastError() })
    }
}

fn break_on_write_replace_with<F>(
    owned: OwnedHandle,
    tmp_owned: OwnedHandle,
    parent_dir: &Path,
    target_extended: &Path,
    mut rename_fn: F,
) -> Result<(), HarnessSecurityError>
where
    F: FnMut(HANDLE, &Path, u32) -> Result<(), u32>,
{
    let raw: HANDLE = owned.as_raw_handle().cast();
    let tmp_raw: HANDLE = tmp_owned.as_raw_handle().cast();

    // Stage `owned` away while still holding it without write/delete sharing so
    // zero concurrent writers or relinkers can touch `target` before this syscall.
    let mut staged_result: Result<(), u32> = Err(ERROR_ALREADY_EXISTS);
    for _ in 0..32 {
        let seq = BREAK_ON_WRITE_COUNTER.fetch_add(1, Ordering::Relaxed);
        let staged_name = format!(".nimi-bow-old-{}-{seq}.tmp", std::process::id());
        let staged_extended = win32_extended_path(&parent_dir.join(&staged_name))?;
        match rename_fn(
            raw,
            &staged_extended,
            FILE_RENAME_FLAG_POSIX_SEMANTICS | FILE_RENAME_FLAG_IGNORE_READONLY_ATTRIBUTE,
        ) {
            Ok(()) => {
                staged_result = Ok(());
                break;
            }
            Err(code) if code == ERROR_ALREADY_EXISTS || code == ERROR_FILE_EXISTS => {
                continue;
            }
            Err(code) => {
                staged_result = Err(code);
                break;
            }
        }
    }

    match staged_result {
        Ok(()) => {
            // Install `tmp_owned` onto `target` WITHOUT `REPLACE_IF_EXISTS`:
            // if any concurrent actor plants a file or symlink at `target` in
            // the narrow window after staging, NTFS fails atomically with
            // `ERROR_ALREADY_EXISTS` rather than overwriting or following it.
            match rename_fn(
                tmp_raw,
                target_extended,
                FILE_RENAME_FLAG_POSIX_SEMANTICS,
            ) {
                Ok(()) => {
                    drop(tmp_owned);
                    mark_handle_for_posix_delete(raw);
                    drop(owned);
                    Ok(())
                }
                Err(code) => {
                    mark_handle_for_posix_delete(tmp_raw);
                    drop(tmp_owned);
                    if rename_fn(
                        raw,
                        target_extended,
                        FILE_RENAME_FLAG_POSIX_SEMANTICS
                            | FILE_RENAME_FLAG_IGNORE_READONLY_ATTRIBUTE,
                    )
                    .is_err()
                    {
                        // `target` was concurrently occupied; unlink our staged
                        // duplicate link (external hardlink remains untouched).
                        mark_handle_for_posix_delete(raw);
                    }
                    drop(owned);
                    if code == ERROR_ALREADY_EXISTS || code == ERROR_FILE_EXISTS {
                        return Err(HarnessSecurityError::new(
                            "precondition-failed",
                            "target file was concurrently relinked during break-on-write replace",
                        ));
                    }
                    Err(win32_err(
                        "write-failed",
                        "SetFileInformationByHandle(FileRenameInfoEx install)",
                        code,
                    ))
                }
            }
        }
        Err(code)
            if matches!(
                code,
                ERROR_INVALID_FUNCTION | ERROR_INVALID_PARAMETER | ERROR_NOT_SUPPORTED
            ) =>
        {
            // Fail closed when the filesystem does not support atomic FileRenameInfoEx:
            // clean up the temp handle while keeping `owned` continuously locked and untouched.
            mark_handle_for_posix_delete(tmp_raw);
            drop(tmp_owned);
            drop(owned);
            Err(win32_err(
                "cas-unsupported",
                "SetFileInformationByHandle(FileRenameInfoEx stage: atomic break-on-write CAS unavailable)",
                code,
            ))
        }
        Err(code) => {
            mark_handle_for_posix_delete(tmp_raw);
            drop(tmp_owned);
            drop(owned);
            Err(win32_err(
                "write-failed",
                "SetFileInformationByHandle(FileRenameInfoEx stage)",
                code,
            ))
        }
    }
}

struct WaitCompletionGuard<'a>(&'a AtomicBool);

impl Drop for WaitCompletionGuard<'_> {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

pub struct HarnessRunningJob {
    pid: u32,
    job: OwnedHandle,
    process: OwnedHandle,
    killed: Arc<AtomicBool>,
    wait_started: AtomicBool,
    wait_completed: AtomicBool,
    output: Arc<HarnessJobOutputBuffer>,
}

// SAFETY: OwnedHandle wraps exclusive Windows kernel handles valid across threads.
unsafe impl Send for HarnessRunningJob {}
unsafe impl Sync for HarnessRunningJob {}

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
        // Ensure zero lingering grandchildren if dropped before explicit wait/kill.
        let _ = terminate_and_drain_job(&self.job);
    }
}

fn wide_null_terminated(value: &OsStr) -> Result<Vec<u16>, HarnessSecurityError> {
    let mut encoded = value.encode_wide().collect::<Vec<_>>();
    if encoded.contains(&0) {
        return Err(HarnessSecurityError::new(
            "invalid-input",
            "interior NUL in UTF-16 string",
        ));
    }
    encoded.push(0);
    Ok(encoded)
}

fn wide_str(value: &str) -> Result<Vec<u16>, HarnessSecurityError> {
    wide_null_terminated(OsStr::new(value))
}

/// Converts a normalized absolute Windows path into an extended-length (`\\?\`)
/// path so Win32 `CreateFileW` / directory creation work past the 260-char
/// `MAX_PATH` limit (e.g. Harness per-session snapshot roots under app user-data).
fn win32_extended_path(path: &Path) -> Result<PathBuf, HarnessSecurityError> {
    let raw = path
        .to_str()
        .ok_or_else(|| HarnessSecurityError::new("invalid-path", "path is not valid Unicode"))?;
    let normalized = raw.replace('/', r"\");
    let plain = if let Some(rest) = normalized.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else {
        normalized
            .strip_prefix(r"\\?\")
            .unwrap_or(&normalized)
            .to_owned()
    };
    if plain.starts_with(r"\\.\") || plain.split('\\').any(|seg| seg == "." || seg == "..") {
        return Err(HarnessSecurityError::new(
            "invalid-path",
            "device paths and dot segments are not admitted",
        ));
    }
    if let Some(unc) = plain.strip_prefix(r"\\") {
        let parts: Vec<_> = unc.split('\\').filter(|seg| !seg.is_empty()).collect();
        if parts.len() < 2 {
            return Err(HarnessSecurityError::new(
                "invalid-path",
                "incomplete UNC root",
            ));
        }
        return Ok(PathBuf::from(format!(r"\\?\UNC\{}", parts.join(r"\"))));
    }
    let bytes = plain.as_bytes();
    if bytes.len() < 3 || !bytes[0].is_ascii_alphabetic() || &bytes[1..3] != b":\\" {
        return Err(HarnessSecurityError::new(
            "invalid-path",
            "absolute drive or UNC root is required",
        ));
    }
    let tail = plain[3..]
        .split('\\')
        .filter(|seg| !seg.is_empty())
        .collect::<Vec<_>>()
        .join(r"\");
    Ok(PathBuf::from(format!(r"\\?\{}{tail}", &plain[..3])))
}

fn wide_extended_path(path: &Path) -> Result<Vec<u16>, HarnessSecurityError> {
    wide_null_terminated(win32_extended_path(path)?.as_os_str())
}

fn win32_err(reason: &str, api: &str, code: u32) -> HarnessSecurityError {
    HarnessSecurityError::new(reason, format!("{api} failed with Win32 error {code}"))
}

fn build_windows_command_line(executable: &Path, arguments: &[String]) -> String {
    let mut command_line = quote_windows_arg(&executable.to_string_lossy());
    for arg in arguments {
        command_line.push(' ');
        command_line.push_str(&quote_windows_arg(arg));
    }
    command_line
}

fn quote_windows_arg(arg: &str) -> String {
    if !arg.is_empty()
        && !arg
            .chars()
            .any(|ch| matches!(ch, ' ' | '\t' | '\n' | '\r' | '"'))
    {
        return arg.to_string();
    }
    let mut out = String::from("\"");
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        match ch {
            '\\' => backslashes += 1,
            '"' => {
                out.extend(std::iter::repeat_n('\\', backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
            }
            _ => {
                if backslashes > 0 {
                    out.extend(std::iter::repeat_n('\\', backslashes));
                    backslashes = 0;
                }
                out.push(ch);
            }
        }
    }
    if backslashes > 0 {
        out.extend(std::iter::repeat_n('\\', backslashes * 2));
    }
    out.push('"');
    out
}

fn build_explicit_unicode_env_block(
    env: &BTreeMap<String, String>,
) -> Result<Vec<u16>, HarnessSecurityError> {
    let mut entries: Vec<(&str, &str)> =
        env.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    // Win32 CreateProcessW with CREATE_UNICODE_ENVIRONMENT requires case-insensitive ASCII sort.
    entries.sort_by(|a, b| a.0.to_ascii_uppercase().cmp(&b.0.to_ascii_uppercase()));
    let mut block = Vec::new();
    for (key, value) in entries {
        if key.is_empty() || key.contains('=') || key.contains('\0') || value.contains('\0') {
            return Err(HarnessSecurityError::new(
                "invalid-env",
                "environment key/value contains NUL or invalid '='",
            ));
        }
        block.extend(key.encode_utf16());
        block.push(b'=' as u16);
        block.extend(value.encode_utf16());
        block.push(0);
    }
    if block.is_empty() {
        block.push(0);
    }
    block.push(0);
    Ok(block)
}

fn create_inheritable_pipe() -> Result<(OwnedHandle, OwnedHandle), HarnessSecurityError> {
    let sa = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: std::ptr::null_mut(),
        bInheritHandle: 1,
    };
    let mut read_handle: HANDLE = std::ptr::null_mut();
    let mut write_handle: HANDLE = std::ptr::null_mut();
    if unsafe { CreatePipe(&mut read_handle, &mut write_handle, &sa, 0) } == 0 {
        return Err(win32_err("process-pipe-failed", "CreatePipe", unsafe {
            GetLastError()
        }));
    }
    // Parent read handle MUST NOT be inherited by child processes!
    if unsafe { SetHandleInformation(read_handle, HANDLE_FLAG_INHERIT, 0) } == 0 {
        let code = unsafe { GetLastError() };
        unsafe {
            CloseHandle(read_handle);
            CloseHandle(write_handle);
        }
        return Err(win32_err(
            "process-pipe-failed",
            "SetHandleInformation",
            code,
        ));
    }
    let read_owned = unsafe { OwnedHandle::from_raw_handle(read_handle.cast()) };
    let write_owned = unsafe { OwnedHandle::from_raw_handle(write_handle.cast()) };
    Ok((read_owned, write_owned))
}

fn open_inheritable_nul_stdin() -> Result<OwnedHandle, HarnessSecurityError> {
    let sa = SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: std::ptr::null_mut(),
        bInheritHandle: 1,
    };
    let nul_path = wide_str("NUL")?;
    let handle = unsafe {
        CreateFileW(
            nul_path.as_ptr(),
            GENERIC_READ,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            &sa,
            OPEN_EXISTING,
            FILE_ATTRIBUTE_NORMAL,
            std::ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE || handle.is_null() {
        return Err(win32_err(
            "process-pipe-failed",
            "CreateFileW(NUL)",
            unsafe { GetLastError() },
        ));
    }
    Ok(unsafe { OwnedHandle::from_raw_handle(handle.cast()) })
}

fn create_kill_on_close_job() -> Result<OwnedHandle, HarnessSecurityError> {
    let job = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
    if job.is_null() {
        return Err(win32_err("job-object-failed", "CreateJobObjectW", unsafe {
            GetLastError()
        }));
    }
    let job_owned = unsafe { OwnedHandle::from_raw_handle(job.cast()) };
    let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { zeroed() };
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    if unsafe {
        SetInformationJobObject(
            job_owned.as_raw_handle().cast(),
            JobObjectExtendedLimitInformation,
            (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
    } == 0
    {
        return Err(win32_err(
            "job-object-failed",
            "SetInformationJobObject",
            unsafe { GetLastError() },
        ));
    }
    Ok(job_owned)
}

fn query_job_active_processes(job: &OwnedHandle) -> Result<u32, HarnessSecurityError> {
    let mut accounting: JOBOBJECT_BASIC_ACCOUNTING_INFORMATION = unsafe { zeroed() };
    if unsafe {
        QueryInformationJobObject(
            job.as_raw_handle().cast(),
            JobObjectBasicAccountingInformation,
            (&mut accounting as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
            size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
            std::ptr::null_mut(),
        )
    } == 0
    {
        return Err(win32_err(
            "job-object-failed",
            "QueryInformationJobObject",
            unsafe { GetLastError() },
        ));
    }
    Ok(accounting.ActiveProcesses)
}

fn terminate_and_drain_job(job: &OwnedHandle) -> Result<u32, HarnessSecurityError> {
    let active = query_job_active_processes(job)?;
    if active == 0 {
        return Ok(0);
    }
    if unsafe { TerminateJobObject(job.as_raw_handle().cast(), 1) } == 0 {
        return Err(win32_err(
            "job-terminate-failed",
            "TerminateJobObject",
            unsafe { GetLastError() },
        ));
    }
    let deadline = Instant::now() + Duration::from_millis(JOB_EXIT_POLL_TIMEOUT_MS);
    loop {
        let remaining = query_job_active_processes(job)?;
        if remaining == 0 {
            return Ok(0);
        }
        if Instant::now() >= deadline {
            return Ok(remaining);
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn spawn_pipe_drainer(
    handle: OwnedHandle,
    stream: HarnessJobOutputStream,
    output: Arc<HarnessJobOutputBuffer>,
) {
    std::thread::spawn(move || {
        let mut buf = [0_u8; 8192];
        loop {
            let mut bytes_read: u32 = 0;
            let ok = unsafe {
                ReadFile(
                    handle.as_raw_handle().cast(),
                    buf.as_mut_ptr(),
                    buf.len() as u32,
                    &mut bytes_read,
                    std::ptr::null_mut(),
                )
            };
            if ok == 0 || bytes_read == 0 {
                break;
            }
            output.push_chunk(stream, &buf[..bytes_read as usize]);
        }
        output.mark_eof(stream);
    });
}

fn resolve_windows_executable(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed.eq_ignore_ascii_case("powershell.exe") || trimmed.eq_ignore_ascii_case("powershell")
    {
        let sys_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
        let candidate =
            PathBuf::from(&sys_root).join(r"System32\WindowsPowerShell\v1.0\powershell.exe");
        if candidate.is_file() {
            return candidate;
        }
    }
    PathBuf::from(trimmed)
}

// @nimi-authority: rule.nimi.harness.assistant.security-gates
pub fn spawn_job_process(
    request: HarnessJobProcessRequest,
) -> Result<HarnessRunningJob, HarnessSecurityError> {
    if request.executable.trim().is_empty() {
        return Err(HarnessSecurityError::new(
            "invalid-input",
            "executable path must not be empty",
        ));
    }
    let work_dir = PathBuf::from(&request.working_directory);
    if !work_dir.is_dir() {
        return Err(HarnessSecurityError::new(
            "invalid-working-directory",
            "working directory does not exist",
        ));
    }
    let output = Arc::new(HarnessJobOutputBuffer::new(request.max_output_bytes));

    let (stdout_read, stdout_write) = create_inheritable_pipe()?;
    let (stderr_read, stderr_write) = create_inheritable_pipe()?;
    let stdin_nul = open_inheritable_nul_stdin()?;

    let env_block = build_explicit_unicode_env_block(&request.env)?;
    let exe_path = resolve_windows_executable(&request.executable);
    let mut command_line = build_windows_command_line(&exe_path, &request.args)
        .encode_utf16()
        .collect::<Vec<_>>();
    command_line.push(0);
    let application = if exe_path.is_absolute() {
        Some(wide_null_terminated(exe_path.as_os_str())?)
    } else {
        None
    };
    let current_dir = wide_null_terminated(work_dir.as_os_str())?;

    // Restrict handle inheritance strictly to the three stdio handles via PROC_THREAD_ATTRIBUTE_HANDLE_LIST.
    let mut inherited_handles: [HANDLE; 3] = [
        stdin_nul.as_raw_handle().cast(),
        stdout_write.as_raw_handle().cast(),
        stderr_write.as_raw_handle().cast(),
    ];
    let mut attr_size: usize = 0;
    unsafe {
        InitializeProcThreadAttributeList(std::ptr::null_mut(), 1, 0, &mut attr_size);
    }
    if attr_size == 0 {
        return Err(win32_err(
            "process-spawn-failed",
            "InitializeProcThreadAttributeList(size)",
            unsafe { GetLastError() },
        ));
    }
    let mut attr_storage = vec![0_u64; attr_size.div_ceil(size_of::<u64>())];
    let attr_list: LPPROC_THREAD_ATTRIBUTE_LIST = attr_storage.as_mut_ptr().cast();
    if unsafe { InitializeProcThreadAttributeList(attr_list, 1, 0, &mut attr_size) } == 0 {
        return Err(win32_err(
            "process-spawn-failed",
            "InitializeProcThreadAttributeList",
            unsafe { GetLastError() },
        ));
    }
    let attr_updated = unsafe {
        UpdateProcThreadAttribute(
            attr_list,
            0,
            PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
            inherited_handles.as_mut_ptr().cast::<c_void>(),
            size_of::<[HANDLE; 3]>(),
            std::ptr::null_mut(),
            std::ptr::null(),
        )
    };
    if attr_updated == 0 {
        let code = unsafe { GetLastError() };
        unsafe { DeleteProcThreadAttributeList(attr_list) };
        return Err(win32_err(
            "process-spawn-failed",
            "UpdateProcThreadAttribute(HANDLE_LIST)",
            code,
        ));
    }

    let mut startup_ex: STARTUPINFOEXW = unsafe { zeroed() };
    startup_ex.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
    startup_ex.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup_ex.StartupInfo.hStdInput = inherited_handles[0];
    startup_ex.StartupInfo.hStdOutput = inherited_handles[1];
    startup_ex.StartupInfo.hStdError = inherited_handles[2];
    startup_ex.lpAttributeList = attr_list;

    let mut info: PROCESS_INFORMATION = unsafe { zeroed() };
    let created = unsafe {
        CreateProcessW(
            application
                .as_ref()
                .map_or(std::ptr::null(), |buf| buf.as_ptr()),
            command_line.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1, // strictly scoped by PROC_THREAD_ATTRIBUTE_HANDLE_LIST above
            CREATE_SUSPENDED
                | CREATE_UNICODE_ENVIRONMENT
                | CREATE_NO_WINDOW
                | EXTENDED_STARTUPINFO_PRESENT,
            env_block.as_ptr().cast::<c_void>(),
            current_dir.as_ptr(),
            &startup_ex.StartupInfo,
            &mut info,
        )
    };
    unsafe { DeleteProcThreadAttributeList(attr_list) };
    // Close child ends in parent immediately so pipe EOF tracks child + grandchild exit.
    drop(stdout_write);
    drop(stderr_write);
    drop(stdin_nul);

    if created == 0 || info.hProcess.is_null() || info.hThread.is_null() || info.dwProcessId == 0 {
        let code = unsafe { GetLastError() };
        unsafe {
            if !info.hThread.is_null() {
                CloseHandle(info.hThread);
            }
            if !info.hProcess.is_null() {
                CloseHandle(info.hProcess);
            }
        }
        return Err(win32_err("process-spawn-failed", "CreateProcessW", code));
    }

    let process_owned = unsafe { OwnedHandle::from_raw_handle(info.hProcess.cast()) };
    let thread_owned = unsafe { OwnedHandle::from_raw_handle(info.hThread.cast()) };

    let job_owned = match create_kill_on_close_job() {
        Ok(job) => job,
        Err(err) => {
            unsafe { TerminateProcess(process_owned.as_raw_handle().cast(), 1) };
            return Err(err);
        }
    };

    if unsafe {
        AssignProcessToJobObject(
            job_owned.as_raw_handle().cast(),
            process_owned.as_raw_handle().cast(),
        )
    } == 0
    {
        let code = unsafe { GetLastError() };
        unsafe { TerminateProcess(process_owned.as_raw_handle().cast(), 1) };
        return Err(win32_err(
            "job-assign-failed",
            "AssignProcessToJobObject",
            code,
        ));
    }

    spawn_pipe_drainer(
        stdout_read,
        HarnessJobOutputStream::Stdout,
        Arc::clone(&output),
    );
    spawn_pipe_drainer(
        stderr_read,
        HarnessJobOutputStream::Stderr,
        Arc::clone(&output),
    );

    if unsafe { ResumeThread(thread_owned.as_raw_handle().cast()) } == u32::MAX {
        let code = unsafe { GetLastError() };
        let _ = terminate_and_drain_job(&job_owned);
        return Err(win32_err("process-resume-failed", "ResumeThread", code));
    }
    drop(thread_owned);

    Ok(HarnessRunningJob {
        pid: info.dwProcessId,
        job: job_owned,
        process: process_owned,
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
    let active_processes_remaining = query_job_active_processes(&job.job)?;
    let wait = unsafe { WaitForSingleObject(job.process.as_raw_handle().cast(), 0) };
    let (exited, exit_code) = match wait {
        WAIT_OBJECT_0 => {
            let mut raw_code: u32 = 0;
            let code = if unsafe { GetExitCodeProcess(job.process.as_raw_handle().cast(), &mut raw_code) }
                != 0
            {
                Some(raw_code as i32)
            } else {
                None
            };
            (true, code)
        }
        WAIT_TIMEOUT => (false, None),
        _ => {
            return Err(win32_err(
                "process-wait-failed",
                "WaitForSingleObject",
                unsafe { GetLastError() },
            ));
        }
    };
    Ok(HarnessJobProcessStatus {
        pid: job.pid,
        active_processes_remaining,
        exited,
        exit_code,
        killed: job.killed.load(Ordering::SeqCst),
    })
}

pub fn kill_job_process(job: &HarnessRunningJob) -> Result<u32, HarnessSecurityError> {
    job.killed.store(true, Ordering::SeqCst);
    terminate_and_drain_job(&job.job)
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
        let slice_ms = match deadline {
            Some(dl) => {
                let now = Instant::now();
                if now >= dl {
                    timed_out = true;
                    break;
                }
                dl.saturating_duration_since(now).as_millis().min(50) as u32
            }
            None => 50,
        };
        let wait = unsafe { WaitForSingleObject(job.process.as_raw_handle().cast(), slice_ms) };
        match wait {
            WAIT_OBJECT_0 => break,
            WAIT_TIMEOUT => continue,
            _ => {
                let code = unsafe { GetLastError() };
                let _ = terminate_and_drain_job(&job.job);
                return Err(win32_err(
                    "process-wait-failed",
                    "WaitForSingleObject",
                    code,
                ));
            }
        }
    }

    let killed = job.killed.load(Ordering::SeqCst);
    let mut exit_code = None;
    if !timed_out && !killed {
        let mut raw_code: u32 = 0;
        if unsafe { GetExitCodeProcess(job.process.as_raw_handle().cast(), &mut raw_code) } != 0 {
            exit_code = Some(raw_code as i32);
        }
    }

    // Always clean up any orphaned grandchildren inside the Job Object so 0 active processes remain.
    let active_processes_remaining = terminate_and_drain_job(&job.job)?;

    // Never block indefinitely if a stubborn grandchild still holds pipe handles open.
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

// --- Handle-level NTFS Workspace Security ---

fn normalize_dos_final_path(raw: String) -> String {
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = raw.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        raw
    }
}

fn final_path_from_handle(handle: HANDLE) -> Result<String, HarnessSecurityError> {
    let mut len = unsafe {
        GetFinalPathNameByHandleW(
            handle,
            std::ptr::null_mut(),
            0,
            FILE_NAME_NORMALIZED | VOLUME_NAME_DOS,
        )
    };
    if len == 0 {
        return Err(win32_err(
            "path-resolution-failed",
            "GetFinalPathNameByHandleW",
            unsafe { GetLastError() },
        ));
    }
    let mut buf = vec![0_u16; (len as usize) + 1];
    len = unsafe {
        GetFinalPathNameByHandleW(
            handle,
            buf.as_mut_ptr(),
            buf.len() as u32,
            FILE_NAME_NORMALIZED | VOLUME_NAME_DOS,
        )
    };
    if len == 0 || (len as usize) >= buf.len() {
        return Err(win32_err(
            "path-resolution-failed",
            "GetFinalPathNameByHandleW",
            unsafe { GetLastError() },
        ));
    }
    let raw = String::from_utf16_lossy(&buf[..len as usize]);
    Ok(normalize_dos_final_path(raw))
}

fn file_info_from_handle(
    handle: HANDLE,
) -> Result<BY_HANDLE_FILE_INFORMATION, HarnessSecurityError> {
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { zeroed() };
    if unsafe { GetFileInformationByHandle(handle, &mut info) } == 0 {
        return Err(win32_err(
            "file-info-failed",
            "GetFileInformationByHandle",
            unsafe { GetLastError() },
        ));
    }
    Ok(info)
}

fn is_within_workspace_root(canonical_root: &str, candidate_final: &str) -> bool {
    canonical_relative_posix_win(canonical_root, candidate_final).is_ok()
}

fn canonicalize_workspace_root(workspace_root: &Path) -> Result<String, HarnessSecurityError> {
    validate_workspace_root(workspace_root)?;
    let selected = win32_extended_path(workspace_root)?;
    let wide = wide_null_terminated(selected.as_os_str())?;
    let handle = unsafe {
        CreateFileW(
            wide.as_ptr(),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            std::ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE || handle.is_null() {
        return Err(win32_err(
            "invalid-workspace-root",
            "CreateFileW(workspace_root)",
            unsafe { GetLastError() },
        ));
    }
    let owned = unsafe { OwnedHandle::from_raw_handle(handle.cast()) };
    let info = file_info_from_handle(owned.as_raw_handle().cast())?;
    if (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
        return Err(HarnessSecurityError::new(
            "reparse-point-rejected",
            "workspace root must be a real directory",
        ));
    }
    if (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) == 0 {
        return Err(HarnessSecurityError::new(
            "invalid-workspace-root",
            "workspace root is not a directory",
        ));
    }
    // The stored root is already canonical. A changed ancestor must not
    // redefine the boundary used to validate all subsequent file handles.
    let actual = final_path_from_handle(owned.as_raw_handle().cast())?;
    let expected = normalize_dos_final_path(selected.to_string_lossy().into_owned());
    if !canonical_relative_posix_win(&expected, &actual)?.is_empty() {
        return Err(HarnessSecurityError::new(
            "workspace-escape",
            "workspace root no longer resolves to the chosen directory",
        ));
    }
    let matches_root =
        |root: &str| canonical_relative_posix_win(root, &actual).is_ok_and(|rel| rel.is_empty());
    let system_tree = [
        ("SystemRoot", r"C:\Windows"),
        ("ProgramFiles", r"C:\Program Files"),
        ("ProgramFiles(x86)", r"C:\Program Files (x86)"),
    ]
    .iter()
    .any(|(name, default)| {
        let root = std::env::var(name).unwrap_or_else(|_| default.to_string());
        canonical_relative_posix_win(&root, &actual).is_ok()
    });
    if system_tree
        || std::env::home_dir().is_some_and(|home| {
            matches_root(&home.to_string_lossy())
                || matches_root(&home.join("AppData").to_string_lossy())
        })
        || ["APPDATA", "LOCALAPPDATA"]
            .iter()
            .any(|name| std::env::var(name).is_ok_and(|root| matches_root(&root)))
        || matches_root(&std::env::var("ProgramData").unwrap_or_else(|_| r"C:\ProgramData".into()))
        || is_sensitive_relative_path(&actual)
    {
        return Err(HarnessSecurityError::new(
            "invalid-workspace-root",
            "choose a local project directory",
        ));
    }
    Ok(actual)
}

/// Checks every existing path component beneath `canonical_root` with
/// `FILE_FLAG_OPEN_REPARSE_POINT` to reject symlinks, junctions, and mount points
/// (even intra-workspace symlinks that might alias `.env` or control-plane files).
fn ensure_no_reparse_points_in_chain(
    canonical_root: &str,
    segments: &[String],
    require_all_exist: bool,
) -> Result<(), HarnessSecurityError> {
    let mut current = PathBuf::from(canonical_root);
    for seg in segments {
        current.push(seg);
        let wide = wide_extended_path(&current)?;
        let handle = unsafe {
            CreateFileW(
                wide.as_ptr(),
                0,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                std::ptr::null_mut(),
            )
        };
        if handle == INVALID_HANDLE_VALUE || handle.is_null() {
            let code = unsafe { GetLastError() };
            if !require_all_exist && (code == ERROR_FILE_NOT_FOUND || code == ERROR_PATH_NOT_FOUND)
            {
                return Ok(());
            }
            return Err(win32_err(
                if code == ERROR_FILE_NOT_FOUND || code == ERROR_PATH_NOT_FOUND {
                    "not-found"
                } else {
                    "path-inspection-failed"
                },
                "CreateFileW(reparse-check)",
                code,
            ));
        }
        let owned = unsafe { OwnedHandle::from_raw_handle(handle.cast()) };
        let info = file_info_from_handle(owned.as_raw_handle().cast())?;
        if (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return Err(HarnessSecurityError::new(
                "reparse-point-rejected",
                format!("symlink/junction reparse point rejected at segment '{seg}'"),
            ));
        }
    }
    Ok(())
}

fn read_all_from_handle(handle: HANDLE, max_bytes: usize) -> Result<Vec<u8>, HarnessSecurityError> {
    let info = file_info_from_handle(handle)?;
    let size = ((info.nFileSizeHigh as u64) << 32) | (info.nFileSizeLow as u64);
    if size as usize > max_bytes {
        return Err(HarnessSecurityError::new(
            "file-too-large",
            format!("file size {size} exceeds limit {max_bytes}"),
        ));
    }
    let mut out = Vec::with_capacity(size as usize);
    let mut buf = [0_u8; 65536];
    loop {
        let mut bytes_read: u32 = 0;
        let ok = unsafe {
            ReadFile(
                handle,
                buf.as_mut_ptr(),
                buf.len() as u32,
                &mut bytes_read,
                std::ptr::null_mut(),
            )
        };
        if ok == 0 {
            return Err(win32_err("read-failed", "ReadFile", unsafe {
                GetLastError()
            }));
        }
        if bytes_read == 0 {
            break;
        }
        if out.len() + (bytes_read as usize) > max_bytes {
            return Err(HarnessSecurityError::new(
                "file-too-large",
                format!("file stream exceeded limit {max_bytes}"),
            ));
        }
        out.extend_from_slice(&buf[..bytes_read as usize]);
    }
    Ok(out)
}

fn write_all_to_handle(handle: HANDLE, content: &[u8]) -> Result<(), HarnessSecurityError> {
    let mut written_total = 0usize;
    while written_total < content.len() {
        let chunk = &content[written_total..content.len().min(written_total + 65536)];
        let mut written: u32 = 0;
        let ok = unsafe {
            WriteFile(
                handle,
                chunk.as_ptr(),
                chunk.len() as u32,
                &mut written,
                std::ptr::null_mut(),
            )
        };
        if ok == 0 {
            return Err(win32_err("write-failed", "WriteFile", unsafe {
                GetLastError()
            }));
        }
        written_total += written as usize;
    }
    if unsafe { FlushFileBuffers(handle) } == 0 {
        return Err(win32_err("write-failed", "FlushFileBuffers", unsafe {
            GetLastError()
        }));
    }
    Ok(())
}

// Hold each validated directory without delete sharing until the final file
// handle is acquired. Ancestor directories (and every directory when
// `share_write_leaf` is false) open with strict `FILE_SHARE_READ`; only the
// leaf parent directory opens with `FILE_SHARE_READ | FILE_SHARE_WRITE` when
// `share_write_leaf` is true so break-on-write can rename-replace a sibling
// temp file onto the target without allowing directory deletion or rename.
// A pathname mkdir is only issued beneath a pinned parent.
fn pin_parent_directories(
    root: &str,
    segments: &[String],
    create: bool,
    share_write_leaf: bool,
) -> Result<Vec<OwnedHandle>, HarnessSecurityError> {
    let mut pins = Vec::with_capacity(segments.len() + 1);
    let mut path = PathBuf::from(root);
    for depth in 0..=segments.len() {
        if depth > 0 {
            path.push(&segments[depth - 1]);
            if create {
                match std::fs::create_dir(win32_extended_path(&path)?) {
                    Ok(()) => {}
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                    Err(e) => return Err(HarnessSecurityError::new("write-failed", e.to_string())),
                }
            }
        }
        let share_mode = if share_write_leaf && depth == segments.len() {
            FILE_SHARE_READ | FILE_SHARE_WRITE
        } else {
            FILE_SHARE_READ
        };
        let wide = wide_extended_path(&path)?;
        let handle = unsafe {
            CreateFileW(
                wide.as_ptr(),
                FILE_LIST_DIRECTORY,
                share_mode,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                std::ptr::null_mut(),
            )
        };
        if handle == INVALID_HANDLE_VALUE || handle.is_null() {
            return Err(win32_err(
                "path-inspection-failed",
                "CreateFileW(pin parent)",
                unsafe { GetLastError() },
            ));
        }
        let owned = unsafe { OwnedHandle::from_raw_handle(handle.cast()) };
        verify_open_file_handle(
            owned.as_raw_handle().cast(),
            root,
            &segments[..depth],
            true,
            false,
        )?;
        pins.push(owned);
    }
    Ok(pins)
}

fn write_snapshot_file(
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
    let canonical_snap_root = canonicalize_workspace_root(Path::new(root_str))?;
    let lexical = snapshot_path.replace('/', r"\");
    let rel_str = canonical_relative_posix_win(&canonical_snap_root, &lexical)
        .or_else(|_| canonical_relative_posix_win(&root_str.replace('/', r"\"), &lexical))
        .map_err(|_| {
            HarnessSecurityError::new(
                "snapshot-escape",
                "snapshot path escapes declared snapshot root",
            )
        })?;
    let segments = validate_relative_workspace_path(&rel_str, false)?;
    ensure_no_reparse_points_in_chain(&canonical_snap_root, &segments, false)?;
    let _parents = pin_parent_directories(
        &canonical_snap_root,
        &segments[..segments.len() - 1],
        true,
        false,
    )?;
    let mut anchored_path = PathBuf::from(&canonical_snap_root);
    for seg in &segments {
        anchored_path.push(seg);
    }

    let wide = wide_extended_path(&anchored_path)?;
    let mut created_new = false;
    let existing = unsafe {
        CreateFileW(
            wide.as_ptr(),
            GENERIC_WRITE | DELETE,
            0,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT,
            std::ptr::null_mut(),
        )
    };
    let handle = if existing != INVALID_HANDLE_VALUE && !existing.is_null() {
        existing
    } else {
        let code = unsafe { GetLastError() };
        if code != ERROR_FILE_NOT_FOUND && code != ERROR_PATH_NOT_FOUND {
            return Err(win32_err(
                "snapshot-failed",
                "CreateFileW(snapshot OPEN_EXISTING)",
                code,
            ));
        }
        let created = unsafe {
            CreateFileW(
                wide.as_ptr(),
                GENERIC_WRITE | DELETE,
                0,
                std::ptr::null(),
                CREATE_NEW,
                FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT,
                std::ptr::null_mut(),
            )
        };
        if created == INVALID_HANDLE_VALUE || created.is_null() {
            return Err(win32_err(
                "snapshot-failed",
                "CreateFileW(snapshot CREATE_NEW)",
                unsafe { GetLastError() },
            ));
        }
        created_new = true;
        created
    };
    let owned = unsafe { OwnedHandle::from_raw_handle(handle.cast()) };
    let raw = owned.as_raw_handle().cast();
    let verify_res = (|| -> Result<(), HarnessSecurityError> {
        let info = file_info_from_handle(raw)?;
        if (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
            return Err(HarnessSecurityError::new(
                "reparse-point-rejected",
                "snapshot target is a reparse point",
            ));
        }
        if (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0 {
            return Err(HarnessSecurityError::new(
                "snapshot-failed",
                "snapshot target is a directory",
            ));
        }
        if info.nNumberOfLinks != 1 {
            return Err(HarnessSecurityError::new(
                "hardlink-rejected",
                "snapshot target has multiple hard links",
            ));
        }
        let final_snap = final_path_from_handle(raw)?;
        let snap_rel = canonical_relative_posix_win(&canonical_snap_root, &final_snap)?;
        verify_segments_match_case_insensitive(&segments, &snap_rel)?;
        Ok(())
    })();
    if let Err(err) = verify_res {
        if created_new {
            let disp = FILE_DISPOSITION_INFO { DeleteFile: true };
            unsafe {
                let _ = SetFileInformationByHandle(
                    raw,
                    FileDispositionInfo,
                    (&disp as *const FILE_DISPOSITION_INFO).cast(),
                    size_of::<FILE_DISPOSITION_INFO>() as u32,
                );
            }
        }
        return Err(err);
    }
    if unsafe { SetFilePointerEx(raw, 0, std::ptr::null_mut(), FILE_BEGIN) } == 0 {
        return Err(win32_err("snapshot-failed", "SetFilePointerEx", unsafe {
            GetLastError()
        }));
    }
    if unsafe { SetEndOfFile(raw) } == 0 {
        return Err(win32_err("snapshot-failed", "SetEndOfFile", unsafe {
            GetLastError()
        }));
    }
    write_all_to_handle(raw, bytes)
}

fn utf16_eq_ignore_case(a: &[u16], b: &[u16]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    if a.is_empty() {
        return true;
    }
    let a_len = match i32::try_from(a.len()) {
        Ok(n) => n,
        Err(_) => return false,
    };
    let b_len = match i32::try_from(b.len()) {
        Ok(n) => n,
        Err(_) => return false,
    };
    unsafe { CompareStringOrdinal(a.as_ptr(), a_len, b.as_ptr(), b_len, 1) == CSTR_EQUAL }
}

fn canonical_relative_posix_win(
    canonical_root: &str,
    candidate_final: &str,
) -> Result<String, HarnessSecurityError> {
    // Compare strictly on UTF-16 code units via Win32 CompareStringOrdinal so NTFS
    // 1:1 ordinal case-folding matches the kernel and multi-byte Unicode folding
    // (e.g. İ, K, ẞ, Ⱥ) can NEVER panic or match a distinct sibling directory!
    let root_u16: Vec<u16> = canonical_root
        .trim_end_matches('\\')
        .encode_utf16()
        .collect();
    let cand_u16: Vec<u16> = candidate_final
        .trim_end_matches('\\')
        .encode_utf16()
        .collect();
    if cand_u16.len() == root_u16.len() && utf16_eq_ignore_case(&cand_u16, &root_u16) {
        return Ok(String::new());
    }
    let sep = b'\\' as u16;
    if cand_u16.len() <= root_u16.len() + 1
        || cand_u16[root_u16.len()] != sep
        || !utf16_eq_ignore_case(&cand_u16[..root_u16.len()], &root_u16)
    {
        return Err(HarnessSecurityError::new(
            "workspace-escape",
            "resolved handle final path escapes canonical workspace root",
        ));
    }
    let suffix = String::from_utf16(&cand_u16[root_u16.len() + 1..]).map_err(|_| {
        HarnessSecurityError::new(
            "invalid-path",
            "resolved handle path contains unpaired UTF-16 surrogate",
        )
    })?;
    Ok(suffix.replace('\\', "/"))
}

/// Ensures the OS-resolved normalized relative path matches the requested lexical
/// segments segment-for-segment via Win32 NTFS ordinal case-folding, defeating
/// NTFS 8.3 short names (`PACKAG~1.JSO`), Unicode fold mismatches, and TOCTOU aliases.
fn verify_segments_match_case_insensitive(
    expected_segments: &[String],
    canonical_rel: &str,
) -> Result<(), HarnessSecurityError> {
    let actual_segments: Vec<&str> = if canonical_rel.is_empty() {
        Vec::new()
    } else {
        canonical_rel.split('/').collect()
    };
    if actual_segments.len() != expected_segments.len() {
        return Err(HarnessSecurityError::new(
            "path-alias-rejected",
            format!(
                "resolved canonical path '{canonical_rel}' does not match requested path segments"
            ),
        ));
    }
    for (expected, actual) in expected_segments.iter().zip(actual_segments.iter()) {
        let exp_u16: Vec<u16> = expected.encode_utf16().collect();
        let act_u16: Vec<u16> = actual.encode_utf16().collect();
        // The caller classifies the requested path using Unicode lowercase.
        // Require the actual name to retain that same policy spelling.
        if !utf16_eq_ignore_case(&exp_u16, &act_u16)
            || expected.to_lowercase() != actual.to_lowercase()
        {
            return Err(HarnessSecurityError::new(
                "path-alias-rejected",
                format!(
                    "resolved canonical segment '{actual}' does not match requested segment '{expected}' (8.3 short name or alias rejected)"
                ),
            ));
        }
    }
    Ok(())
}

fn verify_open_file_handle(
    handle: HANDLE,
    canonical_root: &str,
    expected_segments: &[String],
    expect_directory: bool,
    require_single_link: bool,
) -> Result<(String, String, BY_HANDLE_FILE_INFORMATION), HarnessSecurityError> {
    let info = file_info_from_handle(handle)?;
    if (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0 {
        return Err(HarnessSecurityError::new(
            "reparse-point-rejected",
            "target handle is a symlink/junction reparse point",
        ));
    }
    let final_path = final_path_from_handle(handle)?;
    if !is_within_workspace_root(canonical_root, &final_path) {
        return Err(HarnessSecurityError::new(
            "workspace-escape",
            "resolved handle final path escapes canonical workspace root",
        ));
    }
    let canonical_rel = canonical_relative_posix_win(canonical_root, &final_path)?;
    verify_segments_match_case_insensitive(expected_segments, &canonical_rel)?;
    if is_sensitive_relative_path(&canonical_rel) {
        return Err(HarnessSecurityError::new(
            "sensitive-path-rejected",
            format!("handle resolved to protected sensitive file '{canonical_rel}'"),
        ));
    }
    let is_dir = (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
    if expect_directory && !is_dir {
        return Err(HarnessSecurityError::new(
            "not-directory",
            "target is not a directory",
        ));
    }
    if !expect_directory {
        if is_dir {
            return Err(HarnessSecurityError::new(
                "is-directory",
                "target is a directory",
            ));
        }
        if require_single_link && info.nNumberOfLinks != 1 {
            return Err(HarnessSecurityError::new(
                "hardlink-rejected",
                format!(
                    "NTFS hardlink rejected (nNumberOfLinks = {}, must be 1)",
                    info.nNumberOfLinks
                ),
            ));
        }
    }
    Ok((final_path, canonical_rel, info))
}

// @nimi-authority: rule.nimi.harness.assistant.security-gates
pub fn verify_workspace_path(
    workspace_root: &Path,
    relative_path: &str,
    expect_directory: bool,
) -> Result<HarnessVerifiedPath, HarnessSecurityError> {
    let segments = validate_relative_workspace_path(relative_path, expect_directory)?;
    let canonical_root = canonicalize_workspace_root(workspace_root)?;
    ensure_no_reparse_points_in_chain(&canonical_root, &segments, true)?;

    let mut target = PathBuf::from(&canonical_root);
    for seg in &segments {
        target.push(seg);
    }
    let wide = wide_extended_path(&target)?;
    let flags = FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT;
    let handle = unsafe {
        CreateFileW(
            wide.as_ptr(),
            0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null(),
            OPEN_EXISTING,
            flags,
            std::ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE || handle.is_null() {
        let code = unsafe { GetLastError() };
        return Err(win32_err(
            if code == ERROR_FILE_NOT_FOUND || code == ERROR_PATH_NOT_FOUND {
                "not-found"
            } else {
                "open-failed"
            },
            "CreateFileW",
            code,
        ));
    }
    let owned = unsafe { OwnedHandle::from_raw_handle(handle.cast()) };
    let (final_path, canonical_rel, info) = verify_open_file_handle(
        owned.as_raw_handle().cast(),
        &canonical_root,
        &segments,
        expect_directory,
        false,
    )?;
    let size_bytes = ((info.nFileSizeHigh as u64) << 32) | (info.nFileSizeLow as u64);
    Ok(HarnessVerifiedPath {
        canonical_workspace_root: canonical_root,
        final_path,
        relative_path: canonical_rel,
        is_directory: (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0,
        size_bytes,
        n_number_of_links: info.nNumberOfLinks,
        object_id: format!(
            "{}:{}:{}",
            info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow
        ),
    })
}

pub fn list_workspace_directory(
    root: &Path,
    relative: &str,
) -> Result<Vec<(String, bool, u64, i64)>, HarnessSecurityError> {
    use windows_sys::Win32::Foundation::ERROR_NO_MORE_FILES;
    use windows_sys::Win32::Storage::FileSystem::{
        FileIdBothDirectoryInfo, FileIdBothDirectoryRestartInfo, GetFileInformationByHandleEx,
        FILE_ID_BOTH_DIR_INFO,
    };
    let segments = validate_relative_workspace_path(relative, true)?;
    let canonical_root = canonicalize_workspace_root(root)?;
    let pins = pin_parent_directories(&canonical_root, &segments, false, false)?;
    let directory = pins.last().ok_or_else(|| {
        HarnessSecurityError::new("invalid-workspace-root", "missing root handle")
    })?;
    let mut buffer = vec![0u64; 8192];
    let mut class = FileIdBothDirectoryRestartInfo;
    let mut entries = Vec::new();
    loop {
        let ok = unsafe {
            GetFileInformationByHandleEx(
                directory.as_raw_handle().cast(),
                class,
                buffer.as_mut_ptr().cast(),
                (buffer.len() * 8) as u32,
            )
        };
        if ok == 0 {
            let code = unsafe { GetLastError() };
            if code == ERROR_NO_MORE_FILES {
                return Ok(entries);
            }
            return Err(win32_err("read-failed", "directory enumeration", code));
        }
        class = FileIdBothDirectoryInfo;
        let mut offset = 0usize;
        loop {
            // The kernel fills aligned, variable-length FILE_ID_BOTH_DIR_INFO records.
            let record = unsafe {
                &*buffer
                    .as_ptr()
                    .cast::<u8>()
                    .add(offset)
                    .cast::<FILE_ID_BOTH_DIR_INFO>()
            };
            let name = unsafe {
                std::slice::from_raw_parts(
                    record.FileName.as_ptr(),
                    record.FileNameLength as usize / 2,
                )
            };
            if let Ok(name) = String::from_utf16(name) {
                if name != "."
                    && name != ".."
                    && record.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT == 0
                {
                    let directory = record.FileAttributes & FILE_ATTRIBUTE_DIRECTORY != 0;
                    let entry = segments
                        .iter()
                        .map(String::as_str)
                        .chain(std::iter::once(name.as_str()))
                        .collect::<Vec<_>>()
                        .join("/");
                    // Every ancestor in `segments` is already pinned and verified non-reparse,
                    // `FileAttributes` already excludes reparse points, and hardlinks are admitted
                    // for read/listing (mutation uses break-on-write). Validate lexical path rules
                    // and filter sensitive files in memory without an O(N*depth) re-walk.
                    let allowed = validate_relative_workspace_path(&entry, directory).is_ok()
                        && !is_sensitive_relative_path(&entry);
                    if allowed {
                        entries.push((
                            name,
                            directory,
                            record.EndOfFile.max(0) as u64,
                            (record.LastWriteTime / 10_000) - 11_644_473_600_000,
                        ));
                    }
                }
            }
            if record.NextEntryOffset == 0 {
                break;
            }
            offset += record.NextEntryOffset as usize;
        }
    }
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
    let canonical_root = canonicalize_workspace_root(workspace_root)?;
    ensure_no_reparse_points_in_chain(&canonical_root, &segments, true)?;

    let mut target = PathBuf::from(&canonical_root);
    for seg in &segments {
        target.push(seg);
    }
    let wide = wide_extended_path(&target)?;
    let handle = unsafe {
        CreateFileW(
            wide.as_ptr(),
            GENERIC_READ,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            std::ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE || handle.is_null() {
        let code = unsafe { GetLastError() };
        return Err(win32_err(
            if code == ERROR_FILE_NOT_FOUND || code == ERROR_PATH_NOT_FOUND {
                "not-found"
            } else {
                "read-failed"
            },
            "CreateFileW(read)",
            code,
        ));
    }
    let owned = unsafe { OwnedHandle::from_raw_handle(handle.cast()) };
    let raw = owned.as_raw_handle().cast();
    let (final_path, _canonical_rel, info) =
        verify_open_file_handle(raw, &canonical_root, &segments, false, false)?;
    let total = ((info.nFileSizeHigh as u64) << 32) | info.nFileSizeLow as u64;
    let content = if let Some(start) = offset {
        use std::io::{Read, Seek, SeekFrom};
        let mut file = std::fs::File::from(owned);
        file.seek(SeekFrom::Start(start))
            .map_err(|e| HarnessSecurityError::new("read-failed", e.to_string()))?;
        let mut data = Vec::new();
        file.take(max_bytes as u64)
            .read_to_end(&mut data)
            .map_err(|e| HarnessSecurityError::new("read-failed", e.to_string()))?;
        data
    } else {
        read_all_from_handle(raw, max_bytes)?
    };
    let sha256 = sha256_hex(&content);
    Ok(HarnessSecureReadResult {
        final_path,
        size_bytes: total,
        content,
        sha256,
        n_number_of_links: info.nNumberOfLinks,
        object_id: format!(
            "{}:{}:{}",
            info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow
        ),
    })
}

pub fn secure_write_file(
    request: HarnessSecureWriteRequest,
) -> Result<HarnessSecureWriteResult, HarnessSecurityError> {
    let segments = validate_relative_workspace_path(&request.relative_path, false)?;
    let lexical_rel = segments.join("/");
    if is_sensitive_relative_path(&lexical_rel) {
        return Err(HarnessSecurityError::new(
            "sensitive-path-rejected",
            format!("write to sensitive file '{lexical_rel}' is blocked"),
        ));
    }
    let canonical_root = canonicalize_workspace_root(Path::new(&request.workspace_root))?;
    ensure_no_reparse_points_in_chain(&canonical_root, &segments, false)?;

    let mut target = PathBuf::from(&canonical_root);
    for seg in &segments {
        target.push(seg);
    }
    let wide = wide_extended_path(&target)?;

    if !request.must_not_exist {
        // Open the existing target with strict `FILE_SHARE_READ` (denying concurrent
        // writers, renamers, and deleters) and `DELETE` access so a hardlinked target
        // (`nNumberOfLinks > 1`) stays continuously pinned from precondition SHA check
        // through break-on-write staging and non-replacing install.
        let mut opened_read_only = false;
        let mut opened_without_delete = false;
        let mut existing_handle = unsafe {
            CreateFileW(
                wide.as_ptr(),
                GENERIC_READ | GENERIC_WRITE | DELETE,
                FILE_SHARE_READ,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT,
                std::ptr::null_mut(),
            )
        };
        let mut initial_open_code: u32 = 0;
        if existing_handle == INVALID_HANDLE_VALUE || existing_handle.is_null() {
            initial_open_code = unsafe { GetLastError() };
            if initial_open_code == ERROR_ACCESS_DENIED {
                // Read-only hardlinked store file (e.g. pnpm/Cargo): open with `GENERIC_READ | DELETE`
                // and strict `FILE_SHARE_READ` (no write/delete share) for lock-continuous break-on-write.
                let ro_handle = unsafe {
                    CreateFileW(
                        wide.as_ptr(),
                        GENERIC_READ | DELETE,
                        FILE_SHARE_READ,
                        std::ptr::null(),
                        OPEN_EXISTING,
                        FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT,
                        std::ptr::null_mut(),
                    )
                };
                if ro_handle != INVALID_HANDLE_VALUE && !ro_handle.is_null() {
                    existing_handle = ro_handle;
                    opened_read_only = true;
                } else {
                    // Single-link writable file whose ACL denies DELETE: fall back to RW-only.
                    let rw_handle = unsafe {
                        CreateFileW(
                            wide.as_ptr(),
                            GENERIC_READ | GENERIC_WRITE,
                            FILE_SHARE_READ,
                            std::ptr::null(),
                            OPEN_EXISTING,
                            FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT,
                            std::ptr::null_mut(),
                        )
                    };
                    if rw_handle != INVALID_HANDLE_VALUE && !rw_handle.is_null() {
                        existing_handle = rw_handle;
                        opened_without_delete = true;
                    }
                }
            }
        }
        if existing_handle != INVALID_HANDLE_VALUE && !existing_handle.is_null() {
            let owned = unsafe { OwnedHandle::from_raw_handle(existing_handle.cast()) };
            let raw = owned.as_raw_handle().cast();
            let (final_path, _canonical_rel, info) =
                verify_open_file_handle(raw, &canonical_root, &segments, false, false)?;
            if opened_read_only && info.nNumberOfLinks == 1 {
                return Err(win32_err(
                    "write-failed",
                    "CreateFileW(OPEN_EXISTING)",
                    initial_open_code,
                ));
            }
            if opened_without_delete && info.nNumberOfLinks > 1 {
                return Err(win32_err(
                    "write-failed",
                    "CreateFileW(OPEN_EXISTING DELETE)",
                    initial_open_code,
                ));
            }
            let existing_bytes = read_all_from_handle(raw, 64 * 1024 * 1024)?;
            let existing_sha = sha256_hex(&existing_bytes);

            if let Some(expected) = request.precondition_sha256.as_deref() {
                if !expected.is_empty() && expected != existing_sha {
                    return Err(HarnessSecurityError::new(
                        "precondition-failed",
                        "file content hash changed before write (CAS failed)",
                    ));
                }
            }
            let mut snapshot_written = false;
            if let Some(snap) = request.snapshot_path.as_deref() {
                write_snapshot_file(request.snapshot_root.as_deref(), snap, &existing_bytes)?;
                snapshot_written = true;
            }
            if info.nNumberOfLinks > 1 {
                // Break-on-write: never mutate a shared hardlink target (e.g. pnpm store).
                // Keep `owned` continuously held with strict `FILE_SHARE_READ` (no concurrent
                // writers, renamers, or deleters) while staging the replacement temp file,
                // move `owned` itself to a unique sibling name, install `tmp_owned` onto
                // `target` WITHOUT `REPLACE_IF_EXISTS` (failing closed on any concurrent
                // race), and POSIX-unlink the staged old hardlink without touching the
                // external hardlink's content or read-only attribute.
                let _parents = pin_parent_directories(
                    &canonical_root,
                    &segments[..segments.len() - 1],
                    false,
                    true,
                )?;
                let mut parent_dir = PathBuf::from(&canonical_root);
                for seg in &segments[..segments.len() - 1] {
                    parent_dir.push(seg);
                }
                let mut tmp_created = false;
                let mut tmp_segments: Vec<String> = Vec::new();
                let mut tmp_handle: HANDLE = INVALID_HANDLE_VALUE;
                for _ in 0..32 {
                    let seq = BREAK_ON_WRITE_COUNTER.fetch_add(1, Ordering::Relaxed);
                    let tmp_name = format!(".nimi-bow-{}-{seq}.tmp", std::process::id());
                    let candidate_path = parent_dir.join(&tmp_name);
                    let candidate_wide = wide_extended_path(&candidate_path)?;
                    let handle = unsafe {
                        CreateFileW(
                            candidate_wide.as_ptr(),
                            GENERIC_READ | GENERIC_WRITE | DELETE,
                            0,
                            std::ptr::null(),
                            CREATE_NEW,
                            FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT,
                            std::ptr::null_mut(),
                        )
                    };
                    if handle != INVALID_HANDLE_VALUE && !handle.is_null() {
                        tmp_handle = handle;
                        tmp_created = true;
                        tmp_segments = segments[..segments.len() - 1].to_vec();
                        tmp_segments.push(tmp_name);
                        break;
                    }
                    let code = unsafe { GetLastError() };
                    if code == ERROR_FILE_EXISTS || code == ERROR_ALREADY_EXISTS {
                        continue;
                    }
                    return Err(win32_err(
                        "write-failed",
                        "CreateFileW(break-on-write temp)",
                        code,
                    ));
                }
                if !tmp_created {
                    return Err(HarnessSecurityError::new(
                        "write-failed",
                        "unable to allocate unique sibling temp file for break-on-write",
                    ));
                }
                let target_extended = win32_extended_path(&target)?;
                let tmp_owned = unsafe { OwnedHandle::from_raw_handle(tmp_handle.cast()) };
                let tmp_raw = tmp_owned.as_raw_handle().cast();
                let write_tmp_res = (|| -> Result<(), HarnessSecurityError> {
                    verify_open_file_handle(
                        tmp_raw,
                        &canonical_root,
                        &tmp_segments,
                        false,
                        true,
                    )?;
                    write_all_to_handle(tmp_raw, &request.content)?;
                    Ok(())
                })();
                if let Err(err) = write_tmp_res {
                    mark_handle_for_posix_delete(tmp_raw);
                    drop(tmp_owned);
                    return Err(err);
                }

                break_on_write_replace_with(
                    owned,
                    tmp_owned,
                    &parent_dir,
                    &target_extended,
                    rename_open_handle_ex,
                )?;
                return Ok(HarnessSecureWriteResult {
                    final_path,
                    sha256: sha256_hex(&request.content),
                    previous_sha256: Some(existing_sha),
                    bytes_written: request.content.len() as u64,
                    created: false,
                    snapshot_written,
                });
            }
            // Rewind the exact verified handle, overwrite, truncate, and flush.
            if unsafe { SetFilePointerEx(raw, 0, std::ptr::null_mut(), FILE_BEGIN) } == 0 {
                return Err(win32_err("write-failed", "SetFilePointerEx", unsafe {
                    GetLastError()
                }));
            }
            if unsafe { SetEndOfFile(raw) } == 0 {
                return Err(win32_err("write-failed", "SetEndOfFile", unsafe {
                    GetLastError()
                }));
            }
            write_all_to_handle(raw, &request.content)?;
            return Ok(HarnessSecureWriteResult {
                final_path,
                sha256: sha256_hex(&request.content),
                previous_sha256: Some(existing_sha),
                bytes_written: request.content.len() as u64,
                created: false,
                snapshot_written,
            });
        }

        let open_code = if initial_open_code != 0 {
            initial_open_code
        } else {
            unsafe { GetLastError() }
        };
        if open_code != ERROR_FILE_NOT_FOUND && open_code != ERROR_PATH_NOT_FOUND {
            return Err(win32_err(
                "write-failed",
                "CreateFileW(OPEN_EXISTING)",
                open_code,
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

    let _parents =
        pin_parent_directories(&canonical_root, &segments[..segments.len() - 1], true, false)?;

    let new_handle = unsafe {
        CreateFileW(
            wide.as_ptr(),
            GENERIC_READ | GENERIC_WRITE | DELETE,
            0,
            std::ptr::null(),
            CREATE_NEW,
            FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT,
            std::ptr::null_mut(),
        )
    };
    if new_handle == INVALID_HANDLE_VALUE || new_handle.is_null() {
        let create_code = unsafe { GetLastError() };
        return Err(win32_err(
            if create_code == ERROR_FILE_EXISTS || create_code == ERROR_ALREADY_EXISTS {
                "already-exists"
            } else {
                "write-failed"
            },
            "CreateFileW(CREATE_NEW)",
            create_code,
        ));
    }
    let owned = unsafe { OwnedHandle::from_raw_handle(new_handle.cast()) };
    let raw = owned.as_raw_handle().cast();
    let (final_path, _canonical_rel, _info) =
        match verify_open_file_handle(raw, &canonical_root, &segments, false, true) {
            Ok(v) => v,
            Err(err) => {
                let disp = FILE_DISPOSITION_INFO { DeleteFile: true };
                unsafe {
                    SetFileInformationByHandle(
                        raw,
                        FileDispositionInfo,
                        (&disp as *const FILE_DISPOSITION_INFO).cast(),
                        size_of::<FILE_DISPOSITION_INFO>() as u32,
                    );
                }
                return Err(err);
            }
        };
    write_all_to_handle(raw, &request.content)?;
    Ok(HarnessSecureWriteResult {
        final_path,
        sha256: sha256_hex(&request.content),
        previous_sha256: None,
        bytes_written: request.content.len() as u64,
        created: true,
        snapshot_written: false,
    })
}

pub fn secure_delete_file(
    request: HarnessSecureDeleteRequest,
) -> Result<HarnessSecureDeleteResult, HarnessSecurityError> {
    let segments = validate_relative_workspace_path(&request.relative_path, false)?;
    let canonical_root = canonicalize_workspace_root(Path::new(&request.workspace_root))?;
    ensure_no_reparse_points_in_chain(&canonical_root, &segments, true)?;

    let mut target = PathBuf::from(&canonical_root);
    for seg in &segments {
        target.push(seg);
    }
    let wide = wide_extended_path(&target)?;
    let handle = unsafe {
        CreateFileW(
            wide.as_ptr(),
            DELETE | GENERIC_READ,
            0,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT,
            std::ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE || handle.is_null() {
        let code = unsafe { GetLastError() };
        return Err(win32_err(
            if code == ERROR_FILE_NOT_FOUND || code == ERROR_PATH_NOT_FOUND {
                "not-found"
            } else {
                "delete-failed"
            },
            "CreateFileW(DELETE)",
            code,
        ));
    }
    let owned = unsafe { OwnedHandle::from_raw_handle(handle.cast()) };
    let raw = owned.as_raw_handle().cast();
    let (final_path, _canonical_rel, _info) =
        verify_open_file_handle(raw, &canonical_root, &segments, false, false)?;
    let existing_bytes = read_all_from_handle(raw, 64 * 1024 * 1024)?;
    let existing_sha = sha256_hex(&existing_bytes);

    if let Some(expected) = request.precondition_sha256.as_deref() {
        if !expected.is_empty() && expected != existing_sha {
            return Err(HarnessSecurityError::new(
                "precondition-failed",
                "file content hash changed before delete (CAS failed)",
            ));
        }
    }
    let mut snapshot_written = false;
    if let Some(snap) = request.snapshot_path.as_deref() {
        write_snapshot_file(request.snapshot_root.as_deref(), snap, &existing_bytes)?;
        snapshot_written = true;
    }

    let disp = FILE_DISPOSITION_INFO { DeleteFile: true };
    if unsafe {
        SetFileInformationByHandle(
            raw,
            FileDispositionInfo,
            (&disp as *const FILE_DISPOSITION_INFO).cast(),
            size_of::<FILE_DISPOSITION_INFO>() as u32,
        )
    } == 0
    {
        return Err(win32_err(
            "delete-failed",
            "SetFileInformationByHandle(FileDispositionInfo)",
            unsafe { GetLastError() },
        ));
    }
    Ok(HarnessSecureDeleteResult {
        final_path,
        previous_sha256: existing_sha,
        snapshot_written,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unique_temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "nimi-harness-sec-{label}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn workspace_verification_preserves_the_selected_root_and_policy_spelling() {
        let root = unique_temp_dir("selected");
        let selected = root.join("Project");
        std::fs::create_dir(&selected).unwrap();
        std::fs::write(selected.join("Notes.txt"), b"notes").unwrap();
        let directory = verify_workspace_path(&selected, ".", true).unwrap();
        let file = verify_workspace_path(&selected, "notes.txt", false).unwrap();
        assert_eq!(directory.final_path, file.canonical_workspace_root);
        assert_eq!(file.relative_path, "Notes.txt");
        let protected = selected.join(".SSH").join("keys");
        std::fs::create_dir_all(&protected).unwrap();
        std::fs::write(protected.join("notes.txt"), b"fixture").unwrap();
        assert!(verify_workspace_path(&protected, "notes.txt", false).is_err());
        assert!(secure_read_file(&protected, "notes.txt", 64).is_err());
        assert!(list_workspace_directory(&selected, ".SSH").is_err());
        assert_eq!(list_workspace_directory(&selected, ".").unwrap().len(), 1);
        assert!(verify_workspace_path(
            &win32_extended_path(&selected).unwrap(),
            "notes.txt",
            false
        )
        .is_err());
        assert!(verify_segments_match_case_insensitive(&["Notes.txt".into()], "notes.txt").is_ok());
        assert!(verify_segments_match_case_insensitive(&["draft.txt".into()], "notes.txt").is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn directory_pin_lives_until_last_operation_and_reads_use_the_selected_object() {
        let root = unique_temp_dir("pinned");
        let folder = root.as_path().join("project");
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join("one.txt"), b"first object").unwrap();
        std::fs::write(root.join("original.txt"), b"another file").unwrap();
        std::fs::hard_link(root.join("original.txt"), folder.join("alias.txt")).unwrap();
        let canonical = canonicalize_workspace_root(root.as_path()).unwrap();
        std::fs::write(folder.join(".env"), b"SECRET=1").unwrap();
        let pins =
            pin_parent_directories(&canonical, &["project".to_owned()], false, false).unwrap();
        let renamed = root.as_path().join("archive");
        assert!(std::fs::rename(&folder, &renamed).is_err());
        let mut entries = list_workspace_directory(root.as_path(), "project").unwrap();
        entries.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(entries.len(), 2);
        assert_eq!(
            (&entries[0].0, entries[0].1, entries[0].2),
            (&"alias.txt".to_owned(), false, 12)
        );
        assert_eq!(
            (&entries[1].0, entries[1].1, entries[1].2),
            (&"one.txt".to_owned(), false, 12)
        );
        assert!(entries[1].3 > 0);
        let preview = secure_read_range(root.as_path(), "project/one.txt", 5, Some(6)).unwrap();
        assert_eq!(preview.content, b"objec");
        assert_eq!(preview.size_bytes, 12);
        drop(pins);
        std::fs::rename(folder, renamed).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn hardlink_inside_workspace_reads_freely_and_breaks_on_write_without_mutating_external_target()
    {
        let workspace = unique_temp_dir("ws");
        let outside = unique_temp_dir("out");
        let outside_file = outside.join("secret.txt");
        std::fs::write(&outside_file, b"TOP_SECRET").unwrap();
        let hardlink = workspace.join("linked.txt");
        std::fs::hard_link(&outside_file, &hardlink).unwrap();

        let read = secure_read_file(&workspace, "linked.txt", 1024).unwrap();
        assert_eq!(read.content, b"TOP_SECRET");
        assert_eq!(read.n_number_of_links, 2);

        let written = secure_write_file(HarnessSecureWriteRequest {
            workspace_root: workspace.to_string_lossy().into_owned(),
            relative_path: "linked.txt".to_string(),
            content: b"OVERWRITTEN".to_vec(),
            precondition_sha256: Some(read.sha256.clone()),
            allow_create: false,
            must_not_exist: false,
            snapshot_path: None,
            snapshot_root: None,
        })
        .unwrap();
        assert!(!written.created);
        assert_eq!(written.sha256, sha256_hex(b"OVERWRITTEN"));
        assert_eq!(std::fs::read(&outside_file).unwrap(), b"TOP_SECRET");
        let after_read = secure_read_file(&workspace, "linked.txt", 1024).unwrap();
        assert_eq!(after_read.content, b"OVERWRITTEN");
        assert_eq!(after_read.n_number_of_links, 1);

        // Also verify read-only hardlinked store file (FILE_ATTRIBUTE_READONLY, e.g. pnpm/Cargo)
        // performs break-on-write cleanly without mutating the external file's content OR attributes!
        let ro_outside = outside.join("ro-store.txt");
        std::fs::write(&ro_outside, b"READONLY_STORE_V1").unwrap();
        let mut ro_perms = std::fs::metadata(&ro_outside).unwrap().permissions();
        ro_perms.set_readonly(true);
        std::fs::set_permissions(&ro_outside, ro_perms).unwrap();
        let ro_hardlink = workspace.join("ro-linked.txt");
        std::fs::hard_link(&ro_outside, &ro_hardlink).unwrap();

        let ro_read = secure_read_file(&workspace, "ro-linked.txt", 1024).unwrap();
        assert_eq!(ro_read.content, b"READONLY_STORE_V1");
        assert_eq!(ro_read.n_number_of_links, 2);

        let ro_written = secure_write_file(HarnessSecureWriteRequest {
            workspace_root: workspace.to_string_lossy().into_owned(),
            relative_path: "ro-linked.txt".to_string(),
            content: b"WORKSPACE_WRITABLE_V2".to_vec(),
            precondition_sha256: Some(ro_read.sha256.clone()),
            allow_create: false,
            must_not_exist: false,
            snapshot_path: None,
            snapshot_root: None,
        })
        .unwrap();
        assert!(!ro_written.created);
        assert_eq!(std::fs::read(&ro_outside).unwrap(), b"READONLY_STORE_V1");
        assert!(std::fs::metadata(&ro_outside).unwrap().permissions().readonly());
        let ro_after = secure_read_file(&workspace, "ro-linked.txt", 1024).unwrap();
        assert_eq!(ro_after.content, b"WORKSPACE_WRITABLE_V2");
        assert_eq!(ro_after.n_number_of_links, 1);
        let ro_outside_info = {
            let wide_ro = wide_extended_path(&ro_outside).unwrap();
            let h = unsafe {
                CreateFileW(
                    wide_ro.as_ptr(),
                    0,
                    FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                    std::ptr::null(),
                    OPEN_EXISTING,
                    FILE_FLAG_OPEN_REPARSE_POINT,
                    std::ptr::null_mut(),
                )
            };
            assert_ne!(h, INVALID_HANDLE_VALUE);
            let owned = unsafe { OwnedHandle::from_raw_handle(h.cast()) };
            file_info_from_handle(owned.as_raw_handle().cast()).unwrap()
        };
        assert_eq!(
            ro_outside_info.nNumberOfLinks, 1,
            "staged old hardlink must be POSIX-unlinked without leaving extra link on read-only store file"
        );
        for entry in std::fs::read_dir(&workspace).unwrap() {
            let name = entry.unwrap().file_name().to_string_lossy().into_owned();
            assert!(
                !name.starts_with(".nimi-bow-"),
                "unexpected break-on-write staging residue: {name}"
            );
        }

        let mut rw_perms = std::fs::metadata(&ro_outside).unwrap().permissions();
        rw_perms.set_readonly(false);
        let _ = std::fs::set_permissions(&ro_outside, rw_perms);

        // Verify break-on-write works inside nested subdirectories where ancestors are
        // strictly FILE_SHARE_READ pinned and only the leaf parent shares write access.
        let nested_dir = workspace.join("sub").join("deep");
        std::fs::create_dir_all(&nested_dir).unwrap();
        let nested_outside = outside.join("nested-store.txt");
        std::fs::write(&nested_outside, b"NESTED_STORE_V1").unwrap();
        std::fs::hard_link(&nested_outside, nested_dir.join("nested-link.txt")).unwrap();
        let nested_written = secure_write_file(HarnessSecureWriteRequest {
            workspace_root: workspace.to_string_lossy().into_owned(),
            relative_path: "sub/deep/nested-link.txt".to_string(),
            content: b"NESTED_COPY_V2".to_vec(),
            precondition_sha256: Some(sha256_hex(b"NESTED_STORE_V1")),
            allow_create: false,
            must_not_exist: false,
            snapshot_path: None,
            snapshot_root: None,
        })
        .unwrap();
        assert!(!nested_written.created);
        assert_eq!(std::fs::read(&nested_outside).unwrap(), b"NESTED_STORE_V1");
        let nested_after = secure_read_file(&workspace, "sub/deep/nested-link.txt", 1024).unwrap();
        assert_eq!(nested_after.content, b"NESTED_COPY_V2");
        assert_eq!(nested_after.n_number_of_links, 1);

        // Verify share_write_leaf=true keeps ancestor directories non-write-shared while
        // preventing rename/delete on both ancestor and leaf directories.
        let canonical_ws = canonicalize_workspace_root(&workspace).unwrap();
        let leaf_pins = pin_parent_directories(
            &canonical_ws,
            &["sub".to_string(), "deep".to_string()],
            false,
            true,
        )
        .unwrap();
        assert!(std::fs::rename(workspace.join("sub"), workspace.join("sub-renamed")).is_err());
        assert!(std::fs::rename(&nested_dir, workspace.join("sub").join("deep-renamed")).is_err());
        let ancestor_wide = wide_extended_path(&workspace.join("sub")).unwrap();
        let ancestor_write = unsafe {
            CreateFileW(
                ancestor_wide.as_ptr(),
                GENERIC_WRITE,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                std::ptr::null_mut(),
            )
        };
        assert_eq!(
            ancestor_write, INVALID_HANDLE_VALUE,
            "ancestor directory must remain pinned with strict FILE_SHARE_READ"
        );
        drop(leaf_pins);

        let _ = std::fs::remove_dir_all(&workspace);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn break_on_write_closes_cas_mutation_and_relink_window_under_contention() {
        let workspace = unique_temp_dir("bow-cas-race");
        let outside = unique_temp_dir("bow-cas-store");

        // Verify concurrent mutation/relink attempts during repeated break-on-write operations
        // never corrupt the external hardlink, never bypass precondition_sha256, and leave no
        // `.nimi-bow-*` temp files behind.
        for round in 0..24u32 {
            let rel = format!("item-{round}.txt");
            let ws_file = workspace.join(&rel);
            let store_file = outside.join(format!("store-{round}.txt"));
            let initial = format!("STORE_INITIAL_{round}").into_bytes();
            let expected_sha = sha256_hex(&initial);
            std::fs::write(&store_file, &initial).unwrap();
            let mut perms = std::fs::metadata(&store_file).unwrap().permissions();
            perms.set_readonly(true);
            std::fs::set_permissions(&store_file, perms).unwrap();
            std::fs::hard_link(&store_file, &ws_file).unwrap();

            let stop = Arc::new(AtomicBool::new(false));
            let racer_stop = Arc::clone(&stop);
            let racer_target = ws_file.clone();
            let racer_moved = workspace.join(format!("moved-{round}.txt"));
            let racer_moved_for_thread = racer_moved.clone();
            let racer_alt = workspace.join(format!("alt-{round}.txt"));
            std::fs::write(&racer_alt, b"RACER_PLANTED").unwrap();
            let racer = std::thread::spawn(move || {
                while !racer_stop.load(Ordering::Relaxed) {
                    let _ = std::fs::OpenOptions::new().write(true).open(&racer_target);
                    if std::fs::rename(&racer_target, &racer_moved_for_thread).is_ok() {
                        let _ = std::fs::hard_link(&racer_alt, &racer_target);
                    }
                    std::thread::yield_now();
                }
            });

            let replacement = format!("WORKSPACE_REPLACED_{round}").into_bytes();
            let res = secure_write_file(HarnessSecureWriteRequest {
                workspace_root: workspace.to_string_lossy().into_owned(),
                relative_path: rel.clone(),
                content: replacement.clone(),
                precondition_sha256: Some(expected_sha),
                allow_create: false,
                must_not_exist: false,
                snapshot_path: None,
                snapshot_root: None,
            });
            stop.store(true, Ordering::Relaxed);
            racer.join().unwrap();

            // External read-only hardlink MUST remain untouched in all outcomes.
            assert_eq!(std::fs::read(&store_file).unwrap(), initial);
            assert!(std::fs::metadata(&store_file)
                .unwrap()
                .permissions()
                .readonly());
            if let Ok(written) = res {
                assert!(!written.created);
                assert_eq!(written.sha256, sha256_hex(&replacement));
                let ws_bytes = std::fs::read(&ws_file).ok();
                let moved_bytes = std::fs::read(&racer_moved).ok();
                assert!(
                    ws_bytes.as_deref() == Some(replacement.as_slice())
                        || moved_bytes.as_deref() == Some(replacement.as_slice()),
                    "successful break-on-write must have materialized replacement bytes"
                );
            } else {
                let err = res.unwrap_err();
                assert!(
                    matches!(
                        err.reason_code(),
                        "precondition-failed" | "write-failed" | "not-found"
                    ),
                    "unexpected error code under contention: {}",
                    err.reason_code()
                );
            }

            let mut rw = std::fs::metadata(&store_file).unwrap().permissions();
            rw.set_readonly(false);
            let _ = std::fs::set_permissions(&store_file, rw);
        }

        for entry in std::fs::read_dir(&workspace).unwrap() {
            let name = entry.unwrap().file_name().to_string_lossy().into_owned();
            assert!(
                !name.starts_with(".nimi-bow-"),
                "break-on-write left temp file behind: {name}"
            );
        }

        let _ = std::fs::remove_dir_all(&workspace);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn break_on_write_fails_closed_without_unlocked_path_replace_when_rename_ex_unsupported() {
        let workspace = unique_temp_dir("bow-cas-unsupported");
        let outside = unique_temp_dir("bow-cas-unsupported-store");

        for code in [
            ERROR_INVALID_FUNCTION,
            ERROR_INVALID_PARAMETER,
            ERROR_NOT_SUPPORTED,
        ] {
            let outside_file = outside.join(format!("store-{code}.txt"));
            let target_file = workspace.join(format!("target-{code}.txt"));
            let tmp_file = workspace.join(format!(".nimi-bow-test-{code}.tmp"));
            std::fs::write(&outside_file, b"ORIGINAL_STORE_CONTENT").unwrap();
            std::fs::hard_link(&outside_file, &target_file).unwrap();

            let target_wide = wide_extended_path(&target_file).unwrap();
            let owned_raw = unsafe {
                CreateFileW(
                    target_wide.as_ptr(),
                    GENERIC_READ | GENERIC_WRITE | DELETE,
                    FILE_SHARE_READ,
                    std::ptr::null(),
                    OPEN_EXISTING,
                    FILE_FLAG_OPEN_REPARSE_POINT,
                    std::ptr::null_mut(),
                )
            };
            assert_ne!(owned_raw, INVALID_HANDLE_VALUE);
            let owned = unsafe { OwnedHandle::from_raw_handle(owned_raw.cast()) };

            let tmp_wide = wide_extended_path(&tmp_file).unwrap();
            let tmp_raw = unsafe {
                CreateFileW(
                    tmp_wide.as_ptr(),
                    GENERIC_READ | GENERIC_WRITE | DELETE,
                    0,
                    std::ptr::null(),
                    CREATE_NEW,
                    FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT,
                    std::ptr::null_mut(),
                )
            };
            assert_ne!(tmp_raw, INVALID_HANDLE_VALUE);
            let tmp_owned = unsafe { OwnedHandle::from_raw_handle(tmp_raw.cast()) };
            write_all_to_handle(tmp_owned.as_raw_handle().cast(), b"REPLACEMENT_CONTENT").unwrap();

            let target_extended = win32_extended_path(&target_file).unwrap();
            let mut rename_calls = 0usize;
            let err = break_on_write_replace_with(
                owned,
                tmp_owned,
                &workspace,
                &target_extended,
                |_, _, _| {
                    rename_calls += 1;
                    // While stage fails, target must remain locked against concurrent write/delete.
                    let probe = unsafe {
                        CreateFileW(
                            target_wide.as_ptr(),
                            GENERIC_WRITE,
                            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                            std::ptr::null(),
                            OPEN_EXISTING,
                            FILE_FLAG_OPEN_REPARSE_POINT,
                            std::ptr::null_mut(),
                        )
                    };
                    assert_eq!(
                        probe, INVALID_HANDLE_VALUE,
                        "owned target handle must remain write-locked on unsupported stage"
                    );
                    Err(code)
                },
            )
            .expect_err("unsupported FileRenameInfoEx must fail closed without MoveFileExW fallback");

            assert_eq!(rename_calls, 1);
            assert_eq!(err.reason_code(), "cas-unsupported");
            assert!(
                !tmp_file.exists(),
                "temp staging file must be cleaned up on fail-closed error"
            );
            assert_eq!(
                std::fs::read(&target_file).unwrap(),
                b"ORIGINAL_STORE_CONTENT",
                "target file must remain completely untouched"
            );
            assert_eq!(
                std::fs::read(&outside_file).unwrap(),
                b"ORIGINAL_STORE_CONTENT",
                "external hardlink must remain completely untouched"
            );
            let after_read = secure_read_file(&workspace, &format!("target-{code}.txt"), 1024).unwrap();
            assert_eq!(after_read.n_number_of_links, 2);
        }

        let _ = std::fs::remove_dir_all(&workspace);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn secure_write_cas_snapshot_and_delete_round_trip() {
        let workspace = unique_temp_dir("cas");
        let snap_dir = unique_temp_dir("snap");
        let outside_dir = unique_temp_dir("snap-escape");
        let snap_file = snap_dir.join("before.bak");
        let escaped_snap = outside_dir.join("evil.bak");

        let created = secure_write_file(HarnessSecureWriteRequest {
            workspace_root: workspace.to_string_lossy().into_owned(),
            relative_path: "src/app.ts".to_string(),
            content: b"export const v = 1;\n".to_vec(),
            precondition_sha256: None,
            allow_create: true,
            must_not_exist: false,
            snapshot_path: None,
            snapshot_root: None,
        })
        .unwrap();
        assert!(created.created);
        assert_eq!(created.sha256, sha256_hex(b"export const v = 1;\n"));

        // Snapshot path escaping snapshot_root MUST fail closed before modifying file!
        let snap_escape = secure_write_file(HarnessSecureWriteRequest {
            workspace_root: workspace.to_string_lossy().into_owned(),
            relative_path: "src/app.ts".to_string(),
            content: b"export const v = 999;\n".to_vec(),
            precondition_sha256: Some(created.sha256.clone()),
            allow_create: false,
            must_not_exist: false,
            snapshot_path: Some(escaped_snap.to_string_lossy().into_owned()),
            snapshot_root: Some(snap_dir.to_string_lossy().into_owned()),
        })
        .unwrap_err();
        assert_eq!(snap_escape.reason_code(), "snapshot-escape");
        assert!(!escaped_snap.exists());

        // Snapshot path without snapshot_root MUST fail closed!
        let snap_no_root = secure_write_file(HarnessSecureWriteRequest {
            workspace_root: workspace.to_string_lossy().into_owned(),
            relative_path: "src/app.ts".to_string(),
            content: b"export const v = 888;\n".to_vec(),
            precondition_sha256: Some(created.sha256.clone()),
            allow_create: false,
            must_not_exist: false,
            snapshot_path: Some(snap_file.to_string_lossy().into_owned()),
            snapshot_root: None,
        })
        .unwrap_err();
        assert_eq!(snap_no_root.reason_code(), "snapshot-root-required");
        assert!(!snap_file.exists());

        // Wrong CAS precondition must fail without modifying file
        let mismatch = secure_write_file(HarnessSecureWriteRequest {
            workspace_root: workspace.to_string_lossy().into_owned(),
            relative_path: "src/app.ts".to_string(),
            content: b"export const v = 2;\n".to_vec(),
            precondition_sha256: Some("0000".to_string()),
            allow_create: false,
            must_not_exist: false,
            snapshot_path: Some(snap_file.to_string_lossy().into_owned()),
            snapshot_root: Some(snap_dir.to_string_lossy().into_owned()),
        })
        .unwrap_err();
        assert_eq!(mismatch.reason_code(), "precondition-failed");
        assert!(!snap_file.exists());

        // Matching CAS writes pre-write snapshot inside snapshot_root and updates file
        let updated = secure_write_file(HarnessSecureWriteRequest {
            workspace_root: workspace.to_string_lossy().into_owned(),
            relative_path: "src/app.ts".to_string(),
            content: b"export const v = 2;\n".to_vec(),
            precondition_sha256: Some(created.sha256.clone()),
            allow_create: false,
            must_not_exist: false,
            snapshot_path: Some(snap_file.to_string_lossy().into_owned()),
            snapshot_root: Some(snap_dir.to_string_lossy().into_owned()),
        })
        .unwrap();
        assert!(!updated.created);
        assert!(updated.snapshot_written);
        assert_eq!(std::fs::read(&snap_file).unwrap(), b"export const v = 1;\n");

        // must_not_exist MUST refuse to overwrite an existing file!
        let exists_err = secure_write_file(HarnessSecureWriteRequest {
            workspace_root: workspace.to_string_lossy().into_owned(),
            relative_path: "src/app.ts".to_string(),
            content: b"CLOBBERED\n".to_vec(),
            precondition_sha256: None,
            allow_create: true,
            must_not_exist: true,
            snapshot_path: None,
            snapshot_root: None,
        })
        .unwrap_err();
        assert_eq!(exists_err.reason_code(), "already-exists");

        // Directory verified with expect_directory=false must return is-directory (not open-failed)
        let dir_err = verify_workspace_path(&workspace, "src", false).unwrap_err();
        assert_eq!(dir_err.reason_code(), "is-directory");

        let read = secure_read_file(&workspace, "src/app.ts", 4096).unwrap();
        assert_eq!(read.content, b"export const v = 2;\n");
        assert_eq!(read.sha256, updated.sha256);

        let deleted = secure_delete_file(HarnessSecureDeleteRequest {
            workspace_root: workspace.to_string_lossy().into_owned(),
            relative_path: "src/app.ts".to_string(),
            precondition_sha256: Some(updated.sha256),
            snapshot_path: None,
            snapshot_root: None,
        })
        .unwrap();
        assert_eq!(deleted.previous_sha256, read.sha256);
        assert!(!workspace.join("src/app.ts").exists());

        // must_not_exist succeeds after deletion
        let restored = secure_write_file(HarnessSecureWriteRequest {
            workspace_root: workspace.to_string_lossy().into_owned(),
            relative_path: "src/app.ts".to_string(),
            content: b"export const v = 1;\n".to_vec(),
            precondition_sha256: None,
            allow_create: true,
            must_not_exist: true,
            snapshot_path: None,
            snapshot_root: None,
        })
        .unwrap();
        assert!(restored.created);
        assert_eq!(
            std::fs::read(workspace.join("src/app.ts")).unwrap(),
            b"export const v = 1;\n"
        );

        // Unicode length-changing case-fold characters (İ, K, ẞ, Ⱥ) must not panic or mis-slice
        let rel_i = canonical_relative_posix_win(r"C:\İroot", r"C:\İroot\sub\file.txt").unwrap();
        assert_eq!(rel_i, "sub/file.txt");
        let rel_s = canonical_relative_posix_win(r"C:\ẞroot", r"C:\ẞroot\a.txt").unwrap();
        assert_eq!(rel_s, "a.txt");
        // Win32 ordinal case compare does NOT fold Kelvin sign U+212A to ASCII 'k' or U+023A to U+2C65
        assert_eq!(
            canonical_relative_posix_win(r"C:\KȺȺ", r"C:\kⱥⱥ\escape.txt")
                .unwrap_err()
                .reason_code(),
            "workspace-escape"
        );
        verify_segments_match_case_insensitive(
            &["İ_dir".to_string(), "file.txt".to_string()],
            "İ_dir/FILE.txt",
        )
        .unwrap();

        // Sensitive .envrc and alias mismatch checks
        assert!(is_sensitive_relative_path(".envrc"));
        assert!(is_sensitive_relative_path(".env_local"));
        assert!(!is_sensitive_relative_path(".env.example"));
        assert_eq!(
            verify_segments_match_case_insensitive(&["PACKAG~1.JSO".to_string()], "package.json")
                .unwrap_err()
                .reason_code(),
            "path-alias-rejected"
        );

        let _ = std::fs::remove_dir_all(&workspace);
        let _ = std::fs::remove_dir_all(&snap_dir);
        let _ = std::fs::remove_dir_all(&outside_dir);
    }

    #[test]
    fn job_object_terminates_grandchild_processes_and_does_not_inherit_parent_env() {
        let workspace = unique_temp_dir("job");
        let system_root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string());
        let cmd_exe = PathBuf::from(&system_root).join(r"System32\cmd.exe");
        let mut minimal_env = BTreeMap::new();
        minimal_env.insert("SystemRoot".to_string(), system_root.clone());
        minimal_env.insert("NIMI_ALLOW_TEST".to_string(), "ok-visible".to_string());

        // 1. Verify parent environment is NOT inherited (e.g. PATH/USERNAME absent unless allowlisted).
        let env_check = run_job_process(HarnessJobProcessRequest {
            executable: cmd_exe.to_string_lossy().into_owned(),
            args: vec!["/C".to_string(), "set".to_string()],
            working_directory: workspace.to_string_lossy().into_owned(),
            env: minimal_env.clone(),
            timeout_ms: 10_000,
            max_output_bytes: 65536,
        })
        .unwrap();
        assert_eq!(env_check.exit_code, Some(0));
        assert_eq!(env_check.active_processes_remaining, 0);
        let env_stdout = String::from_utf8_lossy(&env_check.stdout);
        assert!(env_stdout.contains("NIMI_ALLOW_TEST=ok-visible"));
        assert!(!env_stdout.contains("USERPROFILE="));

        // 2. Spawn a child that launches a detached-style grandchild sleeping 30s; timeout at 400ms
        // must kill the entire Job tree and leave 0 active processes.
        let tree = run_job_process(HarnessJobProcessRequest {
            executable: cmd_exe.to_string_lossy().into_owned(),
            args: vec![
                "/C".to_string(),
                r"start /B C:\Windows\System32\ping.exe -n 30 127.0.0.1 >nul & C:\Windows\System32\ping.exe -n 30 127.0.0.1 >nul"
                    .to_string(),
            ],
            working_directory: workspace.to_string_lossy().into_owned(),
            env: minimal_env,
            timeout_ms: 400,
            max_output_bytes: 65536,
        })
        .unwrap();
        assert!(tree.timed_out);
        assert_eq!(tree.active_processes_remaining, 0);

        // 3. Real-time streaming output arrives before a long-running command finishes,
        // and poll_job_process reports live status accurately.
        let mut stream_env = BTreeMap::new();
        stream_env.insert("SystemRoot".to_string(), system_root);
        let stream_job = spawn_job_process(HarnessJobProcessRequest {
            executable: cmd_exe.to_string_lossy().into_owned(),
            args: vec![
                "/C".to_string(),
                "echo FIRST_WIN_STREAM & C:\\Windows\\System32\\ping.exe -n 2 127.0.0.1 >nul & echo FINAL_WIN_STREAM"
                    .to_string(),
            ],
            working_directory: workspace.to_string_lossy().into_owned(),
            env: stream_env,
            timeout_ms: 10_000,
            max_output_bytes: 65536,
        })
        .unwrap();
        let mut live_out = String::new();
        let mut saw_live = false;
        let stream_deadline = Instant::now() + Duration::from_secs(5);
        while Instant::now() < stream_deadline {
            let batch = read_job_output(&stream_job, 200);
            for chunk in batch.chunks {
                if chunk.stream == HarnessJobOutputStream::Stdout {
                    live_out.push_str(&String::from_utf8_lossy(&chunk.bytes));
                }
            }
            if live_out.contains("FIRST_WIN_STREAM") {
                let status = poll_job_process(&stream_job).unwrap();
                assert!(!status.exited);
                assert!(status.active_processes_remaining >= 1);
                saw_live = true;
                break;
            }
            if batch.eof {
                break;
            }
        }
        assert!(saw_live);
        let stream_done = wait_job_process(&stream_job, 10_000).unwrap();
        live_out.push_str(&String::from_utf8_lossy(&stream_done.stdout));
        assert_eq!(stream_done.exit_code, Some(0));
        assert_eq!(stream_done.active_processes_remaining, 0);
        assert!(live_out.contains("FINAL_WIN_STREAM"));

        let _ = std::fs::remove_dir_all(&workspace);
    }

    #[test]
    fn secure_write_and_snapshot_succeed_past_windows_max_path_260_chars() {
        let base = unique_temp_dir("longpath");
        let workspace = base.join("ws");
        std::fs::create_dir_all(&workspace).unwrap();
        std::fs::write(workspace.join("notes.txt"), b"original-v1").unwrap();

        // Build a deep snapshot directory so the snapshot file exceeds Windows MAX_PATH (260 chars).
        let mut snap_root = base.clone();
        for seg in [
            "app-hosts",
            "account-fixture-path-segment-001",
            "apps",
            "apphost-fixture-path-segment-001",
            "user-data",
            "harness",
            "4922e3d4-37c1-4654-b9b4-f2b8c9db1b6e",
            "snapshots",
            "b213cf0e-ae48-41bd-bcb0-65d4bd16f292",
        ] {
            snap_root.push(seg);
        }
        std::fs::create_dir_all(win32_extended_path(&snap_root).unwrap()).unwrap();
        let snap_path = snap_root.join("11111111-2222-3333-4444-555555555555.bak");
        assert!(
            snap_path.to_string_lossy().len() > 260,
            "test snapshot path must exceed MAX_PATH (got len={})",
            snap_path.to_string_lossy().len()
        );

        let written = secure_write_file(HarnessSecureWriteRequest {
            workspace_root: workspace.to_string_lossy().into_owned(),
            relative_path: "notes.txt".to_string(),
            content: b"updated-v2".to_vec(),
            precondition_sha256: None,
            allow_create: true,
            must_not_exist: false,
            snapshot_path: Some(snap_path.to_string_lossy().into_owned()),
            snapshot_root: Some(snap_root.to_string_lossy().into_owned()),
        })
        .unwrap();
        assert!(written.snapshot_written);
        assert_eq!(
            std::fs::read(win32_extended_path(&snap_path).unwrap()).unwrap(),
            b"original-v1"
        );
        let read_back = secure_read_file(&workspace, "notes.txt", 1024).unwrap();
        assert_eq!(read_back.content, b"updated-v2");

        let _ = std::fs::remove_dir_all(win32_extended_path(&base).unwrap());
    }
}
