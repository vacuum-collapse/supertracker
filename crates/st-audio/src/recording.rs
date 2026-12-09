//! Recording to a file: the master output, or an input device.
//!
//! ```text
//!  render thread                                  writer thread ("audio-recording")
//!  ---------------------------------------        ---------------------------------
//!  Tap::capture(time, left, right)   ~~ ring ~~>   drain -> WavWriter (24-bit PCM) -> file
//! ```
//!
//! A [`Recording`] is one take. Its [`Tap`] is given to the live output stage ([`crate::live`]),
//! which has the audio of both kinds of take: the mixed output for the master, and for an
//! input the chosen input channels as their feed delivers them on the output's clock
//! ([`crate::inputs`]). The tap copies frames into a preallocated
//! single-producer/single-consumer ring and does nothing else: no allocation, no lock, no I/O,
//! and when the writer falls behind (the ring holds four seconds) frames are counted as
//! dropped instead of waiting. The writer thread drains the ring every few milliseconds into
//! the file.
//!
//! # The clock of a file
//!
//! Every take is on the output's clock, at the engine's sample rate. Start and stop happen on
//! the renderer's graph time: the tap notes the frame of the first block it captures and, once
//! a stop was requested, the frame at which it stopped, so the file holds exactly the frames
//! `start..end` of that clock ([`Finished::start_frame`]), one per frame the output rendered.
//! That is what makes a take line up with the song over its whole length: frame `n` of a
//! master take is what the mixer put out at graph frame `start + n`, and frame `n` of an input
//! take is what the input's feed delivered there. Why an input take is not the input device's
//! own frames at its own rate is said in [`crate::live`].
//!
//! Latency compensation of an input take: what arrives from an input device was played
//! against what was heard, so it is late by the output's latency, the input's, and the delay
//! of the input's feed. The first `skip_frames` frames of the take are therefore left out of
//! the file ([`Recording::start`]), which moves the take that far ahead.

