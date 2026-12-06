//! The real `PolyendService` (termios serial port, framing, session) on its own, speaking JSON lines, for
//! end-to-end tests against the emulated controller (`tests/polyend_emu_e2e.js`, the firmware's
//! `controller/tools/emu/bridge.py`). It stands in for SuperTracker's host area
//! (`crates/st-host/src/areas/polyend.rs`) with the same command and event shapes, so the page scripts cannot tell
//! the difference.
//!
//! ```sh
//! cargo build -p st-polyend --example polyend_bridge
//! target/debug/examples/polyend_bridge /dev/ttys012
//! ```
//!
//! stdout, one JSON object per line:
//! - events: `{"event": "polyend.status" | "polyend.frames", "payload": {...}, "t": <ms since start>}`
//! - replies: `{"id": <id>, "ok": true, "result": {...}, "t": ...}` or `{"id", "ok": false, "error": "..."}`
//!
//! stdin, one JSON object per line: `{"id": 1, "command": "<name>", "payload": {...}}` with the commands
//! `polyend.status`, `polyend.configure` (`{enabled?, port?}`), `polyend.connect`, `polyend.disconnect`,
//! `polyend.send` (`{frames: ["<hex of msgId + payload>", ...]}` -> `{queued}`), and the fast path the host area
//! feeds from the engine: `transport` (`{flags, patternId, row, songSlot, queuedPattern, bpm100, seconds10}`,
//! absent fields 0, `queuedPattern` 0xFFFF), `meters` (`{masterL, masterR, trackStart, peaks: [...]}`), `tempo`
//! (`{bpm100}`: the project's tempo, as the host area's project observer keeps it; it goes into the TRANSPORT
//! while stopped and is sent at once when it changes), `polyend.firmwareUpdate` (`{path?, flash?}`, as in the host
//! area: checks the file, then the transfer runs on the service's threads and reports `polyend.firmware` events),
//! `polyend.firmwareAbort` and `quit` (BYE QUIT, then exit). End of stdin also quits.
//!
//! As in the host area, a `TRANSPORT` goes out at the start of every session (the last one given, or a stopped
//! one at pattern 0 with the project's tempo: `--bpm100 <n>` after the port, default 12000, or `tempo`): the device
//! needs one in its initial burst and the page never sends it.

