//! The service `st-host` registers: the setting, the `polyend.*` commands, the events, and the
//! session with the device on two threads of its own.
//!
//! # Session
//!
//! The reading thread (`polyend-in`) owns the connection: while support is on it looks for the
//! controller every [`PolyendOptions::discovery_interval`], opens it, sends `HELLO` every
//! [`PolyendOptions::hello_interval`] until `HELLO_ACK`, checks the protocol's major version,
//! sends `PING` every [`PolyendOptions::ping_interval`] and closes the port when no `PONG` came
//! for [`PolyendOptions::pong_timeout`] (then opens it again). `RESYNC` from the device, or a frame
//! it cannot decode, starts a new session on the open port (a new `HELLO`). Every new session
//! increments the `session` number of `polyend.status`; the page sends its whole state again
//! when it changes. `BYE` goes out when the session ends on this side.
//!
//! The writing thread (`polyend-out`) sends the page's frames from one bounded queue, in order,
//! and the newest `TRANSPORT` and `METERS` (the fast path, [`PolyendService::set_transport_state`],
//! [`PolyendService::set_meters`]): when it falls behind, older ones of those two are replaced,
//! nothing else is. Session messages (`HELLO`, `PING`, `BYE`) are written by the reading thread.
//! Both share one sequence counter, which `HELLO` restarts.
//!
//! # Firmware update
//!
//! [`PolyendService::firmware_update`] checks a `.ptf` file and hands it to the reading thread,
//! which runs the transfer ([`crate::firmware`]) beside the session: its messages go through the
//! outbound queue like the page's, `FILE_STATUS` is consumed here while a transfer runs, and the
//! progress is the event `polyend.firmware`. After `FLASHING` the end of the session (the device's
//! `BYE FIRMWARE_UPDATE`, or the port going away) is expected: the status shows
//! `state: "updating"` without an error while the service looks for the device as usual, and the
//! first session after it reports the new firmware (`polyend.firmware` `done`).
//!
//! # Project import
//!
//! [`PolyendService::projects`] and [`PolyendService::import_project`] run on the caller's thread
//! (a worker thread of the host): they queue their `TP_*` requests like the page's frames and wait
//! for the answers, which the reading thread hands over (`TP_LIST`, `TP_STATUS` and `TP_DATA` never
//! reach the page). One runs at a time, and not beside a firmware transfer. The requests are a
//! few bytes each, so `TRANSPORT` and `METERS` go out as always ([`crate::import`]).

use std::collections::VecDeque;
use std::fmt;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};

use crate::firmware::{self, Effects, FirmwareAction, FirmwareStarted, FirmwareUpdate, Timings, Transfer};
use crate::framing::{encode, to_hex, Decoder};
use crate::ids::{bye_reason, caps, msg, MAX_PAYLOAD, PROTO_MAJOR};
use crate::card::{self, CardTimings};
use crate::import::{self, ImportTimings, Wire};
use crate::messages::{self, DeviceInfo, Meters, TransportState};
use crate::model::{Identity, Model};
use crate::serial::is_usb_modem;
use crate::transport::{Connection, PortReader, PortWriter, Transport};

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// An error of a `polyend.*` command; its text is the reply's `error`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error(pub String);

impl fmt::Display for Error {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for Error {}

/// The settings section `polyend`. Off unless the user turns it on.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct PolyendSettings {
    /// Polyend Tracker support is on.
    pub enabled: bool,
    /// The serial port to use instead of discovery (any tty, e.g. a pseudo terminal with an
    /// emulated device behind it).
    pub port: Option<String>,
    /// The folder `polyend.firmwareUpdate` takes the newest controller firmware of the connected
    /// device's model from (`PolyendTracker_STC_*.ptf`, `TrackerPlus_STC_*.ptf` or
    /// `TrackerMini_STC_*.ptf`) when it is given no path. No default.
    #[serde(rename = "firmwareDir", skip_serializing_if = "Option::is_none")]
    pub firmware_dir: Option<String>,
}

/// Payload of `polyend.configure`: fields that are absent stay as they are.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct Configure {
    /// Turn support on or off.
    pub enabled: Option<bool>,
    /// `Some(None)` (JSON `null` or `""`): discover the port; `Some(Some(path))`: use this port.
    #[serde(deserialize_with = "present")]
    pub port: Option<Option<String>>,
    /// `Some(None)` (JSON `null` or `""`): no firmware folder; `Some(Some(path))`: this folder.
    #[serde(rename = "firmwareDir", deserialize_with = "present")]
    pub firmware_dir: Option<Option<String>>,
}

fn present<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<Option<String>>, D::Error> {
    let value: Option<String> = Option::deserialize(deserializer)?;
    Ok(Some(value.filter(|path| !path.trim().is_empty())))
}

/// Result of `polyend.status` / `configure` / `connect` / `disconnect`, and payload of the
/// `polyend.status` event.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// Support is on in Settings.
    pub enabled: bool,
    /// A session is running (`HELLO_ACK` received, version accepted).
    pub connected: bool,
    /// The number of the current (or last) session; it increments with every new session.
    pub session: u32,
    /// The port that is open, or else the port set in Settings (`null`: discovery).
    pub port: Option<String>,
    /// Why there is no session, when there should be one.
    pub error: Option<String>,
    /// The device of the current (or last) session, from its `HELLO_ACK`.
    pub device: Option<DeviceInfo>,
    /// The model of that device as its firmware names it (the suffix of `device.fwVersion`):
    /// `"original"`, `"plus"` or `"mini"`. Absent: no device yet, or a firmware version this host
    /// cannot tell the model from (then `modelNote` says so and firmware updates are refused).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<Model>,
    /// The model's name: `"Original Tracker"`, `"Tracker+"`, `"Tracker Mini"`; absent as `model`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_name: Option<String>,
    /// The model the USB ids of the port name (16D0:0E9F / 1119 / 1118), same values as `model`;
    /// absent: the port was set by hand or could not be identified. When it differs from `model`,
    /// `model` (the firmware's answer) is what firmware images are chosen by.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub usb_model: Option<Model>,
    /// Present when the USB ids and the firmware version name different models, or when the
    /// firmware version names none: the sentence to show.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_note: Option<String>,
    /// `"updating"` from the device's `FLASHING` until it is back with its new firmware (or did
    /// not come back in time); absent otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<String>,
}

/// Result of `send`: how many frames were queued (0 while no session runs).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Queued {
    /// Frames queued.
    pub queued: usize,
}

/// Receives the service's events: `(name, payload)`.
pub type EventCallback = Box<dyn Fn(&str, Value) + Send + Sync>;
/// Stores the settings section `polyend`.
pub type SaveSettings = Box<dyn Fn(&PolyendSettings) -> Result<(), String> + Send + Sync>;

/// What the service is built from.
pub struct PolyendOptions {
    /// The ports.
    pub transport: Arc<dyn Transport>,
    /// The stored settings section.
    pub settings: PolyendSettings,
    /// Called when the settings change.
    pub save_settings: SaveSettings,
    /// Receives `polyend.status` and `polyend.frames`.
    pub events: EventCallback,
    /// Receives log lines.
    pub log: Box<dyn Fn(&str) + Send + Sync>,
    /// `hostName` of `HELLO`.
    pub host_name: String,
    /// `hostVersion` of `HELLO`.
    pub host_version: String,
    /// Support stays off whatever the settings say (`SUPERTRACKER_NO_POLYEND=1`).
    pub forced_off: bool,
    /// How often an absent controller is looked for (1 s).
    pub discovery_interval: Duration,
    /// How often `HELLO` is repeated until answered (1 s).
    pub hello_interval: Duration,
    /// How long a probed port (one discovery could not identify) has to answer `HELLO` (300 ms).
    pub probe_timeout: Duration,
    /// How often `PING` is sent (500 ms).
    pub ping_interval: Duration,
    /// How long without `PONG` before the port is closed and opened again (3 s).
    pub pong_timeout: Duration,
    /// The longest wait of one read; the session's timers are checked at least this often.
    pub read_tick: Duration,
    /// How many frames the outbound queue holds.
    pub queue_capacity: usize,
    /// The waits of a firmware transfer (5 s, 5 s, 30 s, 20 s; `sending` events 10 a second).
    pub firmware: Timings,
    /// How long the device may take to come back after it started its update (3 minutes).
    pub update_timeout: Duration,
    /// How long the port is left alone after the device said `BYE FIRMWARE_UPDATE`, so the boot
    /// loader can take over the USB connection (2 s).
    pub update_settle: Duration,
    /// The waits of a project import (list 3 s, open 20 s, a slice 3 s and 3 more tries, 4 slices
    /// at once).
    pub import: ImportTimings,
    /// The waits of card work (an answer 3 s and 3 more tries, BUSY again after 60 ms for up to
    /// 5 s, 4 slices at once).
    pub card: CardTimings,
}

