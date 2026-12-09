//! Windows: the parts of the executable that other systems do differently.
//!
//! - **Console.** The executable is a windowed program (no console window opens with it). The
//!   command-line modes join the console of the terminal (or program) that started them
//!   ([`attach_parent_console`]): their output appears there when they were given no pipes, and
//!   Ctrl+C there reaches them. A program started with pipes (an MCP client, a test, `--serve` in a
//!   script) uses its pipes as on every system.
//! - **Console events** take the place of termination signals ([`watch_console_events`]): Ctrl+C,
//!   Ctrl+Break, closing the console, logging off and shutting down end the host the same way.
//! - **One window per support folder.** A second start hands its project file (or nothing, to
//!   bring the window forward) to the window that is already open, through a named pipe only this
//!   user can open ([`hand_over`], [`HandOvers`]), and exits. This is how "Open with" and a
//!   double-clicked project file reach the open window, as Finder's open events do on macOS.
//! - **Plug-in editors** of a container process may come to the front ([`allow_foreground`]).
//! - **Project files.** `--register-file-type` makes `.supertracker` files open with this executable
//!   for the current user (`HKEY_CURRENT_USER\Software\Classes`, no administrator rights), as a
//!   portable program cannot be installed; `--unregister-file-type` removes that again.
//! - **WebView2.** The window needs the Microsoft Edge WebView2 Runtime; without it the user is
//!   told where to get it ([`missing_webview2`]).

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use windows_sys::Win32::Foundation::{GENERIC_READ, GENERIC_WRITE, HANDLE};
use windows_sys::Win32::Storage::FileSystem::{CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING};
use windows_sys::Win32::System::Console::{
    AttachConsole, GetStdHandle, SetConsoleCtrlHandler, SetStdHandle, ATTACH_PARENT_PROCESS, CTRL_BREAK_EVENT, CTRL_CLOSE_EVENT, CTRL_C_EVENT, CTRL_LOGOFF_EVENT,
    CTRL_SHUTDOWN_EVENT, STD_ERROR_HANDLE, STD_OUTPUT_HANDLE,
};

/// Joins the console of the process that started this one (a terminal, or a test harness), if
/// it has one, so that console events reach this process and output can be seen. When standard
/// output and error lead nowhere (a windowed program started from a terminal gets no handles),
/// they are pointed at that console. Pipes and files the starter gave are kept as they are.
pub fn attach_parent_console() {
    use windows_sys::Win32::Storage::FileSystem::{GetFileType, FILE_TYPE_DISK, FILE_TYPE_PIPE};
    use windows_sys::Win32::System::Console::STD_INPUT_HANDLE;
    // The pipes and files the starter gave (`type request.json | supertracker.exe --mcp`, `> file`):
    // attaching to a console may put the console in their place, so they are put back after it.
    // SAFETY: GetStdHandle and GetFileType have no preconditions beyond a handle value.
    let given = [STD_INPUT_HANDLE, STD_OUTPUT_HANDLE, STD_ERROR_HANDLE].map(|which| unsafe {
        let handle: HANDLE = GetStdHandle(which);
        let real = !handle.is_null() && handle != windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE && matches!(GetFileType(handle), FILE_TYPE_DISK | FILE_TYPE_PIPE);
        (which, handle, real)
    });
    // SAFETY: attaching fails harmlessly when the parent has no console. The console's output
    // buffer is opened for the outputs that have no pipe or file (the handle stays open for the
    // life of the process).
    unsafe {
        if AttachConsole(ATTACH_PARENT_PROCESS) == 0 {
            return;
        }
        for (which, handle, real) in given {
            if real {
                SetStdHandle(which, handle);
            }
        }
        if given[1].2 && given[2].2 {
            return;
        }
        let name: Vec<u16> = "CONOUT$".encode_utf16().chain(std::iter::once(0)).collect();
        let output = CreateFileW(name.as_ptr(), GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, std::ptr::null(), OPEN_EXISTING, 0, std::ptr::null_mut());
        if !output.is_null() && output != windows_sys::Win32::Foundation::INVALID_HANDLE_VALUE {
            for (which, _, real) in &given[1..] {
                if !real {
                    SetStdHandle(*which, output);
                }
            }
        }
    }
}

