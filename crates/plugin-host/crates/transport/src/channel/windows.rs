//! The control channel on Windows: an `AF_UNIX` stream socket (Windows 10 1803 and later).
//!
//! Why a Unix socket and not a named pipe: it gives the Unix code's semantics with the least
//! new code. The endpoint is a path in the supervisor's private directory (a per-user
//! temporary folder), removed as soon as the one container has connected; reads and writes
//! are blocking calls with `SO_RCVTIMEO` / `SO_SNDTIMEO` time-outs; the end of the peer
//! process is an end of stream; one thread can read while another writes, without
//! overlapped I/O. A named pipe would need overlapped I/O for all of that.
//!
//! Frame on Windows: `[u32 payload length][u8 kind][u64 id][u8 handle count]
//! [u64 handle value; count][payload]`. Sockets cannot carry handles, so the sender
//! duplicates each handle into the receiving process first (`DuplicateHandle` into the
//! process set with [`Stream::set_peer_process`]) and sends the values, which are valid in
//! the receiver. A stream adopts received values only if it trusts its peer
//! ([`Stream::connect`]: the container, whose host started it); a stream accepted by the
//! host rejects such a frame as invalid without touching the values.

use std::io::{self, Read};
use std::os::windows::io::{AsRawHandle, AsRawSocket, BorrowedHandle, FromRawHandle, FromRawSocket, OwnedHandle, OwnedSocket, RawSocket};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{
    DuplicateHandle, SetHandleInformation, DUPLICATE_CLOSE_SOURCE, DUPLICATE_SAME_ACCESS, FALSE, HANDLE,
    HANDLE_FLAG_INHERIT,
};
use windows_sys::Win32::Networking::WinSock::{
    accept, bind, closesocket, connect, ioctlsocket, listen, recv, send, setsockopt, shutdown, WSAGetLastError, WSAPoll,
    WSASocketW, WSAStartup, AF_UNIX, FIONBIO, INVALID_SOCKET, POLLRDNORM, SD_BOTH, SOCKADDR, SOCKADDR_UN, SOCKET,
    SOCKET_ERROR, SOCK_STREAM, SOL_SOCKET, SO_RCVTIMEO, SO_SNDTIMEO, WSADATA, WSAEINTR, WSAEWOULDBLOCK,
    WSAPOLLFD, WSA_FLAG_NO_HANDLE_INHERIT, WSA_FLAG_OVERLAPPED,
};
use windows_sys::Win32::System::Threading::GetCurrentProcess;
use windows_sys::Win32::System::IO::CancelIoEx;

use super::{Frame, FrameKind, MAX_FDS};

const HEADER_LEN: usize = 14;

fn last_error() -> io::Error {
    // SAFETY: plain thread-local error query.
    io::Error::from_raw_os_error(unsafe { WSAGetLastError() })
}

/// Winsock must be started once per process (reference counted; never stopped here).
fn startup() -> io::Result<()> {
    static STARTED: OnceLock<i32> = OnceLock::new();
    let rc = *STARTED.get_or_init(|| {
        let mut data: WSADATA = unsafe { std::mem::zeroed() };
        // SAFETY: valid out-parameter; version 2.2.
        unsafe { WSAStartup(0x0202, &mut data) }
    });
    if rc != 0 {
        return Err(io::Error::from_raw_os_error(rc));
    }
    Ok(())
}

/// A new `AF_UNIX` stream socket that child processes do not inherit. (Overlapped-capable,
/// which is what makes `SO_RCVTIMEO` work on a socket made with `WSASocketW`.)
fn new_socket() -> io::Result<OwnedSocket> {
    startup()?;
    // SAFETY: plain socket creation.
    let sock = unsafe {
        WSASocketW(
            AF_UNIX as i32,
            SOCK_STREAM,
            0,
            std::ptr::null(),
            0,
            WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT,
        )
    };
    if sock == INVALID_SOCKET {
        return Err(last_error());
    }
    // SAFETY: a new socket this process owns.
    Ok(unsafe { OwnedSocket::from_raw_socket(sock as RawSocket) })
}

fn address(path: &Path) -> io::Result<(SOCKADDR_UN, i32)> {
    let bytes = path.to_str().ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "socket path is not valid Unicode"))?.as_bytes();
    let mut addr = SOCKADDR_UN { sun_family: AF_UNIX, sun_path: [0; 108] };
    if bytes.len() >= addr.sun_path.len() || bytes.contains(&0) {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, format!("socket path too long: {}", path.display())));
    }
    for (dst, src) in addr.sun_path.iter_mut().zip(bytes) {
        *dst = *src as i8;
    }
    let len = (std::mem::size_of::<u16>() + bytes.len() + 1) as i32;
    Ok((addr, len))
}

