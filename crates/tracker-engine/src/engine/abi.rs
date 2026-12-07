//! The plain data and constants of the engine API: tracks, instruments, steps, events, status,
//! and the bus arithmetic.
//!
//! The names carry the `ST` prefix: the mixer crate imports this module wholesale.

pub const ST_MIN_RETURN_BUS: i32 = 16;
pub const ST_TRACK_SANITY_LIMIT: i32 = 1024;
pub const ST_INSTRUMENT_SANITY_LIMIT: i32 = 1024;
pub const ST_MAX_NOTE_COLUMNS: i32 = 8;
pub const ST_MAX_PATTERNS: i32 = 256;
pub const ST_MAX_ROWS: i32 = 256;
pub const ST_MAX_CHORD: usize = 8;
pub const ST_MAX_HOST_DESTINATIONS: i32 = 2048;

pub const ST_INSTRUMENT_SAMPLE: i32 = 1;
pub const ST_INSTRUMENT_AU: i32 = 2;
pub const ST_INSTRUMENT_MIDI: i32 = 3;

pub const ST_WAVETABLE_DEFAULT_FRAME: i32 = 2048;
pub const ST_WAVETABLE_MIN_FRAME: i32 = 16;
pub const ST_WAVETABLE_MAX_FRAME: i32 = 8192;

pub const ST_MODE_ONESHOT: i32 = 0;
pub const ST_MODE_FORWARD: i32 = 1;
pub const ST_MODE_REVERSE: i32 = 2;
pub const ST_MODE_PINGPONG: i32 = 3;
pub const ST_MODE_SLICE: i32 = 4;
pub const ST_MODE_WAVETABLE: i32 = 5;
pub const ST_MODE_GRANULAR: i32 = 6;

pub const ST_FILTER_LOWPASS: i32 = 0;
pub const ST_FILTER_HIGHPASS: i32 = 1;
pub const ST_FILTER_BANDPASS: i32 = 2;

pub const ST_MOD_CUTOFF: i32 = 0;
pub const ST_MOD_PITCH: i32 = 1;
pub const ST_MOD_VOLUME: i32 = 2;
pub const ST_MOD_PAN: i32 = 3;
pub const ST_MOD_POSITION: i32 = 4;
pub const ST_MOD_GRAIN_SIZE: i32 = 5;

pub const ST_LFO_SINE: i32 = 0;
pub const ST_LFO_TRIANGLE: i32 = 1;
pub const ST_LFO_SAW: i32 = 2;
pub const ST_LFO_SQUARE: i32 = 3;
pub const ST_LFO_RANDOM: i32 = 4;

pub const ST_TARGET_VOLUME: i32 = 0;
pub const ST_TARGET_PAN: i32 = 1;
pub const ST_TARGET_CUTOFF: i32 = 2;
pub const ST_TARGET_RESONANCE: i32 = 3;
pub const ST_TARGET_DELAY: i32 = 4;
pub const ST_TARGET_REVERB: i32 = 5;
pub const ST_TARGET_PITCH: i32 = 6;
// 7 is not a target.
pub const ST_TARGET_ATTACK: i32 = 8;
pub const ST_TARGET_DECAY: i32 = 9;
pub const ST_TARGET_SUSTAIN: i32 = 10;
pub const ST_TARGET_RELEASE: i32 = 11;
pub const ST_TARGET_DRIVE: i32 = 12;
pub const ST_TARGET_BIT_DEPTH: i32 = 13;
pub const ST_TARGET_LFO_RATE: i32 = 14;
pub const ST_TARGET_LFO_DEPTH: i32 = 15;
pub const ST_TARGET_START: i32 = 16;
pub const ST_TARGET_END: i32 = 17;
pub const ST_TARGET_LOOP_START: i32 = 18;
pub const ST_TARGET_LOOP_END: i32 = 19;
pub const ST_TARGET_GRAIN_SIZE: i32 = 20;
pub const ST_TARGET_GRAIN_POSITION: i32 = 21;
pub const ST_TARGET_SLICE_COUNT: i32 = 22;
pub const ST_TARGET_INSTRUMENT_VOLUME: i32 = 23;
pub const ST_TARGET_INSTRUMENT_PAN: i32 = 24;
pub const ST_TARGET_TUNE: i32 = 25;
pub const ST_TARGET_FILTER_ATTACK: i32 = 26;
pub const ST_TARGET_FILTER_DECAY: i32 = 27;
pub const ST_TARGET_FILTER_SUSTAIN: i32 = 28;
pub const ST_TARGET_FILTER_RELEASE: i32 = 29;
pub const ST_TARGET_FILTER_ENV_AMOUNT: i32 = 30;
pub const ST_TARGET_LFO2_RATE: i32 = 31;
pub const ST_TARGET_LFO2_DEPTH: i32 = 32;
pub const ST_TARGET_LFO_BEATS: i32 = 33;
pub const ST_TARGET_LFO2_BEATS: i32 = 34;
pub const ST_TARGET_WAVETABLE_POSITION: i32 = 35;
pub const ST_TARGET_GRAIN_DENSITY: i32 = 36;
pub const ST_TARGET_GRAIN_SPRAY: i32 = 37;
pub const ST_TARGET_GRAIN_PITCH_SPREAD: i32 = 38;
pub const ST_TARGET_GRAIN_SCAN: i32 = 39;
pub const ST_TARGET_GRAIN_REVERSE: i32 = 40;
pub const ST_TARGET_GRAIN_STEREO: i32 = 41;
pub const ST_TARGET_LAST_INSTRUMENT: i32 = ST_TARGET_GRAIN_STEREO;
/// Event target only (never a lane): the factor of the Volume step effect, which scales the
/// track's level under its fader (or volume lane). 1 when no step effect is in force.
pub const ST_TARGET_VOLUME_TRIM: i32 = 100;

