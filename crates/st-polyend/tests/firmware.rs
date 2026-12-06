//! Firmware update over the link against the fake device's file half: Store and Flash, the window
//! and the acknowledgements, device errors, local checks, stall, abort, a lost connection, the
//! expected end of the session and the report after the device came back, traffic during a
//! transfer, the newest file of a folder, a 900 KB file.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use st_polyend::fake::{default_info, FakeDevice, FakeTransport, FileBehaviour};
use st_polyend::firmware::{crc32, NOT_SUPPORTED};
use st_polyend::ids::{file_action, file_kind, msg, FILE_CHUNK, FILE_MAX_SIZE, FILE_WINDOW};
use st_polyend::{Configure, DeviceInfo, FirmwareAction, Model, FirmwareUpdate, PolyendOptions, PolyendService, PolyendSettings};

type Events = Arc<Mutex<Vec<(String, Value)>>>;

struct Rig {
    service: Arc<PolyendService>,
    device: FakeDevice,
    events: Events,
    folder: PathBuf,
}

impl Drop for Rig {
    fn drop(&mut self) {
        self.service.shutdown();
        let _ = std::fs::remove_dir_all(&self.folder);
    }
}

fn rig(tune: impl FnOnce(&mut PolyendOptions)) -> Rig {
    rig_of(default_info(), None, tune)
}

/// A rig whose device answers `HELLO` with `info`, on a port whose USB ids name `usb`.
fn rig_of(info: DeviceInfo, usb: Option<Model>, tune: impl FnOnce(&mut PolyendOptions)) -> Rig {
    let transport = FakeTransport::new();
    let device = FakeDevice::new();
    device.set_hello_ack(Some(info));
    transport.add("/dev/cu.usbmodem1", &device, Some(true));
    if let Some(model) = usb {
        transport.set_usb_model("/dev/cu.usbmodem1", model);
    }
    let events: Events = Arc::default();
    let mut options = PolyendOptions::with(
        Arc::new(transport),
        PolyendSettings { enabled: true, port: None, firmware_dir: None },
        Box::new(|_| Ok(())),
        Box::new({
            let events = events.clone();
            move |name, payload| events.lock().unwrap().push((name.to_string(), payload))
        }),
    );
    options.log = Box::new(|_| {});
    options.discovery_interval = Duration::from_millis(20);
    options.hello_interval = Duration::from_millis(50);
    options.ping_interval = Duration::from_millis(20);
    options.pong_timeout = Duration::from_millis(500);
    options.read_tick = Duration::from_millis(2);
    options.firmware.ready = Duration::from_millis(300);
    options.firmware.progress = Duration::from_millis(300);
    options.firmware.stored = Duration::from_millis(500);
    options.firmware.flash = Duration::from_millis(500);
    options.update_settle = Duration::from_millis(60);
    tune(&mut options);
    let service = PolyendService::new(options);
    service.start();
    static SERIAL: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let folder = std::env::temp_dir().join(format!("st-polyend-firmware-{}-{}", std::process::id(), SERIAL.fetch_add(1, std::sync::atomic::Ordering::SeqCst)));
    std::fs::create_dir_all(&folder).unwrap();
    let rig = Rig { service, device, events, folder };
    rig.wait_session(1);
    rig
}

fn wait_for(what: &str, timeout: Duration, mut condition: impl FnMut() -> bool) {
    let deadline = Instant::now() + timeout;
    while !condition() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(2));
    }
}

/// A valid Intel HEX file of exactly `size` bytes (at least 26): records with right checksums,
/// the end record, then line ends up to the size.
fn hex_file(size: usize) -> Vec<u8> {
    let end = b":00000001FF\n";
    assert!(size >= 14 + end.len(), "room for one data record and the end record");
    let record = |line: u32, bytes: usize| {
        let mut record = vec![bytes as u8, (line * 16 >> 8) as u8, (line * 16) as u8, 0];
        record.extend((0..bytes).map(|index| (line as usize * 7 + index) as u8));
        let sum = record.iter().fold(0u8, |sum, byte| sum.wrapping_add(*byte));
        record.push(sum.wrapping_neg());
        format!(":{}\n", record.iter().map(|byte| format!("{byte:02X}")).collect::<String>())
    };
    let mut data = Vec::with_capacity(size);
    let mut line = 0u32;
    while data.len() + 44 + end.len() <= size {
        data.extend_from_slice(record(line, 16).as_bytes());
        line += 1;
    }
    if line == 0 {
        data.extend_from_slice(record(0, 1).as_bytes());
    }
    data.extend_from_slice(end);
    // White space after the end record brings the file to the size asked for.
    data.resize(size, b'\n');
    data
}

impl Rig {
    fn wait_session(&self, session: u32) {
        wait_for(&format!("session {session}"), Duration::from_secs(5), || self.service.active_session() == Some(session));
    }

    fn file(&self, name: &str, data: &[u8]) -> PathBuf {
        let path = self.folder.join(name);
        std::fs::write(&path, data).unwrap();
        path
    }

    fn firmware(&self) -> Vec<Value> {
        self.events.lock().unwrap().iter().filter(|(name, _)| name == "polyend.firmware").map(|(_, payload)| payload.clone()).collect()
    }

