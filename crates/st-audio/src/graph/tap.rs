//! A tap on a strip for a recording that must line up with the song: what the strip carries
//! after its inserts and before its fader, block by block, with each block's place in graph
//! time and in the song.
//!
//! ```text
//!  render thread (Plan::process, at the strip's fader)        the thread that records
//!  --------------------------------------------------        ------------------------
//!  StripTap::capture(block, signal)   ~~ two rings ~~>        StripTap::pop(left, right)
//! ```
//!
//! The render side copies the block's frames into a preallocated ring and its [`TapBlock`]
//! into a second one, and does nothing else: no allocation, no lock, no I/O. A silent block
//! sends its header only. When the reader falls behind and a ring is full, the block is
//! counted as dropped instead of waited for; the reader sees the hole in the blocks' times.
//!
//! [`TapBlock::arrival`] is how many frames the strip's signal lags the engine at the tap (the
//! delay compensation of the plan that rendered the block), and [`TapBlock::song_frame`] is
//! the song position of the engine's frame at the block's start. Together they say where in
//! the song every captured frame belongs, which is what Freeze by recording needs
//! ([`crate::freeze_recording`]).
//!
//! # Probes
//!
//! A [`ProbeBank`] is a fixed set of taps every plan of a compiler carries, for measuring
//! strips of the live mixer after their faders ([`crate::analysis`]). Arming one compiles
//! nothing: the control thread writes the strip's number into a free slot, and the render
//! thread, which reads one atomic per block while no probe is armed, copies that strip's
//! post-fader block into the slot's tap from its next block on.

use crate::recording::AudioRing;
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tracker_engine::engine::util::Ring;

/// [`TapBlock::song_frame`] of a block the transport did not play.
pub const NOT_PLAYING: i64 = i64::MIN;

/// One captured block.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct TapBlock {
    /// Graph time of the block's first frame.
    pub time: u64,
    pub frames: u32,
    /// Frames the strip's signal lags the engine at the tap.
    pub arrival: u32,
    /// The song frame the engine rendered at `time`, or [`NOT_PLAYING`].
    pub song_frame: i64,
    /// The strip carried nothing: no audio was queued for this block.
    pub silent: bool,
}

/// The tap. One render thread captures, one other thread pops.
pub struct StripTap {
    audio: AudioRing,
    blocks: Ring<TapBlock>,
    dropped: AtomicU64,
}

impl StripTap {
    /// A tap that holds `frames` frames while its reader is away.
    pub fn new(frames: usize) -> StripTap {
        // Blocks are at least 16 frames in practice; one header per 16 frames is plenty.
        StripTap { audio: AudioRing::new(frames.max(8192)), blocks: Ring::new(frames.max(8192) / 16 + 64), dropped: AtomicU64::new(0) }
    }

    /// Render thread: one block of the strip; `signal` is `None` for silence. Real-time safe.
    pub(crate) fn capture(&self, mut block: TapBlock, signal: Option<(&[f32], &[f32])>) {
        let frames = block.frames as usize;
        block.silent = signal.is_none();
        let room = self.blocks.available() > 0 && signal.is_none_or(|_| self.audio.capacity() - self.audio.available() >= frames);
        if !room {
            self.dropped.fetch_add(frames as u64, Ordering::Relaxed);
            return;
        }
        if let Some((left, right)) = signal {
            self.audio.push(&left[..frames], &right[..frames]);
        }
        // The header follows its audio, so a header the reader sees has all its frames.
        self.blocks.push(&block);
    }

    /// Reader: the next block, its audio appended to `left` and `right` (zeros for a silent
    /// block). `None` when nothing waits.
    pub fn pop(&self, left: &mut Vec<f32>, right: &mut Vec<f32>) -> Option<TapBlock> {
        let block = self.blocks.pop()?;
        let (frames, start) = (block.frames as usize, left.len());
        left.resize(start + frames, 0.0);
        right.resize(start + frames, 0.0);
        if !block.silent {
            self.audio.pop(&mut left[start..], &mut right[start..]);
        }
        Some(block)
    }

