//! Shared memory on Windows: an unnamed section backed by the page file.
//!
//! The host creates it with `CreateFileMappingW(INVALID_HANDLE_VALUE, ..., no name)` and the
//! control channel duplicates the handle into the container. Without a name the section can
//! only be reached through a handle, so nothing outlives the two processes, however they end.
//! A page-file backed section has a fixed size (it can be neither shrunk nor grown), which
//! gives the guarantee the Linux seals give: the plug-in process cannot pull memory out from
//! under the host.

use std::io;
use std::os::windows::io::{AsRawHandle, BorrowedHandle, FromRawHandle, OwnedHandle};

use windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE;
use windows_sys::Win32::System::Memory::{
    CreateFileMappingW, MapViewOfFile, UnmapViewOfFile, VirtualQuery, FILE_MAP_READ, FILE_MAP_WRITE,
    MEMORY_BASIC_INFORMATION, MEMORY_MAPPED_VIEW_ADDRESS, PAGE_READWRITE,
};

/// A shared mapping; unmapped on drop.
pub struct Mapping {
    ptr: *mut u8,
    len: usize,
}

// SAFETY: the mapping is plain memory; all access goes through the region protocol.
unsafe impl Send for Mapping {}
unsafe impl Sync for Mapping {}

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

impl Drop for Mapping {
    fn drop(&mut self) {
        // SAFETY: `ptr` is the base of a view mapped by `map_view` below.
        unsafe { UnmapViewOfFile(MEMORY_MAPPED_VIEW_ADDRESS { Value: self.ptr.cast() }) };
    }
}

/// Maps the whole section and returns the view with the size the system reports for it
/// (the section's size rounded up to whole pages).
fn map_view(section: BorrowedHandle<'_>) -> io::Result<(*mut u8, usize)> {
    // SAFETY: a valid section handle; offset 0, length 0 maps the whole section.
    let view = unsafe { MapViewOfFile(section.as_raw_handle(), FILE_MAP_READ | FILE_MAP_WRITE, 0, 0, 0) };
    if view.Value.is_null() {
        return Err(io::Error::last_os_error());
    }
    let mut info: MEMORY_BASIC_INFORMATION = unsafe { std::mem::zeroed() };
    // SAFETY: `info` is a valid out-parameter of the size passed.
    let got = unsafe { VirtualQuery(view.Value, &mut info, std::mem::size_of::<MEMORY_BASIC_INFORMATION>()) };
    if got == 0 {
        let err = io::Error::last_os_error();
        // SAFETY: the view was just mapped.
        unsafe { UnmapViewOfFile(view) };
        return Err(err);
    }
    Ok((view.Value.cast(), info.RegionSize))
}

/// Creates a zero-filled shared section of `len` bytes and maps it.
pub fn create(len: usize) -> io::Result<(OwnedHandle, Mapping)> {
    let size = len as u64;
    // SAFETY: page-file backed (no file), no security attributes (not inheritable), no name.
    let raw = unsafe {
        CreateFileMappingW(
            INVALID_HANDLE_VALUE,
            std::ptr::null(),
            PAGE_READWRITE,
            (size >> 32) as u32,
            size as u32,
            std::ptr::null(),
        )
    };
    if raw.is_null() {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: a new handle this process owns.
    let section = unsafe { OwnedHandle::from_raw_handle(raw) };
    let (ptr, _) = map_view(std::os::windows::io::AsHandle::as_handle(&section))?;
    Ok((section, Mapping { ptr, len }))
}

/// Maps a section received from the other process. Fails if it is smaller than `len`.
pub fn attach(section: BorrowedHandle<'_>, len: usize) -> io::Result<Mapping> {
    let (ptr, size) = map_view(section)?;
    let mapping = Mapping { ptr, len };
    if size < len {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("shared object has {size} bytes, {len} expected"),
        ));
    }
    Ok(mapping)
}
