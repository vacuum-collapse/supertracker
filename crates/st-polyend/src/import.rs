//! Importing a project from the Tracker's card (protocol 1.7, firmware 0.2.0 on the Original
//! Tracker; `docs/polyend/PROJECT_IMPORT.md`): the `TP_*` messages, the reader of one item
//! ([`ItemReader`]), the step data of a pattern, the check of a sample, and the import itself.
//!
//! The Tracker reads its own project and describes it; this module asks for the pieces and checks
//! them. It knows nothing about the files on the card.
//!
//! 1. `TP_LIST_REQ {start}` until `TP_LIST` has given `total` names ([`list`]).
//! 2. `TP_OPEN {name}`; the device answers `TP_STATUS OPEN` (or `ERROR` with an `ImportError`).
//! 3. Every item is read with `TP_READ {req, kind, index, offset}` from offset 0 upwards, a few
//!    slices at a time ([`ImportTimings::window`]). The device answers each with one `TP_DATA`.
//!    A slice that is not answered within [`ImportTimings::slice`], or answered `READ_ERROR`, is
//!    asked for again, [`ImportTimings::retries`] times. Answers may come in any order and more
//!    than once: a slice nobody waits for is dropped.
//! 4. `INFO` and every `INSTRUMENT` are JSON, every `PATTERN` is step data that is decoded here,
//!    every `SAMPLE` is written as a WAV file when it is one (RIFF/WAVE); if not, the instrument
//!    is reported as missing its sample.
//! 5. `TP_CLOSE`, whatever the outcome.
//!
//! The requests go through the service's outbound queue like the page's frames, one small frame
//! each, so the playhead and the meters keep their own path.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::{json, Map, Value};

use crate::ids::{import_error, import_kind, import_list_flags, import_read_status, import_state, msg, IMPORT_CHUNK};
use crate::messages::put_str;
use crate::service::Error;

/// The text for a device that cannot do it.
pub const NOT_SUPPORTED: &str = "Importing a project from the Tracker's card needs controller firmware 0.2.0 or later on an Original Tracker.";

/// The bytes of a `TP_DATA` payload before its `data`.
const DATA_HEADER: usize = 14;
/// The largest `INFO` item.
const MAX_INFO: usize = 4 << 20;
/// The largest `PATTERN` item.
const MAX_PATTERN: usize = 4 << 20;
/// The largest `INSTRUMENT` item.
const MAX_INSTRUMENT: usize = 1 << 20;
/// The largest `SAMPLE` item.
const MAX_SAMPLE: usize = 512 << 20;
/// The most patterns or instruments one project description may list.
const MAX_ITEMS: usize = 4096;

/// `[TP_LIST_REQ, start]`.
pub fn list_req(start: u16) -> Vec<u8> {
    let mut message = vec![msg::TP_LIST_REQ];
    message.extend_from_slice(&start.to_le_bytes());
    message
}

/// `[TP_OPEN, name]`; an empty name opens the working copy.
pub fn open(name: &str) -> Vec<u8> {
    let mut message = vec![msg::TP_OPEN];
    put_str(&mut message, name);
    message
}

/// `[TP_READ, req, kind, index, offset]`.
pub fn read(req: u16, kind: u8, index: u16, offset: u32) -> Vec<u8> {
    let mut message = vec![msg::TP_READ];
    message.extend_from_slice(&req.to_le_bytes());
    message.push(kind);
    message.extend_from_slice(&index.to_le_bytes());
    message.extend_from_slice(&offset.to_le_bytes());
    message
}

/// `[TP_CLOSE]`.
pub fn close() -> Vec<u8> {
    vec![msg::TP_CLOSE]
}

fn u16_at(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes([*bytes.get(at)?, *bytes.get(at + 1)?]))
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes([*bytes.get(at)?, *bytes.get(at + 1)?, *bytes.get(at + 2)?, *bytes.get(at + 3)?]))
}

/// A `TP_LIST`: one part of the list of the card's projects.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct List {
    /// The position of `names[0]` in the whole list.
    pub start: u16,
    /// How many projects the card has.
    pub total: u16,
    /// `ImportListFlags` bits.
    pub flags: u8,
    /// Folder names.
    pub names: Vec<String>,
}

impl List {
    /// Decodes a `TP_LIST` payload. Trailing bytes are ignored.
    pub fn parse(payload: &[u8]) -> Option<List> {
        let start = u16_at(payload, 0)?;
        let total = u16_at(payload, 2)?;
        let flags = *payload.get(4)?;
        let count = *payload.get(5)? as usize;
        let mut at = 6;
        let mut names = Vec::with_capacity(count);
        for _ in 0..count {
            let length = *payload.get(at)? as usize;
            names.push(String::from_utf8_lossy(payload.get(at + 1..at + 1 + length)?).into_owned());
            at += 1 + length;
        }
        Some(List { start, total, flags, names })
    }

    /// `[TP_LIST, start, total, flags, names]` (the fake device sends it).
    pub fn message(&self) -> Vec<u8> {
        let mut message = vec![msg::TP_LIST];
        message.extend_from_slice(&self.start.to_le_bytes());
        message.extend_from_slice(&self.total.to_le_bytes());
        message.push(self.flags);
        message.push(self.names.len().min(255) as u8);
        for name in self.names.iter().take(255) {
            put_str(&mut message, name);
        }
        message
    }
}

/// A `TP_STATUS`: whether a project is open on the device.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ProjectStatus {
    /// `ImportState`.
    pub state: u8,
    /// `ImportError`.
    pub error: u8,
    /// For `UNREADABLE`: the `ImportKind` of the item that could not be read.
    pub detail: u16,
}

impl ProjectStatus {
    /// Decodes a `TP_STATUS` payload.
    pub fn parse(payload: &[u8]) -> Option<ProjectStatus> {
        Some(ProjectStatus { state: *payload.first()?, error: *payload.get(1)?, detail: u16_at(payload, 2)? })
    }

    /// `[TP_STATUS, state, error, detail]`.
    pub fn message(&self) -> Vec<u8> {
        let mut message = vec![msg::TP_STATUS, self.state, self.error];
        message.extend_from_slice(&self.detail.to_le_bytes());
        message
    }
}

