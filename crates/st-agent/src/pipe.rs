//! The control endpoint on Windows: a local named pipe that only this user can open.
//!
//! Why a named pipe and not an AF_UNIX socket (which Windows 10 also has): a pipe is created with
//! its own security descriptor, so "only this user" does not depend on the permissions of the
//! folder it lives in; `PIPE_REJECT_REMOTE_CLIENTS` keeps it off the network; the first instance
//! is created with `FILE_FLAG_FIRST_PIPE_INSTANCE`, so a pipe another program (or another user)
//! made first under the same name is refused instead of joined; and both ends can ask for the
//! other's process (`GetNamedPipeClientProcessId`, `GetNamedPipeServerProcessId`), which plays the
//! part of the peer credentials on Unix. A pipe disappears with its last handle, so there is no
//! stale file to replace; a name still held by the connections of a listener that was closed
//! (AI control turned off and on while a client keeps its end) is joined again, after checking
//! that nobody listens on it and that the pipe belongs to this user. The bytes on the pipe are the same JSON lines as on the Unix socket.
//!
//! The endpoint is `\\.\pipe\SuperTracker-<hash>`: a path given as the endpoint (the support
//! folder's `control.sock`, or `SUPERTRACKER_CONTROL_SOCKET`) is hashed into a pipe name, unless
//! it is a pipe name already.
//!
//! All I/O is overlapped, so a read or write can time out and [`Channel::close`] can stop one that
//! another thread is waiting in.

use std::ffi::c_void;
use std::io;
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{
    LocalFree, ERROR_ACCESS_DENIED, ERROR_BROKEN_PIPE, ERROR_FILE_NOT_FOUND, ERROR_INSUFFICIENT_BUFFER, ERROR_IO_PENDING, ERROR_NO_DATA,
    ERROR_OPERATION_ABORTED, ERROR_PIPE_BUSY, ERROR_PIPE_CONNECTED, ERROR_PIPE_NOT_CONNECTED, GENERIC_READ, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE,
    WAIT_OBJECT_0, WAIT_TIMEOUT,
};
use windows_sys::Win32::Security::Authorization::{ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1};
use windows_sys::Win32::Security::{EqualSid, GetTokenInformation, TokenUser, PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES, TOKEN_QUERY, TOKEN_USER};
use windows_sys::Win32::Storage::FileSystem::{
    CreateFileW, ReadFile, WriteFile, FILE_FLAG_FIRST_PIPE_INSTANCE, FILE_FLAG_OVERLAPPED, OPEN_EXISTING, PIPE_ACCESS_DUPLEX, SECURITY_IDENTIFICATION,
    SECURITY_SQOS_PRESENT,
};
use windows_sys::Win32::System::Pipes::{
    ConnectNamedPipe, CreateNamedPipeW, DisconnectNamedPipe, GetNamedPipeClientProcessId, GetNamedPipeServerProcessId, WaitNamedPipeW,
    PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_UNLIMITED_INSTANCES, PIPE_WAIT,
};
use windows_sys::Win32::System::Threading::{
    CreateEventW, GetCurrentProcess, OpenProcess, OpenProcessToken, SetEvent, WaitForMultipleObjects, WaitForSingleObject, INFINITE,
    PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};

use super::{Channel, Listener};
use crate::ControlError;

const BUFFER_BYTES: u32 = 64 * 1024;
/// How long `listen` keeps trying to add an instance to a pipe whose name is still held.
const NAME_PATIENCE: Duration = Duration::from_millis(600);

/// The pipe name for an endpoint path.
pub fn pipe_name(path: &Path) -> String {
    let text = path.to_string_lossy();
    if text.len() > 9 && text[..9].eq_ignore_ascii_case(r"\\.\pipe\") {
        text.into_owned()
    } else {
        format!(r"\\.\pipe\SuperTracker-{}", crate::fnv1a(&text))
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

fn owned(handle: HANDLE) -> io::Result<OwnedHandle> {
    if handle.is_null() || handle == INVALID_HANDLE_VALUE {
        Err(io::Error::last_os_error())
    } else {
        // SAFETY: a valid handle that nothing else owns.
        Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
    }
}

fn raw(handle: &OwnedHandle) -> HANDLE {
    handle.as_raw_handle() as HANDLE
}

/// A manual-reset event, not signalled.
fn event() -> io::Result<OwnedHandle> {
    // SAFETY: no security attributes, no name.
    owned(unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) })
}