/// The number a console event is reported with, as a signal's would be on Unix: Ctrl+C 2
/// (SIGINT), Ctrl+Break 21 (SIGBREAK), closing the console 1 (as SIGHUP), logging off and
/// shutting down 15 (as SIGTERM). The process exits with 128 plus this number.
pub fn event_number(event: u32) -> Option<(i32, &'static str)> {
    match event {
        CTRL_C_EVENT => Some((2, "Ctrl+C")),
        CTRL_BREAK_EVENT => Some((21, "Ctrl+Break")),
        CTRL_CLOSE_EVENT => Some((1, "the console closing")),
        CTRL_LOGOFF_EVENT => Some((15, "logging off")),
        CTRL_SHUTDOWN_EVENT => Some((15, "shutting down")),
        _ => None,
    }
}

type Shutdown = Box<dyn FnOnce(i32, &str) + Send>;
static SHUTDOWN: Mutex<Option<Shutdown>> = Mutex::new(None);
static ENDING: AtomicBool = AtomicBool::new(false);

unsafe extern "system" fn on_console_event(event: u32) -> windows_sys::core::BOOL {
    let Some((number, name)) = event_number(event) else { return 0 };
    if ENDING.swap(true, Ordering::SeqCst) {
        // Impatience: a second event does not wait for the shutdown.
        std::process::exit(128 + number);
    }
    // The system runs this on a thread of its own; the shutdown is ordinary code on it. For
    // closing, logging off and shutting down the system waits a few seconds at most.
    let shutdown = SHUTDOWN.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take();
    if let Some(shutdown) = shutdown {
        shutdown(number, name);
    }
    std::process::exit(128 + number);
}

/// Ends the host in an orderly way on a console event (see [`event_number`]): `shutdown` runs
/// once, then the process exits with 128 + the event's number. Install once.
pub fn watch_console_events(shutdown: impl FnOnce(i32, &str) + Send + 'static) {
    *SHUTDOWN.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(Box::new(shutdown));
    // SAFETY: a handler function with the signature the system expects, valid for the process.
    unsafe { SetConsoleCtrlHandler(Some(on_console_event), 1) };
}

/// Lets process `pid` (a plug-in container about to show an editor) take the foreground, which
/// Windows only allows a process the foreground process names.
pub fn allow_foreground(pid: u32) {
    // SAFETY: no preconditions; fails harmlessly when this process is not in the foreground.
    unsafe { windows_sys::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(pid) };
}

/// The installed WebView2 Runtime's version, or what to tell the user when there is none.
pub fn missing_webview2() -> Option<String> {
    match wry::webview_version() {
        Ok(version) if !version.is_empty() => None,
        _ => Some(
            "SuperTracker's window needs the Microsoft Edge WebView2 Runtime, which is not installed on this computer. \
             Windows 11 includes it; on Windows 10 install the Evergreen Runtime from \
             https://developer.microsoft.com/microsoft-edge/webview2/ and start SuperTracker again. \
             Without it, `supertracker --serve` shows the interface in a browser."
                .to_string(),
        ),
    }
}

/// Where WebView2 keeps its data: `%LOCALAPPDATA%\SuperTracker\WebView2` (caches are not for the
/// roaming profile), or `WebView2` in the support folder when `SUPERTRACKER_SUPPORT_DIR` chose one.
pub fn webview_data_folder(support: &Path) -> PathBuf {
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).filter(|folder| folder.is_absolute());
    match local {
        Some(local) if std::env::var_os("SUPERTRACKER_SUPPORT_DIR").is_none() => local.join("SuperTracker").join("WebView2"),
        _ => support.join("WebView2"),
    }
}

/// The endpoint of the hand-over pipe for a support folder (st-agent turns it into a pipe name).
fn endpoint(support: &Path) -> PathBuf {
    support.join("window.pipe")
}

/// What a second start hands to the window: a project file to open, or `None` to come forward.
fn message(project: Option<&Path>) -> String {
    serde_json::json!({ "open": project.map(|path| path.to_string_lossy().into_owned()) }).to_string() + "\n"
}