/// A `TP_DATA`: one slice of one item.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Data {
    /// The `req` of the `TP_READ` it answers.
    pub req: u16,
    /// `ImportKind`.
    pub kind: u8,
    /// The item's number.
    pub index: u16,
    /// Where `data` starts in the item.
    pub offset: u32,
    /// The size of the whole item.
    pub total: u32,
    /// `ImportReadStatus`.
    pub status: u8,
    /// The bytes from `offset`.
    pub data: Vec<u8>,
}

impl Data {
    /// Decodes a `TP_DATA` payload.
    pub fn parse(payload: &[u8]) -> Option<Data> {
        Some(Data {
            req: u16_at(payload, 0)?,
            kind: *payload.get(2)?,
            index: u16_at(payload, 3)?,
            offset: u32_at(payload, 5)?,
            total: u32_at(payload, 9)?,
            status: *payload.get(13)?,
            data: payload.get(DATA_HEADER..)?.to_vec(),
        })
    }

    /// `[TP_DATA, req, kind, index, offset, total, status, data]`.
    pub fn message(&self) -> Vec<u8> {
        let mut message = vec![msg::TP_DATA];
        message.extend_from_slice(&self.req.to_le_bytes());
        message.push(self.kind);
        message.extend_from_slice(&self.index.to_le_bytes());
        message.extend_from_slice(&self.offset.to_le_bytes());
        message.extend_from_slice(&self.total.to_le_bytes());
        message.push(self.status);
        message.extend_from_slice(&self.data);
        message
    }
}

/// How long an import waits for the device, and how much it asks for at once.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ImportTimings {
    /// For `TP_LIST` after `TP_LIST_REQ` (3 s).
    pub list: Duration,
    /// For `TP_STATUS` after `TP_OPEN` (20 s: the device reads the project's files).
    pub open: Duration,
    /// For the `TP_DATA` of one `TP_READ` (3 s).
    pub slice: Duration,
    /// How often one slice (or one part of the list) is asked for again (3).
    pub retries: u32,
    /// How many slices are asked for at once (4).
    pub window: usize,
    /// The shortest time between two progress events of the samples (100 ms).
    pub event_interval: Duration,
}

impl Default for ImportTimings {
    fn default() -> Self {
        ImportTimings { list: Duration::from_secs(3), open: Duration::from_secs(20), slice: Duration::from_secs(3), retries: 3, window: 4, event_interval: Duration::from_millis(100) }
    }
}

/// The name of an item kind, for messages.
pub fn kind_name(kind: u8) -> &'static str {
    match kind {
        import_kind::INFO => "project description",
        import_kind::PATTERN => "pattern",
        import_kind::INSTRUMENT => "instrument",
        import_kind::SAMPLE => "sample",
        _ => "item",
    }
}

/// The text of a `TP_STATUS ERROR`.
pub fn open_error_text(status: ProjectStatus) -> String {
    match status.error {
        import_error::NO_CARD => "No SD card in the Tracker. Insert the card and try again.".into(),
        import_error::NOT_FOUND => "The Tracker did not find that project on its card.".into(),
        import_error::UNREADABLE => format!(
            "The Tracker could not read the project: its {} file is missing, damaged or of a version this firmware does not read.",
            kind_name(status.detail.min(255) as u8)
        ),
        import_error::BUSY => "The Tracker is busy with a firmware transfer. Try again when it is done.".into(),
        other => format!("The Tracker could not open the project (error {other})."),
    }
}

/// A slice that was asked for and not answered yet.
#[derive(Debug, Clone, Copy)]
struct Flight {
    req: u16,
    /// How many bytes the request is expected to bring.
    length: usize,
    deadline: Instant,
}

/// What reading an item came to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Item {
    /// The whole item.
    Data(Vec<u8>),
    /// The device has no such item (`NO_SUCH_ITEM`).
    Missing,
}

/// Reads one item by slices: which to ask for next, which answers to keep, when to ask again.
/// It does no I/O: [`poll`](Self::poll) gives the `TP_READ` messages to send and
/// [`on_data`](Self::on_data) takes the `TP_DATA` that arrive.
#[derive(Debug)]
pub struct ItemReader {
    kind: u8,
    index: u16,
    max_size: usize,
    /// How many bytes one request is expected to bring.
    step: usize,
    window: usize,
    timeout: Duration,
    retries: u32,
    total: Option<usize>,
    buffer: Vec<u8>,
    /// Bytes `0..prefix` are there.
    prefix: usize,
    /// Slices beyond `prefix`: offset → length.
    pieces: BTreeMap<usize, usize>,
    flight: BTreeMap<usize, Flight>,
    /// How often a slice failed: offset → count.
    failures: BTreeMap<usize, u32>,
    missing: bool,
}

impl ItemReader {
    /// A reader of item `kind`/`index` that refuses more than `max_size` bytes. `max_payload`:
    /// the device's largest payload.
    pub fn new(kind: u8, index: u16, max_size: usize, max_payload: usize, timings: &ImportTimings) -> ItemReader {
        ItemReader {
            kind,
            index,
            max_size,
            step: IMPORT_CHUNK.min(max_payload.saturating_sub(DATA_HEADER)).max(1),
            window: timings.window.max(1),
            timeout: timings.slice,
            retries: timings.retries,
            total: None,
            buffer: Vec::new(),
            prefix: 0,
            pieces: BTreeMap::new(),
            flight: BTreeMap::new(),
            failures: BTreeMap::new(),
            missing: false,
        }
    }

    fn label(&self) -> String {
        match self.kind {
            import_kind::INFO => "the project description".to_string(),
            kind => format!("{} {}", kind_name(kind), self.index),
        }
    }

    /// The first byte that is neither there nor asked for.
    fn next_gap(&self) -> Option<usize> {
        let Some(total) = self.total else { return (!self.flight.contains_key(&0)).then_some(0) };
        let mut position = self.prefix;
        while position < total {
            if let Some((offset, length)) = self.pieces.range(..=position).next_back() {
                if offset + length > position {
                    position = offset + length;
                    continue;
                }
            }
            if let Some((offset, flight)) = self.flight.range(..=position).next_back() {
                if offset + flight.length > position {
                    position = offset + flight.length;
                    continue;
                }
            }
            return Some(position);
        }
        None
    }

    fn failed(&mut self, offset: usize, why: &str) -> Result<(), Error> {
        self.flight.remove(&offset);
        let count = {
            let count = self.failures.entry(offset).or_insert(0);
            *count += 1;
            *count
        };
        if count > self.retries {
            return Err(Error(format!("The Tracker {why} for {} (at byte {offset}, {count} tries). The import was stopped.", self.label())));
        }
        Ok(())
    }

