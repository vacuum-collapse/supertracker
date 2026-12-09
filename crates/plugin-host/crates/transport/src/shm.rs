//! Anonymous shared memory, handed to the other process as a file descriptor over the
//! control channel (`SCM_RIGHTS`). No name outlives the creating call, so nothing can leak
//! into `/dev/shm` (or the macOS POSIX shm namespace) whatever way either process dies.
//!
//! * Linux: `memfd_create`, sealed against resizing so the plug-in process cannot shrink
//!   the object under the host (which would turn host reads into SIGBUS). A region that
//!   cannot be sealed is not created: `create` fails and the plug-in is reported as not hosted.
//! * Elsewhere (macOS): `shm_open(O_CREAT|O_EXCL)` with a unique name, unlinked immediately.
//!   On Linux this path is used when `STPC_SHM=posix` is set, which is how it is exercised
//!   by the tests. macOS refuses a second `ftruncate` on a POSIX shm object, which gives the
//!   same no-shrink guarantee (by reading the xnu sources; not verified by running).
//! * Windows: an unnamed, page-file backed file mapping (`CreateFileMappingW` without a
//!   name), whose handle is duplicated into the container. Such a section cannot be resized
//!   by anyone, and without a name nothing can be left behind (see `shm/windows.rs`).

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use self::windows::{attach, create, Mapping};

#[cfg(unix)]
use std::ffi::CString;
#[cfg(unix)]
use std::io;
#[cfg(unix)]
use std::os::fd::{AsRawFd, BorrowedFd, FromRawFd, OwnedFd};
#[cfg(unix)]
use std::sync::atomic::{AtomicU32, Ordering};

/// A shared mapping; unmapped on drop.
#[cfg(unix)]
pub struct Mapping {
    ptr: *mut u8,
    len: usize,
}

// SAFETY: the mapping is plain memory; all access goes through the region protocol.
#[cfg(unix)]
unsafe impl Send for Mapping {}
#[cfg(unix)]
unsafe impl Sync for Mapping {}

#[cfg(unix)]
impl Mapping {
    pub fn as_ptr(&self) -> *mut u8 {
        self.ptr
    }
    pub fn len(&self) -> usize {
        self.len
    }
    pub fn is_empty(&self) -> bool {
        self.len == 0
    }
}

#[cfg(unix)]
impl Drop for Mapping {
    fn drop(&mut self) {
        // SAFETY: `ptr`/`len` describe a mapping created by `mmap` below.
        unsafe { libc::munmap(self.ptr.cast(), self.len) };
    }
}

#[cfg(unix)]
fn map(fd: BorrowedFd<'_>, len: usize) -> io::Result<Mapping> {
    // SAFETY: a fresh shared mapping of `len` bytes; the kernel picks the address.
    let ptr = unsafe {
        libc::mmap(std::ptr::null_mut(), len, libc::PROT_READ | libc::PROT_WRITE, libc::MAP_SHARED, fd.as_raw_fd(), 0)
    };
    if ptr == libc::MAP_FAILED {
        return Err(io::Error::last_os_error());
    }
    Ok(Mapping { ptr: ptr.cast(), len })
}

/// Creates a zero-filled shared object of `len` bytes and maps it.
#[cfg(unix)]
pub fn create(len: usize) -> io::Result<(OwnedFd, Mapping)> {
    let fd = create_fd(len)?;
    let mapping = map(fd.as_fd_compat(), len)?;
    Ok((fd, mapping))
}

/// Maps an object received from the other process. Fails if it is smaller than `len`
/// (touching pages past the end of the object would raise SIGBUS).
#[cfg(unix)]
pub fn attach(fd: BorrowedFd<'_>, len: usize) -> io::Result<Mapping> {
    // SAFETY: `st` is a valid out-parameter for fstat.
    let mut st: libc::stat = unsafe { std::mem::zeroed() };
    if unsafe { libc::fstat(fd.as_raw_fd(), &mut st) } != 0 {
        return Err(io::Error::last_os_error());
    }
    if (st.st_size as u64) < len as u64 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("shared object has {} bytes, {} expected", st.st_size, len),
        ));
    }
    map(fd, len)
}

