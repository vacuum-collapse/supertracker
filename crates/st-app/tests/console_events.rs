//! Windows: console events end the host the way termination signals do on Unix (the browser
//! test checks the signals there; Node cannot send a console event to one process). Ctrl+Break
//! is sent to `supertracker --serve` in a process group of its own, on a console the test shares
//! with it: the services are shut down (the control pipe is gone), the session ends in order
//! (the recovery copy is written and the support folder's `Running` marker of an unfinished run
//! is removed), and the exit status is 128 + 21.
#![cfg(windows)]

use std::io::{BufRead, BufReader, Read};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use windows_sys::Win32::System::Console::{AllocConsole, GenerateConsoleCtrlEvent, CTRL_BREAK_EVENT};

const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

fn supertracker(support: &Path) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_supertracker"));
    command.env("SUPERTRACKER_SUPPORT_DIR", support).env("SUPERTRACKER_AUDIO_DEVICE", "null").env("SUPERTRACKER_MIDI", "off");
    command
}

fn ping(support: &Path) -> Option<i32> {
    supertracker(support).args(["--ctl", "app.ping"]).stdin(Stdio::null()).output().ok()?.status.code()
}

#[test]
fn ctrl_break_ends_the_host_with_its_services_shut_down() {
    // A console the test and the host share (a test run in CI may have none of its own).
    // SAFETY: fails harmlessly when this process has a console already.
    unsafe { AllocConsole() };
    let folder = std::env::temp_dir().join(format!("st-app-console-events-{}", std::process::id()));
    let support = folder.join("support");
    std::fs::create_dir_all(&support).unwrap();
    let interface: PathBuf = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../ui");
    let mut host = supertracker(&support)
        .arg("--serve")
        .arg("--ui")
        .arg(&interface)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NEW_PROCESS_GROUP)
        .spawn()
        .expect("start the host");
    let mut first = String::new();
    BufReader::new(host.stdout.take().unwrap()).read_line(&mut first).unwrap();
    assert!(first.starts_with("http://127.0.0.1:"), "the host prints its URL first: {first:?}");
    let deadline = Instant::now() + Duration::from_secs(20);
    while ping(&support) != Some(0) {
        assert!(Instant::now() < deadline, "AI control does not answer");
        std::thread::sleep(Duration::from_millis(100));
    }
    // Present while the host runs; an orderly end (the recovery copy) removes it.
    let running = support.join("Running");
    assert!(running.is_file(), "the host marks its run");

    // SAFETY: sends Ctrl+Break to the host's process group on the console both are attached to.
    let sent = unsafe { GenerateConsoleCtrlEvent(CTRL_BREAK_EVENT, host.id()) };
    assert_ne!(sent, 0, "Ctrl+Break could not be sent: {}", std::io::Error::last_os_error());
    let deadline = Instant::now() + Duration::from_secs(15);
    let status = loop {
        if let Some(status) = host.try_wait().unwrap() {
            break status;
        }
        if Instant::now() > deadline {
            let _ = host.kill();
            panic!("the host did not end on Ctrl+Break");
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    let mut log = String::new();
    host.stderr.take().unwrap().read_to_string(&mut log).unwrap();
    assert_eq!(status.code(), Some(128 + 21), "{log}");
    assert!(log.contains("terminating on Ctrl+Break (console event 21)."), "{log}");
    assert!(!running.exists(), "the run ended in order, through the recovery copy: {log}");
    assert_eq!(ping(&support), Some(1), "no client reaches a host that has ended");
    let _ = std::fs::remove_dir_all(&folder);
}
