//! The project import against a fake device with a scripted card: the list of projects, opening,
//! items read by slices that come out of order, twice, late or as `READ_ERROR`, the samples as WAV
//! files, cancelling, a device without the capability, and the session ending in the middle.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::de::IgnoredAny;
use serde_json::{json, Value};
use st_polyend::fake::{default_info, import_info, FakeDevice, FakeTransport, ImportCard};
use st_polyend::framing::from_hex;
use st_polyend::ids::{import_error, import_kind, import_state, msg};
use st_polyend::import::ProjectStatus;
use st_polyend::{PolyendOptions, PolyendService, PolyendSettings, TransportState};

type Events = Arc<Mutex<Vec<(String, Value)>>>;

struct Rig {
    service: Arc<PolyendService>,
    events: Events,
    folder: PathBuf,
}

impl Rig {
    fn events_named(&self, name: &str) -> Vec<Value> {
        self.events.lock().unwrap().iter().filter(|(event, _)| event == name).map(|(_, payload)| payload.clone()).collect()
    }

    fn phases(&self) -> Vec<String> {
        let mut phases: Vec<String> = Vec::new();
        for event in self.events_named("polyend.importProgress") {
            let phase = event["phase"].as_str().unwrap().to_string();
            if phases.last() != Some(&phase) {
                phases.push(phase);
            }
        }
        phases
    }

    fn projects(&self) -> Result<Value, String> {
        self.service.projects(IgnoredAny).map_err(|error| error.0)
    }

    fn import(&self, name: &str) -> Result<Value, String> {
        self.service.import_project(name, &self.folder).map_err(|error| error.0)
    }

    fn entries(&self) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(&self.folder).into_iter().flatten().flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        self.service.shutdown();
        let _ = std::fs::remove_dir_all(&self.folder);
    }
}

fn wait_for(what: &str, mut condition: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !condition() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(2));
    }
}

fn rig(device: &FakeDevice, tune: impl FnOnce(&mut PolyendOptions)) -> Rig {
    let transport = FakeTransport::new();
    transport.add("/dev/cu.usbmodem1", device, Some(true));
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
    options.import.list = Duration::from_millis(150);
    options.import.open = Duration::from_millis(300);
    options.import.slice = Duration::from_millis(150);
    options.import.event_interval = Duration::ZERO;
    tune(&mut options);
    let service = PolyendService::new(options);
    service.start();
    static SERIAL: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let folder = std::env::temp_dir().join(format!("st-polyend-import-{}-{}", std::process::id(), SERIAL.fetch_add(1, std::sync::atomic::Ordering::SeqCst)));
    let rig = Rig { service, events, folder };
    wait_for("the session", || rig.service.status_now().connected);
    rig
}

/// A device of firmware 0.2.0 with `card`.
fn device(card: ImportCard) -> FakeDevice {
    let device = FakeDevice::new();
    device.set_hello_ack(Some(import_info()));
    device.set_import_card(card);
    device
}

/// A 16-bit mono WAV file of `frames` frames.
fn wave(frames: usize) -> Vec<u8> {
    let mut bytes = Vec::new();
    bytes.extend_from_slice(b"RIFF");
    bytes.extend_from_slice(&((36 + frames * 2) as u32).to_le_bytes());
    bytes.extend_from_slice(b"WAVEfmt ");
    bytes.extend_from_slice(&16u32.to_le_bytes());
    bytes.extend_from_slice(&[1, 0, 1, 0, 0x44, 0xAC, 0, 0, 0x88, 0x58, 1, 0, 2, 0, 16, 0]);
    bytes.extend_from_slice(b"data");
    bytes.extend_from_slice(&((frames * 2) as u32).to_le_bytes());
    bytes.extend((0..frames * 2).map(|at| (at * 13 % 251) as u8));
    bytes
}

/// Step data: `tracks` x `length` steps, the first of every track a note.
fn pattern(tracks: u8, length: u16) -> Vec<u8> {
    let mut bytes = vec![1, tracks];
    bytes.extend_from_slice(&length.to_le_bytes());
    for track in 0..tracks {
        for row in 0..length {
            bytes.extend_from_slice(&if row == 0 { [60 + track, 0, 1, 50, 0, 0, 0, 0] } else { [255, 255, 0, 0, 0, 0, 0, 0] });
        }
    }
    bytes
}

