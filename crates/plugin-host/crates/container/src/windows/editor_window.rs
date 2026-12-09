//! The window a plug-in editor is shown in on Windows (VST3 views, embedded CLAP editors).
//! Main thread only: a window belongs to the thread that created it, and its messages come
//! through that thread's loop (`windows::app`).
//!
//! An `EditorWindow` is a top-level window of the container process with one child window,
//! the *content* window, that always fills the client area. The plug-in's view is attached
//! to the content window (`IPlugView::attached(hwnd, kPlatformTypeHWND)`, CLAP
//! `gui.set_parent` with the `win32` API). Sizes are in physical pixels, as VST3 and CLAP
//! count them on Windows; the scale (the window's DPI / 96) is reported to the owner when
//! the window opens and whenever it moves to a monitor with another DPI (`WM_DPICHANGED`,
//! the process is per-monitor DPI aware, version 2).
//!
//! # How editor windows behave next to the host application
//!
//! As on macOS (mode `floating`, the default): an editor window opens without taking the
//! keyboard from the host (`SW_SHOWNOACTIVATE`), and it stays above the host's windows while
//! the user works in the host: while the foreground window belongs to the host (this
//! process's parent), to this container or to another container (the same executable), the
//! editor windows are *topmost*. When another application comes to the foreground they lose
//! that and are placed behind its window, as the windows of any inactive application are.
//! The foreground is followed with a `EVENT_SYSTEM_FOREGROUND` hook.
//! `STPC_EDITOR_WINDOWS=normal` selects plain windows without the tracking.
//!
//! Windows lets a background process take the foreground only with permission:
//! [`EditorWindow::focus`] raises the window and asks for the foreground, which succeeds when
//! the host has called `AllowSetForegroundWindow(container pid)` first (the counterpart of
//! yielding activation on macOS 14); otherwise the window is raised without the keyboard.

use std::cell::{Cell, RefCell};
use std::ffi::c_void;
use std::rc::Rc;

use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, ReleaseDC, SelectObject, BITMAPINFO,
    BITMAPINFOHEADER, BI_RGB, COLOR_WINDOW, DIB_RGB_COLORS, HBRUSH,
};
use windows_sys::Win32::Storage::Xps::{PrintWindow, PW_CLIENTONLY};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::Accessibility::{SetWinEventHook, HWINEVENTHOOK};
use windows_sys::Win32::UI::HiDpi::{AdjustWindowRectExForDpi, GetDpiForWindow};
use windows_sys::Win32::UI::WindowsAndMessaging::*;

use super::wide;

/// Content size of a new window until the owner sets one (pixels at 96 DPI; scaled).
const INITIAL_SIZE: (i32, i32) = (480, 320);

type CloseCallback = Box<dyn FnMut()>;
type ResizeCallback = Box<dyn FnMut(f64, f64)>;
type ScaleCallback = Box<dyn FnMut(f64)>;

struct Shared {
    window: Cell<HWND>,
    content: Cell<HWND>,
    on_close: RefCell<Option<CloseCallback>>,
    on_resize: RefCell<Option<ResizeCallback>>,
    on_scale: RefCell<Option<ScaleCallback>>,
    /// Bumped whenever `on_resize` is replaced, so a running callback is not put back.
    resize_generation: Cell<u64>,
    /// Closed by the user or by the owner: no callback fires any more.
    closed: Cell<bool>,
    /// The owner itself is resizing the window: do not report it back.
    quiet: Cell<bool>,
    resizable: Cell<bool>,
    last_size: Cell<(i32, i32)>,
}

impl Shared {
    fn user_closed(self: &Rc<Self>) {
        if self.closed.replace(true) {
            return;
        }
        unregister(self);
        // SAFETY: our own window; hidden now, destroyed by the owner (after the plug-in has
        // let go of the content window).
        unsafe { ShowWindow(self.window.get(), SW_HIDE) };
        // Taken out first: the callback may drop the `EditorWindow`.
        let callback = self.on_close.borrow_mut().take();
        if let Some(mut callback) = callback {
            callback();
        }
    }

    fn client_size(&self) -> (i32, i32) {
        let mut rect = RECT { left: 0, top: 0, right: 0, bottom: 0 };
        // SAFETY: our own window, valid out-parameter.
        unsafe { GetClientRect(self.window.get(), &mut rect) };
        ((rect.right - rect.left).max(0), (rect.bottom - rect.top).max(0))
    }

