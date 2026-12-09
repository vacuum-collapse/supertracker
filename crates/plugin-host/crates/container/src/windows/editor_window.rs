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
//! # Size
//!
//! The client area is always the size the plug-in accepted. While the user drags the frame,
//! `WM_SIZING` asks the size constraint ([`EditorWindow::set_resizable`]: VST3
//! `checkSizeConstraint`, CLAP `adjust_size`) and changes the dragged rectangle to the size
//! it returns, keeping the edge or corner that is not dragged in place; the resize callback
//! then gives that size to the plug-in (`onSize`, `set_size`). A plug-in that cannot resize
//! gets a frame without sizing border. Changing the frame style is never reported to the
//! plug-in as a resize.
//!
//! # How editor windows behave next to the host application
//!
//! The host tells the containers its main window ([`set_host`]; `Supervisor::set_host_window`
//! in the client). Editor windows are then *owned* by that window, the Windows way to keep a
//! tool window above its application without being above other applications: they stay
//! above the host's main window, go behind another application's windows with it, and are
//! minimised with it. No window is ever topmost. While the host shows something modal of its
//! own (a dialog or menu drawn inside its window: `Supervisor::set_host_modal(true)`), the
//! editor windows are hidden, and they come back when it is over. Without a host window the
//! editors are plain windows of their own. `STPC_EDITOR_WINDOWS=normal` ignores the host
//! window.
//!
//! An owned window across two processes ties their input queues together (Windows attaches
//! them), as every host that embeds or owns another process's window accepts; a container
//! whose main thread hangs is killed by the supervisor's hang handling.
//!
//! A new window is placed inside the work area of its monitor (the owner's monitor, else the
//! one under the default position); an editor larger than the work area keeps its title bar
//! on screen.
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
    CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GetDC, GetMonitorInfoW, MonitorFromWindow, ReleaseDC,
    SelectObject, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, COLOR_WINDOW, DIB_RGB_COLORS, HBRUSH, MONITORINFO,
    MONITOR_DEFAULTTONEAREST,
};
use windows_sys::Win32::Storage::Xps::{PrintWindow, PW_CLIENTONLY};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::HiDpi::{AdjustWindowRectExForDpi, GetDpiForWindow};
use windows_sys::Win32::UI::WindowsAndMessaging::*;

use super::wide;

/// Content size of a new window until the owner sets one (pixels at 96 DPI; scaled).
const INITIAL_SIZE: (i32, i32) = (480, 320);

type CloseCallback = Box<dyn FnMut()>;
type ResizeCallback = Box<dyn FnMut(f64, f64)>;
type ScaleCallback = Box<dyn FnMut(f64)>;
/// Proposed client size in, accepted client size out.
type ConstraintCallback = Box<dyn FnMut(i32, i32) -> (i32, i32)>;

struct Shared {
    window: Cell<HWND>,
    content: Cell<HWND>,
    on_close: RefCell<Option<CloseCallback>>,
    on_resize: RefCell<Option<ResizeCallback>>,
    on_scale: RefCell<Option<ScaleCallback>>,
    constraint: RefCell<Option<ConstraintCallback>>,
    /// Bumped whenever `on_resize` is replaced, so a running callback is not put back.
    resize_generation: Cell<u64>,
    /// Closed by the user or by the owner: no callback fires any more.
    closed: Cell<bool>,
    /// The owner itself is resizing the window (or changing its frame): do not report it.
    quiet: Cell<bool>,
    resizable: Cell<bool>,
    /// Hidden while the host shows something modal.
    hidden_for_host: Cell<bool>,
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

    /// Width and height the frame adds to the client area at the window's DPI and style.
    fn frame_extra(&self) -> (i32, i32) {
        let hwnd = self.window.get();
        let mut rect = RECT { left: 0, top: 0, right: 100, bottom: 100 };
        // SAFETY: our own window; valid rectangle.
        unsafe {
            let style = GetWindowLongPtrW(hwnd, GWL_STYLE) as u32;
            let ex_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
            AdjustWindowRectExForDpi(&mut rect, style, 0, ex_style, GetDpiForWindow(hwnd));
        }
        (rect.right - rect.left - 100, rect.bottom - rect.top - 100)
    }