/// A project: two patterns, three instruments (a sample, one whose audio is not a WAV file, one
/// without audio).
fn card() -> ImportCard {
    let info = json!({
        "format": 1, "device": "Tracker", "name": "my song", "bpm": 130.0, "swing": 50, "rowsPerBeat": 4,
        "tracks": [{"name": "Track 1", "gainDb": 0.0, "mute": false}, {"name": "Track 2"}],
        "song": [1, 2], "patterns": [{"index": 1, "length": 32}, {"index": 2, "length": 200}],
        "instruments": [{"index": 0, "name": "kick", "kind": "sample"}, {"index": 5, "name": "odd/one", "kind": "sample"}, {"index": 7, "name": "midi out", "kind": "midi"}],
        "fx": [{"id": 1, "name": "volume", "label": "Volume", "letter": "V", "min": 0, "max": 100, "unit": "gain", "lo": 0, "hi": 1, "persist": "track"}],
        "notes": {"empty": 255, "off": 254, "cut": 253, "fade": 252}, "notices": [],
        "padding": "x".repeat(3000),
    });
    let sample = wave(2500);
    let mut items = std::collections::HashMap::new();
    items.insert((import_kind::INFO, 0), serde_json::to_vec(&info).unwrap());
    items.insert((import_kind::PATTERN, 1), pattern(2, 32));
    items.insert((import_kind::PATTERN, 2), pattern(2, 200));
    items.insert((import_kind::INSTRUMENT, 0), serde_json::to_vec(&json!({"index": 0, "name": "kick", "kind": "sample", "sample": {"frames": 2500, "rate": 44100, "channels": 1, "bytes": sample.len()}, "play": "oneshot"})).unwrap());
    items.insert((import_kind::INSTRUMENT, 5), serde_json::to_vec(&json!({"index": 5, "name": "odd/one", "kind": "sample", "sample": {"frames": 10, "rate": 44100, "channels": 1, "bytes": 64}})).unwrap());
    items.insert((import_kind::INSTRUMENT, 7), serde_json::to_vec(&json!({"index": 7, "name": "midi out", "kind": "midi", "midi": {"channel": 3}})).unwrap());
    items.insert((import_kind::SAMPLE, 0), sample);
    items.insert((import_kind::SAMPLE, 5), vec![7; 64]);
    ImportCard { projects: vec!["my song".into(), "other".into()], workspace: true, items, ..ImportCard::default() }
}

fn check_imported(rig: &Rig, result: &Value, name: &str) {
    assert_eq!(result["name"], name);
    assert_eq!(result["info"]["name"], "my song");
    assert_eq!(result["info"]["bpm"], 130.0);
    let patterns = result["patterns"].as_array().unwrap();
    assert_eq!(patterns.iter().map(|pattern| (pattern["index"].as_u64().unwrap(), pattern["length"].as_u64().unwrap(), pattern["tracks"].as_array().unwrap().len())).collect::<Vec<_>>(), vec![(1, 32, 2), (2, 200, 2)]);
    assert_eq!(patterns[1]["tracks"][1][0], json!([61, 0, 1, 50, 0, 0]));
    assert_eq!(patterns[1]["tracks"][1][199], Value::Null);
    assert_eq!(patterns[1]["tracks"][1].as_array().unwrap().len(), 200);
    let instruments = result["instruments"].as_array().unwrap();
    assert_eq!(instruments.iter().map(|instrument| instrument["index"].as_u64().unwrap()).collect::<Vec<_>>(), vec![0, 5, 7]);
    assert_eq!(instruments[2]["midi"]["channel"], 3);
    // The sample is a WAV file in a new folder named after the project; what is not a WAV file is missing.
    let folder = PathBuf::from(result["folder"].as_str().unwrap());
    assert_eq!(folder.parent(), Some(rig.folder.as_path()));
    assert!(folder.file_name().unwrap().to_string_lossy().starts_with("my song"));
    let files = result["files"].as_array().unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0]["index"], 0);
    let path = Path::new(files[0]["path"].as_str().unwrap());
    assert_eq!(path, folder.join("00 kick.wav"));
    assert_eq!(std::fs::read(path).unwrap(), wave(2500));
    assert_eq!(files[0]["bytes"], wave(2500).len());
    assert_eq!(result["missing"], json!([5]));
    assert_eq!(result["problems"], json!([]));
}

