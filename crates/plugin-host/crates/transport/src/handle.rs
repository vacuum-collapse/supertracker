//! The operating system's resource types as they travel with control frames: file
//! descriptors on Unix, handles on Windows. Code that only passes them along uses these names
//! and stays the same on every platform.

#[cfg(unix)]
pub use std::os::fd::{BorrowedFd as Borrowed, OwnedFd as Owned};
#[cfg(windows)]
pub use std::os::windows::io::{BorrowedHandle as Borrowed, OwnedHandle as Owned};

/// Borrows an owned descriptor or handle (`as_fd` / `as_handle` under one name).
pub trait AsBorrowed {
    fn borrowed(&self) -> Borrowed<'_>;
}

impl AsBorrowed for Owned {
    #[cfg(unix)]
    fn borrowed(&self) -> Borrowed<'_> {
        std::os::fd::AsFd::as_fd(self)
    }
    #[cfg(windows)]
    fn borrowed(&self) -> Borrowed<'_> {
        std::os::windows::io::AsHandle::as_handle(self)
    }
}
