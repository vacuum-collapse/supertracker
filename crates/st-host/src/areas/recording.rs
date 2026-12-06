//! The recording area: takes of the master output or of the input device.
//!
//! | Command | Notes |
//! |---|---|
//! | `audio.record` `{source?: "master" or "input", path?, name?, instrument?, owner?, monitor?, monitorVolume?}` | starts a take into a new 24-bit WAV file at the engine's sample rate: `path`, or `Recordings` in the support folder under `name`. `source: "master"` records what the device gets; anything else records the chosen input channels as the output's clock hears them (resampled when the input is another device than the output), with the latency of the output, the input and the input's feed left out of the start of the file, monitored when `monitor` is true. Answers `{recording: true, path, channels}` and sends `audio.recording` |
//! | `audio.stopRecord` | ends the take on the output's clock and completes the file: `{recording: false, path, duration, frames, channels, partial, source, sourceStartFrame, sourceEndFrame, latencyCompensation, instrument?, owner?}` (and the same as an `audio.recording` event); `{recording: false}` when no take runs. `sourceStartFrame` and `sourceEndFrame` are graph frames (the renderer's count of output frames) for both sources: the file holds one frame per output frame between them. `songStartFrame` is the transport frame (frames of playback at `sampleRate`; in Song mode the position in the song) that the file's first frame belongs to when the song played as the take began, else null; `playbackStart` `{fileFrame, songFrame}` is where playback first began during a take that started while the song was stopped, else null; `songMode` is the transport's mode |
//!
//! | `audio.cleanRecordings` `{keep?: [path]}` | removes the takes this run recorded into `Recordings` that nothing refers to any more (a take that was undone, cancelled or never loaded): a file is kept when it is in `keep` (the paths the interface still holds: its project, its undo history, a take waiting to be loaded), when its name occurs in the recovery copy or in the open project's file, when a project saved in this run named it, when it was ever seen there, while it is being recorded or completed, or while it is the newest take and the interface has not named it in `keep` yet (Stop's answer may still be on its way). Files of earlier runs and files outside `Recordings` are never touched. Answers `{removed: [path]}`. The host does the same when it quits |
//!
//! The input device, its channels, the meter and monitoring are part of `audio.configure` and
//! `audio.devices` ([`crate::areas::audio`]); the status events carry `recording`,
//! `recordingDuration`, `inputPeakLeft` / `inputPeakRight` and `inputMetering`. The same input
//! stream feeds the line inputs a project routes into its tracks; those are part of the project
//! and have no command ([`crate::areas::audio`]). A master take holds them, as it holds
//! everything the device gets.
//!
//! The audio of a take never touches these handlers: the render thread copies it into a ring
//! that a writer thread drains ([`st_audio::recording`]). An input take is on the output's
//! clock like a master take ([`st_audio::live`]), so it stays in place over its whole length
//! when it is put into the song.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};
use st_audio::live::{RecordRequest, RecordSource};

use crate::areas::audio::Audio;
use crate::commands::{Commands, NoPayload};
use crate::{fail, Error, EventSink, Result};

/// What the page said about the take, to hand back when it ends.
#[derive(Default)]
struct About {
    instrument: Option<i64>,
    owner: Option<String>,
}

/// The recording service of the host.
pub struct Recorder {
    audio: Arc<Audio>,
    events: EventSink,
    support: PathBuf,
    about: Mutex<About>,
    session: Arc<crate::Session>,
    /// The takes this run recorded into the support folder's `Recordings`, and whether a saved
    /// project or the recovery copy was ever seen to name them (those are never removed).
    made: Mutex<Vec<(PathBuf, bool)>>,
    /// The newest take, from the moment it starts until the interface has named it once in
    /// `audio.cleanRecordings` (or the next take starts): between Stop's answer and the
    /// interface putting the take into its project, nothing else refers to the file yet.
    awaiting_adoption: Mutex<Option<PathBuf>>,
}

#[derive(serde::Deserialize, Default)]
#[serde(default)]
struct CleanPayload {
    keep: Vec<String>,
}