#[cfg(unix)]
trait AsFdCompat {
    fn as_fd_compat(&self) -> BorrowedFd<'_>;
}
#[cfg(unix)]
impl AsFdCompat for OwnedFd {
    fn as_fd_compat(&self) -> BorrowedFd<'_> {
        std::os::fd::AsFd::as_fd(self)
    }
}

#[cfg(unix)]
fn create_fd(len: usize) -> io::Result<OwnedFd> {
    #[cfg(any(target_os = "linux", target_os = "android"))]
    {
        if std::env::var_os("STPC_SHM").is_none_or(|v| v != "posix") {
            return create_memfd(len);
        }
    }
    create_posix_shm(len)
}

#[cfg(any(target_os = "linux", target_os = "android"))]
fn create_memfd(len: usize) -> io::Result<OwnedFd> {
    // SAFETY: NUL-terminated literal name; the flags are valid.
    let raw = unsafe { libc::memfd_create(c"stpc-region".as_ptr(), libc::MFD_CLOEXEC | libc::MFD_ALLOW_SEALING) };
    if raw < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: `raw` is a new descriptor we own.
    let fd = unsafe { OwnedFd::from_raw_fd(raw) };
    // SAFETY: plain ftruncate/fcntl on our descriptor.
    unsafe {
        if libc::ftruncate(raw, len as libc::off_t) != 0 {
            return Err(io::Error::last_os_error());
        }
    }
    seal(&fd)?;
    Ok(fd)
}

/// The seals a region must carry: neither process can resize it, and the seals cannot change.
#[cfg(any(target_os = "linux", target_os = "android"))]
const REQUIRED_SEALS: libc::c_int = libc::F_SEAL_SHRINK | libc::F_SEAL_GROW | libc::F_SEAL_SEAL;

/// Seals the object against resizing and confirms the seals are in place. The region is not
/// handed out without them: a plug-in process that could shrink it would turn the host's next
/// read into SIGBUS, which is the crash this transport exists to contain.
#[cfg(any(target_os = "linux", target_os = "android"))]
fn seal(fd: &OwnedFd) -> io::Result<()> {
    let refused = |what: &str, error: io::Error| io::Error::new(error.kind(), format!("plug-in hosting needs sealed shared memory, and {what}: {error}"));
    // SAFETY: plain fcntl on a descriptor we own.
    if unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_ADD_SEALS, REQUIRED_SEALS) } != 0 {
        return Err(refused("the region could not be sealed", io::Error::last_os_error()));
    }
    // SAFETY: as above.
    let seals = unsafe { libc::fcntl(fd.as_raw_fd(), libc::F_GET_SEALS) };
    if seals < 0 {
        return Err(refused("its seals could not be read", io::Error::last_os_error()));
    }
    if seals & REQUIRED_SEALS != REQUIRED_SEALS {
        return Err(refused("the region is not sealed against resizing", io::Error::new(io::ErrorKind::PermissionDenied, format!("seals {seals:#x}"))));
    }
    Ok(())
}