impl PolyendOptions {
    /// The real ports, with the protocol's timings. Reads `SUPERTRACKER_NO_POLYEND`.
    pub fn system(settings: PolyendSettings, save_settings: SaveSettings, events: EventCallback) -> Self {
        PolyendOptions {
            forced_off: std::env::var("SUPERTRACKER_NO_POLYEND").is_ok_and(|value| !value.is_empty() && value != "0"),
            ..Self::with(Arc::new(crate::serial::SerialTransport), settings, save_settings, events)
        }
    }

    /// These ports (see [`crate::fake`]) with the protocol's timings; tests shorten them.
    pub fn with(transport: Arc<dyn Transport>, settings: PolyendSettings, save_settings: SaveSettings, events: EventCallback) -> Self {
        PolyendOptions {
            transport,
            settings,
            save_settings,
            events,
            log: Box::new(|message| eprintln!("Polyend Tracker: {message}")),
            host_name: "SuperTracker".into(),
            host_version: env!("CARGO_PKG_VERSION").into(),
            forced_off: false,
            discovery_interval: Duration::from_secs(1),
            hello_interval: Duration::from_secs(1),
            probe_timeout: Duration::from_millis(300),
            ping_interval: Duration::from_millis(500),
            pong_timeout: Duration::from_secs(3),
            read_tick: Duration::from_millis(10),
            queue_capacity: 4096,
            firmware: Timings::default(),
            update_timeout: Duration::from_secs(180),
            update_settle: Duration::from_secs(2),
            import: ImportTimings::default(),
            card: CardTimings::default(),
        }
    }
}

/// What the reading thread is asked to do and what it reports.
struct Control {
    settings: PolyendSettings,
    /// `disconnect` was asked for: no session until `connect` or `configure`.
    manual_off: bool,
    /// The device has another major version: no session until `connect` or `configure`.
    halted: bool,
    shutdown: bool,
    /// Changes whenever the session must be reconsidered (setting, connect, disconnect).
    generation: u64,
    bye_reason: u8,
    port_open: bool,
    status: Status,
}

impl Control {
    fn wanted(&self, forced_off: bool) -> bool {
        self.settings.enabled && !forced_off && !self.manual_off && !self.halted && !self.shutdown
    }
}

#[derive(Default)]
struct Outbound {
    queue: VecDeque<Vec<u8>>,
    transport: Option<Vec<u8>>,
    meters: Option<Vec<u8>>,
    /// The link epoch of the running session; `None` while none runs (nothing is sent).
    active: Option<u64>,
    max_payload: usize,
}

/// The firmware transfer that runs, and the update the device is doing.
#[derive(Default)]
struct Firmware {
    transfer: Option<Transfer>,
    updating: Option<Updating>,
}

/// The device started an update: with a file this service sent (`event`: the `done` event to
/// complete when it is back), or by itself from its Device screen (`event` null).
struct Updating {
    event: Value,
    since: Instant,
}

/// The project import that runs (or the listing of the card), and the device's answers for it.
#[derive(Default)]
struct ImportBox {
    /// A listing or an import runs: `TP_*` answers are kept for it.
    busy: bool,
    /// `polyend.importCancel` was asked for.
    cancel: bool,
    /// It is card work (a listing or a fetch): the next card command takes its place.
    card: bool,
    /// The request numbers of card work, counted on.
    card_req: u16,
    /// The `TP_LIST`, `TP_STATUS` and `TP_DATA` frames that arrived, in order.
    frames: VecDeque<(u8, Vec<u8>)>,
}

/// The error text of work that was cancelled.
pub(crate) const CANCELLED: &str = "The import was cancelled.";
/// The error text of card work that was cancelled.
const CARD_CANCELLED: &str = "The copy from the Tracker's card was cancelled.";

/// Payload of `polyend.cardList` and `polyend.cardFetch`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct CardPath {
    /// A path on the card: absolute, `/` separated; empty or absent: the root (for a listing).
    pub path: String,
}

/// Payload of `polyend.importProject`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default)]
pub struct ImportProject {
    /// A name from `polyend.projects`; empty or absent: the working copy of the project that
    /// was open last in the stock firmware.
    pub name: String,
}

#[derive(Default)]
struct Link {
    writer: Option<Box<dyn PortWriter>>,
    seq: u8,
    epoch: u64,
    failed: Option<String>,
}

struct Shared {
    options: PolyendOptions,
    control: Mutex<Control>,
    control_changed: Condvar,
    out: Mutex<Outbound>,
    out_changed: Condvar,
    link: Mutex<Link>,
    firmware: Mutex<Firmware>,
    import: Mutex<ImportBox>,
    import_changed: Condvar,
    stopping: AtomicBool,
}

/// The Polyend Tracker controller for the host.
///
/// Events: `polyend.status` ([`Status`], on every change) and `polyend.frames`
/// (`{session, frames: [hex]}`: the messages the device sent, `msgId` and payload as lowercase
/// hex, all those of one read in one event; `HELLO_ACK` and `PONG` are kept here, `FILE_STATUS`
/// while a firmware transfer runs, and the project import's `TP_LIST`, `TP_STATUS` and `TP_DATA`
/// always), `polyend.firmware` (the transfer's progress:
/// `{state, name, flash, sent, total, percent, error?, reason?, device?}`) and
/// `polyend.importProgress` (`{phase, done, total, name, error?}`).
pub struct PolyendService {
    shared: Arc<Shared>,
    threads: Mutex<Vec<JoinHandle<()>>>,
}

impl PolyendService {
    /// Creates the service. Nothing is opened until [`start`](Self::start).
    pub fn new(options: PolyendOptions) -> Arc<Self> {
        let settings = options.settings.clone();
        let status = Status { enabled: settings.enabled, connected: false, session: 0, port: settings.port.clone(), error: None, device: None, model: None, model_name: None, usb_model: None, model_note: None, state: None };
        Arc::new(PolyendService {
            shared: Arc::new(Shared {
                control: Mutex::new(Control { settings, manual_off: false, halted: false, shutdown: false, generation: 0, bye_reason: bye_reason::QUIT, port_open: false, status }),
                control_changed: Condvar::new(),
                out: Mutex::new(Outbound { max_payload: MAX_PAYLOAD, ..Outbound::default() }),
                out_changed: Condvar::new(),
                link: Mutex::new(Link::default()),
                firmware: Mutex::new(Firmware::default()),
                import: Mutex::new(ImportBox::default()),
                import_changed: Condvar::new(),
                stopping: AtomicBool::new(false),
                options,
            }),
            threads: Mutex::new(Vec::new()),
        })
    }

