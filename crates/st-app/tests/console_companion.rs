//! Windows: the console companion (`supertracker.com`, built as `supertracker-console.exe`)
//! runs `supertracker.exe` from its own folder and passes on the output and the exit code, which
//! a windowed executable cannot give a shell itself.
#![cfg(windows)]

use std::process::Command;

fn companion(arguments: &[&str]) -> std::process::Output {
    Command::new(env!("CARGO_BIN_EXE_supertracker-console"))
        .args(arguments)
        .env("SUPERTRACKER_SUPPORT_DIR", std::env::temp_dir().join(format!("st-app-companion-{}", std::process::id())))
        .output()
        .expect("the console companion runs")
}

#[test]
fn the_companion_passes_on_output_and_exit_codes() {
    let version = companion(&["--version"]);
    assert_eq!(version.status.code(), Some(0));
    assert_eq!(String::from_utf8_lossy(&version.stdout).trim(), format!("SuperTracker {}", env!("CARGO_PKG_VERSION")));
    let help = companion(&["--help"]);
    assert!(String::from_utf8_lossy(&help.stdout).contains("--ctl <method> [key=value ...]"), "{}", String::from_utf8_lossy(&help.stdout));
    // No application is running for this support folder: the client says so and ends with 1.
    let offline = companion(&["--ctl", "readPattern", "pattern=0"]);
    assert_eq!(offline.status.code(), Some(1), "{}", String::from_utf8_lossy(&offline.stderr));
    assert!(String::from_utf8_lossy(&offline.stderr).contains("Open SuperTracker first"), "{}", String::from_utf8_lossy(&offline.stderr));
    assert_eq!(companion(&["--frobnicate"]).status.code(), Some(64));
}