    fn states(&self) -> Vec<String> {
        let mut states: Vec<String> = self.firmware().iter().map(|event| event["state"].as_str().unwrap().to_string()).collect();
        states.dedup();
        states
    }

    /// Waits for a `polyend.firmware` event in one of the end states and returns it.
    fn wait_end(&self, timeout: Duration) -> Value {
        let mut found = None;
        wait_for("the end of the transfer", timeout, || {
            found = self.firmware().into_iter().find(|event| ["done", "error", "cancelled"].contains(&event["state"].as_str().unwrap()));
            found.is_some()
        });
        found.unwrap()
    }

    fn clear_events(&self) {
        self.events.lock().unwrap().clear();
    }
}

#[test]
fn store_sends_the_file_in_acknowledged_chunks_and_reports_done() {
    let rig = rig(|_| {});
    let data = hex_file(10 * FILE_CHUNK + 300);
    let path = rig.file("PolyendTracker_STC_0.1.1.ptf", &data);
    let started = rig.service.firmware_update(&path, FirmwareAction::Store).unwrap();
    assert_eq!(json!(started), json!({"started": true, "name": "PolyendTracker_STC_0.1.1.ptf", "size": data.len(), "path": path.display().to_string()}));
    let end = rig.wait_end(Duration::from_secs(5));
    assert_eq!(end["state"], "done", "{end}");
    assert_eq!(rig.states(), ["sending", "verifying", "stored", "done"]);
    assert_eq!((end["sent"].clone(), end["total"].clone(), end["percent"].clone(), end["flash"].clone()), (json!(data.len()), json!(data.len()), json!(100), json!(false)));
    // The file arrived as it is, in order, in chunks of fileChunk.
    assert_eq!(rig.device.card().get("PolyendTracker_STC_0.1.1.ptf"), Some(&data));
    let chunks = rig.device.file_chunks();
    assert_eq!(chunks.len(), 11);
    for (index, (offset, length)) in chunks.iter().enumerate() {
        assert_eq!(*offset as usize, index * FILE_CHUNK);
        assert_eq!(*length, if index == 10 { 300 } else { FILE_CHUNK });
    }
    // FILE_BEGIN {kind, size, crc32, name}; FILE_END {STORE}.
    let begin = &rig.device.frames_of(msg::FILE_BEGIN)[0].payload;
    assert_eq!(begin[0], file_kind::FIRMWARE);
    assert_eq!(u32::from_le_bytes(begin[1..5].try_into().unwrap()) as usize, data.len());
    assert_eq!(u32::from_le_bytes(begin[5..9].try_into().unwrap()), crc32(&data));
    assert_eq!(&begin[9..], b"\x1cPolyendTracker_STC_0.1.1.ptf");
    assert_eq!(rig.device.frames_of(msg::FILE_END)[0].payload, vec![file_action::STORE]);
    assert_eq!(rig.device.flashes(), 0);
    // FILE_STATUS was consumed, not passed on to the page.
    let frames: Vec<Value> = rig.events.lock().unwrap().iter().filter(|(name, _)| name == "polyend.frames").map(|(_, payload)| payload.clone()).collect();
    assert!(frames.iter().all(|event| event["frames"].as_array().unwrap().iter().all(|frame| !frame.as_str().unwrap().starts_with("74"))), "{frames:?}");
    // The session went on.
    std::thread::sleep(Duration::from_millis(50));
    assert_eq!(rig.service.active_session(), Some(1));
    assert!(rig.device.receive_errors().is_empty());
}