fn raw(sock: &OwnedSocket) -> SOCKET {
    sock.as_raw_socket() as SOCKET
}

fn set_blocking(sock: &OwnedSocket, blocking: bool) -> io::Result<()> {
    let mut nonblocking: u32 = if blocking { 0 } else { 1 };
    // SAFETY: valid socket and argument.
    if unsafe { ioctlsocket(raw(sock), FIONBIO, &mut nonblocking) } != 0 {
        return Err(last_error());
    }
    Ok(())
}

fn set_timeout(sock: &OwnedSocket, option: i32, timeout: Option<Duration>) -> io::Result<()> {
    let ms: u32 = match timeout {
        None => 0,
        Some(timeout) => timeout.as_millis().clamp(1, u32::MAX as u128) as u32,
    };
    // SAFETY: valid socket; the option value is a DWORD of milliseconds (0: no limit).
    let rc = unsafe { setsockopt(raw(sock), SOL_SOCKET, option, (&ms as *const u32).cast(), 4) };
    if rc != 0 {
        return Err(last_error());
    }
    Ok(())
}

/// Duplicates `handle` of this process into `target`; returns the value valid there.
fn duplicate_into(target: HANDLE, handle: BorrowedHandle<'_>) -> io::Result<u64> {
    let mut out: HANDLE = std::ptr::null_mut();
    // SAFETY: valid source handle and target process handle (PROCESS_DUP_HANDLE access).
    let ok = unsafe {
        DuplicateHandle(GetCurrentProcess(), handle.as_raw_handle(), target, &mut out, 0, FALSE, DUPLICATE_SAME_ACCESS)
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(out as usize as u64)
}

/// Closes handles that were duplicated into `target` but never announced to it.
fn close_in(target: HANDLE, values: &[u64]) {
    for &value in values {
        // SAFETY: the values were duplicated into `target` by this process a moment ago and the
        // peer has not seen them; DUPLICATE_CLOSE_SOURCE with no target closes them there.
        unsafe {
            DuplicateHandle(
                target,
                value as usize as HANDLE,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                0,
                FALSE,
                DUPLICATE_CLOSE_SOURCE,
            )
        };
    }
}

struct Inner {
    sock: OwnedSocket,
    /// Where sent handles are duplicated into.
    peer: Mutex<Option<OwnedHandle>>,
    /// Whether handle values in received frames are adopted (see the module documentation).
    accept_handles: bool,
}

/// One end of the control channel. Sending and receiving may happen on different threads
/// (use [`Stream::try_clone`]); concurrent senders must serialise themselves.
pub struct Stream {
    inner: Arc<Inner>,
}

impl Stream {
    /// The container's side: connects to the host's endpoint. Handles in frames from the host
    /// are adopted.
    pub fn connect(endpoint: &str) -> io::Result<Stream> {
        let sock = new_socket()?;
        let (addr, len) = address(Path::new(endpoint))?;
        // SAFETY: valid socket and address of `len` bytes.
        if unsafe { connect(raw(&sock), (&addr as *const SOCKADDR_UN).cast::<SOCKADDR>(), len) } != 0 {
            return Err(last_error());
        }
        Ok(Stream::new(sock, true))
    }

    fn new(sock: OwnedSocket, accept_handles: bool) -> Stream {
        Stream { inner: Arc::new(Inner { sock, peer: Mutex::new(None), accept_handles }) }
    }

    /// A connected pair, for tests (through a listener in the temporary directory). Both ends
    /// pass handles to this process and adopt them.
    pub fn pair() -> io::Result<(Stream, Stream)> {
        static COUNTER: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
        let dir = std::env::temp_dir();
        let name = format!(
            "stpc-pair-{}-{}-{}.sock",
            std::process::id(),
            COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
            crate::monotonic_ns() % 1_000_000
        );
        let listener = Listener::bind(&dir, &name)?;
        let a = Stream::connect(&listener.endpoint())?;
        let mut b = listener.accept(Duration::from_secs(5), || true)?;
        drop(listener);
        Arc::get_mut(&mut b.inner).expect("new stream").accept_handles = true;
        for stream in [&a, &b] {
            stream.set_peer_to_this_process()?;
        }
        Ok((a, b))
    }

    /// Handles sent on this stream go to this very process (tests).
    fn set_peer_to_this_process(&self) -> io::Result<()> {
        let mut me: HANDLE = std::ptr::null_mut();
        // SAFETY: turns the pseudo handle of this process into a real one.
        let ok = unsafe {
            DuplicateHandle(GetCurrentProcess(), GetCurrentProcess(), GetCurrentProcess(), &mut me, 0, FALSE, DUPLICATE_SAME_ACCESS)
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: a new handle this process owns.
        *self.inner.peer.lock().unwrap() = Some(unsafe { OwnedHandle::from_raw_handle(me) });
        Ok(())
    }

    /// The process that handles sent on this stream are duplicated into: the container the
    /// host started. (A copy of the child's handle is kept.)
    pub fn set_peer_process(&self, child: &std::process::Child) -> io::Result<()> {
        let mut copy: HANDLE = std::ptr::null_mut();
        // SAFETY: duplicating the child's process handle within this process.
        let ok = unsafe {
            DuplicateHandle(GetCurrentProcess(), child.as_raw_handle(), GetCurrentProcess(), &mut copy, 0, FALSE, DUPLICATE_SAME_ACCESS)
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: a new handle this process owns.
        *self.inner.peer.lock().unwrap() = Some(unsafe { OwnedHandle::from_raw_handle(copy) });
        Ok(())
    }

    /// Drops the handle of the peer process (once it has ended: a handle would keep the
    /// ended process's object alive). Sending handles fails afterwards.
    pub fn forget_peer_process(&self) {
        self.inner.peer.lock().unwrap().take();
    }

    pub fn try_clone(&self) -> io::Result<Stream> {
        Ok(Stream { inner: self.inner.clone() })
    }

    pub fn set_read_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
        set_timeout(&self.inner.sock, SO_RCVTIMEO, timeout)
    }

    pub fn set_write_timeout(&self, timeout: Option<Duration>) -> io::Result<()> {
        set_timeout(&self.inner.sock, SO_SNDTIMEO, timeout)
    }

    /// Waits until a frame (or the end of the stream) can be read, at most `timeout`.
    /// False on timeout.
    pub fn wait_readable(&self, timeout: Duration) -> io::Result<bool> {
        let mut pfd = WSAPOLLFD { fd: raw(&self.inner.sock), events: POLLRDNORM, revents: 0 };
        let ms = timeout.as_millis().min(i32::MAX as u128) as i32;
        // SAFETY: one valid poll entry.
        let ready = unsafe { WSAPoll(&mut pfd, 1, ms) };
        if ready == SOCKET_ERROR {
            return Err(last_error());
        }
        Ok(ready > 0)
    }

    /// Closes both directions; a thread blocked in [`Stream::recv`] on any clone returns.
    pub fn shutdown(&self) {
        let sock = raw(&self.inner.sock);
        // SAFETY: valid socket. `shutdown` alone does not end a receive that is already
        // blocked in another thread on Windows; cancelling the socket's I/O does.
        unsafe {
            shutdown(sock, SD_BOTH);
            CancelIoEx(sock as HANDLE, std::ptr::null());
        }
    }

    fn write_all(&self, mut data: &[u8]) -> io::Result<usize> {
        let mut written = 0;
        while !data.is_empty() {
            let chunk = data.len().min(1 << 30) as i32;
            // SAFETY: `data` is valid for `chunk` bytes.
            let n = unsafe { send(raw(&self.inner.sock), data.as_ptr(), chunk, 0) };
            if n == SOCKET_ERROR {
                let err = last_error();
                if err.raw_os_error() == Some(WSAEINTR) {
                    continue;
                }
                return Err(io::Error::new(err.kind(), WrittenError { written, error: err }));
            }
            written += n as usize;
            data = &data[n as usize..];
        }
        Ok(written)
    }

    pub fn send(&self, kind: FrameKind, id: u64, payload: &[u8], fds: &[BorrowedHandle<'_>]) -> io::Result<()> {
        if payload.len() > crate::MAX_FRAME_BYTES || fds.len() > MAX_FDS {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "frame too large"));
        }
        let mut header = Vec::with_capacity(HEADER_LEN + 8 * fds.len());
        header.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        header.push(kind as u8);
        header.extend_from_slice(&id.to_le_bytes());
        header.push(fds.len() as u8);
        let peer = self.inner.peer.lock().unwrap();
        let mut values = Vec::with_capacity(fds.len());
        if !fds.is_empty() {
            let Some(target) = peer.as_ref() else {
                return Err(io::Error::new(io::ErrorKind::InvalidInput, "no peer process to pass handles to"));
            };
            for fd in fds {
                match duplicate_into(target.as_raw_handle(), *fd) {
                    Ok(value) => values.push(value),
                    Err(err) => {
                        close_in(target.as_raw_handle(), &values);
                        return Err(err);
                    }
                }
            }
        }
        for value in &values {
            header.extend_from_slice(&value.to_le_bytes());
        }
        if let Err(err) = self.write_all(&header) {
            // Close the copies in the peer only if it cannot have seen their values.
            let nothing_sent = err.get_ref().and_then(|e| e.downcast_ref::<WrittenError>()).is_some_and(|e| e.written == 0);
            if nothing_sent {
                if let Some(target) = peer.as_ref() {
                    close_in(target.as_raw_handle(), &values);
                }
            }
            return Err(err);
        }
        drop(peer);
        self.write_all(payload)?;
        Ok(())
    }

    /// Blocks for the next frame. `UnexpectedEof` when the peer closed the connection.
    pub fn recv(&self) -> io::Result<Frame> {
        let mut reader = SocketReader(&self.inner.sock);
        let mut header = [0u8; HEADER_LEN];
        reader.read_exact(&mut header)?;
        let len = u32::from_le_bytes(header[0..4].try_into().unwrap()) as usize;
        if len > crate::MAX_FRAME_BYTES {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "frame too large"));
        }
        let kind = FrameKind::from_u8(header[4])?;
        let id = u64::from_le_bytes(header[5..13].try_into().unwrap());
        let count = header[13] as usize;
        if count > MAX_FDS {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "too many handles in a frame"));
        }
        let mut values = [0u8; 8 * MAX_FDS];
        reader.read_exact(&mut values[..8 * count])?;
        if count > 0 && !self.inner.accept_handles {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "the peer may not pass handles"));
        }
        let mut fds = Vec::with_capacity(count);
        for chunk in values[..8 * count].chunks_exact(8) {
            let value = u64::from_le_bytes(chunk.try_into().unwrap()) as usize as HANDLE;
            if value.is_null() || value as isize == -1 {
                return Err(io::Error::new(io::ErrorKind::InvalidData, "invalid handle value in a frame"));
            }
            // SAFETY: the trusted peer duplicated this handle into this process for us; nobody
            // else owns it.
            fds.push(unsafe { OwnedHandle::from_raw_handle(value) });
        }
        let mut payload = Vec::new();
        // Grow as data arrives instead of trusting the announced length for one allocation.
        (&mut reader).take(len as u64).read_to_end(&mut payload)?;
        if payload.len() != len {
            return Err(io::ErrorKind::UnexpectedEof.into());
        }
        Ok(Frame { kind, id, payload, fds })
    }
}

