//! Firmware update over the link (`docs/polyend/PROTOCOL.md` section 9, "Firmware update over the
//! link"; firmware 0.1.1 and later): the checks of a `.ptf` file before it is sent, CRC-32, the
//! choice of the newest file in a folder, the device's `FileError` texts, and the host half of the
//! transfer as a state machine ([`Transfer`]) that the service's reading thread drives.
//!
//! The transfer, step by step:
//!
//! 1. `FILE_BEGIN {kind FIRMWARE, size, crc32, name}`; the device answers `FILE_STATUS READY`
//!    (within [`Timings::ready`]).
//! 2. `FILE_DATA {offset, data}` chunks in order, at most `limits.fileChunk` bytes each (less when
//!    the device's `maxPayload` is smaller), at most `limits.fileWindow` of them unacknowledged.
//!    Every `FILE_STATUS PROGRESS {received}` acknowledges the chunks that end at or before
//!    `received`. No progress for [`Timings::progress`]: `FILE_ABORT` and an error.
//! 3. `FILE_END {action}`; the device re-reads and checks the file and answers `STORED` (within
//!    [`Timings::stored`]).
//! 4. With `action` FLASH: `FLASHING` (or `CANCELLED` when a key was pressed during the device's
//!    countdown) within [`Timings::flash`]; then the device says `BYE FIRMWARE_UPDATE` and
//!    restarts into the boot loader. The service waits for it to come back (see `service.rs`).
//!    Neither within [`Timings::flash`]: `FILE_ABORT` (the device drops the flash request or the
//!    countdown, the file stays on the card) and an error.
//!
//! A device error is `FILE_STATUS ERROR` with a `FileError` in `error`, or an `ERROR` message about
//! one of the `FILE_*` messages (its `detail` is the `FileError`; firmware 0.1.0 answers
//! `ERROR UNKNOWN_MESSAGE` for `FILE_BEGIN`).

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::ids::{error_code, file_action, file_error, file_kind, file_state, msg, FILE_CHUNK, FILE_MAX_SIZE, FILE_NAME, FILE_WINDOW};
use crate::messages::put_str;
use crate::model::Model;
use crate::service::Error;

/// The prefix every firmware file name of the Original Tracker has (the stock boot loader's
/// naming). The Tracker+ and the Mini have their own: [`Model::file_prefix`].
pub const NAME_PREFIX: &str = "PolyendTrac";
/// The prefix of the Original Tracker's controller firmware files,
/// `PolyendTracker_STC_<version>.ptf`. The Tracker+ and the Mini have their own
/// (`TrackerPlus_STC_`, `TrackerMini_STC_`): [`Model::controller_prefix`]. A folder is searched
/// for the files of the connected device's model.
pub const CONTROLLER_PREFIX: &str = "PolyendTracker_STC_";
/// The Intel HEX end-of-file record every firmware image ends with.
pub const HEX_END: &str = ":00000001FF";

/// CRC-32 as IEEE 802.3 and zlib compute it (reflected polynomial 0xEDB88320, initial value and
/// final xor 0xFFFFFFFF). Check value: `crc32(b"123456789") == 0xCBF43926`.
pub fn crc32(data: &[u8]) -> u32 {
    static TABLE: std::sync::OnceLock<[u32; 256]> = std::sync::OnceLock::new();
    let table = TABLE.get_or_init(|| {
        let mut table = [0u32; 256];
        for (index, entry) in table.iter_mut().enumerate() {
            let mut value = index as u32;
            for _ in 0..8 {
                value = if value & 1 != 0 { 0xEDB8_8320 ^ (value >> 1) } else { value >> 1 };
            }
            *entry = value;
        }
        table
    });
    !data.iter().fold(!0u32, |crc, byte| table[((crc ^ *byte as u32) & 0xFF) as usize] ^ (crc >> 8))
}

/// What happens once the file is stored on the card.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FirmwareAction {
    /// Keep it in `/Firmware/` on the card; nothing else.
    Store,
    /// Start the Tracker's own update with it (after its 5 second countdown).
    Flash,
}