pub const ST_FX_NONE: i32 = 0;
pub const ST_FX_VOLUME: i32 = 1;
pub const ST_FX_PAN: i32 = 2;
pub const ST_FX_PITCH: i32 = 3;
pub const ST_FX_CUTOFF: i32 = 4;
pub const ST_FX_RESONANCE: i32 = 5;
pub const ST_FX_DELAY: i32 = 6;
pub const ST_FX_REVERB: i32 = 7;
pub const ST_FX_PROBABILITY: i32 = 8;
pub const ST_FX_RATCHET: i32 = 9;
pub const ST_FX_REVERSE: i32 = 10;
pub const ST_FX_OFFSET: i32 = 11;
pub const ST_FX_GLIDE: i32 = 12;
pub const ST_FX_MICROTIMING: i32 = 13;
pub const ST_FX_ARPEGGIO: i32 = 14;
pub const ST_FX_SLICE: i32 = 15;
pub const ST_FX_POSITION: i32 = 16;
/// The filter as a low-pass at this cutoff (Hz), whatever the instrument's filter type is.
pub const ST_FX_LOWPASS: i32 = 17;
/// The filter as a high-pass at this cutoff (Hz).
pub const ST_FX_HIGHPASS: i32 = 18;
/// The filter as a band-pass at this cutoff (Hz).
pub const ST_FX_BANDPASS: i32 = 19;
/// Fine tuning in cents, added to the pitch.
pub const ST_FX_FINETUNE: i32 = 20;
/// Drive, 0..1, in place of the instrument's.
pub const ST_FX_DRIVE: i32 = 21;
/// Bit depth, 2..16 bits, in place of the instrument's.
pub const ST_FX_BIT_DEPTH: i32 = 22;
/// The pitch rises by this many semitones per row while the effect holds (negative: it falls).
pub const ST_FX_SLIDE_UP: i32 = 23;
/// The pitch falls by this many semitones per row while the effect holds.
pub const ST_FX_SLIDE_DOWN: i32 = 24;
/// The notes that sound on the track fade to silence over this many rows, then end.
pub const ST_FX_FADE: i32 = 25;
/// The note starts at the pitch of the note before it on the track and reaches its own after
/// this many rows (a straight line in semitones).
pub const ST_FX_PORTAMENTO: i32 = 26;
/// The rate of LFO 1 in Hz, in place of the instrument's (also for a tempo-synced LFO).
pub const ST_FX_LFO_RATE: i32 = 27;
/// The rate of LFO 2 in Hz.
pub const ST_FX_LFO2_RATE: i32 = 28;

pub const ST_EVENT_NOTE_ON: i32 = 1;
pub const ST_EVENT_NOTE_OFF: i32 = 2;
pub const ST_EVENT_PARAMETER: i32 = 3;
pub const ST_EVENT_ALL_NOTES_OFF: i32 = 4;
pub const ST_EVENT_HOST_PARAMETER: i32 = 5;
pub const ST_EVENT_MIDI: i32 = 6;