/// The user (SID) a process runs as; `None` for this process means the current one.
fn user_of(process: Option<u32>) -> Option<Vec<u8>> {
    // SAFETY: plain Win32 calls; every handle opened here is owned and closed by `OwnedHandle`,
    // and the token information is read into a buffer of the size the system asked for.
    unsafe {
        let process_handle = match process {
            Some(pid) => Some(owned(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)).ok()?),
            None => None,
        };
        let target = process_handle.as_ref().map(raw).unwrap_or_else(|| GetCurrentProcess());
        let mut token: HANDLE = std::ptr::null_mut();
        if OpenProcessToken(target, TOKEN_QUERY, &mut token) == 0 {
            return None;
        }
        let token = owned(token).ok()?;
        token_user(&token)
    }
}

/// The user (SID) of an access token.
fn token_user(token: &OwnedHandle) -> Option<Vec<u8>> {
    // SAFETY: the token information is read into a buffer of the size the system asked for.
    unsafe {
        let mut length = 0u32;
        GetTokenInformation(raw(token), TokenUser, std::ptr::null_mut(), 0, &mut length);
        if io::Error::last_os_error().raw_os_error() != Some(ERROR_INSUFFICIENT_BUFFER as i32) || length == 0 {
            return None;
        }
        // u64 elements keep the TOKEN_USER at the alignment it needs.
        let mut buffer = vec![0u64; (length as usize).div_ceil(8)];
        if GetTokenInformation(raw(token), TokenUser, buffer.as_mut_ptr().cast(), length, &mut length) == 0 {
            return None;
        }
        let user = &*(buffer.as_ptr() as *const TOKEN_USER);
        let sid = user.User.Sid;
        let size = windows_sys::Win32::Security::GetLengthSid(sid) as usize;
        Some(std::slice::from_raw_parts(sid as *const u8, size).to_vec())
    }
}

/// Whether a SID is this process's user.
fn is_me(sid: &[u8]) -> bool {
    // SAFETY: both buffers hold complete SIDs as the system returned them.
    user_of(None).is_some_and(|mine| unsafe { EqualSid(mine.as_ptr() as *mut c_void, sid.as_ptr() as *mut c_void) != 0 })
}

/// Whether process `pid` runs as this process's user: `None` when that cannot be told from here.
/// A process at a higher integrity level (an elevated one, while this one is not) does not let a
/// lower one read its token, whoever runs it.
fn process_is_me(pid: u32) -> Option<bool> {
    user_of(Some(pid)).map(|sid| is_me(&sid))
}

/// True when process `pid` certainly runs as the same user as this process.
#[cfg(test)]
fn same_user(pid: u32) -> bool {
    process_is_me(pid) == Some(true)
}

/// Whether the client of a server instance runs as this user, read from its own token through
/// impersonation (at identification level: the client allows no more). Works across integrity
/// levels. Windows allows it only once data has come from the client.
fn client_is_me(instance: HANDLE) -> bool {
    use windows_sys::Win32::Security::RevertToSelf;
    use windows_sys::Win32::System::Pipes::ImpersonateNamedPipeClient;
    use windows_sys::Win32::System::Threading::{GetCurrentThread, OpenThreadToken};
    // SAFETY: impersonation on this thread for the length of one token query, reverted at once;
    // the token handle is owned.
    unsafe {
        if ImpersonateNamedPipeClient(instance) == 0 {
            return false;
        }
        let mut token: HANDLE = std::ptr::null_mut();
        let opened = OpenThreadToken(GetCurrentThread(), TOKEN_QUERY, 1, &mut token);
        RevertToSelf();
        opened != 0 && owned(token).ok().and_then(|token| token_user(&token)).is_some_and(|sid| is_me(&sid))
    }
}

/// A security descriptor that gives this user full access and nobody else any.
struct UserOnly(PSECURITY_DESCRIPTOR);

