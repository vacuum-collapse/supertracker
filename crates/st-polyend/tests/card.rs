//! The card browser against a fake device with a scripted card: listings in parts (also short
//! ones), a file copied into the cache, a cache hit, BUSY asked again, cancelling, a new command
//! taking the place of a running fetch, and a device without the capability.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::de::IgnoredAny;
use serde_json::{json, Value};
use st_polyend::fake::{card_info, import_info, CardFiles, FakeDevice, FakeTransport, ImportCard};
use st_polyend::framing::from_hex;
use st_polyend::ids::msg;
use st_polyend::{CardPath, PolyendOptions, PolyendService, PolyendSettings};

type Events = Arc<Mutex<Vec<(String, Value)>>>;

struct Rig {
    service: Arc<PolyendService>,
    events: Events,
    cache: PathBuf,
}

impl Rig {
    fn list(&self, path: &str) -> Result<Value, String> {
        self.service.card_list(CardPath { path: path.to_string() }).map_err(|error| error.0)
    }

    fn fetch(&self, path: &str) -> Result<Value, String> {
        self.service.card_fetch(path, &self.cache).map_err(|error| error.0)
    }

    fn progress(&self) -> Vec<Value> {
        self.events.lock().unwrap().iter().filter(|(name, _)| name == "polyend.cardProgress").map(|(_, payload)| payload.clone()).collect()
    }