/// POSIX shared memory with an immediately unlinked name. Runs on Linux only under
/// `STPC_SHM=posix`; on macOS it is the only path and is TYPE-CHECKED ONLY there.
#[cfg(unix)]
fn create_posix_shm(len: usize) -> io::Result<OwnedFd> {
    static COUNTER: AtomicU32 = AtomicU32::new(0);
    for _ in 0..64 {
        // macOS limits shm names to 31 bytes (PSHMNAMLEN): "/stpc-" + 8 + "-" + 8 hex digits.
        let nonce = (crate::monotonic_ns() as u32) ^ COUNTER.fetch_add(0x9E37_79B9, Ordering::Relaxed);
        let name = CString::new(format!("/stpc-{:08x}-{:08x}", std::process::id(), nonce)).unwrap();
        // SAFETY: valid NUL-terminated name. `mode` is passed as an int-sized variadic argument.
        // macOS refuses O_CLOEXEC here (EINVAL): close-on-exec is set on the descriptor below.
        let raw = unsafe { libc::shm_open(name.as_ptr(), libc::O_CREAT | libc::O_EXCL | libc::O_RDWR, 0o600 as libc::c_uint) };
        if raw < 0 {
            let err = io::Error::last_os_error();
            if err.kind() == io::ErrorKind::AlreadyExists {
                continue;
            }
            return Err(err);
        }
        // SAFETY: `raw` is a new descriptor we own; the name is ours to unlink.
        let fd = unsafe { OwnedFd::from_raw_fd(raw) };
        unsafe {
            libc::shm_unlink(name.as_ptr());
            libc::fcntl(raw, libc::F_SETFD, libc::FD_CLOEXEC);
        }
        // SAFETY: plain ftruncate on our descriptor.
        if unsafe { libc::ftruncate(raw, len as libc::off_t) } != 0 {
            return Err(io::Error::last_os_error());
        }
        return Ok(fd);
    }
    Err(io::Error::new(io::ErrorKind::AlreadyExists, "no free shared-memory name"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::handle::AsBorrowed;

    #[test]
    fn create_attach_share_memory() {
        let (fd, a) = create(8192).unwrap();
        let b = attach(fd.borrowed(), 8192).unwrap();
        // SAFETY: both mappings are 8192 bytes long.
        unsafe {
            *a.as_ptr().add(5000) = 42;
            assert_eq!(*b.as_ptr().add(5000), 42);
        }
        // More than the object holds. (macOS rounds an object's size up to whole pages, 16 KiB
        // on Apple silicon, so one byte more than was asked for still fits there.)
        assert!(attach(fd.borrowed(), 8192 + (1 << 20)).is_err());
    }

    /// The Linux region is sealed against resizing, and a descriptor that cannot be sealed is
    /// an error, not a region.
    #[cfg(any(target_os = "linux", target_os = "android"))]
    #[test]
    fn a_region_is_sealed_or_it_is_not_created() {
        let fd = create_memfd(8192).unwrap();
        // SAFETY: plain fcntl/ftruncate on descriptors this test owns.
        unsafe {
            assert_eq!(libc::fcntl(fd.as_raw_fd(), libc::F_GET_SEALS) & REQUIRED_SEALS, REQUIRED_SEALS);
            assert_ne!(libc::ftruncate(fd.as_raw_fd(), 4096), 0, "a sealed region cannot be shrunk");
            // A memfd that does not allow sealing: what `create_memfd` would have handed out
            // before, unsealed.
            let raw = libc::memfd_create(c"stpc-unsealable".as_ptr(), libc::MFD_CLOEXEC);
            assert!(raw >= 0);
            let unsealable = OwnedFd::from_raw_fd(raw);
            let error = seal(&unsealable).unwrap_err();
            assert!(error.to_string().contains("sealed shared memory"), "{error}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn posix_shm_path_leaves_no_name() {
        let fd = create_posix_shm(4096).unwrap();
        let m = attach(std::os::fd::AsFd::as_fd(&fd), 4096).unwrap();
        assert_eq!(m.len(), 4096);
        #[cfg(target_os = "linux")]
        {
            let pid = format!("stpc-{:08x}-", std::process::id());
            let leaked: Vec<_> = std::fs::read_dir("/dev/shm")
                .map(|dir| dir.flatten().filter(|e| e.file_name().to_string_lossy().starts_with(&pid)).collect())
                .unwrap_or_default();
            assert!(leaked.is_empty(), "leaked: {leaked:?}");
        }
    }
}