impl Recorder {
    fn record(&self, payload: Value) -> Result<Value> {
        let live = self.audio.engine().live();
        // (A take that is running is refused by `live.record`; one that is still being
        // completed is waited for there.)
        let source = if payload["source"] == "master" { RecordSource::Master } else { RecordSource::Input };
        let text = |key: &str| payload[key].as_str().filter(|value| !value.is_empty());
        let path = st_samples::paths::recording_destination(text("path"), text("name"), Some(&self.support.to_string_lossy()), Path::new("/"))?;
        // An input take is late by what the output needs to be heard, by the input's latency
        // and by the input's way to the render thread; the engine adds the last two.
        // (Not `devices()`: listing the system's devices takes several hundred milliseconds.)
        let (sample_rate, buffer_size, output_uid) = self.audio.engine().format();
        let output_latency = if output_uid == st_audio::device::NULL_DEVICE { 0 } else { buffer_size as u64 };
        let request = RecordRequest {
            source,
            path: path.clone(),
            monitor: payload["monitor"] == true,
            monitor_volume: payload["monitorVolume"].as_f64().unwrap_or(0.5) as f32,
            output_latency_frames: if source == RecordSource::Input { output_latency } else { 0 },
        };
        live.inputs().set_format(sample_rate, buffer_size, &output_uid);
        let channels = live.record(&request).map_err(Error::new)?;
        *self.awaiting_adoption.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(path.clone());
        if text("path").is_none() {
            self.made.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).push((path.clone(), false));
        }
        *self.about.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = About { instrument: payload["instrument"].as_f64().map(|instrument| instrument as i64), owner: text("owner").map(str::to_string) };
        let path = path.to_string_lossy().into_owned();
        self.events.emit("audio.recording", json!({ "recording": true, "path": path, "source": if source == RecordSource::Master { "master" } else { "input" }, "channels": channels }));
        Ok(json!({ "recording": true, "path": path, "channels": channels }))
    }

    fn stop(&self, _: NoPayload) -> Result<Value> {
        let Some(take) = self.audio.engine().live().stop_record() else { return Ok(json!({ "recording": false })) };
        let about = std::mem::take(&mut *self.about.lock().unwrap_or_else(|poisoned| poisoned.into_inner()));
        let file = &take.file;
        let path = file.path.to_string_lossy().into_owned();
        let frame = |frame: Option<i64>| frame.map_or(Value::Null, |frame| json!(frame.to_string()));
        let mut result = json!({
            "recording": false, "path": path, "duration": file.frames as f64 / file.sample_rate as f64, "frames": file.frames, "channels": file.channels,
            "sampleRate": file.sample_rate, "partial": file.problem.is_some(), "source": if take.source == RecordSource::Master { "master" } else { "input" },
            "sourceStartFrame": frame(file.start_frame), "sourceEndFrame": frame(file.end_frame),
            "latencyCompensation": { "frames": take.compensation_frames, "seconds": take.compensation_frames as f64 / file.sample_rate as f64 },
            // Where the take belongs in the song (transport frames at the file's sample rate).
            "songStartFrame": frame(file.song_start_frame),
            "playbackStart": file.playback.map_or(Value::Null, |(file_frame, song_frame)| json!({ "fileFrame": file_frame, "songFrame": song_frame.to_string() })),
            "songMode": self.audio.engine().status()["songMode"] == true,
        });
        if let Some(instrument) = about.instrument {
            result["instrument"] = json!(instrument);
        }
        if let Some(owner) = about.owner {
            result["owner"] = json!(owner);
        }
        if let Some(problem) = &file.problem {
            result["error"] = json!(problem);
        }
        self.events.emit("audio.recording", &result);
        match &file.problem {
            Some(problem) => fail!("{problem} Partial audio was preserved at {path}."),
            None => Ok(result),
        }
    }
}

impl Recorder {
    /// `audio.cleanRecordings`.
    fn clean(&self, payload: CleanPayload) -> Result<Value> {
        Ok(json!({ "removed": self.remove_unreferenced(&payload.keep, false) }))
    }

    /// Removes the takes of this run that nothing refers to (see the module's table).
    /// `quitting`: nobody will adopt the newest take any more, so it is judged like the others.
    fn remove_unreferenced(&self, keep: &[String], quitting: bool) -> Vec<String> {
        // Never while a take runs or is being finished: its file is not in a project yet.
        if self.audio.engine().live().is_recording() {
            return Vec::new();
        }
        // What is on disk for the open session: the recovery copy and the project's own file.
        let mut texts: Vec<String> = Vec::new();
        for file in [Some(self.session.recovery_file()), self.session.path()].into_iter().flatten() {
            match std::fs::read(&file) {
                Ok(bytes) => texts.push(String::from_utf8_lossy(&bytes).into_owned()),
                // A file that is there but cannot be read might name anything: remove nothing.
                Err(_) if file.exists() => return Vec::new(),
                Err(_) => {}
            }
        }
        let recordings = self.support.join("Recordings");
        let named = |path: &Path| {
            let name = path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
            keep.iter().any(|kept| Path::new(kept) == path || (!name.is_empty() && kept.ends_with(&name)))
        };
        // The newest take is not removed before the interface has had it: this call may have
        // been sent before the interface received the take from Stop.
        let waiting = {
            let mut waiting = self.awaiting_adoption.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
            if quitting || waiting.as_deref().is_some_and(named) {
                *waiting = None;
            }
            waiting.clone()
        };
        let mut made = self.made.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let mut removed = Vec::new();
        made.retain_mut(|(path, saved)| {
            let name = path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
            // JSON escapes nothing a recording's name can hold (letters, digits, spaces, - and _).
            if !*saved && !name.is_empty() && texts.iter().any(|text| text.contains(&name)) {
                *saved = true;
            }
            let kept = *saved || name.is_empty() || path.parent() != Some(recordings.as_path()) || named(path) || waiting.as_deref() == Some(path.as_path());
            if kept {
                return path.exists();
            }
            if std::fs::remove_file(&*path).is_ok() {
                removed.push(path.to_string_lossy().into_owned());
            }
            false
        });
        removed
    }
}

/// Registers the recording commands.
pub fn install(commands: &mut Commands, audio: &Arc<Audio>, session: &Arc<crate::Session>, support: &Path, events: EventSink) -> Arc<Recorder> {
    let service = Arc::new(Recorder { audio: audio.clone(), events, support: support.to_path_buf(), about: Mutex::default(), session: session.clone(), made: Mutex::default(), awaiting_adoption: Mutex::default() });
    commands.with(&service).register_blocking("audio.record", Recorder::record).register_blocking("audio.stopRecord", Recorder::stop).register_blocking("audio.cleanRecordings", Recorder::clean);
    // A take that a saved project names is never removed, whichever project is open later.
    let at_save = Arc::downgrade(&service);
    session.on_save(move |project| {
        if let Some(recorder) = at_save.upgrade() {
            for (path, saved) in recorder.made.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).iter_mut() {
                if path.file_name().is_some_and(|name| project.contains(&*name.to_string_lossy())) {
                    *saved = true;
                }
            }
        }
    });
    // At quit the final project is in the recovery copy and the undo history is gone.
    let at_quit = Arc::downgrade(&service);
    session.on_quit(move || {
        if let Some(recorder) = at_quit.upgrade() {
            recorder.remove_unreferenced(&[], true);
        }
    });
    service
}