/// How much of a frame went out before an error (used to decide whether handles duplicated
/// into the peer can be closed again).
#[derive(Debug)]
struct WrittenError {
    written: usize,
    error: io::Error,
}

impl std::fmt::Display for WrittenError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.error.fmt(f)
    }
}

impl std::error::Error for WrittenError {}

struct SocketReader<'a>(&'a OwnedSocket);

impl Read for SocketReader<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        loop {
            let len = buf.len().min(1 << 30) as i32;
            // SAFETY: `buf` is valid for `len` bytes.
            let n = unsafe { recv(raw(self.0), buf.as_mut_ptr(), len, 0) };
            if n != SOCKET_ERROR {
                return Ok(n as usize);
            }
            let err = last_error();
            if err.raw_os_error() != Some(WSAEINTR) {
                return Err(err);
            }
        }
    }
}

/// The supervisor's side of an endpoint that one container will connect to.
pub struct Listener {
    sock: Option<OwnedSocket>,
    path: PathBuf,
}

impl Listener {
    /// Binds `dir/name`. The path must fit `sockaddr_un` (108 bytes).
    pub fn bind(dir: &Path, name: &str) -> io::Result<Listener> {
        let path = dir.join(name);
        let (addr, len) = address(&path)?;
        let sock = new_socket()?;
        // SAFETY: valid socket and address of `len` bytes.
        if unsafe { bind(raw(&sock), (&addr as *const SOCKADDR_UN).cast::<SOCKADDR>(), len) } != 0 {
            return Err(last_error());
        }
        // From here on the path exists: the listener removes it when dropped.
        let listener = Listener { sock: Some(sock), path };
        let sock = listener.sock.as_ref().unwrap();
        // SAFETY: a bound socket.
        if unsafe { listen(raw(sock), 4) } != 0 {
            return Err(last_error());
        }
        set_blocking(sock, false)?;
        Ok(listener)
    }