    /// `WM_SIZING`: makes the dragged window rectangle one whose client area the plug-in
    /// accepts, moving only the edges being dragged.
    fn sizing(&self, edge: u32, rect: &mut RECT) {
        let accepted = {
            let mut constraint = self.constraint.borrow_mut();
            let Some(constraint) = constraint.as_mut() else { return };
            let (extra_w, extra_h) = self.frame_extra();
            let proposed = ((rect.right - rect.left - extra_w).max(1), (rect.bottom - rect.top - extra_h).max(1));
            let (mut w, mut h) = constraint(proposed.0, proposed.1);
            // One edge dragged: a plug-in that keeps its aspect ratio answers the proposal with
            // the old size (the other side did not grow). Then propose both sides in the
            // current proportion, so that the drag goes along the plug-in's constraint.
            let current = self.client_size();
            let horizontal = matches!(edge, WMSZ_LEFT | WMSZ_RIGHT);
            let vertical = matches!(edge, WMSZ_TOP | WMSZ_BOTTOM);
            let stuck = (horizontal && w == current.0 && proposed.0 != current.0)
                || (vertical && h == current.1 && proposed.1 != current.1);
            if stuck && current.0 > 0 && current.1 > 0 {
                let along = if horizontal {
                    (proposed.0, ((proposed.0 as i64 * current.1 as i64) / current.0 as i64).max(1) as i32)
                } else {
                    (((proposed.1 as i64 * current.0 as i64) / current.1 as i64).max(1) as i32, proposed.1)
                };
                (w, h) = constraint(along.0, along.1);
            }
            (w.max(1) + extra_w, h.max(1) + extra_h)
        };
        let (width, height) = accepted;
        match edge {
            WMSZ_LEFT | WMSZ_TOPLEFT | WMSZ_BOTTOMLEFT => rect.left = rect.right - width,
            _ => rect.right = rect.left + width,
        }
        match edge {
            WMSZ_TOP | WMSZ_TOPLEFT | WMSZ_TOPRIGHT => rect.top = rect.bottom - height,
            _ => rect.bottom = rect.top + height,
        }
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
        WM_SIZING => {
            if let Some(shared) = shared_of(hwnd) {
                shared.sizing(wparam as u32, &mut *(lparam as *mut RECT));
            }
            1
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
        // An editor shown again after the host's dialog closed took the activation (its plug-in
        // focused itself): the host's window, where the person was, gets it back.
        WM_ACTIVATE if (wparam & 0xFFFF) as u32 != WA_INACTIVE && giving_back() => {
            PostMessageW(hwnd, WM_GIVE_BACK, 0, 0);
            DefWindowProcW(hwnd, message, wparam, lparam)
        }
        WM_GIVE_BACK => {
            give_back_activation();
            0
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

// ---- the host's window ---------------------------------------------------------------------

thread_local! {
    /// `STPC_EDITOR_WINDOWS=normal`: plain windows, the host's window is not used.
    static NORMAL: bool = std::env::var("STPC_EDITOR_WINDOWS").as_deref() == Ok("normal");
    /// Open editor windows of this process.
    static WINDOWS: RefCell<Vec<Rc<Shared>>> = const { RefCell::new(Vec::new()) };
    /// The host's main window (0: none) and whether it shows something modal.
    static HOST: Cell<(usize, bool)> = const { Cell::new((0, false)) };
    /// Until when an editor that becomes active hands the activation back to the host's window
    /// (just after editors hidden for the host's dialog were shown again).
    static GIVE_BACK_UNTIL: Cell<Option<std::time::Instant>> = const { Cell::new(None) };
}

/// Posted to an editor window to give the activation back to the host's window.
const WM_GIVE_BACK: u32 = WM_APP + 0x51;

/// How long after a host dialog closes an editor's activation goes back to the host's window.
const GIVE_BACK_FOR: std::time::Duration = std::time::Duration::from_millis(600);

fn giving_back() -> bool {
    GIVE_BACK_UNTIL.with(|until| until.get()).is_some_and(|until| std::time::Instant::now() < until)
}

/// Makes the host's window the active one again if one of this process's editor windows is.
fn give_back_activation() {
    let owner = owner();
    if owner.is_null() {
        return;
    }
    // SAFETY: plain window queries; SetForegroundWindow on the host's window, which this
    // process may do while it holds the foreground.
    unsafe {
        let front = GetForegroundWindow();
        let ours = WINDOWS.with(|windows| windows.borrow().iter().any(|shared| !shared.closed.get() && (shared.window.get() == front || IsChild(shared.window.get(), front) != 0)));
        if ours {
            SetForegroundWindow(owner);
        }
    }
}

fn unregister(shared: &Rc<Shared>) {
    WINDOWS.with(|windows| windows.borrow_mut().retain(|entry| !Rc::ptr_eq(entry, shared)));
}

/// The host window that owns editor windows, if there is a usable one.
fn owner() -> HWND {
    if NORMAL.with(|normal| *normal) {
        return std::ptr::null_mut();
    }
    let hwnd = HOST.with(|host| host.get().0) as HWND;
    // SAFETY: plain query; a stale value is simply not a window any more.
    if !hwnd.is_null() && unsafe { IsWindow(hwnd) } != 0 {
        hwnd
    } else {
        std::ptr::null_mut()
    }
}

/// The host's main window (`window` 0: none) and whether it shows something modal of its own,
/// as the host reported it (`Request::SetHostWindow`). Main thread. Open editor windows take
/// the new owner at once and are hidden while `modal`.
pub fn set_host(window: u64, modal: bool) {
    HOST.with(|host| host.set((window as usize, modal)));
    let owner = owner();
    let windows: Vec<Rc<Shared>> = WINDOWS.with(|windows| windows.borrow().clone());
    let mut shown = false;
    for shared in windows {
        if shared.closed.get() {
            continue;
        }
        let hwnd = shared.window.get();
        // SAFETY: our own windows. GWLP_HWNDPARENT on a top-level window sets its owner.
        unsafe {
            SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, owner as isize);
            if modal && !shared.hidden_for_host.get() && IsWindowVisible(hwnd) != 0 {
                shared.hidden_for_host.set(true);
                ShowWindow(hwnd, SW_HIDE);
            } else if !modal && shared.hidden_for_host.replace(false) {
                ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                shown = true;
            }
        }
    }
    // The person goes on in the host's window: an editor that takes the activation as it comes
    // back (now, or in a moment from its plug-in) gives it back.
    if shown && !owner.is_null() {
        GIVE_BACK_UNTIL.with(|until| until.set(Some(std::time::Instant::now() + GIVE_BACK_FOR)));
        give_back_activation();
    }
}

/// Moves `hwnd` into the work area of its monitor (of `near`'s monitor, if given): as much
/// of it as fits, and always its top left corner (the title bar).
fn place_on_screen(hwnd: HWND, near: HWND) {
    // SAFETY: plain window and monitor queries on valid handles.
    unsafe {
        let monitor = MonitorFromWindow(if near.is_null() { hwnd } else { near }, MONITOR_DEFAULTTONEAREST);
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(monitor, &mut info) == 0 {
            return;
        }
        let work = info.rcWork;
        let mut rect = RECT { left: 0, top: 0, right: 0, bottom: 0 };
        GetWindowRect(hwnd, &mut rect);
        let (width, height) = (rect.right - rect.left, rect.bottom - rect.top);
        let (x, y) = placed(rect.left, rect.top, width, height, &work);
        if (x, y) != (rect.left, rect.top) {
            SetWindowPos(hwnd, std::ptr::null_mut(), x, y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
        }
    }
}

/// Where a window of `width` x `height` at `x`, `y` goes so that it lies inside `work`, or,
/// larger than `work`, starts at its top left corner.
fn placed(x: i32, y: i32, width: i32, height: i32, work: &RECT) -> (i32, i32) {
    let fit = |position: i32, size: i32, low: i32, high: i32| {
        if size >= high - low {
            low
        } else {
            position.clamp(low, high - size)
        }
    };
    (fit(x, width, work.left, work.right), fit(y, height, work.top, work.bottom))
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
        let shared = Rc::new(Shared {
            window: Cell::new(std::ptr::null_mut()),
            content: Cell::new(std::ptr::null_mut()),
            on_close: RefCell::new(Some(on_close)),
            on_resize: RefCell::new(None),
            on_scale: RefCell::new(None),
            constraint: RefCell::new(None),
            resize_generation: Cell::new(0),
            closed: Cell::new(false),
            quiet: Cell::new(false),
            resizable: Cell::new(false),
            hidden_for_host: Cell::new(false),
            last_size: Cell::new((0, 0)),
        });
        let (class, content_class, title) = (wide(WINDOW_CLASS), wide(CONTENT_CLASS), wide(title));
        let owner = owner();
        // SAFETY: creating our own windows; the window holds one count of `shared` in
        // GWLP_USERDATA, released at WM_NCDESTROY. An owner is a top-level window's
        // `hWndParent` (the window is not a child: no WS_CHILD).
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
                owner,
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
            if !owner.is_null() {
                // Over the host's window rather than wherever the system puts new windows.
                let (mut host, mut mine) = (std::mem::zeroed::<RECT>(), std::mem::zeroed::<RECT>());
                GetWindowRect(owner, &mut host);
                GetWindowRect(hwnd, &mut mine);
                let x = host.left + ((host.right - host.left) - (mine.right - mine.left)) / 2;
                let y = host.top + 60;
                SetWindowPos(hwnd, std::ptr::null_mut(), x, y, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
            }
        }
        let window = EditorWindow { shared: shared.clone() };
        let scale = window.scale();
        window.set_content_size((INITIAL_SIZE.0 as f64 * scale).round(), (INITIAL_SIZE.1 as f64 * scale).round());
        WINDOWS.with(|windows| windows.borrow_mut().push(shared.clone()));
        let hidden = HOST.with(|host| host.get().1) && !NORMAL.with(|normal| *normal);
        shared.hidden_for_host.set(hidden);
        if !hidden {
            // SAFETY: our own window.
            unsafe { ShowWindow(shared.window.get(), SW_SHOWNOACTIVATE) };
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
    /// corner stays where it is unless the window would leave the work area of its monitor.
    /// Does not call the resize callback.
    pub fn set_content_size(&self, width: f64, height: f64) {
        if self.shared.closed.get() || !width.is_finite() || !height.is_finite() {
            return;
        }
        let (width, height) = (width.clamp(1.0, 16384.0).round() as i32, height.clamp(1.0, 16384.0).round() as i32);
        let hwnd = self.shared.window.get();
        let (extra_w, extra_h) = self.shared.frame_extra();
        let was_quiet = self.shared.quiet.replace(true);
        // SAFETY: our own window.
        unsafe {
            SetWindowPos(
                hwnd,
                std::ptr::null_mut(),
                0,
                0,
                width + extra_w,
                height + extra_h,
                SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }
        place_on_screen(hwnd, owner());
        self.shared.quiet.set(was_quiet);
        self.shared.last_size.set(self.shared.client_size());
    }

    /// The current size of the client area in pixels.
    pub fn content_size(&self) -> (f64, f64) {
        let (width, height) = self.shared.client_size();
        (width as f64, height as f64)
    }

    /// Lets the user resize the window, or not (then the frame has no sizing border).
    /// `on_resize` replaces the previous callback; it is called with the new client size
    /// when the *user* resizes the window (also repeatedly while the frame is dragged). The
    /// client size stays what it is; the plug-in is not told about the frame change.
    pub fn set_resizable(&self, resizable: bool, on_resize: Option<Box<dyn FnMut(f64, f64)>>) {
        self.shared.resize_generation.set(self.shared.resize_generation.get() + 1);
        *self.shared.on_resize.borrow_mut() = on_resize;
        if self.shared.closed.get() || self.shared.resizable.replace(resizable) == resizable {
            return;
        }
        let (width, height) = self.content_size();
        let was_quiet = self.shared.quiet.replace(true);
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
        self.shared.quiet.set(was_quiet);
    }

    /// The sizes the plug-in accepts: called while the user drags the frame with the proposed
    /// client size, returns the size to use (VST3 `checkSizeConstraint`, CLAP `adjust_size`).
    pub fn set_size_constraint(&self, constraint: Option<Box<dyn FnMut(i32, i32) -> (i32, i32)>>) {
        *self.shared.constraint.borrow_mut() = constraint;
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
        self.shared.hidden_for_host.set(false);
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
        self.shared.constraint.borrow_mut().take();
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
/// `mode` 1: the windows draw themselves (`WM_PRINT`; blank for what the GPU draws); 2: the
/// compositor's picture (`PW_RENDERFULLCONTENT`; needs the window shown); anything else: the
/// compositor's picture, else the windows' own drawing, so that a caller gets a picture
/// whenever either way gives one.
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
        // The compositor's picture holds everything the window shows, GPU-drawn parts too; a
        // window that is hidden or minimised has none, then the windows draw themselves.
        _ => compositor().or_else(|first| views().map_err(|second| format!("{first}; {second}"))),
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_is_placed_inside_the_work_area_or_with_its_title_on_screen() {
        let work = RECT { left: 0, top: 0, right: 1920, bottom: 1040 };
        assert_eq!(placed(100, 100, 800, 600, &work), (100, 100));
        assert_eq!(placed(1500, 700, 800, 600, &work), (1120, 440), "moved back inside");
        assert_eq!(placed(-50, -20, 800, 600, &work), (0, 0));
        // Larger than the work area: the top left corner (title bar) on screen.
        assert_eq!(placed(300, 200, 2100, 1300, &work), (0, 0));
        let second = RECT { left: 1920, top: 0, right: 3840, bottom: 1040 };
        assert_eq!(placed(3500, 100, 800, 600, &second), (3040, 100));
    }

    /// The frame drag is constrained to sizes the plug-in accepts (here 4:3, at least 200
    /// wide), the client area ends up exactly that size and the plug-in hears it once; making
    /// the frame resizable changes neither the client size nor tells the plug-in anything.
    #[test]
    fn frame_drags_follow_the_plugins_constraint_and_frame_changes_are_not_resizes() {
        let window = EditorWindow::open("constraint", Box::new(|| {})).unwrap();
        window.set_content_size(400.0, 300.0);
        let heard = Rc::new(RefCell::new(Vec::new()));
        let record = heard.clone();
        window.set_resizable(true, Some(Box::new(move |w: f64, h: f64| record.borrow_mut().push((w as i32, h as i32)))));
        assert_eq!(window.content_size(), (400.0, 300.0), "a frame change keeps the client size");
        assert!(heard.borrow().is_empty(), "a frame change is not a resize: {:?}", heard.borrow());
        window.set_size_constraint(Some(Box::new(|w: i32, _h: i32| {
            let w = w.max(200);
            (w, w * 3 / 4)
        })));
        let hwnd = window.shared.window.get();
        // SAFETY: our own window on this thread: the procedure runs inside these calls.
        unsafe {
            let mut rect = std::mem::zeroed::<RECT>();
            GetWindowRect(hwnd, &mut rect);
            let left = rect.left;
            rect.right += 120; // dragging the right edge: the height follows
            SendMessageW(hwnd, WM_SIZING, WMSZ_RIGHT as WPARAM, &mut rect as *mut RECT as LPARAM);
            assert_eq!(rect.left, left, "the edge not dragged stays");
            SetWindowPos(hwnd, std::ptr::null_mut(), rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top, SWP_NOZORDER | SWP_NOACTIVATE);
        }
        assert_eq!(window.content_size(), (520.0, 390.0));
        assert_eq!(heard.borrow().as_slice(), &[(520, 390)]);
        // A plug-in that keeps its aspect ratio and answers a one-edge proposal with its old
        // size (as Surge XT does): the drag still resizes, along the ratio.
        window.set_size_constraint(Some(Box::new(|w: i32, h: i32| {
            let scale = (w as f64 / 520.0).min(h as f64 / 390.0);
            ((520.0 * scale).round() as i32, (390.0 * scale).round() as i32)
        })));
        // SAFETY: as above.
        unsafe {
            for (edge, dx, dy) in [(WMSZ_RIGHT, 104, 0), (WMSZ_BOTTOM, 0, 78)] {
                let mut rect = std::mem::zeroed::<RECT>();
                GetWindowRect(hwnd, &mut rect);
                let before = window.content_size();
                rect.right += dx;
                rect.bottom += dy;
                SendMessageW(hwnd, WM_SIZING, edge as WPARAM, &mut rect as *mut RECT as LPARAM);
                SetWindowPos(hwnd, std::ptr::null_mut(), rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top, SWP_NOZORDER | SWP_NOACTIVATE);
                let after = window.content_size();
                assert!(after.0 > before.0 && after.1 > before.1, "edge {edge}: {before:?} -> {after:?}");
                assert!((after.0 / after.1 - 4.0 / 3.0).abs() < 0.01, "edge {edge}: {after:?}");
            }
        }
        let size = window.content_size();
        assert_eq!(size, (728.0, 546.0), "two drags along 4:3");
        window.set_resizable(false, None);
        assert_eq!(window.content_size(), size, "a frame change keeps the client size");
    }

    /// While the host shows something modal, editor windows are hidden; afterwards they are
    /// back. A window that does not exist is no owner.
    #[test]
    fn editors_hide_while_the_host_is_modal() {
        let window = EditorWindow::open("modal", Box::new(|| {})).unwrap();
        let hwnd = window.shared.window.get();
        // SAFETY: plain queries on our own window.
        let visible = || unsafe { IsWindowVisible(hwnd) != 0 };
        assert!(visible());
        set_host(0xDEAD_0000, true);
        assert!(!visible());
        set_host(0xDEAD_0000, false);
        assert!(visible());
        // SAFETY: as above.
        assert!(unsafe { GetWindow(hwnd, GW_OWNER) }.is_null(), "no owner from a handle that is no window");
        set_host(0, false);
    }

    /// Editors shown again after the host's dialog hand the activation back to the host's
    /// window for a moment (a plug-in that focuses itself as it is shown); a host without a
    /// window gets nothing.
    #[test]
    fn editors_shown_after_a_host_dialog_give_the_activation_back() {
        let host = EditorWindow::open("host", Box::new(|| {})).unwrap();
        let host_hwnd = host.shared.window.get();
        // It plays the host's window: not one of the editors.
        unregister(&host.shared);
        let editor = EditorWindow::open("editor", Box::new(|| {})).unwrap();
        GIVE_BACK_UNTIL.with(|until| until.set(None));
        set_host(0xDEAD_0000, true);
        set_host(0xDEAD_0000, false);
        assert!(!giving_back(), "no host window: nothing to give back to");
        set_host(host_hwnd as u64, true);
        set_host(host_hwnd as u64, false);
        assert!(giving_back(), "the editors came back: activation goes to the host for a moment");
        // SAFETY: plain query on our own window.
        assert_eq!(unsafe { GetWindow(editor.shared.window.get(), GW_OWNER) }, host_hwnd);
        set_host(0, false);
        drop(editor);
        drop(host);
    }
}