    /// Starts the threads (once). The port is opened only while support is on. Emits
    /// `polyend.status`.
    pub fn start(&self) {
        let mut threads = lock(&self.threads);
        if !threads.is_empty() || self.shared.stopping.load(Ordering::SeqCst) {
            return;
        }
        for (name, body) in [("polyend-in", session_loop as fn(Arc<Shared>)), ("polyend-out", write_loop)] {
            let shared = self.shared.clone();
            match thread::Builder::new().name(name.into()).spawn(move || {
                // The link waits in steps of a few milliseconds; Windows' timer would make each
                // one at least 15.6 ms.
                let _timer = FineTimer::new();
                body(shared)
            }) {
                Ok(handle) => threads.push(handle),
                Err(error) => (self.shared.options.log)(&format!("the {name} thread could not be started: {error}")),
            }
        }
        drop(threads);
        let status = lock(&self.shared.control).status.clone();
        self.shared.emit_status(status);
    }

    /// The application quits: `BYE` to the device, the port closed, the threads ended. Returns
    /// when that is done; later commands find support off.
    pub fn shutdown(&self) {
        {
            let mut control = lock(&self.shared.control);
            control.shutdown = true;
            control.bye_reason = bye_reason::QUIT;
            control.generation += 1;
        }
        self.shared.stopping.store(true, Ordering::SeqCst);
        self.shared.control_changed.notify_all();
        self.shared.out_changed.notify_all();
        self.shared.import_changed.notify_all();
        let threads: Vec<JoinHandle<()>> = lock(&self.threads).drain(..).collect();
        for handle in threads {
            let _ = handle.join();
        }
    }

    /// Whether [`shutdown`](Self::shutdown) was called.
    pub fn is_shut_down(&self) -> bool {
        self.shared.stopping.load(Ordering::SeqCst)
    }

    /// The current status.
    pub fn status_now(&self) -> Status {
        lock(&self.shared.control).status.clone()
    }

    /// The number of the running session, `None` while none runs.
    pub fn active_session(&self) -> Option<u32> {
        let control = lock(&self.shared.control);
        control.status.connected.then_some(control.status.session)
    }

    /// Command `polyend.configure`: `{enabled?, port?}`. Stores the settings; turning support on
    /// starts looking for the controller, turning it off ends the session (`BYE DISABLED`) and
    /// closes the port. Returns at once; the session's progress arrives as `polyend.status`.
    pub fn configure(&self, request: Configure) -> Result<Status, Error> {
        let mut settings = lock(&self.shared.control).settings.clone();
        if let Some(enabled) = request.enabled {
            settings.enabled = enabled;
        }
        if let Some(port) = request.port {
            settings.port = port;
        }
        if let Some(folder) = request.firmware_dir {
            settings.firmware_dir = folder;
        }
        (self.shared.options.save_settings)(&settings).map_err(|error| Error(format!("The Polyend Tracker setting could not be saved: {error}")))?;
        let status = {
            let mut control = lock(&self.shared.control);
            // The firmware folder does not concern the session.
            let changed = control.settings.enabled != settings.enabled || control.settings.port != settings.port;
            let resume = settings.enabled && (control.manual_off || control.halted);
            control.settings = settings.clone();
            if changed || resume {
                control.manual_off = false;
                control.halted = false;
                control.generation += 1;
                control.bye_reason = if settings.enabled { bye_reason::QUIT } else { bye_reason::DISABLED };
            }
            control.status.enabled = settings.enabled;
            if !control.port_open {
                control.status.port = settings.port.clone();
                if !settings.enabled {
                    control.status.error = None;
                }
            }
            if self.shared.options.forced_off && settings.enabled {
                control.status.error = Some("Polyend Tracker support is turned off by SUPERTRACKER_NO_POLYEND.".into());
            }
            control.status.clone()
        };
        self.shared.control_changed.notify_all();
        self.shared.emit_status(status);
        if !settings.enabled {
            self.wait_closed();
        }
        Ok(self.status_now())
    }

    /// Command `polyend.connect`: looks for the controller again now (also after `disconnect` or
    /// a version mismatch). Refused while support is off.
    pub fn connect(&self, _: serde::de::IgnoredAny) -> Result<Status, Error> {
        {
            let mut control = lock(&self.shared.control);
            if !control.settings.enabled || self.shared.options.forced_off || control.shutdown {
                return Err(Error("Polyend Tracker support is off. Turn it on in Settings first.".into()));
            }
            if control.manual_off || control.halted || !control.port_open {
                control.manual_off = false;
                control.halted = false;
                control.generation += 1;
            }
        }
        self.shared.control_changed.notify_all();
        Ok(self.status_now())
    }

    /// Command `polyend.disconnect`: ends the session (`BYE QUIT`) and closes the port until
    /// `connect` or `configure`.
    pub fn disconnect(&self, _: serde::de::IgnoredAny) -> Result<Status, Error> {
        {
            let mut control = lock(&self.shared.control);
            control.manual_off = true;
            control.bye_reason = bye_reason::QUIT;
            control.generation += 1;
        }
        self.shared.control_changed.notify_all();
        self.wait_closed();
        Ok(self.status_now())
    }

    /// Command `polyend.status`.
    pub fn status(&self, _: serde::de::IgnoredAny) -> Result<Status, Error> {
        Ok(self.status_now())
    }

    /// Queues messages `[msgId, payload...]` for the device, in order; the service adds `seq`,
    /// the CRC and the framing. Returns how many were queued: 0 while no session runs (the page
    /// sends its state again when the next session starts).
    pub fn send(&self, frames: Vec<Vec<u8>>) -> Result<usize, Error> {
        let mut out = lock(&self.shared.out);
        for (index, frame) in frames.iter().enumerate() {
            if frame.is_empty() {
                return Err(Error(format!("Frame {index} is empty: it needs at least a message id.")));
            }
            let limit = out.max_payload.min(MAX_PAYLOAD);
            if frame.len() - 1 > limit {
                return Err(Error(format!("Frame {index} has {} payload bytes; the device takes at most {limit}.", frame.len() - 1)));
            }
        }
        if out.active.is_none() {
            return Ok(0);
        }
        if out.queue.len() + frames.len() > self.shared.options.queue_capacity {
            return Err(Error(format!("The Polyend Tracker's send queue is full ({} frames waiting).", out.queue.len())));
        }
        let count = frames.len();
        out.queue.extend(frames);
        drop(out);
        self.shared.out_changed.notify_all();
        Ok(count)
    }

    /// The fast path: the playhead. Replaces a `TRANSPORT` that is still waiting. Returns whether
    /// a session runs (otherwise nothing is sent).
    pub fn set_transport_state(&self, state: &TransportState) -> bool {
        self.set_fast(state.message(), true)
    }

    /// The fast path: the meters. Replaces a `METERS` that is still waiting.
    pub fn set_meters(&self, meters: &Meters) -> bool {
        self.set_fast(meters.message(), false)
    }

    fn set_fast(&self, message: Vec<u8>, transport: bool) -> bool {
        let mut out = lock(&self.shared.out);
        if out.active.is_none() {
            return false;
        }
        if transport {
            out.transport = Some(message);
        } else {
            out.meters = Some(message);
        }
        drop(out);
        self.shared.out_changed.notify_all();
        true
    }

    /// The stored settings.
    pub fn settings(&self) -> PolyendSettings {
        lock(&self.shared.control).settings.clone()
    }

    /// The model of the connected device, for the choice of a firmware image: `Ok(None)` while
    /// none is connected, an error for a device whose firmware version names no model.
    fn connected_model(&self) -> Result<Option<Model>, Error> {
        let control = lock(&self.shared.control);
        match (&control.status.device, control.status.connected) {
            (Some(device), true) => firmware::model_of_device(&device.fw_version).map(Some),
            _ => Ok(None),
        }
    }