    /// What the container passes to [`Stream::connect`].
    pub fn endpoint(&self) -> String {
        self.path.to_string_lossy().into_owned()
    }

    /// Waits for the connection. `keep_waiting` is polled every few milliseconds and can
    /// abort the wait (e.g. the child process exited).
    pub fn accept(&self, timeout: Duration, mut keep_waiting: impl FnMut() -> bool) -> io::Result<Stream> {
        let listening = self.sock.as_ref().unwrap();
        let deadline = Instant::now() + timeout;
        loop {
            // SAFETY: a listening socket; the peer address is not wanted.
            let sock = unsafe { accept(raw(listening), std::ptr::null_mut(), std::ptr::null_mut()) };
            if sock != INVALID_SOCKET {
                // SAFETY: a new socket this process owns.
                let sock = unsafe { OwnedSocket::from_raw_socket(sock as RawSocket) };
                // SAFETY: valid socket handle; children must not inherit it.
                unsafe { SetHandleInformation(sock.as_raw_socket() as HANDLE, HANDLE_FLAG_INHERIT, 0) };
                set_blocking(&sock, true)?;
                return Ok(Stream::new(sock, false));
            }
            let err = last_error();
            if err.raw_os_error() != Some(WSAEWOULDBLOCK) && err.raw_os_error() != Some(WSAEINTR) {
                return Err(err);
            }
            if !keep_waiting() {
                return Err(io::Error::new(io::ErrorKind::ConnectionAborted, "the container exited before connecting"));
            }
            let now = Instant::now();
            if now >= deadline {
                return Err(io::Error::new(io::ErrorKind::TimedOut, "the container did not connect in time"));
            }
            let mut pfd = WSAPOLLFD { fd: raw(listening), events: POLLRDNORM, revents: 0 };
            let ms = (deadline - now).as_millis().clamp(1, 5) as i32;
            // SAFETY: one valid poll entry.
            unsafe { WSAPoll(&mut pfd, 1, ms) };
        }
    }
}