    /// Drops the requests that were not answered in time and adds the `TP_READ` messages to send
    /// now to `send`. `req` is the import's request counter.
    pub fn poll(&mut self, now: Instant, req: &mut u16, send: &mut Vec<Vec<u8>>) -> Result<(), Error> {
        if self.missing {
            return Ok(());
        }
        let late: Vec<usize> = self.flight.iter().filter(|(_, flight)| now >= flight.deadline).map(|(offset, _)| *offset).collect();
        for offset in late {
            self.failed(offset, "did not answer")?;
        }
        // Until the first answer says how large the item is, only its start is asked for.
        let window = if self.total.is_some() { self.window } else { 1 };
        while self.flight.len() < window {
            let Some(offset) = self.next_gap() else { break };
            *req = req.wrapping_add(1);
            self.flight.insert(offset, Flight { req: *req, length: self.step, deadline: now + self.timeout });
            send.push(read(*req, self.kind, self.index, offset as u32));
        }
        Ok(())
    }

    /// When the next unanswered request is late.
    pub fn next_deadline(&self) -> Option<Instant> {
        self.flight.values().map(|flight| flight.deadline).min()
    }

    /// The request numbers that are waiting for an answer.
    pub fn waiting(&self) -> Vec<u16> {
        self.flight.values().map(|flight| flight.req).collect()
    }

    /// Takes a `TP_DATA`. Returns how many new bytes it brought: 0 for a slice of another item,
    /// one nobody asked for, and one that is there already.
    pub fn on_data(&mut self, data: &Data) -> Result<usize, Error> {
        if data.kind != self.kind || data.index != self.index || self.missing {
            return Ok(0);
        }
        let offset = data.offset as usize;
        match data.status {
            import_read_status::OK => {}
            import_read_status::NO_SUCH_ITEM => {
                self.missing = true;
                self.flight.clear();
                return Ok(0);
            }
            import_read_status::READ_ERROR => {
                if self.flight.contains_key(&offset) {
                    self.failed(offset, "reported a read error")?;
                }
                return Ok(0);
            }
            import_read_status::NOT_OPEN => return Err(Error("The Tracker closed the project before the import was done.".into())),
            import_read_status::BAD_OFFSET => return Err(Error(format!("The Tracker refused byte {offset} of {}. The import was stopped.", self.label()))),
            other => return Err(Error(format!("The Tracker answered with read status {other} for {}. The import was stopped.", self.label()))),
        }
        let total = data.total as usize;
        if total > self.max_size {
            return Err(Error(format!("The Tracker says {} has {total} bytes; at most {} are taken.", self.label(), self.max_size)));
        }
        if !self.flight.contains_key(&offset) {
            // An answer that came twice, or late after the slice was asked for again and arrived.
            return Ok(0);
        }
        match self.total {
            Some(known) if known != total => {
                return Err(Error(format!("The Tracker changed the size of {} during the import ({known}, then {total} bytes).", self.label())));
            }
            Some(_) => {}
            None => {
                self.total = Some(total);
                self.buffer = vec![0; total];
            }
        }
        let length = data.data.len();
        if length > IMPORT_CHUNK || offset + length > total {
            return Err(Error(format!("The Tracker sent {length} bytes at byte {offset} of {}, which has {total}.", self.label())));
        }
        if length == 0 && offset < total {
            self.failed(offset, "sent an empty slice")?;
            return Ok(0);
        }
        let asked = self.flight.remove(&offset).map_or(self.step, |flight| flight.length);
        if length < asked && offset + length < total {
            // The device gives less per request than was assumed: ask for that much from now on.
            self.step = self.step.min(length).max(1);
        }
        if offset + length <= self.prefix {
            return Ok(0);
        }
        self.buffer[offset..offset + length].copy_from_slice(&data.data);
        self.pieces.insert(offset, length);
        // Join what is contiguous with the start.
        while let Some((&start, &size)) = self.pieces.range(..=self.prefix).next_back() {
            self.pieces.remove(&start);
            self.prefix = self.prefix.max(start + size);
        }
        Ok(length)
    }

    /// The item once it is complete (or known to be missing); `None` while slices are open.
    pub fn finish(&mut self) -> Option<Item> {
        if self.missing {
            return Some(Item::Missing);
        }
        match self.total {
            Some(total) if self.prefix >= total => Some(Item::Data(std::mem::take(&mut self.buffer))),
            _ => None,
        }
    }
}

/// Decodes the step data of a `PATTERN` item (section 5 of PROJECT_IMPORT.md) into
/// `{length, tracks: [[step]]}`. A step is `[note, instrument, fx1, fx1Value, fx2, fx2Value]`, or
/// `null` when it has neither a note (`empty_note`) nor an effect. `Err` says what is wrong.
pub fn decode_pattern(bytes: &[u8], empty_note: u8) -> Result<Value, String> {
    if bytes.len() < 4 {
        return Err(format!("has {} bytes, less than its header", bytes.len()));
    }
    if bytes[0] != 1 {
        return Err(format!("has step data of version {}; this SuperTracker reads version 1", bytes[0]));
    }
    let tracks = bytes[1] as usize;
    let length = u16::from_le_bytes([bytes[2], bytes[3]]) as usize;
    let expected = 4 + tracks * length * 8;
    if bytes.len() != expected {
        return Err(format!("has {} bytes where its header ({tracks} tracks of {length} rows) says {expected}", bytes.len()));
    }
    let mut columns = Vec::with_capacity(tracks);
    for track in 0..tracks {
        let mut rows = Vec::with_capacity(length);
        for row in 0..length {
            let at = 4 + (track * length + row) * 8;
            let step = &bytes[at..at + 8];
            let (note, instrument, fx1, fx2) = (step[0], step[1], step[2], step[5]);
            let value1 = i16::from_le_bytes([step[3], step[4]]);
            let value2 = i16::from_le_bytes([step[6], step[7]]);
            rows.push(if note == empty_note && fx1 == 0 && fx2 == 0 { Value::Null } else { json!([note, instrument, fx1, value1, fx2, value2]) });
        }
        columns.push(Value::Array(rows));
    }
    Ok(json!({ "length": length, "tracks": columns }))
}