fn parse(line: &[u8]) -> Option<Option<PathBuf>> {
    let value: serde_json::Value = serde_json::from_slice(line).ok()?;
    match value.get("open")? {
        serde_json::Value::Null => Some(None),
        serde_json::Value::String(path) if !path.is_empty() => Some(Some(PathBuf::from(path))),
        _ => None,
    }
}

/// Hands `project` (or nothing) to the window already open for `support`. True when that
/// window took it: this process then has nothing more to do.
pub fn hand_over(support: &Path, project: Option<&Path>) -> bool {
    let Ok(channel) = st_agent::transport::connect(&endpoint(support)) else { return false };
    let _ = channel.set_read_timeout(Some(Duration::from_secs(5)));
    let _ = channel.set_write_timeout(Some(Duration::from_secs(5)));
    if channel.write_all(message(project).as_bytes()).is_err() {
        return false;
    }
    let mut answer = [0u8; 3];
    matches!(channel.read(&mut answer), Ok(count) if answer[..count].starts_with(b"ok"))
}

/// How a window start goes on (see [`claim`]).
pub enum Start {
    /// This is the support folder's window.
    First,
    /// The open window took the project: nothing more to do.
    HandedOver,
    /// Another SuperTracker runs for the folder but took nothing for a while (it is quitting, or
    /// busy): a second one must not start beside it.
    Busy,
}

/// Makes this process the one window of `support`, or hands `project` to the one that is. The
/// claim is a named mutex held until this process ends (also when it ends unexpectedly), so two
/// starts at the same moment, or a start while the open one is quitting, never make two windows
/// on one support folder, which would share its recovery copy and AI control pipe. A start that
/// finds the folder claimed hands over, or waits up to `patience` for the claim to come free.
pub fn claim(support: &Path, project: Option<&Path>, patience: Duration) -> Start {
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS, WAIT_ABANDONED, WAIT_OBJECT_0};
    use windows_sys::Win32::System::Threading::{CreateMutexW, WaitForSingleObject};
    let name: Vec<u16> = format!(r"Local\SuperTracker-window-{}", st_agent::fnv1a(&support.to_string_lossy().to_lowercase())).encode_utf16().chain(Some(0)).collect();
    // SAFETY: a NUL-terminated name. The handle is kept for the life of the process: the claim
    // ends with it.
    let (mutex, taken) = unsafe {
        let mutex = CreateMutexW(std::ptr::null(), 1, name.as_ptr());
        (mutex, GetLastError() == ERROR_ALREADY_EXISTS)
    };
    if mutex.is_null() {
        // No claim to be had (a name another user holds): the hand-over still decides.
        return if hand_over(support, project) { Start::HandedOver } else { Start::First };
    }
    if !taken {
        return Start::First;
    }
    let deadline = std::time::Instant::now() + patience;
    loop {
        if hand_over(support, project) {
            return Start::HandedOver;
        }
        // SAFETY: a mutex handle this process holds; the wait makes this thread its owner.
        match unsafe { WaitForSingleObject(mutex, 250) } {
            WAIT_OBJECT_0 | WAIT_ABANDONED => return Start::First,
            _ if std::time::Instant::now() >= deadline => return Start::Busy,
            _ => {}
        }
    }
}

/// The open window's end of the hand-over pipe. Closed when dropped.
pub struct HandOvers {
    listener: Arc<dyn st_agent::transport::Listener>,
}

impl HandOvers {
    /// Listens for later starts. `deliver` is called (on a thread of its own) with each one's
    /// project file, or `None`.
    pub fn listen(support: &Path, deliver: impl Fn(Option<PathBuf>) + Send + Sync + 'static) -> Result<HandOvers, String> {
        let listener = st_agent::transport::listen(&endpoint(support)).map_err(|error| error.to_string())?;
        let accepting = listener.clone();
        std::thread::Builder::new()
            .name("st-app hand-over".to_string())
            .spawn(move || {
                while let Ok(Some(channel)) = accepting.accept() {
                    let _ = channel.set_read_timeout(Some(Duration::from_secs(5)));
                    let mut line = Vec::new();
                    let mut chunk = [0u8; 4096];
                    while !line.contains(&b'\n') && line.len() < 64 * 1024 {
                        match channel.read(&mut chunk) {
                            Ok(0) | Err(_) => break,
                            Ok(count) => line.extend_from_slice(&chunk[..count]),
                        }
                    }
                    let end = line.iter().position(|&byte| byte == b'\n').unwrap_or(line.len());
                    if let Some(project) = parse(&line[..end]) {
                        deliver(project);
                        let _ = channel.write_all(b"ok\n");
                    }
                    channel.close();
                }
            })
            .map_err(|error| error.to_string())?;
        Ok(HandOvers { listener })
    }
}