use st_samples::wav::{WavEncoding, WavSpec, WavWriter};
use std::cell::UnsafeCell;
use std::io::{Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU64, AtomicU8, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// A single-producer/single-consumer ring of stereo frames. Neither side blocks or allocates.
pub struct AudioRing {
    left: Box<[UnsafeCell<f32>]>,
    right: Box<[UnsafeCell<f32>]>,
    /// Frames written and read so far (never wrapped; the index is the count modulo capacity).
    written: AtomicUsize,
    read: AtomicUsize,
}

// SAFETY: one thread writes the cells between `read` and `read + capacity` and publishes them
// by advancing `written`; one other thread reads the cells between `read` and `written` and
// releases them by advancing `read`. The two ranges never overlap.
unsafe impl Sync for AudioRing {}
unsafe impl Send for AudioRing {}

impl AudioRing {
    pub fn new(frames: usize) -> AudioRing {
        let cells = |count: usize| (0..count).map(|_| UnsafeCell::new(0.0f32)).collect::<Vec<_>>().into_boxed_slice();
        AudioRing { left: cells(frames.max(1)), right: cells(frames.max(1)), written: AtomicUsize::new(0), read: AtomicUsize::new(0) }
    }

    pub fn capacity(&self) -> usize {
        self.left.len()
    }

    /// Frames waiting to be read.
    pub fn available(&self) -> usize {
        self.written.load(Ordering::Acquire).wrapping_sub(self.read.load(Ordering::Acquire))
    }

    /// Producer: appends as many frames as fit and returns how many.
    pub fn push(&self, left: &[f32], right: &[f32]) -> usize {
        let written = self.written.load(Ordering::Relaxed);
        let free = self.capacity() - written.wrapping_sub(self.read.load(Ordering::Acquire));
        let count = left.len().min(right.len()).min(free);
        for index in 0..count {
            let at = written.wrapping_add(index) % self.capacity();
            // SAFETY: see the `Sync` implementation; these cells are the producer's.
            unsafe {
                *self.left[at].get() = left[index];
                *self.right[at].get() = right[index];
            }
        }
        self.written.store(written.wrapping_add(count), Ordering::Release);
        count
    }

    /// Consumer: takes up to `left.len()` frames and returns how many.
    pub fn pop(&self, left: &mut [f32], right: &mut [f32]) -> usize {
        let read = self.read.load(Ordering::Relaxed);
        let count = left.len().min(right.len()).min(self.written.load(Ordering::Acquire).wrapping_sub(read));
        for index in 0..count {
            let at = read.wrapping_add(index) % self.capacity();
            // SAFETY: see the `Sync` implementation; these cells are the consumer's.
            unsafe {
                left[index] = *self.left[at].get();
                right[index] = *self.right[at].get();
            }
        }
        self.read.store(read.wrapping_add(count), Ordering::Release);
        count
    }

    /// Consumer: drops the oldest `count` frames waiting (all of them when fewer wait) and
    /// returns how many it dropped.
    pub fn skip(&self, count: usize) -> usize {
        let read = self.read.load(Ordering::Relaxed);
        let count = count.min(self.written.load(Ordering::Acquire).wrapping_sub(read));
        self.read.store(read.wrapping_add(count), Ordering::Release);
        count
    }

    /// Consumer: drops everything waiting.
    pub fn clear(&self) {
        self.read.store(self.written.load(Ordering::Acquire), Ordering::Release);
    }
}

const ARMED: u8 = 0;
const RECORDING: u8 = 1;
const STOPPING: u8 = 2;
const STOPPED: u8 = 3;

struct Shared {
    ring: AudioRing,
    state: AtomicU8,
    /// Frames of the source to leave out at the start (latency compensation).
    skip: AtomicU64,
    start_frame: AtomicI64,
    end_frame: AtomicI64,
    /// Where the song was at the take's first frame (`i64::MIN`: the transport did not play).
    start_song_frame: AtomicI64,
    /// A take that began while the transport was stopped: the source frame at which playback
    /// first began during the take, and the song frame it began at (`i64::MIN`: it never did).
    play_frame: AtomicI64,
    play_song_frame: AtomicI64,
    captured: AtomicU64,
    dropped: AtomicU64,
    /// Peak of the captured audio since the last reading (`f32` bits), per channel.
    peaks: [AtomicU64; 2],
    /// The writer ended the take by itself (the disk failed, or the file is full).
    ended_early: AtomicBool,
}

/// The audio thread's end of a recording. Cheap to clone; every clone feeds the same take, so
/// only one source may use it.
#[derive(Clone)]
pub struct Tap {
    shared: Arc<Shared>,
}

impl Tap {
    /// The next block of the source: `left.len()` frames starting at frame `time` of the
    /// source's clock. Real-time safe.
    pub fn capture(&self, time: u64, left: &[f32], right: &[f32]) {
        self.capture_at(time, None, left, right);
    }

    /// As [`Tap::capture`], with the song's position: `playing` is `(source frame, song frame)`
    /// of the first frame of this render call at which the transport played (`None` when it
    /// did not play in this call). The take remembers where in the song its first frame is, or,
    /// when it began before playback did, where playback began in it ([`Finished::song_start_frame`],
    /// [`Finished::playback`]). Real-time safe.
    pub fn capture_at(&self, time: u64, playing: Option<(u64, i64)>, left: &[f32], right: &[f32]) {
        let shared = &*self.shared;
        match shared.state.load(Ordering::Acquire) {
            ARMED => {
                shared.start_frame.store(time as i64, Ordering::Release);
                match playing {
                    Some((frame, song)) if frame <= time => shared.start_song_frame.store(song + (time - frame) as i64, Ordering::Release),
                    Some((frame, song)) => {
                        shared.play_song_frame.store(song, Ordering::Release);
                        shared.play_frame.store(frame as i64, Ordering::Release);
                    }
                    None => {}
                }
                // The take may have been ended before its first block: then nothing is captured.
                if shared.state.compare_exchange(ARMED, RECORDING, Ordering::AcqRel, Ordering::Acquire).is_err() {
                    return;
                }
            }
            RECORDING => {
                if let Some((frame, song)) = playing {
                    if shared.start_song_frame.load(Ordering::Relaxed) == i64::MIN && shared.play_frame.load(Ordering::Relaxed) == i64::MIN {
                        shared.play_song_frame.store(song, Ordering::Release);
                        shared.play_frame.store(frame as i64, Ordering::Release);
                    }
                }
            }
            STOPPING => {
                shared.end_frame.store(time as i64, Ordering::Release);
                shared.state.store(STOPPED, Ordering::Release);
                return;
            }
            _ => return,
        }
        let frames = left.len().min(right.len());
        let skip = shared.skip.load(Ordering::Relaxed).min(frames as u64) as usize;
        if skip > 0 {
            shared.skip.fetch_sub(skip as u64, Ordering::Relaxed);
        }
        let pushed = shared.ring.push(&left[skip..frames], &right[skip..frames]);
        shared.captured.fetch_add(pushed as u64, Ordering::Relaxed);
        if pushed < frames - skip {
            shared.dropped.fetch_add((frames - skip - pushed) as u64, Ordering::Relaxed);
        }
        for (channel, samples) in [&left[skip..frames], &right[skip..frames]].into_iter().enumerate() {
            let peak = samples.iter().fold(0.0f32, |peak, sample| peak.max(sample.abs()));
            if peak > f32::from_bits(shared.peaks[channel].load(Ordering::Relaxed) as u32) {
                shared.peaks[channel].store(peak.to_bits() as u64, Ordering::Relaxed);
            }
        }
    }

    /// True once the take has ended on the source's clock: the source can let go of the tap.
    pub fn is_finished(&self) -> bool {
        self.shared.state.load(Ordering::Acquire) == STOPPED
    }
}

/// What a finished take is.
#[derive(Debug, Clone, PartialEq)]
pub struct Finished {
    pub path: PathBuf,
    pub frames: u64,
    pub sample_rate: u32,
    pub channels: u16,
    /// The source's frame of the first frame in the file (after the skipped ones).
    pub start_frame: Option<i64>,
    /// The source's frame after the last one captured.
    pub end_frame: Option<i64>,
    /// The song frame (the engine's transport frame) that the file's first frame belongs to,
    /// when the transport played as the take began. For an input take this is what was heard
    /// when the file's first frame was played: the skipped frames are the latency.
    pub song_start_frame: Option<i64>,
    /// A take that began while the transport was stopped: `(frame of the file, song frame)` at
    /// which playback first began during the take.
    pub playback: Option<(i64, i64)>,
    /// Frames lost because the writer fell behind, or the reason the take is incomplete.
    pub dropped: u64,
    pub problem: Option<String>,
}

/// One take being written. Control threads only.
pub struct Recording {
    shared: Arc<Shared>,
    path: PathBuf,
    sample_rate: u32,
    channels: u16,
    skipped: u64,
    started: Instant,
    stop_writer: Arc<AtomicBool>,
    writer: Option<std::thread::JoinHandle<(u64, Option<String>)>>,
}

impl Recording {
    /// Creates the file at `path` (24-bit PCM at `sample_rate`; `channels` 1 writes the mean of
    /// both captured channels) and starts the writer thread. The take begins with the first
    /// block the returned [`Tap`] is given; its first `skip_frames` frames are left out.
    pub fn start(path: &Path, sample_rate: u32, channels: u16, skip_frames: u64) -> Result<(Recording, Tap), String> {
        Self::start_limited(path, sample_rate, channels, skip_frames, u64::MAX)
    }

    /// [`Recording::start`] for a take of at most `max_frames` frames (and never more than the
    /// file format holds): the take ends by itself there, with everything before it in the file.
    pub(crate) fn start_limited(path: &Path, sample_rate: u32, channels: u16, skip_frames: u64, max_frames: u64) -> Result<(Recording, Tap), String> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|error| format!("The recording folder could not be created: {error}"))?;
        }
        let channels = channels.clamp(1, 2);
        let spec = WavSpec { sample_rate, channels, encoding: WavEncoding::Pcm24, dither: Default::default() };
        let file = WavWriter::create_new(path, spec, &[]).map_err(|error| error.to_string())?;
        let max_frames = max_frames.min(file.max_frames());
        let shared = Arc::new(Shared {
            ring: AudioRing::new(sample_rate as usize * 4),
            state: AtomicU8::new(ARMED),
            skip: AtomicU64::new(skip_frames),
            start_frame: AtomicI64::new(i64::MIN),
            end_frame: AtomicI64::new(i64::MIN),
            start_song_frame: AtomicI64::new(i64::MIN),
            play_frame: AtomicI64::new(i64::MIN),
            play_song_frame: AtomicI64::new(i64::MIN),
            captured: AtomicU64::new(0),
            dropped: AtomicU64::new(0),
            peaks: [AtomicU64::new(0), AtomicU64::new(0)],
            ended_early: AtomicBool::new(false),
        });
        let stop_writer = Arc::new(AtomicBool::new(false));
        let (source, stop, take_path) = (shared.clone(), stop_writer.clone(), path.to_path_buf());
        let writer = std::thread::Builder::new()
            .name("audio-recording".to_string())
            .spawn(move || {
                let (frames, ended) = write_take(file, &source, &stop, max_frames, |out: std::io::BufWriter<std::fs::File>| out.into_inner().map(drop).map_err(|error| error.error().to_string()));
                // After a failure the header may not have been completed (the writer's buffer
                // could not be flushed): declare what is on disk, to the last whole frame.
                match ended.is_some().then(|| st_samples::wav::repair_sizes(&take_path)) {
                    Some(Ok(on_disk)) => (on_disk, ended),
                    _ => (frames, ended),
                }
            })
            .map_err(|error| format!("The recording thread could not start: {error}"))?;
        let recording = Recording { shared: shared.clone(), path: path.to_path_buf(), sample_rate, channels, skipped: skip_frames, started: Instant::now(), stop_writer, writer: Some(writer) };
        Ok((recording, Tap { shared }))
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn channels(&self) -> u16 {
        self.channels
    }

    /// Seconds captured so far.
    pub fn duration(&self) -> f64 {
        self.shared.captured.load(Ordering::Relaxed) as f64 / self.sample_rate as f64
    }

    /// The take ended by itself: the disk failed or the file is full. What was written until
    /// then is kept; [`Recording::finish`] says why.
    pub fn ended_early(&self) -> bool {
        self.shared.ended_early.load(Ordering::Acquire)
    }

    /// Time since the take was started.
    pub fn elapsed(&self) -> Duration {
        self.started.elapsed()
    }

    /// The peaks captured since the last call, left and right.
    pub fn take_peaks(&self) -> (f32, f32) {
        let take = |peak: &AtomicU64| f32::from_bits(peak.swap(0, Ordering::Relaxed) as u32);
        (take(&self.shared.peaks[0]), take(&self.shared.peaks[1]))
    }

    /// Ends the take: asks the source to stop at its next block, waits up to `patience` for it
    /// to do so (a source that no longer runs is not waited for longer), then drains and closes
    /// the file.
    pub fn finish(mut self, patience: Duration) -> Finished {
        let shared = self.shared.clone();
        let mut problem = None;
        // A take whose source never delivered a block has nothing to acknowledge.
        if shared.state.compare_exchange(ARMED, STOPPED, Ordering::AcqRel, Ordering::Acquire).is_err() {
            let _ = shared.state.compare_exchange(RECORDING, STOPPING, Ordering::AcqRel, Ordering::Acquire);
            let deadline = Instant::now() + patience;
            while shared.state.load(Ordering::Acquire) != STOPPED {
                if Instant::now() >= deadline {
                    problem = Some("The recording source did not acknowledge Stop on its audio clock in time.".to_string());
                    shared.state.store(STOPPED, Ordering::Release);
                    break;
                }
                std::thread::sleep(Duration::from_millis(2));
            }
        }
        self.stop_writer.store(true, Ordering::Release);
        let written = match self.writer.take().map(|writer| writer.join()) {
            Some(Ok((frames, ended))) => {
                // What the writer says about the file comes first: it is why the take is short.
                problem = ended.or(problem);
                frames
            }
            _ => {
                problem = Some("The recording thread ended unexpectedly.".to_string());
                0
            }
        };
        let dropped = shared.dropped.load(Ordering::Relaxed);
        if dropped > 0 && problem.is_none() {
            problem = Some(format!("{dropped} frames were lost because the disk could not keep up."));
        }
        let frame = |value: &AtomicI64| Some(value.load(Ordering::Acquire)).filter(|frame| *frame != i64::MIN);
        Finished {
            path: self.path.clone(),
            frames: written,
            sample_rate: self.sample_rate,
            channels: self.channels,
            start_frame: frame(&shared.start_frame).map(|start| start + self.skipped as i64),
            end_frame: frame(&shared.end_frame),
            song_start_frame: frame(&shared.start_song_frame),
            // Frame `n` of the file was played against what the output put out at source frame
            // `start + n` (the skipped frames are the latency), so playback that began at
            // source frame `play` began at frame `play - start` of the file.
            playback: match (frame(&shared.start_frame), frame(&shared.play_frame), frame(&shared.play_song_frame)) {
                (Some(start), Some(play), Some(song)) => Some(((play - start).max(0), song)),
                _ => None,
            },
            dropped,
            problem,
        }
    }
}