/// Whether `bytes` is a WAV file: a RIFF container of type WAVE with a `fmt ` and a `data` chunk.
pub fn is_wave(bytes: &[u8]) -> bool {
    if bytes.len() < 44 || &bytes[..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return false;
    }
    let (mut format, mut data) = (false, false);
    let mut at = 12;
    while at + 8 <= bytes.len() {
        let size = u32::from_le_bytes([bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]]) as usize;
        match &bytes[at..at + 4] {
            b"fmt " => format = size >= 16,
            b"data" => {
                data = true;
                break;
            }
            _ => {}
        }
        at = at.saturating_add(8).saturating_add(size).saturating_add(size & 1);
    }
    format && data
}

/// A file or folder name from a name of the project: letters, digits, spaces and `-_.()&+,'`;
/// anything else becomes `_`; at most 60 characters; `fallback` when nothing is left.
pub fn safe_name(name: &str, fallback: &str) -> String {
    let cleaned: String = name.chars().map(|c| if c.is_ascii_alphanumeric() || " -_.()&+,'".contains(c) { c } else { '_' }).take(60).collect();
    let trimmed = cleaned.trim().trim_matches('.').trim();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/// The file name of an instrument's sample: `<nn> <instrument name>.wav`.
pub fn sample_file_name(index: u64, name: &str) -> String {
    format!("{index:02} {}.wav", safe_name(name, "instrument"))
}

/// A new folder for the samples of one import under `base`: `<project name>`, or with ` 2`, ` 3`
/// ... when that is taken.
fn new_folder(base: &Path, project: &str) -> Result<PathBuf, Error> {
    let failed = |error: std::io::Error| Error(format!("The folder for the imported samples could not be made in {}: {error}", base.display()));
    std::fs::create_dir_all(base).map_err(failed)?;
    let name = safe_name(project, "Tracker project");
    for attempt in 1..10_000 {
        let candidate = base.join(if attempt == 1 { name.clone() } else { format!("{name} {attempt}") });
        match std::fs::create_dir(&candidate) {
            Ok(()) => return Ok(candidate),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(failed(error)),
        }
    }
    Err(Error(format!("No free folder name for the imported samples in {}.", base.display())))
}

/// What the import needs from the session: sending, the device's answers, progress.
pub(crate) trait Wire {
    /// Queues a message `[msgId, payload...]` for the device.
    fn send(&self, message: Vec<u8>) -> Result<(), Error>;
    /// Waits up to `timeout` for `TP_LIST`, `TP_STATUS` and `TP_DATA` frames; returns those that
    /// came (none: the time is up). `Err`: cancelled, or the session ended.
    fn wait(&self, timeout: Duration) -> Result<Vec<(u8, Vec<u8>)>, Error>;
    /// Emits a `polyend.importProgress` payload.
    fn progress(&self, event: Value);
    /// Emits another event of the service.
    fn emit(&self, name: &str, event: Value);
    /// The device's largest payload.
    fn max_payload(&self) -> usize;
}

/// The whole list of the card's projects: `{supported, card, workspace, projects: [name]}`.
pub(crate) fn list(wire: &dyn Wire, timings: &ImportTimings) -> Result<Value, Error> {
    let mut names: Vec<String> = Vec::new();
    let workspace = loop {
        let start = names.len() as u16;
        let mut part = None;
        'tries: for _ in 0..=timings.retries {
            wire.send(list_req(start))?;
            let deadline = Instant::now() + timings.list;
            loop {
                let left = deadline.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    break;
                }
                for (id, payload) in wire.wait(left)? {
                    if id == msg::TP_LIST {
                        if let Some(found) = List::parse(&payload).filter(|list| list.start == start) {
                            part = Some(found);
                            break 'tries;
                        }
                    }
                }
            }
        }
        let Some(part) = part else {
            return Err(Error("The Tracker did not answer with the projects on its card. Check that it shows the controller screen and try again.".into()));
        };
        if part.flags & import_list_flags::NO_CARD != 0 {
            return Ok(json!({ "supported": true, "card": false, "workspace": false, "projects": [] }));
        }
        let total = part.total as usize;
        let done = part.names.is_empty();
        names.extend(part.names);
        if names.len() >= total || done {
            names.truncate(total);
            break part.flags & import_list_flags::WORKSPACE != 0;
        }
    };
    Ok(json!({ "supported": true, "card": true, "workspace": workspace, "projects": names }))
}

/// Reads one item to its end.
fn read_item(wire: &dyn Wire, timings: &ImportTimings, req: &mut u16, kind: u8, index: u16, max_size: usize, on_bytes: &mut dyn FnMut(usize)) -> Result<Item, Error> {
    let mut reader = ItemReader::new(kind, index, max_size, wire.max_payload(), timings);
    loop {
        let now = Instant::now();
        let mut send = Vec::new();
        reader.poll(now, req, &mut send)?;
        for message in send {
            wire.send(message)?;
        }
        if let Some(item) = reader.finish() {
            return Ok(item);
        }
        let wait = reader.next_deadline().map_or(timings.slice, |deadline| deadline.saturating_duration_since(now)).max(Duration::from_millis(1));
        for (id, payload) in wire.wait(wait)? {
            match id {
                msg::TP_DATA => {
                    if let Some(data) = Data::parse(&payload) {
                        let fresh = reader.on_data(&data)?;
                        if fresh > 0 {
                            on_bytes(fresh);
                        }
                    }
                }
                msg::TP_STATUS => {
                    // Unasked for: the card was pulled, or the device closed the project.
                    match ProjectStatus::parse(&payload) {
                        Some(status) if status.state == import_state::ERROR => return Err(Error(format!("The import was stopped. {}", open_error_text(status)))),
                        Some(status) if status.state != import_state::OPEN => return Err(Error("The Tracker closed the project before the import was done.".into())),
                        _ => {}
                    }
                }
                _ => {}
            }
        }
    }
}

/// JSON text of an item: an object, or why not.
fn parse_object(bytes: &[u8]) -> Result<Map<String, Value>, String> {
    let end = bytes.iter().rposition(|byte| *byte != 0 && !byte.is_ascii_whitespace()).map_or(0, |last| last + 1);
    match serde_json::from_slice::<Value>(&bytes[..end]) {
        Ok(Value::Object(map)) => Ok(map),
        Ok(_) => Err("is not a JSON object".to_string()),
        Err(error) => Err(format!("is not valid JSON ({error})")),
    }
}

