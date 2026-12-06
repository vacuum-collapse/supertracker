//! Freeze by recording: the prints of a track whose sound is made outside the computer.
//!
//! A live line input (the return of a hardware synth) or an external MIDI instrument cannot be
//! rendered offline. Its prints are recorded instead: the live engine plays the song once, in
//! real time, and the track's strip is captured through a tap after its inserts and before its
//! fader ([`crate::graph::tap`]), which is the point an offline print is taken at.
//!
//! ```text
//!  render thread                         this module, on the command's worker thread
//!  -------------                         ----------------------------------------------
//!  strip, before its fader  ~~ tap ~~>   every block with its graph time, its song frame
//!                                        and the strip's delay  ->  the print's WAV file
//! ```
//!
//! # Where a frame belongs
//!
//! Each block of the tap says at which graph frame it starts, which song frame the engine
//! rendered there (while the transport plays), and by how many frames the strip's signal lags
//! the engine at the tap: the plan's delay compensation, which holds the latency of the
//! strip's inserts and of its live input (the hardware return's round trip,
//! `crate::engine::lines`). The first playing block fixes `origin`, the graph frame at which
//! the engine rendered song frame 0; from then on
//!
//! ```text
//!   song frame of the strip's frame at graph time t  =  t - delay - origin
//! ```
//!
//! and frame `n` of the print is song frame `n`, exactly as in an offline print. The mapping
//! is checked against every later playing block: a seek, a loop or a restart moves it, and the
//! take fails rather than print audio in the wrong place.
//!
//! The strip is on the output's clock, and so is the print. A live input from another device
//! than the output has been resampled onto that clock before it reaches the strip
//! ([`crate::inputs`], "Two clocks"), and the delay of that is part of the strip's delay: a
//! return recorded through a second interface stays in place over the whole song.
//!
//! # A take
//!
//! [`recorded_prints`] publishes a project of its own to the live engine for the length of the
//! takes: the published project without the song loop and the metronome, with the track's
//! input heard in its strip (and the master silent when the mix is not to be heard), and for
//! a pattern's prints with that pattern as the song. It plays from the song's start and writes
//! what the tap delivers until the musical end plus the tail: a fixed tail, or in auto mode
//! until the strip has stayed below -66 dBFS for half a second or the maximum tail is reached
//! (the print is then cut 20 ms after the last louder frame). A pattern's loop print is a take
//! of several passes of which the last one and its tail are kept. Between two takes the strip
//! is given up to two seconds to fall silent, so that what the hardware still rings from one
//! take does not open the next.
//!
//! A take fails, and nothing is kept, when playback does not start, stops before the musical
//! end (Stop cancels the freeze), jumps, when the strip delivers no blocks (the device
//! stopped), when the tap lost audio because this thread could not keep up, when the track's
//! live input had a gap or a skip (its device delivered late or lost audio), or when somebody
//! else publishes a project meanwhile. Whatever happens, the transport is stopped, the tap
//! removed and the project that was published before the takes published again (unless a
//! newer one has taken its place).
//!
//! Not verified on hardware: the return's place in the print is as exact as the latency the
//! devices report.

use crate::engine::{AudioEngine, PlayOptions};
use crate::export::RenderContext;
use crate::freeze::{FreezeRequest, Print, PrintPlan, Prints, CANCELLED};
use crate::graph::tap::{StripTap, TapBlock, NOT_PLAYING};
use serde_json::{json, Value};
use st_project::model::Project;
use st_samples::wav::{Dither, WavEncoding, WavSpec, WavWriter};
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// Below this a recorded strip counts as silent (hardware has a noise floor).
const SILENCE_DB: f64 = -66.0;
/// Auto tail: how long the strip must stay silent for the take to end, seconds.
const HOLD_SECONDS: f64 = 0.5;
/// Auto tail: what is kept after the last frame above the threshold, seconds.
const KEEP_SECONDS: f64 = 0.02;
/// How long playback may take to start, and how long the tap may deliver nothing.
const PATIENCE: Duration = Duration::from_secs(4);
/// The most a strip is waited for to fall silent between two takes.
const SETTLE: Duration = Duration::from_secs(2);