/// An image is checked record by record before it is offered to the device: a cut-off file, an
/// edited byte or text that only starts and ends like Intel HEX is not sent.
#[test]
fn a_damaged_image_is_refused_before_anything_is_sent() {
    use st_polyend::firmware::check_hex;
    let good = hex_file(2000);
    assert_eq!(check_hex(&good), Ok(()));
    // Windows line ends and lower-case digits are still Intel HEX.
    let crlf: Vec<u8> = String::from_utf8(good.clone()).unwrap().replace('\n', "\r\n").to_lowercase().into_bytes();
    assert_eq!(check_hex(&crlf), Ok(()));
    let text = String::from_utf8(good.clone()).unwrap();
    let lines: Vec<&str> = text.lines().filter(|line| !line.is_empty()).collect();
    let rebuilt = |change: &dyn Fn(&mut Vec<String>)| {
        let mut lines: Vec<String> = lines.iter().map(|line| line.to_string()).collect();
        change(&mut lines);
        lines.join("\n").into_bytes()
    };
    let cases: Vec<(&str, Vec<u8>, &str)> = vec![
        ("one data digit changed", rebuilt(&|lines| {
            let other = if &lines[3][9..10] == "0" { "1" } else { "0" };
            lines[3].replace_range(9..10, other)
        }), "line 4 has a wrong checksum"),
        ("a record cut short", rebuilt(&|lines| lines[5].truncate(20)), "line 6"),
        ("a record with an odd number of digits", rebuilt(&|lines| lines[2].push('0')), "line 3 is not a whole record"),
        ("a line that is not a record", rebuilt(&|lines| lines.insert(1, "hello".to_string())), "line 2 does not start with ':'"),
        ("a letter that is no hex digit", rebuilt(&|lines| lines[1].replace_range(9..10, "G")), "line 2 has a character that is not a hex digit"),
        ("data after the end record", rebuilt(&|lines| {
            let data = lines[0].clone();
            lines.push(data);
            lines.push(":00000001FF".to_string());
        }), "follows the end-of-file record"),
        ("an unknown record type", rebuilt(&|lines| lines[1] = ":00000009F7".to_string()), "unknown record type 09"),
        ("only the end record", b":00000001FF\n".to_vec(), "holds no data"),
        ("what the old check accepted: a colon, anything, the end record", b":this is not firmware\n:00000001FF\n".to_vec(), "line 1"),
    ];
    let rig = rig(|_| {});
    for (what, data, problem) in cases {
        let found = check_hex(&data).unwrap_err();
        assert!(found.contains(problem), "{what}: {found}");
        let path = rig.file("PolyendTracker_STC_0.1.1.ptf", &data);
        let refused = rig.service.firmware_update(&path, FirmwareAction::Flash).unwrap_err().0;
        assert!(refused.contains("is damaged and was not sent") || refused.contains("is not a Polyend Tracker firmware image"), "{what}: {refused}");
    }
    // A file cut off in the middle (a download that stopped) has no end record.
    assert!(check_hex(&good[..1000]).unwrap_err().contains("line"));
    let whole_lines = lines[..10].join("\n");
    assert!(check_hex(whole_lines.as_bytes()).unwrap_err().contains("cut short"));
    // Nothing reached the device.
    assert!(rig.device.frames_of(msg::FILE_BEGIN).is_empty());
    assert_eq!(rig.device.flashes(), 0);
}

#[test]
fn flash_waits_for_the_device_to_come_back_and_reports_its_new_firmware() {
    let rig = rig(|_| {});
    let new = DeviceInfo { fw_version: "0.1.2".into(), build_id: "b77".into(), ..default_info() };
    // The device stays away until the test has looked at the host: no timer to race.
    rig.device.set_file_behaviour(FileBehaviour { new_firmware: Some(new), manual_return: true, ..FileBehaviour::default() });
    let data = hex_file(5000);
    let path = rig.file("PolyendTracker_STC_0.1.2.ptf", &data);
    rig.service.firmware_update_command(FirmwareUpdate { path: Some(path.display().to_string()), flash: None }).unwrap();
    // While the device is away: "updating", no error.
    wait_for("the update state", Duration::from_secs(5), || rig.service.status_now().state.as_deref() == Some("updating") && !rig.service.status_now().connected);
    assert_eq!(rig.service.status_now().error, None);
    // Some time later it is still away, and that is still not an error.
    std::thread::sleep(Duration::from_millis(60));
    let away = rig.service.status_now();
    assert!(away.error.is_none() && away.state.as_deref() == Some("updating") && !away.connected, "{away:?}");
    rig.device.release_return();
    let end = rig.wait_end(Duration::from_secs(5));
    assert_eq!(end["state"], "done", "{end}");
    assert_eq!(end["device"], json!({"fwVersion": "0.1.2", "buildId": "b77"}));
    assert_eq!(rig.states(), ["sending", "verifying", "stored", "flashing", "done"]);
    assert_eq!(rig.device.frames_of(msg::FILE_END)[0].payload, vec![file_action::FLASH]);
    assert_eq!(rig.device.flashes(), 1);
    rig.wait_session(2);
    let back = rig.service.status_now();
    assert_eq!((back.state.clone(), back.error.clone(), back.device.unwrap().fw_version), (None, None, "0.1.2".to_string()));
    // No status event said anything was wrong.
    let statuses: Vec<Value> = rig.events.lock().unwrap().iter().filter(|(name, _)| name == "polyend.status").map(|(_, payload)| payload.clone()).collect();
    assert!(statuses.iter().all(|status| status["error"].is_null()), "{statuses:?}");
    assert!(statuses.iter().any(|status| status["state"] == "updating" && status["connected"] == false));
    assert!(statuses.last().unwrap().get("state").is_none());
}

#[test]
fn the_window_is_never_exceeded_and_chunks_follow_the_acknowledgements() {
    let rig = rig(|options| options.firmware.progress = Duration::from_secs(5));
    rig.device.set_file_behaviour(FileBehaviour { manual_acks: true, ..FileBehaviour::default() });
    let data = hex_file(20 * FILE_CHUNK);
    let path = rig.file("PolyendTracker_STC_0.1.1.ptf", &data);
    rig.service.firmware_update(&path, FirmwareAction::Store).unwrap();
    wait_for("a full window", Duration::from_secs(5), || rig.device.file_chunks().len() == FILE_WINDOW);
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(rig.device.file_chunks().len(), FILE_WINDOW, "nothing more without acknowledgements");
    rig.device.release_acks(3);
    wait_for("three more chunks", Duration::from_secs(5), || rig.device.file_chunks().len() == FILE_WINDOW + 3);
    std::thread::sleep(Duration::from_millis(50));
    assert_eq!(rig.device.file_chunks().len(), FILE_WINDOW + 3);
    while rig.device.file_chunks().len() < 20 || rig.device.unacked() > 0 {
        rig.device.release_acks(1);
        std::thread::sleep(Duration::from_millis(3));
    }
    assert_eq!(rig.wait_end(Duration::from_secs(5))["state"], "done");
    assert!(rig.device.most_unacked() <= FILE_WINDOW, "at most {FILE_WINDOW} in flight: {}", rig.device.most_unacked());
    assert_eq!(rig.device.card().get("PolyendTracker_STC_0.1.1.ptf"), Some(&data));
}

