//! Windows: AI control between processes of the same user at different integrity levels. An
//! application started normally runs at medium integrity; a client in an elevated shell runs at
//! high. The application may not read a more privileged process's token, so it identifies such a
//! client from the client's own token (through the pipe), and lets it in.
//!
//! The test plays it one level down, which is the same situation: this test process is the client,
//! and the application is this same test executable started again at low integrity.
#![cfg(windows)]

mod common;

use std::os::windows::io::{FromRawHandle, OwnedHandle};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use common::{FakePage, TempDir};
use serde_json::Map;
use st_agent::{ControlClient, ControlServer, Page};
use windows_sys::Win32::Foundation::{LocalFree, HANDLE};
use windows_sys::Win32::Security::Authorization::ConvertStringSidToSidW;
use windows_sys::Win32::Security::{
    DuplicateTokenEx, GetLengthSid, SecurityImpersonation, SetTokenInformation, TokenIntegrityLevel, TokenPrimary, PSID, SID_AND_ATTRIBUTES, TOKEN_ADJUST_DEFAULT,
    TOKEN_ASSIGN_PRIMARY, TOKEN_DUPLICATE, TOKEN_MANDATORY_LABEL, TOKEN_QUERY,
};
use windows_sys::Win32::System::Threading::{
    CreateProcessAsUserW, GetCurrentProcess, OpenProcessToken, TerminateProcess, CREATE_NO_WINDOW, CREATE_UNICODE_ENVIRONMENT, PROCESS_INFORMATION, STARTUPINFOW,
};

const ROLE: &str = "ST_AGENT_INTEGRITY_ROLE";
const PIPE: &str = "ST_AGENT_INTEGRITY_PIPE";

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

/// In the low-integrity child: the application's end, open until the parent ends the process.
#[test]
fn low_integrity_application_role() {
    let (Ok(role), Ok(pipe)) = (std::env::var(ROLE), std::env::var(PIPE)) else { return };
    assert_eq!(role, "application");
    let server = ControlServer::new(PathBuf::from(pipe), FakePage::new() as Arc<dyn Page>);
    server.start().expect("the low-integrity application listens");
    std::thread::sleep(Duration::from_secs(60));
}

/// Starts this test executable at low integrity as the application for `pipe`.
fn start_low_integrity_application(pipe: &str) -> OwnedHandle {
    // SAFETY: Win32 calls with owned handles and buffers that outlive each call; the SID the
    // system allocates is released with LocalFree.
    unsafe {
        let mut token: HANDLE = std::ptr::null_mut();
        assert_ne!(OpenProcessToken(GetCurrentProcess(), TOKEN_DUPLICATE | TOKEN_QUERY | TOKEN_ASSIGN_PRIMARY | TOKEN_ADJUST_DEFAULT, &mut token), 0);
        let token = OwnedHandle::from_raw_handle(token);
        let mut low: HANDLE = std::ptr::null_mut();
        assert_ne!(DuplicateTokenEx(token_raw(&token), 0, std::ptr::null(), SecurityImpersonation, TokenPrimary, &mut low), 0, "{}", std::io::Error::last_os_error());
        let low = OwnedHandle::from_raw_handle(low);
        let mut sid: PSID = std::ptr::null_mut();
        assert_ne!(ConvertStringSidToSidW(wide("S-1-16-4096").as_ptr(), &mut sid), 0);
        let label = TOKEN_MANDATORY_LABEL { Label: SID_AND_ATTRIBUTES { Sid: sid, Attributes: 0x20 /* SE_GROUP_INTEGRITY */ } };
        let size = std::mem::size_of::<TOKEN_MANDATORY_LABEL>() as u32 + GetLengthSid(sid);
        let set = SetTokenInformation(token_raw(&low), TokenIntegrityLevel, (&label as *const TOKEN_MANDATORY_LABEL).cast(), size);
        LocalFree(sid);
        assert_ne!(set, 0, "{}", std::io::Error::last_os_error());

        // This environment plus the child's role.
        let mut environment: Vec<u16> = Vec::new();
        for (key, value) in std::env::vars().filter(|(key, _)| key != ROLE && key != PIPE).chain([(ROLE.to_string(), "application".to_string()), (PIPE.to_string(), pipe.to_string())]) {
            environment.extend(format!("{key}={value}").encode_utf16());
            environment.push(0);
        }
        environment.push(0);
        let executable = std::env::current_exe().unwrap();
        let mut command = wide(&format!("\"{}\" low_integrity_application_role --exact --nocapture --test-threads=1", executable.display()));
        let mut startup: STARTUPINFOW = std::mem::zeroed();
        startup.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
        let mut process: PROCESS_INFORMATION = std::mem::zeroed();
        let created = CreateProcessAsUserW(
            token_raw(&low),
            std::ptr::null(),
            command.as_mut_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            0,
            CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW,
            environment.as_ptr().cast(),
            std::ptr::null(),
            &startup,
            &mut process,
        );
        assert_ne!(created, 0, "the low-integrity application could not be started: {}", std::io::Error::last_os_error());
        drop(OwnedHandle::from_raw_handle(process.hThread));
        OwnedHandle::from_raw_handle(process.hProcess)
    }
}

fn token_raw(handle: &OwnedHandle) -> HANDLE {
    std::os::windows::io::AsRawHandle::as_raw_handle(handle) as HANDLE
}

#[test]
fn a_client_at_a_higher_integrity_level_than_the_application_gets_its_answers() {
    if std::env::var(ROLE).is_ok() {
        return;
    }
    let folder = TempDir::new("integrity");
    let pipe = folder.socket().to_string_lossy().into_owned();
    let application = start_low_integrity_application(&pipe);
    let deadline = Instant::now() + Duration::from_secs(30);
    let answer = loop {
        let outcome = ControlClient::new(&pipe).call_within("echo", Map::new(), Duration::from_secs(5));
        if outcome.is_ok() || Instant::now() > deadline {
            break outcome;
        }
        std::thread::sleep(Duration::from_millis(100));
    };
    // SAFETY: ends the child this test started.
    unsafe { TerminateProcess(token_raw(&application), 1) };
    let answer = answer.expect("the client reaches the application that runs at a lower integrity level");
    assert_eq!(answer.result["method"], "echo");
}