#[test]
fn the_card_is_listed_part_by_part() {
    let names: Vec<String> = (0..30).map(|number| format!("song {number:02}")).collect();
    let device = device(ImportCard { projects: names.clone(), workspace: true, ..ImportCard::default() });
    let rig = rig(&device, |_| {});
    assert_eq!(rig.projects(), Ok(json!({"supported": true, "card": true, "workspace": true, "projects": names})));
    let requests: Vec<Vec<u8>> = device.frames_of(msg::TP_LIST_REQ).into_iter().map(|frame| frame.payload).collect();
    assert_eq!(requests, vec![vec![0, 0], vec![24, 0]], "24 names a message");
    // The answers are the import's, never the page's.
    for event in rig.events_named("polyend.frames") {
        for frame in event["frames"].as_array().unwrap() {
            let id = from_hex(frame.as_str().unwrap()).unwrap()[0];
            assert!(![msg::TP_LIST, msg::TP_STATUS, msg::TP_DATA].contains(&id), "{frame}");
        }
    }
    // An empty card, no working copy.
    device.change_import_card(|card| {
        card.projects.clear();
        card.workspace = false;
    });
    assert_eq!(rig.projects(), Ok(json!({"supported": true, "card": true, "workspace": false, "projects": []})));
    // No card.
    device.change_import_card(|card| card.card = false);
    assert_eq!(rig.projects(), Ok(json!({"supported": true, "card": false, "workspace": false, "projects": []})));
    assert_eq!(rig.import("song 01").unwrap_err(), "No SD card in the Tracker. Insert the card and try again.");
}

#[test]
fn a_device_without_the_capability_is_not_asked() {
    // Firmware before 0.2.0 (and the Tracker+ and Mini builds): no Caps.PROJECT_IMPORT.
    let device = FakeDevice::new();
    device.set_hello_ack(Some(default_info()));
    device.set_import_card(card());
    let rig = rig(&device, |_| {});
    let text = "Importing a project from the Tracker's card needs controller firmware 0.2.0 or later on an Original Tracker.";
    assert_eq!(rig.projects(), Ok(json!({"supported": false, "card": false, "workspace": false, "projects": [], "message": text})));
    assert_eq!(rig.import("my song").unwrap_err(), text);
    assert_eq!(rig.service.import_cancel(IgnoredAny).unwrap(), json!({"cancelled": false}));
    assert!(device.frames().iter().all(|frame| !(msg::TP_LIST_REQ..=msg::TP_CLOSE).contains(&frame.msg_id)), "nothing of the import was sent");
    assert!(rig.entries().is_empty());

    // No device at all.
    let other = FakeDevice::new();
    other.set_hello_ack(None);
    let transport = FakeTransport::new();
    transport.add("/dev/cu.usbmodem9", &other, Some(true));
    let service = PolyendService::new(PolyendOptions::with(Arc::new(transport), PolyendSettings::default(), Box::new(|_| Ok(())), Box::new(|_, _| {})));
    let expected = "No Polyend Tracker is connected. Connect it with USB and turn on its controller firmware first.";
    assert_eq!(service.projects(IgnoredAny).unwrap_err().0, expected);
    assert_eq!(service.import_project("x", &rig.folder).unwrap_err().0, expected);
}

