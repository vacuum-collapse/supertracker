//! The files on the Tracker's SD card (`docs/polyend/CARD_FILES.md`): listing a folder and copying
//! a file to this computer, over the link.
//!
//! * A listing asks `CARD_DIR_REQ {req, start, path}` on from `start + entries received` until it
//!   has `total` entries (the device gives at most 24 a message, sometimes fewer).
//! * A fetch reads the file with `CARD_READ {req, offset, path}` from offset 0 upwards, four
//!   slices of at most 1024 bytes in flight, into a temporary file next to its place in the cache,
//!   and renames it when it is whole. A file already in the cache with the size the device
//!   reports is not read again. A cancelled or failed fetch leaves nothing. The first slice is
//!   asked for alone; when the work ends early, the service waits for the requests still in flight
//!   before anything else of the card or project kind is sent (`ImportLink::drain` in `service.rs`).
//! * The device serves one path at a time and answers `BUSY` for another while requests wait (and
//!   during a firmware transfer or a project import): `BUSY` is asked again after a short pause.
//!   A slice that is not answered in time, or answered `READ_ERROR`, is asked for again a few
//!   times.

use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::ids::{card_entry_flags, card_status, msg, IMPORT_CHUNK};
use crate::import::Wire;
use crate::messages::put_str;
use crate::service::Error;

/// The text for a device that cannot do it.
pub const NOT_SUPPORTED: &str = "This Tracker's controller firmware cannot show the files on its card. Update the controller firmware (Original Tracker).";

/// The bytes of a `CARD_DATA` payload before its `data`.
const DATA_HEADER: usize = 11;
/// The longest path the device takes.
pub const MAX_PATH: usize = 200;
/// The largest file a fetch copies (1 GB).
const MAX_FILE: u64 = 1 << 30;
/// The most entries one listing collects.
const MAX_ENTRIES: usize = 20_000;

/// How long card work waits for the device.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CardTimings {
    /// For the answer to one request (3 s).
    pub answer: Duration,
    /// How often an unanswered or failed request is sent again (3).
    pub retries: u32,
    /// The pause before a request answered `BUSY` is sent again (60 ms).
    pub busy_pause: Duration,
    /// How long `BUSY` is put up with before the work fails (5 s).
    pub busy_limit: Duration,
    /// How many slices of a file are asked for at once (4; the device drops a ninth).
    pub window: usize,
    /// The shortest time between two progress events (100 ms).
    pub event_interval: Duration,
}

impl Default for CardTimings {
    fn default() -> Self {
        CardTimings { answer: Duration::from_secs(3), retries: 3, busy_pause: Duration::from_millis(60), busy_limit: Duration::from_secs(5), window: 4, event_interval: Duration::from_millis(100) }
    }
}

/// `[CARD_DIR_REQ, req, start, path]`.
pub fn dir_req(req: u16, start: u16, path: &str) -> Vec<u8> {
    let mut message = vec![msg::CARD_DIR_REQ];
    message.extend_from_slice(&req.to_le_bytes());
    message.extend_from_slice(&start.to_le_bytes());
    put_str(&mut message, path);
    message
}

/// `[CARD_READ, req, offset, path]`.
pub fn read(req: u16, offset: u32, path: &str) -> Vec<u8> {
    let mut message = vec![msg::CARD_READ];
    message.extend_from_slice(&req.to_le_bytes());
    message.extend_from_slice(&offset.to_le_bytes());
    put_str(&mut message, path);
    message
}

/// One entry of a folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    /// `CardEntryFlags` bits.
    pub flags: u8,
    /// The file's size in bytes; 0 for a folder.
    pub size: u32,
    /// The name.
    pub name: String,
}

/// A `CARD_DIR`: one part of a folder's listing.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Dir {
    /// The `req` of the request it answers.
    pub req: u16,
    /// The position of `entries[0]` in the whole listing.
    pub start: u16,
    /// How many entries the folder has.
    pub total: u16,
    /// `CardStatus`.
    pub status: u8,
    /// The entries.
    pub entries: Vec<Entry>,
}

fn u16_at(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes([*bytes.get(at)?, *bytes.get(at + 1)?]))
}

fn u32_at(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes([*bytes.get(at)?, *bytes.get(at + 1)?, *bytes.get(at + 2)?, *bytes.get(at + 3)?]))
}