pub const ST_GRANULAR_MAX_GRAINS: usize = 8;
pub const ST_GRANULAR_DEFAULT_DENSITY: i32 = 2;
pub const ST_GRAIN_LOOP_CLOUD: i32 = 0;
pub const ST_GRAIN_LOOP_FORWARD: i32 = 1;
pub const ST_GRAIN_LOOP_BACKWARD: i32 = 2;
pub const ST_GRAIN_LOOP_PINGPONG: i32 = 3;
pub const ST_GRAIN_SHAPE_SQUARE: i32 = 0;
pub const ST_GRAIN_SHAPE_TRIANGLE: i32 = 1;
pub const ST_GRAIN_SHAPE_SINE: i32 = 2;
/// Longest grain in seconds: of the cloud, and of a looped grain.
pub const ST_GRAIN_SIZE_MAX: f32 = 0.5;
pub const ST_GRAIN_LOOP_SIZE_MAX: f32 = 1.0;

/// Longest grain in seconds of an instrument with this `grain_loop`.
#[inline]
pub const fn grain_size_max(grain_loop: i32) -> f32 {
    if grain_loop != ST_GRAIN_LOOP_CLOUD {
        ST_GRAIN_LOOP_SIZE_MAX
    } else {
        ST_GRAIN_SIZE_MAX
    }
}

pub const ST_INPUT_NOTE_ON: i32 = 1;
pub const ST_INPUT_NOTE_OFF: i32 = 2;
pub const ST_INPUT_ACK_CAPACITY: usize = 4096;
pub const ST_INPUT_ACK_APPLIED: i32 = 1;
pub const ST_INPUT_ACK_DISCONTINUITY: i32 = 2;
/// Bits of `STInputAck::flags`: the transport was playing / armed for recording at the edge.
pub const ST_INPUT_CLOCK_PLAYING: i32 = 1;
pub const ST_INPUT_CLOCK_RECORDING: i32 = 4;

pub const ST_VOICE_POSITION_CAPACITY: usize = 64;
pub const ST_VOICE_POSITION_RELEASING: i32 = 1;
pub const ST_VOICE_POSITION_PREVIEW: i32 = 2;
pub const ST_VOICE_POSITION_ZONE: i32 = 4;
pub const ST_VOICE_POSITION_SEQUENCED: i32 = 8;

/// The bus of the stereo return (the metronome and count-in clicks): it follows the track buses and is
/// never below [`ST_MIN_RETURN_BUS`].
#[inline]
pub const fn return_bus(track_count: i32) -> i32 {
    if track_count > ST_MIN_RETURN_BUS {
        track_count
    } else {
        ST_MIN_RETURN_BUS
    }
}

/// Logical channels of a project with `track_count` tracks: every channel below the return bus
/// can sound (tracks, and the unused channels up to the minimum return bus).
#[inline]
pub const fn channel_count(track_count: i32) -> i32 {
    return_bus(track_count)
}

/// Output buses of a project with `track_count` tracks: the channels and the return bus.
#[inline]
pub const fn output_bus_count(track_count: i32) -> i32 {
    return_bus(track_count) + 1
}

