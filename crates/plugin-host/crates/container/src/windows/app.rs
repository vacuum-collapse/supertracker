//! The container's main thread on Windows: a Win32 message loop that drives the runtime.
//!
//! Editor windows (VST3 views, CLAP editors) belong to the thread that created them and
//! receive their input through that thread's message queue, so the main thread runs
//! `GetMessageW` / `DispatchMessageW`, and the runtime's work is injected into that loop:
//!
//! * [`Runtime::set_main_waker`] gets a closure that posts a message to a message-only window
//!   of this thread (`PostMessageW` may be called from any thread). Its window procedure
//!   calls [`Runtime::run_pending`], which executes every queued request, i.e. every
//!   `Plugin` method, on this thread. Window procedures are also called from the modal loops
//!   Windows runs while a window is moved or resized, while a menu is open or a plug-in shows
//!   a dialog, so requests are served then too.
//! * A 50 ms timer on the same window calls `run_pending` as well: the runtime's periodic
//!   `Plugin::idle` and the safety net should a wake-up ever be lost.
//! * `run_pending` is never entered recursively: a plug-in that pumps messages inside one of
//!   its calls (a modal dialog) delays the requests that arrive meanwhile until it returns.
//!
//! Process set-up before the loop ([`init_process`]): no error dialogs (a plug-in whose DLL
//! dependencies are missing gets an error, not a message box; a crash ends the process
//! without the "has stopped working" dialog, which would keep the host from noticing),
//! per-monitor DPI awareness (version 2) for the editors, and OLE on the main thread
//! (drag and drop and the clipboard in plug-in editors need it).

use std::cell::Cell;
use std::sync::Arc;

use stpc_runtime::{LoopState, Runtime};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, PostMessageW, PostQuitMessage, RegisterClassExW,
    SetTimer, TranslateMessage, HWND_MESSAGE, MSG, WM_APP, WM_TIMER, WNDCLASSEXW,
};

use super::wide;

/// How often the loop looks at the runtime without having been woken.
const TICK_MS: u32 = 50;
/// The message the waker posts.
const WM_STPC_WAKE: u32 = WM_APP + 0x51;

/// Sets up the process for plug-ins and editor windows. Called once at start, before any
/// plug-in is loaded.
pub fn init_process() {
    use windows_sys::Win32::System::Diagnostics::Debug::{
        SetErrorMode, SEM_FAILCRITICALERRORS, SEM_NOGPFAULTERRORBOX, SEM_NOOPENFILEERRORBOX,
    };
    use windows_sys::Win32::System::ErrorReporting::{WerSetFlags, WER_FAULT_REPORTING_NO_UI};
    use windows_sys::Win32::UI::HiDpi::{SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
    // SAFETY: process-wide settings without pointers (OLE: a reserved null argument).
    unsafe {
        SetErrorMode(SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX | SEM_NOOPENFILEERRORBOX);
        WerSetFlags(WER_FAULT_REPORTING_NO_UI);
        // Fails harmlessly before Windows 10 1703, or if a manifest already chose.
        SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        windows_sys::Win32::System::Ole::OleInitialize(std::ptr::null());
    }
}

struct Loop {
    runtime: *mut Runtime,
    busy: Cell<bool>,
    again: Cell<bool>,
    exiting: Cell<bool>,
}

thread_local! {
    static LOOP: Cell<*const Loop> = const { Cell::new(std::ptr::null()) };
}

/// Serves the runtime from the window procedure; never re-entered.
fn serve() {
    let state = LOOP.with(|cell| cell.get());
    if state.is_null() {
        return;
    }
    // SAFETY: `state` points to the `Loop` on `run`'s stack, alive while messages are
    // dispatched on this thread.
    let state = unsafe { &*state };
    if state.exiting.get() {
        return;
    }
    if state.busy.replace(true) {
        state.again.set(true);
        return;
    }
    loop {
        state.again.set(false);
        // SAFETY: the runtime outlives the loop; only this thread uses it, and not
        // recursively (`busy`).
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| unsafe { (*state.runtime).run_pending() }));
        match result {
            Ok(LoopState::Exit) => {
                state.exiting.set(true);
                // SAFETY: plain call on the loop's thread.
                unsafe { PostQuitMessage(0) };
                break;
            }
            Ok(LoopState::Running) => {}
            Err(_) => {
                // The panic hook already printed it (and `abort_on_panic` ends the process).
                state.exiting.set(true);
                unsafe { PostQuitMessage(1) };
                break;
            }
        }
        if !state.again.get() {
            break;
        }
    }
    state.busy.set(false);
}

unsafe extern "system" fn wake_proc(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match message {
        WM_STPC_WAKE | WM_TIMER => {
            serve();
            0
        }
        _ => DefWindowProcW(hwnd, message, wparam, lparam),
    }
}

/// Runs the message loop on the calling (main) thread until the runtime says to exit.
pub fn run(runtime: &mut Runtime) {
    let class = wide("STPCContainerWake");
    // SAFETY: registering a window class with a static procedure and creating a message-only
    // window of it on this thread.
    let hwnd = unsafe {
        let instance = GetModuleHandleW(std::ptr::null());
        let mut info: WNDCLASSEXW = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<WNDCLASSEXW>() as u32;
        info.lpfnWndProc = Some(wake_proc);
        info.hInstance = instance;
        info.lpszClassName = class.as_ptr();
        RegisterClassExW(&info);
        CreateWindowExW(
            0,
            class.as_ptr(),
            std::ptr::null(),
            0,
            0,
            0,
            0,
            0,
            HWND_MESSAGE,
            std::ptr::null_mut(),
            instance,
            std::ptr::null(),
        )
    };
    if hwnd.is_null() {
        eprintln!("supertracker-plugin-container: no message window ({}); serving without a message loop", std::io::Error::last_os_error());
        runtime.run();
        return;
    }
    runtime.set_host_window_hook(Box::new(super::editor_window::set_host));
    // HWNDs are plain values that may be used from any thread for PostMessageW.
    let target = hwnd as usize;
    runtime.set_main_waker(Arc::new(move || {
        // SAFETY: posting to a window of the main thread; fails harmlessly once it is gone.
        unsafe { PostMessageW(target as HWND, WM_STPC_WAKE, 0, 0) };
    }));
    let state = Loop { runtime, busy: Cell::new(false), again: Cell::new(false), exiting: Cell::new(false) };
    LOOP.with(|cell| cell.set(&state));
    // SAFETY: a timer on our own window; message loop of this thread.
    unsafe {
        SetTimer(hwnd, 1, TICK_MS, None);
        // Requests may have arrived before the waker was installed.
        PostMessageW(hwnd, WM_STPC_WAKE, 0, 0);
        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
    LOOP.with(|cell| cell.set(std::ptr::null()));
}