impl Dir {
    /// Decodes a `CARD_DIR` payload.
    pub fn parse(payload: &[u8]) -> Option<Dir> {
        let (req, start, total, status) = (u16_at(payload, 0)?, u16_at(payload, 2)?, u16_at(payload, 4)?, *payload.get(6)?);
        let count = *payload.get(7)? as usize;
        let mut at = 8;
        let mut entries = Vec::with_capacity(count);
        for _ in 0..count {
            let flags = *payload.get(at)?;
            let size = u32_at(payload, at + 1)?;
            let length = *payload.get(at + 5)? as usize;
            let name = String::from_utf8_lossy(payload.get(at + 6..at + 6 + length)?).into_owned();
            entries.push(Entry { flags, size, name });
            at += 6 + length;
        }
        Some(Dir { req, start, total, status, entries })
    }

    /// `[CARD_DIR, req, start, total, status, entries]` (the fake device sends it).
    pub fn message(&self) -> Vec<u8> {
        let mut message = vec![msg::CARD_DIR];
        for value in [self.req, self.start, self.total] {
            message.extend_from_slice(&value.to_le_bytes());
        }
        message.push(self.status);
        message.push(self.entries.len().min(255) as u8);
        for entry in self.entries.iter().take(255) {
            message.push(entry.flags);
            message.extend_from_slice(&entry.size.to_le_bytes());
            put_str(&mut message, &entry.name);
        }
        message
    }
}

/// A `CARD_DATA`: one slice of a file.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Data {
    /// The `req` of the request it answers.
    pub req: u16,
    /// Where `data` starts in the file.
    pub offset: u32,
    /// The file's size.
    pub total: u32,
    /// `CardStatus`.
    pub status: u8,
    /// The bytes from `offset`.
    pub data: Vec<u8>,
}

impl Data {
    /// Decodes a `CARD_DATA` payload.
    pub fn parse(payload: &[u8]) -> Option<Data> {
        Some(Data { req: u16_at(payload, 0)?, offset: u32_at(payload, 2)?, total: u32_at(payload, 6)?, status: *payload.get(10)?, data: payload.get(DATA_HEADER..)?.to_vec() })
    }

    /// `[CARD_DATA, req, offset, total, status, data]`.
    pub fn message(&self) -> Vec<u8> {
        let mut message = vec![msg::CARD_DATA];
        message.extend_from_slice(&self.req.to_le_bytes());
        message.extend_from_slice(&self.offset.to_le_bytes());
        message.extend_from_slice(&self.total.to_le_bytes());
        message.push(self.status);
        message.extend_from_slice(&self.data);
        message
    }
}

/// A path as the device takes it: absolute, `/` separated, printable ASCII, at most
/// [`MAX_PATH`] characters, no empty, `.` or `..` part, no trailing slash (the root is `/`).
/// Returns it without doubled slashes, or the sentence that says what is wrong.
pub fn card_path(path: &str) -> Result<String, Error> {
    let trimmed = path.trim();
    let text = if trimmed.is_empty() { "/" } else { trimmed };
    let bad = |why: &str| Error(format!("\"{text}\" is not a path on the Tracker's card: {why}."));
    if !text.starts_with('/') {
        return Err(bad("it has to start with /"));
    }
    if !text.bytes().all(|byte| (0x20..0x7F).contains(&byte)) || text.contains('\\') {
        return Err(bad("only plain ASCII characters can be sent"));
    }
    let parts: Vec<&str> = text.split('/').filter(|part| !part.is_empty()).collect();
    if parts.iter().any(|part| *part == "." || *part == "..") {
        return Err(bad("it may not contain . or .."));
    }
    let clean = format!("/{}", parts.join("/"));
    if clean.len() > MAX_PATH {
        return Err(bad("it is longer than 200 characters"));
    }
    Ok(clean)
}

/// Where a card file is kept on this computer: `base` and the card's path below it.
pub fn cache_path(base: &Path, path: &str) -> PathBuf {
    path.split('/').filter(|part| !part.is_empty()).fold(base.to_path_buf(), |folder, part| folder.join(part))
}

/// The sentence of a `CardStatus` that ends the work.
pub fn status_text(status: u8, path: &str, folder: bool) -> String {
    match status {
        card_status::NO_CARD => "No SD card in the Tracker. Insert the card and try again.".into(),
        card_status::NOT_FOUND => format!("The Tracker's card has no {} {path}.", if folder { "folder" } else { "file" }),
        card_status::WRONG_KIND if folder => format!("{path} on the Tracker's card is a file, not a folder."),
        card_status::WRONG_KIND => format!("{path} on the Tracker's card is a folder, not a file."),
        card_status::READ_ERROR => format!("The Tracker could not read {path} from its card."),
        card_status::BAD_OFFSET => format!("The Tracker refused a part of {path}: the file changed or is shorter than it said."),
        card_status::BUSY => "The Tracker is busy (a firmware transfer or a project import is running). Try again when it is done.".into(),
        other => format!("The Tracker answered with card status {other} for {path}."),
    }
}