#[test]
fn device_errors_have_readable_messages() {
    let rig = rig(|_| {});
    let path = rig.file("PolyendTracker_STC_0.1.1.ptf", &hex_file(3000));
    let cases: Vec<(FileBehaviour, &str)> = vec![
        (FileBehaviour { card: false, ..FileBehaviour::default() }, "No SD card in the Tracker. Insert the card and try again."),
        (FileBehaviour { write_fails: true, ..FileBehaviour::default() }, "The Tracker's card is full or could not be written."),
        (FileBehaviour { corrupt: true, ..FileBehaviour::default() }, "The file arrived damaged (checksum). Try again."),
        (FileBehaviour { busy: true, ..FileBehaviour::default() }, "A transfer is already running on the Tracker."),
        (FileBehaviour { card: false, errors_as_error_message: true, ..FileBehaviour::default() }, "No SD card in the Tracker. Insert the card and try again."),
        (FileBehaviour { write_fails: true, errors_as_error_message: true, ..FileBehaviour::default() }, "The Tracker's card is full or could not be written."),
        (FileBehaviour { supported: false, ..FileBehaviour::default() }, NOT_SUPPORTED),
    ];
    for (behaviour, text) in cases {
        rig.clear_events();
        rig.device.set_file_behaviour(behaviour.clone());
        rig.service.firmware_update(&path, FirmwareAction::Flash).unwrap();
        let end = rig.wait_end(Duration::from_secs(5));
        assert_eq!((end["state"].as_str(), end["error"].as_str()), (Some("error"), Some(text)), "{behaviour:?}");
        assert!(rig.device.card().is_empty(), "nothing stored");
    }
    assert_eq!(rig.service.active_session(), Some(1), "the session survived every error");
    // A silent device (no READY): FILE_ABORT and the hint that the firmware may be too old.
    rig.clear_events();
    rig.device.set_file_behaviour(FileBehaviour { silent: true, ..FileBehaviour::default() });
    rig.service.firmware_update(&path, FirmwareAction::Flash).unwrap();
    let end = rig.wait_end(Duration::from_secs(5));
    assert!(end["error"].as_str().unwrap().starts_with("The Tracker did not answer the transfer request"), "{end}");
    assert_eq!(rig.device.file_aborts(), 1);
    // No STORED: an error after the stored timeout.
    rig.clear_events();
    rig.device.set_file_behaviour(FileBehaviour { never_stored: true, ..FileBehaviour::default() });
    rig.service.firmware_update(&path, FirmwareAction::Store).unwrap();
    assert!(rig.wait_end(Duration::from_secs(5))["error"].as_str().unwrap().starts_with("The Tracker did not confirm the stored file"));
}

#[test]
fn files_are_checked_before_anything_is_sent() {
    let rig = rig(|_| {});
    let refuse = |path: &Path| rig.service.firmware_update(path, FirmwareAction::Flash).unwrap_err().0;
    assert!(refuse(&rig.folder.join("PolyendTracker_STC_9.ptf")).contains("does not exist"));
    assert!(refuse(&rig.file("firmware.ptf", &hex_file(100))).contains("starts with PolyendTrac, ends with .ptf and has at most 31 characters"));
    assert!(refuse(&rig.file("PolyendTracker_STC_0.1.1-with-a-long-name.ptf", &hex_file(100))).contains("at most 31 characters"));
    assert!(refuse(&rig.file("PolyendTracker_STC_0.1.1.hex", &hex_file(100))).contains("ends with .ptf"));
    assert!(refuse(&rig.file("PolyendTracker_STC_bin.ptf", b"\x7fELF\x01\x02:00000001FF")).contains("is not a Polyend Tracker firmware image"));
    assert!(refuse(&rig.file("PolyendTracker_STC_trunc.ptf", b":10000000AABB\n")).contains("is not a Polyend Tracker firmware image"));
    assert!(refuse(&rig.file("PolyendTracker_STC_empty.ptf", b"")).contains("is empty"));
    assert!(refuse(&rig.file("PolyendTracker_STC_big.ptf", &hex_file(FILE_MAX_SIZE + 1))).contains(&format!("{} bytes; the Tracker takes at most {FILE_MAX_SIZE}", FILE_MAX_SIZE + 1)));
    assert!(refuse(&rig.folder).contains("is a folder"));
    // Exactly the maximum is fine (it is refused only for want of time here: abort at once).
    rig.service.firmware_update(&rig.file("PolyendTracker_STC_max.ptf", &hex_file(FILE_MAX_SIZE)), FirmwareAction::Store).unwrap();
    // One at a time.
    assert_eq!(refuse(&rig.file("PolyendTracker_STC_1.ptf", &hex_file(100))), "A firmware transfer to the Tracker is already running.");
    rig.service.firmware_abort(serde::de::IgnoredAny).unwrap();
    rig.wait_end(Duration::from_secs(5));
    // No session.
    rig.service.disconnect(serde::de::IgnoredAny).unwrap();
    assert!(refuse(&rig.file("PolyendTracker_STC_2.ptf", &hex_file(100))).starts_with("No Polyend Tracker is connected."));
    assert_eq!(rig.service.firmware_abort(serde::de::IgnoredAny).unwrap_err().0, "No firmware transfer is running.");
    // Nothing of the refused files reached the device.
    assert!(rig.device.frames_of(msg::FILE_BEGIN).iter().all(|frame| frame.payload.ends_with(b"PolyendTracker_STC_max.ptf")));
}