/// A track: its instrument and its mixer values. The host mixes; the engine reports volume, pan
/// and the two sends (with what lanes and step effects make of them) as `ST_EVENT_PARAMETER`
/// events and applies none of them. Mute and solo gate the notes of hardware MIDI instruments.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct STTrack {
    pub volume: f32,
    pub pan: f32,
    pub delay_send: f32,
    pub reverb_send: f32,
    pub mute: i32,
    pub solo: i32,
    pub instrument: i32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct STInstrument {
    pub type_: i32,
    pub mode: i32,
    pub root_note: i32,
    pub filter_type: i32,
    pub slice_count: i32,
    pub bit_depth: i32,
    pub volume: f32,
    pub pan: f32,
    pub tune: f32,
    pub start: f32,
    pub end: f32,
    pub loop_start: f32,
    pub loop_end: f32,
    pub attack: f32,
    pub decay: f32,
    pub sustain: f32,
    pub release: f32,
    pub cutoff: f32,
    pub resonance: f32,
    pub drive: f32,
    pub lfo_rate: f32,
    pub lfo_depth: f32,
    pub grain_size: f32,
    pub grain_position: f32,
    /// 0 poly, 1 mono, 2 legato.
    pub voice_mode: i32,
    pub filter_attack: f32,
    pub filter_decay: f32,
    pub filter_sustain: f32,
    pub filter_release: f32,
    pub filter_env_amount: f32,
    pub lfo_target: i32,
    pub lfo_shape: i32,
    pub lfo2_target: i32,
    pub lfo2_shape: i32,
    pub lfo2_rate: f32,
    pub lfo2_depth: f32,
    pub lfo_sync: i32,
    pub lfo2_sync: i32,
    pub lfo_beats: f32,
    pub lfo2_beats: f32,
    pub wavetable_position: f32,
    pub wavetable_frame_size: i32,
    pub grain_density: i32,
    pub grain_spray: f32,
    pub grain_pitch_spread: f32,
    pub grain_scan: f32,
    pub grain_reverse: f32,
    pub grain_stereo: f32,
    /// Granular: 0 the grain cloud; 1 forward, 2 backward, 3 ping-pong: one looped grain of
    /// `grain_size` seconds around `grain_position` in the whole sample, read at the note's
    /// pitch. It uses none of the cloud parameters.
    pub grain_loop: i32,
    /// Window of the looped grain: 0 square (none), 1 triangle, 2 half sine.
    pub grain_shape: i32,
    /// LFO 1 / LFO 2 free-running (1): a new voice takes its phase from a clock that does not
    /// depend on when it started (the song position while playing, the engine's frame counter
    /// while stopped) instead of restarting at phase 0. 0 restarts at every note.
    pub lfo_free_run: i32,
    pub lfo2_free_run: i32,
}

