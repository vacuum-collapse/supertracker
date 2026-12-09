//! Windows: the container's main thread (a Win32 message loop that drives the runtime) and
//! the windows plug-in editors are shown in. See `docs/PLUGIN_CONTAINER.md`.

pub mod app;
pub mod editor_window;
pub mod png;

/// Wide, NUL-terminated copy of `text` for Win32 calls.
pub(crate) fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}