#[test]
fn a_device_that_stops_acknowledging_gets_file_abort() {
    let rig = rig(|_| {});
    rig.device.set_file_behaviour(FileBehaviour { manual_acks: true, ..FileBehaviour::default() });
    let path = rig.file("PolyendTracker_STC_0.1.1.ptf", &hex_file(30 * FILE_CHUNK));
    rig.service.firmware_update(&path, FirmwareAction::Flash).unwrap();
    wait_for("a full window", Duration::from_secs(5), || rig.device.file_chunks().len() == FILE_WINDOW);
    rig.device.release_acks(2);
    let end = rig.wait_end(Duration::from_secs(5));
    assert_eq!(end["state"], "error");
    assert_eq!(end["error"], format!("The Tracker stopped confirming the file after {} of {} bytes (nothing for 0.3 s). The transfer was aborted.", 2 * FILE_CHUNK, 30 * FILE_CHUNK));
    assert_eq!(end["sent"], 2 * FILE_CHUNK);
    wait_for("FILE_ABORT", Duration::from_secs(5), || rig.device.file_aborts() == 1);
    assert_eq!(rig.service.active_session(), Some(1));
}

#[test]
fn abort_drops_the_transfer_and_cancels_the_countdown() {
    let rig = rig(|options| options.firmware.progress = Duration::from_secs(5));
    rig.device.set_file_behaviour(FileBehaviour { manual_acks: true, ..FileBehaviour::default() });
    let path = rig.file("PolyendTracker_STC_0.1.1.ptf", &hex_file(30 * FILE_CHUNK));
    rig.service.firmware_update(&path, FirmwareAction::Flash).unwrap();
    wait_for("a full window", Duration::from_secs(5), || rig.device.file_chunks().len() == FILE_WINDOW);
    assert_eq!(rig.service.firmware_abort(serde::de::IgnoredAny).unwrap(), json!({"aborted": true, "name": "PolyendTracker_STC_0.1.1.ptf"}));
    let end = rig.wait_end(Duration::from_secs(5));
    assert_eq!((end["state"].clone(), end["reason"].clone()), (json!("cancelled"), json!("The transfer was cancelled.")));
    wait_for("FILE_ABORT", Duration::from_secs(5), || rig.device.file_aborts() == 1);
    assert!(rig.device.incoming_bytes().is_none(), "the device dropped it");

    // During the device's countdown: FILE_ABORT cancels it; the file stays on the card.
    rig.clear_events();
    rig.device.set_file_behaviour(FileBehaviour { countdown: Duration::from_millis(400), ..FileBehaviour::default() });
    let small = rig.file("PolyendTracker_STC_0.1.2.ptf", &hex_file(2000));
    rig.service.firmware_update(&small, FirmwareAction::Flash).unwrap();
    wait_for("stored", Duration::from_secs(5), || rig.states().contains(&"stored".to_string()));
    rig.service.firmware_abort(serde::de::IgnoredAny).unwrap();
    let end = rig.wait_end(Duration::from_secs(5));
    assert_eq!(end["state"], "cancelled");
    assert!(end["reason"].as_str().unwrap().contains("stays on the Tracker's card"));
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(rig.device.flashes(), 0);
    assert!(rig.device.card().contains_key("PolyendTracker_STC_0.1.2.ptf"));

    // Cancelled on the device (a key during the countdown).
    rig.clear_events();
    rig.device.set_file_behaviour(FileBehaviour { cancel_countdown: true, ..FileBehaviour::default() });
    rig.service.firmware_update(&small, FirmwareAction::Flash).unwrap();
    let end = rig.wait_end(Duration::from_secs(5));
    assert_eq!((end["state"].clone(), end["reason"].clone()), (json!("cancelled"), json!("The update was cancelled on the Tracker; the file stays on its card.")));
    assert_eq!(rig.service.status_now().state, None);
    assert_eq!(rig.service.active_session(), Some(1));
}