    fn resized(&self) {
        let (width, height) = self.client_size();
        // SAFETY: our own child window follows the client area.
        unsafe {
            SetWindowPos(self.content.get(), std::ptr::null_mut(), 0, 0, width, height, SWP_NOZORDER | SWP_NOACTIVATE)
        };
        if self.closed.get() || self.quiet.get() || width == 0 || height == 0 {
            return;
        }
        if self.last_size.replace((width, height)) == (width, height) {
            return;
        }
        let generation = self.resize_generation.get();
        let callback = self.on_resize.borrow_mut().take();
        if let Some(mut callback) = callback {
            callback(width as f64, height as f64);
            if self.resize_generation.get() == generation {
                *self.on_resize.borrow_mut() = Some(callback);
            }
        }
    }

    fn scale_changed(&self, scale: f64) {
        if self.closed.get() {
            return;
        }
        let callback = self.on_scale.borrow_mut().take();
        if let Some(mut callback) = callback {
            callback(scale);
            if self.on_scale.borrow().is_none() {
                *self.on_scale.borrow_mut() = Some(callback);
            }
        }
    }
}

fn shared_of(hwnd: HWND) -> Option<Rc<Shared>> {
    // SAFETY: GWLP_USERDATA holds an `Rc<Shared>` raw pointer set at creation (or 0); a
    // reference count is added for the caller.
    unsafe {
        let raw = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const Shared;
        if raw.is_null() {
            return None;
        }
        Rc::increment_strong_count(raw);
        Some(Rc::from_raw(raw))
    }
}

unsafe extern "system" fn window_proc(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match message {
        WM_NCCREATE => {
            let create = lparam as *const CREATESTRUCTW;
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, (*create).lpCreateParams as isize);
            DefWindowProcW(hwnd, message, wparam, lparam)
        }
        WM_CLOSE => {
            if let Some(shared) = shared_of(hwnd) {
                shared.user_closed();
            }
            0
        }
        WM_SIZE => {
            if wparam as u32 != SIZE_MINIMIZED {
                if let Some(shared) = shared_of(hwnd) {
                    shared.resized();
                }
            }
            0
        }
        WM_DPICHANGED => {
            let suggested = &*(lparam as *const RECT);
            if let Some(shared) = shared_of(hwnd) {
                // Move to the suggested place first; the owner then sets the size the plug-in
                // wants at the new scale.
                let was_quiet = shared.quiet.replace(true);
                SetWindowPos(
                    hwnd,
                    std::ptr::null_mut(),
                    suggested.left,
                    suggested.top,
                    suggested.right - suggested.left,
                    suggested.bottom - suggested.top,
                    SWP_NOZORDER | SWP_NOACTIVATE,
                );
                shared.quiet.set(was_quiet);
                shared.scale_changed((wparam & 0xFFFF) as f64 / 96.0);
            }
            0
        }
        WM_NCDESTROY => {
            let raw = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *const Shared;
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
            if !raw.is_null() {
                drop(Rc::from_raw(raw));
            }
            DefWindowProcW(hwnd, message, wparam, lparam)
        }
        _ => DefWindowProcW(hwnd, message, wparam, lparam),
    }
}

const WINDOW_CLASS: &str = "STPCEditorWindow";
const CONTENT_CLASS: &str = "STPCEditorContent";

fn register_classes() {
    thread_local! {
        static REGISTERED: Cell<bool> = const { Cell::new(false) };
    }
    if REGISTERED.with(|done| done.replace(true)) {
        return;
    }
    let (window, content) = (wide(WINDOW_CLASS), wide(CONTENT_CLASS));
    // SAFETY: plain class registration with static procedures; the names are copied.
    unsafe {
        let instance = GetModuleHandleW(std::ptr::null());
        let mut info: WNDCLASSEXW = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<WNDCLASSEXW>() as u32;
        info.hInstance = instance;
        info.hCursor = LoadCursorW(std::ptr::null_mut(), IDC_ARROW);
        info.hbrBackground = (COLOR_WINDOW + 1) as usize as HBRUSH;
        info.lpfnWndProc = Some(window_proc);
        info.lpszClassName = window.as_ptr();
        RegisterClassExW(&info);
        info.lpfnWndProc = Some(DefWindowProcW);
        info.lpszClassName = content.as_ptr();
        info.style = CS_DBLCLKS;
        RegisterClassExW(&info);
    }
}

