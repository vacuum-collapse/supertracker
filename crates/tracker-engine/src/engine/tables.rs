//! Per-channel render tables: `TrackState`, `RatchetState`, `LaneEventState`, `PluginRowLock`,
//! and `ChannelTables` with the per-bus block buffers.
//!
//! Everything here is allocated on the control thread (at commit or engine creation) and then
//! used by the render thread, which never allocates or frees it.

use super::abi::*;
use super::project::PluginStepFX;
use super::util::FloatBlock;
use std::cell::UnsafeCell;

pub const MAX_BLOCK: usize = 4096;
/// `ST_TARGET_LAST_INSTRUMENT - ST_TARGET_ATTACK + 1`
pub const INSTRUMENT_TARGETS: usize = (ST_TARGET_LAST_INSTRUMENT - ST_TARGET_ATTACK + 1) as usize;

/// Per-bus block buffers are written one sample at a time across every touched bus. A
/// power-of-two stride (4096 floats = 16 KB) would put all buses' current sample in the same L1
/// cache set and thrash it; the padding staggers them across sets.
pub const BUS_STRIDE: usize = MAX_BLOCK + 48;

/// Sticky ratchet: the held note plus its resolved playback values (direction, offset, slice,
/// glide, arpeggio), so repeats on later rows replay it exactly.
#[derive(Clone, Copy)]
pub struct RatchetState {
    pub known: bool,
    pub handled: bool,
    pub rate: i32,
    pub instrument: i32,
    pub count: i32,
    pub reverse: i32,
    pub arp: i32,
    pub slice: i32,
    pub offset: f32,
    pub glide: f32,
    pub step: STStep,
    pub chord: [i32; ST_MAX_CHORD],
}

impl Default for RatchetState {
    fn default() -> Self {
        RatchetState {
            known: false,
            handled: false,
            rate: 1,
            instrument: 0,
            count: 1,
            reverse: -1,
            arp: 0,
            slice: -1,
            offset: 0.0,
            glide: 0.0,
            step: STStep::default(),
            chord: [0; ST_MAX_CHORD],
        }
    }
}

/// Effective mixer and instrument-automation values of one channel.
#[derive(Clone, Copy)]
pub struct TrackState {
    pub volume: f32,
    pub pan: f32,
    pub cutoff: f32,
    pub resonance: f32,
    pub delay: f32,
    pub reverb: f32,
    pub pitch: f32,
    /// Automated instrument targets (index: target - ST_TARGET_ATTACK); NaN = not automated.
    pub instrument: [f32; INSTRUMENT_TARGETS],
    /// The targets a step effect holds (bit = target; [`HELD_TRIM`] = the Volume factor). The
    /// lanes of these targets wait. Cleared every row by the rules of older projects.
    pub row_locks: u64,
    /// Which of them each effect column (FX 1, FX 2) set last: a new effect in a column on a
    /// step without a note ends what that column held.
    pub held: [u64; 2],
    /// The bits of `row_locks` set by the step effects of 0.2.4 (filter type, finetune, drive,
    /// bit depth, slides, LFO rates): they hold until the next note in every song, also in one
    /// that keeps the rules of older projects.
    pub held_new: u64,
    /// The filter type a filter-type step effect holds (`ST_FILTER_*`); -1: the instrument's.
    pub filter_type: i32,
    /// Cents added to the pitch by the Finetune step effect.
    pub fine: f32,
    /// Semitones per row the pitch slides by (the Slide step effects), and what it came to.
    pub slide_rate: f32,
    pub slide: f32,
    pub instrument_mask: u64,
    /// The Volume step effect's factor under the volume (fader or lane), 0..2; 1 = none. Held
    /// until the next Volume step effect or a reset point (play, seek, pattern transitions);
    /// project adoption keeps it.
    pub fx_volume: f32,
}

impl Default for TrackState {
    fn default() -> Self {
        TrackState {
            volume: 0.8,
            pan: 0.0,
            cutoff: -1.0,
            resonance: -1.0,
            delay: 0.0,
            reverb: 0.0,
            pitch: 0.0,
            instrument: [f32::NAN; INSTRUMENT_TARGETS],
            row_locks: 0,
            held: [0; 2],
            held_new: 0,
            filter_type: -1,
            fine: 0.0,
            slide_rate: 0.0,
            slide: 0.0,
            instrument_mask: 0,
            fx_volume: 1.0,
        }
    }
}

#[derive(Clone, Copy, Default)]
pub struct LaneEventState {
    pub value: f64,
    pub known: bool,
    pub delivered: bool,
    pub retry_frame: u64,
}

