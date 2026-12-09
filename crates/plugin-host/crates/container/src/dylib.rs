//! Loading a plug-in's shared library: `dlopen` on Unix, `LoadLibraryExW` on Windows.

use std::ffi::{c_void, CStr};
use std::path::Path;

/// Loads the library at `path` and returns its handle. The library is never unloaded through
/// this handle (CLAP libraries stay loaded for the container's life).
///
/// Windows: with `LOAD_WITH_ALTERED_SEARCH_PATH`, so that DLLs the plug-in depends on are
/// found in its own folder, as other hosts load plug-ins; a missing dependency is an error
/// message, not a system dialog (the container sets its error mode at start).
///
/// # Safety
/// Runs the library's initialisers.
pub unsafe fn open(path: &Path) -> Result<*mut c_void, String> {
    #[cfg(unix)]
    {
        let c_path = std::ffi::CString::new(path.to_string_lossy().as_bytes()).map_err(|_| "bad path".to_string())?;
        let handle = libc::dlopen(c_path.as_ptr(), libc::RTLD_NOW | libc::RTLD_LOCAL);
        if handle.is_null() {
            let reason = libc::dlerror();
            let reason = if reason.is_null() { "unknown error".into() } else { CStr::from_ptr(reason).to_string_lossy() };
            return Err(format!("cannot load {}: {reason}", path.display()));
        }
        Ok(handle)
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::System::LibraryLoader::{LoadLibraryExW, LOAD_WITH_ALTERED_SEARCH_PATH};
        // The altered search path needs an absolute path.
        let absolute = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
        let wide: Vec<u16> = absolute.as_os_str().encode_wide().chain(std::iter::once(0)).collect();
        let handle = LoadLibraryExW(wide.as_ptr(), std::ptr::null_mut(), LOAD_WITH_ALTERED_SEARCH_PATH);
        if handle.is_null() {
            return Err(load_error(path, std::io::Error::last_os_error()));
        }
        Ok(handle)
    }
}

/// The address of an exported symbol, or null.
///
/// # Safety
/// `handle` must come from [`open`].
pub unsafe fn symbol(handle: *mut c_void, name: &CStr) -> *mut c_void {
    #[cfg(unix)]
    {
        libc::dlsym(handle, name.as_ptr())
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::LibraryLoader::GetProcAddress;
        match GetProcAddress(handle, name.as_ptr().cast()) {
            Some(function) => function as *mut c_void,
            None => std::ptr::null_mut(),
        }
    }
}

/// Unloads a library loaded with [`open`].
///
/// # Safety
/// Nothing of the library may be in use any more.
pub unsafe fn close(handle: *mut c_void) {
    #[cfg(unix)]
    libc::dlclose(handle);
    #[cfg(windows)]
    windows_sys::Win32::Foundation::FreeLibrary(handle);
}

/// Windows: a readable message for a library that could not be loaded. The system's own texts
/// carry placeholders ("%1 is not a valid Win32 application") and name no cause a user can act
/// on.
#[cfg(windows)]
pub fn load_error(path: &Path, error: std::io::Error) -> String {
    const ERROR_MOD_NOT_FOUND: i32 = 126;
    const ERROR_PROC_NOT_FOUND: i32 = 127;
    const ERROR_DLL_INIT_FAILED: i32 = 1114;
    const ERROR_BAD_EXE_FORMAT: i32 = 193;
    const ERROR_FILE_NOT_FOUND: i32 = 2;
    const ERROR_PATH_NOT_FOUND: i32 = 3;
    let reason = match error.raw_os_error() {
        Some(ERROR_BAD_EXE_FORMAT) => "it is not a plug-in for this computer (not a 64-bit Windows library: \
                                      another kind of file, a damaged one, or a plug-in built for another \
                                      processor, such as 32-bit or ARM64)"
            .to_string(),
        Some(ERROR_MOD_NOT_FOUND) if path.exists() => {
            "a library it needs is missing (reinstalling the plug-in usually brings it back)".to_string()
        }
        Some(ERROR_FILE_NOT_FOUND | ERROR_PATH_NOT_FOUND | ERROR_MOD_NOT_FOUND) => "the file does not exist".to_string(),
        Some(ERROR_PROC_NOT_FOUND) => "it needs a function this system or one of its libraries lacks".to_string(),
        Some(ERROR_DLL_INIT_FAILED) => "its start-up code failed".to_string(),
        _ => error.to_string().replace("%1", "the file"),
    };
    format!("cannot load {}: {reason}", path.display())
}

#[cfg(all(test, windows))]
mod tests {
    #[test]
    fn load_errors_read_well() {
        let path = std::env::temp_dir().join(format!("stpc-not-a-plugin-{}.clap", std::process::id()));
        std::fs::write(&path, b"just text").unwrap();
        // SAFETY: loading a text file fails before anything runs.
        let error = unsafe { super::open(&path) }.unwrap_err();
        assert!(error.contains("is not a plug-in for this computer") && !error.contains("%1"), "{error}");
        std::fs::remove_file(&path).unwrap();
        let missing = std::env::temp_dir().join("stpc-missing-plugin.clap");
        let error = unsafe { super::open(&missing) }.unwrap_err();
        assert!(error.contains("does not exist"), "{error}");
    }
}