#[test]
fn a_flash_that_does_not_start_in_time_is_called_off_with_file_abort() {
    // Firmware 0.1.1 keeps a FILE_END FLASH that arrives before the host's first burst is complete without
    // starting the countdown, and starts it once the burst is in, long after the host gave up. The host's
    // FILE_ABORT at its time-out drops that request (and a countdown that started late), so nothing flashes.
    let rig = rig(|_| {});
    rig.device.set_file_behaviour(FileBehaviour { countdown: Duration::from_millis(1500), ..FileBehaviour::default() });
    let path = rig.file("PolyendTracker_STC_0.1.3.ptf", &hex_file(2000));
    rig.service.firmware_update(&path, FirmwareAction::Flash).unwrap();
    let end = rig.wait_end(Duration::from_secs(5));
    assert_eq!(end["state"], "error");
    assert!(end["error"].as_str().unwrap().contains("did not start its update within 0.5 s"), "{end}");
    wait_for("FILE_ABORT", Duration::from_secs(5), || rig.device.file_aborts() == 1);
    std::thread::sleep(Duration::from_millis(1500));
    assert_eq!(rig.device.flashes(), 0, "the device must not flash after the host gave up");
    assert!(rig.device.card().contains_key("PolyendTracker_STC_0.1.3.ptf"));
    assert_eq!(rig.service.active_session(), Some(1));
    assert_eq!(rig.service.status_now().state, None);
}

#[test]
fn a_lost_connection_ends_the_transfer_with_an_error() {
    let rig = rig(|options| options.firmware.progress = Duration::from_secs(5));
    rig.device.set_file_behaviour(FileBehaviour { manual_acks: true, ..FileBehaviour::default() });
    let path = rig.file("PolyendTracker_STC_0.1.1.ptf", &hex_file(30 * FILE_CHUNK));
    rig.service.firmware_update(&path, FirmwareAction::Flash).unwrap();
    wait_for("a full window", Duration::from_secs(5), || rig.device.file_chunks().len() == FILE_WINDOW);
    rig.device.unplug();
    let end = rig.wait_end(Duration::from_secs(5));
    assert_eq!(end["state"], "error");
    assert!(end["error"].as_str().unwrap().starts_with("The connection to the Tracker ended during the transfer"), "{end}");
    // An ordinary loss: an error in the status, no update state.
    wait_for("the error", Duration::from_secs(5), || rig.service.status_now().error.is_some());
    assert_eq!(rig.service.status_now().state, None);
    rig.device.plug();
    rig.wait_session(2);
    // A new session on the same port (RESYNC) during a transfer ends it too.
    rig.clear_events();
    rig.service.firmware_update(&path, FirmwareAction::Flash).unwrap();
    wait_for("a full window", Duration::from_secs(5), || rig.device.file_chunks().len() == FILE_WINDOW);
    rig.device.send(&[msg::RESYNC]);
    assert!(rig.wait_end(Duration::from_secs(5))["error"].as_str().unwrap().contains("ended during the transfer"));
    rig.wait_session(3);
}

#[test]
fn ordinary_traffic_continues_during_a_transfer() {
    let rig = rig(|options| options.firmware.progress = Duration::from_secs(5));
    rig.device.set_file_behaviour(FileBehaviour { manual_acks: true, ..FileBehaviour::default() });
    let data = hex_file(200 * FILE_CHUNK);
    let path = rig.file("PolyendTracker_STC_0.1.1.ptf", &data);
    rig.service.firmware_update(&path, FirmwareAction::Store).unwrap();
    wait_for("the transfer to run", Duration::from_secs(5), || rig.device.file_chunks().len() >= 4);
    let mut sent = 0u16;
    while rig.firmware().iter().all(|event| event["state"] != "done") && sent < 5000 {
        assert_eq!(rig.service.send(vec![vec![16, (sent & 0xFF) as u8, (sent >> 8) as u8]]), Ok(1));
        sent += 1;
        rig.device.release_acks(1);
        std::thread::sleep(Duration::from_micros(300));
    }
    assert_eq!(rig.wait_end(Duration::from_secs(10))["state"], "done");
    assert!(rig.device.wait_until(Duration::from_secs(5), |frames| frames.iter().filter(|frame| frame.msg_id == 16).count() == sent as usize));
    let frames = rig.device.frames();
    let page: Vec<u16> = frames.iter().filter(|frame| frame.msg_id == 16).map(|frame| u16::from_le_bytes([frame.payload[0], frame.payload[1]])).collect();
    assert_eq!(page, (0..sent).collect::<Vec<u16>>(), "in order, none lost");
    // The page's frames went out between chunks, not after the file.
    let first_data = frames.iter().position(|frame| frame.msg_id == msg::FILE_DATA).unwrap();
    let last_data = frames.iter().rposition(|frame| frame.msg_id == msg::FILE_DATA).unwrap();
    assert!(frames[first_data..last_data].iter().any(|frame| frame.msg_id == 16), "interleaved");
    let hello = frames.iter().rposition(|frame| frame.msg_id == msg::HELLO).unwrap();
    for (index, frame) in frames[hello..].iter().enumerate() {
        assert_eq!(frame.seq, index as u8, "consecutive seq");
    }
    assert!(rig.device.receive_errors().is_empty());
    assert_eq!(rig.device.card().get("PolyendTracker_STC_0.1.1.ptf"), Some(&data));
    // Progress events are throttled (about 10 a second) and grow.
    let sending: Vec<u64> = rig.firmware().iter().filter(|event| event["state"] == "sending").map(|event| event["sent"].as_u64().unwrap()).collect();
    assert!(sending.windows(2).all(|pair| pair[0] <= pair[1]));
    assert!(sending.len() < 200, "{} sending events for 200 chunks", sending.len());
}

