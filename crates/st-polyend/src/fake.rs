//! A controller that exists only in memory, for tests of this crate and of the host: register it
//! under a path, let the session open it, and play the device. By default it answers `HELLO` with
//! a `HELLO_ACK` and `PING` with a `PONG`, like the firmware; both can be switched off to script
//! the device by hand.
//!
//! It also plays the device half of the firmware transfer (`FILE_*`, firmware 0.1.1): it accepts
//! the file into a card that exists only in memory, acknowledges every chunk with
//! `FILE_STATUS PROGRESS` (or holds the acknowledgements until the test releases them), checks size,
//! CRC-32 and Intel HEX at `FILE_END`, answers `STORED` or an error, and for FLASH counts down,
//! sends `FLASHING` and `BYE FIRMWARE_UPDATE`, goes away and comes back with new firmware
//! ([`FileBehaviour`]).
//!
//! And the device half of the project import (`TP_*`, firmware 0.2.0; `docs/polyend/PROJECT_IMPORT.md`):
//! a card of projects whose items a test gives as bytes ([`ImportCard`]). It answers only when
//! its `HELLO_ACK` sets `Caps.PROJECT_IMPORT`; [`default_info`] is a firmware that does not.
//! And of the card browser (`CARD_*`; `docs/polyend/CARD_FILES.md`): a card of files and folders
//! ([`CardFiles`]), answered when `HELLO_ACK` sets `Caps.CARD_FILES` ([`card_info`]).

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use crate::firmware::{crc32, looks_like_hex, valid_name_for};
use crate::framing::{encode, Decoder, Frame, FrameError};
use crate::ids::{
    bye_reason, caps, error_code, file_action, file_error, file_state, import_error, import_list_flags, import_read_status, import_state, msg, FILE_CHUNK, FILE_MAX_SIZE, IMPORT_CHUNK,
    MAX_LIST_ITEMS_PER_MESSAGE, PROTO_MAJOR, PROTO_MINOR,
};
use crate::card;
use crate::ids::{card_entry_flags, card_status};
use crate::import::{Data, List, ProjectStatus};
use crate::messages::DeviceInfo;
use crate::model::Model;
use crate::transport::{Connection, Discovery, PortReader, PortWriter, Transport};

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The device a fake answers `HELLO` with unless told otherwise.
pub fn default_info() -> DeviceInfo {
    DeviceInfo { fw_version: "0.1.0".into(), build_id: "test".into(), proto_major: PROTO_MAJOR, proto_minor: PROTO_MINOR, serial: 4242, caps: 0x3F, max_payload: 2048 }
}

/// [`default_info`] as firmware 0.2.0 reports itself: with `Caps.PROJECT_IMPORT`.
pub fn import_info() -> DeviceInfo {
    DeviceInfo { fw_version: "0.2.0".into(), caps: 0x3F | caps::PROJECT_IMPORT, ..default_info() }
}

/// [`default_info`] as a firmware with the card browser reports itself: `Caps.PROJECT_IMPORT`
/// and `Caps.CARD_FILES`.
pub fn card_info() -> DeviceInfo {
    DeviceInfo { fw_version: "0.2.0".into(), caps: 0x3F | caps::PROJECT_IMPORT | caps::CARD_FILES, ..default_info() }
}

/// The files of the fake device's card, and how it misbehaves.
#[derive(Debug, Clone)]
pub struct CardFiles {
    /// An SD card is in.
    pub card: bool,
    /// The files: absolute path -> content. Their folders exist by them.
    pub files: std::collections::BTreeMap<String, Vec<u8>>,
    /// Empty folders (absolute paths).
    pub folders: Vec<String>,
    /// A listing request that does not continue where the last answer ended gets at most this
    /// many entries (the firmware's slow path); 0: always a full page.
    pub short_page: usize,
    /// The next this many requests (listings and reads) are answered `BUSY`.
    pub busy: u32,
    /// The next this many `CARD_READ` are not answered.
    pub silent_reads: u32,
    /// Only this many more `CARD_READ` are answered; the ones after them are not.
    pub answered_reads: Option<u32>,
    /// Reads at this offset answer `READ_ERROR` this many times first.
    pub read_errors: HashMap<u32, u32>,
}

impl Default for CardFiles {
    fn default() -> Self {
        CardFiles { card: true, files: Default::default(), folders: Vec::new(), short_page: 0, busy: 0, silent_reads: 0, answered_reads: None, read_errors: HashMap::new() }
    }
}

#[derive(Default)]
struct CardState {
    files: CardFiles,
    /// Every `CARD_DIR_REQ`: `(start, path)`.
    lists: Vec<(u16, String)>,
    /// Every `CARD_READ`: `(offset, path)`.
    reads: Vec<(u32, String)>,
    /// When every card and project request arrived: `(time, message id)`.
    log: Vec<(Instant, u8)>,
    /// Where the last listing answer ended: `(path, next start)`.
    cursor: Option<(String, usize)>,
}

