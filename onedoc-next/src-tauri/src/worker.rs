use std::ffi::OsString;
use std::io;
use std::os::windows::{
    ffi::OsStringExt,
    io::{AsRawHandle, FromRawHandle, OwnedHandle},
};
use std::path::PathBuf;
use std::process::{Child, Command};
use windows_sys::Win32::System::{
    JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    },
    SystemInformation::GetSystemDirectoryW,
};

pub fn system_directory() -> io::Result<PathBuf> {
    let mut buffer = [0u16; 32768];
    // SAFETY: buffer is writable for the advertised number of UTF-16 units.
    let n = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    if n == 0 || n >= buffer.len() {
        return Err(io::Error::last_os_error());
    }
    Ok(PathBuf::from(OsString::from_wide(&buffer[..n])))
}

// The app holds the sole handle to an anonymous job. Normal cancellation and
// an unexpected desktop exit both terminate this worker, never a shared PID.
fn new_job() -> io::Result<OwnedHandle> {
    // SAFETY: no name or inherited handle. On success we own exactly one
    // valid kernel handle, closed by OwnedHandle on all return paths.
    let raw = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
    if raw.is_null() {
        return Err(io::Error::last_os_error());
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
        return Err(io::Error::last_os_error());
    }
    Ok(job)
}

pub fn spawn(command: &mut Command) -> io::Result<(Child, OwnedHandle)> {
    let job = new_job()?;
    let mut child = command.spawn()?;
    // SAFETY: both handles are live for this call. Never expose the pipes
    // until the child belongs to this application's private kill-on-close job.
    if unsafe { AssignProcessToJobObject(job.as_raw_handle(), child.as_raw_handle()) } == 0 {
        let error = io::Error::last_os_error();
        child.kill()?;
        child.wait()?;
        return Err(error);
    }
    Ok((child, job))
}
