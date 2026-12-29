use super::{
    protocol::Post, Outcome, AUTH, CANCELLED, CONNECTION, HTTP, MAX_RESPONSE, RATE_LIMIT, RESPONSE,
    TIMEOUT,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use std::io::{Read, Write};
use std::os::windows::{io::OwnedHandle, process::CommandExt};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use windows_sys::Win32::System::Threading::CREATE_NO_WINDOW;

fn launch() -> Outcome<(Child, OwnedHandle)> {
    let directory = crate::worker::system_directory().map_err(|_| CONNECTION)?;
    let root = directory.parent().ok_or(CONNECTION)?;
    let ps = directory.join(r"WindowsPowerShell\v1.0");
    let script: Vec<u8> = include_str!("chat.ps1")
        .encode_utf16()
        .flat_map(u16::to_le_bytes)
        .collect();
    let mut command = Command::new(ps.join("powershell.exe"));
    command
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
        .stderr(Stdio::null());
    crate::worker::spawn(&mut command).map_err(|_| CONNECTION)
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