/// The writer thread: drains the ring into `file` until `stop` is set, then completes the file.
/// Returns the frames the completed file holds and why the take ended early, if it did.
///
/// Whatever goes wrong, the file is completed to the last whole block that was written: a
/// failing disk, or a take that reaches the largest size the format holds, costs what came
/// after, not what was already recorded. The take is then ended on the source's side too.
fn write_take<W: Write + Seek>(mut file: WavWriter<W>, source: &Shared, stop: &AtomicBool, max_frames: u64, close: impl FnOnce(W) -> Result<(), String>) -> (u64, Option<String>) {
    let channels = file.spec().channels;
    let (mut left, mut right) = (vec![0.0f32; 8192], vec![0.0f32; 8192]);
    let mut mono = vec![0.0f32; 8192];
    let mut ended: Option<String> = None;
    'take: loop {
        // Read the flag first: what is in the ring after it was set is all there is.
        let last = stop.load(Ordering::Acquire);
        loop {
            let count = source.ring.pop(&mut left, &mut right);
            if count == 0 {
                break;
            }
            let room = max_frames.saturating_sub(file.frames());
            let fits = (count as u64).min(room) as usize;
            let written = if fits == 0 {
                Ok(())
            } else if channels == 1 {
                for index in 0..fits {
                    mono[index] = (left[index] + right[index]) * 0.5;
                }
                file.write_planar(&[&mono[..fits]])
            } else {
                file.write_planar(&[&left[..fits], &right[..fits]])
            };
            if let Err(error) = written {
                ended = Some(format!("The recording stopped: {error}"));
                break 'take;
            }
            if fits < count {
                ended = Some("The recording reached the largest size its file can have and was stopped there.".to_string());
                break 'take;
            }
        }
        if last {
            break;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    if ended.is_some() {
        // The source stops at its next block, as after Stop.
        source.ended_early.store(true, Ordering::Release);
        let _ = source.state.compare_exchange(RECORDING, STOPPING, Ordering::AcqRel, Ordering::Acquire);
    }
    let frames = file.frames();
    match file.finalize().map_err(|error| error.to_string()).and_then(|(out, frames)| close(out).map(|()| frames)) {
        Ok(frames) => (frames, ended),
        // The header may still say less than the file holds; the earlier reason is the cause.
        Err(error) => (frames, ended.or(Some(format!("The recording could not be finished: {error}")))),
    }
}

impl Drop for Recording {
    fn drop(&mut self) {
        // A take that was not finished is closed as it is.
        self.shared.state.store(STOPPED, Ordering::Release);
        self.stop_writer.store(true, Ordering::Release);
        if let Some(writer) = self.writer.take() {
            let _ = writer.join();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_take_knows_where_in_the_song_it_began_or_where_playback_began_in_it() {
        let take = |name: &str, skip: u64| {
            let path = std::env::temp_dir().join(format!("st-audio-take-{name}-{}.wav", std::process::id()));
            let _ = std::fs::remove_file(&path);
            (Recording::start(&path, 48_000, 2, skip).unwrap(), path)
        };
        let silence = [0.0f32; 256];
        // The song already plays: the render call that begins at source frame 4 096 plays song
        // frame 96 000 at its first frame, and the tap's first block starts 128 frames into it.
        let ((recording, tap), path) = take("playing", 0);
        tap.capture_at(4_224, Some((4_096, 96_000)), &silence, &silence);
        tap.capture_at(4_480, Some((4_480, 96_384)), &silence, &silence);
        let finished = recording.finish(Duration::from_millis(1));
        assert_eq!((finished.start_frame, finished.song_start_frame, finished.playback), (Some(4_224), Some(96_128), None));
        let _ = std::fs::remove_file(path);
        // The take begins while the song is stopped; playback begins 512 frames later, at song
        // frame 24 000 (not at the start of a render call). A later loop back does not move it.
        // The latency left out of an input take (100 frames) does not move it either.
        for skip in [0, 100] {
            let ((recording, tap), path) = take("stopped", skip);
            tap.capture_at(1_000, None, &silence, &silence);
            tap.capture_at(1_256, Some((1_512, 24_000)), &silence, &silence);
            tap.capture_at(1_512, Some((1_512, 24_000)), &silence, &silence);
            tap.capture_at(1_768, Some((1_768, 0)), &silence, &silence);
            let finished = recording.finish(Duration::from_millis(1));
            assert_eq!((finished.start_frame, finished.song_start_frame, finished.playback), (Some(1_000 + skip as i64), None, Some((512, 24_000))));
            let _ = std::fs::remove_file(path);
        }
        // Playback begins inside the render call the take begins in.
        let ((recording, tap), path) = take("same-call", 0);
        tap.capture_at(2_000, Some((2_064, 48_000)), &silence, &silence);
        let finished = recording.finish(Duration::from_millis(1));
        assert_eq!((finished.song_start_frame, finished.playback), (None, Some((64, 48_000))));
        let _ = std::fs::remove_file(path);
    }

    /// A sink that takes `room` bytes of audio and then fails like a full disk; the header (the
    /// first bytes) can still be rewritten.
    struct FullDisk {
        bytes: std::io::Cursor<Vec<u8>>,
        room: usize,
    }

    impl Write for FullDisk {
        fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
            let at = self.bytes.position() as usize;
            if at + data.len() > self.room && at >= 44 {
                return Err(std::io::Error::other("No space left on device"));
            }
            self.bytes.write(data)
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    impl Seek for FullDisk {
        fn seek(&mut self, to: std::io::SeekFrom) -> std::io::Result<u64> {
            self.bytes.seek(to)
        }
    }

    fn shared_with(frames: usize) -> Shared {
        let shared = Shared {
            ring: AudioRing::new(frames + 1),
            state: AtomicU8::new(RECORDING),
            skip: AtomicU64::new(0),
            start_frame: AtomicI64::new(0),
            end_frame: AtomicI64::new(i64::MIN),
            start_song_frame: AtomicI64::new(i64::MIN),
            play_frame: AtomicI64::new(i64::MIN),
            play_song_frame: AtomicI64::new(i64::MIN),
            captured: AtomicU64::new(0),
            dropped: AtomicU64::new(0),
            peaks: [AtomicU64::new(0), AtomicU64::new(0)],
            ended_early: AtomicBool::new(false),
        };
        let ramp: Vec<f32> = (0..frames).map(|frame| frame as f32 / frames as f32).collect();
        assert_eq!(shared.ring.push(&ramp, &ramp), frames);
        shared
    }

    #[test]
    fn a_failing_disk_costs_what_came_after_not_the_take() {
        // 20 000 frames arrive in blocks of 8192; the disk takes the first block and fails in the second.
        let shared = shared_with(20_000);
        let spec = WavSpec { sample_rate: 48_000, channels: 2, encoding: WavEncoding::Pcm24, dither: Default::default() };
        let sink = FullDisk { bytes: std::io::Cursor::new(Vec::new()), room: 44 + 8192 * 6 + 100 };
        let file = WavWriter::new(sink, spec, &[]).unwrap();
        let kept = std::sync::Mutex::new(Vec::new());
        let stop = AtomicBool::new(false);
        let (frames, problem) = write_take(file, &shared, &stop, u64::MAX, |out| {
            *kept.lock().unwrap() = out.bytes.into_inner();
            Ok(())
        });
        assert_eq!(frames, 8192, "the block that was written is in the file");
        assert!(problem.as_deref().is_some_and(|problem| problem.contains("No space left")), "{problem:?}");
        // The header declares those frames, not zero.
        let bytes = kept.into_inner().unwrap();
        let declared = u32::from_le_bytes(bytes[40..44].try_into().unwrap());
        assert_eq!(declared as usize, 8192 * 6);
        // The take ended on the source's side too, and says so while it still "records".
        assert!(shared.ended_early.load(Ordering::Acquire));
        assert_eq!(shared.state.load(Ordering::Acquire), STOPPING);
    }

    #[test]
    fn a_take_stops_cleanly_at_the_largest_size_its_file_can_have() {
        let path = std::env::temp_dir().join(format!("st-audio-take-limit-{}.wav", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let (recording, tap) = Recording::start_limited(&path, 48_000, 2, 0, 1_000).unwrap();
        let block: Vec<f32> = (0..256).map(|frame| frame as f32 / 512.0).collect();
        let deadline = Instant::now() + Duration::from_secs(5);
        let mut time = 0;
        while !recording.ended_early() && Instant::now() < deadline {
            tap.capture(time, &block, &block);
            time += 256;
            std::thread::sleep(Duration::from_millis(1));
        }
        assert!(recording.ended_early(), "the writer ends the take at the limit");
        // The source acknowledges at its next block, as after Stop.
        tap.capture(time, &block, &block);
        assert!(tap.is_finished());
        let finished = recording.finish(Duration::from_millis(100));
        assert_eq!(finished.frames, 1_000);
        assert!(finished.problem.as_deref().is_some_and(|problem| problem.contains("largest size")), "{:?}", finished.problem);
        let bytes = std::fs::read(&path).unwrap();
        assert_eq!(u32::from_le_bytes(bytes[40..44].try_into().unwrap()), 1_000 * 6, "the header declares exactly the frames written");
        assert_eq!(bytes.len(), 44 + 1_000 * 6);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn an_interrupted_file_is_declared_to_its_last_whole_frame() {
        let path = std::env::temp_dir().join(format!("st-audio-take-repair-{}.wav", std::process::id()));
        let spec = WavSpec { sample_rate: 48_000, channels: 2, encoding: WavEncoding::Pcm24, dither: Default::default() };
        let mut file = WavWriter::create(&path, spec, &[]).unwrap();
        file.write_planar(&[&[0.25f32; 100][..], &[0.25f32; 100][..]]).unwrap();
        // Never finalized, and the last frame is cut short: as after a crash or a full disk.
        drop(file);
        let whole = std::fs::read(&path).unwrap();
        assert_eq!(u32::from_le_bytes(whole[40..44].try_into().unwrap()), 0, "an unfinished file declares no audio");
        std::fs::write(&path, &whole[..whole.len() - 2]).unwrap();
        assert_eq!(st_samples::wav::repair_sizes(&path).unwrap(), 99);
        let repaired = std::fs::read(&path).unwrap();
        assert_eq!(u32::from_le_bytes(repaired[40..44].try_into().unwrap()), 99 * 6);
        assert_eq!(u32::from_le_bytes(repaired[4..8].try_into().unwrap()) as usize, repaired.len() - 8);
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn the_ring_carries_frames_in_order_and_refuses_what_does_not_fit() {
        let ring = AudioRing::new(8);
        assert_eq!(ring.push(&[1.0, 2.0, 3.0], &[-1.0, -2.0, -3.0]), 3);
        let (mut left, mut right) = ([0.0; 2], [0.0; 2]);
        assert_eq!((ring.pop(&mut left, &mut right), left, right), (2, [1.0, 2.0], [-1.0, -2.0]));
        // Seven fit (one is still waiting), across the wrap.
        let ramp: Vec<f32> = (10..20).map(|value| value as f32).collect();
        assert_eq!(ring.push(&ramp, &ramp), 7);
        assert_eq!(ring.available(), 8);
        let (mut left, mut right) = ([0.0; 16], [0.0; 16]);
        assert_eq!(ring.pop(&mut left, &mut right), 8);
        assert_eq!(left[..8], [3.0, 10.0, 11.0, 12.0, 13.0, 14.0, 15.0, 16.0]);
        assert_eq!(right[0], -3.0);
        ring.push(&[1.0], &[1.0]);
        ring.clear();
        assert_eq!(ring.available(), 0);
        // Skipping drops the oldest frames, and no more than there are.
        ring.push(&[1.0, 2.0, 3.0], &[1.0, 2.0, 3.0]);
        ring.skip(2);
        assert_eq!((ring.pop(&mut left, &mut right), left[0]), (1, 3.0));
        ring.skip(5);
        assert_eq!(ring.available(), 0);
    }

    #[test]
    fn a_take_holds_exactly_the_frames_between_start_and_stop_of_its_source() {
        let path = std::env::temp_dir().join(format!("st-audio-take-{}.wav", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let (recording, tap) = Recording::start(&path, 48_000, 2, 100).unwrap();
        // The source delivers blocks of 256 frames from its frame 1 000 on: a ramp by frame.
        let block = |start: u64| -> (Vec<f32>, Vec<f32>) { ((start..start + 256).map(|frame| frame as f32 / 100_000.0).collect(), (start..start + 256).map(|frame| -(frame as f32) / 100_000.0).collect()) };
        let source = std::thread::spawn({
            let tap = tap.clone();
            move || {
                let mut time = 1_000u64;
                while !tap.is_finished() {
                    let (left, right) = block(time);
                    tap.capture(time, &left, &right);
                    time += 256;
                    std::thread::sleep(Duration::from_micros(300));
                }
            }
        });
        // The writer runs on its own thread: on a busy machine the first frames can take a while.
        let waited = std::time::Instant::now();
        while recording.duration() <= 0.0 && waited.elapsed() < Duration::from_secs(10) {
            std::thread::sleep(Duration::from_millis(10));
        }
        std::thread::sleep(Duration::from_millis(60));
        assert!(recording.duration() > 0.0);
        let (left, right) = recording.take_peaks();
        assert!(left > 0.0 && right > 0.0);
        let finished = recording.finish(Duration::from_secs(2));
        source.join().unwrap();
        assert_eq!((finished.problem.clone(), finished.dropped, finished.channels, finished.sample_rate), (None, 0, 2, 48_000));
        // The first 100 frames were skipped: the file starts at source frame 1 100.
        let (start, end) = (finished.start_frame.unwrap(), finished.end_frame.unwrap());
        assert_eq!((start, finished.frames as i64), (1_100, end - start));
        let file = crate::samples::read_wav(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(file.frames() as u64, finished.frames);
        for (index, (left, right)) in file.left.iter().zip(&file.right).enumerate() {
            let expected = (1_100 + index) as f32 / 100_000.0;
            assert!((left - expected).abs() < 1e-6 && (right + expected).abs() < 1e-6, "frame {index}");
        }
        assert_eq!((finished.song_start_frame, finished.playback), (None, None), "the transport never played");
        // A take whose source never ran is an empty file, without waiting.
        let empty = std::env::temp_dir().join(format!("st-audio-take-empty-{}.wav", std::process::id()));
        let _ = std::fs::remove_file(&empty);
        let (recording, _tap) = Recording::start(&empty, 44_100, 1, 0).unwrap();
        let began = Instant::now();
        let finished = recording.finish(Duration::from_secs(2));
        assert!(began.elapsed() < Duration::from_secs(1));
        assert_eq!((finished.frames, finished.start_frame, finished.problem), (0, None, None));
        assert!(Recording::start(&empty, 44_100, 1, 0).is_err(), "an existing file is never overwritten");
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(&empty);
    }
}
