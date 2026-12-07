//! The Polyend Tracker area: the controller link (`st-polyend`).
//!
//! [`install`] creates the [`PolyendService`], registers `polyend.configure`, `polyend.connect`,
//! `polyend.disconnect` (blocking: they wait for the port to close), `polyend.status` and
//! `polyend.send` (quick), `polyend.firmwareUpdate` (blocking: it reads and checks the file, then
//! the transfer runs on the service's threads) and `polyend.firmwareAbort`, `polyend.projects` and
//! `polyend.importProject` (blocking: they read the Tracker's card over the link) and
//! `polyend.importCancel`, `polyend.cardList` and `polyend.cardFetch` (blocking: the files on the
//! Tracker's card, `docs/polyend/CARD_FILES.md`) and `polyend.cardCancel`, and starts the service's
//! threads. The port is opened only while support is on in the settings (section
//! `polyend`: `{enabled, port, firmwareDir?}`, off by default); `SUPERTRACKER_NO_POLYEND=1` keeps
//! it off whatever the settings say.
//!
//! Events: `polyend.status` (on every change), `polyend.frames` (`{session, frames: [hex]}`,
//! the device's messages for `ui/polyend-*.js`) and `polyend.firmware` (the progress of a firmware
//! update over the link: `{state, name, flash, sent, total, percent, error?, reason?, device?}`).
//! `polyend.importProgress` (`{phase, done, total, name, error?}`) reports a project import.
//!
//! # Imported samples
//!
//! `polyend.importProject` writes the samples of the project it reads into a new folder under
//! [`IMPORT_FOLDER`] in the support folder, next to `Recordings`: the import makes an unsaved
//! session, and that is where audio of a session without a file lives. The instruments name those
//! files by absolute path, like a recorded take. Saving the session collects them into the
//! project's `.media` folder like any other sample, so the saved project does not depend on the
//! support folder.
//!
//! # Fast path
//!
//! While a session runs, a thread of this area (`polyend-fast`) reads the engine's status about
//! 30 times a second and sends `TRANSPORT` when the playhead changed (and once at the start of
//! every session), and `METERS` at most 20 times a second while the transport plays or a peak is
//! not zero (then once more with the zeros). The page never sends these two.

use std::sync::atomic::{AtomicU32, Ordering};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::Value;
use st_polyend::framing::from_hex;
use st_polyend::ids::{transport_flags, MAX_PAYLOAD};
use st_polyend::messages::MAX_METER_TRACKS;
use st_polyend::transport::Transport;
use st_polyend::{Meters, PolyendService, Queued, TransportState};

use super::audio::Audio;
use crate::commands::Commands;
use crate::session::Session;
use crate::{EventSink, Settings};

/// Which ports the host uses.
#[derive(Clone)]
pub enum PolyendPorts {
    /// The system's serial ports.
    System,
    /// These ports (`st_polyend::fake`, for tests), with the protocol's timings.
    Parts { transport: Arc<dyn Transport> },
}

/// How [`crate::install`] sets the controller up.
#[derive(Clone)]
pub struct PolyendOptions {
    pub ports: PolyendPorts,
}

const SETTINGS_SECTION: &str = "polyend";

/// The folder in the support folder that holds the samples of imported Tracker projects, one
/// folder per import.
pub const IMPORT_FOLDER: &str = "Polyend Imports";

/// The folder in the support folder that holds the files copied from a Tracker's card
/// (`polyend.cardFetch`), under the paths they have on the card. It is a cache: a file is read
/// from the card again only when its size there differs.
pub const CARD_FOLDER: &str = "Polyend Card";

/// Payload of `polyend.send`.
#[derive(Debug, Deserialize)]
struct SendRequest {
    /// Messages as hex: `msgId` then the payload.
    frames: Vec<String>,
}