#[test]
fn a_900_kb_file() {
    let rig = rig(|_| {});
    let data = hex_file(900 * 1024);
    let path = rig.file("PolyendTracker_STC_1.0.0.ptf", &data);
    let started = Instant::now();
    rig.service.firmware_update(&path, FirmwareAction::Store).unwrap();
    assert_eq!(rig.wait_end(Duration::from_secs(30))["state"], "done");
    assert_eq!(rig.device.card().get("PolyendTracker_STC_1.0.0.ptf").map(Vec::len), Some(data.len()));
    assert!(rig.device.card()["PolyendTracker_STC_1.0.0.ptf"] == data);
    assert_eq!(rig.device.file_chunks().len(), 900);
    eprintln!("900 KB through the fake device in {:?}", started.elapsed());
}

#[test]
fn a_folder_or_the_setting_gives_the_newest_controller_firmware() {
    let rig = rig(|_| {});
    let folder = rig.folder.join("Downloads");
    std::fs::create_dir_all(&folder).unwrap();
    for name in ["PolyendTracker_STC_0.1.9.ptf", "PolyendTracker_STC_0.1.10.ptf", "PolyendTrack_1.9.0.ptf", "PolyendTracker_STC_0.2.0.txt"] {
        std::fs::write(folder.join(name), hex_file(500)).unwrap();
    }
    let started = rig.service.firmware_update_command(FirmwareUpdate { path: Some(folder.display().to_string()), flash: Some(false) }).unwrap();
    assert_eq!(started.name, "PolyendTracker_STC_0.1.10.ptf");
    rig.wait_end(Duration::from_secs(5));
    // No path: the setting.
    assert!(rig.service.firmware_update_command(FirmwareUpdate::default()).unwrap_err().0.starts_with("Give the path of a firmware file"));
    rig.service.configure(Configure { firmware_dir: Some(Some(folder.display().to_string())), ..Configure::default() }).unwrap();
    assert_eq!(rig.service.settings().firmware_dir, Some(folder.display().to_string()));
    assert_eq!(rig.service.active_session(), Some(1), "the folder setting does not reconnect");
    rig.clear_events();
    std::fs::write(folder.join("PolyendTracker_STC_0.1.11.ptf"), hex_file(500)).unwrap();
    assert_eq!(rig.service.firmware_update_command(FirmwareUpdate { path: None, flash: Some(false) }).unwrap().name, "PolyendTracker_STC_0.1.11.ptf");
    assert_eq!(rig.wait_end(Duration::from_secs(5))["state"], "done");
    // An empty folder.
    let empty = rig.folder.join("Empty");
    std::fs::create_dir_all(&empty).unwrap();
    assert!(rig.service.firmware_update_command(FirmwareUpdate { path: Some(empty.display().to_string()), flash: None }).unwrap_err().0.starts_with("There is no PolyendTracker_STC_*.ptf file in"));
    // Unknown fields are refused.
    assert!(serde_json::from_value::<FirmwareUpdate>(json!({"path": "/x", "flahs": true})).is_err());
}

#[test]
fn a_device_that_does_not_come_back_is_reported() {
    let rig = rig(|options| options.update_timeout = Duration::from_millis(400));
    rig.device.set_file_behaviour(FileBehaviour { comes_back: false, ..FileBehaviour::default() });
    let path = rig.file("PolyendTracker_STC_0.1.1.ptf", &hex_file(2000));
    rig.service.firmware_update(&path, FirmwareAction::Flash).unwrap();
    let end = rig.wait_end(Duration::from_secs(5));
    assert_eq!(end["state"], "error", "{end}");
    assert!(end["error"].as_str().unwrap().starts_with("The Tracker did not come back within"));
    assert!(rig.states().contains(&"flashing".to_string()));
    wait_for("the state to clear and the absence to be an error again", Duration::from_secs(5), || {
        let status = rig.service.status_now();
        status.state.is_none() && status.error.is_some()
    });
}

fn device_of(fw_version: &str) -> DeviceInfo {
    DeviceInfo { fw_version: fw_version.into(), ..default_info() }
}

/// A folder with the images of all three Trackers: each device gets its own, the newest by the
/// leading x.y.z.
#[test]
fn the_image_is_chosen_by_the_devices_firmware_version() {
    for (fw_version, usb, prefix) in [
        ("0.1.8", Some(Model::Original), "PolyendTracker_STC_"),
        ("0.1.8-plus", Some(Model::Plus), "TrackerPlus_STC_"),
        ("0.1.8-mini", Some(Model::Mini), "TrackerMini_STC_"),
        // USB ids of the Tracker+ but Mini firmware: the firmware's suffix chooses.
        ("0.1.8-mini", Some(Model::Plus), "TrackerMini_STC_"),
        // An explicit or unidentified port: no USB model at all.
        ("0.1.10-plus", None, "TrackerPlus_STC_"),
    ] {
        let rig = rig_of(device_of(fw_version), usb, |_| {});
        for prefix in ["PolyendTracker_STC_", "TrackerPlus_STC_", "TrackerMini_STC_"] {
            for version in ["0.1.8", "0.1.9", "0.1.10"] {
                rig.file(&format!("{prefix}{version}.ptf"), &hex_file(600));
            }
        }
        let started = rig.service.firmware_update_command(FirmwareUpdate { path: Some(rig.folder.display().to_string()), flash: Some(false) }).unwrap();
        assert_eq!(started.name, format!("{prefix}0.1.10.ptf"), "{fw_version} {usb:?}");
        assert_eq!(rig.wait_end(Duration::from_secs(5))["state"], "done");
        assert!(rig.device.card().contains_key(&started.name));
    }
}