/// Sends `message(req)` until an answer for that `req` comes that is not `BUSY`. `parse` reads
/// an answer: `(req, status, value)`.
fn ask<T>(wire: &dyn Wire, timings: &CardTimings, req: &mut u16, message: &dyn Fn(u16) -> Vec<u8>, parse: &dyn Fn(u8, &[u8]) -> Option<(u16, u8, T)>, what: &str) -> Result<(u8, T), Error> {
    let busy_until = Instant::now() + timings.busy_limit;
    let mut silent = 0;
    loop {
        *req = req.wrapping_add(1);
        wire.send(message(*req))?;
        let deadline = Instant::now() + timings.answer;
        let answer = 'answer: loop {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break None;
            }
            for (id, payload) in wire.wait(left)? {
                if let Some((answered, status, value)) = parse(id, &payload) {
                    if answered == *req {
                        break 'answer Some((status, value));
                    }
                }
            }
        };
        match answer {
            Some((card_status::BUSY, _)) if Instant::now() < busy_until => {
                // Requests of the path before this one may still wait on the device.
                let pause = Instant::now() + timings.busy_pause;
                while Instant::now() < pause {
                    wire.wait(pause.saturating_duration_since(Instant::now()))?;
                }
            }
            Some(answer) => return Ok(answer),
            None => {
                silent += 1;
                if silent > timings.retries {
                    return Err(Error(format!("The Tracker did not answer for {what}. Check that it shows the controller screen and try again.")));
                }
            }
        }
    }
}

/// Lists the folder `path`: `{path, entries: [{name, dir, size}]}`, as the device orders them
/// (folders first, each group by name).
pub(crate) fn list(wire: &dyn Wire, timings: &CardTimings, req: &mut u16, path: &str) -> Result<Value, Error> {
    let path = card_path(path)?;
    let mut entries: Vec<Value> = Vec::new();
    loop {
        let start = entries.len() as u16;
        let parse = |id: u8, payload: &[u8]| (id == msg::CARD_DIR).then(|| Dir::parse(payload)).flatten().map(|dir| (dir.req, dir.status, dir));
        let (status, dir) = ask(wire, timings, req, &|req| dir_req(req, start, &path), &parse, &format!("the folder {path}"))?;
        if status != card_status::OK {
            return Err(Error(status_text(status, &path, true)));
        }
        let got = dir.entries.len();
        for entry in dir.entries {
            entries.push(json!({ "name": entry.name, "dir": entry.flags & card_entry_flags::DIR != 0, "size": entry.size }));
        }
        if got == 0 || entries.len() >= dir.total as usize || entries.len() >= MAX_ENTRIES {
            break;
        }
    }
    Ok(json!({ "path": path, "entries": entries }))
}

/// Removes the temporary file unless the fetch completed.
struct Partial {
    path: PathBuf,
    keep: bool,
}

