//! Filesystem operations the standard library lacks: publishing a file or folder under a name
//! only if that name is free, and operations relative to an open directory, which keep working on
//! the same directory object even if its path is renamed or replaced meanwhile (Unix: `openat` and
//! friends; Windows: a directory handle that allows renaming, whose current path is asked for
//! before each operation).

use std::path::Path;

/// Renames `from` to `to`, failing if `to` exists. Atomic: `to` is either absent or complete.
pub(crate) fn rename_exclusive(from: &Path, to: &Path) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let from = std::ffi::CString::new(from.as_os_str().as_bytes())?;
        let to = std::ffi::CString::new(to.as_os_str().as_bytes())?;
        unix::rename_exclusive_raw(libc::AT_FDCWD, &from, libc::AT_FDCWD, &to, false)
    }
    #[cfg(windows)]
    {
        windows::move_file(from, to, false)
    }
    #[cfg(not(any(unix, windows)))]
    {
        // A hard link fails when the target exists and appears atomically.
        std::fs::hard_link(from, to)?;
        std::fs::remove_file(from)
    }
}

#[cfg(unix)]
pub(crate) use unix::*;
#[cfg(windows)]
pub(crate) use windows::*;

#[cfg(unix)]
mod unix {
    use std::ffi::{CStr, CString, OsString};
    use std::io;
    use std::os::fd::{AsRawFd, FromRawFd, OwnedFd, RawFd};
    use std::os::unix::ffi::{OsStrExt, OsStringExt};
    use std::path::Path;

    /// An open directory: operations relative to it keep acting on the same directory.
    pub(crate) type Dir = OwnedFd;