impl UserOnly {
    fn new() -> io::Result<UserOnly> {
        let mut sid = user_of(None).ok_or_else(|| io::Error::other("the current user is unknown"))?;
        // SAFETY: `sid` is a valid SID; the string the system allocates is released with LocalFree.
        let sid_text = unsafe {
            let mut text: *mut u16 = std::ptr::null_mut();
            if ConvertSidToStringSidW(sid.as_mut_ptr() as *mut c_void, &mut text) == 0 {
                return Err(io::Error::last_os_error());
            }
            let length = (0..).take_while(|&index| *text.add(index) != 0).count();
            let value = String::from_utf16_lossy(std::slice::from_raw_parts(text, length));
            LocalFree(text as *mut c_void);
            value
        };
        // Owner: the user. A protected DACL with one entry: generic all for the user.
        let sddl = wide(&format!("O:{sid_text}D:P(A;;GA;;;{sid_text})"));
        let mut descriptor: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
        // SAFETY: a valid, NUL-terminated SDDL string; the descriptor is released in Drop.
        if unsafe { ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl.as_ptr(), SDDL_REVISION_1, &mut descriptor, std::ptr::null_mut()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(UserOnly(descriptor))
    }
}

impl Drop for UserOnly {
    fn drop(&mut self) {
        // SAFETY: allocated by ConvertStringSecurityDescriptorToSecurityDescriptorW.
        unsafe { LocalFree(self.0) };
    }
}

/// Creates one server instance of the pipe.
fn instance(name: &[u16], first: bool, security: &UserOnly) -> io::Result<OwnedHandle> {
    let attributes = SECURITY_ATTRIBUTES { nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: security.0, bInheritHandle: 0 };
    let open_mode = PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | if first { FILE_FLAG_FIRST_PIPE_INSTANCE } else { 0 };
    // SAFETY: a NUL-terminated name and security attributes that outlive the call.
    owned(unsafe {
        CreateNamedPipeW(
            name.as_ptr(),
            open_mode,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            PIPE_UNLIMITED_INSTANCES,
            BUFFER_BYTES,
            BUFFER_BYTES,
            0,
            &attributes,
        )
    })
}

/// One overlapped operation: its OVERLAPPED and its event, which must outlive the operation.
struct Operation {
    overlapped: Box<OVERLAPPED>,
    _event: OwnedHandle,
}

impl Operation {
    fn new() -> io::Result<Operation> {
        let event = event()?;
        // SAFETY: an all-zero OVERLAPPED is valid (offsets 0, no result yet).
        let mut overlapped: Box<OVERLAPPED> = Box::new(unsafe { std::mem::zeroed() });
        overlapped.hEvent = raw(&event);
        Ok(Operation { overlapped, _event: event })
    }

    fn pointer(&mut self) -> *mut OVERLAPPED {
        &mut *self.overlapped
    }

    fn event(&self) -> HANDLE {
        self.overlapped.hEvent
    }

    /// Waits for the operation on `handle` that was started with this OVERLAPPED. On timeout the
    /// operation is cancelled and its end awaited, so the OVERLAPPED is free again either way.
    /// Returns the transferred byte count, or the error (`TimedOut` after a timeout).
    fn finish(&mut self, handle: HANDLE, timeout: Option<Duration>) -> io::Result<u32> {
        let milliseconds = timeout.map_or(INFINITE, |timeout| timeout.as_millis().clamp(1, u128::from(INFINITE - 1)) as u32);
        // SAFETY: the event belongs to this operation.
        let waited = unsafe { WaitForSingleObject(self.event(), milliseconds) };
        let timed_out = waited == WAIT_TIMEOUT;
        if timed_out {
            // SAFETY: cancels only this operation; the wait below lets it end.
            unsafe { CancelIoEx(handle, self.pointer()) };
        }
        let mut transferred = 0u32;
        // SAFETY: `wait = TRUE` returns only once the operation has ended.
        if unsafe { GetOverlappedResult(handle, self.pointer(), &mut transferred, 1) } != 0 {
            return Ok(transferred);
        }
        let error = io::Error::last_os_error();
        if timed_out && error.raw_os_error() == Some(ERROR_OPERATION_ABORTED as i32) {
            return Err(io::Error::new(io::ErrorKind::TimedOut, "the control pipe timed out"));
        }
        Err(error)
    }
}

/// One end of a connection (the application's instance or a client's handle).
struct PipeChannel {
    handle: OwnedHandle,
    /// The application's instance (true) or a client's handle.
    server: bool,
    /// The application's instance: whether its client is known to run as this user. When the
    /// client's process could not be read at the connection, the first bytes it sends settle it.
    verified: AtomicBool,
    closed: AtomicBool,
    read_timeout: Mutex<Option<Duration>>,
    write_timeout: Mutex<Option<Duration>>,
}

impl PipeChannel {
    fn new(handle: OwnedHandle, server: bool) -> PipeChannel {
        PipeChannel { handle, server, verified: AtomicBool::new(!server), closed: AtomicBool::new(false), read_timeout: Mutex::new(None), write_timeout: Mutex::new(None) }
    }