    /// Command `polyend.firmwareUpdate`: `{path?, flash?}`. `path` is a `.ptf` file or a folder (its
    /// newest controller firmware for the connected device's model: `PolyendTracker_STC_*.ptf`,
    /// `TrackerPlus_STC_*.ptf` or `TrackerMini_STC_*.ptf`); without it the folder of the setting
    /// `firmwareDir`. `flash` (default true) starts the Tracker's update once the file is stored.
    /// A file named for another Tracker than the connected one is refused, and so is any file
    /// when the device's firmware version does not say which Tracker it is.
    pub fn firmware_update_command(&self, request: FirmwareUpdate) -> Result<FirmwareStarted, Error> {
        let given = request.path.filter(|path| !path.trim().is_empty());
        let path = match given {
            Some(path) => firmware::expand_home(path.trim()),
            None => match self.settings().firmware_dir.filter(|folder| !folder.trim().is_empty()) {
                Some(folder) => firmware::expand_home(folder.trim()),
                None => return Err(Error("Give the path of a firmware file (.ptf) or of a folder with one, or set the firmware folder in Settings.".into())),
            },
        };
        // Without a device the search is the Original Tracker's; the update then fails as "not connected".
        let path = if path.is_dir() { firmware::newest_in(&path, self.connected_model()?.unwrap_or(Model::Original))? } else { path };
        self.firmware_update(&path, if request.flash.unwrap_or(true) { FirmwareAction::Flash } else { FirmwareAction::Store })
    }

    /// Sends the firmware file at `path` to the connected Tracker, which stores it in `/Firmware/`
    /// on its card and, with [`FirmwareAction::Flash`], starts its own update with it. Checks the
    /// file and the session and returns at once; the transfer runs on the service's threads and
    /// reports `polyend.firmware` events.
    pub fn firmware_update(&self, path: &Path, action: FirmwareAction) -> Result<FirmwareStarted, Error> {
        let model = self.connected_model()?;
        let file = firmware::load_for(path, model)?;
        let session = {
            let control = lock(&self.shared.control);
            if control.status.state.is_some() {
                return Err(Error("The Tracker is updating its firmware. Wait until it is back.".into()));
            }
            match control.status.connected {
                true => control.status.session,
                false => return Err(Error("No Polyend Tracker is connected. Connect it with USB and turn on its controller firmware first.".into())),
            }
        };
        let max_payload = {
            let out = lock(&self.shared.out);
            if out.active.is_none() {
                return Err(Error("No Polyend Tracker is connected. Connect it with USB and turn on its controller firmware first.".into()));
            }
            out.max_payload
        };
        let started = FirmwareStarted { started: true, name: file.name.clone(), size: file.data.len(), path: path.display().to_string() };
        if lock(&self.shared.import).busy {
            return Err(Error("A project is being imported from the Tracker's card. Wait until it is done, or cancel it.".into()));
        }
        let mut slot = lock(&self.shared.firmware);
        if slot.transfer.is_some() {
            return Err(Error("A firmware transfer to the Tracker is already running.".into()));
        }
        if slot.updating.is_some() {
            return Err(Error("The Tracker is updating its firmware. Wait until it is back.".into()));
        }
        (self.shared.options.log)(&format!("sending firmware {} ({} bytes, CRC-32 {:08x})", file.name, file.data.len(), file.crc));
        // Connected above; a device that went away since fails the transfer by its session.
        let model = model.ok_or_else(|| Error("No Polyend Tracker is connected. Connect it with USB and turn on its controller firmware first.".into()))?;
        slot.transfer = Some(Transfer::new(file, action, model, session, max_payload, self.shared.options.firmware, Instant::now()));
        Ok(started)
    }

    /// Command `polyend.firmwareAbort`: drops the running transfer (`FILE_ABORT`; the device deletes
    /// its temporary file) or cancels the device's countdown; `polyend.firmware` reports
    /// `cancelled`.
    pub fn firmware_abort(&self, _: serde::de::IgnoredAny) -> Result<Value, Error> {
        let mut slot = lock(&self.shared.firmware);
        let updating = slot.updating.is_some();
        match slot.transfer.as_mut() {
            Some(transfer) => {
                transfer.request_abort();
                Ok(json!({ "aborted": true, "name": transfer.name() }))
            }
            None if updating => Err(Error("The Tracker is already updating its firmware; it cannot be stopped from here.".into())),
            None => Err(Error("No firmware transfer is running.".into())),
        }
    }

