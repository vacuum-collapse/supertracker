//! The few operating-system services the client needs, per platform: process existence,
//! crash classification, random bytes, the private directory, container process set-up.

use std::path::Path;
use std::process::{Child, Command, ExitStatus};

/// [`crate::ExitReason::Crashed`]'s `signal` for a memory access fault: `SIGSEGV` on Unix,
/// the exception code `STATUS_ACCESS_VIOLATION` (0xC0000005) on Windows.
#[cfg(unix)]
pub const CRASH_ACCESS_VIOLATION: i32 = libc::SIGSEGV;
/// [`crate::ExitReason::Crashed`]'s `signal` for an abort: `SIGABRT` on Unix; on Windows the
/// code Rust's `abort` (and the C runtime's fast fail) ends a process with,
/// `STATUS_STACK_BUFFER_OVERRUN` (0xC0000409).
#[cfg(unix)]
pub const CRASH_ABORT: i32 = libc::SIGABRT;
#[cfg(windows)]
pub const CRASH_ACCESS_VIOLATION: i32 = 0xC000_0005_u32 as i32;
#[cfg(windows)]
pub const CRASH_ABORT: i32 = 0xC000_0409_u32 as i32;

/// The signal (Unix) or exception code (Windows) a process died of, if it crashed.
#[cfg(unix)]
pub fn crash_signal(status: &ExitStatus) -> Option<i32> {
    std::os::unix::process::ExitStatusExt::signal(status)
}

/// The signal (Unix) or exception code (Windows) a process died of, if it crashed. On
/// Windows an unhandled exception ends a process with the exception code as its exit code;
/// those are NTSTATUS error values (top bits `11`), which no program uses as a plain code.
#[cfg(windows)]
pub fn crash_signal(status: &ExitStatus) -> Option<i32> {
    let code = status.code()?;
    ((code as u32) >= 0xC000_0000).then_some(code)
}

/// A readable name for a crash signal or exception code: ", SIGSEGV" (or "" if unknown).
pub fn crash_name(signal: i32) -> &'static str {
    #[cfg(unix)]
    {
        match signal {
            libc::SIGSEGV => ", SIGSEGV",
            libc::SIGABRT => ", SIGABRT",
            libc::SIGBUS => ", SIGBUS",
            libc::SIGILL => ", SIGILL",
            libc::SIGFPE => ", SIGFPE",
            libc::SIGKILL => ", SIGKILL",
            libc::SIGTRAP => ", SIGTRAP",
            _ => "",
        }
    }
    #[cfg(windows)]
    {
        match signal as u32 {
            0xC000_0005 => ", access violation",
            0xC000_0409 => ", abort (fast fail)",
            0xC000_001D => ", illegal instruction",
            0xC000_0094 => ", integer division by zero",
            0xC000_00FD => ", stack overflow",
            0xC000_0374 => ", heap corruption",
            0x8000_0003 => ", breakpoint",
            0xC000_0006 => ", in-page error",
            _ => "",
        }
    }
}

/// How a crash is printed: "signal 11, SIGSEGV" / "exception 0xC0000005, access violation".
pub fn describe_crash(signal: i32) -> String {
    if cfg!(windows) {
        format!("exception {:#010X}{}", signal as u32, crash_name(signal))
    } else {
        format!("signal {signal}{}", crash_name(signal))
    }
}

/// Whether a process with this id exists (false only when it certainly does not).
pub fn process_exists(pid: u32) -> bool {
    #[cfg(unix)]
    {
        let Ok(pid) = i32::try_from(pid) else { return false };
        // SAFETY: signal 0 only checks for the existence of the process.
        let gone =
            unsafe { libc::kill(pid, 0) } != 0 && std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH);
        !gone
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_INVALID_PARAMETER, STILL_ACTIVE};
        use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
        // SAFETY: plain process query; the handle is closed below.
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if handle.is_null() {
                // No such process; any other failure (access denied) means it exists.
                return GetLastError() != ERROR_INVALID_PARAMETER;
            }
            let mut code = 0u32;
            let ok = GetExitCodeProcess(handle, &mut code);
            CloseHandle(handle);
            ok == 0 || code == STILL_ACTIVE as u32
        }
    }
}