impl Drop for HandOvers {
    fn drop(&mut self) {
        self.listener.close();
    }
}

const PROGRAM_ID: &str = "SuperTracker.Project";

fn registry_error(what: &str, status: u32) -> String {
    format!("{what}: {}", std::io::Error::from_raw_os_error(status as i32))
}

/// Sets the default value of `HKEY_CURRENT_USER\Software\Classes\<key>` (created if needed).
fn set_class_value(key: &str, name: Option<&str>, value: &str) -> Result<(), String> {
    use windows_sys::Win32::System::Registry::{RegCloseKey, RegCreateKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_SET_VALUE, REG_OPTION_NON_VOLATILE, REG_SZ};
    let wide = |text: &str| text.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let path = wide(&format!("Software\\Classes\\{key}"));
    let name = name.map(wide);
    let data = wide(value);
    // SAFETY: registry calls with NUL-terminated strings; the key opened here is closed here.
    unsafe {
        let mut handle: HKEY = std::ptr::null_mut();
        let status = RegCreateKeyExW(HKEY_CURRENT_USER, path.as_ptr(), 0, std::ptr::null(), REG_OPTION_NON_VOLATILE, KEY_SET_VALUE, std::ptr::null(), &mut handle, std::ptr::null_mut());
        if status != 0 {
            return Err(registry_error(&format!("Could not write the registry key {key}"), status));
        }
        let status = RegSetValueExW(handle, name.as_ref().map_or(std::ptr::null(), |name| name.as_ptr()), 0, REG_SZ, data.as_ptr().cast(), (data.len() * 2) as u32);
        RegCloseKey(handle);
        if status != 0 {
            return Err(registry_error(&format!("Could not write the registry key {key}"), status));
        }
    }
    Ok(())
}

fn notify_shell() {
    use windows_sys::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};
    // SAFETY: tells Explorer that file associations changed; no items are passed.
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED as i32, SHCNF_IDLIST, std::ptr::null(), std::ptr::null()) };
}

/// The command lines that open a project with `executable`: (open command, icon).
pub fn file_type_commands(executable: &Path) -> (String, String) {
    let executable = executable.display();
    (format!("\"{executable}\" \"%1\""), format!("\"{executable}\",0"))
}

/// Opens `.supertracker` files with this executable, for this user.
pub fn register_file_type() -> Result<String, String> {
    let executable = std::env::current_exe().map_err(|error| format!("This program's own path is unknown: {error}."))?;
    let executable = full_path(executable);
    let (open, icon) = file_type_commands(&executable);
    let name = executable.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_else(|| "supertracker.exe".to_string());
    set_class_value(".supertracker", None, PROGRAM_ID)?;
    set_class_value(PROGRAM_ID, None, "SuperTracker project")?;
    set_class_value(&format!("{PROGRAM_ID}\\DefaultIcon"), None, &icon)?;
    set_class_value(&format!("{PROGRAM_ID}\\shell\\open\\command"), None, &open)?;
    // The program in "Open with", for this file type.
    set_class_value(&format!("Applications\\{name}\\SupportedTypes"), Some(".supertracker"), "")?;
    set_class_value(&format!("Applications\\{name}\\shell\\open\\command"), None, &open)?;
    notify_shell();
    Ok(format!("Project files (.supertracker) now open with {} for this user.", executable.display()))
}