/// The card the fake device imports projects from, and how it misbehaves.
#[derive(Debug, Clone)]
pub struct ImportCard {
    /// An SD card is in.
    pub card: bool,
    /// The saved projects, as the device lists them.
    pub projects: Vec<String>,
    /// The card holds the working copy of the last open project.
    pub workspace: bool,
    /// The items of the project (whichever is opened): `(kind, index)` → bytes.
    pub items: HashMap<(u8, u16), Vec<u8>>,
    /// `TP_OPEN` fails with this `(ImportError, detail)`.
    pub open_error: Option<(u8, u16)>,
    /// `TP_OPEN` is not answered.
    pub never_opens: bool,
    /// The slice `(kind, index, offset)` answers `READ_ERROR` this many times before its bytes.
    pub read_errors: HashMap<(u8, u16, u32), u32>,
    /// The next this many `TP_READ` are not answered.
    pub silent_reads: u32,
    /// Every `TP_DATA` is sent twice.
    pub duplicate: bool,
    /// Every other `TP_DATA` waits until the answer to the next `TP_READ` went out (out of order).
    pub swap: bool,
    /// The most bytes of one `TP_DATA`.
    pub chunk: usize,
}

impl Default for ImportCard {
    fn default() -> Self {
        ImportCard {
            card: true,
            projects: Vec::new(),
            workspace: false,
            items: HashMap::new(),
            open_error: None,
            never_opens: false,
            read_errors: HashMap::new(),
            silent_reads: 0,
            duplicate: false,
            swap: false,
            chunk: IMPORT_CHUNK,
        }
    }
}

#[derive(Default)]
struct ImportState {
    card: ImportCard,
    /// The project that is open (`""`: the working copy).
    open: Option<String>,
    /// Every `TP_OPEN` name, in order.
    opens: Vec<String>,
    /// Every `TP_READ`: `(req, kind, index, offset)`.
    reads: Vec<(u16, u8, u16, u32)>,
    closes: usize,
    /// A `TP_DATA` that waits for the next one ([`ImportCard::swap`]).
    held: Option<Vec<u8>>,
    answered: usize,
}

/// How the fake device handles a file transfer. The default: a card is in, every chunk is
/// acknowledged at once, the file is checked honestly, FLASH counts down 20 ms and then the device
/// restarts with its current [`DeviceInfo`].
#[derive(Debug, Clone)]
pub struct FileBehaviour {
    /// The firmware knows the `FILE_*` messages (false: firmware 0.1.0, `ERROR UNKNOWN_MESSAGE`).
    pub supported: bool,
    /// An SD card is in.
    pub card: bool,
    /// Report errors as `ERROR {code BAD_PAYLOAD, msgId, detail: FileError}` instead of
    /// `FILE_STATUS ERROR`.
    pub errors_as_error_message: bool,
    /// Writing to the card fails at `FILE_END` (`WRITE`).
    pub write_fails: bool,
    /// One byte is changed on its way to the card (`CRC` at `FILE_END`).
    pub corrupt: bool,
    /// Another transfer runs (`BUSY` at `FILE_BEGIN`).
    pub busy: bool,
    /// `FILE_STATUS PROGRESS` waits for [`FakeDevice::release_acks`].
    pub manual_acks: bool,
    /// `READY` is never sent.
    pub silent: bool,
    /// `STORED` is never sent.
    pub never_stored: bool,
    /// The countdown is cancelled (a key on the device): `CANCELLED`.
    pub cancel_countdown: bool,
    /// The FLASH countdown.
    pub countdown: Duration,
    /// Between `BYE FIRMWARE_UPDATE` and the port going away.
    pub bye_to_unplug: Duration,
    /// How long the device is away while the boot loader flashes.
    pub flashing_time: Duration,
    /// What it answers `HELLO` with after the update (`None`: what it answered before).
    pub new_firmware: Option<DeviceInfo>,
    /// The device comes back after the update.
    pub comes_back: bool,
    /// It stays away after `flashing_time` until [`FakeDevice::release_return`] is called: a
    /// test can look at the host while the device is away without racing a timer.
    pub manual_return: bool,
}

impl Default for FileBehaviour {
    fn default() -> Self {
        FileBehaviour {
            supported: true,
            card: true,
            errors_as_error_message: false,
            write_fails: false,
            corrupt: false,
            busy: false,
            manual_acks: false,
            silent: false,
            never_stored: false,
            cancel_countdown: false,
            countdown: Duration::from_millis(20),
            bye_to_unplug: Duration::from_millis(20),
            flashing_time: Duration::from_millis(50),
            new_firmware: None,
            comes_back: true,
            manual_return: false,
        }
    }
}

/// A transfer the fake device is receiving.
#[derive(Debug, Clone, Default)]
struct Incoming {
    name: String,
    size: usize,
    crc: u32,
    data: Vec<u8>,
    /// Bytes written but not yet acknowledged (manual acks), as chunk ends.
    unacked: VecDeque<usize>,
}

#[derive(Default)]
struct FileState {
    /// [`FakeDevice::release_return`] was called.
    return_released: bool,
    behaviour: FileBehaviour,
    incoming: Option<Incoming>,
    /// `(offset, length)` of every `FILE_DATA`, in order.
    chunks: Vec<(u32, usize)>,
    /// The most chunks that were unacknowledged at once (manual acks).
    most_unacked: usize,
    /// The card: name → content.
    card: HashMap<String, Vec<u8>>,
    /// A countdown is running and may still be cancelled by `FILE_ABORT`.
    countdown: bool,
    aborts: usize,
    flashes: usize,
}

struct DeviceState {
    plugged: bool,
    generation: u64,
    open_ends: usize,
    opens: usize,
    to_host: VecDeque<u8>,
    decoder: Decoder,
    received: Vec<Frame>,
    receive_errors: Vec<FrameError>,
    raw: Vec<u8>,
    hello_ack: Option<DeviceInfo>,
    pong: bool,
    seq: u8,
    file: FileState,
    import: ImportState,
    card: CardState,
}