/// Creates the controller service, registers the `polyend.*` commands, starts the service and
/// the fast path.
pub fn install(commands: &mut Commands, session: &Session, settings: &Arc<Settings>, events: EventSink, audio: Option<&Arc<Audio>>, support: &Path, options: &PolyendOptions) -> Arc<PolyendService> {
    let stored: st_polyend::PolyendSettings = settings.get(SETTINGS_SECTION);
    let save: st_polyend::SaveSettings = Box::new({
        let settings = settings.clone();
        move |value| settings.set(SETTINGS_SECTION, value).map_err(|error| error.to_string())
    });
    let emit: st_polyend::EventCallback = Box::new(move |name, payload| events.emit(name, payload));
    let service = PolyendService::new(match &options.ports {
        PolyendPorts::System => st_polyend::PolyendOptions::system(stored, save, emit),
        PolyendPorts::Parts { transport } => st_polyend::PolyendOptions::with(transport.clone(), stored, save, emit),
    });
    commands
        .with(&service)
        .register_blocking("polyend.configure", PolyendService::configure)
        .register_blocking("polyend.connect", PolyendService::connect)
        .register_blocking("polyend.disconnect", PolyendService::disconnect)
        .register("polyend.status", PolyendService::status)
        .register_blocking("polyend.firmwareUpdate", PolyendService::firmware_update_command)
        .register("polyend.firmwareAbort", PolyendService::firmware_abort)
        .register_blocking("polyend.projects", PolyendService::projects)
        .register_blocking("polyend.importProject", {
            let folder: PathBuf = support.join(IMPORT_FOLDER);
            move |service: &PolyendService, request: st_polyend::ImportProject| service.import_project(request.name.trim(), &folder)
        })
        .register("polyend.importCancel", PolyendService::import_cancel)
        .register_blocking("polyend.cardList", PolyendService::card_list)
        .register_blocking("polyend.cardFetch", {
            let cache: PathBuf = support.join(CARD_FOLDER);
            move |service: &PolyendService, request: st_polyend::CardPath| service.card_fetch(&request.path, &cache)
        })
        .register("polyend.cardCancel", PolyendService::card_cancel)
        .register("polyend.send", send);
    service.start();
    // The project's tempo (x 100) for TRANSPORT while there is no engine status to read it from:
    // kept by the session's project observer, so the fast path never clones the project.
    let tempo = Arc::new(AtomicU32::new(session.project().map_or(12000, |project| bpm100(project.bpm()))));
    {
        let tempo = tempo.clone();
        session.observe_projects(move |project| tempo.store(bpm100(project.bpm()), Ordering::Relaxed));
    }
    let fast = (service.clone(), audio.map(Arc::downgrade));
    // A host that cannot start the thread has no playhead on the device; nothing else changes.
    let _ = std::thread::Builder::new().name("polyend-fast".to_string()).spawn(move || fast_path(fast.0, fast.1, tempo));
    service
}

/// Command `polyend.send`: `{frames: ["<hex of msgId + payload>", ...]}` → `{queued}`.
fn send(service: &PolyendService, request: SendRequest) -> Result<Queued, String> {
    let mut frames = Vec::with_capacity(request.frames.len());
    for (index, text) in request.frames.iter().enumerate() {
        let bytes = from_hex(text).ok_or_else(|| format!("Frame {index} is not hex (an even number of the digits 0-9 and a-f)."))?;
        if bytes.is_empty() {
            return Err(format!("Frame {index} is empty: it needs at least a message id."));
        }
        if bytes.len() > 1 + MAX_PAYLOAD {
            return Err(format!("Frame {index} has {} payload bytes; a frame carries at most {MAX_PAYLOAD}.", bytes.len() - 1));
        }
        frames.push(bytes);
    }
    let queued = service.send(frames).map_err(|error| error.to_string())?;
    Ok(Queued { queued })
}

fn number(status: &Value, key: &str) -> f64 {
    status.get(key).and_then(Value::as_f64).unwrap_or(0.0)
}

fn flag(status: &Value, key: &str) -> bool {
    status.get(key).and_then(Value::as_bool).unwrap_or(false)
}

fn bpm100(bpm: f64) -> u32 {
    if bpm.is_nan() {
        0
    } else {
        (bpm * 100.0).round().clamp(0.0, u32::MAX as f64) as u32
    }
}

fn clamp_u16(value: f64) -> u16 {
    if value.is_nan() {
        0
    } else {
        value.clamp(0.0, u16::MAX as f64) as u16
    }
}