    /// Every file under the cache folder, relative to it.
    fn cached(&self) -> Vec<String> {
        fn walk(folder: &std::path::Path, base: &std::path::Path, found: &mut Vec<String>) {
            for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
                if entry.path().is_dir() {
                    walk(&entry.path(), base, found);
                } else {
                    // The card's own notation: components joined with "/" on every system.
                    let relative = entry.path().strip_prefix(base).unwrap().components().map(|part| part.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>();
                    found.push(relative.join("/"));
                }
            }
        }
        let mut found = Vec::new();
        walk(&self.cache, &self.cache, &mut found);
        found.sort();
        found
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        self.service.shutdown();
        let _ = std::fs::remove_dir_all(&self.cache);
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
    options.card.answer = Duration::from_millis(150);
    options.card.busy_pause = Duration::from_millis(5);
    options.card.busy_limit = Duration::from_millis(400);
    options.card.event_interval = Duration::ZERO;
    tune(&mut options);
    let service = PolyendService::new(options);
    service.start();
    static SERIAL: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let cache = std::env::temp_dir().join(format!("st-polyend-card-{}-{}", std::process::id(), SERIAL.fetch_add(1, std::sync::atomic::Ordering::SeqCst)));
    let rig = Rig { service, events, cache };
    wait_for("the session", || rig.service.status_now().connected);
    rig
}

fn content(size: usize) -> Vec<u8> {
    (0..size).map(|at| (at * 31 % 253) as u8).collect()
}

/// A card: 30 samples and 3 folders in /Samples, some files around them.
fn card() -> CardFiles {
    let mut files = CardFiles::default();
    for number in 0..30 {
        files.files.insert(format!("/Samples/snare {number:02}.wav"), content(100 + number));
    }
    files.files.insert("/Samples/Drums/kick.wav".into(), content(5000));
    files.files.insert("/Samples/Drums/empty.wav".into(), Vec::new());
    files.files.insert("/Samples/bass/Sub.WAV".into(), content(3 * 1024));
    files.files.insert("/Samples/.hidden.wav".into(), content(10));
    files.files.insert("/Projects/song/project.mt".into(), content(64));
    files.files.insert("/readme.txt".into(), content(7));
    files.folders.push("/Samples/Archive".into());
    files
}

fn device(files: CardFiles) -> FakeDevice {
    let device = FakeDevice::new();
    device.set_hello_ack(Some(card_info()));
    device.set_card_files(files);
    device
}

#[test]
fn a_folder_is_listed_in_parts_folders_first() {
    let mut files = card();
    files.short_page = 5;
    let device = device(files);
    let rig = rig(&device, |_| {});
    assert_eq!(rig.list("/"), Ok(json!({"path": "/", "entries": [{"name": "Projects", "dir": true, "size": 0}, {"name": "Samples", "dir": true, "size": 0}, {"name": "readme.txt", "dir": false, "size": 7}]})));
    assert_eq!(rig.list("").unwrap()["path"], "/", "no path is the root");
    let samples = rig.list("/Samples/").unwrap();
    let entries = samples["entries"].as_array().unwrap();
    assert_eq!(samples["path"], "/Samples");
    assert_eq!(entries.len(), 33, "three folders and thirty files; the dot file is not listed");
    assert_eq!(entries.iter().take(4).map(|entry| (entry["name"].as_str().unwrap(), entry["dir"].as_bool().unwrap())).collect::<Vec<_>>(), [("Archive", true), ("bass", true), ("Drums", true), ("snare 00.wav", false)]);
    assert_eq!(entries[32], json!({"name": "snare 29.wav", "dir": false, "size": 129}));
    // Asked on from where the last answer ended: 24, then the rest.
    let asked: Vec<u16> = device.card_lists().into_iter().filter(|(_, path)| path == "/Samples").map(|(start, _)| start).collect();
    assert_eq!(asked, [0, 24]);
    // The answers are the service's, never the page's.
    for (name, event) in rig.events.lock().unwrap().iter() {
        if name == "polyend.frames" {
            for frame in event["frames"].as_array().unwrap() {
                let id = from_hex(frame.as_str().unwrap()).unwrap()[0];
                assert!(id != msg::CARD_DIR && id != msg::CARD_DATA);
            }
        }
    }
    // An empty folder, a file, nothing, a path that leaves the card.
    assert_eq!(rig.list("/Samples/Archive"), Ok(json!({"path": "/Samples/Archive", "entries": []})));
    assert_eq!(rig.list("/readme.txt").unwrap_err(), "/readme.txt on the Tracker's card is a file, not a folder.");
    assert_eq!(rig.list("/Nothing").unwrap_err(), "The Tracker's card has no folder /Nothing.");
    assert!(rig.list("/Samples/../x").unwrap_err().contains("may not contain . or .."));
    assert!(rig.list("Samples").unwrap_err().contains("has to start with /"));
    device.change_card_files(|files| files.card = false);
    assert_eq!(rig.list("/").unwrap_err(), "No SD card in the Tracker. Insert the card and try again.");
}

#[test]
fn a_file_is_copied_into_the_cache_and_read_once() {
    let device = device(card());
    let rig = rig(&device, |_| {});
    let fetched = rig.fetch("/Samples/Drums/kick.wav").unwrap();
    let local = rig.cache.join("Samples").join("Drums").join("kick.wav");
    assert_eq!(fetched, json!({"path": local, "bytes": 5000, "cached": false}));
    assert_eq!(std::fs::read(&local).unwrap(), content(5000));
    assert_eq!(rig.cached(), ["Samples/Drums/kick.wav"], "no temporary file is left");
    let offsets: Vec<u32> = device.card_reads().into_iter().map(|(offset, _)| offset).collect();
    assert_eq!(offsets, [0, 1024, 2048, 3072, 4096]);
    let progress = rig.progress();
    assert_eq!(progress.first().unwrap(), &json!({"path": "/Samples/Drums/kick.wav", "state": "reading", "done": 0, "total": 0}));
    assert_eq!(progress.last().unwrap(), &json!({"path": "/Samples/Drums/kick.wav", "state": "done", "done": 5000, "total": 5000}));
    // Again: the device says the size, the copy in the cache has it, nothing more is read.
    let again = rig.fetch("/Samples/Drums/kick.wav").unwrap();
    assert_eq!(again, json!({"path": local, "bytes": 5000, "cached": true}));
    assert_eq!(device.card_reads().len(), 6);
    // Another size on the card: read again.
    device.change_card_files(|files| {
        files.files.insert("/Samples/Drums/kick.wav".into(), content(1500));
    });
    assert_eq!(rig.fetch("/Samples/Drums/kick.wav").unwrap()["cached"], false);
    assert_eq!(std::fs::read(&local).unwrap(), content(1500));
    // An empty file, a file of exactly three slices, a name in capitals.
    assert_eq!(rig.fetch("/Samples/Drums/empty.wav").unwrap()["bytes"], 0);
    assert_eq!(std::fs::read(rig.cache.join("Samples/Drums/empty.wav")).unwrap(), Vec::<u8>::new());
    assert_eq!(rig.fetch("/Samples/bass/Sub.WAV").unwrap()["bytes"], 3072);
    assert_eq!(std::fs::read(rig.cache.join("Samples/bass/Sub.WAV")).unwrap(), content(3072));
    // Not a file, not there, the root.
    assert_eq!(rig.fetch("/Samples/Drums").unwrap_err(), "/Samples/Drums on the Tracker's card is a folder, not a file.");
    assert_eq!(rig.fetch("/Samples/none.wav").unwrap_err(), "The Tracker's card has no file /Samples/none.wav.");
    assert_eq!(rig.fetch("/").unwrap_err(), "/ on the Tracker's card is a folder, not a file.");
    assert_eq!(rig.progress().last().unwrap()["state"], "error");
    assert_eq!(rig.cached().len(), 3);
}

#[test]
fn busy_and_read_errors_are_asked_again_and_silence_ends_the_copy() {
    let mut files = card();
    files.busy = 3;
    files.read_errors.insert(2048, 2);
    let device = device(files);
    let rig = rig(&device, |_| {});
    // Three BUSY answers (requests of another path still wait on the device), then it goes.
    assert_eq!(rig.list("/Samples/Drums").unwrap()["entries"].as_array().unwrap().len(), 2);
    assert_eq!(device.card_lists().len(), 4);
    assert_eq!(rig.fetch("/Samples/Drums/kick.wav").unwrap()["bytes"], 5000);
    assert_eq!(std::fs::read(rig.cache.join("Samples/Drums/kick.wav")).unwrap(), content(5000));
    assert_eq!(device.card_reads().iter().filter(|(offset, _)| *offset == 2048).count(), 3);
    // BUSY in the middle of a file.
    device.change_card_files(|files| {
        files.files.insert("/big.wav".into(), content(20_000));
    });
    let reads = device.card_reads().len();
    let running = {
        let (service, cache) = (rig.service.clone(), rig.cache.clone());
        std::thread::spawn(move || service.card_fetch("/big.wav", &cache).map_err(|error| error.0))
    };
    wait_for("the copy to start", || device.card_reads().len() > reads);
    device.change_card_files(|files| files.busy = 2);
    assert_eq!(running.join().unwrap().unwrap()["bytes"], 20_000);
    assert_eq!(std::fs::read(rig.cache.join("big.wav")).unwrap(), content(20_000));
    // BUSY for good (a firmware transfer on the device): the sentence, and nothing left behind.
    device.change_card_files(|files| files.busy = u32::MAX);
    assert_eq!(rig.fetch("/Samples/snare 00.wav").unwrap_err(), "The Tracker is busy (a firmware transfer or a project import is running). Try again when it is done.");
    assert_eq!(rig.list("/").unwrap_err(), "The Tracker is busy (a firmware transfer or a project import is running). Try again when it is done.");
    // A device that stops answering.
    device.change_card_files(|files| {
        files.busy = 0;
        files.silent_reads = u32::MAX;
    });
    assert_eq!(rig.fetch("/Samples/snare 01.wav").unwrap_err(), "The Tracker did not answer for /Samples/snare 01.wav. Check that it shows the controller screen and try again.");
    assert_eq!(rig.cached(), ["Samples/Drums/kick.wav", "big.wav"]);
}

#[test]
fn a_copy_is_cancelled_by_the_command_and_by_the_next_card_command() {
    let mut files = card();
    files.files.insert("/long.wav".into(), content(40_000));
    let device = device(files);
    let rig = rig(&device, |options| options.card.answer = Duration::from_millis(1500));
    let start = |path: &'static str| {
        let (service, cache) = (rig.service.clone(), rig.cache.clone());
        std::thread::spawn(move || service.card_fetch(path, &cache).map_err(|error| error.0))
    };
    // The device goes silent after the first slices: the copy hangs.
    let hang = || device.change_card_files(|files| files.silent_reads = u32::MAX);
    let free = || device.change_card_files(|files| files.silent_reads = 0);
    hang();
    let running = start("/long.wav");
    wait_for("the first read", || !device.card_reads().is_empty());
    assert_eq!(rig.service.card_cancel(IgnoredAny).unwrap(), json!({"cancelled": true}));
    assert_eq!(running.join().unwrap().unwrap_err(), "The copy from the Tracker's card was cancelled.");
    assert_eq!(rig.progress().last().unwrap()["state"], "cancelled");
    assert!(rig.cached().is_empty(), "a cancelled copy leaves nothing: {:?}", rig.cached());
    assert_eq!(rig.service.card_cancel(IgnoredAny).unwrap(), json!({"cancelled": false}));
    // The user moves on: a listing takes the place of the copy that runs.
    let reads = device.card_reads().len();
    let running = start("/long.wav");
    wait_for("the next read", || device.card_reads().len() > reads);
    free();
    assert_eq!(rig.list("/Samples/Drums").unwrap()["entries"].as_array().unwrap().len(), 2);
    assert_eq!(running.join().unwrap().unwrap_err(), "The copy from the Tracker's card was cancelled.");
    // And another fetch does the same.
    hang();
    let reads = device.card_reads().len();
    let running = start("/long.wav");
    wait_for("the next read", || device.card_reads().len() > reads);
    free();
    assert_eq!(rig.fetch("/Samples/Drums/kick.wav").unwrap()["bytes"], 5000);
    assert_eq!(running.join().unwrap().unwrap_err(), "The copy from the Tracker's card was cancelled.");
    assert_eq!(rig.cached(), ["Samples/Drums/kick.wav"]);
}