/// The device side of a fake port.
#[derive(Clone)]
pub struct FakeDevice {
    state: Arc<(Mutex<DeviceState>, Condvar)>,
}

impl Default for FakeDevice {
    fn default() -> Self {
        Self::new()
    }
}

impl FakeDevice {
    /// A plugged-in device that answers `HELLO` and `PING` by itself.
    pub fn new() -> Self {
        FakeDevice {
            state: Arc::new((
                Mutex::new(DeviceState {
                    plugged: true,
                    generation: 0,
                    open_ends: 0,
                    opens: 0,
                    to_host: VecDeque::new(),
                    decoder: Decoder::new(),
                    received: Vec::new(),
                    receive_errors: Vec::new(),
                    raw: Vec::new(),
                    hello_ack: Some(default_info()),
                    pong: true,
                    seq: 0,
                    file: FileState::default(),
                    import: ImportState::default(),
                    card: CardState::default(),
                }),
                Condvar::new(),
            )),
        }
    }

    /// What it answers `HELLO` with (`None`: it does not answer).
    pub fn set_hello_ack(&self, info: Option<DeviceInfo>) {
        lock(&self.state.0).hello_ack = info;
    }

    /// Whether it answers `PING`.
    pub fn set_pong(&self, pong: bool) {
        lock(&self.state.0).pong = pong;
    }

    /// Unplugs it: the open port fails, and it cannot be opened until [`plug`](Self::plug).
    pub fn unplug(&self) {
        let mut state = lock(&self.state.0);
        state.plugged = false;
        state.generation += 1;
        self.state.1.notify_all();
    }

    /// Plugs it in again.
    pub fn plug(&self) {
        let mut state = lock(&self.state.0);
        state.plugged = true;
        state.generation += 1;
        self.state.1.notify_all();
    }

    /// Sends a message `[msgId, payload...]` as a frame with the device's next `seq`.
    pub fn send(&self, message: &[u8]) {
        let mut state = lock(&self.state.0);
        push(&mut state, message);
        self.state.1.notify_all();
    }

    /// How it handles file transfers.
    pub fn set_file_behaviour(&self, behaviour: FileBehaviour) {
        lock(&self.state.0).file.behaviour = behaviour;
    }

    /// Changes how it handles file transfers.
    pub fn change_file_behaviour(&self, change: impl FnOnce(&mut FileBehaviour)) {
        change(&mut lock(&self.state.0).file.behaviour);
    }

    /// With [`FileBehaviour::manual_return`]: lets the device come back from its update.
    pub fn release_return(&self) {
        lock(&self.state.0).file.return_released = true;
        self.state.1.notify_all();
    }

    /// With [`FileBehaviour::manual_acks`]: acknowledges the next `count` chunks written.
    pub fn release_acks(&self, count: usize) {
        let mut state = lock(&self.state.0);
        let mut last = None;
        if let Some(incoming) = state.file.incoming.as_mut() {
            for _ in 0..count {
                match incoming.unacked.pop_front() {
                    Some(end) => last = Some(end),
                    None => break,
                }
            }
        }
        if let Some(end) = last {
            push(&mut state, &file_status(file_state::PROGRESS, 0, end));
        }
        self.state.1.notify_all();
    }

    /// The chunks received, as `(offset, length)`.
    pub fn file_chunks(&self) -> Vec<(u32, usize)> {
        lock(&self.state.0).file.chunks.clone()
    }

    /// The most chunks that waited for an acknowledgement at once (with manual acks).
    pub fn most_unacked(&self) -> usize {
        lock(&self.state.0).file.most_unacked
    }

    /// Chunks written and not acknowledged yet (with manual acks).
    pub fn unacked(&self) -> usize {
        lock(&self.state.0).file.incoming.as_ref().map_or(0, |incoming| incoming.unacked.len())
    }

    /// The files on the fake card.
    pub fn card(&self) -> HashMap<String, Vec<u8>> {
        lock(&self.state.0).file.card.clone()
    }

    /// The bytes of the transfer that runs (or ran last without being stored or dropped).
    pub fn incoming_bytes(&self) -> Option<Vec<u8>> {
        lock(&self.state.0).file.incoming.as_ref().map(|incoming| incoming.data.clone())
    }

    /// How often `FILE_ABORT` arrived.
    pub fn file_aborts(&self) -> usize {
        lock(&self.state.0).file.aborts
    }

    /// How often it started an update.
    pub fn flashes(&self) -> usize {
        lock(&self.state.0).file.flashes
    }

    /// The card it imports projects from.
    pub fn set_import_card(&self, card: ImportCard) {
        lock(&self.state.0).import.card = card;
    }

    /// Changes the card.
    pub fn change_import_card(&self, change: impl FnOnce(&mut ImportCard)) {
        change(&mut lock(&self.state.0).import.card);
    }

    /// Every `TP_OPEN` name received, in order.
    pub fn import_opens(&self) -> Vec<String> {
        lock(&self.state.0).import.opens.clone()
    }

    /// Every `TP_READ` received: `(req, kind, index, offset)`.
    pub fn import_reads(&self) -> Vec<(u16, u8, u16, u32)> {
        lock(&self.state.0).import.reads.clone()
    }

    /// How often `TP_CLOSE` arrived.
    pub fn import_closes(&self) -> usize {
        lock(&self.state.0).import.closes
    }