/// Undoes [`register_file_type`] (only what it wrote).
pub fn unregister_file_type() -> Result<String, String> {
    use windows_sys::Win32::System::Registry::{RegDeleteTreeW, HKEY_CURRENT_USER};
    let wide = |text: &str| text.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let name = std::env::current_exe().ok().and_then(|path| path.file_name().map(|name| name.to_string_lossy().into_owned())).unwrap_or_else(|| "supertracker.exe".to_string());
    for key in [format!("Software\\Classes\\{PROGRAM_ID}"), format!("Software\\Classes\\Applications\\{name}"), "Software\\Classes\\.supertracker".to_string()] {
        // SAFETY: deletes a key of this user's classes that this program created.
        let status = unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, wide(&key).as_ptr()) };
        if status != 0 && status != windows_sys::Win32::Foundation::ERROR_FILE_NOT_FOUND {
            return Err(registry_error(&format!("Could not remove the registry key {key}"), status));
        }
    }
    notify_shell();
    Ok("Project files (.supertracker) are no longer registered for this user.".to_string())
}

fn full_path(path: PathBuf) -> PathBuf {
    std::fs::canonicalize(&path).map(without_verbatim_prefix).unwrap_or(path)
}

/// A canonical path without the `\\?\` prefix (as `st_project::media::plain`).
fn without_verbatim_prefix(path: PathBuf) -> PathBuf {
    match path.to_str().and_then(|text| text.strip_prefix(r"\\?\")) {
        Some(rest) if rest.as_bytes().get(1) == Some(&b':') && rest.len() < 260 => PathBuf::from(rest),
        _ => path,
    }
}

/// Shows `text` in a message box (a windowed program has no other place to say it).
pub fn alert(title: &str, text: &str) {
    let _ = rfd::MessageDialog::new().set_level(rfd::MessageLevel::Error).set_title(title).set_description(text).set_buttons(rfd::MessageButtons::Ok).show();
    let _ = writeln!(std::io::stderr(), "supertracker: {text}");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn console_events_are_reported_like_signals() {
        assert_eq!(event_number(CTRL_C_EVENT), Some((2, "Ctrl+C")));
        assert_eq!(event_number(CTRL_BREAK_EVENT).map(|(number, _)| number), Some(21));
        assert_eq!(event_number(CTRL_CLOSE_EVENT).map(|(number, _)| number), Some(1));
        assert_eq!(event_number(99), None);
    }

    #[test]
    fn project_files_open_with_this_executable() {
        let (open, icon) = file_type_commands(Path::new(r"C:\Programs\SuperTracker\supertracker.exe"));
        assert_eq!(open, r#""C:\Programs\SuperTracker\supertracker.exe" "%1""#);
        assert_eq!(icon, r#""C:\Programs\SuperTracker\supertracker.exe",0"#);
        assert_eq!(without_verbatim_prefix(PathBuf::from(r"\\?\C:\x\a.exe")), PathBuf::from(r"C:\x\a.exe"));
    }

    #[test]
    fn hand_over_messages_round_trip() {
        let project = Path::new(r"C:\Music\Song.supertracker");
        let text = message(Some(project));
        assert_eq!(parse(text.trim_end().as_bytes()), Some(Some(project.to_path_buf())));
        assert_eq!(parse(message(None).trim_end().as_bytes()), Some(None));
        assert_eq!(parse(b"{\"open\": 7}"), None);
        assert_eq!(parse(b"nonsense"), None);
    }

    #[test]
    fn a_second_start_reaches_the_open_window_and_nothing_else() {
        let support = std::env::temp_dir().join(format!("st-app-hand-over-{}", std::process::id()));
        assert!(!hand_over(&support, None), "no window: nothing takes it");
        let (sender, received) = std::sync::mpsc::channel();
        let sender = Mutex::new(sender);
        let window = HandOvers::listen(&support, move |project| {
            let _ = sender.lock().unwrap().send(project);
        })
        .unwrap();
        let project = Path::new(r"C:\Music\Song.supertracker");
        assert!(hand_over(&support, Some(project)));
        assert_eq!(received.recv_timeout(Duration::from_secs(5)).unwrap(), Some(project.to_path_buf()));
        assert!(hand_over(&support, None));
        assert_eq!(received.recv_timeout(Duration::from_secs(5)).unwrap(), None);
        assert!(HandOvers::listen(&support, |_| {}).is_err(), "one window per support folder");
        drop(window);
        std::thread::sleep(Duration::from_millis(100));
        assert!(!hand_over(&support, None), "the window has closed");
    }
}
