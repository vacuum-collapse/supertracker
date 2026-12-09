//! Windows: `supertracker.exe --mcp` reads its requests from the pipe it was given, also when it
//! joins the console of the process that started it (as from cmd: `type init.json | supertracker.exe
//! --mcp`). Joining a console must not put the keyboard in place of the pipe.
#![cfg(windows)]

use std::io::{BufRead, BufReader, Write};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[test]
fn the_mcp_server_answers_requests_from_its_input_pipe() {
    // A console this test shares with the server, so that the server attaches to it.
    // SAFETY: fails harmlessly when this process has a console already.
    unsafe { windows_sys::Win32::System::Console::AllocConsole() };
    let mut server = Command::new(env!("CARGO_BIN_EXE_supertracker"))
        .arg("--mcp")
        .env("SUPERTRACKER_SUPPORT_DIR", std::env::temp_dir().join(format!("st-app-mcp-pipes-{}", std::process::id())))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .expect("start the MCP server");
    let mut input = server.stdin.take().unwrap();
    writeln!(input, r#"{{"jsonrpc":"2.0","id":1,"method":"initialize","params":{{"protocolVersion":"2025-06-18","capabilities":{{}},"clientInfo":{{"name":"test","version":"1"}}}}}}"#).unwrap();
    input.flush().unwrap();
    let (sender, answer) = std::sync::mpsc::channel();
    let output = server.stdout.take().unwrap();
    std::thread::spawn(move || {
        let mut line = String::new();
        let _ = BufReader::new(output).read_line(&mut line);
        let _ = sender.send(line);
    });
    let started = Instant::now();
    let line = answer.recv_timeout(Duration::from_secs(20));
    drop(input);
    let _ = server.wait();
    let line = line.unwrap_or_else(|_| panic!("no answer from the pipe within {:?}", started.elapsed()));
    assert!(line.contains(r#""id":1"#) && line.contains("supertracker"), "{line}");
}