/// `TRANSPORT` from the engine's status (`AudioEngine::status`). Its `pattern` and
/// `queuedPattern` are pattern numbers, which are the project's pattern ids (`st-audio`'s
/// project sync numbers the engine's patterns by `Pattern::number`); `sequence` is the song
/// slot. No status (no audio engine): stopped at pattern 0 (the fast path fills in the project's tempo).
pub fn transport_state(status: Option<&Value>) -> TransportState {
    let Some(status) = status else {
        return TransportState { queued_pattern: 0xFFFF, ..TransportState::default() };
    };
    let mut flags = 0;
    for (key, bit) in [("playing", transport_flags::PLAYING), ("songMode", transport_flags::SONG_MODE), ("transportRecording", transport_flags::RECORDING), ("recording", transport_flags::AUDIO_RECORDING)] {
        if flag(status, key) {
            flags |= bit;
        }
    }
    if number(status, "countIn") > 0.0 {
        flags |= transport_flags::COUNT_IN;
    }
    let queued = number(status, "queuedPattern");
    TransportState {
        flags,
        pattern_id: clamp_u16(number(status, "pattern")),
        row: clamp_u16(number(status, "row")),
        song_slot: clamp_u16(number(status, "sequence")),
        queued_pattern: if queued < 0.0 { 0xFFFF } else { clamp_u16(queued) },
        bpm100: bpm100(number(status, "bpm")),
        seconds10: (number(status, "seconds") * 10.0).floor().clamp(0.0, u32::MAX as f64) as u32,
    }
}

/// `METERS` from the engine's status: `peakL`, `peakR` and `trackPeaks` (linear).
pub fn meters(status: &Value) -> Meters {
    let peaks = status.get("trackPeaks").and_then(Value::as_array).map(|peaks| peaks.iter().take(MAX_METER_TRACKS).map(|peak| Meters::level(peak.as_f64().unwrap_or(0.0))).collect()).unwrap_or_default();
    Meters { master_l: Meters::level(number(status, "peakL")), master_r: Meters::level(number(status, "peakR")), track_start: 0, peaks }
}

fn fast_path(service: Arc<PolyendService>, audio: Option<Weak<Audio>>, tempo: Arc<AtomicU32>) {
    const TICK: Duration = Duration::from_millis(33);
    const METER_INTERVAL: Duration = Duration::from_millis(50);
    let mut last_session = None;
    let mut last_transport = None;
    let mut last_meters: Option<(Instant, bool)> = None;
    while !service.is_shut_down() {
        let Some(session) = service.active_session() else {
            last_session = None;
            std::thread::sleep(Duration::from_millis(20));
            continue;
        };
        let status = match &audio {
            Some(audio) => match audio.upgrade() {
                Some(audio) => Some(audio.engine().status()),
                // The engine is gone (the host is quitting).
                None => break,
            },
            None => None,
        };
        let mut state = transport_state(status.as_ref());
        if status.is_none() {
            // No audio engine: the project's tempo, not 0.
            state.bpm100 = tempo.load(Ordering::Relaxed);
        }
        if last_session != Some(session) || last_transport != Some(state) {
            if service.set_transport_state(&state) {
                last_session = Some(session);
                last_transport = Some(state);
                last_meters = None;
            }
        }
        if let Some(status) = &status {
            let meters = meters(status);
            let audible = state.flags & transport_flags::PLAYING != 0 || meters.master_l > 0 || meters.master_r > 0 || meters.peaks.iter().any(|peak| *peak > 0);
            let due = last_meters.is_none_or(|(at, _)| at.elapsed() >= METER_INTERVAL);
            // While audible, and once more when it falls silent.
            let wanted = audible || last_meters.is_some_and(|(_, was_audible)| was_audible);
            if due && wanted && service.set_meters(&meters) {
                last_meters = Some((Instant::now(), audible));
            }
        }
        std::thread::sleep(TICK);
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn the_engine_status_becomes_transport_and_meters() {
        let status = json!({"playing": true, "songMode": true, "pattern": 3, "row": 17, "sequence": 5, "bpm": 123.456, "seconds": 12.37,
            "queuedPattern": -1, "countIn": 0, "transportRecording": false, "recording": true, "peakL": 0.5, "peakR": 2.0, "trackPeaks": [0.0, 1.0, 0.25]});
        let state = transport_state(Some(&status));
        assert_eq!(state, TransportState { flags: transport_flags::PLAYING | transport_flags::SONG_MODE | transport_flags::AUDIO_RECORDING, pattern_id: 3, row: 17, song_slot: 5, queued_pattern: 0xFFFF, bpm100: 12346, seconds10: 123 });
        assert_eq!(meters(&status), Meters { master_l: 128, master_r: 255, track_start: 0, peaks: vec![0, 255, 64] });
        let queued = json!({"queuedPattern": 9, "countIn": 2, "sequence": -1});
        let state = transport_state(Some(&queued));
        assert_eq!((state.queued_pattern, state.flags, state.song_slot), (9, transport_flags::COUNT_IN, 0));
        assert_eq!(transport_state(None).queued_pattern, 0xFFFF);
    }
}