    /// The project that is open (`Some("")`: the working copy).
    pub fn import_open(&self) -> Option<String> {
        lock(&self.state.0).import.open.clone()
    }

    /// The files on its card.
    pub fn set_card_files(&self, files: CardFiles) {
        lock(&self.state.0).card.files = files;
    }

    /// Changes the card's files or behaviour.
    pub fn change_card_files(&self, change: impl FnOnce(&mut CardFiles)) {
        change(&mut lock(&self.state.0).card.files);
    }

    /// Every `CARD_DIR_REQ` received: `(start, path)`.
    pub fn card_lists(&self) -> Vec<(u16, String)> {
        lock(&self.state.0).card.lists.clone()
    }

    /// When each request of the card and project kind (`TP_*`, `CARD_*`) arrived: `(time, message id)`.
    pub fn request_log(&self) -> Vec<(Instant, u8)> {
        lock(&self.state.0).card.log.clone()
    }

    /// Every `CARD_READ` received: `(offset, path)`.
    pub fn card_reads(&self) -> Vec<(u32, String)> {
        lock(&self.state.0).card.reads.clone()
    }

    /// The device half of the card browser; called with the state locked. A firmware without
    /// `Caps.CARD_FILES` ignores the messages.
    fn card_message(&self, state: &mut DeviceState, frame: &Frame) {
        if state.hello_ack.as_ref().is_none_or(|info| info.caps & caps::CARD_FILES == 0) {
            return;
        }
        let payload = &frame.payload;
        let req = payload.get(..2).map_or(0, |bytes| u16::from_le_bytes([bytes[0], bytes[1]]));
        let text = |at: usize| {
            let length = payload.get(at).copied().unwrap_or(0) as usize;
            String::from_utf8_lossy(payload.get(at + 1..at + 1 + length).unwrap_or_default()).into_owned()
        };
        let valid = |path: &str| card::card_path(path).is_ok_and(|clean| clean == path);
        let busy = state.card.files.busy > 0 || state.file.incoming.is_some();
        match frame.msg_id {
            msg::CARD_DIR_REQ => {
                let start = payload.get(2..4).map_or(0, |bytes| u16::from_le_bytes([bytes[0], bytes[1]]));
                let path = text(4);
                state.card.lists.push((start, path.clone()));
                let fail = |status: u8| card::Dir { req, start, total: 0, status, entries: Vec::new() };
                let files = state.card.files.clone();
                let answer = if busy {
                    state.card.files.busy = state.card.files.busy.saturating_sub(1);
                    fail(card_status::BUSY)
                } else if !files.card {
                    fail(card_status::NO_CARD)
                } else if !valid(&path) {
                    fail(card_status::NOT_FOUND)
                } else if files.files.contains_key(&path) {
                    fail(card_status::WRONG_KIND)
                } else {
                    let prefix = if path == "/" { "/".to_string() } else { format!("{path}/") };
                    let mut folders: Vec<String> = Vec::new();
                    let mut plain: Vec<(String, u32)> = Vec::new();
                    for name in files.files.keys().chain(files.folders.iter()) {
                        let Some(rest) = name.strip_prefix(&prefix) else { continue };
                        match rest.split_once('/') {
                            Some((folder, _)) => folders.push(folder.to_string()),
                            None if files.folders.contains(name) => folders.push(rest.to_string()),
                            None => plain.push((rest.to_string(), files.files[name].len() as u32)),
                        }
                    }
                    let exists = path == "/" || !folders.is_empty() || !plain.is_empty() || files.folders.contains(&path);
                    folders.sort_by_key(|name| name.to_lowercase());
                    folders.dedup();
                    plain.sort_by_key(|(name, _)| name.to_lowercase());
                    // As the firmware: no dot names, nothing over 60 characters.
                    let listed = |name: &str| !name.starts_with('.') && name.len() <= 60 && !name.is_empty();
                    let all: Vec<card::Entry> = folders
                        .into_iter()
                        .filter(|name| listed(name))
                        .map(|name| card::Entry { flags: card_entry_flags::DIR, size: 0, name })
                        .chain(plain.into_iter().filter(|(name, _)| listed(name)).map(|(name, size)| card::Entry { flags: 0, size, name }))
                        .collect();
                    if !exists {
                        fail(card_status::NOT_FOUND)
                    } else {
                        let continues = start == 0 || state.card.cursor.as_ref().is_some_and(|(at, next)| *at == path && *next == start as usize);
                        let page = if continues || files.short_page == 0 { MAX_LIST_ITEMS_PER_MESSAGE } else { files.short_page };
                        let entries: Vec<card::Entry> = all.iter().skip(start as usize).take(page).cloned().collect();
                        state.card.cursor = Some((path.clone(), start as usize + entries.len()));
                        card::Dir { req, start, total: all.len() as u16, status: card_status::OK, entries }
                    }
                };
                push(state, &answer.message());
            }
            msg::CARD_READ => {
                let offset = payload.get(2..6).map_or(0, |bytes| u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]));
                let path = text(6);
                state.card.reads.push((offset, path.clone()));
                if state.card.files.silent_reads > 0 {
                    state.card.files.silent_reads -= 1;
                    return;
                }
                match state.card.files.answered_reads.as_mut() {
                    Some(0) => return,
                    Some(left) => *left -= 1,
                    None => {}
                }
                let mut data = card::Data { req, offset, total: 0, status: card_status::OK, data: Vec::new() };
                let has_card = state.card.files.card;
                let failing = state.card.files.read_errors.get(&offset).is_some_and(|left| *left > 0);
                if busy {
                    data.status = card_status::BUSY;
                } else if !has_card {
                    data.status = card_status::NO_CARD;
                } else if failing {
                    if let Some(left) = state.card.files.read_errors.get_mut(&offset) {
                        *left -= 1;
                    }
                    data.status = card_status::READ_ERROR;
                } else {
                    match state.card.files.files.get(&path) {
                        None if !valid(&path) => data.status = card_status::NOT_FOUND,
                        None => {
                            let prefix = format!("{path}/");
                            let folder = path == "/" || state.card.files.folders.contains(&path) || state.card.files.files.keys().any(|name| name.starts_with(&prefix));
                            data.status = if folder { card_status::WRONG_KIND } else { card_status::NOT_FOUND };
                        }
                        Some(content) => {
                            data.total = content.len() as u32;
                            if !content.is_empty() && offset as usize >= content.len() {
                                data.status = card_status::BAD_OFFSET;
                            } else {
                                let end = (offset as usize + IMPORT_CHUNK).min(content.len());
                                data.data = content[(offset as usize).min(end)..end].to_vec();
                            }
                        }
                    }
                }
                if busy {
                    state.card.files.busy = state.card.files.busy.saturating_sub(1);
                }
                push(state, &data.message());
            }
            _ => {}
        }
    }

    /// The device half of the project import; called with the state locked. A firmware without
    /// `Caps.PROJECT_IMPORT` ignores the messages, as section 2 of PROTOCOL.md says.
    fn import_message(&self, state: &mut DeviceState, frame: &Frame) {
        if state.hello_ack.as_ref().is_none_or(|info| info.caps & caps::PROJECT_IMPORT == 0) {
            return;
        }
        let card = state.import.card.clone();
        let payload = &frame.payload;
        let u16_at = |at: usize| payload.get(at..at + 2).map_or(0, |bytes| u16::from_le_bytes([bytes[0], bytes[1]]));
        match frame.msg_id {
            msg::TP_LIST_REQ => {
                let start = u16_at(0) as usize;
                let list = if card.card {
                    let names = card.projects.iter().skip(start).take(MAX_LIST_ITEMS_PER_MESSAGE).cloned().collect();
                    List { start: start as u16, total: card.projects.len() as u16, flags: if card.workspace { import_list_flags::WORKSPACE } else { 0 }, names }
                } else {
                    List { start: start as u16, total: 0, flags: import_list_flags::NO_CARD, names: Vec::new() }
                };
                push(state, &list.message());
            }
            msg::TP_OPEN => {
                let length = payload.first().copied().unwrap_or(0) as usize;
                let name = String::from_utf8_lossy(payload.get(1..1 + length).unwrap_or_default()).into_owned();
                state.import.opens.push(name.clone());
                state.import.open = None;
                state.import.held = None;
                if card.never_opens {
                    return;
                }
                let error = if state.file.incoming.is_some() {
                    Some((import_error::BUSY, 0))
                } else if !card.card {
                    Some((import_error::NO_CARD, 0))
                } else if let Some(error) = card.open_error {
                    Some(error)
                } else if (name.is_empty() && !card.workspace) || (!name.is_empty() && !card.projects.contains(&name)) {
                    Some((import_error::NOT_FOUND, 0))
                } else {
                    None
                };
                let status = match error {
                    Some((error, detail)) => ProjectStatus { state: import_state::ERROR, error, detail },
                    None => {
                        state.import.open = Some(name);
                        ProjectStatus { state: import_state::OPEN, error: import_error::NONE, detail: 0 }
                    }
                };
                push(state, &status.message());
            }
            msg::TP_READ => {
                let (req, kind, index) = (u16_at(0), payload.get(2).copied().unwrap_or(0), u16_at(3));
                let offset = payload.get(5..9).map_or(0, |bytes| u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]));
                state.import.reads.push((req, kind, index, offset));
                if state.import.card.silent_reads > 0 {
                    state.import.card.silent_reads -= 1;
                    return;
                }
                let mut data = Data { req, kind, index, offset, total: 0, status: import_read_status::OK, data: Vec::new() };
                let failing = state.import.card.read_errors.get_mut(&(kind, index, offset)).filter(|left| **left > 0);
                if state.import.open.is_none() {
                    data.status = import_read_status::NOT_OPEN;
                } else if let Some(left) = failing {
                    *left -= 1;
                    data.status = import_read_status::READ_ERROR;
                } else {
                    match card.items.get(&(kind, index)) {
                        None => data.status = import_read_status::NO_SUCH_ITEM,
                        Some(item) if offset as usize > item.len() => {
                            data.total = item.len() as u32;
                            data.status = import_read_status::BAD_OFFSET;
                        }
                        Some(item) => {
                            data.total = item.len() as u32;
                            let end = (offset as usize + card.chunk.clamp(1, IMPORT_CHUNK)).min(item.len());
                            data.data = item[offset as usize..end].to_vec();
                        }
                    }
                }
                let message = data.message();
                state.import.answered += 1;
                if card.swap && state.import.held.is_none() && state.import.answered % 2 == 1 {
                    state.import.held = Some(message);
                    return;
                }
                push(state, &message);
                if card.duplicate {
                    push(state, &message);
                }
                if let Some(held) = state.import.held.take() {
                    push(state, &held);
                }
            }
            msg::TP_CLOSE => {
                state.import.closes += 1;
                state.import.open = None;
                state.import.held = None;
                push(state, &ProjectStatus { state: import_state::CLOSED, error: import_error::NONE, detail: 0 }.message());
            }
            _ => {}
        }
    }

    /// The device half of the file transfer; called with the state locked.
    fn file_message(&self, state: &mut DeviceState, frame: &Frame) {
        let behaviour = state.file.behaviour.clone();
        if !behaviour.supported {
            if (msg::FILE_BEGIN..=msg::FILE_ABORT).contains(&frame.msg_id) {
                push(state, &[msg::ERROR, error_code::UNKNOWN_MESSAGE, frame.msg_id, 0, 0]);
            }
            return;
        }
        let fail = |state: &mut DeviceState, about: u8, code: u8| {
            state.file.incoming = None;
            if behaviour.errors_as_error_message {
                push(state, &[msg::ERROR, error_code::BAD_PAYLOAD, about, code, 0]);
            } else {
                push(state, &file_status(file_state::ERROR, code, 0));
            }
        };
        let payload = &frame.payload;
        match frame.msg_id {
            msg::FILE_BEGIN => {
                if payload.len() < 10 {
                    return fail(state, msg::FILE_BEGIN, file_error::BAD_NAME);
                }
                let size = u32::from_le_bytes([payload[1], payload[2], payload[3], payload[4]]) as usize;
                let crc = u32::from_le_bytes([payload[5], payload[6], payload[7], payload[8]]);
                let length = payload[9] as usize;
                let name = String::from_utf8_lossy(payload.get(10..10 + length).unwrap_or_default()).into_owned();
                if behaviour.busy || state.file.incoming.is_some() {
                    // A running transfer stays; only the new one is refused.
                    let code = file_error::BUSY;
                    return if behaviour.errors_as_error_message {
                        push(state, &[msg::ERROR, error_code::BAD_PAYLOAD, msg::FILE_BEGIN, code, 0])
                    } else {
                        push(state, &file_status(file_state::ERROR, code, 0))
                    };
                }
                if !behaviour.card {
                    return fail(state, msg::FILE_BEGIN, file_error::NO_CARD);
                }
                // Like the firmware: a device takes only its own model's files.
                let model = state.hello_ack.as_ref().and_then(|info| Model::from_fw_version(&info.fw_version).ok()).unwrap_or(Model::Original);
                if !valid_name_for(&name, model) {
                    return fail(state, msg::FILE_BEGIN, file_error::BAD_NAME);
                }
                if size == 0 || size > FILE_MAX_SIZE {
                    return fail(state, msg::FILE_BEGIN, file_error::TOO_LARGE);
                }
                state.file.chunks.clear();
                state.file.most_unacked = 0;
                state.file.incoming = Some(Incoming { name, size, crc, ..Incoming::default() });
                if !behaviour.silent {
                    push(state, &file_status(file_state::READY, 0, 0));
                }
            }
            msg::FILE_DATA => {
                let Some(incoming) = state.file.incoming.as_mut() else { return };
                let offset = payload.get(..4).map_or(u32::MAX, |bytes| u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]));
                let data = payload.get(4..).unwrap_or_default();
                let length = data.len();
                if offset as usize != incoming.data.len() || data.is_empty() || data.len() > FILE_CHUNK || incoming.data.len() + data.len() > incoming.size {
                    return fail(state, msg::FILE_DATA, file_error::SEQUENCE);
                }
                incoming.data.extend_from_slice(data);
                if behaviour.corrupt && incoming.data.len() == incoming.size {
                    let middle = incoming.size / 2;
                    incoming.data[middle] ^= 0x01;
                }
                let end = incoming.data.len();
                state.file.chunks.push((offset, length));
                if behaviour.manual_acks {
                    let incoming = state.file.incoming.as_mut().expect("the transfer runs");
                    incoming.unacked.push_back(end);
                    state.file.most_unacked = state.file.most_unacked.max(incoming.unacked.len());
                } else {
                    push(state, &file_status(file_state::PROGRESS, 0, end));
                }
            }
            msg::FILE_END => {
                let Some(incoming) = state.file.incoming.take() else { return };
                let action = payload.first().copied().unwrap_or(file_action::STORE);
                if behaviour.write_fails {
                    return fail(state, msg::FILE_END, file_error::WRITE);
                }
                if incoming.data.len() != incoming.size || crc32(&incoming.data) != incoming.crc {
                    return fail(state, msg::FILE_END, file_error::CRC);
                }
                if !looks_like_hex(&incoming.data) {
                    return fail(state, msg::FILE_END, file_error::NOT_FIRMWARE);
                }
                state.file.card.insert(incoming.name.clone(), incoming.data);
                if behaviour.never_stored {
                    return;
                }
                push(state, &file_status(file_state::STORED, 0, incoming.size));
                if action == file_action::FLASH {
                    state.file.countdown = true;
                    let device = self.clone();
                    std::thread::spawn(move || device.count_down(behaviour));
                }
            }
            msg::FILE_ABORT => {
                state.file.aborts += 1;
                state.file.incoming = None;
                if state.file.countdown {
                    state.file.countdown = false;
                    push(state, &file_status(file_state::CANCELLED, 0, 0));
                }
            }
            _ => {}
        }
    }

    /// The FLASH countdown, then the restart into the boot loader and back.
    fn count_down(&self, behaviour: FileBehaviour) {
        std::thread::sleep(behaviour.countdown);
        let before = {
            let mut state = lock(&self.state.0);
            if !state.file.countdown {
                return;
            }
            state.file.countdown = false;
            if behaviour.cancel_countdown {
                push(&mut state, &file_status(file_state::CANCELLED, 0, 0));
                drop(state);
                self.state.1.notify_all();
                return;
            }
            state.file.flashes += 1;
            push(&mut state, &file_status(file_state::FLASHING, 0, 0));
            push(&mut state, &[msg::BYE, bye_reason::FIRMWARE_UPDATE]);
            // The boot loader takes over: nothing answers HELLO any more.
            state.hello_ack.take()
        };
        self.state.1.notify_all();
        std::thread::sleep(behaviour.bye_to_unplug);
        self.unplug();
        std::thread::sleep(behaviour.flashing_time);
        if behaviour.manual_return {
            let mut state = lock(&self.state.0);
            while !state.file.return_released {
                state = self.state.1.wait(state).unwrap_or_else(|poisoned| poisoned.into_inner());
            }
            state.file.return_released = false;
        }
        self.set_hello_ack(behaviour.new_firmware.or(before));
        if behaviour.comes_back {
            self.plug();
        }
    }

    /// Sends bytes as they are (garbage, partial frames).
    pub fn send_raw(&self, bytes: &[u8]) {
        lock(&self.state.0).to_host.extend(bytes.iter().copied());
        self.state.1.notify_all();
    }

    /// Every frame received from the host, in order.
    pub fn frames(&self) -> Vec<Frame> {
        lock(&self.state.0).received.clone()
    }

    /// The frames received with this message id.
    pub fn frames_of(&self, msg_id: u8) -> Vec<Frame> {
        self.frames().into_iter().filter(|frame| frame.msg_id == msg_id).collect()
    }

    /// Frames from the host that did not decode.
    pub fn receive_errors(&self) -> Vec<FrameError> {
        lock(&self.state.0).receive_errors.clone()
    }

    /// Every byte received from the host.
    pub fn raw(&self) -> Vec<u8> {
        lock(&self.state.0).raw.clone()
    }

    /// Forgets the frames received.
    pub fn clear(&self) {
        let mut state = lock(&self.state.0);
        state.received.clear();
        state.raw.clear();
    }

    /// How often the port was opened.
    pub fn opens(&self) -> usize {
        lock(&self.state.0).opens
    }

    /// Whether the port is open now.
    pub fn is_open(&self) -> bool {
        lock(&self.state.0).open_ends > 0
    }

    /// Waits up to `timeout` until a received frame satisfies `wanted`; returns the first that does.
    pub fn wait_for(&self, timeout: Duration, wanted: impl Fn(&Frame) -> bool) -> Option<Frame> {
        let deadline = Instant::now() + timeout;
        let mut state = lock(&self.state.0);
        loop {
            if let Some(frame) = state.received.iter().find(|frame| wanted(frame)) {
                return Some(frame.clone());
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return None;
            }
            state = self.state.1.wait_timeout(state, left).unwrap_or_else(|poisoned| poisoned.into_inner()).0;
        }
    }

    /// Waits up to `timeout` until `condition` holds for the device's frames.
    pub fn wait_until(&self, timeout: Duration, condition: impl Fn(&[Frame]) -> bool) -> bool {
        let deadline = Instant::now() + timeout;
        let mut state = lock(&self.state.0);
        loop {
            if condition(&state.received) {
                return true;
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return false;
            }
            state = self.state.1.wait_timeout(state, left.min(Duration::from_millis(20))).unwrap_or_else(|poisoned| poisoned.into_inner()).0;
        }
    }

    fn receive(&self, bytes: &[u8]) {
        let mut state = lock(&self.state.0);
        state.raw.extend_from_slice(bytes);
        let decoded = state.decoder.feed(bytes);
        for result in decoded {
            match result {
                Ok(frame) => {
                    let mut reply = None;
                    if frame.msg_id == msg::HELLO {
                        state.seq = 0;
                        // A new session drops a transfer that was running (the firmware clears its state).
                        state.file.incoming = None;
                        // And closes the project of an import.
                        state.import.open = None;
                        state.import.held = None;
                        reply = state.hello_ack.as_ref().map(|info| [&[msg::HELLO_ACK][..], &info.encode()].concat());
                    } else if (msg::FILE_BEGIN..=msg::FILE_ABORT).contains(&frame.msg_id) {
                        self.file_message(&mut state, &frame);
                    } else if (msg::TP_LIST_REQ..=msg::TP_CLOSE).contains(&frame.msg_id) {
                        state.card.log.push((Instant::now(), frame.msg_id));
                        self.import_message(&mut state, &frame);
                    } else if frame.msg_id == msg::CARD_DIR_REQ || frame.msg_id == msg::CARD_READ {
                        state.card.log.push((Instant::now(), frame.msg_id));
                        self.card_message(&mut state, &frame);
                    } else if frame.msg_id == msg::PING && state.pong {
                        let mut pong = vec![msg::PONG];
                        pong.extend_from_slice(&frame.payload[..frame.payload.len().min(4)]);
                        pong.extend_from_slice(&1000u32.to_le_bytes());
                        reply = Some(pong);
                    }
                    state.received.push(frame);
                    if let Some(message) = reply {
                        let seq = state.seq;
                        state.seq = seq.wrapping_add(1);
                        let encoded = encode(message[0], seq, &message[1..]);
                        state.to_host.extend(encoded);
                    }
                }
                Err(error) => state.receive_errors.push(error),
            }
        }
        self.state.1.notify_all();
    }
}