    fn handle(&self) -> HANDLE {
        raw(&self.handle)
    }

    /// After an operation was started: a `close` that came meanwhile must still stop it (its own
    /// CancelIoEx may have run before the operation existed).
    fn cancel_if_closed(&self, operation: &mut Operation) {
        if self.closed.load(Ordering::SeqCst) {
            // SAFETY: cancels only this operation.
            unsafe { CancelIoEx(self.handle(), operation.pointer()) };
        }
    }

    fn timeout(setting: &Mutex<Option<Duration>>) -> Option<Duration> {
        *setting.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

fn is_end_of_stream(error: &io::Error) -> bool {
    matches!(error.raw_os_error().map(|code| code as u32), Some(ERROR_BROKEN_PIPE | ERROR_PIPE_NOT_CONNECTED | ERROR_NO_DATA))
}

impl Channel for PipeChannel {
    fn read(&self, buffer: &mut [u8]) -> io::Result<usize> {
        if self.closed.load(Ordering::SeqCst) {
            return Ok(0);
        }
        let mut operation = Operation::new()?;
        let length = buffer.len().min(u32::MAX as usize) as u32;
        // SAFETY: the buffer and the OVERLAPPED outlive the operation: `finish` waits for its end.
        let started = unsafe { ReadFile(self.handle(), buffer.as_mut_ptr(), length, std::ptr::null_mut(), operation.pointer()) };
        if started == 0 {
            let error = io::Error::last_os_error();
            if error.raw_os_error() != Some(ERROR_IO_PENDING as i32) {
                return if is_end_of_stream(&error) { Ok(0) } else { Err(error) };
            }
        }
        self.cancel_if_closed(&mut operation);
        match operation.finish(self.handle(), PipeChannel::timeout(&self.read_timeout)) {
            Ok(count) if count > 0 && !self.verified.load(Ordering::SeqCst) => {
                if client_is_me(self.handle()) {
                    self.verified.store(true, Ordering::SeqCst);
                    Ok(count as usize)
                } else {
                    // Another user: nothing it sent is used.
                    self.close();
                    Ok(0)
                }
            }
            Ok(count) => Ok(count as usize),
            Err(error) if is_end_of_stream(&error) => Ok(0),
            Err(error) if self.closed.load(Ordering::SeqCst) && error.raw_os_error() == Some(ERROR_OPERATION_ABORTED as i32) => Ok(0),
            Err(error) => Err(error),
        }
    }

    fn write_all(&self, mut bytes: &[u8]) -> io::Result<()> {
        let timeout = PipeChannel::timeout(&self.write_timeout);
        while !bytes.is_empty() {
            if self.closed.load(Ordering::SeqCst) {
                return Err(io::Error::new(io::ErrorKind::BrokenPipe, "the control connection is closed"));
            }
            let mut operation = Operation::new()?;
            let length = bytes.len().min(BUFFER_BYTES as usize) as u32;
            // SAFETY: as in `read`.
            let started = unsafe { WriteFile(self.handle(), bytes.as_ptr(), length, std::ptr::null_mut(), operation.pointer()) };
            if started == 0 {
                let error = io::Error::last_os_error();
                if error.raw_os_error() != Some(ERROR_IO_PENDING as i32) {
                    return Err(error);
                }
            }
            self.cancel_if_closed(&mut operation);
            let written = operation.finish(self.handle(), timeout)?;
            if written == 0 {
                return Err(io::Error::new(io::ErrorKind::WriteZero, "the control pipe took no bytes"));
            }
            bytes = &bytes[written as usize..];
        }
        Ok(())
    }

    fn set_read_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
        *self.read_timeout.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = timeout;
        Ok(())
    }

    fn set_write_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
        *self.write_timeout.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = timeout;
        Ok(())
    }