// ---- foreground policy -------------------------------------------------------------------

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Floating,
    Normal,
}

thread_local! {
    static MODE: Mode = match std::env::var("STPC_EDITOR_WINDOWS").as_deref() {
        Ok("normal") => Mode::Normal,
        _ => Mode::Floating,
    };
    /// Open editor windows of this process.
    static WINDOWS: RefCell<Vec<Rc<Shared>>> = const { RefCell::new(Vec::new()) };
    static HOOK: Cell<HWINEVENTHOOK> = const { Cell::new(std::ptr::null_mut()) };
}

fn unregister(shared: &Rc<Shared>) {
    WINDOWS.with(|windows| windows.borrow_mut().retain(|entry| !Rc::ptr_eq(entry, shared)));
}

/// This process's parent (the host) and the file name of this executable.
fn parent_and_image() -> (u32, String) {
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    thread_local! {
        static CACHED: RefCell<Option<(u32, String)>> = const { RefCell::new(None) };
    }
    if let Some(found) = CACHED.with(|cached| cached.borrow().clone()) {
        return found;
    }
    let me = std::process::id();
    let mut found = (0, String::new());
    // SAFETY: a process snapshot walked with a correctly sized entry and closed at the end.
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot != INVALID_HANDLE_VALUE {
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut more = Process32FirstW(snapshot, &mut entry) != 0;
            while more {
                if entry.th32ProcessID == me {
                    let len = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
                    found = (entry.th32ParentProcessID, String::from_utf16_lossy(&entry.szExeFile[..len]).to_lowercase());
                    break;
                }
                more = Process32NextW(snapshot, &mut entry) != 0;
            }
            CloseHandle(snapshot);
        }
    }
    CACHED.with(|cached| *cached.borrow_mut() = Some(found.clone()));
    found
}

fn image_name_of(pid: u32) -> Option<String> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION};
    // SAFETY: plain process query into a local buffer; the handle is closed at once.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut buffer = [0u16; 1024];
        let mut len = buffer.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, 0, buffer.as_mut_ptr(), &mut len);
        CloseHandle(handle);
        (ok != 0).then(|| {
            let path = String::from_utf16_lossy(&buffer[..len as usize]);
            path.rsplit(['\\', '/']).next().unwrap_or("").to_lowercase()
        })
    }
}