    /// Starts a listing or an import: a session with a device that can do it, nothing else of the
    /// kind running. `Ok(None)`: the device cannot (no `Caps.PROJECT_IMPORT`).
    fn import_link(&self) -> Result<Option<ImportLink>, Error> {
        const NOT_CONNECTED: &str = "No Polyend Tracker is connected. Connect it with USB and turn on its controller firmware first.";
        let session = {
            let control = lock(&self.shared.control);
            if control.status.state.is_some() {
                return Err(Error("The Tracker is updating its firmware. Wait until it is back.".into()));
            }
            match (&control.status.device, control.status.connected) {
                (Some(device), true) if device.caps & caps::PROJECT_IMPORT == 0 => return Ok(None),
                (Some(_), true) => control.status.session,
                _ => return Err(Error(NOT_CONNECTED.into())),
            }
        };
        let max_payload = {
            let out = lock(&self.shared.out);
            if out.active.is_none() {
                return Err(Error(NOT_CONNECTED.into()));
            }
            out.max_payload
        };
        {
            let slot = lock(&self.shared.firmware);
            if slot.transfer.is_some() || slot.updating.is_some() {
                return Err(Error("A firmware transfer to the Tracker is running. Import the project when it is done.".into()));
            }
        }
        // Card work gives way to an import (it is cancelled), and work that is ending is waited
        // for: its requests are answered or given up before this one sends its first.
        let deadline = Instant::now() + self.shared.options.card.answer.max(self.shared.options.import.slice) + Duration::from_secs(2);
        let mut import = lock(&self.shared.import);
        while import.busy {
            if !import.card && !import.cancel {
                return Err(Error("The Tracker's card is already being read for an import. Wait until that is done, or cancel it.".into()));
            }
            import.cancel = true;
            self.shared.import_changed.notify_all();
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(Error("The Tracker's card is still being read. Try again in a moment.".into()));
            }
            import = self.shared.import_changed.wait_timeout(import, left.min(Duration::from_millis(20))).unwrap_or_else(|poisoned| poisoned.into_inner()).0;
        }
        let card_req = import.card_req;
        *import = ImportBox { busy: true, cancel: false, card: false, card_req, frames: VecDeque::new() };
        Ok(Some(ImportLink { shared: self.shared.clone(), session, max_payload, card: false, pending: Mutex::new(Vec::new()) }))
    }

    /// Command `polyend.projects`: the projects on the Tracker's card,
    /// `{supported, card, workspace, projects: [name]}`. `workspace`: the card also holds the
    /// working copy of the project that was open last in the stock firmware. A device that
    /// cannot (firmware before 0.2.0, a Tracker+ or Mini): `supported: false` and a `message`.
    pub fn projects(&self, _: serde::de::IgnoredAny) -> Result<Value, Error> {
        match self.import_link()? {
            Some(link) => import::list(&link, &self.shared.options.import),
            None => Ok(json!({ "supported": false, "card": false, "workspace": false, "projects": [], "message": import::NOT_SUPPORTED })),
        }
    }

    /// Command `polyend.importProject`: reads the project `name` (empty: the working copy) from
    /// the Tracker's card and writes its samples as WAV files into a new folder under
    /// `samples_base`. Returns the description for the page:
    /// `{name, info, patterns, instruments, folder, files, missing, problems}`
    /// ([`crate::import`]). Blocks until it is done; `polyend.importProgress` events
    /// `{phase, done, total, name}` report it, and [`import_cancel`](Self::import_cancel) ends it.
    pub fn import_project(&self, name: &str, samples_base: &Path) -> Result<Value, Error> {
        let Some(link) = self.import_link()? else { return Err(Error(import::NOT_SUPPORTED.into())) };
        (self.shared.options.log)(&format!("importing {} from the Tracker's card", if name.is_empty() { "the working copy".to_string() } else { format!("\"{name}\"") }));
        let result = import::import(&link, &self.shared.options.import, name, samples_base);
        if let Err(error) = &result {
            (self.shared.options.log)(&format!("project import: {error}"));
            link.progress(json!({ "phase": if lock(&self.shared.import).cancel { "cancelled" } else { "error" }, "done": 0, "total": 0, "name": name, "error": error.0 }));
        }
        result
    }

    /// Command `polyend.importCancel`: ends the import that runs; its `polyend.importProject`
    /// answers with an error. `{cancelled}`: whether one was running.
    pub fn import_cancel(&self, _: serde::de::IgnoredAny) -> Result<Value, Error> {
        let mut import = lock(&self.shared.import);
        let running = import.busy;
        if running {
            import.cancel = true;
        }
        drop(import);
        self.shared.import_changed.notify_all();
        Ok(json!({ "cancelled": running }))
    }

    /// Starts card work: a session with a device that can do it. Card work that runs (the fetch
    /// of the file chosen before) is cancelled and waited for: the device serves one path at a
    /// time, and the user has moved on. A project import is not disturbed.
    fn card_link(&self) -> Result<ImportLink, Error> {
        const NOT_CONNECTED: &str = "No Polyend Tracker is connected. Connect it with USB and turn on its controller firmware first.";
        let session = {
            let control = lock(&self.shared.control);
            if control.status.state.is_some() {
                return Err(Error("The Tracker is updating its firmware. Wait until it is back.".into()));
            }
            match (&control.status.device, control.status.connected) {
                (Some(device), true) if device.caps & caps::CARD_FILES == 0 => return Err(Error(card::NOT_SUPPORTED.into())),
                (Some(_), true) => control.status.session,
                _ => return Err(Error(NOT_CONNECTED.into())),
            }
        };
        let max_payload = {
            let out = lock(&self.shared.out);
            if out.active.is_none() {
                return Err(Error(NOT_CONNECTED.into()));
            }
            out.max_payload
        };
        if lock(&self.shared.firmware).transfer.is_some() {
            return Err(Error("A firmware transfer to the Tracker is running. Read the card when it is done.".into()));
        }
        let deadline = Instant::now() + self.shared.options.card.answer.max(self.shared.options.import.slice) + Duration::from_secs(2);
        let mut import = lock(&self.shared.import);
        while import.busy {
            // An import that runs is not disturbed; one that was cancelled is waited for.
            if !import.card && !import.cancel {
                return Err(Error("A project is being imported from the Tracker's card. Wait until it is done, or cancel it.".into()));
            }
            import.cancel = true;
            self.shared.import_changed.notify_all();
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Err(Error("The Tracker's card is still being read. Try again in a moment.".into()));
            }
            import = self.shared.import_changed.wait_timeout(import, left.min(Duration::from_millis(20))).unwrap_or_else(|poisoned| poisoned.into_inner()).0;
        }
        let card_req = import.card_req;
        *import = ImportBox { busy: true, cancel: false, card: true, card_req, frames: VecDeque::new() };
        Ok(ImportLink { shared: self.shared.clone(), session, max_payload, card: true, pending: Mutex::new(Vec::new()) })
    }

    /// Command `polyend.cardList`: the folder `path` of the Tracker's SD card,
    /// `{path, entries: [{name, dir, size}]}`, folders first, each group by name. A fetch that
    /// runs is cancelled first.
    pub fn card_list(&self, request: CardPath) -> Result<Value, Error> {
        let link = self.card_link()?;
        let mut req = lock(&self.shared.import).card_req;
        let result = card::list(&link, &self.shared.options.card, &mut req, &request.path);
        lock(&self.shared.import).card_req = req;
        result
    }

    /// Command `polyend.cardFetch`: copies the card file `path` to this computer, into the cache
    /// under `cache` (`<cache>/<path on the card>`), and returns `{path: <local file>, bytes,
    /// cached}`. A file already there with the size the device reports is not read again. It
    /// blocks until the copy is whole; `polyend.cardProgress` events `{path, state, done, total}`
    /// report it; another card command, or [`card_cancel`](Self::card_cancel), ends it with an
    /// error and leaves nothing behind.
    pub fn card_fetch(&self, path: &str, cache: &Path) -> Result<Value, Error> {
        let link = self.card_link()?;
        let mut req = lock(&self.shared.import).card_req;
        let result = card::fetch(&link, &self.shared.options.card, &mut req, path, cache);
        lock(&self.shared.import).card_req = req;
        result
    }

    /// Command `polyend.cardCancel`: ends the card work that runs. `{cancelled}`: whether any did.
    pub fn card_cancel(&self, _: serde::de::IgnoredAny) -> Result<Value, Error> {
        let mut import = lock(&self.shared.import);
        let running = import.busy && import.card;
        if running {
            import.cancel = true;
        }
        drop(import);
        self.shared.import_changed.notify_all();
        Ok(json!({ "cancelled": running }))
    }

    /// Waits (up to two seconds) until the reading thread has closed the port.
    fn wait_closed(&self) {
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut control = lock(&self.shared.control);
        while control.port_open && lock(&self.threads).len() > 0 {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            control = self.shared.control_changed.wait_timeout(control, left).unwrap_or_else(|poisoned| poisoned.into_inner()).0;
        }
    }
}

impl Drop for PolyendService {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// The session's side of an import ([`Wire`]). Dropping it ends the import's claim on the answers.
struct ImportLink {
    shared: Arc<Shared>,
    session: u32,
    max_payload: usize,
    /// It is card work: its cancellation has its own words.
    card: bool,
    /// The requests sent and not answered yet: `(request message id, req, when it is given up)`.
    pending: Mutex<Vec<(u8, Option<u16>, Instant)>>,
}

impl Drop for ImportLink {
    /// The work is over, however it ended. Before anything else of the card or project kind is
    /// sent, every request of this work has been answered or has timed out: the device is never
    /// left with requests of one job while the next one starts.
    fn drop(&mut self) {
        self.drain();
        let mut import = lock(&self.shared.import);
        let card_req = import.card_req;
        *import = ImportBox { card_req, ..ImportBox::default() };
        drop(import);
        self.shared.import_changed.notify_all();
    }
}

impl ImportLink {
    /// How long one request of this work may stay unanswered.
    fn answer_time(&self) -> Duration {
        if self.card {
            self.shared.options.card.answer
        } else {
            self.shared.options.import.slice
        }
    }

    /// Takes the answers in `frames` off the list of open requests.
    fn note_answers(&self, frames: &[(u8, Vec<u8>)]) {
        let mut pending = lock(&self.pending);
        for (id, payload) in frames {
            let req = payload.get(..2).map(|bytes| u16::from_le_bytes([bytes[0], bytes[1]]));
            match *id {
                msg::CARD_DIR => pending.retain(|(asked, number, _)| !(*asked == msg::CARD_DIR_REQ && *number == req)),
                msg::CARD_DATA => pending.retain(|(asked, number, _)| !(*asked == msg::CARD_READ && *number == req)),
                msg::TP_DATA => pending.retain(|(asked, number, _)| !(*asked == msg::TP_READ && *number == req)),
                msg::TP_LIST => {
                    if let Some(at) = pending.iter().position(|(asked, _, _)| *asked == msg::TP_LIST_REQ) {
                        pending.remove(at);
                    }
                }
                msg::TP_STATUS => {
                    // CLOSED answers TP_CLOSE; OPEN and ERROR answer TP_OPEN.
                    let closed = payload.first() == Some(&crate::ids::import_state::CLOSED);
                    pending.retain(|(asked, _, _)| *asked != if closed { msg::TP_CLOSE } else { msg::TP_OPEN });
                }
                _ => {}
            }
        }
    }

    /// The requests that still wait for an answer and are not given up yet.
    fn open_requests(&self) -> usize {
        let now = Instant::now();
        let mut pending = lock(&self.pending);
        pending.retain(|(_, _, deadline)| *deadline > now);
        pending.len()
    }