impl Drop for Listener {
    fn drop(&mut self) {
        if let Some(sock) = self.sock.take() {
            // SAFETY: closing our own socket before its path is removed.
            unsafe { closesocket(sock.as_raw_socket() as SOCKET) };
            std::mem::forget(sock);
        }
        let _ = std::fs::remove_file(&self.path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::handle::AsBorrowed;

    /// The host's end (accepted by the listener) refuses frames that claim to carry handles,
    /// and a frame with more handles than allowed is refused by any end.
    #[test]
    fn the_hosts_end_refuses_handles_from_the_container() {
        let dir = std::env::temp_dir();
        let name = format!("stpc-refuse-{}-{}.sock", std::process::id(), crate::monotonic_ns() % 1_000_000);
        let listener = Listener::bind(&dir, &name).unwrap();
        let container = Stream::connect(&listener.endpoint()).unwrap();
        let host = listener.accept(Duration::from_secs(5), || true).unwrap();
        drop(listener);
        container.set_peer_to_this_process().unwrap();
        let (section, _map) = crate::shm::create(4096).unwrap();
        container.send(FrameKind::Request, 1, b"x", &[section.borrowed()]).unwrap();
        assert_eq!(host.recv().err().unwrap().kind(), io::ErrorKind::InvalidData);
        // Without a peer process a stream cannot send handles at all.
        let (a, _b) = Stream::pair().unwrap();
        a.forget_peer_process();
        assert_eq!(a.send(FrameKind::Request, 2, b"", &[section.borrowed()]).err().unwrap().kind(), io::ErrorKind::InvalidInput);
        // A header announcing more handles than a frame may carry.
        let (a, b) = Stream::pair().unwrap();
        let mut header = Vec::new();
        header.extend_from_slice(&0u32.to_le_bytes());
        header.push(FrameKind::Request as u8);
        header.extend_from_slice(&3u64.to_le_bytes());
        header.push((MAX_FDS + 1) as u8);
        a.write_all(&header).unwrap();
        assert_eq!(b.recv().err().unwrap().kind(), io::ErrorKind::InvalidData);
    }
}