    /// What `stat` says about a file, reduced to what identifies it and reveals a change.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub(crate) struct Identity {
        pub device: u64,
        pub inode: u64,
        pub mode: u32,
        pub size: i64,
        modified: (i64, i64),
        changed: (i64, i64),
    }

    /// File type bits of a mode.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub(crate) enum Kind {
        File,
        Directory,
        Other,
    }

    // The field types of `stat` differ between platforms; the casts are not redundant on all.
    #[allow(clippy::unnecessary_cast)]
    impl Identity {
        fn new(value: &libc::stat) -> Identity {
            Identity {
                device: value.st_dev as u64,
                inode: value.st_ino as u64,
                mode: value.st_mode as u32,
                size: value.st_size as i64,
                modified: (value.st_mtime as i64, value.st_mtime_nsec as i64),
                changed: (value.st_ctime as i64, value.st_ctime_nsec as i64),
            }
        }

        pub fn kind(&self) -> Kind {
            match self.mode & libc::S_IFMT as u32 {
                x if x == libc::S_IFREG as u32 => Kind::File,
                x if x == libc::S_IFDIR as u32 => Kind::Directory,
                _ => Kind::Other,
            }
        }

        /// Same filesystem object (whatever happened to its content).
        pub fn same_object(&self, other: &Identity) -> bool {
            self.device == other.device && self.inode == other.inode && self.kind() == other.kind()
        }
    }

    fn name(value: &str) -> io::Result<CString> {
        CString::new(value).map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "name contains a NUL byte"))
    }

    fn check(result: libc::c_int) -> io::Result<()> {
        if result == 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }

    const DIRECTORY_FLAGS: libc::c_int = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;

    /// Opens a directory by path without following a symbolic link in the last component.
    pub(crate) fn open_dir(path: &Path) -> io::Result<OwnedFd> {
        let path = CString::new(path.as_os_str().as_bytes())?;
        // SAFETY: `path` is a valid NUL-terminated string; the returned descriptor is owned here.
        let fd = unsafe { libc::open(path.as_ptr(), DIRECTORY_FLAGS) };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(unsafe { OwnedFd::from_raw_fd(fd) })
    }

    /// Opens the directory `leaf` inside `dir`, not following a symbolic link.
    pub(crate) fn open_dir_at(dir: &Dir, leaf: &str) -> io::Result<OwnedFd> {
        let leaf = name(leaf)?;
        // SAFETY: valid descriptor and NUL-terminated string.
        let fd = unsafe { libc::openat(dir.as_raw_fd(), leaf.as_ptr(), DIRECTORY_FLAGS) };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(unsafe { OwnedFd::from_raw_fd(fd) })
    }

    pub(crate) fn mkdir_at(dir: &Dir, leaf: &str, mode: u32) -> io::Result<()> {
        let leaf = name(leaf)?;
        // SAFETY: valid descriptor and NUL-terminated string.
        check(unsafe { libc::mkdirat(dir.as_raw_fd(), leaf.as_ptr(), mode as libc::mode_t) })
    }

    /// Removes the entry `leaf` of `dir`: an empty directory when `directory`, else a file or
    /// symbolic link (which is removed itself, never followed).
    pub(crate) fn unlink_at(dir: &Dir, leaf: &str, directory: bool) -> io::Result<()> {
        let leaf = name(leaf)?;
        // SAFETY: valid descriptor and NUL-terminated string.
        check(unsafe { libc::unlinkat(dir.as_raw_fd(), leaf.as_ptr(), if directory { libc::AT_REMOVEDIR } else { 0 }) })
    }

    pub(crate) fn chmod_fd(fd: &Dir, mode: u32) -> io::Result<()> {
        // SAFETY: valid descriptor.
        check(unsafe { libc::fchmod(fd.as_raw_fd(), mode as libc::mode_t) })
    }

    pub(crate) fn stat_fd(fd: &Dir) -> io::Result<Identity> {
        // SAFETY: `value` is a properly sized, writable `stat`; all-zero is a valid bit pattern.
        let mut value: libc::stat = unsafe { std::mem::zeroed() };
        check(unsafe { libc::fstat(fd.as_raw_fd(), &mut value) })?;
        Ok(Identity::new(&value))
    }

    fn optional(result: libc::c_int, value: &libc::stat) -> io::Result<Option<Identity>> {
        if result == 0 {
            return Ok(Some(Identity::new(value)));
        }
        let error = io::Error::last_os_error();
        if error.raw_os_error() == Some(libc::ENOENT) {
            Ok(None)
        } else {
            Err(error)
        }
    }

    /// The entry `leaf` of `dir` itself (a symbolic link is not followed); `None` when absent.
    pub(crate) fn stat_at(dir: &Dir, leaf: &str) -> io::Result<Option<Identity>> {
        let leaf = name(leaf)?;
        // SAFETY: as in `stat_fd`, plus a valid NUL-terminated string.
        let mut value: libc::stat = unsafe { std::mem::zeroed() };
        let result = unsafe { libc::fstatat(dir.as_raw_fd(), leaf.as_ptr(), &mut value, libc::AT_SYMLINK_NOFOLLOW) };
        optional(result, &value)
    }

    /// `path` itself (a symbolic link is not followed); `None` when absent.
    pub(crate) fn lstat(path: &Path) -> io::Result<Option<Identity>> {
        let path = CString::new(path.as_os_str().as_bytes())?;
        // SAFETY: as in `stat_at`.
        let mut value: libc::stat = unsafe { std::mem::zeroed() };
        let result = unsafe { libc::lstat(path.as_ptr(), &mut value) };
        optional(result, &value)
    }

    pub(crate) fn rename_at(from_dir: &Dir, from: &str, to_dir: &Dir, to: &str) -> io::Result<()> {
        let (from, to) = (name(from)?, name(to)?);
        // SAFETY: valid descriptors and NUL-terminated strings.
        check(unsafe { libc::renameat(from_dir.as_raw_fd(), from.as_ptr(), to_dir.as_raw_fd(), to.as_ptr()) })
    }

    /// Renames without replacing: fails with "already exists" when `to` is taken.
    pub(crate) fn rename_exclusive_at(from_dir: &Dir, from: &str, to_dir: &Dir, to: &str, directory: bool) -> io::Result<()> {
        rename_exclusive_raw(from_dir.as_raw_fd(), &name(from)?, to_dir.as_raw_fd(), &name(to)?, directory)
    }

    pub(super) fn rename_exclusive_raw(from_dir: RawFd, from: &CStr, to_dir: RawFd, to: &CStr, directory: bool) -> io::Result<()> {
        // The kernel's atomic "rename unless the target exists".
        #[cfg(any(target_os = "linux", target_os = "android"))]
        // SAFETY: renameat2 takes two (descriptor, NUL-terminated path) pairs and a flag word.
        let result = unsafe { libc::syscall(libc::SYS_renameat2, from_dir, from.as_ptr(), to_dir, to.as_ptr(), libc::RENAME_NOREPLACE) as libc::c_int };
        #[cfg(any(target_os = "macos", target_os = "ios"))]
        // SAFETY: renameatx_np has the same shape as renameat2.
        let result = unsafe { libc::renameatx_np(from_dir, from.as_ptr(), to_dir, to.as_ptr(), libc::RENAME_EXCL) };
        #[cfg(any(target_os = "linux", target_os = "android", target_os = "macos", target_os = "ios"))]
        {
            if result == 0 {
                return Ok(());
            }
            let error = io::Error::last_os_error();
            // Only a filesystem (or kernel) without the call falls through to the portable way.
            if !matches!(error.raw_os_error(), Some(libc::EINVAL) | Some(libc::ENOSYS) | Some(libc::ENOTSUP)) {
                return Err(error);
            }
        }
        if directory {
            // Creating the target directory is exclusive; renaming a directory onto an empty
            // directory then replaces it atomically.
            // SAFETY: valid descriptors and NUL-terminated strings.
            check(unsafe { libc::mkdirat(to_dir, to.as_ptr(), 0o700) })?;
            let renamed = check(unsafe { libc::renameat(from_dir, from.as_ptr(), to_dir, to.as_ptr()) });
            if renamed.is_err() {
                unsafe { libc::unlinkat(to_dir, to.as_ptr(), libc::AT_REMOVEDIR) };
            }
            renamed
        } else {
            // A hard link fails when the target exists and appears atomically.
            // SAFETY: valid descriptors and NUL-terminated strings.
            check(unsafe { libc::linkat(from_dir, from.as_ptr(), to_dir, to.as_ptr(), 0) })?;
            check(unsafe { libc::unlinkat(from_dir, from.as_ptr(), 0) })
        }
    }

    /// The names in a directory, without "." and "..".
    pub(crate) fn names(dir: &Dir) -> io::Result<Vec<OsString>> {
        // A fresh open file description: the listing must not share a read offset with `dir`.
        // SAFETY: valid descriptor and a static NUL-terminated string.
        let copy = unsafe { libc::openat(dir.as_raw_fd(), c".".as_ptr(), DIRECTORY_FLAGS) };
        if copy < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: `copy` is an open directory descriptor; on success the stream owns it.
        let stream = unsafe { libc::fdopendir(copy) };
        if stream.is_null() {
            let error = io::Error::last_os_error();
            unsafe { libc::close(copy) };
            return Err(error);
        }
        let mut result = Vec::new();
        let outcome = loop {
            clear_errno();
            // SAFETY: `stream` is a valid directory stream until `closedir` below.
            let entry = unsafe { libc::readdir(stream) };
            if entry.is_null() {
                let error = io::Error::last_os_error();
                break if !ERRNO_CLEARED || error.raw_os_error().unwrap_or(0) == 0 { Ok(()) } else { Err(error) };
            }
            // SAFETY: `d_name` is a NUL-terminated string inside the entry `readdir` returned.
            let leaf = unsafe { CStr::from_ptr((*entry).d_name.as_ptr()) }.to_bytes();
            if leaf != b"." && leaf != b".." {
                result.push(OsString::from_vec(leaf.to_vec()));
            }
        };
        // SAFETY: `stream` came from `fdopendir` and is closed exactly once.
        unsafe { libc::closedir(stream) };
        outcome.map(|()| result)
    }

    /// Whether `clear_errno` works here, so that a null `readdir` result can be told apart
    /// from an error. Elsewhere a null result is taken as the end of the directory.
    const ERRNO_CLEARED: bool = cfg!(any(target_os = "linux", target_os = "macos", target_os = "ios", target_os = "freebsd"));

    fn clear_errno() {
        // SAFETY: the errno location is a valid thread-local integer.
        #[cfg(target_os = "linux")]
        unsafe {
            *libc::__errno_location() = 0
        };
        #[cfg(any(target_os = "macos", target_os = "ios", target_os = "freebsd"))]
        unsafe {
            *libc::__error() = 0
        };
    }
}