    /// Waits until every request sent was answered or has timed out (or the session is gone).
    fn drain(&self) {
        while self.open_requests() > 0 && self.alive().is_ok() {
            let frames: Vec<(u8, Vec<u8>)> = {
                let mut import = lock(&self.shared.import);
                if import.frames.is_empty() {
                    import = self.shared.import_changed.wait_timeout(import, Duration::from_millis(5)).unwrap_or_else(|poisoned| poisoned.into_inner()).0;
                }
                import.frames.drain(..).collect()
            };
            self.note_answers(&frames);
        }
    }

    /// Whether the session the import started in still runs.
    fn alive(&self) -> Result<(), Error> {
        let control = lock(&self.shared.control);
        if control.status.connected && control.status.session == self.session && !control.shutdown {
            Ok(())
        } else {
            Err(Error(if self.card { "The connection to the Tracker was lost while its card was read." } else { "The connection to the Tracker was lost during the import." }.into()))
        }
    }
}

impl Wire for ImportLink {
    fn send(&self, message: Vec<u8>) -> Result<(), Error> {
        self.alive()?;
        let mut out = lock(&self.shared.out);
        if out.active.is_none() {
            return Err(Error("The connection to the Tracker was lost during the import.".into()));
        }
        let asked = match message.first().copied() {
            Some(id @ (msg::CARD_DIR_REQ | msg::CARD_READ | msg::TP_READ)) => Some((id, message.get(1..3).map(|bytes| u16::from_le_bytes([bytes[0], bytes[1]])))),
            Some(id @ (msg::TP_LIST_REQ | msg::TP_OPEN | msg::TP_CLOSE)) => Some((id, None)),
            _ => None,
        };
        out.queue.push_back(message);
        drop(out);
        if let Some((id, req)) = asked {
            lock(&self.pending).push((id, req, Instant::now() + self.answer_time()));
        }
        self.shared.out_changed.notify_all();
        Ok(())
    }

    fn wait(&self, timeout: Duration) -> Result<Vec<(u8, Vec<u8>)>, Error> {
        let deadline = Instant::now() + timeout;
        let mut import = lock(&self.shared.import);
        loop {
            if import.cancel {
                return Err(Error(if self.card { CARD_CANCELLED } else { CANCELLED }.into()));
            }
            if !import.frames.is_empty() {
                let frames: Vec<(u8, Vec<u8>)> = import.frames.drain(..).collect();
                drop(import);
                self.note_answers(&frames);
                return Ok(frames);
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(Vec::new());
            }
            // The session is looked at now and then: its end does not signal this wait.
            drop(import);
            self.alive()?;
            import = lock(&self.shared.import);
            if import.cancel || !import.frames.is_empty() {
                continue;
            }
            import = self.shared.import_changed.wait_timeout(import, left.min(Duration::from_millis(20))).unwrap_or_else(|poisoned| poisoned.into_inner()).0;
        }
    }

    fn progress(&self, event: Value) {
        (self.shared.options.events)("polyend.importProgress", event);
    }

    fn emit(&self, name: &str, event: Value) {
        (self.shared.options.events)(name, event);
    }

    fn max_payload(&self) -> usize {
        self.max_payload
    }
}

impl Shared {
    /// A `TP_LIST`, `TP_STATUS` or `TP_DATA` frame: kept for the import that runs, else dropped.
    fn import_frame(&self, id: u8, payload: Vec<u8>) {
        let mut import = lock(&self.import);
        if import.busy {
            import.frames.push_back((id, payload));
            drop(import);
            self.import_changed.notify_all();
        }
    }

    fn emit_status(&self, status: Status) {
        (self.options.events)("polyend.status", json!(status));
    }

    /// Whether a firmware transfer runs (its `FILE_STATUS` frames are consumed here).
    fn transfer_running(&self) -> bool {
        lock(&self.firmware).transfer.is_some()
    }

    /// One step of the transfer: the device's `FILE_STATUS` / `ERROR` frames of the last read, then
    /// timeouts, abort and the next chunks. Runs on the reading thread while a session runs.
    fn firmware_step(&self, session: u32, frames: &[(u8, Vec<u8>)]) {
        let now = Instant::now();
        let mut effects = Effects::default();
        {
            let mut slot = lock(&self.firmware);
            let Some(transfer) = slot.transfer.as_mut() else { return };
            if transfer.session != session {
                transfer.on_session_end("a new session started", &mut effects);
            }
            for (id, payload) in frames {
                if effects.finished {
                    break;
                }
                if *id == msg::FILE_STATUS {
                    transfer.on_status(payload, now, &mut effects);
                } else {
                    transfer.on_error(payload, &mut effects);
                }
            }
            transfer.poll(now, &mut effects);
            if effects.flashing {
                let event = transfer.event("done", None);
                slot.updating = Some(Updating { event, since: now });
            }
            if effects.finished {
                slot.transfer = None;
            }
        }
        self.firmware_effects(effects);
    }

    fn firmware_effects(&self, effects: Effects) {
        if !effects.send.is_empty() {
            let mut out = lock(&self.out);
            if out.active.is_some() {
                out.queue.extend(effects.send);
                drop(out);
                self.out_changed.notify_all();
            }
        }
        if effects.flashing {
            self.update(|control| control.status.state = Some("updating".into()));
        }
        for event in effects.events {
            if event["state"] == "error" {
                (self.options.log)(&format!("firmware transfer: {}", event["error"].as_str().unwrap_or("")));
            }
            (self.options.events)("polyend.firmware", event);
        }
    }

    /// The session ended: a transfer that was still running fails, unless the device was about to
    /// start its update (`updating`: it said `BYE FIRMWARE_UPDATE`). Returns whether the end is the
    /// expected one of an update.
    fn firmware_session_ended(&self, updating: bool, reason: &str) -> bool {
        let mut effects = Effects::default();
        let expected = {
            let mut slot = lock(&self.firmware);
            if let Some(mut transfer) = slot.transfer.take() {
                if updating && transfer.awaiting_flash() {
                    transfer.flashing(&mut effects);
                    slot.updating = Some(Updating { event: transfer.event("done", None), since: Instant::now() });
                } else {
                    transfer.on_session_end(reason, &mut effects);
                }
            }
            if updating && slot.updating.is_none() {
                slot.updating = Some(Updating { event: Value::Null, since: Instant::now() });
            }
            slot.updating.is_some()
        };
        // Nothing can be sent any more.
        effects.send.clear();
        self.firmware_effects(effects);
        if expected {
            self.update(|control| {
                control.status.state = Some("updating".into());
                control.status.error = None;
            });
        }
        expected
    }

    /// A session started with `info`: an update this service started is done.
    fn firmware_reconnected(&self, info: &DeviceInfo) {
        let updating = lock(&self.firmware).updating.take();
        if let Some(updating) = updating.filter(|updating| !updating.event.is_null()) {
            let mut event = updating.event;
            event["device"] = json!({ "fwVersion": info.fw_version, "buildId": info.build_id });
            (self.options.log)(&format!("the Tracker is back with firmware {} ({})", info.fw_version, info.build_id));
            (self.options.events)("polyend.firmware", event);
        }
    }

    /// The device did not come back in time after it started its update.
    fn check_update_timeout(&self) {
        let expired = {
            let mut slot = lock(&self.firmware);
            match &slot.updating {
                Some(updating) if updating.since.elapsed() >= self.options.update_timeout => slot.updating.take(),
                _ => None,
            }
        };
        if let Some(updating) = expired {
            let mut keys = Model::Original.device_keys();
            self.update(|control| {
                if !control.status.connected {
                    control.status.state = None;
                }
                keys = control.status.model.or(control.status.usb_model).unwrap_or(Model::Original).device_keys();
            });
            if updating.event.is_null() {
                return;
            }
            let mut event = updating.event;
            event["state"] = json!("error");
            event["error"] = json!(format!(
                "The Tracker did not come back within {} after it started its update. Look at its screen; if the update failed, copy the file to /Firmware/ on the card and update from the Tracker ({keys}, Firmware update).",
                firmware::seconds(self.options.update_timeout)
            ));
            (self.options.events)("polyend.firmware", event);
        }
    }