impl FirmwareAction {
    fn wire(self) -> u8 {
        match self {
            FirmwareAction::Store => file_action::STORE,
            FirmwareAction::Flash => file_action::FLASH,
        }
    }
}

/// Payload of `polyend.firmwareUpdate`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct FirmwareUpdate {
    /// A `.ptf` file, or a folder (the newest `PolyendTracker_STC_*.ptf` in it is sent). Absent:
    /// the folder of the setting `polyend.firmwareDir`.
    pub path: Option<String>,
    /// Start the Tracker's update once the file is stored (default true); false only stores it.
    pub flash: Option<bool>,
}

/// Result of `polyend.firmwareUpdate`: the transfer started; its progress arrives as
/// `polyend.firmware` events.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct FirmwareStarted {
    /// Always true.
    pub started: bool,
    /// The file name sent (the name it gets on the card).
    pub name: String,
    /// Its size in bytes.
    pub size: usize,
    /// The file that is sent.
    pub path: String,
}

/// A firmware file that passed the local checks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FirmwareFile {
    /// The bare file name.
    pub name: String,
    /// The content.
    pub data: Vec<u8>,
    /// Its CRC-32.
    pub crc: u32,
}

/// Whether `name` is a name `model` takes: at most `limits.fileName` characters, starting with
/// the model's prefix (`PolyendTrac`, `TrackerPlus`, `TrackerMini`), ending `.ptf`, printable
/// ASCII without a path separator.
pub fn valid_name_for(name: &str, model: Model) -> bool {
    let prefix = model.file_prefix();
    name.len() <= FILE_NAME
        && name.starts_with(prefix)
        && name.len() > prefix.len() + 4
        && name.to_ascii_lowercase().ends_with(".ptf")
        && name.bytes().all(|byte| (0x20..0x7F).contains(&byte) && byte != b'/' && byte != b'\\')
}

/// Whether `name` is a name one of the Trackers takes ([`valid_name_for`] for any model).
pub fn valid_name(name: &str) -> bool {
    Model::ALL.iter().any(|model| valid_name_for(name, *model))
}

/// The model `fw_version` (of `HELLO_ACK`) names, or why no firmware is sent to that device: a
/// version text this host cannot tell the model from is refused, never guessed.
pub fn model_of_device(fw_version: &str) -> Result<Model, Error> {
    Model::from_fw_version(fw_version).map_err(|_| Error(crate::model::unknown_text(fw_version)))
}

/// Refuses a firmware file whose name is for another Tracker than the connected one.
pub fn check_model(name: &str, device: Model) -> Result<(), Error> {
    match Model::of_file_name(name) {
        Some(image) if image != device => Err(Error(format!("This image is for {}; the connected device is {}. ({name} was not sent.)", image.the(), device.a()))),
        _ => Ok(()),
    }
}

/// Whether `data` looks like an Intel HEX firmware image: it starts with `:` and ends with the
/// end-of-file record `:00000001FF` (optionally followed by white space).
pub fn looks_like_hex(data: &[u8]) -> bool {
    let end = data.iter().rposition(|byte| !byte.is_ascii_whitespace()).map_or(0, |last| last + 1);
    let body = &data[..end];
    data.first() == Some(&b':') && body.len() >= HEX_END.len() && body[body.len() - HEX_END.len()..].eq_ignore_ascii_case(HEX_END.as_bytes())
}