#[test]
fn a_device_without_the_capability_is_not_asked() {
    // Firmware with the project import but without the card browser.
    let device = FakeDevice::new();
    device.set_hello_ack(Some(import_info()));
    device.set_card_files(card());
    let rig = rig(&device, |_| {});
    let text = "This Tracker's controller firmware cannot show the files on its card. Update the controller firmware (Original Tracker).";
    assert_eq!(rig.list("/").unwrap_err(), text);
    assert_eq!(rig.fetch("/readme.txt").unwrap_err(), text);
    assert_eq!(rig.service.card_cancel(IgnoredAny).unwrap(), json!({"cancelled": false}));
    assert!(device.card_lists().is_empty() && device.card_reads().is_empty());
    // No device.
    let other = FakeDevice::new();
    other.set_hello_ack(None);
    let transport = FakeTransport::new();
    transport.add("/dev/cu.usbmodem9", &other, Some(true));
    let service = PolyendService::new(PolyendOptions::with(Arc::new(transport), PolyendSettings::default(), Box::new(|_| Ok(())), Box::new(|_, _| {})));
    assert!(service.card_list(CardPath::default()).unwrap_err().0.starts_with("No Polyend Tracker is connected."));
}

// ---- Nothing is left in flight -------------------------------------------------------------------------------