    fn close(&self) {
        // The handle itself stays open until the last reference is dropped, so a thread that is
        // still using it never touches an unrelated handle that reused the value. The application
        // disconnects its instance at once (the client sees the end of the stream even while a
        // request of that connection is still running in the page); a client's handle is closed
        // when it is dropped, which the application sees as the end of the stream.
        if !self.closed.swap(true, Ordering::SeqCst) {
            // SAFETY: operations on a handle this channel owns; cancelling covers every operation
            // of any thread on it.
            unsafe {
                if self.server {
                    DisconnectNamedPipe(self.handle());
                }
                CancelIoEx(self.handle(), std::ptr::null());
            }
        }
    }
}

struct PipeListener {
    name: Vec<u16>,
    security: UserOnly,
    /// The instance waiting for the next client. `accept` holds the lock while it waits; `close`
    /// wakes it and drops the instance once `accept` has let go.
    pending: Mutex<Option<OwnedHandle>>,
    /// Signalled by `close`.
    stop: OwnedHandle,
    closed: AtomicBool,
}

// SAFETY: the security descriptor is immutable after creation and only read by CreateNamedPipeW.
unsafe impl Send for PipeListener {}
unsafe impl Sync for PipeListener {}

impl Listener for PipeListener {
    fn accept(&self) -> io::Result<Option<Arc<dyn Channel>>> {
        let mut pending = self.pending.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        loop {
            if self.closed.load(Ordering::SeqCst) {
                pending.take();
                return Ok(None);
            }
            let Some(current) = pending.as_ref().map(raw) else { return Ok(None) };
            let mut operation = Operation::new()?;
            // SAFETY: the OVERLAPPED outlives the operation (it is awaited or cancelled below).
            let connected = if unsafe { ConnectNamedPipe(current, operation.pointer()) } != 0 {
                true
            } else {
                match io::Error::last_os_error().raw_os_error().map(|code| code as u32) {
                    // A client connected between creating the instance and this call.
                    Some(ERROR_PIPE_CONNECTED) => true,
                    Some(ERROR_IO_PENDING) => {
                        let events = [operation.event(), raw(&self.stop)];
                        // SAFETY: two valid event handles.
                        let woken = unsafe { WaitForMultipleObjects(2, events.as_ptr(), 0, INFINITE) };
                        if woken != WAIT_OBJECT_0 {
                            // `close` (or a failed wait): stop the connect and let it end.
                            // SAFETY: cancels only this operation; the wait lets it end.
                            unsafe { CancelIoEx(current, operation.pointer()) };
                        }
                        let mut ignored = 0u32;
                        // SAFETY: waits for the end of this operation.
                        unsafe { GetOverlappedResult(current, operation.pointer(), &mut ignored, 1) != 0 }
                    }
                    // The client came and went before this call: wait for the next one.
                    Some(ERROR_NO_DATA) => {
                        // SAFETY: a server instance of this listener.
                        unsafe { DisconnectNamedPipe(current) };
                        continue;
                    }
                    _ => return Err(io::Error::last_os_error()),
                }
            };
            if self.closed.load(Ordering::SeqCst) {
                pending.take();
                return Ok(None);
            }
            if !connected {
                // SAFETY: a server instance of this listener.
                unsafe { DisconnectNamedPipe(current) };
                continue;
            }
            // The next instance first, so that the name never disappears while the application
            // listens (a client that comes meanwhile is told the pipe is busy and waits).
            let next = instance(&self.name, false, &self.security)?;
            let client = std::mem::replace(&mut *pending, Some(next)).expect("the instance that connected");
            let mut pid = 0u32;
            // SAFETY: a connected server instance and a place for the client's process id.
            let known = unsafe { GetNamedPipeClientProcessId(raw(&client), &mut pid) } != 0;
            let user = if known { process_is_me(pid) } else { None };
            if user != Some(false) {
                let channel = PipeChannel::new(client, true);
                // Unknown (a client at a higher integrity level): checked on its first bytes.
                channel.verified.store(user == Some(true), Ordering::SeqCst);
                return Ok(Some(Arc::new(channel)));
            }
            // The security descriptor admits only this user; a client that is not (or whose
            // process cannot be identified) is turned away all the same.
            // SAFETY: a connected server instance this function owns.
            unsafe { DisconnectNamedPipe(raw(&client)) };
        }
    }