    /// Reader: forgets everything that waits.
    pub fn clear(&self) {
        while self.blocks.pop().is_some() {}
        self.audio.clear();
    }

    /// Frames lost because the reader fell behind.
    pub fn dropped(&self) -> u64 {
        self.dropped.load(Ordering::Relaxed)
    }
}

/// Probes that can run at once.
pub const PROBE_SLOTS: usize = 8;

/// The number a strip is probed by: a hash of its id (`track:<id>`, `bus:<id>`, `master`),
/// never 0.
pub fn strip_number(id: &str) -> u64 {
    // FNV-1a.
    id.bytes().fold(0xcbf2_9ce4_8422_2325u64, |hash, byte| (hash ^ byte as u64).wrapping_mul(0x0100_0000_01b3)).max(1)
}

#[derive(Default)]
struct ProbeSlot {
    /// The strip the slot listens to, or 0.
    strip: AtomicU64,
    /// Made by the control thread the first time the slot is used, and kept.
    tap: OnceLock<StripTap>,
}

/// Post-fader taps that are armed and released while the plans stay as they are. See the
/// module documentation.
#[derive(Default)]
pub struct ProbeBank {
    armed: AtomicU32,
    slots: [ProbeSlot; PROBE_SLOTS],
    /// Held by a control thread while it looks for free slots.
    claims: Mutex<()>,
}

impl ProbeBank {
    /// Render thread: whether any probe is armed.
    #[inline]
    pub(crate) fn armed(&self) -> bool {
        self.armed.load(Ordering::Relaxed) != 0
    }

    /// Render thread: one post-fader block of strip `strip`, for the probes that listen to it.
    /// Real-time safe.
    pub(crate) fn capture(&self, strip: u64, block: TapBlock, signal: Option<(&[f32], &[f32])>) {
        for slot in &self.slots {
            if slot.strip.load(Ordering::Acquire) == strip {
                if let Some(tap) = slot.tap.get() {
                    tap.capture(block, signal);
                }
            }
        }
    }

    /// Control thread: one probe per strip number, each holding `frames` frames while its
    /// reader is away. All of them or none.
    pub fn arm(self: &Arc<Self>, strips: &[u64], frames: usize) -> Result<Vec<Probe>, String> {
        let _claims = self.claims.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        let free: Vec<usize> = (0..PROBE_SLOTS).filter(|slot| self.slots[*slot].strip.load(Ordering::Acquire) == 0).collect();
        if free.len() < strips.len() {
            return Err(format!("At most {PROBE_SLOTS} channels can be measured at once, and {} are being measured now.", PROBE_SLOTS - free.len()));
        }
        Ok(strips
            .iter()
            .zip(free)
            .map(|(strip, index)| {
                let slot = &self.slots[index];
                let tap = slot.tap.get_or_init(|| StripTap::new(frames));
                tap.clear();
                let dropped = tap.dropped();
                self.armed.fetch_add(1, Ordering::AcqRel);
                slot.strip.store(*strip, Ordering::Release);
                Probe { bank: self.clone(), slot: index, dropped }
            })
            .collect())
    }
}

/// An armed slot of a [`ProbeBank`]: the reader's side. Dropping it releases the slot.
pub struct Probe {
    bank: Arc<ProbeBank>,
    slot: usize,
    dropped: u64,
}

impl Probe {
    fn tap(&self) -> &StripTap {
        self.bank.slots[self.slot].tap.get().expect("an armed slot has its tap")
    }

    /// The next block, as [`StripTap::pop`] gives it.
    pub fn pop(&self, left: &mut Vec<f32>, right: &mut Vec<f32>) -> Option<TapBlock> {
        self.tap().pop(left, right)
    }

    /// Frames lost since the probe was armed because its reader fell behind.
    pub fn dropped(&self) -> u64 {
        self.tap().dropped() - self.dropped
    }
}