const ANSWER: Duration = Duration::from_millis(400);
const SLACK: Duration = Duration::from_millis(40);

/// When the requests with these ids arrived at the device.
fn arrivals(device: &FakeDevice, ids: &[u8]) -> Vec<Instant> {
    device.request_log().into_iter().filter(|(_, id)| ids.contains(id)).map(|(at, _)| at).collect()
}

fn long_card() -> CardFiles {
    let mut files = card();
    files.files.insert("/long.wav".into(), content(40_000));
    files
}

fn start_fetch(rig: &Rig, path: &'static str) -> std::thread::JoinHandle<Result<Value, String>> {
    let (service, cache) = (rig.service.clone(), rig.cache.clone());
    std::thread::spawn(move || service.card_fetch(path, &cache).map_err(|error| error.0))
}

#[test]
fn a_copy_asks_for_its_first_slice_alone() {
    let mut files = long_card();
    files.silent_reads = 1;
    let device = device(files);
    let rig = rig(&device, |options| options.card.answer = ANSWER);
    assert_eq!(rig.fetch("/long.wav").unwrap()["bytes"], 40_000);
    // The first read was not answered: until it was given up and asked again, nothing else was sent.
    let reads = arrivals(&device, &[msg::CARD_READ]);
    assert!(reads[1].duration_since(reads[0]) >= ANSWER - SLACK, "{:?}", reads[1].duration_since(reads[0]));
    assert_eq!(device.card_reads()[..3].iter().map(|(offset, _)| *offset).collect::<Vec<_>>(), [0, 0, 1024]);
    // A cache hit: the one slice that says the size, and no other.
    let before = device.card_reads().len();
    assert_eq!(rig.fetch("/long.wav").unwrap()["cached"], true);
    assert_eq!(device.card_reads().len(), before + 1);
}