/// Queues a message to the host with the device's next `seq`.
fn push(state: &mut DeviceState, message: &[u8]) {
    let seq = state.seq;
    state.seq = seq.wrapping_add(1);
    state.to_host.extend(encode(message[0], seq, &message[1..]));
}

/// `[FILE_STATUS, state, error, received]`.
fn file_status(file_state: u8, error: u8, received: usize) -> Vec<u8> {
    let mut message = vec![msg::FILE_STATUS, file_state, error];
    message.extend_from_slice(&(received as u32).to_le_bytes());
    message
}

struct FakeEnd {
    device: FakeDevice,
    generation: u64,
}

impl Drop for FakeEnd {
    fn drop(&mut self) {
        let mut state = lock(&self.device.state.0);
        state.open_ends -= 1;
        self.device.state.1.notify_all();
    }
}

impl PortReader for FakeEnd {
    fn read(&mut self, buffer: &mut [u8], timeout: Duration) -> Result<usize, String> {
        let deadline = Instant::now() + timeout;
        let mut state = lock(&self.device.state.0);
        loop {
            if !state.plugged || state.generation != self.generation {
                return Err("the fake device was unplugged".into());
            }
            if !state.to_host.is_empty() {
                let count = buffer.len().min(state.to_host.len());
                for (slot, byte) in buffer.iter_mut().zip(state.to_host.drain(..count)) {
                    *slot = byte;
                }
                return Ok(count);
            }
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return Ok(0);
            }
            state = self.device.state.1.wait_timeout(state, left).unwrap_or_else(|poisoned| poisoned.into_inner()).0;
        }
    }
}