    fn close(&self) {
        if self.closed.swap(true, Ordering::SeqCst) {
            return;
        }
        // SAFETY: an event this listener owns.
        unsafe { SetEvent(raw(&self.stop)) };
        // The waiting instance goes before this returns (a listener opened right after must not
        // find it): a waiting `accept` wakes at once and lets go of it.
        self.pending.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take();
    }
}

impl Drop for PipeListener {
    fn drop(&mut self) {
        Listener::close(self);
    }
}

pub fn listen(path: &Path) -> Result<Arc<dyn Listener>, ControlError> {
    let text = pipe_name(path);
    let name = wide(&text);
    let security = UserOnly::new().map_err(|error| ControlError::Transport(format!("Could not secure the control pipe: {error}.")))?;
    let deadline = Instant::now() + NAME_PATIENCE;
    let first = loop {
        let failure = match instance(&name, true, &security) {
            Ok(handle) => break handle,
            Err(error) => error,
        };
        if !matches!(failure.raw_os_error().map(|code| code as u32), Some(ERROR_ACCESS_DENIED | ERROR_PIPE_BUSY)) {
            return Err(ControlError::Transport(format!("Could not open the control pipe {text}: {failure}.")));
        }
        // The name exists. An application that listens on it answers a client; otherwise what is
        // left are connections of a listener that was closed (AI control turned off and on again
        // while a client still holds its end), and this listener joins the pipe, if it is this
        // user's own.
        if answers(&name) {
            return Err(ControlError::Transport("Another SuperTracker window is already accepting AI control.".into()));
        }
        match instance(&name, false, &security) {
            Ok(handle) if owned_by_this_user(&handle) => break handle,
            Ok(_) => return Err(ControlError::Transport(format!("The control pipe {text} belongs to another user. AI control was not started."))),
            Err(error) if Instant::now() >= deadline => return Err(ControlError::Transport(format!("Could not open the control pipe {text}: {error}."))),
            Err(_) => std::thread::sleep(Duration::from_millis(20)),
        }
    };
    let stop = event().map_err(|error| ControlError::Transport(format!("Could not open the control pipe: {error}.")))?;
    Ok(Arc::new(PipeListener { name, security, pending: Mutex::new(Some(first)), stop, closed: AtomicBool::new(false) }))
}

/// Whether a server listens on the pipe `name`: a client can connect, now or within a moment.
fn answers(name: &[u16]) -> bool {
    for attempt in 0..2 {
        // SAFETY: a NUL-terminated name; a handle that opens is closed at once.
        let handle = unsafe { CreateFileW(name.as_ptr(), GENERIC_READ | GENERIC_WRITE, 0, std::ptr::null(), OPEN_EXISTING, SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, std::ptr::null_mut()) };
        if owned(handle).is_ok() {
            return true;
        }
        // Every instance is busy: a listening server makes a new one at once; leftovers never do.
        // SAFETY: a NUL-terminated name.
        if attempt == 1 || io::Error::last_os_error().raw_os_error() != Some(ERROR_PIPE_BUSY as i32) || unsafe { WaitNamedPipeW(name.as_ptr(), 150) } == 0 {
            return false;
        }
    }
    false
}

/// Whether the pipe of a server instance is owned by this user (it would not be when another
/// user created the name first and let others add instances).
fn owned_by_this_user(handle: &OwnedHandle) -> bool {
    use windows_sys::Win32::Security::Authorization::{GetSecurityInfo, SE_KERNEL_OBJECT};
    use windows_sys::Win32::Security::{OWNER_SECURITY_INFORMATION, PSID};
    let Some(mut mine) = user_of(None) else { return false };
    let mut owner: PSID = std::ptr::null_mut();
    let mut descriptor: PSECURITY_DESCRIPTOR = std::ptr::null_mut();
    // SAFETY: reads the owner of a handle this process holds; the descriptor the system
    // allocates (which holds `owner`) is released with LocalFree after the comparison.
    unsafe {
        let status = GetSecurityInfo(raw(handle), SE_KERNEL_OBJECT, OWNER_SECURITY_INFORMATION, &mut owner, std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut(), &mut descriptor);
        let same = status == 0 && !owner.is_null() && EqualSid(mine.as_mut_ptr() as *mut c_void, owner) != 0;
        if !descriptor.is_null() {
            LocalFree(descriptor);
        }
        same
    }
}

pub fn connect(path: &Path) -> Result<Arc<dyn Channel>, ControlError> {
    let text = pipe_name(path);
    let name = wide(&text);
    let deadline = Instant::now() + Duration::from_secs(2);
    let handle = loop {
        // SECURITY_IDENTIFICATION: the application may learn who connects, not act as this user.
        // SAFETY: a NUL-terminated name; the handle is owned at once.
        let handle = unsafe {
            CreateFileW(
                name.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                0,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION,
                std::ptr::null_mut(),
            )
        };
        match owned(handle) {
            Ok(handle) => break handle,
            Err(error) if error.raw_os_error() == Some(ERROR_PIPE_BUSY as i32) && Instant::now() < deadline => {
                // Every instance is taken for a moment: wait for the next one.
                // SAFETY: a NUL-terminated name.
                unsafe { WaitNamedPipeW(name.as_ptr(), 500) };
            }
            Err(error) if error.raw_os_error() == Some(ERROR_FILE_NOT_FOUND as i32) => {
                return Err(ControlError::NotRunning(format!("no control pipe {text}")));
            }
            Err(error) if error.raw_os_error() == Some(ERROR_ACCESS_DENIED as i32) => {
                // The pipe admits only the user it belongs to: SuperTracker runs, as someone else.
                return Err(ControlError::Transport(format!(
                    "SuperTracker is running as another Windows user, and its AI control pipe {text} admits only that user. Run this command as the user who started SuperTracker."
                )));
            }
            Err(error) => return Err(ControlError::NotRunning(format!("{error} at {text}"))),
        }
    };
    let mut pid = 0u32;
    // SAFETY: a connected client handle and a place for the server's process id.
    let known = unsafe { GetNamedPipeServerProcessId(raw(&handle), &mut pid) } != 0;
    // The server's process, or, when this process may not read it (the application runs
    // elevated and this client does not), the owner of the pipe, which only the user or an
    // administrator can set.
    let mine = match known.then(|| process_is_me(pid)).flatten() {
        Some(answer) => answer,
        None => owned_by_this_user(&handle),
    };
    if !mine {
        // The application checks who connects; the client checks who answers.
        return Err(ControlError::Transport(format!("The control pipe {text} is served by another user. Nothing was sent to it.")));
    }
    Ok(Arc::new(PipeChannel::new(handle, false)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn paths_become_pipe_names_and_pipe_names_stay() {
        assert_eq!(pipe_name(Path::new(r"\\.\pipe\Mine")), r"\\.\pipe\Mine");
        assert_eq!(pipe_name(Path::new(r"\\.\PIPE\Mine")), r"\\.\PIPE\Mine");
        let hashed = pipe_name(Path::new(r"C:\Users\me\AppData\Roaming\SuperTracker\control.sock"));
        assert!(hashed.starts_with(r"\\.\pipe\SuperTracker-"), "{hashed}");
        assert_ne!(hashed, pipe_name(Path::new(r"C:\Users\me\Other\control.sock")));
    }

    #[test]
    fn this_process_is_its_own_user() {
        assert!(user_of(None).is_some());
        assert!(same_user(std::process::id()));
        assert!(!same_user(0), "the idle process is nobody's");
    }
}