#[test]
fn a_copy_that_ends_early_is_drained_before_the_next_card_request() {
    let mut files = long_card();
    files.answered_reads = Some(1);
    let device = device(files);
    let rig = rig(&device, |options| options.card.answer = ANSWER);
    let running = start_fetch(&rig, "/long.wav");
    // The size is known; four slices are in flight and the device does not answer them.
    wait_for("four slices in flight", || device.card_reads().len() == 5);
    let last_read = *arrivals(&device, &[msg::CARD_READ]).last().unwrap();
    device.change_card_files(|files| files.answered_reads = None);
    // The user moves on: the listing cancels the copy, and is sent only once the four reads were given up.
    assert_eq!(rig.list("/Samples/Drums").unwrap()["entries"].as_array().unwrap().len(), 2);
    assert_eq!(running.join().unwrap().unwrap_err(), "The copy from the Tracker's card was cancelled.");
    let listing = arrivals(&device, &[msg::CARD_DIR_REQ])[0];
    assert!(listing.duration_since(last_read) >= ANSWER - SLACK, "the listing came {:?} after the last read", listing.duration_since(last_read));
    assert_eq!(device.card_reads().len(), 5, "nothing more of the copy was asked");
    assert!(rig.cached().is_empty());

    // polyend.cardCancel: the command of the copy returns once its reads were given up, and what follows is not held up.
    device.change_card_files(|files| files.answered_reads = Some(1));
    let reads = device.card_reads().len();
    let running = start_fetch(&rig, "/long.wav");
    wait_for("four slices in flight", || device.card_reads().len() == reads + 5);
    let last_read = *arrivals(&device, &[msg::CARD_READ]).last().unwrap();
    rig.service.card_cancel(IgnoredAny).unwrap();
    assert!(running.join().unwrap().is_err());
    assert!(last_read.elapsed() >= ANSWER - SLACK, "the cancelled copy ended {:?} after its last read", last_read.elapsed());
    device.change_card_files(|files| files.answered_reads = None);
    // Nothing was left to wait for: the next copy's first read goes out at once, not after an
    // answer time. (How long the whole copy then takes is the machine's speed, not a wait.)
    let reads_before = arrivals(&device, &[msg::CARD_READ]).len();
    let quick = Instant::now();
    assert_eq!(rig.fetch("/Samples/Drums/kick.wav").unwrap()["bytes"], 5000);
    let first_read = arrivals(&device, &[msg::CARD_READ])[reads_before];
    assert!(first_read.duration_since(quick) < ANSWER - SLACK, "nothing was left to wait for, yet the first read went out {:?} after the request", first_read.duration_since(quick));

    // Reads the device does answer are not waited for longer than their answers: a whole copy is followed at once.
    let quick = Instant::now();
    assert_eq!(rig.fetch("/long.wav").unwrap()["bytes"], 40_000);
    assert_eq!(rig.list("/").unwrap()["path"], "/");
    assert!(quick.elapsed() < ANSWER, "{:?}", quick.elapsed());
}