/// The bit of the Volume step effect's factor in [`TrackState::held`].
pub const HELD_TRIM: u64 = 1 << 62;
/// The bits of the values that are no automation targets: the filter type, the finetune and
/// the slide a step effect holds.
pub const HELD_FILTER_TYPE: u64 = 1 << 48;
pub const HELD_FINE: u64 = 1 << 49;
pub const HELD_SLIDE: u64 = 1 << 50;

#[derive(Clone, Copy, Default)]
pub struct PluginRowLock {
    pub fx: PluginStepFX,
    pub track: i32,
    /// The effect column that set it (0 or 1).
    pub column: i32,
    pub delivery: LaneEventState,
}

/// The render-owned contents of `ChannelTables`.
pub struct TablesState {
    pub track_count: i32,
    /// The return bus (`return_bus(track_count)`).
    pub base: i32,
    pub channels: i32,
    pub buses: i32,
    pub track_state: Vec<TrackState>,
    pub pitch_bend: Vec<f32>,
    pub mod_wheel: Vec<f32>,
    pub lane_ratchets: Vec<RatchetState>,
    pub plugin_row_locks: Vec<PluginRowLock>,
    /// Some track slides its pitch (a Slide step effect holds): looked at every frame.
    pub sliding: bool,
    pub bus_l: FloatBlock,
    pub bus_r: FloatBlock,
    pub bus_touched: Vec<u8>,
}

impl TablesState {
    /// One bus's block buffers (left, right), `MAX_BLOCK` frames each.
    #[inline(always)]
    pub fn bus_pair(&mut self, bus: usize) -> (&mut [f32], &mut [f32]) {
        let start = bus * BUS_STRIDE;
        let l = self.bus_l.as_mut_slice().get_mut(start..start + MAX_BLOCK).unwrap_or(&mut []);
        let r = self.bus_r.as_mut_slice().get_mut(start..start + MAX_BLOCK).unwrap_or(&mut []);
        (l, r)
    }
    #[inline(always)]
    pub fn bus_left(&self, bus: usize) -> &[f32] {
        let start = bus * BUS_STRIDE;
        self.bus_l.as_slice().get(start..start + MAX_BLOCK).unwrap_or(&[])
    }
    #[inline(always)]
    pub fn bus_right(&self, bus: usize) -> &[f32] {
        let start = bus * BUS_STRIDE;
        self.bus_r.as_slice().get(start..start + MAX_BLOCK).unwrap_or(&[])
    }
}

/// Every per-channel table the render thread uses, sized for one published project. Built
/// (allocated) on the control thread at commit, reused while the shape is the same, and migrated
/// by the render thread when a project with a new shape is swapped in. The render thread never
/// allocates or frees these.
pub struct ChannelTables {
    pub track_count: i32,
    pub channels: i32,
    state: UnsafeCell<TablesState>,
}

// SAFETY: after construction the control thread reads only the immutable shape fields
// (`track_count`, `channels`) and clones/drops the `Arc`; `state` is accessed by the render
// thread alone (see `state_ptr`).
unsafe impl Send for ChannelTables {}
unsafe impl Sync for ChannelTables {}

impl ChannelTables {
    /// Control thread. `None` when memory is exhausted.
    pub fn new(tracks: i32) -> Option<ChannelTables> {
        let base = return_bus(tracks);
        let channels = channel_count(tracks);
        let buses = output_bus_count(tracks);
        let channel_count = channels as usize;
        let bus_count = buses as usize;
        Some(ChannelTables {
            track_count: tracks,
            channels,
            state: UnsafeCell::new(TablesState {
                track_count: tracks,
                base,
                channels,
                buses,
                track_state: vec![TrackState::default(); channel_count],
                pitch_bend: vec![0.0; channel_count],
                mod_wheel: vec![0.0; channel_count],
                lane_ratchets: vec![RatchetState::default(); tracks as usize],
                plugin_row_locks: vec![PluginRowLock::default(); tracks as usize * 2],
                sliding: false,
                bus_l: FloatBlock::new(bus_count * BUS_STRIDE)?,
                bus_r: FloatBlock::new(bus_count * BUS_STRIDE)?,
                bus_touched: vec![0; bus_count],
            }),
        })
    }

    #[inline]
    pub fn same_shape(&self, tracks: i32) -> bool {
        tracks == self.track_count
    }

    /// Pointer to the render-owned contents. Dereferenced only by the render thread (or by an
    /// exclusive stopped-graph operation standing in for it), one reference at a time.
    #[inline(always)]
    pub fn state_ptr(&self) -> *mut TablesState {
        self.state.get()
    }
}