/// Checks that `data` is a whole Intel HEX image, record by record: every line is `:` and hex
/// digits, as long as its byte count says, of a known record type, and its checksum is right;
/// the end-of-file record is there once and is the last record. A truncated download, an edited
/// line or a file that merely starts and ends like one is refused here, before anything is sent
/// to the device. `Err` says what is wrong and on which line.
pub fn check_hex(data: &[u8]) -> Result<(), String> {
    let mut records = 0usize;
    let mut ended = false;
    for (index, line) in data.split(|byte| *byte == b'\n').enumerate() {
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        let number = index + 1;
        if line.iter().all(u8::is_ascii_whitespace) {
            continue;
        }
        if ended {
            return Err(format!("line {number} follows the end-of-file record"));
        }
        let Some(digits) = line.strip_prefix(b":") else {
            return Err(format!("line {number} does not start with ':'"));
        };
        if digits.len() < 10 || digits.len() % 2 != 0 || digits.len() > 10 + 2 * 255 {
            return Err(format!("line {number} is not a whole record"));
        }
        let mut sum = 0u8;
        let mut bytes = [0u8; 4];
        for (at, pair) in digits.chunks_exact(2).enumerate() {
            let nibble = |digit: u8| (digit as char).to_digit(16);
            let (Some(high), Some(low)) = (nibble(pair[0]), nibble(pair[1])) else {
                return Err(format!("line {number} has a character that is not a hex digit"));
            };
            let byte = (high * 16 + low) as u8;
            sum = sum.wrapping_add(byte);
            if at < 4 {
                bytes[at] = byte;
            }
        }
        let (count, kind) = (bytes[0] as usize, bytes[3]);
        if digits.len() != 10 + 2 * count {
            return Err(format!("line {number} has {} data bytes where its count says {count}", (digits.len() - 10) / 2));
        }
        if sum != 0 {
            return Err(format!("line {number} has a wrong checksum"));
        }
        // 00 data, 01 end of file, 02/04 address extension, 03/05 start address.
        let length_fits = match kind {
            0 => true,
            1 => count == 0,
            2 | 4 => count == 2,
            3 | 5 => count == 4,
            _ => return Err(format!("line {number} has the unknown record type {kind:02X}")),
        };
        if !length_fits {
            return Err(format!("line {number} has the wrong length for record type {kind:02X}"));
        }
        ended = kind == 1;
        records += 1;
    }
    match (records, ended) {
        (0, _) => Err("it has no records".to_string()),
        (_, false) => Err(format!("it does not end with the end-of-file record {HEX_END} (the file may be cut short)")),
        (1, true) => Err("it holds no data".to_string()),
        _ => Ok(()),
    }
}

/// `~/…` with the home folder.
pub fn expand_home(path: &str) -> PathBuf {
    match (path.strip_prefix("~/"), std::env::var_os("HOME")) {
        (Some(rest), Some(home)) => Path::new(&home).join(rest),
        _ => PathBuf::from(path),
    }
}

/// Reads and checks a firmware file: it exists, has 1..=`limits.fileMaxSize` bytes, a name one of
/// the Trackers takes and Intel HEX content.
pub fn load(path: &Path) -> Result<FirmwareFile, Error> {
    load_for(path, None)
}

/// [`load`] for the connected device's model: a file named for another Tracker is refused with a
/// message that names both. `None` (no device known): any Tracker's name passes.
pub fn load_for(path: &Path, device: Option<Model>) -> Result<FirmwareFile, Error> {
    let shown = path.display();
    let metadata = std::fs::metadata(path).map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => Error(format!("The firmware file {shown} does not exist.")),
        _ => Error(format!("The firmware file {shown} could not be read: {error}")),
    })?;
    if metadata.is_dir() {
        return Err(Error(format!("{shown} is a folder, not a firmware file.")));
    }
    let name = path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    if let Some(device) = device {
        check_model(&name, device)?;
    }
    if !device.map_or_else(|| valid_name(&name), |device| valid_name_for(&name, device)) {
        let prefix = device.map_or_else(|| Model::ALL.map(Model::file_prefix).join(", ").replacen(", TrackerMini", " or TrackerMini", 1), |device| device.file_prefix().to_string());
        return Err(Error(format!(
            "The Tracker only takes firmware files whose name starts with {prefix}, ends with .ptf and has at most {FILE_NAME} characters (this one is \"{name}\")."
        )));
    }
    if metadata.len() == 0 {
        return Err(Error(format!("The firmware file {name} is empty.")));
    }
    if metadata.len() > FILE_MAX_SIZE as u64 {
        return Err(Error(format!("The firmware file {name} has {} bytes; the Tracker takes at most {FILE_MAX_SIZE}.", metadata.len())));
    }
    let data = std::fs::read(path).map_err(|error| Error(format!("The firmware file {shown} could not be read: {error}")))?;
    if data.is_empty() || data.len() > FILE_MAX_SIZE {
        return Err(Error(format!("The firmware file {name} has {} bytes; the Tracker takes 1 to {FILE_MAX_SIZE}.", data.len())));
    }
    if !looks_like_hex(&data) {
        return Err(Error(format!("{name} is not a Polyend Tracker firmware image (Intel HEX text ending with {HEX_END}).")));
    }
    // Every record and checksum, before the file is offered to the device.
    if let Err(problem) = check_hex(&data) {
        return Err(Error(format!("{name} is damaged and was not sent: {problem}. Download or build the image again.")));
    }
    let crc = crc32(&data);
    Ok(FirmwareFile { name, data, crc })
}

