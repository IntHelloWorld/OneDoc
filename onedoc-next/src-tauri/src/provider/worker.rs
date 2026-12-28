use super::{
    protocol::Post, Outcome, AUTH, CANCELLED, CONNECTION, HTTP, MAX_RESPONSE, RATE_LIMIT, RESPONSE,
    TIMEOUT,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::ffi::OsString;
use std::io::{Read, Write};
use std::os::windows::{
    ffi::OsStringExt,
    io::{AsRawHandle, FromRawHandle, OwnedHandle},
    process::CommandExt,
};
use std::path::PathBuf;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use windows_sys::Win32::System::{
    JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    },
    SystemInformation::GetSystemDirectoryW,
    Threading::CREATE_NO_WINDOW,
};

fn system_directory() -> Outcome<PathBuf> {
    let mut buffer = [0u16; 32768];
    // SAFETY: buffer is writable for the advertised number of UTF-16 units.
    let n = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    if n == 0 || n >= buffer.len() {
        return Err(CONNECTION);
    }
    Ok(PathBuf::from(OsString::from_wide(&buffer[..n])))
}

// The app holds the sole handle to an anonymous job. Normal cancellation and
// an unexpected desktop exit both terminate this worker, never a shared PID.
fn new_job() -> Outcome<OwnedHandle> {
    // SAFETY: no name or inherited handle. On success we own exactly one
    // valid kernel handle, closed by OwnedHandle on all return paths.
    let raw = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
    if raw.is_null() {
        return Err(CONNECTION);
    }
    // SAFETY: raw is the new handle returned above and has not been wrapped.
    let job = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    // SAFETY: the OS reads this initialized structure within the call. The
    // pointer, size and information class refer to the same Windows ABI type.
    let ok = unsafe {
        SetInformationJobObject(
            job.as_raw_handle(),
            JobObjectExtendedLimitInformation,
            std::ptr::from_ref(&info).cast(),
            std::mem::size_of_val(&info) as u32,
        )
    };
    if ok == 0 {
        return Err(CONNECTION);
    }
    Ok(job)
}

fn launch() -> Outcome<(Child, OwnedHandle)> {
    let job = new_job()?;
    let directory = system_directory()?;
    let root = directory.parent().ok_or(CONNECTION)?;
    let ps = directory.join(r"WindowsPowerShell\v1.0");
    let script: Vec<u8> = include_str!("chat.ps1")
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    let mut child = Command::new(ps.join("powershell.exe"))
        .creation_flags(CREATE_NO_WINDOW)
        .current_dir(&directory)
        .env_clear()
        .env("SystemRoot", root)
        .env("windir", root)
        .env("Path", &directory)
        .env("PSModulePath", ps.join("Modules"))
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
        ])
        .arg(STANDARD.encode(script))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| CONNECTION)?;

    // SAFETY: both handles are live for this call. Assignment precedes any
    // write to stdin. A worker outside this job receives no credentials.
    if unsafe { AssignProcessToJobObject(job.as_raw_handle(), child.as_raw_handle()) } == 0 {
        child
            .kill()
            .and_then(|()| child.wait())
            .map_err(|_| CONNECTION)?;
        return Err(CONNECTION);
    }
    Ok((child, job))
}

fn wait(child: &mut Child, cancelled: &AtomicBool, deadline: Instant) -> Outcome<ExitStatus> {
    loop {
        if cancelled.load(Ordering::Acquire) {
            return Err(CANCELLED);
        }
        if Instant::now() >= deadline {
            return Err(TIMEOUT);
        }
        if let Some(status) = child.try_wait().map_err(|_| CONNECTION)? {
            return Ok(status);
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

pub(super) fn post(request: &Post, cancelled: &AtomicBool, limit: Duration) -> Outcome<Vec<u8>> {
    let deadline = Instant::now() + limit;
    let (mut child, job) = launch()?;
    std::thread::scope(move |scope| {
        let mut stdin = child.stdin.take().ok_or(CONNECTION)?;
        let stdout = child.stdout.take().ok_or(CONNECTION)?;
        // Drain both pipes concurrently so the wall timeout covers blocked
        // writes and reads, including a server that sends a byte at a time.
        let input = scope.spawn(move || -> std::io::Result<()> {
            writeln!(stdin, "{}", request.url)?;
            writeln!(stdin, "{}", request.api_key.as_deref().unwrap_or(""))?;
            writeln!(stdin, "{}", STANDARD.encode(&request.body))?;
            writeln!(stdin, "{MAX_RESPONSE}")
        });
        let output = scope.spawn(move || -> std::io::Result<Vec<u8>> {
            let mut bytes = Vec::new();
            stdout
                .take((MAX_RESPONSE + 1) as u64)
                .read_to_end(&mut bytes)?;
            Ok(bytes)
        });
        let result = wait(&mut child, cancelled, deadline);
        drop(job);
        if result.is_err() {
            child.wait().map_err(|_| CONNECTION)?;
        }
        let sent = input.join().map_err(|_| CONNECTION)?;
        let received = output.join().map_err(|_| CONNECTION)?;
        match result?.code() {
            Some(0) => {
                sent.map_err(|_| CONNECTION)?;
                received.map_err(|_| CONNECTION)
            }
            Some(10) => Err(AUTH),
            Some(11) => Err(RATE_LIMIT),
            Some(12) => Err(HTTP),
            Some(13) => Err(RESPONSE),
            _ => Err(CONNECTION),
        }
    })
}