#[test]
fn a_project_is_read_item_by_item_and_its_samples_are_written() {
    let device = device(card());
    let rig = rig(&device, |_| {});
    let result = rig.import("my song").unwrap();
    check_imported(&rig, &result, "my song");
    assert_eq!(device.import_opens(), vec!["my song".to_string()]);
    assert_eq!(device.import_closes(), 1);
    assert_eq!(device.import_open(), None);
    assert_eq!(rig.phases(), ["open", "info", "patterns", "instruments", "samples", "done"]);
    let samples: Vec<Value> = rig.events_named("polyend.importProgress").into_iter().filter(|event| event["phase"] == "samples").collect();
    let total = (wave(2500).len() + 64) as u64;
    assert!(samples.iter().all(|event| event["total"] == total && event["name"] == "my song"), "{samples:?}");
    assert!(samples.windows(2).all(|pair| pair[0]["done"].as_u64() <= pair[1]["done"].as_u64()));
    assert_eq!(rig.events_named("polyend.importProgress").last().unwrap()["done"], total);
    // Every item from its start, never more than 1024 bytes on.
    let reads = device.import_reads();
    assert!(reads.iter().any(|read| (read.1, read.2, read.3) == (import_kind::SAMPLE, 0, 4096)));
    assert!(reads.iter().all(|read| read.3 % 1024 == 0));
    // Request numbers are never reused.
    let mut numbers: Vec<u16> = reads.iter().map(|read| read.0).collect();
    numbers.dedup();
    assert_eq!(numbers.len(), reads.len());

    // The working copy: an empty name. A second import gets a folder of its own.
    let again = rig.import("").unwrap();
    assert_eq!(device.import_opens(), vec!["my song".to_string(), String::new()]);
    assert_eq!(again["name"], "");
    assert_eq!(rig.entries(), vec!["my song".to_string(), "my song 2".to_string()]);
    assert_eq!(device.import_closes(), 2);
}

#[test]
fn slices_out_of_order_twice_late_or_failed_once_still_make_the_project() {
    let mut scripted = card();
    scripted.swap = true;
    scripted.duplicate = true;
    scripted.read_errors.insert((import_kind::SAMPLE, 0, 2048), 2);
    scripted.read_errors.insert((import_kind::INFO, 0, 0), 1);
    scripted.silent_reads = 2;
    let device = device(scripted);
    let rig = rig(&device, |_| {});
    let result = rig.import("my song").unwrap();
    check_imported(&rig, &result, "my song");
    let reads = device.import_reads();
    assert_eq!(reads.iter().filter(|read| (read.1, read.2, read.3) == (import_kind::SAMPLE, 0, 2048)).count(), 3, "asked again after each READ_ERROR");
    assert!(reads.iter().filter(|read| (read.1, read.2, read.3) == (import_kind::INFO, 0, 0)).count() >= 3, "two silences and a READ_ERROR");

    // A device that gives 100 bytes a slice.
    device.change_import_card(|card| {
        *card = self::card();
        card.chunk = 100;
    });
    let result = rig.import("other").unwrap();
    check_imported(&rig, &result, "other");
}

#[test]
fn a_slice_that_keeps_failing_ends_the_import_and_leaves_nothing_behind() {
    let mut scripted = card();
    // The second instrument's audio is a WAV file here too, so a folder exists when the third item fails.
    scripted.items.insert((import_kind::INSTRUMENT, 7), serde_json::to_vec(&json!({"index": 7, "name": "late", "kind": "sample", "sample": {"bytes": 3000}})).unwrap());
    scripted.items.insert((import_kind::SAMPLE, 7), wave(1478));
    scripted.read_errors.insert((import_kind::SAMPLE, 7, 1024), 99);
    let device = device(scripted);
    let rig = rig(&device, |_| {});
    assert_eq!(rig.import("my song").unwrap_err(), "The Tracker reported a read error for sample 7 (at byte 1024, 4 tries). The import was stopped.");
    assert!(rig.entries().is_empty(), "the samples written so far are removed: {:?}", rig.entries());
    assert_eq!(device.import_closes(), 1, "TP_CLOSE also after a failure");
    let last = rig.events_named("polyend.importProgress").pop().unwrap();
    assert_eq!((last["phase"].as_str(), last["error"].as_str().map(|text| text.starts_with("The Tracker reported a read error"))), (Some("error"), Some(true)));
    // The next import works.
    device.change_import_card(|card| card.read_errors.clear());
    assert_eq!(rig.import("my song").unwrap()["files"].as_array().unwrap().len(), 2);

    // A device that never answers a read.
    device.change_import_card(|card| card.silent_reads = u32::MAX);
    assert_eq!(rig.import("my song").unwrap_err(), "The Tracker did not answer for the project description (at byte 0, 4 tries). The import was stopped.");
}