/// The version in a controller firmware name of `model` (`PolyendTracker_STC_0.1.12.ptf`,
/// `TrackerPlus_STC_0.1.12.ptf` → `[0, 1, 12]`).
fn version_of(name: &str, model: Model) -> Vec<u64> {
    let middle = name.strip_prefix(model.controller_prefix()).and_then(|rest| rest.get(..rest.len().saturating_sub(4))).unwrap_or("");
    middle.split(|c: char| !c.is_ascii_digit()).filter(|part| !part.is_empty()).map(|part| part.parse().unwrap_or(u64::MAX)).collect()
}

/// The newest controller firmware file of `model` in `folder` (`PolyendTracker_STC_*.ptf`,
/// `TrackerPlus_STC_*.ptf` or `TrackerMini_STC_*.ptf`): the highest version in the name, then the
/// newest modification time. Files for the other Trackers in the same folder are passed over.
pub fn newest_in(folder: &Path, model: Model) -> Result<PathBuf, Error> {
    let prefix = model.controller_prefix();
    let entries = std::fs::read_dir(folder).map_err(|error| Error(format!("The firmware folder {} could not be read: {error}", folder.display())))?;
    let mut best: Option<(Vec<u64>, SystemTime, PathBuf)> = None;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.starts_with(prefix) || !name.to_ascii_lowercase().ends_with(".ptf") || !entry.file_type().is_ok_and(|kind| kind.is_file()) {
            continue;
        }
        let modified = entry.metadata().and_then(|metadata| metadata.modified()).unwrap_or(SystemTime::UNIX_EPOCH);
        let candidate = (version_of(&name, model), modified, entry.path());
        if best.as_ref().is_none_or(|current| (&candidate.0, candidate.1) > (&current.0, current.1)) {
            best = Some(candidate);
        }
    }
    best.map(|(_, _, path)| path).ok_or_else(|| {
        let others: Vec<&str> = Model::ALL.iter().filter(|other| **other != model && has_image(folder, **other)).map(|other| other.name()).collect();
        let hint = if others.is_empty() { String::new() } else { format!(" (It has firmware for the {}; the connected device is {}.)", others.join(" and the "), model.a()) };
        Error(format!("There is no {prefix}*.ptf file in {}.{hint}", folder.display()))
    })
}

/// Whether `folder` has a controller firmware file of `model`.
fn has_image(folder: &Path, model: Model) -> bool {
    std::fs::read_dir(folder).into_iter().flatten().flatten().any(|entry| {
        let name = entry.file_name().to_string_lossy().into_owned();
        name.starts_with(model.controller_prefix()) && name.to_ascii_lowercase().ends_with(".ptf")
    })
}

/// The text of a device `FileError` (the name rule as the Original Tracker's).
pub fn file_error_text(code: u8) -> String {
    file_error_text_for(code, Model::Original)
}

/// The text of a `FileError` of a device of `model`.
pub fn file_error_text_for(code: u8, model: Model) -> String {
    let prefix = model.file_prefix();
    match code {
        file_error::NO_CARD => "No SD card in the Tracker. Insert the card and try again.".into(),
        file_error::BAD_NAME => format!("The Tracker refused the file name (it must start with {prefix}, end with .ptf and have at most {FILE_NAME} characters)."),
        file_error::WRITE => "The Tracker's card is full or could not be written.".into(),
        file_error::CRC => "The file arrived damaged (checksum). Try again.".into(),
        file_error::BUSY => "A transfer is already running on the Tracker.".into(),
        file_error::TOO_LARGE => format!("The file is too large for the Tracker (at most {FILE_MAX_SIZE} bytes)."),
        file_error::SEQUENCE => "Part of the file was lost on the way (a chunk arrived out of order). Try again.".into(),
        file_error::NOT_FIRMWARE => "The Tracker says the file is not a firmware image.".into(),
        other => format!("The Tracker reported file error {other}."),
    }
}