impl STInstrument {
    /// Every field zero.
    pub const ZERO: STInstrument = STInstrument {
        type_: 0,
        mode: 0,
        root_note: 0,
        filter_type: 0,
        slice_count: 0,
        bit_depth: 0,
        volume: 0.0,
        pan: 0.0,
        tune: 0.0,
        start: 0.0,
        end: 0.0,
        loop_start: 0.0,
        loop_end: 0.0,
        attack: 0.0,
        decay: 0.0,
        sustain: 0.0,
        release: 0.0,
        cutoff: 0.0,
        resonance: 0.0,
        drive: 0.0,
        lfo_rate: 0.0,
        lfo_depth: 0.0,
        grain_size: 0.0,
        grain_position: 0.0,
        voice_mode: 0,
        filter_attack: 0.0,
        filter_decay: 0.0,
        filter_sustain: 0.0,
        filter_release: 0.0,
        filter_env_amount: 0.0,
        lfo_target: 0,
        lfo_shape: 0,
        lfo2_target: 0,
        lfo2_shape: 0,
        lfo2_rate: 0.0,
        lfo2_depth: 0.0,
        lfo_sync: 0,
        lfo2_sync: 0,
        lfo_beats: 0.0,
        lfo2_beats: 0.0,
        wavetable_position: 0.0,
        wavetable_frame_size: 0,
        grain_density: 0,
        grain_spray: 0.0,
        grain_pitch_spread: 0.0,
        grain_scan: 0.0,
        grain_reverse: 0.0,
        grain_stereo: 0.0,
        grain_loop: 0,
        grain_shape: 0,
        lfo_free_run: 0,
        lfo2_free_run: 0,
    };
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct STStepFX {
    pub type_: i32,
    pub value: f32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct STStep {
    pub note: i32,
    pub instrument: i32,
    pub velocity: i32,
    pub gate: f32,
    /// Delay of this note column's note, 0..=0.95 rows. It adds to the row's microtiming effect
    /// (which delays every note column of the row); the sum stays at or below 0.95 rows.
    pub delay: f32,
    pub fx1: STStepFX,
    pub fx2: STStepFX,
}

/// An event of a block, `frame_offset` frames after the block's first frame.
///
/// * `ST_EVENT_NOTE_ON` / `ST_EVENT_NOTE_OFF`: a note of a plug-in or
///   MIDI instrument (`track`, `instrument`, `note`, `velocity`); `slot` is 1 for a note of the
///   sequencer and 0 for a live one.
/// * `ST_EVENT_PARAMETER`: a mixer value of `track`; `target` is `ST_TARGET_VOLUME`, `_PAN`,
///   `_DELAY` or `_REVERB`, or `ST_TARGET_VOLUME_TRIM` (the Volume step effect's factor, which
///   multiplies the volume: strip gain = volume × trim).
/// * `ST_EVENT_HOST_PARAMETER`: the value of a host lane or step lock; `target` is the host
///   destination, `address` its parameter, `track` -1, and `host_map` the destination map of the
///   project that emitted it (0 on every other event).
/// * `ST_EVENT_MIDI`: a channel message played live for the plug-in instrument of `track`
///   (`instrument` -1) or for the external instrument `instrument` (`track` -1): `target` is
///   the status byte without a channel, `note` and `velocity` the two data bytes. It keeps
///   its place among the live notes: both come out in the order they were queued.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct STEvent {
    pub type_: i32,
    pub track: i32,
    pub instrument: i32,
    pub note: i32,
    pub velocity: i32,
    pub frame_offset: i32,
    pub target: i32,
    pub slot: i32,
    pub address: u64,
    pub value: f64,
    pub host_map: u64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct STInputAck {
    pub request_id: u64,
    /// Changes whenever the transport's timeline does (Play, Stop, Seek, a tempo or arrangement
    /// change): `distance_beats` of two acknowledgements compare only within one run.
    pub run_id: u64,
    pub render_frame: i64,
    /// The host's frame of the edge: the `time` given to `render_block` plus the offset in the
    /// block. `i64::MIN` for a time beyond 2^52 frames.
    pub graph_frame: i64,
    /// Quarter beats played in this run up to the edge, counted through song loops.
    pub distance_beats: f64,
    pub edge: i32,
    pub track: i32,
    pub instrument: i32,
    pub note: i32,
    pub velocity: i32,
    pub apply_note: i32,
    pub status: i32,
    pub flags: i32,
    pub pattern: i32,
    pub row: i32,
    pub sequence: i32,
    pub early: i32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct STStatus {
    pub playing: i32,
    pub pattern: i32,
    pub row: i32,
    pub sequence: i32,
    pub track_count: i32,
    pub position: f64,
    pub seconds: f64,
    pub dropped_commands: u64,
    pub dropped_events: u64,
    pub song_mode: i32,
    pub beat: f64,
    pub bpm: f64,
    pub bar_start_beat: f64,
    pub bar: i64,
    pub numerator: i32,
    pub denominator: i32,
    pub recording: i32,
    /// Pending `queue_jump` target, -1 none.
    pub queued_pattern: i32,
    pub queued_sequence: i32,
    /// Count-in clicks still to come (including the current one); 0 when not counting in.
    pub count_in: i32,
    pub transport_pending: i32,
    pub requested_playing: i32,
    /// Changes only when a seek is admitted; published coherently with position.
    pub transport_seek_revision: u64,
    /// The recording clock of input acknowledgements (`STInputAck::run_id` and
    /// `distance_beats`): beats played since the run began, across pattern loops and song wraps.
    pub input_run_id: u64,
    pub input_distance_beats: f64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct STVoicePosition {
    pub instrument: i32,
    pub track: i32,
    pub note: i32,
    pub mode: i32,
    pub direction: i32,
    pub flags: i32,
    pub grain_count: i32,
    pub reserved: i32,
    pub position: f64,
    pub window_start: f64,
    pub window_end: f64,
    pub sample_frames: f64,
    pub level: f32,
    pub grain_levels: [f32; ST_GRANULAR_MAX_GRAINS],
    pub grain_positions: [f64; ST_GRANULAR_MAX_GRAINS],
}

/// 64-bit words one `STVoicePosition` takes in the shared playhead snapshot.
pub const ST_VOICE_POSITION_WORDS: usize = 8 + (1 + ST_GRANULAR_MAX_GRAINS).div_ceil(2) + ST_GRANULAR_MAX_GRAINS;

impl STVoicePosition {
    /// The position as plain words. The shared snapshot holds atomics, so the render thread and
    /// a reader never touch the same memory through plain reads and writes.
    pub fn to_words(&self) -> [u64; ST_VOICE_POSITION_WORDS] {
        let pair = |low: u32, high: u32| low as u64 | (high as u64) << 32;
        let mut words = [0u64; ST_VOICE_POSITION_WORDS];
        words[0] = pair(self.instrument as u32, self.track as u32);
        words[1] = pair(self.note as u32, self.mode as u32);
        words[2] = pair(self.direction as u32, self.flags as u32);
        words[3] = pair(self.grain_count as u32, self.reserved as u32);
        words[4] = self.position.to_bits();
        words[5] = self.window_start.to_bits();
        words[6] = self.window_end.to_bits();
        words[7] = self.sample_frames.to_bits();
        let mut singles = [0u32; 2 * (1 + ST_GRANULAR_MAX_GRAINS).div_ceil(2)];
        singles[0] = self.level.to_bits();
        for (slot, level) in singles[1..].iter_mut().zip(self.grain_levels) {
            *slot = level.to_bits();
        }
        let mut at = 8;
        for two in singles.chunks_exact(2) {
            words[at] = pair(two[0], two[1]);
            at += 1;
        }
        for position in self.grain_positions {
            words[at] = position.to_bits();
            at += 1;
        }
        words
    }

    pub fn from_words(words: &[u64; ST_VOICE_POSITION_WORDS]) -> Self {
        let low = |word: u64| word as u32;
        let high = |word: u64| (word >> 32) as u32;
        let mut singles = [0u32; 2 * (1 + ST_GRANULAR_MAX_GRAINS).div_ceil(2)];
        let single_words = singles.len() / 2;
        for (k, two) in singles.chunks_exact_mut(2).enumerate() {
            two[0] = low(words[8 + k]);
            two[1] = high(words[8 + k]);
        }
        let mut o = STVoicePosition {
            instrument: low(words[0]) as i32,
            track: high(words[0]) as i32,
            note: low(words[1]) as i32,
            mode: high(words[1]) as i32,
            direction: low(words[2]) as i32,
            flags: high(words[2]) as i32,
            grain_count: low(words[3]) as i32,
            reserved: high(words[3]) as i32,
            position: f64::from_bits(words[4]),
            window_start: f64::from_bits(words[5]),
            window_end: f64::from_bits(words[6]),
            sample_frames: f64::from_bits(words[7]),
            level: f32::from_bits(singles[0]),
            ..STVoicePosition::default()
        };
        for (level, bits) in o.grain_levels.iter_mut().zip(&singles[1..]) {
            *level = f32::from_bits(*bits);
        }
        for (position, word) in o.grain_positions.iter_mut().zip(&words[8 + single_words..]) {
            *position = f64::from_bits(*word);
        }
        o
    }
}

impl STStatus {
    /// Whether the transport plays as far as the control side is concerned: a Play, Stop or
    /// count-in that the render half has not applied yet (`transport_pending`) already counts,
    /// so a caller that just asked for Play sees `true` before the next block is rendered.
    pub const fn transport_playing(&self) -> bool {
        (if self.transport_pending != 0 { self.requested_playing } else { self.playing }) != 0
    }

    /// The count-in beat to display: `count_in`, or 0 while a transport request is pending
    /// (the rendered value then belongs to the transport state being replaced).
    pub const fn count_in_shown(&self) -> i32 {
        if self.transport_pending != 0 {
            0
        } else {
            self.count_in
        }
    }
}

/// A track at unity: volume 0.8, centered, no sends, instrument 0.
pub const fn default_track() -> STTrack {
    STTrack { volume: 0.8, pan: 0.0, delay_send: 0.0, reverb_send: 0.0, mute: 0, solo: 0, instrument: 0 }
}

/// A sample instrument with neutral settings (see the fields for each default).
pub const fn default_instrument() -> STInstrument {
    let mut p = STInstrument::ZERO;
    p.type_ = ST_INSTRUMENT_SAMPLE;
    p.root_note = 60;
    p.slice_count = 16;
    p.bit_depth = 16;
    p.volume = 0.7;
    p.end = 1.0;
    p.loop_end = 1.0;
    p.attack = 0.005;
    p.decay = 0.2;
    p.sustain = 0.7;
    p.release = 0.2;
    p.cutoff = 18000.0;
    p.grain_size = 0.08;
    p.grain_position = 0.5;
    p.grain_density = ST_GRANULAR_DEFAULT_DENSITY;
    p.filter_attack = 0.005;
    p.filter_decay = 0.2;
    p.filter_sustain = 0.0;
    p.filter_release = 0.2;
    p.lfo_beats = 1.0;
    p.lfo2_beats = 1.0;
    p
}

/// A step as the tracker enters one: middle C, no instrument, velocity 100, gate 0.8 rows, no effects.
pub const fn default_step() -> STStep {
    STStep {
        note: 60,
        instrument: -1,
        velocity: 100,
        gate: 0.8,
        delay: 0.0,
        fx1: STStepFX { type_: 0, value: 0.0 },
        fx2: STStepFX { type_: 0, value: 0.0 },
    }
}

impl Default for STTrack {
    fn default() -> Self {
        default_track()
    }
}
impl Default for STInstrument {
    fn default() -> Self {
        STInstrument::ZERO
    }
}
