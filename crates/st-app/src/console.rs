//! The console companion of SuperTracker on Windows, shipped next to `supertracker.exe` as
//! `supertracker.com`.
//!
//! `supertracker.exe` is a windowed program, so a shell neither waits for it nor gives it its
//! console: output redirection, `$o = …`, `%ERRORLEVEL%` and `$LASTEXITCODE` do not work with it.
//! This console program runs `supertracker.exe` (from its own folder) with the same arguments and
//! the same standard input, output and error, waits for it and ends with its exit code. The
//! command-line modes themselves (`--ctl`, `--mcp`, `--serve`, `--version`, …) exist only once, in
//! `supertracker.exe`. Typing `supertracker` in cmd or PowerShell finds `supertracker.com` first
//! (`.COM` comes before `.EXE` in `PATHEXT`).
//!
//! Ctrl+C belongs to `supertracker.exe`, which joins this console (`--serve` shuts down in order);
//! this program ignores it and waits.

#[cfg(windows)]
fn main() -> std::process::ExitCode {
    use windows_sys::Win32::System::Console::SetConsoleCtrlHandler;

    unsafe extern "system" fn keep_waiting(_event: u32) -> windows_sys::core::BOOL {
        1
    }
    // SAFETY: a handler with the signature the system expects, valid for the process.
    unsafe { SetConsoleCtrlHandler(Some(keep_waiting), 1) };
    let Some(application) = std::env::current_exe().ok().map(|own| own.with_file_name("supertracker.exe")) else {
        eprintln!("supertracker: this program's own path is unknown.");
        return std::process::ExitCode::from(70);
    };
    match std::process::Command::new(&application).args(std::env::args_os().skip(1)).status() {
        Ok(status) => match status.code() {
            Some(code) => std::process::ExitCode::from(code.clamp(0, 255) as u8),
            None => std::process::ExitCode::FAILURE,
        },
        Err(error) => {
            eprintln!("supertracker: {} could not be started: {error}", application.display());
            std::process::ExitCode::from(69)
        }
    }
}

#[cfg(not(windows))]
fn main() -> std::process::ExitCode {
    eprintln!("supertracker-console is the Windows console companion of supertracker; use supertracker itself here.");
    std::process::ExitCode::from(64)
}