    /// Changes the status and emits it if it changed.
    fn update(&self, change: impl FnOnce(&mut Control)) {
        let changed = {
            let mut control = lock(&self.control);
            let before = control.status.clone();
            change(&mut control);
            (control.status != before).then(|| control.status.clone())
        };
        self.control_changed.notify_all();
        if let Some(status) = changed {
            self.emit_status(status);
        }
    }

    /// Whether the session that started at `generation` must end, and with which `BYE` reason.
    fn must_end(&self, generation: u64) -> Option<u8> {
        let control = lock(&self.control);
        (control.generation != generation || !control.wanted(self.options.forced_off)).then_some(control.bye_reason)
    }

    /// Waits up to `duration`, or until something changes.
    fn pause(&self, duration: Duration, generation: u64) {
        let deadline = Instant::now() + duration;
        let mut control = lock(&self.control);
        while control.generation == generation && !control.shutdown {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            control = self.control_changed.wait_timeout(control, left).unwrap_or_else(|poisoned| poisoned.into_inner()).0;
        }
    }

    /// Writes a session message now. `restart`: it is a `HELLO`, which restarts `seq` and makes
    /// frames queued for an earlier session stale. Returns the link epoch.
    fn write_control(&self, message: &[u8], restart: bool) -> Result<u64, String> {
        let mut link = lock(&self.link);
        if restart {
            link.seq = 0;
            link.epoch += 1;
        }
        let seq = link.seq;
        link.seq = seq.wrapping_add(1);
        let epoch = link.epoch;
        let writer = link.writer.as_mut().ok_or("the port is closed")?;
        writer.write(&encode(message[0], seq, &message[1..]))?;
        Ok(epoch)
    }