#[cfg(windows)]
mod windows {
    use std::ffi::OsString;
    use std::io;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::path::{Path, PathBuf};

    use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_INVALID_PARAMETER, ERROR_NOT_SUPPORTED, ERROR_PATH_NOT_FOUND, HANDLE, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FileBasicInfo, FileDispositionInfo, FileDispositionInfoEx, GetFileInformationByHandle, GetFileInformationByHandleEx,
        GetFinalPathNameByHandleW, MoveFileExW, SetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, DELETE, FILE_ATTRIBUTE_DIRECTORY,
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_BASIC_INFO, FILE_DISPOSITION_FLAG_DELETE, FILE_DISPOSITION_FLAG_POSIX_SEMANTICS, FILE_DISPOSITION_INFO,
        FILE_DISPOSITION_INFO_EX, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_LIST_DIRECTORY, FILE_NAME_NORMALIZED,
        FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, MOVEFILE_REPLACE_EXISTING, OPEN_EXISTING, SYNCHRONIZE,
        VOLUME_NAME_DOS,
    };

    /// An open directory. The handle shares reading, writing and deletion, and operations
    /// relative to it ask for its current path first, so they act on this directory object. While
    /// it is open Windows refuses to rename the folders that contain it, so the export's parent
    /// and staging folders cannot be moved away and replaced under a running export.
    pub(crate) struct Dir(Option<OwnedHandle>);

    impl Dir {
        fn handle(&self) -> io::Result<&OwnedHandle> {
            self.0.as_ref().ok_or_else(|| io::Error::other("the folder was let go"))
        }

        /// Lets go of the folder. On a volume without POSIX deletion (a network share) a folder
        /// that was deleted goes only when its last handle closes.
        pub(crate) fn close(&mut self) {
            self.0 = None;
        }
    }

    /// What the system says about a file, reduced to what identifies it and reveals a change.
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub(crate) struct Identity {
        pub device: u64,
        pub inode: u64,
        /// The file attributes.
        pub mode: u32,
        pub size: i64,
        modified: i64,
        changed: i64,
    }

    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub(crate) enum Kind {
        File,
        Directory,
        Other,
    }

    impl Identity {
        pub fn kind(&self) -> Kind {
            // A link or junction is never followed: it is neither a file nor a folder here.
            if self.mode & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                Kind::Other
            } else if self.mode & FILE_ATTRIBUTE_DIRECTORY != 0 {
                Kind::Directory
            } else {
                Kind::File
            }
        }

        /// Same filesystem object (whatever happened to its content).
        pub fn same_object(&self, other: &Identity) -> bool {
            self.device == other.device && self.inode == other.inode && self.kind() == other.kind()
        }
    }

    /// `path` for the wide-character file functions: a long path (export staging folders nest
    /// deeply) gets the `\\?\` form, which the functions need beyond 260 characters, as the
    /// standard library does for its own calls.
    fn wide(path: &Path) -> io::Result<Vec<u16>> {
        let mut text: Vec<u16> = path.as_os_str().encode_wide().collect();
        if text.contains(&0) {
            return Err(io::Error::new(io::ErrorKind::InvalidInput, "name contains a NUL character"));
        }
        let backslash = u16::from(b'\\');
        if text.len() >= 248 && !text.starts_with(&[backslash, backslash]) {
            // The full path with \ separators and without . and .., which the \\?\ form takes
            // literally.
            let full: Vec<u16> = std::path::absolute(path)?.as_os_str().encode_wide().map(|unit| if unit == u16::from(b'/') { backslash } else { unit }).collect();
            let prefix: &str = if full.starts_with(&[backslash, backslash]) { "\\\\?\\UNC" } else { "\\\\?\\" };
            let rest = if full.starts_with(&[backslash, backslash]) { &full[1..] } else { &full[..] };
            text = prefix.encode_utf16().chain(rest.iter().copied()).collect();
        }
        text.push(0);
        Ok(text)
    }

    /// Opens `path` itself (a link is opened, not followed) with `access`, sharing everything.
    fn open(path: &Path, access: u32) -> io::Result<OwnedHandle> {
        let name = wide(path)?;
        // SAFETY: a NUL-terminated path; the handle is owned at once.
        let handle = unsafe {
            CreateFileW(
                name.as_ptr(),
                access,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                std::ptr::null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
                std::ptr::null_mut(),
            )
        };
        if handle == INVALID_HANDLE_VALUE || handle.is_null() {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: a valid handle nothing else owns.
        Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
    }

    fn raw(handle: &OwnedHandle) -> HANDLE {
        handle.as_raw_handle() as HANDLE
    }

    fn identity(handle: &OwnedHandle) -> io::Result<Identity> {
        // SAFETY: all-zero values are valid for both structures, which the calls fill in.
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(raw(handle), &mut info) } == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut basic = FILE_BASIC_INFO::default();
        let size = std::mem::size_of::<FILE_BASIC_INFO>() as u32;
        // SAFETY: the buffer is a FILE_BASIC_INFO of the size given.
        if unsafe { GetFileInformationByHandleEx(raw(handle), FileBasicInfo, (&mut basic as *mut FILE_BASIC_INFO).cast(), size) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Identity {
            device: u64::from(info.dwVolumeSerialNumber),
            inode: (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow),
            mode: info.dwFileAttributes,
            size: ((u64::from(info.nFileSizeHigh) << 32) | u64::from(info.nFileSizeLow)) as i64,
            modified: basic.LastWriteTime,
            changed: basic.ChangeTime,
        })
    }

    fn is_absent(error: &io::Error) -> bool {
        matches!(error.raw_os_error().map(|code| code as u32), Some(ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND))
    }

    fn not_a_directory() -> io::Error {
        io::Error::new(io::ErrorKind::NotADirectory, "not a folder (or a link to one, which is not followed)")
    }

    /// The directory's path now.
    fn current(dir: &Dir) -> io::Result<PathBuf> {
        let mut buffer = vec![0u16; 512];
        loop {
            // SAFETY: the buffer holds `len` characters.
            let length = unsafe { GetFinalPathNameByHandleW(raw(dir.handle()?), buffer.as_mut_ptr(), buffer.len() as u32, FILE_NAME_NORMALIZED | VOLUME_NAME_DOS) } as usize;
            if length == 0 {
                return Err(io::Error::last_os_error());
            }
            if length < buffer.len() {
                return Ok(PathBuf::from(OsString::from_wide(&buffer[..length])));
            }
            buffer.resize(length + 1, 0);
        }
    }

    fn leaf_of(dir: &Dir, leaf: &str) -> io::Result<PathBuf> {
        Ok(current(dir)?.join(leaf))
    }

    /// Opens a directory by path; a link or junction in the last component is refused.
    pub(crate) fn open_dir(path: &Path) -> io::Result<Dir> {
        let handle = open(path, FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES | SYNCHRONIZE)?;
        if identity(&handle)?.kind() != Kind::Directory {
            return Err(not_a_directory());
        }
        Ok(Dir(Some(handle)))
    }

    /// Opens the directory `leaf` inside `dir`, not following a link.
    pub(crate) fn open_dir_at(dir: &Dir, leaf: &str) -> io::Result<Dir> {
        open_dir(&leaf_of(dir, leaf)?)
    }

    pub(crate) fn mkdir_at(dir: &Dir, leaf: &str, _mode: u32) -> io::Result<()> {
        std::fs::create_dir(leaf_of(dir, leaf)?)
    }

    /// Removes the entry `leaf` of `dir`: an empty directory when `directory`, else a file or a
    /// link (which is removed itself, never followed). The name goes at once (POSIX semantics
    /// where the volume has them), also while handles to the entry are still open.
    pub(crate) fn unlink_at(dir: &Dir, leaf: &str, directory: bool) -> io::Result<()> {
        let handle = open(&leaf_of(dir, leaf)?, DELETE | FILE_READ_ATTRIBUTES | SYNCHRONIZE)?;
        let kind = identity(&handle)?.kind();
        if directory && kind != Kind::Directory {
            return Err(not_a_directory());
        }
        if !directory && kind == Kind::Directory {
            return Err(io::Error::new(io::ErrorKind::IsADirectory, "a folder"));
        }
        let posix = FILE_DISPOSITION_INFO_EX { Flags: FILE_DISPOSITION_FLAG_DELETE | FILE_DISPOSITION_FLAG_POSIX_SEMANTICS };
        // SAFETY: the buffer is a FILE_DISPOSITION_INFO_EX of the size given.
        let done = unsafe {
            SetFileInformationByHandle(raw(&handle), FileDispositionInfoEx, (&posix as *const FILE_DISPOSITION_INFO_EX).cast(), std::mem::size_of::<FILE_DISPOSITION_INFO_EX>() as u32)
        };
        if done != 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        if !matches!(error.raw_os_error().map(|code| code as u32), Some(ERROR_INVALID_PARAMETER | ERROR_NOT_SUPPORTED)) {
            return Err(error);
        }
        // A volume without POSIX deletion (FAT): deleted when the last handle closes.
        let classic = FILE_DISPOSITION_INFO { DeleteFile: true };
        // SAFETY: as above, with a FILE_DISPOSITION_INFO.
        let done = unsafe {
            SetFileInformationByHandle(raw(&handle), FileDispositionInfo, (&classic as *const FILE_DISPOSITION_INFO).cast(), std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32)
        };
        if done != 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }

    /// Windows folders have no Unix mode; access follows the parent folder.
    pub(crate) fn chmod_fd(_dir: &Dir, _mode: u32) -> io::Result<()> {
        Ok(())
    }

    pub(crate) fn stat_fd(dir: &Dir) -> io::Result<Identity> {
        identity(dir.handle()?)
    }

    /// `path` itself (a link is not followed); `None` when absent.
    pub(crate) fn lstat(path: &Path) -> io::Result<Option<Identity>> {
        match open(path, FILE_READ_ATTRIBUTES | SYNCHRONIZE) {
            Ok(handle) => identity(&handle).map(Some),
            Err(error) if is_absent(&error) => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// The entry `leaf` of `dir` itself (a link is not followed); `None` when absent.
    pub(crate) fn stat_at(dir: &Dir, leaf: &str) -> io::Result<Option<Identity>> {
        lstat(&leaf_of(dir, leaf)?)
    }

    pub(super) fn move_file(from: &Path, to: &Path, replace: bool) -> io::Result<()> {
        let (from, to) = (wide(from)?, wide(to)?);
        // SAFETY: two NUL-terminated paths. Without MOVEFILE_REPLACE_EXISTING the move fails when
        // the target exists; on one volume it is a rename, atomic either way.
        if unsafe { MoveFileExW(from.as_ptr(), to.as_ptr(), if replace { MOVEFILE_REPLACE_EXISTING } else { 0 }) } != 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }

    /// Renames, replacing a file at `to`. A folder takes the place of an empty folder (Windows
    /// cannot rename over a folder, so the empty one is removed first).
    pub(crate) fn rename_at(from_dir: &Dir, from: &str, to_dir: &Dir, to: &str) -> io::Result<()> {
        let (source, target) = (leaf_of(from_dir, from)?, leaf_of(to_dir, to)?);
        let moving_folder = lstat(&source)?.is_some_and(|item| item.kind() == Kind::Directory);
        if moving_folder && lstat(&target)?.is_some_and(|item| item.kind() == Kind::Directory) {
            unlink_at(to_dir, to, true)?;
            return move_file(&source, &target, false);
        }
        move_file(&source, &target, true)
    }

    /// Renames without replacing: fails with "already exists" when `to` is taken.
    pub(crate) fn rename_exclusive_at(from_dir: &Dir, from: &str, to_dir: &Dir, to: &str, _directory: bool) -> io::Result<()> {
        move_file(&leaf_of(from_dir, from)?, &leaf_of(to_dir, to)?, false)
    }

    /// The names in a directory.
    pub(crate) fn names(dir: &Dir) -> io::Result<Vec<OsString>> {
        std::fs::read_dir(current(dir)?)?.map(|entry| entry.map(|entry| entry.file_name())).collect()
    }
}