impl PortWriter for FakeEnd {
    fn write(&mut self, bytes: &[u8]) -> Result<(), String> {
        {
            let state = lock(&self.device.state.0);
            if !state.plugged || state.generation != self.generation {
                return Err("the fake device was unplugged".into());
            }
        }
        self.device.receive(bytes);
        Ok(())
    }
}

#[derive(Default)]
struct TransportState {
    devices: HashMap<String, FakeDevice>,
    identified: Vec<String>,
    unidentified: Vec<String>,
    models: Vec<(String, Model)>,
    opened: Vec<String>,
    discoveries: usize,
}

/// Ports made of [`FakeDevice`]s.
#[derive(Clone, Default)]
pub struct FakeTransport {
    state: Arc<Mutex<TransportState>>,
}

impl FakeTransport {
    /// No ports.
    pub fn new() -> Self {
        Self::default()
    }

    /// A port at `path` with `device` behind it. `discovered`: whether discovery finds it, and
    /// how: `Some(true)` identified by its USB ids, `Some(false)` as an unidentified USB modem port
    /// (probed), `None` not at all (only an explicit path reaches it).
    pub fn add(&self, path: &str, device: &FakeDevice, discovered: Option<bool>) {
        let mut state = lock(&self.state);
        state.devices.insert(path.to_string(), device.clone());
        match discovered {
            Some(true) => state.identified.push(path.to_string()),
            Some(false) => state.unidentified.push(path.to_string()),
            None => {}
        }
    }