    /// No session: nothing more is sent, and what waits is dropped.
    fn deactivate(&self) {
        let mut out = lock(&self.out);
        out.active = None;
        out.queue.clear();
        out.transport = None;
        out.meters = None;
    }
}

/// How a session on an open port ended.
enum Ended {
    /// The host ended it (setting, disconnect, quit): `BYE` was sent.
    ByHost,
    /// A probed port did not answer `HELLO` in time.
    NoAnswer,
    /// The device has another major version.
    Mismatch,
    /// The port failed, the device said `BYE`, or `PONG` stopped coming.
    Lost(String),
    /// The device restarts to update its firmware (`BYE FIRMWARE_UPDATE`, or the port went away
    /// after it reported `FLASHING`).
    Updating,
}

fn session_loop(shared: Arc<Shared>) {
    loop {
        shared.check_update_timeout();
        let generation = {
            let mut control = lock(&shared.control);
            while !control.shutdown && !control.wanted(shared.options.forced_off) {
                control = shared.control_changed.wait(control).unwrap_or_else(|poisoned| poisoned.into_inner());
            }
            if control.shutdown {
                return;
            }
            control.generation
        };
        let explicit = lock(&shared.control).settings.port.clone();
        // (port, probe it, the model its USB ids name)
        let candidates: Vec<(String, bool, Option<Model>)> = match explicit {
            Some(path) => vec![(path, false, None)],
            None => {
                let found = shared.options.transport.discover();
                let identified: Vec<(String, bool, Option<Model>)> = found.identified.iter().map(|path| (path.clone(), false, found.model_of(path))).collect();
                identified.into_iter().chain(found.unidentified.into_iter().filter(|path| is_usb_modem(path)).map(|path| (path, true, None))).collect()
            }
        };
        let mut last_error = None;
        let mut settle = false;
        if candidates.is_empty() {
            last_error = Some(format!("No Polyend Tracker found (USB {}). Connect it and start the controller firmware.", crate::model::usb_ids_text()));
        }
        for (path, probe, usb_model) in candidates {
            if shared.must_end(generation).is_some() {
                break;
            }
            let connection = match shared.options.transport.open(&path) {
                Ok(connection) => connection,
                Err(error) => {
                    last_error = Some(format!("The Polyend Tracker port could not be opened: {error}"));
                    continue;
                }
            };
            match run_port(&shared, &path, connection, probe, usb_model, generation) {
                Ended::ByHost => {
                    last_error = None;
                    break;
                }
                Ended::NoAnswer => {
                    last_error = Some(format!("{path} did not answer as a Polyend Tracker."));
                    continue;
                }
                Ended::Mismatch => {
                    last_error = None;
                    break;
                }
                Ended::Lost(error) => {
                    (shared.options.log)(&error);
                    last_error = Some(error);
                    break;
                }
                Ended::Updating => {
                    (shared.options.log)("the Tracker restarts to update its firmware");
                    last_error = None;
                    settle = true;
                    break;
                }
            }
        }
        if let Some(error) = last_error {
            shared.update(|control| {
                // While the device restarts into its new firmware, its absence is no error.
                if control.wanted(shared.options.forced_off) && control.status.state.is_none() {
                    control.status.error = Some(error);
                }
            });
        }
        shared.pause(if settle { shared.options.update_settle.max(shared.options.discovery_interval) } else { shared.options.discovery_interval }, generation);
    }
}

/// Runs sessions on an open port until it is closed.
fn run_port(shared: &Arc<Shared>, path: &str, connection: Connection, probe: bool, usb_model: Option<Model>, generation: u64) -> Ended {
    let Connection { mut reader, writer } = connection;
    {
        let mut link = lock(&shared.link);
        link.writer = Some(writer);
        link.failed = None;
    }
    shared.update(|control| {
        control.port_open = true;
        control.status.port = Some(path.to_string());
    });
    // One zero byte ends whatever partial frame the device may hold.
    let flushed = {
        let mut link = lock(&shared.link);
        link.writer.as_mut().map(|writer| writer.write(&[0]))
    };
    let ended = match flushed {
        Some(Err(error)) => Ended::Lost(format!("The Polyend Tracker port failed: {error}")),
        _ => sessions(shared, reader.as_mut(), probe, usb_model, generation),
    };
    let reason = match &ended {
        Ended::ByHost => "the connection was closed".to_string(),
        Ended::NoAnswer => "the port did not answer".to_string(),
        Ended::Mismatch => "protocol version mismatch".to_string(),
        Ended::Lost(error) => error.clone(),
        Ended::Updating => "the Tracker restarts".to_string(),
    };
    let ended = match ended {
        Ended::Lost(_) | Ended::Updating if shared.firmware_session_ended(matches!(ended, Ended::Updating), &reason) => Ended::Updating,
        Ended::Lost(error) => Ended::Lost(error),
        other => {
            shared.firmware_session_ended(false, &reason);
            other
        }
    };
    if let Ended::ByHost = ended {
        let reason = shared.must_end(generation).unwrap_or(bye_reason::QUIT);
        if lock(&shared.control).status.connected {
            let _ = shared.write_control(&messages::bye(reason), false);
        }
    }
    shared.deactivate();
    lock(&shared.link).writer = None;
    drop(reader);
    shared.update(|control| {
        control.port_open = false;
        control.status.connected = false;
        control.status.port = control.settings.port.clone();
    });
    ended
}

/// Puts the device and what is known about its model into the status.
fn set_device(status: &mut Status, info: DeviceInfo, usb_model: Option<Model>) {
    let identity = Identity::of(&info.fw_version, usb_model);
    status.model = identity.model;
    status.model_name = identity.model.map(|model| model.name().to_string());
    status.usb_model = identity.usb_model;
    status.model_note = identity.note;
    status.device = Some(info);
}

fn sessions(shared: &Arc<Shared>, reader: &mut dyn PortReader, probe: bool, usb_model: Option<Model>, generation: u64) -> Ended {
    let options = &shared.options;
    let hello = messages::hello(&options.host_name, &options.host_version);
    let opened = Instant::now();
    let mut decoder = Decoder::new();
    let mut buffer = vec![0u8; 4096];
    let mut token: u32 = 0;
    loop {
        // Handshake: HELLO until HELLO_ACK.
        shared.deactivate();
        let mut last_hello: Option<Instant> = None;
        let mut epoch = 0;
        let info = loop {
            if shared.must_end(generation).is_some() {
                return Ended::ByHost;
            }
            if probe && opened.elapsed() >= options.probe_timeout {
                return Ended::NoAnswer;
            }
            if last_hello.is_none_or(|at| at.elapsed() >= options.hello_interval) {
                match shared.write_control(&hello, true) {
                    Ok(new_epoch) => epoch = new_epoch,
                    Err(error) => return Ended::Lost(format!("The Polyend Tracker port failed: {error}")),
                }
                last_hello = Some(Instant::now());
            }
            let count = match reader.read(&mut buffer, options.read_tick) {
                Ok(count) => count,
                Err(error) => return Ended::Lost(format!("The Polyend Tracker was disconnected: {error}")),
            };
            let mut ack = None;
            let mut forwarded = Vec::new();
            for result in decoder.feed(&buffer[..count]) {
                // Before HELLO_ACK, frames that do not decode are noise from an earlier session.
                let Ok(frame) = result else { continue };
                match frame.msg_id {
                    msg::HELLO_ACK => ack = DeviceInfo::parse(&frame.payload),
                    msg::PONG => {}
                    _ if ack.is_none() && !probe => forwarded.push(to_hex(&frame.message())),
                    _ => {}
                }
            }
            if !forwarded.is_empty() {
                let session = lock(&shared.control).status.session;
                (options.events)("polyend.frames", json!({ "session": session, "frames": forwarded }));
            }
            if let Some(info) = ack {
                break info;
            }
        };
        if info.proto_major != PROTO_MAJOR {
            let error = format!(
                "The Polyend Tracker's firmware speaks protocol {}.{}; this SuperTracker speaks {}.{}. Update the firmware or SuperTracker.",
                info.proto_major,
                info.proto_minor,
                PROTO_MAJOR,
                crate::ids::PROTO_MINOR
            );
            (options.log)(&error);
            shared.update(|control| {
                control.halted = true;
                control.status.connected = false;
                control.status.error = Some(error);
                set_device(&mut control.status, info, usb_model);
            });
            return Ended::Mismatch;
        }
        // The session runs.
        {
            let mut out = lock(&shared.out);
            out.active = Some(epoch);
            out.max_payload = (info.max_payload as usize).min(MAX_PAYLOAD);
        }
        shared.update(|control| {
            control.status.session = control.status.session.wrapping_add(1);
            control.status.connected = true;
            control.status.error = None;
            set_device(&mut control.status, info.clone(), usb_model);
            control.status.state = None;
        });
        if let Some(note) = lock(&shared.control).status.model_note.clone() {
            (options.log)(&note);
        }
        shared.firmware_reconnected(&info);
        let session = lock(&shared.control).status.session;
        let mut last_pong = Instant::now();
        let mut last_ping: Option<Instant> = None;
        let restart = loop {
            if shared.must_end(generation).is_some() {
                return Ended::ByHost;
            }
            if let Some(error) = lock(&shared.link).failed.take() {
                return Ended::Lost(format!("The Polyend Tracker port failed: {error}"));
            }
            if last_pong.elapsed() >= options.pong_timeout {
                return Ended::Lost(format!("The Polyend Tracker stopped answering (no PONG for {} ms).", options.pong_timeout.as_millis()));
            }
            if last_ping.is_none_or(|at| at.elapsed() >= options.ping_interval) {
                token = token.wrapping_add(1);
                if let Err(error) = shared.write_control(&messages::ping(token), false) {
                    return Ended::Lost(format!("The Polyend Tracker port failed: {error}"));
                }
                last_ping = Some(Instant::now());
            }
            let count = match reader.read(&mut buffer, options.read_tick) {
                Ok(count) => count,
                Err(error) => return Ended::Lost(format!("The Polyend Tracker was disconnected: {error}")),
            };
            let mut forwarded = Vec::new();
            let mut restart = None;
            let mut bye = None;
            let mut file = Vec::new();
            let transfer = count > 0 && shared.transfer_running();
            for result in decoder.feed(&buffer[..count]) {
                match result {
                    Ok(frame) => match frame.msg_id {
                        msg::PONG => last_pong = Instant::now(),
                        msg::HELLO_ACK => {}
                        // The transfer's own answers.
                        msg::FILE_STATUS if transfer => file.push((frame.msg_id, frame.payload)),
                        // The project import's answers: never the page's.
                        msg::TP_LIST | msg::TP_STATUS | msg::TP_DATA | msg::CARD_DIR | msg::CARD_DATA => shared.import_frame(frame.msg_id, frame.payload),
                        id => {
                            if id == msg::ERROR && transfer {
                                file.push((id, frame.payload.clone()));
                            }
                            forwarded.push(to_hex(&frame.message()));
                            if id == msg::RESYNC {
                                restart.get_or_insert_with(|| "the device asked for RESYNC".to_string());
                            } else if id == msg::BYE {
                                bye = Some(frame.payload.first().copied().unwrap_or(0));
                            }
                        }
                    },
                    Err(error) => {
                        restart.get_or_insert_with(|| format!("received {error}"));
                    }
                }
            }
            if !forwarded.is_empty() {
                (options.events)("polyend.frames", json!({ "session": session, "frames": forwarded }));
            }
            shared.firmware_step(session, &file);
            if let Some(reason) = bye {
                if reason == bye_reason::FIRMWARE_UPDATE {
                    return Ended::Updating;
                }
                return Ended::Lost(format!("The Polyend Tracker ended the session (BYE {reason})."));
            }
            if let Some(reason) = restart {
                break reason;
            }
        };
        (options.log)(&format!("new session: {restart}"));
        shared.firmware_session_ended(false, &restart);
        decoder.reset();
        shared.update(|control| control.status.connected = false);
    }
}

fn write_loop(shared: Arc<Shared>) {
    loop {
        let (epoch, batch) = {
            let mut out = lock(&shared.out);
            loop {
                if shared.stopping.load(Ordering::SeqCst) {
                    return;
                }
                if out.active.is_some() && (!out.queue.is_empty() || out.transport.is_some() || out.meters.is_some()) {
                    break;
                }
                out = shared.out_changed.wait(out).unwrap_or_else(|poisoned| poisoned.into_inner());
            }
            let mut batch: Vec<Vec<u8>> = out.queue.drain(..).collect();
            batch.extend(out.transport.take());
            batch.extend(out.meters.take());
            (out.active.unwrap_or(0), batch)
        };
        let mut link = lock(&shared.link);
        if link.epoch != epoch || link.writer.is_none() {
            continue;
        }
        let mut bytes = Vec::new();
        for message in &batch {
            let seq = link.seq;
            link.seq = seq.wrapping_add(1);
            bytes.extend(encode(message[0], seq, &message[1..]));
        }
        let result = link.writer.as_mut().map(|writer| writer.write(&bytes));
        if let Some(Err(error)) = result {
            link.failed = Some(error);
        }
    }
}

/// A 1 ms system timer while it lives (Windows: `timeBeginPeriod`/`timeEndPeriod`; elsewhere
/// timed waits are precise already and this does nothing).
struct FineTimer;

impl FineTimer {
    fn new() -> FineTimer {
        // SAFETY: no preconditions; undone in Drop.
        #[cfg(windows)]
        unsafe {
            windows_sys::Win32::Media::timeBeginPeriod(1);
        }
        FineTimer
    }
}

impl Drop for FineTimer {
    fn drop(&mut self) {
        // SAFETY: matches the call in `new`.
        #[cfg(windows)]
        unsafe {
            windows_sys::Win32::Media::timeEndPeriod(1);
        }
    }
}