/// The text for firmware that does not know the `FILE_*` messages.
pub const NOT_SUPPORTED: &str =
    "This Tracker's firmware cannot receive updates over USB: controller firmware 0.1.1 or later is needed. Flash 0.1.1 from the SD card once (Shift+Config, Firmware update).";

/// How long the transfer waits for the device.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Timings {
    /// For `READY` after `FILE_BEGIN` (5 s).
    pub ready: Duration,
    /// For progress while chunks are unacknowledged (5 s).
    pub progress: Duration,
    /// For `STORED` after `FILE_END` (30 s).
    pub stored: Duration,
    /// For `FLASHING` or `CANCELLED` after `STORED` (20 s; the device counts down 5 s).
    pub flash: Duration,
    /// The shortest time between two `sending` events (100 ms).
    pub event_interval: Duration,
}

impl Default for Timings {
    fn default() -> Self {
        Timings { ready: Duration::from_secs(5), progress: Duration::from_secs(5), stored: Duration::from_secs(30), flash: Duration::from_secs(20), event_interval: Duration::from_millis(100) }
    }
}

/// `5 s`, `0.3 s`.
pub fn seconds(duration: Duration) -> String {
    if duration.as_millis() % 1000 == 0 {
        format!("{} s", duration.as_secs())
    } else {
        format!("{:.1} s", duration.as_secs_f64())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    /// `FILE_BEGIN` not sent yet.
    Start,
    WaitReady,
    Sending,
    WaitStored,
    WaitFlashing,
}

/// What one step of the transfer asks the service to do.
#[derive(Debug, Default)]
pub(crate) struct Effects {
    /// Messages `[msgId, payload...]` for the outbound queue, in order.
    pub send: Vec<Vec<u8>>,
    /// `polyend.firmware` payloads, in order.
    pub events: Vec<Value>,
    /// The transfer is over (whatever the outcome).
    pub finished: bool,
    /// The device starts its update: the session ends and the device comes back with new firmware.
    pub flashing: bool,
}

/// The host half of one transfer.
#[derive(Debug)]
pub(crate) struct Transfer {
    name: String,
    data: Vec<u8>,
    crc: u32,
    action: FirmwareAction,
    /// The device it goes to (its texts name that model's keys and file names).
    model: Model,
    /// The session it belongs to; it fails when another one runs.
    pub session: u32,
    chunk: usize,
    window: usize,
    timings: Timings,
    phase: Phase,
    /// Bytes queued as `FILE_DATA`.
    queued: usize,
    /// Bytes the device confirmed.
    acked: usize,
    /// End offsets of the chunks sent and not yet acknowledged.
    in_flight: VecDeque<usize>,
    deadline: Instant,
    last_event: Option<Instant>,
    abort: bool,
}

impl Transfer {
    /// `max_payload`: the device's largest payload; a chunk is at most that minus the offset field.
    pub fn new(file: FirmwareFile, action: FirmwareAction, model: Model, session: u32, max_payload: usize, timings: Timings, now: Instant) -> Transfer {
        let chunk = FILE_CHUNK.min(max_payload.saturating_sub(4)).max(1);
        Transfer {
            name: file.name,
            data: file.data,
            crc: file.crc,
            action,
            model,
            session,
            chunk,
            window: FILE_WINDOW.max(1),
            timings,
            phase: Phase::Start,
            queued: 0,
            acked: 0,
            in_flight: VecDeque::new(),
            deadline: now,
            last_event: None,
            abort: false,
        }
    }

    /// The file name.
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Whether it is waiting for the device's countdown (the file is stored).
    pub fn awaiting_flash(&self) -> bool {
        self.phase == Phase::WaitFlashing
    }

    /// Asks for the transfer to be dropped at the next step.
    pub fn request_abort(&mut self) {
        self.abort = true;
    }

    /// A `polyend.firmware` payload.
    pub fn event(&self, state: &str, error: Option<String>) -> Value {
        let total = self.data.len();
        let sent = if matches!(self.phase, Phase::WaitStored | Phase::WaitFlashing) || state == "stored" { total } else { self.acked };
        let mut event = json!({
            "state": state,
            "name": self.name,
            "flash": self.action == FirmwareAction::Flash,
            "sent": sent,
            "total": total,
            "percent": if total == 0 { 100 } else { (sent as u64 * 100 / total as u64) as u8 },
        });
        if let Some(error) = error {
            event["error"] = json!(error);
        }
        event
    }

    fn fail(&mut self, effects: &mut Effects, error: String, abort: bool) {
        if abort {
            effects.send.push(vec![msg::FILE_ABORT]);
        }
        effects.events.push(self.event("error", Some(error)));
        effects.finished = true;
    }

    /// Sends what may be sent, checks the timeouts and an abort request.
    pub fn poll(&mut self, now: Instant, effects: &mut Effects) {
        if effects.finished {
            return;
        }
        if self.abort {
            if self.phase != Phase::Start {
                effects.send.push(vec![msg::FILE_ABORT]);
            }
            let mut event = self.event("cancelled", None);
            event["reason"] = json!(if self.phase == Phase::WaitFlashing { "The update was cancelled; the file stays on the Tracker's card." } else { "The transfer was cancelled." });
            effects.events.push(event);
            effects.finished = true;
            return;
        }
        match self.phase {
            Phase::Start => {
                let mut begin = vec![msg::FILE_BEGIN, file_kind::FIRMWARE];
                begin.extend_from_slice(&(self.data.len() as u32).to_le_bytes());
                begin.extend_from_slice(&self.crc.to_le_bytes());
                put_str(&mut begin, &self.name);
                effects.send.push(begin);
                self.phase = Phase::WaitReady;
                self.deadline = now + self.timings.ready;
            }
            Phase::WaitReady if now >= self.deadline => {
                self.fail(effects, format!("The Tracker did not answer the transfer request within {}. {NOT_SUPPORTED}", seconds(self.timings.ready)), true)
            }
            Phase::Sending => {
                while self.in_flight.len() < self.window && self.queued < self.data.len() {
                    let end = (self.queued + self.chunk).min(self.data.len());
                    let mut message = Vec::with_capacity(5 + end - self.queued);
                    message.push(msg::FILE_DATA);
                    message.extend_from_slice(&(self.queued as u32).to_le_bytes());
                    message.extend_from_slice(&self.data[self.queued..end]);
                    effects.send.push(message);
                    self.in_flight.push_back(end);
                    self.queued = end;
                }
                if !self.in_flight.is_empty() && now >= self.deadline {
                    let error = format!("The Tracker stopped confirming the file after {} of {} bytes (nothing for {}). The transfer was aborted.", self.acked, self.data.len(), seconds(self.timings.progress));
                    self.fail(effects, error, true);
                }
            }
            Phase::WaitStored if now >= self.deadline => {
                self.fail(effects, format!("The Tracker did not confirm the stored file within {}.", seconds(self.timings.stored)), true)
            }
            // FILE_ABORT: a countdown that starts late, or a flash request the device kept without starting it
            // (firmware 0.1.1 while it is not synced yet), must not flash after the host gave up.
            Phase::WaitFlashing if now >= self.deadline => self.fail(
                effects,
                format!(
                    "The file is on the Tracker's card, but the Tracker did not start its update within {}. Start it on the Tracker: {}, Firmware update.",
                    seconds(self.timings.flash),
                    self.model.device_keys()
                ),
                true,
            ),
            _ => {}
        }
    }

    /// A `FILE_STATUS` from the device.
    pub fn on_status(&mut self, payload: &[u8], now: Instant, effects: &mut Effects) {
        if payload.len() < 2 {
            return;
        }
        let (state, error) = (payload[0], payload[1]);
        let received = payload.get(2..6).map_or(0, |bytes| u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize);
        match state {
            file_state::ERROR => {
                effects.events.push(self.event("error", Some(file_error_text_for(error, self.model))));
                effects.finished = true;
            }
            file_state::READY if self.phase == Phase::WaitReady => {
                self.phase = Phase::Sending;
                self.deadline = now + self.timings.progress;
                effects.events.push(self.event("sending", None));
                self.last_event = Some(now);
                self.poll(now, effects);
            }
            file_state::PROGRESS if self.phase == Phase::Sending => {
                if received > self.queued {
                    let error = format!("The Tracker confirmed {received} bytes but only {} were sent. The transfer was aborted.", self.queued);
                    self.fail(effects, error, true);
                    return;
                }
                if received > self.acked {
                    self.acked = received;
                    self.deadline = now + self.timings.progress;
                }
                while self.in_flight.front().is_some_and(|end| *end <= self.acked) {
                    self.in_flight.pop_front();
                }
                if self.acked == self.data.len() {
                    effects.send.push(vec![msg::FILE_END, self.action.wire()]);
                    self.phase = Phase::WaitStored;
                    self.deadline = now + self.timings.stored;
                    effects.events.push(self.event("verifying", None));
                    self.last_event = Some(now);
                    return;
                }
                if self.last_event.is_none_or(|at| now.duration_since(at) >= self.timings.event_interval) {
                    effects.events.push(self.event("sending", None));
                    self.last_event = Some(now);
                }
                self.poll(now, effects);
            }
            file_state::STORED if self.phase == Phase::WaitStored => {
                effects.events.push(self.event("stored", None));
                match self.action {
                    FirmwareAction::Store => {
                        effects.events.push(self.event("done", None));
                        effects.finished = true;
                    }
                    FirmwareAction::Flash => {
                        self.phase = Phase::WaitFlashing;
                        self.deadline = now + self.timings.flash;
                    }
                }
            }
            file_state::FLASHING if self.phase == Phase::WaitFlashing => self.flashing(effects),
            file_state::CANCELLED if matches!(self.phase, Phase::WaitFlashing | Phase::WaitStored) => {
                let mut event = self.event("cancelled", None);
                event["reason"] = json!("The update was cancelled on the Tracker; the file stays on its card.");
                effects.events.push(event);
                effects.finished = true;
            }
            _ => {}
        }
    }

    /// The device starts its update (`FLASHING`, or `BYE FIRMWARE_UPDATE` while waiting for it).
    pub fn flashing(&mut self, effects: &mut Effects) {
        effects.events.push(self.event("flashing", None));
        effects.finished = true;
        effects.flashing = true;
    }

    /// An `ERROR` from the device about message `msg_id`: returns false when it is not about the
    /// transfer.
    pub fn on_error(&mut self, payload: &[u8], effects: &mut Effects) -> bool {
        let (Some(&code), Some(&about)) = (payload.first(), payload.get(1)) else { return false };
        if !(msg::FILE_BEGIN..=msg::FILE_ABORT).contains(&about) {
            return false;
        }
        let detail = payload.get(2..4).map_or(0, |bytes| u16::from_le_bytes([bytes[0], bytes[1]]));
        let text = if code == error_code::UNKNOWN_MESSAGE {
            NOT_SUPPORTED.to_string()
        } else if detail != 0 && detail <= u8::MAX as u16 {
            file_error_text_for(detail as u8, self.model)
        } else {
            format!("The Tracker refused the transfer (error {code} about message {about}).")
        };
        effects.events.push(self.event("error", Some(text)));
        effects.finished = true;
        true
    }

    /// The session ended before the transfer did.
    pub fn on_session_end(&mut self, reason: &str, effects: &mut Effects) {
        let text = match self.phase {
            Phase::WaitFlashing => format!("The connection to the Tracker ended before it started its update ({reason}). The file is on its card."),
            _ => format!("The connection to the Tracker ended during the transfer ({reason})."),
        };
        effects.events.push(self.event("error", Some(text)));
        effects.finished = true;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc32_is_the_zlib_one() {
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
        assert_eq!(crc32(b""), 0);
        assert_eq!(crc32(b"The quick brown fox jumps over the lazy dog"), 0x414F_A339);
    }

    #[test]
    fn names_hex_and_versions() {
        assert!(valid_name("PolyendTracker_STC_0.1.1.ptf"));
        assert!(valid_name("PolyendTrack_1.8.0.PTF"));
        assert!(!valid_name("PolyendTracker_STC_0.1.1_and_more_text.ptf"), "too long");
        assert!(!valid_name("Tracker_0.1.1.ptf"));
        assert!(!valid_name("PolyendTracker_STC_0.1.1.hex"));
        assert!(!valid_name("PolyendTrac.ptf"));
        assert!(looks_like_hex(b":100000000102\r\n:00000001FF\r\n"));
        assert!(looks_like_hex(b":00000001ff"));
        assert!(!looks_like_hex(b"\x7fELF:00000001FF"));
        assert!(!looks_like_hex(b":10000000\n"));
        assert_eq!(version_of("PolyendTracker_STC_0.1.12.ptf", Model::Original), vec![0, 1, 12]);
        assert_eq!(version_of("PolyendTracker_STC_beta.ptf", Model::Original), Vec::<u64>::new());
        assert!(version_of("PolyendTracker_STC_0.1.12.ptf", Model::Original) > version_of("PolyendTracker_STC_0.1.9.ptf", Model::Original));
        assert_eq!(version_of("TrackerPlus_STC_0.1.10.ptf", Model::Plus), vec![0, 1, 10]);
        assert!(version_of("TrackerMini_STC_0.1.10.ptf", Model::Mini) > version_of("TrackerMini_STC_0.1.8.ptf", Model::Mini));
    }

    #[test]
    fn every_model_takes_only_its_own_names() {
        for (name, model) in [("PolyendTracker_STC_0.1.8.ptf", Model::Original), ("TrackerPlus_STC_0.1.8.ptf", Model::Plus), ("TrackerMini_STC_0.1.8.ptf", Model::Mini)] {
            assert!(valid_name(name), "{name}");
            for device in Model::ALL {
                assert_eq!(valid_name_for(name, device), device == model, "{name} on {device:?}");
                assert_eq!(check_model(name, device).is_ok(), device == model, "{name} on {device:?}");
            }
        }
        // Stock firmware names.
        assert!(valid_name_for("PolyendTrack_1.8.0.ptf", Model::Original));
        assert!(valid_name_for("TrackerPlus_CE_1.0.0.ptf", Model::Plus) && valid_name_for("TrackerMini_2.1.0.ptf", Model::Mini));
        assert!(!valid_name_for("TrackerMini.ptf", Model::Mini) && !valid_name("Tracker_0.1.1.ptf"));
        assert_eq!(
            check_model("TrackerMini_STC_0.1.8.ptf", Model::Original).unwrap_err().0,
            "This image is for the Tracker Mini; the connected device is an original Tracker. (TrackerMini_STC_0.1.8.ptf was not sent.)"
        );
        assert_eq!(
            check_model("PolyendTracker_STC_0.1.8.ptf", Model::Plus).unwrap_err().0,
            "This image is for the original Tracker; the connected device is a Tracker+. (PolyendTracker_STC_0.1.8.ptf was not sent.)"
        );
        assert!(check_model("TrackerPlus_STC_0.1.8.ptf", Model::Mini).unwrap_err().0.starts_with("This image is for the Tracker+; the connected device is a Tracker Mini."));
        // A name no Tracker takes is the name check's business, not a mismatch.
        assert!(check_model("firmware.ptf", Model::Mini).is_ok());
    }

    #[test]
    fn the_device_model_comes_from_its_firmware_version() {
        assert_eq!(model_of_device("0.1.8"), Ok(Model::Original));
        assert_eq!(model_of_device("0.1.8-plus"), Ok(Model::Plus));
        assert_eq!(model_of_device("0.1.8-mini"), Ok(Model::Mini));
        let refused = model_of_device("0.1.8-pro").unwrap_err().0;
        assert!(refused.contains("\"0.1.8-pro\"") && refused.contains("no firmware is sent to it over USB"), "{refused}");
        assert!(model_of_device("").is_err() && model_of_device("nightly").is_err());
    }
}