    /// The model the USB ids of the port at `path` name (discovery reports it for an identified
    /// port); without this call the port has no known USB model.
    pub fn set_usb_model(&self, path: &str, model: Model) {
        let mut state = lock(&self.state);
        state.models.retain(|(known, _)| known != path);
        state.models.push((path.to_string(), model));
    }

    /// Removes the port (and unplugs its device).
    pub fn remove(&self, path: &str) {
        let mut state = lock(&self.state);
        if let Some(device) = state.devices.remove(path) {
            device.unplug();
        }
        state.identified.retain(|known| known != path);
        state.models.retain(|(known, _)| known != path);
        state.unidentified.retain(|known| known != path);
    }

    /// The paths opened so far, in order.
    pub fn opened(&self) -> Vec<String> {
        lock(&self.state).opened.clone()
    }

    /// How often discovery ran.
    pub fn discoveries(&self) -> usize {
        lock(&self.state).discoveries
    }
}

impl Transport for FakeTransport {
    fn discover(&self) -> Discovery {
        let mut state = lock(&self.state);
        state.discoveries += 1;
        Discovery { identified: state.identified.clone(), models: state.models.clone(), unidentified: state.unidentified.clone() }
    }

    fn open(&self, path: &str) -> Result<Connection, String> {
        let device = {
            let mut state = lock(&self.state);
            state.opened.push(path.to_string());
            state.devices.get(path).cloned().ok_or_else(|| format!("{path}: No such file or directory"))?
        };
        let generation = {
            let mut state = lock(&device.state.0);
            if !state.plugged {
                return Err(format!("{path}: the device is not connected"));
            }
            if state.open_ends > 0 {
                return Err(format!("{path}: Resource busy"));
            }
            state.opens += 1;
            state.open_ends += 2;
            state.generation += 1;
            state.to_host.clear();
            state.decoder.reset();
            state.generation
        };
        Ok(Connection { reader: Box::new(FakeEnd { device: device.clone(), generation }), writer: Box::new(FakeEnd { device, generation }) })
    }
}