/// The numbers of the entries of `info[key]` (`[{index, ...}]`), in order, without repeats.
fn indexes(info: &Map<String, Value>, key: &str) -> Vec<(u16, Value)> {
    let mut found: Vec<(u16, Value)> = Vec::new();
    for entry in info.get(key).and_then(Value::as_array).into_iter().flatten().take(MAX_ITEMS) {
        let Some(index) = entry.get("index").and_then(Value::as_u64).filter(|index| *index <= u16::MAX as u64) else { continue };
        if !found.iter().any(|(known, _)| *known == index as u16) {
            found.push((index as u16, entry.clone()));
        }
    }
    found
}

/// Imports the project `name` (empty: the working copy): opens it, reads every item, writes the
/// samples into a new folder under `base`, closes it. Returns
/// `{name, info, patterns: [{index, length, tracks}], instruments: [...], folder, files: [{index, path, bytes}], missing: [index], problems: [text]}`.
pub(crate) fn import(wire: &dyn Wire, timings: &ImportTimings, name: &str, base: &Path) -> Result<Value, Error> {
    let mut folder = None;
    let result = import_open(wire, timings, name, base, &mut folder);
    // Whatever happened, the device may forget the project. (No session: nothing to tell.)
    let _ = wire.send(close());
    if result.is_err() {
        if let Some(folder) = folder {
            let _ = std::fs::remove_dir_all(folder);
        }
    }
    result
}