#[test]
fn card_work_and_a_project_import_never_overlap_on_the_wire() {
    let mut files = long_card();
    files.answered_reads = Some(1);
    let device = device(files);
    let info = json!({"name": "song", "patterns": [], "instruments": [], "fx": [], "notes": {"empty": 255}});
    let mut project = ImportCard { projects: vec!["song".into()], ..ImportCard::default() };
    project.items.insert((1, 0), serde_json::to_vec(&info).unwrap());
    device.set_import_card(project);
    let rig = rig(&device, |options| {
        options.card.answer = ANSWER;
        options.import.slice = ANSWER;
        options.import.open = Duration::from_secs(2);
    });
    // A copy with four reads in flight; then the import of a project: the copy gives way, and TP_OPEN goes out
    // only once the four reads were given up.
    let running = start_fetch(&rig, "/long.wav");
    wait_for("four slices in flight", || device.card_reads().len() == 5);
    let last_read = *arrivals(&device, &[msg::CARD_READ]).last().unwrap();
    let imported = rig.service.import_project("song", &rig.cache.join("imports")).map_err(|error| error.0).unwrap();
    assert_eq!(imported["info"]["name"], "song");
    assert_eq!(running.join().unwrap().unwrap_err(), "The copy from the Tracker's card was cancelled.");
    let open = arrivals(&device, &[msg::TP_OPEN])[0];
    assert!(open.duration_since(last_read) >= ANSWER - SLACK, "TP_OPEN came {:?} after the last card read", open.duration_since(last_read));

    // An import that runs is not disturbed by card work; one that is cancelled with a read in flight is drained first.
    device.change_import_card(|card| card.silent_reads = u32::MAX);
    device.change_card_files(|files| files.answered_reads = None);
    let reads_before = arrivals(&device, &[msg::TP_READ]).len();
    let running = {
        let (service, folder) = (rig.service.clone(), rig.cache.join("imports"));
        std::thread::spawn(move || service.import_project("song", &folder).map_err(|error| error.0))
    };
    wait_for("a project read in flight", || arrivals(&device, &[msg::TP_READ]).len() > reads_before);
    assert_eq!(rig.list("/").unwrap_err(), "A project is being imported from the Tracker's card. Wait until it is done, or cancel it.");
    let lists_before = arrivals(&device, &[msg::CARD_DIR_REQ]).len();
    rig.service.import_cancel(IgnoredAny).unwrap();
    assert_eq!(rig.list("/Samples/Drums").unwrap()["entries"].as_array().unwrap().len(), 2);
    assert_eq!(running.join().unwrap().unwrap_err(), "The import was cancelled.");
    let last_read = *arrivals(&device, &[msg::TP_READ]).last().unwrap();
    let close = *arrivals(&device, &[msg::TP_CLOSE]).last().unwrap();
    let listing = arrivals(&device, &[msg::CARD_DIR_REQ])[lists_before];
    assert!(listing > close, "the listing follows everything of the import");
    assert!(listing.duration_since(last_read) >= ANSWER - SLACK, "the listing came {:?} after the unanswered project read", listing.duration_since(last_read));
}