/// Fills `buf` from the system's cryptographic random source. False if that failed.
pub fn random_bytes(buf: &mut [u8]) -> bool {
    #[cfg(unix)]
    {
        use std::io::Read;
        std::fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(buf)).is_ok()
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::Security::Cryptography::{BCryptGenRandom, BCRYPT_USE_SYSTEM_PREFERRED_RNG};
        // SAFETY: `buf` is valid for its length; the system-preferred generator needs no handle.
        unsafe {
            BCryptGenRandom(std::ptr::null_mut(), buf.as_mut_ptr(), buf.len() as u32, BCRYPT_USE_SYSTEM_PREFERRED_RNG)
                == 0
        }
    }
}

/// Creates the private directory: mode 0700 on Unix; on Windows the temporary folder is
/// already private to the user (its access list is inherited).
pub fn create_private_dir(dir: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new().mode(0o700).create(dir)
    }
    #[cfg(windows)]
    {
        std::fs::create_dir(dir)
    }
}

/// Longest private directory path that leaves room for a socket name in `sockaddr_un`
/// (104 bytes on macOS, 108 on Linux and Windows).
#[cfg(unix)]
pub const MAX_PRIVATE_DIR_LEN: usize = 100 - 24;
/// Longest private directory path that leaves room for a socket name in `sockaddr_un`
/// (108 bytes on Windows; the names are at most 16 bytes, `c<container>-<n>.sock`).
#[cfg(windows)]
pub const MAX_PRIVATE_DIR_LEN: usize = 107 - 17;

/// Prepares the command that starts a container. Windows: no console window (the container
/// is a console program; started from a windowed host it would otherwise open one).
pub fn configure_container_command(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(unix)]
    let _ = command;
}

/// Ties a container to this process's lifetime beyond the control socket. Windows: every
/// container joins one job object whose last handle this process holds, with "kill on job
/// close", so the system ends the containers when the host ends, however it ends. (Unix:
/// the container's I/O thread sees the socket close and exits.)
pub fn adopt_container(child: &Child) {
    #[cfg(windows)]
    job::assign(child);
    #[cfg(unix)]
    let _ = child;
}

#[cfg(windows)]
mod job {
    use std::os::windows::io::AsRawHandle;
    use std::sync::OnceLock;

    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    struct Job(usize);

    fn job() -> Option<usize> {
        static JOB: OnceLock<Option<Job>> = OnceLock::new();
        JOB.get_or_init(|| {
            // SAFETY: an unnamed job object, not inheritable; its handle lives as long as the
            // process (it is never closed: closing it would end every container).
            unsafe {
                let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if handle.is_null() {
                    return None;
                }
                let mut limits: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let ok = SetInformationJobObject(
                    handle,
                    JobObjectExtendedLimitInformation,
                    (&limits as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                if ok == 0 {
                    return None;
                }
                Some(Job(handle as usize))
            }
        })
        .as_ref()
        .map(|job| job.0)
    }

    pub fn assign(child: &std::process::Child) {
        if let Some(job) = job() {
            // SAFETY: valid job and process handles. Failure (a host in a job that forbids
            // nesting, on old systems) leaves only the socket-based clean-up, as on Unix.
            unsafe { AssignProcessToJobObject(job as _, child.as_raw_handle()) };
        }
    }
}

/// Windows: folders the private socket directory may go in, in order of preference (see
/// `spawn::create_private_dir`).
#[cfg(windows)]
pub fn socket_base_candidates(socket_dir: Option<&std::path::PathBuf>) -> Vec<std::path::PathBuf> {
    use std::path::PathBuf;
    let mut candidates = Vec::new();
    let mut add = |path: PathBuf| {
        if let Some(short) = short_path(&path) {
            candidates.push(path);
            candidates.push(short);
        } else {
            candidates.push(path);
        }
    };
    if let Some(dir) = socket_dir {
        add(dir.clone());
    }
    add(std::env::temp_dir());
    let program_data = std::env::var_os("ProgramData").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("C:\\ProgramData"));
    candidates.push(program_data.join("SuperTracker").join("sockets"));
    candidates
}

/// The short (8.3) form of an existing path, if the volume has short names.
#[cfg(windows)]
fn short_path(path: &Path) -> Option<std::path::PathBuf> {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use windows_sys::Win32::Storage::FileSystem::GetShortPathNameW;
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
    let mut buffer = vec![0u16; 1024];
    // SAFETY: NUL-terminated input; output buffer of the size passed.
    let len = unsafe { GetShortPathNameW(wide.as_ptr(), buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    (len > 0 && len < buffer.len()).then(|| std::path::PathBuf::from(std::ffi::OsString::from_wide(&buffer[..len])))
}