/// Whether the foreground window belongs to the host, this container or a sibling container.
fn foreground_is_ours() -> bool {
    // SAFETY: plain queries.
    let pid = unsafe {
        let foreground = GetForegroundWindow();
        if foreground.is_null() {
            return true;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(foreground, &mut pid);
        pid
    };
    let (host, image) = parent_and_image();
    if pid == std::process::id() || pid == host || host == 0 {
        return true;
    }
    !image.is_empty() && image_name_of(pid).is_some_and(|theirs| theirs == image)
}

fn apply_policy() {
    let ours = foreground_is_ours();
    let windows: Vec<Rc<Shared>> = WINDOWS.with(|windows| windows.borrow().clone());
    // SAFETY: plain window placement of our own windows.
    unsafe {
        let foreground = GetForegroundWindow();
        for shared in windows {
            if shared.closed.get() {
                continue;
            }
            let flags = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER;
            if ours {
                SetWindowPos(shared.window.get(), HWND_TOPMOST, 0, 0, 0, 0, flags);
            } else {
                SetWindowPos(shared.window.get(), HWND_NOTOPMOST, 0, 0, 0, 0, flags);
                if !foreground.is_null() {
                    SetWindowPos(shared.window.get(), foreground, 0, 0, 0, 0, flags);
                }
            }
        }
    }
}

unsafe extern "system" fn foreground_changed(
    _hook: HWINEVENTHOOK,
    _event: u32,
    _hwnd: HWND,
    _object: i32,
    _child: i32,
    _thread: u32,
    _time: u32,
) {
    apply_policy();
}

/// Starts following the foreground window (once per process; the hook calls back on this
/// thread through its message loop).
fn start_tracking() {
    if !HOOK.with(|hook| hook.get()).is_null() {
        return;
    }
    // SAFETY: an out-of-context hook with a static callback, for all processes.
    let hook = unsafe {
        SetWinEventHook(
            EVENT_SYSTEM_FOREGROUND,
            EVENT_SYSTEM_FOREGROUND,
            std::ptr::null_mut(),
            Some(foreground_changed),
            0,
            0,
            WINEVENT_OUTOFCONTEXT,
        )
    };
    HOOK.with(|cell| cell.set(hook));
}

// ---- the window ----------------------------------------------------------------------------

fn style_for(resizable: bool) -> u32 {
    let mut style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_CLIPCHILDREN;
    if resizable {
        style |= WS_THICKFRAME | WS_MAXIMIZEBOX;
    }
    style
}

/// A window for one plug-in editor. Created, used and dropped on the main thread.
/// Dropping the value closes (destroys) the window.
pub struct EditorWindow {
    shared: Rc<Shared>,
}

impl EditorWindow {
    /// Creates and shows a window titled `title`. `on_close` is called once if the *user*
    /// closes the window (not by [`EditorWindow::close`] or a drop); it runs inside the
    /// window's message handling, so it should only record the fact and leave tearing the
    /// editor down to a later call. The window is then hidden; it is destroyed with the value.
    pub fn open(title: &str, on_close: Box<dyn FnMut()>) -> Result<EditorWindow, String> {
        register_classes();
        let mode = MODE.with(|mode| *mode);
        let shared = Rc::new(Shared {
            window: Cell::new(std::ptr::null_mut()),
            content: Cell::new(std::ptr::null_mut()),
            on_close: RefCell::new(Some(on_close)),
            on_resize: RefCell::new(None),
            on_scale: RefCell::new(None),
            resize_generation: Cell::new(0),
            closed: Cell::new(false),
            quiet: Cell::new(false),
            resizable: Cell::new(false),
            last_size: Cell::new((0, 0)),
        });
        let (class, content_class, title) = (wide(WINDOW_CLASS), wide(CONTENT_CLASS), wide(title));
        // SAFETY: creating our own windows; the window holds one count of `shared` in
        // GWLP_USERDATA, released at WM_NCDESTROY.
        unsafe {
            let instance = GetModuleHandleW(std::ptr::null());
            let raw = Rc::into_raw(shared.clone());
            let hwnd = CreateWindowExW(
                0,
                class.as_ptr(),
                title.as_ptr(),
                style_for(false),
                CW_USEDEFAULT,
                CW_USEDEFAULT,
                INITIAL_SIZE.0,
                INITIAL_SIZE.1,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                instance,
                raw as *const c_void,
            );
            if hwnd.is_null() {
                drop(Rc::from_raw(raw));
                return Err(format!("the editor window could not be created: {}", std::io::Error::last_os_error()));
            }
            shared.window.set(hwnd);
            let content = CreateWindowExW(
                0,
                content_class.as_ptr(),
                std::ptr::null(),
                WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
                0,
                0,
                INITIAL_SIZE.0,
                INITIAL_SIZE.1,
                hwnd,
                std::ptr::null_mut(),
                instance,
                std::ptr::null(),
            );
            if content.is_null() {
                let error = std::io::Error::last_os_error();
                DestroyWindow(hwnd);
                return Err(format!("the editor window could not be created: {error}"));
            }
            shared.content.set(content);
        }
        let window = EditorWindow { shared: shared.clone() };
        let scale = window.scale();
        window.set_content_size((INITIAL_SIZE.0 as f64 * scale).round(), (INITIAL_SIZE.1 as f64 * scale).round());
        WINDOWS.with(|windows| windows.borrow_mut().push(shared.clone()));
        // SAFETY: our own window.
        unsafe {
            ShowWindow(shared.window.get(), SW_SHOWNOACTIVATE);
        }
        if mode == Mode::Floating {
            start_tracking();
            apply_policy();
        }
        Ok(window)
    }

    /// The `HWND` to attach the editor's view to: a child window that fills the client area
    /// and is resized with the window. Valid until the `EditorWindow` is dropped.
    pub fn content_view(&self) -> *mut c_void {
        self.shared.content.get()
    }

    /// The window's scale: its DPI / 96.
    pub fn scale(&self) -> f64 {
        // SAFETY: our own window.
        let dpi = unsafe { GetDpiForWindow(self.shared.window.get()) };
        if dpi == 0 {
            1.0
        } else {
            dpi as f64 / 96.0
        }
    }

    /// Called with the new scale when the window moves to a monitor with another DPI.
    pub fn set_on_scale(&self, on_scale: Option<Box<dyn FnMut(f64)>>) {
        *self.shared.on_scale.borrow_mut() = on_scale;
    }

    /// Resizes the window so that its client area is `width` x `height` pixels; the top left
    /// corner stays where it is. Does not call the resize callback.
    pub fn set_content_size(&self, width: f64, height: f64) {
        if self.shared.closed.get() || !width.is_finite() || !height.is_finite() {
            return;
        }
        let (width, height) = (width.clamp(1.0, 16384.0).round() as i32, height.clamp(1.0, 16384.0).round() as i32);
        let hwnd = self.shared.window.get();
        let mut rect = RECT { left: 0, top: 0, right: width, bottom: height };
        // SAFETY: our own window; valid rectangle.
        unsafe {
            let style = GetWindowLongPtrW(hwnd, GWL_STYLE) as u32;
            let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
            AdjustWindowRectExForDpi(&mut rect, style, 0, ex_style, GetDpiForWindow(hwnd));
            let was_quiet = self.shared.quiet.replace(true);
            SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                0,
                0,
                rect.right - rect.left,
                rect.bottom - rect.top,
                SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE,
            );
            self.shared.quiet.set(was_quiet);
        }
        self.shared.last_size.set(self.shared.client_size());
    }

    /// The current size of the client area in pixels.
    pub fn content_size(&self) -> (f64, f64) {
        let (width, height) = self.shared.client_size();
        (width as f64, height as f64)
    }

    /// Lets the user resize the window, or not. `on_resize` replaces the previous callback;
    /// it is called with the new client size when the *user* resizes the window (also
    /// repeatedly while the frame is dragged).
    pub fn set_resizable(&self, resizable: bool, on_resize: Option<Box<dyn FnMut(f64, f64)>>) {
        self.shared.resize_generation.set(self.shared.resize_generation.get() + 1);
        *self.shared.on_resize.borrow_mut() = on_resize;
        if self.shared.closed.get() || self.shared.resizable.replace(resizable) == resizable {
            return;
        }
        let (width, height) = self.content_size();
        // SAFETY: our own window; the frame change keeps the client size below.
        unsafe {
            let resize_bits = WS_THICKFRAME | WS_MAXIMIZEBOX;
            let style = GetWindowLongPtrW(self.shared.window.get(), GWL_STYLE) as u32 & !resize_bits;
            let style = if resizable { style | resize_bits } else { style };
            SetWindowLongPtrW(self.shared.window.get(), GWL_STYLE, style as isize);
            SetWindowPos(
                self.shared.window.get(),
                std::ptr::null_mut(),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
        self.set_content_size(width, height);
    }

    pub fn set_title(&self, title: &str) {
        let title = wide(title);
        // SAFETY: our own window; the text is copied.
        unsafe { SetWindowTextW(self.shared.window.get(), title.as_ptr()) };
    }

    /// Brings the window to the front and asks for the keyboard (see the module
    /// documentation for when Windows grants it).
    pub fn focus(&self) {
        if self.shared.closed.get() {
            return;
        }
        let hwnd = self.shared.window.get();
        // SAFETY: our own window.
        unsafe {
            if IsIconic(hwnd) != 0 {
                ShowWindow(hwnd, SW_RESTORE);
            }
            ShowWindow(hwnd, SW_SHOW);
            SetWindowPos(hwnd, HWND_TOP, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE);
            SetForegroundWindow(hwnd);
        }
    }

    /// The window's handle as a number (`EditorInfo::window_id`).
    pub fn window_number(&self) -> u64 {
        self.shared.window.get() as usize as u64
    }

    /// False once the user has closed the window.
    pub fn is_open(&self) -> bool {
        !self.shared.closed.get()
    }

    /// Closes the window without calling `on_close`.
    pub fn close(self) {
        drop(self);
    }
}

impl Drop for EditorWindow {
    fn drop(&mut self) {
        self.shared.closed.set(true);
        unregister(&self.shared);
        self.shared.on_close.borrow_mut().take();
        self.shared.resize_generation.set(self.shared.resize_generation.get() + 1);
        self.shared.on_resize.borrow_mut().take();
        self.shared.on_scale.borrow_mut().take();
        // SAFETY: our own window (with its content child); WM_NCDESTROY releases its count
        // of `shared`.
        unsafe { DestroyWindow(self.shared.window.get()) };
    }
}

// ---- pictures and mouse input made inside this process -------------------------------------

/// A PNG of an editor's content area.
pub struct Snapshot {
    pub png: Vec<u8>,
    pub width: u32,
    pub height: u32,
    /// "view": the windows drew themselves (`WM_PRINT`). "window": the compositor's picture
    /// of the window (`PW_RENDERFULLCONTENT`), which also holds what the GPU drew.
    pub method: &'static str,
}

fn find(window_number: u64) -> Option<Rc<Shared>> {
    WINDOWS.with(|windows| {
        windows.borrow().iter().find(|shared| !shared.closed.get() && shared.window.get() as usize as u64 == window_number).cloned()
    })
}

/// Lets `hwnd` draw into a 32-bit bitmap of `width` x `height` with `PrintWindow(flags)`;
/// returns the pixels as RGBA, rows from the top.
fn print(hwnd: HWND, width: i32, height: i32, flags: u32) -> Result<Vec<u8>, String> {
    // SAFETY: a memory DC with a top-down 32-bit DIB section of the given size; every GDI
    // object is released before returning.
    unsafe {
        let screen = GetDC(std::ptr::null_mut());
        let memory = CreateCompatibleDC(screen);
        ReleaseDC(std::ptr::null_mut(), screen);
        if memory.is_null() {
            return Err("no drawing context for the editor's picture".into());
        }
        let mut info: BITMAPINFO = std::mem::zeroed();
        info.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        info.bmiHeader.biWidth = width;
        info.bmiHeader.biHeight = -height;
        info.bmiHeader.biPlanes = 1;
        info.bmiHeader.biBitCount = 32;
        info.bmiHeader.biCompression = BI_RGB;
        let mut bits: *mut c_void = std::ptr::null_mut();
        let bitmap = CreateDIBSection(memory, &info, DIB_RGB_COLORS, &mut bits, std::ptr::null_mut(), 0);
        if bitmap.is_null() || bits.is_null() {
            DeleteDC(memory);
            return Err("no bitmap for the editor's picture".into());
        }
        let previous = SelectObject(memory, bitmap);
        let ok = PrintWindow(hwnd, memory, flags);
        let len = width as usize * height as usize * 4;
        let bgra = std::slice::from_raw_parts(bits as *const u8, len);
        let mut rgba = Vec::with_capacity(len);
        for pixel in bgra.chunks_exact(4) {
            rgba.extend_from_slice(&[pixel[2], pixel[1], pixel[0], 255]);
        }
        SelectObject(memory, previous);
        DeleteObject(bitmap);
        DeleteDC(memory);
        if ok == 0 {
            return Err(format!("the editor window did not draw its picture: {}", std::io::Error::last_os_error()));
        }
        Ok(rgba)
    }
}

/// Whether every sampled pixel has the same value (nothing was drawn).
fn uniform(rgba: &[u8], width: usize, height: usize) -> bool {
    if width == 0 || height == 0 {
        return true;
    }
    let first = &rgba[..4];
    let (step_x, step_y) = ((width / 97).max(1), (height / 61).max(1));
    for y in (0..height).step_by(step_y) {
        for x in (0..width).step_by(step_x) {
            let at = (y * width + x) * 4;
            if &rgba[at..at + 4] != first {
                return false;
            }
        }
    }
    true
}

/// A picture of the editor window with this number (`EditorWindow::window_number`).
/// `mode` 1: the windows draw themselves; 2: the compositor's picture; anything else: the
/// first, then the second if the first came out blank.
pub fn snapshot(window_number: u64, mode: u32) -> Result<Snapshot, String> {
    let shared = find(window_number).ok_or("the editor window is not open")?;
    let (width, height) = shared.client_size();
    if width < 1 || height < 1 {
        return Err("the editor has no size yet".to_string());
    }
    let views = || -> Result<Snapshot, String> {
        let rgba = print(shared.content.get(), width, height, 0)?;
        if uniform(&rgba, width as usize, height as usize) {
            return Err("the editor's windows drew nothing into the bitmap (it renders with the GPU)".into());
        }
        Ok(Snapshot { png: super::png::encode_rgba(width as u32, height as u32, &rgba), width: width as u32, height: height as u32, method: "view" })
    };
    let compositor = || -> Result<Snapshot, String> {
        let rgba = print(shared.window.get(), width, height, PW_CLIENTONLY | PW_RENDERFULLCONTENT)?;
        if uniform(&rgba, width as usize, height as usize) {
            return Err("the compositor's picture of the editor is blank".into());
        }
        Ok(Snapshot { png: super::png::encode_rgba(width as u32, height as u32, &rgba), width: width as u32, height: height as u32, method: "window" })
    };
    match mode {
        1 => views(),
        2 => compositor(),
        _ => views().or_else(|first| compositor().map_err(|second| format!("{first}; {second}"))),
    }
}

/// The deepest visible child window of `parent` at `point` (client coordinates of `parent`),
/// and the point in its client coordinates.
fn target_at(parent: HWND, mut point: POINT) -> (HWND, POINT) {
    let mut window = parent;
    // SAFETY: plain window queries on windows of this thread.
    unsafe {
        loop {
            let child = ChildWindowFromPointEx(window, point, CWP_SKIPINVISIBLE | CWP_SKIPDISABLED | CWP_SKIPTRANSPARENT);
            if child.is_null() || child == window {
                return (window, point);
            }
            windows_sys::Win32::Graphics::Gdi::MapWindowPoints(window, child, &mut point, 1);
            window = child;
        }
    }
}

fn lparam_of(point: POINT) -> LPARAM {
    ((point.x as i16 as u16 as u32) | ((point.y as i16 as u16 as u32) << 16)) as LPARAM
}

/// Mouse input for the editor window with this number. `points` are in the pixels of its
/// snapshot (the content area, origin top left): one point is a click (`count` 2: a double
/// click), several are a drag from the first through the others. The messages are posted to
/// the plug-in's window under the first point, as the mouse would send them (a drag stays
/// with that window, as with mouse capture); the real mouse pointer does not move.
pub fn mouse(window_number: u64, points: &[(f64, f64)], count: u32) -> Result<(), String> {
    let shared = find(window_number).ok_or("the editor window is not open")?;
    let (first, last) = (*points.first().ok_or("no point")?, *points.last().ok_or("no point")?);
    let (width, height) = shared.client_size();
    for &(x, y) in points {
        if x < 0.0 || y < 0.0 || x > width as f64 || y > height as f64 {
            return Err(format!("the point {x:.0}, {y:.0} is outside the editor's picture ({width} x {height} pixels)"));
        }
    }
    let content = shared.content.get();
    let at = |(x, y): (f64, f64)| POINT { x: x.round() as i32, y: y.round() as i32 };
    let (target, start) = target_at(content, at(first));
    // Points relative to the target window (they may leave it during a drag).
    let relative = |p: (f64, f64)| {
        let mut point = at(p);
        // SAFETY: windows of this thread.
        unsafe { windows_sys::Win32::Graphics::Gdi::MapWindowPoints(content, target, &mut point, 1) };
        point
    };
    // SAFETY: posting input messages to a window of this thread.
    let post = |message: u32, keys: usize, point: POINT| unsafe {
        PostMessageW(target, message, keys, lparam_of(point));
    };
    const MK_LBUTTON: usize = 0x0001;
    post(WM_MOUSEMOVE, 0, start);
    if points.len() == 1 {
        post(WM_LBUTTONDOWN, MK_LBUTTON, start);
        post(WM_LBUTTONUP, 0, start);
        if count >= 2 {
            post(WM_LBUTTONDBLCLK, MK_LBUTTON, start);
            post(WM_LBUTTONUP, 0, start);
        }
        return Ok(());
    }
    post(WM_LBUTTONDOWN, MK_LBUTTON, start);
    for pair in points.windows(2) {
        for step in 1..=8 {
            let t = step as f64 / 8.0;
            let p = (pair[0].0 + (pair[1].0 - pair[0].0) * t, pair[0].1 + (pair[1].1 - pair[0].1) * t);
            post(WM_MOUSEMOVE, MK_LBUTTON, relative(p));
        }
    }
    post(WM_LBUTTONUP, 0, relative(last));
    Ok(())
}