/// A print being written: song frames in order. The first `skip` frames are left out (the
/// earlier passes of a loop print); what follows the musical end is held back until
/// [`PrintFile::finish`] says how much of it is kept.
struct PrintFile {
    writer: WavWriter<std::io::BufWriter<std::fs::File>>,
    skip: u64,
    musical: u64,
    /// The next song frame.
    placed: u64,
    tail: (Vec<f32>, Vec<f32>),
    peak: f32,
}

impl PrintFile {
    fn create(path: &Path, sample_rate: u32, skip: u64, musical: u64) -> Result<PrintFile, String> {
        let spec = WavSpec { sample_rate, channels: 2, encoding: WavEncoding::Float32, dither: Dither::None };
        let writer = WavWriter::create(path, spec, &[]).map_err(|error| error.to_string())?;
        Ok(PrintFile { writer, skip, musical, placed: 0, tail: (Vec::new(), Vec::new()), peak: 0.0 })
    }

    /// The next `left.len()` song frames.
    fn append(&mut self, left: &[f32], right: &[f32]) -> Result<(), String> {
        let frames = left.len().min(right.len());
        let end = self.placed + frames as u64;
        // What lies before the musical end goes to the file, from frame `skip` on.
        let body = (self.musical.min(end).saturating_sub(self.placed)) as usize;
        let from = (self.skip.saturating_sub(self.placed) as usize).min(body);
        if from < body {
            self.writer.write_planar(&[&left[from..body], &right[from..body]]).map_err(|error| error.to_string())?;
        }
        self.tail.0.extend_from_slice(&left[body..frames]);
        self.tail.1.extend_from_slice(&right[body..frames]);
        if end > self.skip {
            let heard = (self.skip.saturating_sub(self.placed) as usize).min(frames);
            self.peak = left[heard..frames].iter().chain(&right[heard..frames]).fold(self.peak, |peak, sample| peak.max(sample.abs()));
        }
        self.placed = end;
        Ok(())
    }

    /// Completes the file with song frames up to `keep` and returns the frames it holds.
    fn finish(mut self, keep: u64) -> Result<u64, String> {
        let tail = (keep.saturating_sub(self.musical) as usize).min(self.tail.0.len());
        if tail > 0 {
            self.writer.write_planar(&[&self.tail.0[..tail], &self.tail.1[..tail]]).map_err(|error| error.to_string())?;
        }
        let (out, frames) = self.writer.finalize().map_err(|error| error.to_string())?;
        out.into_inner().map_err(|error| format!("The print could not be finished: {}", error.error()))?;
        Ok(frames)
    }
}

/// One take: every recorded track gets a print of it.
struct Take<'a> {
    /// The project the live engine plays for the take.
    project: &'a Value,
    /// The pattern playback starts in.
    pattern: i32,
    /// A fixed tail in frames, or `None` for an automatic one.
    fixed_tail: Option<u64>,
    /// Auto tail: the most that is kept, in frames.
    maximum_tail: u64,
    /// Keep only the last so many musical frames and the tail (a loop print's last pass).
    keep_last: Option<u64>,
    /// One file per recorded track, in the order of the session's tracks.
    destinations: Vec<std::path::PathBuf>,
}

/// The live engine for the length of the takes. Dropping it puts everything back.
struct Session<'a> {
    live: &'a AudioEngine,
    context: &'a RenderContext<'a>,
    /// One tap per recorded track.
    taps: Vec<Arc<StripTap>>,
    original: Project,
    /// The publication that put the take project in effect, once there is one.
    published: Option<u64>,
    /// Takes begun so far.
    takes: usize,
    /// The tracks whose strips are recorded.
    tracks: Vec<usize>,
    rate: f64,
    threshold: f32,
}

impl Drop for Session<'_> {
    fn drop(&mut self) {
        self.live.stop();
        if let Some(published) = self.published {
            let _ = self.live.publish_unless_changed(&self.original, published);
        }
        let _ = self.live.set_strip_taps(Vec::new());
    }
}

/// What one track's print of a take keeps track of.
struct Lane {
    file: PrintFile,
    /// The graph frame at which the engine rendered song frame 0.
    origin: Option<i64>,
    /// The strip's delay.
    delay: Option<u32>,
    /// The song frame after the last one above the threshold.
    loud_until: u64,
    heard: Instant,
}