#[test]
fn a_project_that_does_not_open_says_why() {
    let device = device(card());
    let rig = rig(&device, |_| {});
    assert_eq!(rig.import("nothing").unwrap_err(), "The Tracker did not find that project on its card.");
    device.change_import_card(|card| card.open_error = Some((import_error::UNREADABLE, import_kind::INSTRUMENT as u16)));
    assert_eq!(rig.import("my song").unwrap_err(), "The Tracker could not read the project: its instrument file is missing, damaged or of a version this firmware does not read.");
    device.change_import_card(|card| {
        card.open_error = None;
        card.never_opens = true;
    });
    assert_eq!(rig.import("my song").unwrap_err(), "The Tracker did not open my song within 0.3 s.");
    assert_eq!(rig.import("").unwrap_err(), "The Tracker did not open the last open project within 0.3 s.");
    assert!(rig.entries().is_empty());
    // Odd descriptions: not JSON, a pattern of another version, an instrument that is not described.
    device.change_import_card(|card| {
        card.never_opens = false;
        card.items.insert((import_kind::PATTERN, 2), vec![9, 0, 0, 0]);
        card.items.remove(&(import_kind::INSTRUMENT, 0));
        card.items.insert((import_kind::INSTRUMENT, 7), b"{broken".to_vec());
    });
    let result = rig.import("my song").unwrap();
    assert_eq!(result["patterns"].as_array().unwrap().len(), 1);
    assert_eq!(result["instruments"][0], json!({"index": 0, "name": "kick", "kind": "unsupported", "reason": "its description could not be read"}));
    let problems: Vec<&str> = result["problems"].as_array().unwrap().iter().map(|problem| problem.as_str().unwrap()).collect();
    assert_eq!(problems.len(), 3, "{problems:?}");
    assert_eq!(problems[0], "Pattern 2 has step data of version 9; this SuperTracker reads version 1; it was left out.");
    assert_eq!(problems[1], "Instrument 0 is listed but the Tracker did not describe it; an empty instrument takes its place.");
    assert!(problems[2].starts_with("The description of instrument 7 is not valid JSON"));
    assert_eq!(result["files"], json!([]));
    assert_eq!(result["folder"], Value::Null);
    device.change_import_card(|card| {
        card.items.insert((import_kind::INFO, 0), b"[1, 2]".to_vec());
    });
    assert_eq!(rig.import("my song").unwrap_err(), "The project description the Tracker sent is not a JSON object. The import was stopped.");
    device.change_import_card(|card| {
        card.items.remove(&(import_kind::INFO, 0));
    });
    assert_eq!(rig.import("my song").unwrap_err(), "The Tracker has no description of the project. The import was stopped.");
}

#[test]
fn an_import_is_cancelled_and_only_one_runs() {
    let mut scripted = card();
    scripted.silent_reads = u32::MAX;
    let device = device(scripted);
    let rig = rig(&device, |options| options.import.slice = Duration::from_millis(1500));
    let running = {
        let (service, folder) = (rig.service.clone(), rig.folder.clone());
        std::thread::spawn(move || service.import_project("my song", &folder).map_err(|error| error.0))
    };
    wait_for("the first read", || !device.import_reads().is_empty());
    // One at a time; no firmware transfer beside it; the playhead still goes out.
    assert_eq!(rig.import("other").unwrap_err(), "The Tracker's card is already being read for an import. Wait until that is done, or cancel it.");
    assert_eq!(rig.projects().unwrap_err(), "The Tracker's card is already being read for an import. Wait until that is done, or cancel it.");
    let firmware = rig.folder.join("PolyendTracker_STC_9.9.9.ptf");
    std::fs::create_dir_all(&rig.folder).unwrap();
    std::fs::write(&firmware, b":0100000000FF\n:00000001FF\n").unwrap();
    assert_eq!(rig.service.firmware_update(&firmware, st_polyend::FirmwareAction::Store).unwrap_err().0, "A project is being imported from the Tracker's card. Wait until it is done, or cancel it.");
    std::fs::remove_file(&firmware).unwrap();
    device.clear();
    assert!(rig.service.set_transport_state(&TransportState { row: 9, ..TransportState::default() }));
    assert!(device.wait_for(Duration::from_secs(2), |frame| frame.msg_id == msg::TRANSPORT).is_some(), "TRANSPORT during an import");

    assert_eq!(rig.service.import_cancel(IgnoredAny).unwrap(), json!({"cancelled": true}));
    assert_eq!(running.join().unwrap().unwrap_err(), "The import was cancelled.");
    wait_for("TP_CLOSE", || device.import_closes() == 1);
    assert_eq!(rig.events_named("polyend.importProgress").last().unwrap()["phase"], "cancelled");
    assert!(rig.entries().is_empty());
    assert_eq!(rig.service.import_cancel(IgnoredAny).unwrap(), json!({"cancelled": false}));
    // The next one runs.
    device.change_import_card(|card| card.silent_reads = 0);
    check_imported(&rig, &rig.import("my song").unwrap(), "my song");
}