impl Drop for Partial {
    fn drop(&mut self) {
        if !self.keep {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

/// Copies the card file `path` into the cache under `base`: `{path: <local file>, bytes, cached}`.
pub(crate) fn fetch(wire: &dyn Wire, timings: &CardTimings, req: &mut u16, path: &str, base: &Path) -> Result<Value, Error> {
    let path = card_path(path)?;
    if path == "/" {
        return Err(Error(status_text(card_status::WRONG_KIND, &path, false)));
    }
    let target = cache_path(base, &path);
    let progress = |state: &str, done: u64, total: u64| wire.emit("polyend.cardProgress", json!({ "path": path, "state": state, "done": done, "total": total }));
    let result = fetch_into(wire, timings, req, &path, &target, &progress);
    if let Err(error) = &result {
        wire.emit("polyend.cardProgress", json!({ "path": path, "state": if error.0.contains("cancelled") { "cancelled" } else { "error" }, "done": 0, "total": 0, "error": error.0 }));
    }
    result
}

fn fetch_into(wire: &dyn Wire, timings: &CardTimings, req: &mut u16, path: &str, target: &Path, progress: &dyn Fn(&str, u64, u64)) -> Result<Value, Error> {
    let done = |bytes: u64, cached: bool| json!({ "path": target.to_string_lossy(), "bytes": bytes, "cached": cached });
    let io = |error: std::io::Error| Error(format!("The copy of {path} could not be written to {}: {error}", target.display()));
    let parse = |id: u8, payload: &[u8]| (id == msg::CARD_DATA).then(|| Data::parse(payload)).flatten().map(|data| (data.req, data.status, data));
    progress("reading", 0, 0);
    // The first slice says how large the file is.
    let (status, first) = ask(wire, timings, req, &|req| read(req, 0, path), &parse, path)?;
    if status != card_status::OK {
        return Err(Error(status_text(status, path, false)));
    }
    let total = first.total as u64;
    if total > MAX_FILE {
        return Err(Error(format!("{path} has {total} bytes; files of up to {MAX_FILE} are copied.")));
    }
    if std::fs::metadata(target).is_ok_and(|found| found.is_file() && found.len() == total) {
        progress("done", total, total);
        return Ok(done(total, true));
    }
    let step = IMPORT_CHUNK.min(wire.max_payload().saturating_sub(DATA_HEADER)).max(1);
    if first.data.len() > IMPORT_CHUNK || first.data.len() as u64 > total || (first.data.is_empty() && total > 0) || (first.data.len() < step && (first.data.len() as u64) < total) {
        return Err(Error(format!("The Tracker sent a part of {path} that does not fit the file. The copy was stopped.")));
    }
    if let Some(folder) = target.parent() {
        std::fs::create_dir_all(folder).map_err(io)?;
    }
    static SERIAL: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let name = target.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
    let mut partial = Partial { path: target.with_file_name(format!(".{name}.part-{}-{}", std::process::id(), SERIAL.fetch_add(1, std::sync::atomic::Ordering::Relaxed))), keep: false };
    let mut file = std::fs::File::create(&partial.path).map_err(io)?;
    file.write_all(&first.data).map_err(io)?;
    // Bytes 0..written are in the file; slices beyond wait in `pieces`; `flight`: offset -> (req, deadline).
    let mut written = first.data.len() as u64;
    let mut pieces: BTreeMap<u64, Vec<u8>> = BTreeMap::new();
    let mut flight: BTreeMap<u64, (u16, Instant)> = BTreeMap::new();
    let mut failures: BTreeMap<u64, u32> = BTreeMap::new();
    let mut busy_until: Option<Instant> = None;
    // After a BUSY nothing is asked for a moment.
    let mut hold_until = Instant::now();
    let mut last_event = Instant::now();
    let window = timings.window.clamp(1, 8);
    while written < total {
        let now = Instant::now();
        // Late requests are asked again.
        let late: Vec<u64> = flight.iter().filter(|(_, (_, deadline))| now >= *deadline).map(|(offset, _)| *offset).collect();
        for offset in late {
            flight.remove(&offset);
            let count = failures.entry(offset).or_insert(0);
            *count += 1;
            if *count > timings.retries {
                return Err(Error(format!("The Tracker did not answer for {path} (at byte {offset}). The copy was stopped.")));
            }
        }
        let mut offset = written;
        while now >= hold_until && flight.len() < window && offset < total {
            if !flight.contains_key(&offset) && !pieces.contains_key(&offset) {
                *req = req.wrapping_add(1);
                wire.send(read(*req, offset as u32, path))?;
                flight.insert(offset, (*req, now + timings.answer));
            }
            offset += step as u64;
        }
        let mut wait = flight.values().map(|(_, deadline)| deadline.saturating_duration_since(now)).min().unwrap_or(timings.answer);
        if now < hold_until {
            wait = wait.min(hold_until - now);
        }
        let wait = wait.max(Duration::from_millis(1));
        for (id, payload) in wire.wait(wait)? {
            let Some(data) = (id == msg::CARD_DATA).then(|| Data::parse(&payload)).flatten() else { continue };
            let offset = data.offset as u64;
            // Only what was asked for and still waits.
            if flight.get(&offset).is_none_or(|(waiting, _)| *waiting != data.req) {
                continue;
            }
            flight.remove(&offset);
            match data.status {
                card_status::OK => {}
                card_status::BUSY | card_status::READ_ERROR => {
                    // Asked again by the loop: BUSY for a while, a read error a few times.
                    if data.status == card_status::BUSY {
                        let until = *busy_until.get_or_insert(Instant::now() + timings.busy_limit);
                        if Instant::now() >= until {
                            return Err(Error(status_text(card_status::BUSY, path, false)));
                        }
                        hold_until = Instant::now() + timings.busy_pause;
                    } else {
                        let count = failures.entry(offset).or_insert(0);
                        *count += 1;
                        if *count > timings.retries {
                            return Err(Error(status_text(card_status::READ_ERROR, path, false)));
                        }
                    }
                    continue;
                }
                other => return Err(Error(status_text(other, path, false))),
            }
            let expected = (step as u64).min(total - offset) as usize;
            if data.total as u64 != total || data.data.len() != expected {
                return Err(Error(format!("The Tracker sent a part of {path} that does not fit the file (it may have changed). The copy was stopped.")));
            }
            busy_until = None;
            pieces.insert(offset, data.data);
            while let Some(piece) = pieces.remove(&written) {
                file.write_all(&piece).map_err(io)?;
                written += piece.len() as u64;
            }
        }
        if last_event.elapsed() >= timings.event_interval {
            last_event = Instant::now();
            progress("reading", written, total);
        }
    }
    file.sync_all().map_err(io)?;
    drop(file);
    std::fs::rename(&partial.path, target).map_err(io)?;
    partial.keep = true;
    progress("done", total, total);
    Ok(done(total, false))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_messages_are_laid_out_as_protocol_json_says() {
        assert_eq!(dir_req(0x0102, 24, "/a"), vec![127, 0x02, 0x01, 24, 0, 2, b'/', b'a']);
        assert_eq!(read(0x0102, 0x0A0B0C0D, "/x.wav"), [&[129, 0x02, 0x01, 0x0D, 0x0C, 0x0B, 0x0A, 6][..], b"/x.wav"].concat());
        let dir = Dir { req: 7, start: 24, total: 26, status: 0, entries: vec![Entry { flags: 1, size: 0, name: "Drums".into() }, Entry { flags: 0, size: 0x01020304, name: "a.wav".into() }] };
        assert_eq!(dir.message(), [&[128, 7, 0, 24, 0, 26, 0, 0, 2, 1, 0, 0, 0, 0, 5][..], b"Drums", &[0, 4, 3, 2, 1, 5], b"a.wav"].concat());
        assert_eq!(Dir::parse(&dir.message()[1..]), Some(dir));
        assert_eq!(Dir::parse(&[0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 9, b'x']), None, "a name cut short");
        let data = Data { req: 0x0102, offset: 0x0A0B0C0D, total: 0x01020304, status: 6, data: vec![9, 8] };
        assert_eq!(data.message(), vec![130, 0x02, 0x01, 0x0D, 0x0C, 0x0B, 0x0A, 0x04, 0x03, 0x02, 0x01, 6, 9, 8]);
        assert_eq!(Data::parse(&data.message()[1..]), Some(data));
        assert_eq!(Data::parse(&[0; 10]), None);
    }

    #[test]
    fn a_path_is_absolute_plain_and_stays_on_the_card() {
        assert_eq!(card_path("").unwrap(), "/");
        assert_eq!(card_path(" / ").unwrap(), "/");
        assert_eq!(card_path("/Samples//Drums/").unwrap(), "/Samples/Drums");
        assert_eq!(card_path("/a b/kick 01.wav").unwrap(), "/a b/kick 01.wav");
        for (bad, why) in [("Samples", "start with /"), ("/a/../b", ". or .."), ("/./a", ". or .."), ("/caf\u{e9}", "plain ASCII"), ("/a\\b", "plain ASCII"), ("/a\nb", "plain ASCII")] {
            let error = card_path(bad).unwrap_err().0;
            assert!(error.contains(why), "{bad}: {error}");
        }
        assert!(card_path(&format!("/{}", "x".repeat(200))).unwrap_err().0.contains("longer than 200"));
        assert_eq!(card_path(&format!("/{}", "x".repeat(199))).unwrap().len(), 200);
        assert_eq!(cache_path(Path::new("/support/Polyend Card"), "/Samples/Drums/kick 01.wav"), Path::new("/support/Polyend Card/Samples/Drums/kick 01.wav"));
        assert_eq!(status_text(card_status::WRONG_KIND, "/a", true), "/a on the Tracker's card is a file, not a folder.");
        assert_eq!(status_text(card_status::NOT_FOUND, "/a.wav", false), "The Tracker's card has no file /a.wav.");
    }
}