#[test]
fn an_image_for_another_tracker_is_refused_before_anything_is_sent() {
    let refuse = |rig: &Rig, name: &str| rig.service.firmware_update(&rig.file(name, &hex_file(600)), FirmwareAction::Flash).unwrap_err().0;
    let original = rig_of(device_of("0.1.8"), Some(Model::Original), |_| {});
    assert_eq!(
        refuse(&original, "TrackerMini_STC_0.1.8.ptf"),
        "This image is for the Tracker Mini; the connected device is an original Tracker. (TrackerMini_STC_0.1.8.ptf was not sent.)"
    );
    assert!(refuse(&original, "TrackerPlus_STC_0.1.8.ptf").starts_with("This image is for the Tracker+; the connected device is an original Tracker."));
    let mini = rig_of(device_of("0.1.8-mini"), Some(Model::Mini), |_| {});
    assert!(refuse(&mini, "PolyendTracker_STC_0.1.8.ptf").starts_with("This image is for the original Tracker; the connected device is a Tracker Mini."));
    assert!(refuse(&mini, "TrackerPlus_STC_0.1.8.ptf").starts_with("This image is for the Tracker+; the connected device is a Tracker Mini."));
    assert!(refuse(&mini, "firmware.ptf").contains("starts with TrackerMini, ends with .ptf"));
    // The USB ids say Tracker+, the firmware says Mini: the Mini's image goes, the Tracker+'s does not.
    let mixed = rig_of(device_of("0.1.8-mini"), Some(Model::Plus), |_| {});
    assert!(refuse(&mixed, "TrackerPlus_STC_0.1.8.ptf").starts_with("This image is for the Tracker+; the connected device is a Tracker Mini."));
    // A folder with only another Tracker's images.
    let plus = rig_of(device_of("0.1.8-plus"), Some(Model::Plus), |_| {});
    plus.file("PolyendTracker_STC_0.1.9.ptf", &hex_file(600));
    let error = plus.service.firmware_update_command(FirmwareUpdate { path: Some(plus.folder.display().to_string()), flash: None }).unwrap_err().0;
    assert!(error.starts_with("There is no TrackerPlus_STC_*.ptf file in") && error.ends_with("(It has firmware for the Original Tracker; the connected device is a Tracker+.)"), "{error}");
    for rig in [&original, &mini, &mixed, &plus] {
        assert!(rig.device.frames_of(msg::FILE_BEGIN).is_empty(), "nothing was sent");
        assert!(rig.firmware().is_empty());
    }
    // Its own image is taken (a stock-named one too).
    mini.service.firmware_update(&mini.file("TrackerMini_STC_0.1.9.ptf", &hex_file(600)), FirmwareAction::Store).unwrap();
    assert_eq!(mini.wait_end(Duration::from_secs(5))["state"], "done");
}

/// A firmware version whose suffix the host does not know: the session runs, no file is sent.
#[test]
fn a_device_of_an_unknown_model_gets_no_firmware() {
    let rig = rig_of(device_of("0.1.8-pro"), Some(Model::Plus), |_| {});
    for name in ["PolyendTracker_STC_0.1.9.ptf", "TrackerPlus_STC_0.1.9.ptf", "TrackerMini_STC_0.1.9.ptf"] {
        let error = rig.service.firmware_update(&rig.file(name, &hex_file(600)), FirmwareAction::Store).unwrap_err().0;
        assert!(error.starts_with("The connected Tracker reports firmware version \"0.1.8-pro\", which this SuperTracker cannot tell the model from"), "{error}");
    }
    let error = rig.service.firmware_update_command(FirmwareUpdate { path: Some(rig.folder.display().to_string()), flash: None }).unwrap_err().0;
    assert!(error.contains("no firmware is sent to it over USB"), "{error}");
    assert!(rig.device.frames_of(msg::FILE_BEGIN).is_empty());
}

/// The Mini has no Config key: its texts say Shift + Menu.
#[test]
fn the_minis_texts_name_its_own_keys() {
    let rig = rig_of(device_of("0.1.8-mini"), Some(Model::Mini), |_| {});
    rig.device.set_file_behaviour(FileBehaviour { countdown: Duration::from_secs(60), ..FileBehaviour::default() });
    rig.service.firmware_update(&rig.file("TrackerMini_STC_0.1.9.ptf", &hex_file(600)), FirmwareAction::Flash).unwrap();
    let end = rig.wait_end(Duration::from_secs(5));
    assert_eq!(end["state"], "error", "{end}");
    assert!(end["error"].as_str().unwrap().ends_with("Start it on the Tracker: Shift + Menu, Firmware update."), "{end}");
}