impl Session<'_> {
    fn check(&self) -> Result<(), String> {
        if self.context.cancel.is_cancelled() {
            return Err(CANCELLED.to_string());
        }
        if self.published.is_some_and(|published| self.live.publication() != published) {
            return Err("The project changed while the freeze was recording. Nothing was changed.".to_string());
        }
        Ok(())
    }

    fn dropped(&self) -> u64 {
        self.taps.iter().map(|tap| tap.dropped()).sum()
    }

    fn glitches(&self) -> Vec<Option<u64>> {
        self.tracks.iter().map(|track| self.live.line_input_glitches(*track)).collect()
    }

    /// Waits until every strip has been silent for a quarter of a second, for [`SETTLE`] at
    /// most: what the hardware still rings from the take before must not open the next one.
    fn settle(&self) -> Result<(), String> {
        for tap in &self.taps {
            tap.clear();
        }
        let (mut left, mut right) = (Vec::new(), Vec::new());
        let began = Instant::now();
        let mut heard = Instant::now();
        let mut quiet = vec![0u64; self.taps.len()];
        loop {
            self.check()?;
            for (index, tap) in self.taps.iter().enumerate() {
                while let Some(block) = tap.pop(&mut left, &mut right) {
                    let loud = left.iter().chain(&right).any(|sample| sample.abs() > self.threshold);
                    quiet[index] = if loud { 0 } else { quiet[index] + block.frames as u64 };
                    left.clear();
                    right.clear();
                    heard = Instant::now();
                }
            }
            if quiet.iter().all(|frames| *frames as f64 >= 0.25 * self.rate) || began.elapsed() >= SETTLE {
                return Ok(());
            }
            if heard.elapsed() >= PATIENCE {
                return Err("The track's strip delivers no audio: the audio device is not rendering. Nothing was recorded.".to_string());
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    /// Records one take into `take.destinations`. Returns each track's print and its peak.
    fn record(&mut self, take: &Take<'_>, progress: &dyn Fn(f64)) -> Result<Vec<(Print, f32)>, String> {
        let live = self.live;
        self.check()?;
        let project = Project::from_value(take.project.clone()).map_err(|error| error.to_string())?;
        live.publish(&project)?;
        self.published = Some(live.publication());
        let duration = live.duration(true);
        let musical = (duration * self.rate) as u64;
        let tail_limit = take.fixed_tail.unwrap_or(take.maximum_tail);
        if duration.is_nan() || musical == 0 {
            return Err("The song is empty: there is nothing to record.".to_string());
        }
        crate::freeze::check_print_length(musical, tail_limit, self.rate)?;
        // The render thread takes the take's mixer with its next block.
        let waiting = Instant::now();
        while !live.plan_adopted() {
            if waiting.elapsed() >= PATIENCE {
                return Err("The audio device is not rendering. Nothing was recorded.".to_string());
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        if self.takes > 0 {
            self.settle()?;
        }
        self.takes += 1;
        for tap in &self.taps {
            tap.clear();
        }
        let dropped_before = self.dropped();
        let glitches_before = self.glitches();
        live.seek(Some(take.pattern), 0, 0);
        live.play(&PlayOptions { song: true, from_start: false, pattern_loop: None, count_in: 0 });

        let skip = take.keep_last.map_or(0, |pass| musical.saturating_sub(pass));
        let mut lanes = Vec::with_capacity(self.taps.len());
        for destination in &take.destinations {
            lanes.push(Lane { file: PrintFile::create(destination, self.rate.round() as u32, skip, musical)?, origin: None, delay: None, loud_until: 0, heard: Instant::now() });
        }
        let limit = musical + tail_limit;
        let hold = (HOLD_SECONDS * self.rate) as u64;
        let (mut left, mut right) = (Vec::new(), Vec::new());
        let began = Instant::now();
        let allowed = Duration::from_secs_f64(limit as f64 / self.rate) + Duration::from_secs(15);
        let keeps: Vec<u64> = loop {
            self.check()?;
            for (index, lane) in lanes.iter_mut().enumerate() {
                while let Some(block) = self.taps[index].pop(&mut left, &mut right) {
                    lane.heard = Instant::now();
                    if let Err(error) = self.place(&block, &left, &right, musical, limit, &mut lane.origin, &mut lane.delay, &mut lane.file, &mut lane.loud_until) {
                        // Stop cancels the freeze, and a publication stops playback too: the reason
                        // for a transport that stopped or jumped may follow it by a moment.
                        std::thread::sleep(Duration::from_millis(50));
                        self.check()?;
                        return Err(error);
                    }
                    left.clear();
                    right.clear();
                }
            }
            if self.dropped() != dropped_before {
                return Err("The recording lost audio because the computer could not keep up. Nothing was changed; try again.".to_string());
            }
            if self.glitches() != glitches_before {
                return Err("A track's live input had a gap while the freeze was recording (its device delivered late or lost audio). Nothing was changed; try again.".to_string());
            }
            // Every track's print ends on its own: an automatic tail is cut shortly after the last sound.
            let mut done = Vec::with_capacity(lanes.len());
            for lane in &lanes {
                let placed = lane.file.placed;
                let cut = (lane.loud_until + (KEEP_SECONDS * self.rate) as u64).clamp(musical, placed.clamp(musical, limit));
                match take.fixed_tail {
                    Some(_) if placed >= limit => done.push(limit),
                    None if placed >= limit => done.push(cut),
                    // Silent for the hold after the musical end: nothing more is to come.
                    None if placed >= musical + hold && placed - lane.loud_until.max(musical) >= hold => done.push(cut),
                    _ => {}
                }
            }
            if done.len() == lanes.len() {
                break done;
            }
            if lanes.iter().any(|lane| lane.origin.is_none()) && began.elapsed() >= PATIENCE {
                return Err("Playback did not start on the track's strip. Nothing was recorded.".to_string());
            }
            if lanes.iter().any(|lane| lane.heard.elapsed() >= PATIENCE) {
                return Err("The track's strip stopped delivering audio (the audio device stopped). Nothing was changed.".to_string());
            }
            if began.elapsed() >= allowed {
                return Err("The recording did not keep up with playback. Check the audio device and try again.".to_string());
            }
            let placed = lanes.iter().map(|lane| lane.file.placed).min().unwrap_or(0);
            progress(placed as f64 / limit as f64);
            std::thread::sleep(Duration::from_millis(10));
        };
        live.stop();
        let mut prints = Vec::with_capacity(lanes.len());
        for ((lane, keep), destination) in lanes.into_iter().zip(keeps).zip(&take.destinations) {
            let peak = lane.file.peak;
            let frames = lane.file.finish(keep)?;
            let sha256 = st_project::media::hash_file(destination, u64::MAX, None).map_err(|error| error.to_string())?;
            prints.push((Print { path: destination.to_string_lossy().into_owned(), sha256, frames, musical: musical - skip }, peak));
        }
        progress(1.0);
        Ok(prints)
    }

    /// Puts one block of the tap where it belongs in the print.
    #[allow(clippy::too_many_arguments)]
    fn place(&self, block: &TapBlock, left: &[f32], right: &[f32], musical: u64, limit: u64, origin: &mut Option<i64>, delay: &mut Option<u32>, file: &mut PrintFile, loud_until: &mut u64) -> Result<(), String> {
        let time = block.time as i64;
        if block.song_frame != NOT_PLAYING {
            let rendered = time - block.song_frame;
            match *origin {
                None => *origin = Some(rendered),
                // The engine's clock is exact; a frame of slack covers a fractional position.
                Some(known) if (known - rendered).abs() > 1 && time - known < musical as i64 => {
                    return Err("Playback jumped while the freeze was recording (a seek, a loop or a restart). Nothing was changed; try again without touching the transport.".to_string());
                }
                Some(_) => {}
            }
        } else if let Some(known) = *origin {
            if time - known < musical as i64 - 2 {
                return Err("Playback stopped before the end of the song. Nothing was changed.".to_string());
            }
        }
        // Blocks before playback started hold nothing of the song.
        let Some(known) = *origin else { return Ok(()) };
        if *delay.get_or_insert(block.arrival) != block.arrival {
            return Err("The mixer changed while the freeze was recording. Nothing was changed.".to_string());
        }
        // The song frame of the block's first frame.
        let first = time - block.arrival as i64 - known;
        let frames = left.len() as i64;
        if first + frames <= file.placed as i64 || file.placed >= limit {
            return Ok(());
        }
        // A hole (a block the tap could not take) is silence at its place; the take fails for
        // it once the tap's count says so.
        while (file.placed as i64) < first && file.placed < limit {
            const ZEROS: [f32; 1024] = [0.0; 1024];
            let count = ((first - file.placed as i64) as u64).min(limit - file.placed).min(1024) as usize;
            file.append(&ZEROS[..count], &ZEROS[..count])?;
        }
        let from = (file.placed as i64 - first).max(0) as usize;
        let count = ((frames as usize).saturating_sub(from)).min((limit - file.placed) as usize);
        let (left, right) = (&left[from..from + count], &right[from..from + count]);
        if let Some(last) = left.iter().zip(right).rposition(|(l, r)| l.abs() > self.threshold || r.abs() > self.threshold) {
            *loud_until = file.placed + last as u64 + 1;
        }
        file.append(left, right)
    }
}

/// The song and the patterns of `plan`, recorded from the live engine. See the module
/// documentation. Files it creates are added to `written`.
pub(crate) fn recorded_prints(context: &RenderContext<'_>, plan: &PrintPlan<'_>, request: &FreezeRequest, written: &mut Vec<String>) -> Result<Prints, String> {
    let mut all = recorded_prints_of(context, std::slice::from_ref(plan), request, written, None, true)?;
    Ok(all.remove(0))
}

/// As [`recorded_prints`] for several tracks in the same takes: the song plays once and every
/// track's strip is recorded from it, then each pattern any of them uses plays for its head and
/// loop prints. One [`Prints`] per plan, in their order. A pattern's loop print uses the longest
/// tail any of the tracks had in its head print, so every track's loop has reached its steady
/// state.
///
/// `only` limits the pattern takes to those patterns (a reprint); without `song` the song is
/// not played and each [`Prints::song`] is an empty placeholder.
pub(crate) fn recorded_prints_of(context: &RenderContext<'_>, plans: &[PrintPlan<'_>], request: &FreezeRequest, written: &mut Vec<String>, only: Option<&[i64]>, song: bool) -> Result<Vec<Prints>, String> {
    let live = context.live;
    let Some(first) = plans.first() else { return Err("Choose a track to freeze.".to_string()) };
    if !live.is_live() {
        return Err("Freeze by recording plays the song in real time and needs a running audio device.".to_string());
    }
    if live.transport_playing() {
        return Err("Stop playback before freezing by recording.".to_string());
    }
    if live.live().is_recording() {
        return Err("Finish the audio recording before freezing by recording.".to_string());
    }
    let original = live.project().ok_or("There is no project to freeze yet.")?;
    let (inputs, _) = live.line_inputs();
    for plan in plans {
        if let Some(row) = inputs.iter().find(|row| row["track"] == json!(plan.index) && row["state"] == "paused") {
            return Err(format!("The live input of {} is not running: {}", plan.name, row["status"].as_str().unwrap_or("check the audio input.")));
        }
    }
    let rate = live.sample_rate();
    // What the live engine plays for the takes.
    let mut base = original.to_value();
    base["loopSong"] = json!(false);
    base["metronome"] = json!(false);
    for plan in plans {
        if let Some(input) = base["tracks"][plan.index]["audioInput"].as_object_mut() {
            // The print needs the input in the strip, whether or not it is monitored otherwise.
            input.remove("monitor");
        }
    }
    if !request.monitor {
        base["masterVolume"] = json!(0.0);
    }
    let taps: Vec<Arc<StripTap>> = plans.iter().map(|_| Arc::new(StripTap::new((rate * 4.0) as usize))).collect();
    live.set_strip_taps(plans.iter().zip(&taps).map(|(plan, tap)| (plan.index, tap.clone())).collect())?;
    let mut session = Session { live, context, taps, original, published: None, takes: 0, tracks: plans.iter().map(|plan| plan.index).collect(), rate, threshold: 10f64.powf(SILENCE_DB / 20.0) as f32 };

    let maximum_tail = (first.maximum_tail * rate) as u64;
    let fixed_tail = first.tail.map(|tail| (tail * rate) as u64);
    // Every pattern any of the tracks uses, in the order of the first plan that has it.
    let mut used: Vec<i64> = Vec::new();
    if request.patterns {
        for plan in plans {
            for number in &plan.used {
                if !used.contains(number) && only.is_none_or(|only| only.contains(number)) {
                    used.push(*number);
                }
            }
        }
    }
    let steps = usize::from(song) + 2 * used.len();
    if steps == 0 {
        return Err("There is nothing to record: none of the tracks plays in those patterns.".to_string());
    }
    let files = |suffix: &str, written: &mut Vec<String>| -> Vec<std::path::PathBuf> {
        plans.iter().map(|plan| {
            let path = plan.file(suffix);
            written.push(path.to_string_lossy().into_owned());
            path
        }).collect()
    };
    let start = base["activePattern"].as_f64().filter(|number| number.is_finite()).map_or(0, |number| number as i32);
    let mut notes: Vec<Vec<String>> = plans.iter().map(|_| Vec::new()).collect();
    let songs: Vec<Print> = if song {
        let takes = session.record(&Take { project: &base, pattern: start, fixed_tail, maximum_tail, keep_last: None, destinations: files("song", written) }, &|fraction| (context.progress)(fraction / steps as f64, "song"))?;
        for ((plan, (_, peak)), notes) in plans.iter().zip(&takes).zip(&mut notes) {
            if *peak <= session.threshold {
                // A print without any sound is worth a word: nothing came back from the hardware.
                notes.push(format!("The recording of {} is silent: check the hardware's return and the track's live input.", plan.name));
            }
        }
        takes.into_iter().map(|(print, _)| print).collect()
    } else {
        plans.iter().map(|_| Print { path: String::new(), sha256: String::new(), frames: 0, musical: 0 }).collect()
    };

    let mut patterns: Vec<Vec<Value>> = plans.iter().map(|_| Vec::new()).collect();
    for (position, number) in used.iter().enumerate() {
        let step = |part: usize| move |fraction: f64| (context.progress)((usize::from(song) + 2 * position + part) as f64 / steps as f64 + fraction / steps as f64, "patterns");
        let mut project = base.clone();
        project["audioClips"] = json!([]);
        project["sequence"] = json!([number]);
        let heads = session.record(&Take { project: &project, pattern: *number as i32, fixed_tail, maximum_tail, keep_last: None, destinations: files(&format!("p{number}-head"), written) }, &step(0))?;
        let pass = heads[0].0.musical;
        // The longest tail decides the passes and the loop prints' tail.
        let tail = heads.iter().map(|(head, _)| head.frames.saturating_sub(pass)).max().unwrap_or(0);
        let passes = first.loop_passes(tail, pass, rate);
        project["sequence"] = json!(vec![*number; passes as usize]);
        let loops = session.record(&Take { project: &project, pattern: *number as i32, fixed_tail: Some(tail), maximum_tail, keep_last: Some(pass), destinations: files(&format!("p{number}-loop"), written) }, &step(1))?;
        for (index, plan) in plans.iter().enumerate() {
            let (head, looped) = (&heads[index].0, &loops[index].0);
            if plan.used.contains(number) {
                patterns[index].push(json!({
                    "pattern": number, "path": head.path, "sha256": head.sha256, "frames": head.frames, "passFrames": pass, "passes": passes,
                    "loop": { "path": looped.path, "sha256": looped.sha256, "frames": looped.frames },
                }));
            } else {
                // The track does not play in this pattern: its recordings of it are not prints.
                let _ = std::fs::remove_file(&head.path);
                let _ = std::fs::remove_file(&looped.path);
            }
        }
    }
    drop(session);
    let mut all = Vec::with_capacity(plans.len());
    for (((plan, song), patterns), notes) in plans.iter().zip(songs).zip(patterns).zip(notes) {
        let unprinted: Vec<i64> = if request.patterns { Vec::new() } else { plan.used.clone() };
        all.push(Prints { rate, song, patterns, unprinted, notes });
    }
    Ok(all)
}