#[test]
fn the_session_ending_ends_the_import() {
    let mut scripted = card();
    scripted.silent_reads = u32::MAX;
    let device = device(scripted);
    let rig = rig(&device, |options| options.import.slice = Duration::from_millis(1500));
    let running = {
        let (service, folder) = (rig.service.clone(), rig.folder.clone());
        std::thread::spawn(move || service.import_project("my song", &folder).map_err(|error| error.0))
    };
    wait_for("the first read", || !device.import_reads().is_empty());
    device.unplug();
    assert_eq!(running.join().unwrap().unwrap_err(), "The connection to the Tracker was lost during the import.");
    device.plug();
    wait_for("the next session", || rig.service.status_now().connected);
    device.change_import_card(|card| card.silent_reads = 0);
    check_imported(&rig, &rig.import("my song").unwrap(), "my song");
}

#[test]
fn the_card_pulled_in_the_middle_ends_the_import_with_its_reason() {
    let mut scripted = card();
    scripted.silent_reads = u32::MAX;
    let device = device(scripted);
    let rig = rig(&device, |options| options.import.slice = Duration::from_millis(1500));
    let running = {
        let (service, folder) = (rig.service.clone(), rig.folder.clone());
        std::thread::spawn(move || service.import_project("my song", &folder).map_err(|error| error.0))
    };
    wait_for("the first read", || !device.import_reads().is_empty());
    // Nobody asked: the device says the card is gone.
    device.send(&ProjectStatus { state: import_state::ERROR, error: import_error::NO_CARD, detail: 0 }.message());
    assert_eq!(running.join().unwrap().unwrap_err(), "The import was stopped. No SD card in the Tracker. Insert the card and try again.");
    assert!(rig.entries().is_empty());
}

/// Megabytes of samples: the progress events stay few, the files are whole, and it does not take long.
#[test]
fn megabytes_of_samples_come_through_with_few_progress_events() {
    let mut scripted = card();
    let big = wave(1_500_000);
    scripted.items.insert((import_kind::INSTRUMENT, 0), serde_json::to_vec(&json!({"index": 0, "name": "kick", "kind": "sample", "sample": {"bytes": big.len()}})).unwrap());
    scripted.items.insert((import_kind::SAMPLE, 0), big.clone());
    let device = device(scripted);
    let rig = rig(&device, |options| options.import.event_interval = Duration::from_millis(100));
    let started = Instant::now();
    let result = rig.import("my song").unwrap();
    let elapsed = started.elapsed();
    assert_eq!(std::fs::read(result["files"][0]["path"].as_str().unwrap()).unwrap(), big);
    let events = rig.events_named("polyend.importProgress").into_iter().filter(|event| event["phase"] == "samples").count();
    assert!(events <= 4 + elapsed.as_millis() as usize / 100, "{events} events in {elapsed:?}");
    assert!(elapsed < Duration::from_secs(30), "{elapsed:?}");
    // Never more than four reads waiting for an answer: the slices of the sample were asked for in order, each
    // only after an earlier one was answered.
    let offsets: Vec<u32> = device.import_reads().into_iter().filter(|read| (read.1, read.2) == (import_kind::SAMPLE, 0)).map(|read| read.3).collect();
    assert_eq!(offsets.len(), big.len().div_ceil(1024));
    assert!(offsets.windows(2).all(|pair| pair[0] < pair[1]));
}
