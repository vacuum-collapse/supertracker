//! The control channel: length-prefixed frames over a stream socket, with operating-system
//! resources (the shared region, wake objects) attached to a frame.
//!
//! Frame: `[u32 payload length][u8 kind][u64 id][payload]`, little-endian.
//!
//! The supervisor binds a [`Listener`] at a fresh path inside its private socket directory,
//! passes the path (the *endpoint*) to the container on the command line, accepts exactly
//! one connection and removes the path.
//!
//! * Unix (`unix.rs`): a Unix domain socket; descriptors travel with the frame (`SCM_RIGHTS`).
//! * Windows (`windows.rs`): an `AF_UNIX` stream socket as well (Windows 10 1803 and later),
//!   so endpoints, path cleanup, time-outs and end-of-stream behave as on Unix. Windows
//!   sockets cannot carry handles: the sender duplicates each handle into the receiving
//!   process (`DuplicateHandle`, which needs a handle to that process: the host has its
//!   child's) and the frame carries the values. Only the container accepts handles, from
//!   the host that started it; a stream accepted by the host refuses frames that claim to
//!   carry any, so a hostile container cannot make the host adopt handles.

use std::io;

use crate::handle::Owned;

#[cfg(unix)]
mod unix;
#[cfg(unix)]
pub use self::unix::{Listener, Stream};
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use self::windows::{Listener, Stream};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum FrameKind {
    Handshake = 0,
    Request = 1,
    Response = 2,
    Notification = 3,
}

impl FrameKind {
    pub(crate) fn from_u8(value: u8) -> io::Result<FrameKind> {
        Ok(match value {
            0 => FrameKind::Handshake,
            1 => FrameKind::Request,
            2 => FrameKind::Response,
            3 => FrameKind::Notification,
            _ => return Err(io::Error::new(io::ErrorKind::InvalidData, "unknown frame kind")),
        })
    }
}

pub struct Frame {
    pub kind: FrameKind,
    pub id: u64,
    pub payload: Vec<u8>,
    /// Descriptors (Unix) or handles (Windows) that came with the frame.
    pub fds: Vec<Owned>,
}

/// Most descriptors one frame may carry.
pub const MAX_FDS: usize = 4;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::handle::AsBorrowed;
    use std::time::Duration;

    #[test]
    fn frames_with_descriptors_and_large_payloads() {
        let (a, b) = Stream::pair().unwrap();
        let (fd, map) = crate::shm::create(4096).unwrap();
        // SAFETY: the mapping is 4096 bytes.
        unsafe { *map.as_ptr() = 99 };
        let big: Vec<u8> = (0..5_000_000u32).map(|i| (i * 7) as u8).collect();
        let big_copy = big.clone();
        let sender = std::thread::spawn(move || {
            a.send(FrameKind::Request, 7, b"hello", &[fd.borrowed()]).unwrap();
            a.send(FrameKind::Response, 8, &big_copy, &[]).unwrap();
            a.send(FrameKind::Notification, 9, &[], &[]).unwrap();
        });
        let first = b.recv().unwrap();
        assert_eq!((first.kind, first.id, first.payload.as_slice()), (FrameKind::Request, 7, &b"hello"[..]));
        assert_eq!(first.fds.len(), 1);
        let other = crate::shm::attach(first.fds[0].borrowed(), 4096).unwrap();
        // SAFETY: the mapping is 4096 bytes.
        assert_eq!(unsafe { *other.as_ptr() }, 99);
        let second = b.recv().unwrap();
        assert_eq!(second.id, 8);
        assert!(second.payload == big);
        assert!(second.fds.is_empty());
        let third = b.recv().unwrap();
        assert_eq!((third.kind, third.payload.len()), (FrameKind::Notification, 0));
        sender.join().unwrap();
        assert_eq!(b.recv().err().unwrap().kind(), io::ErrorKind::UnexpectedEof);
    }

    #[test]
    fn listener_accepts_once_and_removes_its_path() {
        let dir = std::env::temp_dir().join(format!("stpc-test-{}-{}", std::process::id(), crate::monotonic_ns()));
        std::fs::create_dir(&dir).unwrap();
        let listener = Listener::bind(&dir, "c1.sock").unwrap();
        let endpoint = listener.endpoint();
        assert_eq!(listener.accept(Duration::from_millis(30), || true).err().unwrap().kind(), io::ErrorKind::TimedOut);
        assert_eq!(
            listener.accept(Duration::from_secs(5), || false).err().unwrap().kind(),
            io::ErrorKind::ConnectionAborted
        );
        let client = std::thread::spawn(move || {
            let stream = Stream::connect(&endpoint).unwrap();
            stream.send(FrameKind::Handshake, 0, b"x", &[]).unwrap();
        });
        let stream = listener.accept(Duration::from_secs(5), || true).unwrap();
        assert_eq!(stream.recv().unwrap().payload, b"x");
        client.join().unwrap();
        drop(listener);
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
        std::fs::remove_dir(&dir).unwrap();
    }
}