fn import_open(wire: &dyn Wire, timings: &ImportTimings, name: &str, base: &Path, folder: &mut Option<PathBuf>) -> Result<Value, Error> {
    let shown = if name.is_empty() { "the last open project" } else { name };
    let progress = |phase: &str, done: u64, total: u64| wire.progress(json!({ "phase": phase, "done": done, "total": total, "name": name }));
    progress("open", 0, 1);
    wire.send(open(name))?;
    let deadline = Instant::now() + timings.open;
    let status = 'status: loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(Error(format!("The Tracker did not open {shown} within {}.", crate::firmware::seconds(timings.open))));
        }
        for (id, payload) in wire.wait(left)? {
            if id == msg::TP_STATUS {
                // CLOSED here is the late answer to the TP_CLOSE of an earlier import.
                if let Some(status) = ProjectStatus::parse(&payload).filter(|status| status.state != import_state::CLOSED) {
                    break 'status status;
                }
            }
        }
    };
    match status.state {
        import_state::OPEN => {}
        import_state::ERROR => return Err(Error(open_error_text(status))),
        _ => return Err(Error(format!("The Tracker did not open {shown}."))),
    }

    let mut req: u16 = 0;
    let mut problems: Vec<String> = Vec::new();
    progress("info", 0, 1);
    let info = match read_item(wire, timings, &mut req, import_kind::INFO, 0, MAX_INFO, &mut |_| {})? {
        Item::Data(bytes) => parse_object(&bytes).map_err(|problem| Error(format!("The project description the Tracker sent {problem}. The import was stopped.")))?,
        Item::Missing => return Err(Error("The Tracker has no description of the project. The import was stopped.".into())),
    };
    let empty_note = info.get("notes").and_then(|notes| notes.get("empty")).and_then(Value::as_u64).filter(|note| *note <= 255).unwrap_or(255) as u8;

    let wanted = indexes(&info, "patterns");
    let mut patterns = Vec::with_capacity(wanted.len());
    for (position, (index, _)) in wanted.iter().enumerate() {
        progress("patterns", position as u64, wanted.len() as u64);
        match read_item(wire, timings, &mut req, import_kind::PATTERN, *index, MAX_PATTERN, &mut |_| {})? {
            Item::Data(bytes) => match decode_pattern(&bytes, empty_note) {
                Ok(mut pattern) => {
                    pattern["index"] = json!(index);
                    patterns.push(pattern);
                }
                Err(problem) => problems.push(format!("Pattern {index} {problem}; it was left out.")),
            },
            Item::Missing => problems.push(format!("Pattern {index} is listed but the Tracker did not have it; it was left out.")),
        }
    }

    let listed = indexes(&info, "instruments");
    let mut instruments = Vec::with_capacity(listed.len());
    for (position, (index, entry)) in listed.iter().enumerate() {
        progress("instruments", position as u64, listed.len() as u64);
        let described = match read_item(wire, timings, &mut req, import_kind::INSTRUMENT, *index, MAX_INSTRUMENT, &mut |_| {})? {
            Item::Data(bytes) => parse_object(&bytes).map_err(|problem| format!("The description of instrument {index} {problem}")),
            Item::Missing => Err(format!("Instrument {index} is listed but the Tracker did not describe it")),
        };
        let mut instrument = match described {
            Ok(map) => map,
            Err(problem) => {
                problems.push(format!("{problem}; an empty instrument takes its place."));
                let mut stub = entry.as_object().cloned().unwrap_or_default();
                stub.insert("kind".into(), json!("unsupported"));
                stub.insert("reason".into(), json!("its description could not be read"));
                stub
            }
        };
        instrument.insert("index".into(), json!(index));
        instruments.push(instrument);
    }

    // Samples: those the instruments say they have.
    let sample_bytes = |instrument: &Map<String, Value>| instrument.get("sample").filter(|sample| sample.is_object()).map(|sample| sample.get("bytes").and_then(Value::as_u64).unwrap_or(0));
    let total_bytes: u64 = instruments.iter().filter_map(sample_bytes).sum();
    let mut done_bytes: u64 = 0;
    let mut last_event: Option<Instant> = None;
    let mut files = Vec::new();
    let mut missing = Vec::new();
    progress("samples", 0, total_bytes);
    for instrument in &instruments {
        if sample_bytes(instrument).is_none() {
            continue;
        }
        let index = instrument.get("index").and_then(Value::as_u64).unwrap_or(0);
        let before = done_bytes;
        let item = read_item(wire, timings, &mut req, import_kind::SAMPLE, index as u16, MAX_SAMPLE, &mut |fresh| {
            done_bytes += fresh as u64;
            if last_event.is_none_or(|at| at.elapsed() >= timings.event_interval) {
                last_event = Some(Instant::now());
                progress("samples", done_bytes, total_bytes.max(done_bytes));
            }
        })?;
        // Count what the description promised, so the bar ends at its end.
        done_bytes = done_bytes.max(before + sample_bytes(instrument).unwrap_or(0));
        let bytes = match item {
            Item::Data(bytes) if is_wave(&bytes) => bytes,
            _ => {
                missing.push(json!(index));
                continue;
            }
        };
        let target = match folder {
            Some(target) => target.clone(),
            None => {
                let project = info.get("name").and_then(Value::as_str).filter(|text| !text.trim().is_empty()).unwrap_or(name);
                folder.insert(new_folder(base, project)?).clone()
            }
        };
        let path = target.join(sample_file_name(index, instrument.get("name").and_then(Value::as_str).unwrap_or("")));
        std::fs::write(&path, &bytes).map_err(|error| Error(format!("The sample {} could not be written: {error}", path.display())))?;
        files.push(json!({ "index": index, "path": path.to_string_lossy(), "bytes": bytes.len() }));
    }
    progress("done", total_bytes.max(done_bytes), total_bytes.max(done_bytes));
    Ok(json!({
        "name": name,
        "info": Value::Object(info),
        "patterns": patterns,
        "instruments": instruments.into_iter().map(Value::Object).collect::<Vec<Value>>(),
        "folder": folder.as_ref().map(|folder| folder.to_string_lossy().into_owned()),
        "files": files,
        "missing": missing,
        "problems": problems,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn timings() -> ImportTimings {
        ImportTimings { slice: Duration::from_millis(100), retries: 2, window: 3, ..ImportTimings::default() }
    }

    fn item(size: usize) -> Vec<u8> {
        (0..size).map(|at| (at * 7 % 251) as u8).collect()
    }

    /// The device's answer to a `TP_READ` message for `content`.
    fn answer(message: &[u8], content: &[u8], chunk: usize) -> Data {
        assert_eq!(message[0], msg::TP_READ);
        let req = u16::from_le_bytes([message[1], message[2]]);
        let offset = u32::from_le_bytes([message[6], message[7], message[8], message[9]]);
        let end = (offset as usize + chunk).min(content.len());
        Data { req, kind: message[3], index: u16::from_le_bytes([message[4], message[5]]), offset, total: content.len() as u32, status: import_read_status::OK, data: content[offset as usize..end].to_vec() }
    }

    #[test]
    fn the_messages_are_laid_out_as_protocol_json_says() {
        assert_eq!(list_req(0x0102), vec![120, 0x02, 0x01]);
        assert_eq!(open("ab"), vec![122, 2, b'a', b'b']);
        assert_eq!(open(""), vec![122, 0]);
        assert_eq!(read(0x0102, 4, 0x0304, 0x0A0B0C0D), vec![124, 0x02, 0x01, 4, 0x04, 0x03, 0x0D, 0x0C, 0x0B, 0x0A]);
        assert_eq!(close(), vec![126]);
        let list = List { start: 24, total: 26, flags: 1, names: vec!["one".into(), "two 2".into()] };
        assert_eq!(list.message(), [&[121, 24, 0, 26, 0, 1, 2, 3][..], b"one", &[5], b"two 2"].concat());
        assert_eq!(List::parse(&list.message()[1..]), Some(list));
        assert_eq!(List::parse(&[0, 0, 1, 0, 0, 1, 9, b'x']), None, "a name cut short");
        let status = ProjectStatus { state: 2, error: 3, detail: 0x0102 };
        assert_eq!(status.message(), vec![123, 2, 3, 0x02, 0x01]);
        assert_eq!(ProjectStatus::parse(&status.message()[1..]), Some(status));
        let data = Data { req: 0x0102, kind: 2, index: 0x0304, offset: 0x0A0B0C0D, total: 0x01020304, status: 0, data: vec![9, 8, 7] };
        assert_eq!(data.message(), vec![125, 0x02, 0x01, 2, 0x04, 0x03, 0x0D, 0x0C, 0x0B, 0x0A, 0x04, 0x03, 0x02, 0x01, 0, 9, 8, 7]);
        assert_eq!(Data::parse(&data.message()[1..]), Some(data));
        assert_eq!(Data::parse(&[0; 13]), None);
        assert_eq!(Data::parse(&[0; 14]).unwrap().data, Vec::<u8>::new());
    }

    #[test]
    fn an_item_is_read_from_its_start_a_few_slices_at_a_time() {
        let content = item(5000);
        let mut reader = ItemReader::new(import_kind::SAMPLE, 3, 1 << 20, 2048, &timings());
        let (mut req, now) = (0u16, Instant::now());
        let mut send = Vec::new();
        reader.poll(now, &mut req, &mut send).unwrap();
        // Only the start until the size is known.
        assert_eq!(send, vec![read(1, import_kind::SAMPLE, 3, 0)]);
        assert_eq!(reader.on_data(&answer(&send[0], &content, 1024)).unwrap(), 1024);
        let mut send = Vec::new();
        reader.poll(now, &mut req, &mut send).unwrap();
        assert_eq!(send, vec![read(2, 4, 3, 1024), read(3, 4, 3, 2048), read(4, 4, 3, 3072)], "the window");
        assert_eq!(reader.waiting(), vec![2, 3, 4]);
        assert!(reader.finish().is_none());
        // Out of order, and one of them twice.
        assert_eq!(reader.on_data(&answer(&send[2], &content, 1024)).unwrap(), 1024);
        assert_eq!(reader.on_data(&answer(&send[2], &content, 1024)).unwrap(), 0, "a repeated slice is dropped");
        assert_eq!(reader.on_data(&answer(&send[0], &content, 1024)).unwrap(), 1024);
        // A slice of another item, and one nobody asked for.
        assert_eq!(reader.on_data(&Data { index: 9, ..answer(&send[1], &content, 1024) }).unwrap(), 0);
        assert_eq!(reader.on_data(&answer(&read(77, 4, 3, 4096), &content, 1024)).unwrap(), 0);
        let mut more = Vec::new();
        reader.poll(now, &mut req, &mut more).unwrap();
        assert_eq!(more, vec![read(5, 4, 3, 4096)], "the next gap; 2048 is still asked for");
        assert_eq!(reader.on_data(&answer(&more[0], &content, 1024)).unwrap(), 904);
        assert!(reader.finish().is_none(), "2048..3072 is missing");
        assert_eq!(reader.on_data(&answer(&send[1], &content, 1024)).unwrap(), 1024);
        let mut none = Vec::new();
        reader.poll(now, &mut req, &mut none).unwrap();
        assert!(none.is_empty());
        assert_eq!(reader.finish(), Some(Item::Data(content)));
    }

    #[test]
    fn a_slice_that_is_late_or_failed_is_asked_for_again_a_few_times() {
        let content = item(1500);
        let mut reader = ItemReader::new(import_kind::PATTERN, 1, 1 << 20, 2048, &timings());
        let (mut req, start) = (0u16, Instant::now());
        let mut send = Vec::new();
        reader.poll(start, &mut req, &mut send).unwrap();
        assert_eq!(reader.next_deadline(), Some(start + Duration::from_millis(100)));
        // Not answered: asked again with a new request number.
        let mut again = Vec::new();
        reader.poll(start + Duration::from_millis(50), &mut req, &mut again).unwrap();
        assert!(again.is_empty(), "not late yet");
        reader.poll(start + Duration::from_millis(100), &mut req, &mut again).unwrap();
        assert_eq!(again, vec![read(2, 2, 1, 0)]);
        // The late answer to the first request is as good: the bytes are the same.
        assert_eq!(reader.on_data(&answer(&send[0], &content, 1024)).unwrap(), 1024);
        let mut rest = Vec::new();
        reader.poll(start, &mut req, &mut rest).unwrap();
        assert_eq!(rest, vec![read(3, 2, 1, 1024)]);
        // READ_ERROR: again, then it is read.
        let failed = Data { status: import_read_status::READ_ERROR, data: Vec::new(), ..answer(&rest[0], &content, 1024) };
        assert_eq!(reader.on_data(&failed).unwrap(), 0);
        let mut retry = Vec::new();
        reader.poll(start, &mut req, &mut retry).unwrap();
        assert_eq!(retry, vec![read(4, 2, 1, 1024)]);
        assert_eq!(reader.on_data(&answer(&retry[0], &content, 1024)).unwrap(), 476);
        assert_eq!(reader.finish(), Some(Item::Data(content.clone())));

        // Three failures of one slice (retries: 2) end the import with a message.
        let mut reader = ItemReader::new(import_kind::PATTERN, 1, 1 << 20, 2048, &timings());
        let mut error = None;
        for _ in 0..3 {
            let mut send = Vec::new();
            reader.poll(start, &mut req, &mut send).unwrap();
            let failed = Data { status: import_read_status::READ_ERROR, data: Vec::new(), ..answer(&send[0], &content, 1024) };
            error = reader.on_data(&failed).err();
        }
        assert_eq!(error.unwrap().0, "The Tracker reported a read error for pattern 1 (at byte 0, 3 tries). The import was stopped.");
        // And three silences.
        let mut reader = ItemReader::new(import_kind::INFO, 0, 1 << 20, 2048, &timings());
        let mut now = start;
        let mut outcome = Ok(());
        for _ in 0..4 {
            outcome = reader.poll(now, &mut req, &mut Vec::new());
            now += Duration::from_millis(100);
        }
        assert_eq!(outcome.unwrap_err().0, "The Tracker did not answer for the project description (at byte 0, 3 tries). The import was stopped.");
    }

    #[test]
    fn sizes_are_checked_and_short_slices_are_followed() {
        let content = item(3000);
        let now = Instant::now();
        let start = |max: usize| {
            let mut reader = ItemReader::new(import_kind::SAMPLE, 0, max, 2048, &timings());
            let mut send = Vec::new();
            reader.poll(now, &mut 0, &mut send).unwrap();
            (reader, send)
        };
        // Larger than allowed.
        let (mut reader, send) = start(2999);
        assert_eq!(reader.on_data(&answer(&send[0], &content, 1024)).unwrap_err().0, "The Tracker says sample 0 has 3000 bytes; at most 2999 are taken.");
        // More bytes than a slice may have, and bytes past the end.
        let (mut reader, send) = start(1 << 20);
        let long = Data { data: vec![0; 1025], ..answer(&send[0], &content, 1024) };
        assert!(reader.on_data(&long).unwrap_err().0.starts_with("The Tracker sent 1025 bytes at byte 0 of sample 0"));
        let (mut reader, send) = start(1 << 20);
        let past = Data { total: 100, data: vec![0; 200], ..answer(&send[0], &content, 1024) };
        assert!(reader.on_data(&past).is_err());
        // The size changes between slices.
        let (mut reader, send) = start(1 << 20);
        reader.on_data(&answer(&send[0], &content, 1024)).unwrap();
        let mut next = Vec::new();
        reader.poll(now, &mut 1, &mut next).unwrap();
        let changed = Data { total: 2999, ..answer(&next[0], &content, 1024) };
        assert!(reader.on_data(&changed).unwrap_err().0.starts_with("The Tracker changed the size of sample 0"));
        // BAD_OFFSET, NOT_OPEN and an unknown status stop; NO_SUCH_ITEM is an answer.
        for (status, text) in [(import_read_status::BAD_OFFSET, "The Tracker refused byte 0 of sample 0."), (import_read_status::NOT_OPEN, "The Tracker closed the project"), (9, "The Tracker answered with read status 9")] {
            let (mut reader, send) = start(1 << 20);
            let error = reader.on_data(&Data { status, data: Vec::new(), ..answer(&send[0], &content, 1024) }).unwrap_err();
            assert!(error.0.starts_with(text), "{}", error.0);
        }
        let (mut reader, send) = start(1 << 20);
        reader.on_data(&Data { status: import_read_status::NO_SUCH_ITEM, total: 0, data: Vec::new(), ..answer(&send[0], &content, 1024) }).unwrap();
        assert_eq!(reader.finish(), Some(Item::Missing));
        // A device that gives 300 bytes a slice: the gaps are found and the step follows.
        let (mut reader, mut send) = start(1 << 20);
        let mut req = 1u16;
        let mut rounds = 0;
        let read_back = loop {
            if let Some(item) = reader.finish() {
                break item;
            }
            for message in std::mem::take(&mut send) {
                reader.on_data(&answer(&message, &content, 300)).unwrap();
            }
            reader.poll(now, &mut req, &mut send).unwrap();
            rounds += 1;
            assert!(rounds < 50);
        };
        assert_eq!(read_back, Item::Data(content.clone()));
        // An empty item is complete at once; an empty slice inside one is a failure.
        let (mut reader, send) = start(1 << 20);
        assert_eq!(reader.on_data(&answer(&send[0], &[], 1024)).unwrap(), 0);
        assert_eq!(reader.finish(), Some(Item::Data(Vec::new())));
        let (mut reader, send) = start(1 << 20);
        assert_eq!(reader.on_data(&Data { data: Vec::new(), ..answer(&send[0], &content, 1024) }).unwrap(), 0);
        assert!(reader.finish().is_none());
        // A device with a small payload is asked for less at a time.
        let mut reader = ItemReader::new(import_kind::SAMPLE, 0, 1 << 20, 114, &timings());
        let mut send = Vec::new();
        reader.poll(now, &mut 0, &mut send).unwrap();
        reader.on_data(&answer(&send[0], &content, 100)).unwrap();
        let mut next = Vec::new();
        reader.poll(now, &mut 1, &mut next).unwrap();
        assert_eq!(next[0], read(2, 4, 0, 100));
        assert_eq!(next[1], read(3, 4, 0, 200));
    }

    #[test]
    fn a_large_sample_is_read_with_never_more_than_the_window_in_flight() {
        // 46 MB, about 45,000 slices: what a full Tracker project can carry.
        let content: Vec<u8> = (0..46usize << 20).map(|at| (at % 251) as u8).collect();
        let timings = ImportTimings { window: 4, ..ImportTimings::default() };
        let mut reader = ItemReader::new(import_kind::SAMPLE, 0, 512 << 20, 2048, &timings);
        let (mut req, now) = (0u16, Instant::now());
        let mut send = Vec::new();
        let mut slices = 0usize;
        let started = Instant::now();
        let read_back = loop {
            reader.poll(now, &mut req, &mut send).unwrap();
            assert!(reader.waiting().len() <= 4, "the device drops what is asked beyond its queue");
            if let Some(item) = reader.finish() {
                break item;
            }
            // The device answers the oldest request.
            let message = send.remove(0);
            reader.on_data(&answer(&message, &content, 1024)).unwrap();
            slices += 1;
        };
        assert_eq!(slices, 46 << 10);
        assert!(read_back == Item::Data(content));
        assert!(started.elapsed() < Duration::from_secs(20), "reading stays linear in the size: {:?}", started.elapsed());
    }

    #[test]
    fn step_data_becomes_rows_of_numbers_per_track() {
        let mut bytes = vec![1, 2, 3, 0];
        let steps: [[u8; 8]; 6] = [
            [60, 0, 0, 0, 0, 0, 0, 0],
            [255, 255, 0, 0, 0, 0, 0, 0],
            [255, 255, 7, 0xFE, 0xFF, 0, 0, 0],
            [254, 255, 0, 0, 0, 0, 0, 0],
            [127, 47, 1, 100, 0, 9, 0x00, 0x80],
            [255, 3, 0, 0, 0, 0, 0, 0],
        ];
        for step in steps {
            bytes.extend_from_slice(&step);
        }
        assert_eq!(
            decode_pattern(&bytes, 255).unwrap(),
            json!({"length": 3, "tracks": [[[60, 0, 0, 0, 0, 0], null, [255, 255, 7, -2, 0, 0]], [[254, 255, 0, 0, 0, 0], [127, 47, 1, 100, 9, -32768], null]]})
        );
        // Another value for "no note".
        assert_eq!(decode_pattern(&bytes, 254).unwrap()["tracks"][1][0], Value::Null);
        assert_eq!(decode_pattern(&[1, 0, 0, 0], 255).unwrap(), json!({"length": 0, "tracks": []}));
        assert_eq!(decode_pattern(&[1, 2], 255).unwrap_err(), "has 2 bytes, less than its header");
        assert_eq!(decode_pattern(&[2, 0, 0, 0], 255).unwrap_err(), "has step data of version 2; this SuperTracker reads version 1");
        assert_eq!(decode_pattern(&bytes[..bytes.len() - 1], 255).unwrap_err(), "has 51 bytes where its header (2 tracks of 3 rows) says 52");
    }

    #[test]
    fn a_sample_is_kept_only_when_it_is_a_wave_file() {
        let mut wave = Vec::new();
        wave.extend_from_slice(b"RIFF");
        wave.extend_from_slice(&40u32.to_le_bytes());
        wave.extend_from_slice(b"WAVE");
        wave.extend_from_slice(b"fmt ");
        wave.extend_from_slice(&16u32.to_le_bytes());
        wave.extend_from_slice(&[1, 0, 1, 0, 0x44, 0xAC, 0, 0, 0x88, 0x58, 1, 0, 2, 0, 16, 0]);
        wave.extend_from_slice(b"data");
        wave.extend_from_slice(&4u32.to_le_bytes());
        wave.extend_from_slice(&[0, 0, 1, 0]);
        assert!(is_wave(&wave));
        let mut other = wave.clone();
        other[8..12].copy_from_slice(b"AVI ");
        assert!(!is_wave(&other));
        let mut no_data = wave.clone();
        no_data[36..40].copy_from_slice(b"LIST");
        assert!(!is_wave(&no_data));
        assert!(!is_wave(&wave[..20]));
        assert!(!is_wave(b""));
        assert!(!is_wave(&[0; 100]));
        // A chunk before fmt with an odd size is stepped over.
        let mut padded = wave[..12].to_vec();
        padded.extend_from_slice(b"JUNK");
        padded.extend_from_slice(&3u32.to_le_bytes());
        padded.extend_from_slice(&[1, 2, 3, 0]);
        padded.extend_from_slice(&wave[12..]);
        assert!(is_wave(&padded));

        assert_eq!(sample_file_name(3, "kick 808"), "03 kick 808.wav");
        assert_eq!(sample_file_name(47, "a/b:c\\d\u{e9}"), "47 a_b_c_d_.wav");
        assert_eq!(sample_file_name(0, " .. "), "00 instrument.wav");
        assert_eq!(safe_name("", "Tracker project"), "Tracker project");
        assert_eq!(safe_name(&"x".repeat(100), "f").len(), 60);
    }

    #[test]
    fn the_device_errors_have_a_text() {
        let text = |error: u8, detail: u16| open_error_text(ProjectStatus { state: import_state::ERROR, error, detail });
        assert_eq!(text(import_error::NO_CARD, 0), "No SD card in the Tracker. Insert the card and try again.");
        assert_eq!(text(import_error::NOT_FOUND, 0), "The Tracker did not find that project on its card.");
        assert_eq!(text(import_error::UNREADABLE, 2), "The Tracker could not read the project: its pattern file is missing, damaged or of a version this firmware does not read.");
        assert_eq!(text(import_error::BUSY, 0), "The Tracker is busy with a firmware transfer. Try again when it is done.");
        assert_eq!(text(77, 0), "The Tracker could not open the project (error 77).");
    }
}