impl Drop for Probe {
    fn drop(&mut self) {
        self.bank.slots[self.slot].strip.store(0, Ordering::Release);
        self.bank.armed.fetch_sub(1, Ordering::AcqRel);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_probe_hears_its_strip_while_it_is_armed_and_frees_its_slot_when_dropped() {
        let bank = Arc::new(ProbeBank::default());
        let ramp: Vec<f32> = (0..64).map(|frame| frame as f32).collect();
        let block = |time: u64| TapBlock { time, frames: 64, arrival: 3, song_frame: NOT_PLAYING, silent: false };
        let (bass, lead) = (strip_number("track:bass"), strip_number("track:lead"));
        assert!(!bank.armed());
        bank.capture(bass, block(0), Some((&ramp, &ramp)));
        let probes = bank.arm(&[bass, strip_number("master")], 8192).unwrap();
        assert!(bank.armed());
        bank.capture(bass, block(64), Some((&ramp, &ramp)));
        bank.capture(lead, block(64), Some((&ramp, &ramp)));
        bank.capture(strip_number("master"), block(64), None);
        let (mut left, mut right) = (Vec::new(), Vec::new());
        assert_eq!(probes[0].pop(&mut left, &mut right).map(|block| block.time), Some(64), "nothing from before the probe was armed, nothing of another strip");
        assert_eq!((left.len(), right[63]), (64, 63.0));
        assert_eq!(probes[0].pop(&mut left, &mut right), None);
        assert_eq!(probes[1].pop(&mut left, &mut right).map(|block| block.silent), Some(true));
        assert!(bank.arm(&[lead; PROBE_SLOTS - 1], 8192).is_err(), "all the probes asked for, or none");
        drop(probes);
        assert!(!bank.armed());
        bank.capture(bass, block(128), Some((&ramp, &ramp)));
        let again = bank.arm(&[lead; PROBE_SLOTS], 8192).unwrap();
        assert!(again.iter().all(|probe| probe.pop(&mut left, &mut right).is_none() && probe.dropped() == 0), "a slot starts empty");
    }

    #[test]
    fn blocks_arrive_in_order_with_their_audio_and_a_full_tap_counts_what_it_drops() {
        let tap = StripTap::new(8192);
        let ramp: Vec<f32> = (0..512).map(|frame| frame as f32).collect();
        let block = |time: u64, frames: u32| TapBlock { time, frames, arrival: 7, song_frame: time as i64 - 100, silent: false };
        tap.capture(block(0, 512), Some((&ramp, &ramp)));
        tap.capture(block(512, 256), None);
        tap.capture(block(768, 100), Some((&ramp[100..], &ramp[200..])));
        let (mut left, mut right) = (Vec::new(), Vec::new());
        assert_eq!(tap.pop(&mut left, &mut right), Some(block(0, 512)));
        assert_eq!((left.len(), left[511], right[1]), (512, 511.0, 1.0));
        assert_eq!(tap.pop(&mut left, &mut right), Some(TapBlock { silent: true, ..block(512, 256) }));
        assert_eq!((left.len(), left[600]), (768, 0.0), "a silent block is zeros");
        assert_eq!(tap.pop(&mut left, &mut right).map(|block| block.time), Some(768));
        assert_eq!((left.len(), left[768], right[768], left[867]), (868, 100.0, 200.0, 199.0));
        assert_eq!(tap.pop(&mut left, &mut right), None);
        // Seventeen blocks of 512 do not fit 8192 frames: the last one is dropped whole.
        for index in 0..17 {
            tap.capture(block(index * 512, 512), Some((&ramp, &ramp)));
        }
        assert_eq!(tap.dropped(), 512);
        tap.clear();
        assert_eq!(tap.pop(&mut left, &mut right), None);
        tap.capture(block(0, 512), Some((&ramp, &ramp)));
        assert_eq!(tap.pop(&mut left, &mut right).map(|block| block.frames), Some(512), "the tap takes blocks again once there is room");
    }
}