use std::io::{BufRead, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use st_polyend::framing::from_hex;
use st_polyend::ids::MAX_PAYLOAD;
use st_polyend::serial::SerialTransport;
use st_polyend::{Configure, Meters, PolyendOptions, PolyendService, PolyendSettings, TransportState};

struct Out {
    start: Instant,
    lock: Mutex<()>,
}

impl Out {
    fn line(&self, mut value: Value) {
        value["t"] = json!(self.start.elapsed().as_secs_f64() * 1000.0);
        let text = value.to_string();
        let _guard = self.lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut stdout = std::io::stdout().lock();
        let _ = writeln!(stdout, "{text}");
        let _ = stdout.flush();
    }
}

fn u64_field(payload: &Value, key: &str, default: u64) -> u64 {
    payload.get(key).and_then(Value::as_u64).unwrap_or(default)
}

fn transport_from(payload: &Value) -> TransportState {
    TransportState {
        flags: u64_field(payload, "flags", 0) as u8,
        pattern_id: u64_field(payload, "patternId", 0) as u16,
        row: u64_field(payload, "row", 0) as u16,
        song_slot: u64_field(payload, "songSlot", 0) as u16,
        queued_pattern: u64_field(payload, "queuedPattern", 0xFFFF) as u16,
        bpm100: u64_field(payload, "bpm100", 12000) as u32,
        seconds10: u64_field(payload, "seconds10", 0) as u32,
    }
}

/// `polyend.send` as the host area does it: hex frames, checked, then queued.
fn send(service: &PolyendService, payload: &Value) -> Result<Value, String> {
    let frames = payload.get("frames").and_then(Value::as_array).ok_or("polyend.send needs {frames: [hex, ...]}")?;
    let mut out = Vec::with_capacity(frames.len());
    for (index, text) in frames.iter().enumerate() {
        let text = text.as_str().ok_or(format!("Frame {index} is not a string."))?;
        let bytes = from_hex(text).ok_or_else(|| format!("Frame {index} is not hex (an even number of the digits 0-9 and a-f)."))?;
        if bytes.is_empty() {
            return Err(format!("Frame {index} is empty: it needs at least a message id."));
        }
        if bytes.len() > 1 + MAX_PAYLOAD {
            return Err(format!("Frame {index} has {} payload bytes; a frame carries at most {MAX_PAYLOAD}.", bytes.len() - 1));
        }
        out.push(bytes);
    }
    let queued = service.send(out).map_err(|error| error.to_string())?;
    Ok(json!({ "queued": queued }))
}

fn to_value<T: serde::Serialize>(result: Result<T, st_polyend::Error>) -> Result<Value, String> {
    result.map(|value| json!(value)).map_err(|error| error.to_string())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let port = args.get(1).cloned().unwrap_or_else(|| {
        eprintln!("usage: polyend_bridge <tty path> [--bpm100 <n>]");
        std::process::exit(2);
    });
    let start_bpm100 = args.iter().position(|arg| arg == "--bpm100").and_then(|at| args.get(at + 1)).and_then(|text| text.parse::<u32>().ok()).unwrap_or(12000);
    let out = Arc::new(Out { start: Instant::now(), lock: Mutex::new(()) });
    let events: st_polyend::EventCallback = Box::new({
        let out = out.clone();
        move |name, payload| out.line(json!({ "event": name, "payload": payload }))
    });
    let settings = PolyendSettings { enabled: true, port: Some(port), firmware_dir: None };
    let mut options = PolyendOptions::with(Arc::new(SerialTransport), settings, Box::new(|_| Ok(())), events);
    // `--firmware-wait-scale <n>`: the firmware transfer's waits times n (the emulator runs at about a third of real
    // time, so its 5 s countdown takes ~18 s of the host's 20 s; real hardware needs no scaling).
    if let Some(scale) = args.iter().position(|arg| arg == "--firmware-wait-scale").and_then(|at| args.get(at + 1)).and_then(|text| text.parse::<u32>().ok()).filter(|n| *n > 1) {
        let t = &mut options.firmware;
        (t.ready, t.progress, t.stored, t.flash) = (t.ready * scale, t.progress * scale, t.stored * scale, t.flash * scale);
    }
    options.host_name = "SuperTracker".into();
    options.log = Box::new(|message| eprintln!("polyend_bridge: {message}"));
    let service = PolyendService::new(options);
    service.start();

    // The fast path of the host area without an engine: a TRANSPORT at every session start, and whatever the
    // `transport` command sets.
    let transport = Arc::new(Mutex::new(TransportState { queued_pattern: 0xFFFF, bpm100: start_bpm100, ..TransportState::default() }));
    let stopping = Arc::new(AtomicBool::new(false));
    let fast = std::thread::spawn({
        let (service, transport, stopping) = (service.clone(), transport.clone(), stopping.clone());
        move || {
            let mut last_session = None;
            while !stopping.load(Ordering::SeqCst) {
                match service.active_session() {
                    Some(session) if last_session != Some(session) => {
                        let state = *transport.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                        if service.set_transport_state(&state) {
                            last_session = Some(session);
                        }
                    }
                    None => last_session = None,
                    _ => {}
                }
                std::thread::sleep(Duration::from_millis(33));
            }
        }
    });

    let stdin = std::io::stdin();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() {
            continue;
        }
        let request: Value = match serde_json::from_str(&line) {
            Ok(value) => value,
            Err(error) => {
                out.line(json!({ "id": null, "ok": false, "error": format!("not JSON: {error}") }));
                continue;
            }
        };
        let id = request.get("id").cloned().unwrap_or(Value::Null);
        let command = request.get("command").and_then(Value::as_str).unwrap_or("").to_string();
        let payload = request.get("payload").cloned().unwrap_or_else(|| json!({}));
        if command == "quit" {
            out.line(json!({ "id": id, "ok": true, "result": {} }));
            break;
        }
        let reply = |result: Result<Value, String>| match result {
            Ok(result) => json!({ "id": id, "ok": true, "result": result }),
            Err(error) => json!({ "id": id, "ok": false, "error": error }),
        };
        match command.as_str() {
            // Blocking in the host (they wait for the port to close): run them aside, like its blocking pool.
            "polyend.configure" | "polyend.connect" | "polyend.disconnect" | "polyend.firmwareUpdate" => {
                let (service, out) = (service.clone(), out.clone());
                let id = id.clone();
                std::thread::spawn(move || {
                    let result = match command.as_str() {
                        "polyend.configure" => match serde_json::from_value::<Configure>(payload) {
                            Ok(request) => to_value(service.configure(request)),
                            Err(error) => Err(format!("bad payload: {error}")),
                        },
                        "polyend.connect" => to_value(service.connect(serde::de::IgnoredAny)),
                        "polyend.firmwareUpdate" => match serde_json::from_value::<st_polyend::FirmwareUpdate>(payload) {
                            Ok(request) => to_value(service.firmware_update_command(request)),
                            Err(error) => Err(format!("bad payload: {error}")),
                        },
                        _ => to_value(service.disconnect(serde::de::IgnoredAny)),
                    };
                    out.line(match result {
                        Ok(result) => json!({ "id": id, "ok": true, "result": result }),
                        Err(error) => json!({ "id": id, "ok": false, "error": error }),
                    });
                });
            }
            "polyend.status" => out.line(reply(to_value(service.status(serde::de::IgnoredAny)))),
            "polyend.send" => out.line(reply(send(&service, &payload))),
            "polyend.firmwareAbort" => out.line(reply(to_value(service.firmware_abort(serde::de::IgnoredAny)))),
            "transport" => {
                let state = transport_from(&payload);
                *transport.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = state;
                out.line(reply(Ok(json!({ "sent": service.set_transport_state(&state) }))));
            }
            "tempo" => {
                let bpm100 = u64_field(&payload, "bpm100", 12000) as u32;
                let mut state = transport.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
                let sent = if state.flags & st_polyend::ids::transport_flags::PLAYING == 0 && state.bpm100 != bpm100 {
                    state.bpm100 = bpm100;
                    service.set_transport_state(&state)
                } else {
                    false
                };
                out.line(reply(Ok(json!({ "sent": sent }))));
            }
            "meters" => {
                let peaks = payload.get("peaks").and_then(Value::as_array).map(|list| list.iter().map(|v| v.as_u64().unwrap_or(0) as u8).collect()).unwrap_or_default();
                let meters = Meters { master_l: u64_field(&payload, "masterL", 0) as u8, master_r: u64_field(&payload, "masterR", 0) as u8, track_start: u64_field(&payload, "trackStart", 0) as u16, peaks };
                out.line(reply(Ok(json!({ "sent": service.set_meters(&meters) }))));
            }
            other => out.line(reply(Err(format!("unknown command {other:?}")))),
        }
    }
    stopping.store(true, Ordering::SeqCst);
    let _ = fast.join();
    service.shutdown();
}
