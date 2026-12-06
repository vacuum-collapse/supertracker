//! The built-in send effects: the shared delay and reverb returns of `project.delay` and
//! `project.reverb`.
//!
//! A stereo cross-feedback delay with a tone filter, and a pre-delayed eight-comb/four-allpass
//! reverb (its comb and all-pass filters are `tracker_engine::effects::common`'s). Each is a
//! return of the graph, fed by every track's post-fader signal through that track's `delaySend`
//! / `reverbSend`, wet only, with its `mix` as return level into the master.
//!
//! Two modes are opt-in; a project that does not ask for them sounds as it always did.
//!
//! - `delay.pingPong`: the mono sum of the send bus into a delay of a whole number of frames
//!   whose repeats alternate right, left, right ([`DelayReturn::process_ping_pong`]).
//! - `reverb.type: "plate"`: a plate in the Griesinger topology of Dattorro's paper, following
//!   the reverb of Mutable Instruments Clouds (Emilie Gillet, MIT licence, see NOTICE.md):
//!   four all-pass diffusers on the mono input, then a loop of two halves of two all-passes
//!   and a delay each ([`Plate`]). Its output carries a fifth of its input beside the tail.

use super::spec::SendEffectsSpec;
use tracker_engine::effects::common::{Allpass, Comb};

const COMB_SIZES: [i32; 8] = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
const ALLPASS_SIZES: [i32; 4] = [556, 441, 341, 225];
const SILENCE: f32 = 1e-7;

/// The delay return. Allocated by `new`; `process` never allocates.
pub struct DelayReturn {
    sample_rate: f64,
    left: Box<[f32]>,
    right: Box<[f32]>,
    position: usize,
    tone_l: f32,
    tone_r: f32,
    /// Frames of silent input and output so far; the return is skipped once the line is empty.
    quiet_frames: usize,
}

impl DelayReturn {
    pub fn new(sample_rate: f64) -> DelayReturn {
        let length = (sample_rate * 4.0) as usize + 1;
        DelayReturn {
            sample_rate,
            left: vec![0.0; length].into_boxed_slice(),
            right: vec![0.0; length].into_boxed_slice(),
            position: 0,
            tone_l: 0.0,
            tone_r: 0.0,
            quiet_frames: usize::MAX / 2,
        }
    }

    /// True while silent input gives silent output (nothing is left in the line).
    pub fn is_idle(&self) -> bool {
        self.quiet_frames >= self.left.len()
    }

    /// In place: the send sum in, the wet signal out (before the return level).
    pub fn process(&mut self, left: &mut [f32], right: &mut [f32], spec: &SendEffectsSpec, bpm: f64) {
        if spec.delay_ping_pong {
            return self.process_ping_pong(left, right, spec, bpm);
        }
        let size = self.left.len();
        let seconds = if spec.delay_beats > 0.0 { spec.delay_beats * 60.0 / bpm.max(1.0) } else { spec.delay_time as f64 };
        let delay_samples = (seconds * self.sample_rate).clamp(1.0, (size - 1) as f64);
        // 1 = open; otherwise 200 Hz .. 20 kHz on a log scale.
        let tone_coefficient = if spec.delay_tone >= 1.0 {
            1.0
        } else {
            (1.0 - (-2.0 * std::f64::consts::PI * 200.0 * 100.0f64.powf(spec.delay_tone as f64) / self.sample_rate).exp()) as f32
        };
        let mut peak = 0.0f32;
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            let mut read = self.position as f64 - delay_samples;
            if read < 0.0 {
                read += size as f64;
                if read >= size as f64 {
                    read = 0.0;
                }
            }
            let ia = (read as usize).min(size - 1);
            let ib = (ia + 1) % size;
            let fraction = (read - ia as f64) as f32;
            let mut wet_l = self.left[ia] + (self.left[ib] - self.left[ia]) * fraction;
            let mut wet_r = self.right[ia] + (self.right[ib] - self.right[ia]) * fraction;
            if tone_coefficient < 1.0 {
                self.tone_l += tone_coefficient * (wet_l - self.tone_l);
                self.tone_r += tone_coefficient * (wet_r - self.tone_r);
                wet_l = self.tone_l;
                wet_r = self.tone_r;
            }
            let position = self.position.min(size - 1);
            self.left[position] = *l + wet_r * spec.delay_feedback;
            self.right[position] = *r + wet_l * spec.delay_feedback;
            self.position = if position + 1 == size { 0 } else { position + 1 };
            peak = peak.max(l.abs()).max(r.abs()).max(wet_l.abs()).max(wet_r.abs());
            *l = wet_l;
            *r = wet_r;
        }
        self.quiet_frames = if peak < SILENCE { self.quiet_frames.saturating_add(left.len()) } else { 0 };
    }

    /// The ping-pong mode (`delay.pingPong`): in place, the send sum in, the wet signal out.
    ///
    /// Two delay lines of the same whole number of frames, in a ring. The mono sum of the bus
    /// (left plus right) goes into the first, whose output is the right channel; the right
    /// channel times the feedback goes into the second, whose output is the left channel; and
    /// the left channel times the feedback joins the input of the first. So an impulse comes
    /// back on the right at full level one delay time later, on the left at the feedback
    /// level after two, on the right at the feedback squared after three, and so on. Each
    /// line's output passes the tone low-pass (the normal delay's), so every repeat has been
    /// filtered once more than the one before; at tone 1 there is no filter.
    ///
    /// The first line is kept in `self.right` and the second in `self.left`, each with the
    /// tone state of its side.
    fn process_ping_pong(&mut self, left: &mut [f32], right: &mut [f32], spec: &SendEffectsSpec, bpm: f64) {
        let size = self.left.len().min(self.right.len());
        if size < 2 {
            left.fill(0.0);
            right.fill(0.0);
            return;
        }
        let seconds = if spec.delay_beats > 0.0 { spec.delay_beats * 60.0 / bpm.max(1.0) } else { spec.delay_time as f64 };
        let frames = seconds * self.sample_rate;
        // A whole number of frames, the nearest. (`as usize` takes a NaN to 0, hence the `max`.)
        let delay = (frames.round().clamp(1.0, (size - 1) as f64) as usize).clamp(1, size - 1);
        let tone_coefficient = if spec.delay_tone >= 1.0 {
            1.0
        } else {
            (1.0 - (-2.0 * std::f64::consts::PI * 200.0 * 100.0f64.powf(spec.delay_tone as f64) / self.sample_rate).exp()) as f32
        };
        let feedback = if spec.delay_feedback.is_finite() { spec.delay_feedback } else { 0.0 };
        let mut position = self.position.min(size - 1);
        let mut peak = 0.0f32;
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            let read = if position >= delay { position - delay } else { position + size - delay };
            let (mut wet_l, mut wet_r) = (self.left[read], self.right[read]);
            if tone_coefficient < 1.0 {
                self.tone_l = settle(self.tone_l + tone_coefficient * (wet_l - self.tone_l));
                self.tone_r = settle(self.tone_r + tone_coefficient * (wet_r - self.tone_r));
                wet_l = self.tone_l;
                wet_r = self.tone_r;
            }
            let input = *l + *r;
            self.right[position] = settle(input + wet_l * feedback);
            self.left[position] = settle(wet_r * feedback);
            position = if position + 1 == size { 0 } else { position + 1 };
            peak = peak.max(l.abs()).max(r.abs()).max(wet_l.abs()).max(wet_r.abs());
            *l = wet_l;
            *r = wet_r;
        }
        self.position = position;
        self.quiet_frames = if peak < SILENCE { self.quiet_frames.saturating_add(left.len()) } else { 0 };
    }

    pub fn clear(&mut self) {
        self.left.fill(0.0);
        self.right.fill(0.0);
        self.position = 0;
        self.tone_l = 0.0;
        self.tone_r = 0.0;
        self.quiet_frames = usize::MAX / 2;
    }
}

/// A value of the ping-pong delay's feedback ring, or zero once it has decayed to where
/// arithmetic on it would be slow (subnormal numbers) and it is far below audibility.
#[inline(always)]
fn settle(value: f32) -> f32 {
    if value.abs() < 1e-20 {
        0.0
    } else {
        value
    }
}

/// The reverb return.
pub struct ReverbReturn {
    sample_rate: f64,
    pre_l: Box<[f32]>,
    pre_r: Box<[f32]>,
    pre_position: usize,
    comb_l: [Comb; 8],
    comb_r: [Comb; 8],
    allpass_l: [Allpass; 4],
    allpass_r: [Allpass; 4],
    /// The plate of `reverb.type: "plate"`.
    plate: Plate,
    /// The type the last block was made with; the other one's tail is dropped on a change.
    was_plate: bool,
    quiet_frames: usize,
}

impl ReverbReturn {
    pub fn new(sample_rate: f64) -> ReverbReturn {
        let pre_length = (sample_rate * 0.5) as usize + 1;
        let comb = |size: i32| Comb { data: vec![0.0; (size as f64 * sample_rate / 44100.0) as usize + 1], position: 0, filter: 0.0 };
        let allpass = |size: i32| Allpass { data: vec![0.0; (size as f64 * sample_rate / 44100.0) as usize + 1], position: 0 };
        ReverbReturn {
            sample_rate,
            pre_l: vec![0.0; pre_length].into_boxed_slice(),
            pre_r: vec![0.0; pre_length].into_boxed_slice(),
            pre_position: 0,
            comb_l: COMB_SIZES.map(comb),
            comb_r: COMB_SIZES.map(|size| comb(size + 23)),
            allpass_l: ALLPASS_SIZES.map(allpass),
            allpass_r: ALLPASS_SIZES.map(|size| allpass(size + 23)),
            plate: Plate::new(sample_rate),
            was_plate: false,
            quiet_frames: usize::MAX / 2,
        }
    }

    /// True once the tail has decayed below audibility with silent input.
    pub fn is_idle(&self) -> bool {
        // The tail is quiet for a full second: combs this quiet only decay further.
        self.quiet_frames >= self.sample_rate as usize
    }

    /// In place: the send sum in, the wet signal out (before the return level).
    pub fn process(&mut self, left: &mut [f32], right: &mut [f32], spec: &SendEffectsSpec) {
        if spec.reverb_plate != self.was_plate {
            // The type changed: the new one starts empty, and nothing of the old one is left
            // to sound when the type changes back.
            self.clear();
            self.was_plate = spec.reverb_plate;
        }
        if spec.reverb_plate {
            let peak = self.plate.process(left, right, spec);
            self.quiet_frames = if peak < SILENCE { self.quiet_frames.saturating_add(left.len()) } else { 0 };
            return;
        }
        let feedback = 0.28 + spec.reverb_size * 0.67;
        let length = self.pre_l.len();
        let lag = (length - 1).min((spec.reverb_predelay as f64 * self.sample_rate) as usize);
        let mut peak = 0.0f32;
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            let (mut rev_l, mut rev_r) = (*l, *r);
            peak = peak.max(rev_l.abs()).max(rev_r.abs());
            if spec.reverb_predelay > 0.0 {
                let position = self.pre_position.min(length - 1);
                self.pre_l[position] = rev_l;
                self.pre_r[position] = rev_r;
                let read = (position + length - lag) % length;
                rev_l = self.pre_l[read];
                rev_r = self.pre_r[read];
                self.pre_position = if position + 1 == length { 0 } else { position + 1 };
            }
            let (in_l, in_r) = ((rev_l + rev_r * 0.2) * 0.075, (rev_r + rev_l * 0.2) * 0.075);
            let (mut wet_l, mut wet_r) = (0.0f32, 0.0f32);
            for c in 0..8 {
                wet_l += self.comb_l[c].process(in_l, feedback, spec.reverb_damping);
                wet_r += self.comb_r[c].process(in_r, feedback, spec.reverb_damping);
            }
            for a in 0..4 {
                wet_l = self.allpass_l[a].process(wet_l);
                wet_r = self.allpass_r[a].process(wet_r);
            }
            peak = peak.max(wet_l.abs()).max(wet_r.abs());
            *l = wet_l;
            *r = wet_r;
        }
        self.quiet_frames = if peak < SILENCE { self.quiet_frames.saturating_add(left.len()) } else { 0 };
    }

    pub fn clear(&mut self) {
        self.pre_l.fill(0.0);
        self.pre_r.fill(0.0);
        self.pre_position = 0;
        for comb in self.comb_l.iter_mut().chain(self.comb_r.iter_mut()) {
            comb.clear();
        }
        for allpass in self.allpass_l.iter_mut().chain(self.allpass_r.iter_mut()) {
            allpass.clear();
        }
        self.plate.clear();
        self.quiet_frames = usize::MAX / 2;
    }
}

/// One delay line of the plate: `read(n)` is what `write` stored `n` frames ago (`read(0)`
/// after a `write` is that value). `step` moves it on by one frame.
struct Line {
    data: Box<[f32]>,
    position: usize,
}

impl Line {
    /// A line that can be read up to `longest` frames back.
    fn new(longest: usize) -> Line {
        Line { data: vec![0.0; longest + 1].into_boxed_slice(), position: 0 }
    }

    #[inline(always)]
    fn step(&mut self) {
        self.position = if self.position == 0 { self.data.len() - 1 } else { self.position - 1 };
    }

    #[inline(always)]
    fn read(&self, frames: usize) -> f32 {
        let index = self.position + frames;
        let index = if index >= self.data.len() { index - self.data.len() } else { index };
        self.data.get(index).copied().unwrap_or(0.0)
    }

    #[inline(always)]
    fn write(&mut self, value: f32) {
        if let Some(cell) = self.data.get_mut(self.position) {
            *cell = value;
        }
    }

    /// An all-pass section around the line, `delay` frames long: the sum going in, the sum
    /// coming out.
    #[inline(always)]
    fn allpass(&mut self, delay: usize, sum: f32, coefficient: f32) -> f32 {
        let delayed = self.read(delay);
        let sum = sum + delayed * coefficient;
        self.write(sum);
        sum * -coefficient + delayed
    }

    fn clear(&mut self) {
        self.data.fill(0.0);
        self.position = 0;
    }
}

/// Delays of the plate in frames at 44.1 kHz (those of the Mutable Instruments Clouds
/// reverb, about a third longer): the four input diffusers, then per half of the loop two
/// all-passes and the delay. The second half's delay is read by the first at a tap that an
/// oscillator moves between `PLATE_TAP` and `PLATE_TAP + PLATE_TAP_DEPTH`.
const PLATE_DIFFUSERS: [usize; 4] = [149, 213, 318, 526];
const PLATE_FIRST: [usize; 3] = [2181, 2689, 4500];
const PLATE_SECOND: [usize; 2] = [2524, 2196];
const PLATE_TAP: usize = 6211;
const PLATE_TAP_DEPTH: usize = 100;
/// The input gain per input channel; both channels carry the mono sum.
const PLATE_INPUT_GAIN: f32 = 0.1;
/// How much of the output is the tail; the rest (0.2) is the input.
const PLATE_AMOUNT: f32 = 0.8;
/// The coefficient of the tap oscillator's recurrence at 44.1 kHz (two steps in every 32
/// frames: about 0.76 Hz), as a single-precision float.
const PLATE_OSCILLATOR: u32 = 0x3FFF_FFE7;
/// The diffusion above which the all-passes are no longer safely stable.
const PLATE_DIFFUSION_LIMIT: f32 = 0.95;

/// The plate reverb (`reverb.type: "plate"`). It follows the reverb of Mutable Instruments
/// Clouds (MIT licence, see NOTICE.md).
///
/// The Griesinger plate of Dattorro's paper in the form of the Clouds reverb: the mono sum of
/// the send bus, pre-delayed and low-passed, through four all-pass diffusers into a loop of
/// two halves (low-pass, two all-passes, delay), each fed the diffused input plus the other
/// half's delay times the size. The left output is twice what enters the first half's delay,
/// the right twice what enters the second's. `size` is the loop gain, `1 - damping` the
/// coefficient of the three low-passes, `diffusion` that of the eight all-passes. State is
/// single-precision floats.
///
/// Each output channel is `0.2 * input + 0.8 * tail`, where the input is the mono sum of the
/// send bus as it arrives (before the pre-delay).
///
/// Delays are whole frames at 44.1 kHz and scaled (and rounded) at other rates, as is the
/// tap oscillator's rate. The oscillator starts from the same phase after every `clear`.
struct Plate {
    sample_rate: f64,
    pre: Line,
    diffusers: [Line; 4],
    first: [Line; 3],
    second: [Line; 3],
    /// Delays in frames at this sample rate.
    diffuser_delays: [usize; 4],
    first_delays: [usize; 3],
    second_delays: [usize; 2],
    tap: f32,
    tap_depth: f32,
    /// The low-passes of the input and of the two halves.
    filters: [f32; 3],
    /// The tap oscillator: `y0 = coefficient * y0 - y1`, stepped on frames 30 and 31 of
    /// every 32.
    coefficient: f32,
    y0: f32,
    y1: f32,
    frame: u32,
}

impl Plate {
    fn new(sample_rate: f64) -> Plate {
        let ratio = sample_rate / 44_100.0;
        let scale = |frames: usize| ((frames as f64 * ratio).round() as usize).max(1);
        let diffuser_delays = PLATE_DIFFUSERS.map(scale);
        let first_delays = PLATE_FIRST.map(scale);
        let second_delays = PLATE_SECOND.map(scale);
        let (tap, tap_depth) = (scale(PLATE_TAP), scale(PLATE_TAP_DEPTH));
        let at_44100 = f32::from_bits(PLATE_OSCILLATOR);
        let coefficient = if sample_rate == 44_100.0 {
            at_44100
        } else {
            // The same frequency in Hz: the angle of one step, scaled.
            (2.0 * ((at_44100 as f64 / 2.0).acos() / ratio).cos()) as f32
        };
        let mut plate = Plate {
            sample_rate,
            pre: Line::new((sample_rate * 0.5) as usize + 1),
            diffusers: diffuser_delays.map(Line::new),
            first: first_delays.map(Line::new),
            // Two frames more than the tap's far end: the read interpolates to the next frame.
            second: [Line::new(second_delays[0]), Line::new(second_delays[1]), Line::new(tap + tap_depth + 2)],
            diffuser_delays,
            first_delays,
            second_delays,
            tap: tap as f32,
            tap_depth: tap_depth as f32,
            filters: [0.0; 3],
            coefficient,
            y0: 0.0,
            y1: 0.0,
            frame: 0,
        };
        plate.clear();
        plate
    }

    /// In place: the send sum in, the reverb's output out. Returns the peak of both.
    fn process(&mut self, left: &mut [f32], right: &mut [f32], spec: &SendEffectsSpec) -> f32 {
        let time = spec.reverb_size;
        let low_pass = 1.0 - spec.reverb_damping;
        let diffusion = spec.reverb_diffusion.clamp(0.0, PLATE_DIFFUSION_LIMIT);
        // Rounded, not cut off: 2500 frames given in seconds as a float are 2500 frames.
        let pre_delay = ((spec.reverb_predelay.max(0.0) as f64 * self.sample_rate).round() as usize).min(self.pre.data.len() - 1);
        let longest_tap = (self.second[2].data.len() - 2) as f32;
        let mut peak = 0.0f32;
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            self.pre.step();
            self.diffusers.iter_mut().chain(&mut self.first).chain(&mut self.second).for_each(Line::step);
            let oscillator = if self.frame >= 30 {
                let last = self.y0;
                self.y0 = self.coefficient * self.y0 - self.y1;
                self.y1 = last;
                last + 0.5
            } else {
                self.y1 + 0.5
            };
            self.frame = if self.frame == 31 { 0 } else { self.frame + 1 };

            let input = (*l + *r) * 0.5;
            self.pre.write(PLATE_INPUT_GAIN * (input + input));
            let mut sum = self.pre.read(pre_delay);
            self.filters[0] += low_pass * (sum - self.filters[0]);
            sum = self.filters[0];
            for (line, delay) in self.diffusers.iter_mut().zip(self.diffuser_delays) {
                sum = line.allpass(delay, sum, diffusion);
            }
            let diffused = sum;

            // The first half, heard on the left. It reads the second half's delay before the
            // second half writes it.
            let position = (self.tap + self.tap_depth * oscillator).clamp(0.0, longest_tap);
            let whole = position as usize;
            let (near, far) = (self.second[2].read(whole), self.second[2].read(whole + 1));
            sum = diffused + (near + (far - near) * (position - whole as f32)) * time;
            self.filters[1] += low_pass * (sum - self.filters[1]);
            sum = self.filters[1];
            sum = self.first[0].allpass(self.first_delays[0], sum, -diffusion);
            sum = self.first[1].allpass(self.first_delays[1], sum, diffusion);
            self.first[2].write(sum);
            let tail_l = sum * 2.0;

            // The second half, heard on the right. It reads the first half's delay after the
            // first half wrote it.
            sum = diffused + self.first[2].read(self.first_delays[2]) * time;
            self.filters[2] += low_pass * (sum - self.filters[2]);
            sum = self.filters[2];
            sum = self.second[0].allpass(self.second_delays[0], sum, diffusion);
            sum = self.second[1].allpass(self.second_delays[1], sum, -diffusion);
            self.second[2].write(sum);
            let tail_r = sum * 2.0;

            let (out_l, out_r) = (input + (tail_l - input) * PLATE_AMOUNT, input + (tail_r - input) * PLATE_AMOUNT);
            peak = peak.max(input.abs()).max(tail_l.abs()).max(tail_r.abs());
            *l = out_l;
            *r = out_r;
        }
        peak
    }

    fn clear(&mut self) {
        self.pre.clear();
        self.diffusers.iter_mut().chain(&mut self.first).chain(&mut self.second).for_each(Line::clear);
        self.filters = [0.0; 3];
        // The oscillator at its start: a cosine at its top.
        self.y1 = self.coefficient * 0.25;
        self.y0 = 0.5;
        self.frame = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::graph::spec::GraphSpec;

    #[test]
    fn the_delay_repeats_an_impulse_at_its_time_with_cross_feedback() {
        let mut spec = GraphSpec::empty().effects;
        spec.delay_time = 0.01;
        spec.delay_feedback = 0.5;
        let mut delay = DelayReturn::new(48_000.0);
        assert!(delay.is_idle());
        let (mut left, mut right) = (vec![0.0f32; 2000], vec![0.0f32; 2000]);
        left[0] = 1.0;
        delay.process(&mut left, &mut right, &spec, 120.0);
        assert!(!delay.is_idle());
        // 480 frames later the impulse returns on the left; its feedback crosses to the right.
        assert_eq!(left[0], 0.0, "the return is wet only");
        // (0.01 as f32 is a hair under 480 frames: the read interpolates, hence the tolerance.)
        assert!((left[480] - 1.0).abs() < 1e-4 && right[480] == 0.0);
        assert!((right[960] - 0.5).abs() < 1e-4 && left[960].abs() < 1e-4);
        assert!((left[1440] - 0.25).abs() < 1e-4);
        // Tempo sync: a sixteenth at 120 BPM is 0.125 s = 6000 frames.
        spec.delay_beats = 0.25;
        let mut synced = DelayReturn::new(48_000.0);
        let (mut left, mut right) = (vec![0.0f32; 7000], vec![0.0f32; 7000]);
        left[0] = 1.0;
        synced.process(&mut left, &mut right, &spec, 120.0);
        assert!((left[6000] - 1.0).abs() < 1e-4);
    }

    /// The delay's answer to one full-scale frame on the left: `frames` of wet signal.
    fn delay_impulse(spec: &SendEffectsSpec, sample_rate: f64, bpm: f64, frames: usize) -> (Vec<f32>, Vec<f32>) {
        let mut delay = DelayReturn::new(sample_rate);
        let (mut left, mut right) = (vec![0.0f32; frames], vec![0.0f32; frames]);
        left[0] = 1.0;
        delay.process(&mut left, &mut right, spec, bpm);
        (left, right)
    }

    /// The largest sample of either channel in `range`.
    fn peak(signal: &(Vec<f32>, Vec<f32>), range: std::ops::Range<usize>) -> f32 {
        signal.0[range.clone()].iter().chain(&signal.1[range]).fold(0.0f32, |peak, sample| peak.max(sample.abs()))
    }

    #[test]
    fn the_delay_tone_darkens_every_echo_more_than_the_one_before() {
        let mut spec = GraphSpec::empty().effects;
        spec.delay_time = 0.1;
        spec.delay_feedback = 0.5;
        spec.delay_beats = 0.0;
        spec.delay_tone = 1.0;
        let open = delay_impulse(&spec, 48_000.0, 120.0, 20_000);
        spec.delay_tone = 0.0;
        let dark = delay_impulse(&spec, 48_000.0, 120.0, 20_000);
        // The echoes of the impulse arrive every 4800 frames. With the tone open each is the
        // impulse again, halved by the feedback; a dark tone (a low-pass at 200 Hz in the
        // line) leaves a fraction of the click's peak in the first echo.
        let echo = |signal: &(Vec<f32>, Vec<f32>), number: usize| peak(signal, number * 4800 - 10..number * 4800 + 2000);
        assert!((echo(&open, 1) - 1.0).abs() < 1e-3 && (echo(&open, 2) - 0.5).abs() < 1e-3 && (echo(&open, 3) - 0.25).abs() < 1e-3, "open: {} {} {}", echo(&open, 1), echo(&open, 2), echo(&open, 3));
        assert!(echo(&dark, 1) > 0.0 && echo(&dark, 1) < echo(&open, 1) * 0.25, "the first dark echo peaks at {}", echo(&dark, 1));
        // The filter is inside the feedback path: what comes round again is filtered again, so
        // each echo loses more than the feedback alone takes.
        let (first, second, third) = (echo(&dark, 1), echo(&dark, 2), echo(&dark, 3));
        assert!(second < first * 0.5 * 0.9 && third < second * 0.5 * 0.9, "dark echoes: {first} {second} {third}");
        assert!(third > 0.0);
        // The filtered echo is smeared after its time, never before it.
        assert_eq!(peak(&dark, 0..4790), 0.0);
    }

    #[test]
    fn a_synced_delay_that_lands_on_the_end_of_the_line_reads_its_first_frame() {
        // Three sixteenths at 140 BPM and 44.1 kHz are 14175.000000000002 frames: one ULP over
        // a whole number. When the write position is 14175 the read position is that ULP below
        // zero, and wrapped by the line's length it rounds to exactly the length: the frame
        // after the last one, which is the first.
        let mut spec = GraphSpec::empty().effects;
        spec.delay_beats = 0.75;
        spec.delay_feedback = 0.0;
        spec.delay_tone = 1.0;
        let seconds: f64 = spec.delay_beats * 60.0 / 140.0;
        assert!(seconds * 44_100.0 > 14_175.0 && seconds * 44_100.0 < 14_175.001, "the case this test is about: {}", seconds * 44_100.0);
        let mut delay = DelayReturn::new(44_100.0);
        let (mut left, mut right) = (vec![0.0f32; 15_000], vec![0.0f32; 15_000]);
        (left[0], left[1], right[0], right[1]) = (0.8, -0.6, 0.4, 0.2);
        delay.process(&mut left, &mut right, &spec, 140.0);
        // The two frames of the click return one delay length later, as they went in.
        assert!((left[14_175] - 0.8).abs() < 1e-6 && (right[14_175] - 0.4).abs() < 1e-6, "the first frame came back as {} / {}", left[14_175], right[14_175]);
        assert!((left[14_176] + 0.6).abs() < 1e-6 && (right[14_176] - 0.2).abs() < 1e-6, "the second frame came back as {} / {}", left[14_176], right[14_176]);
        assert_eq!(peak(&(left, right), 0..14_174), 0.0, "nothing before the delay time");
        // The same on every later pass of the line (it is four seconds long): the write
        // position comes by 14175 again, and the frame written a line's length minus the delay
        // before is read from the line's first place.
        let size = 44_100 * 4 + 1;
        let (mut left, mut right) = (vec![0.0f32; size + 15_000], vec![0.0f32; size + 15_000]);
        (left[size], left[size + 1]) = (0.7, 0.3);
        delay.process(&mut left, &mut right, &spec, 140.0);
        assert!((left[size + 14_175] - 0.7).abs() < 1e-6 && (left[size + 14_176] - 0.3).abs() < 1e-6, "on the second pass: {} {}", left[size + 14_175], left[size + 14_176]);
    }

    #[test]
    fn the_reverb_pre_delay_moves_the_wet_onset_by_its_time() {
        let onset = |predelay: f32| {
            let mut spec = GraphSpec::empty().effects;
            spec.reverb_predelay = predelay;
            let mut reverb = ReverbReturn::new(48_000.0);
            let (mut left, mut right) = (vec![0.0f32; 24_000], vec![0.0f32; 24_000]);
            left[0] = 1.0;
            reverb.process(&mut left, &mut right, &spec);
            left.iter().zip(&right).position(|(l, r)| l.abs() > 1e-4 || r.abs() > 1e-4).expect("the reverb answers the impulse")
        };
        let (none, later) = (onset(0.0), onset(0.1));
        // A tenth of a second at 48 kHz, to the frame: the pre-delay is a whole number of them.
        assert_eq!(later, none + 4800);
        assert_eq!(onset(0.25), none + 12_000);
    }

    #[test]
    fn the_reverb_rings_and_then_goes_idle() {
        let spec = GraphSpec::empty().effects;
        let mut reverb = ReverbReturn::new(48_000.0);
        let (mut left, mut right) = (vec![0.0f32; 4800], vec![0.0f32; 4800]);
        left[0] = 1.0;
        reverb.process(&mut left, &mut right, &spec);
        assert!(left.iter().chain(&right).any(|sample| sample.abs() > 1e-3), "a tail follows the impulse");
        assert!(!reverb.is_idle());
        let mut blocks = 0;
        while !reverb.is_idle() {
            let (mut l, mut r) = (vec![0.0f32; 4800], vec![0.0f32; 4800]);
            reverb.process(&mut l, &mut r, &spec);
            blocks += 1;
            assert!(blocks < 2000, "the tail decays");
        }
    }

    /// Two seconds of a burst of noise (a different one per channel) and then silence.
    fn noise(frames: usize) -> (Vec<f32>, Vec<f32>) {
        let mut seed = 0x2545_F491u32;
        let mut next = || {
            seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (seed >> 8) as f32 / 8_388_608.0 - 1.0
        };
        let (mut left, mut right) = (vec![0.0f32; frames], vec![0.0f32; frames]);
        for frame in 0..frames.min(6000) {
            (left[frame], right[frame]) = (next() * 0.5, next() * 0.5);
        }
        (left, right)
    }

    /// Runs `process` over the signal in blocks of `block` frames.
    fn in_blocks(signal: &mut (Vec<f32>, Vec<f32>), block: usize, mut process: impl FnMut(&mut [f32], &mut [f32])) {
        for (left, right) in signal.0.chunks_mut(block).zip(signal.1.chunks_mut(block)) {
            process(left, right);
        }
    }

    fn bits(signal: &(Vec<f32>, Vec<f32>)) -> Vec<u32> {
        signal.0.iter().chain(&signal.1).map(|sample| sample.to_bits()).collect()
    }

    /// The delay as it was before `delay.pingPong` existed, kept here as the reference.
    fn delay_before_ping_pong(sample_rate: f64, signal: &mut (Vec<f32>, Vec<f32>), spec: &SendEffectsSpec, bpm: f64) {
        let size = (sample_rate * 4.0) as usize + 1;
        let (mut line_l, mut line_r, mut position, mut tone_l, mut tone_r) = (vec![0.0f32; size], vec![0.0f32; size], 0usize, 0.0f32, 0.0f32);
        let seconds = if spec.delay_beats > 0.0 { spec.delay_beats * 60.0 / bpm.max(1.0) } else { spec.delay_time as f64 };
        let delay_samples = (seconds * sample_rate).clamp(1.0, (size - 1) as f64);
        let tone_coefficient =
            if spec.delay_tone >= 1.0 { 1.0 } else { (1.0 - (-2.0 * std::f64::consts::PI * 200.0 * 100.0f64.powf(spec.delay_tone as f64) / sample_rate).exp()) as f32 };
        for (l, r) in signal.0.iter_mut().zip(signal.1.iter_mut()) {
            let mut read = position as f64 - delay_samples;
            if read < 0.0 {
                read += size as f64;
                if read >= size as f64 {
                    read = 0.0;
                }
            }
            let ia = (read as usize).min(size - 1);
            let ib = (ia + 1) % size;
            let fraction = (read - ia as f64) as f32;
            let mut wet_l = line_l[ia] + (line_l[ib] - line_l[ia]) * fraction;
            let mut wet_r = line_r[ia] + (line_r[ib] - line_r[ia]) * fraction;
            if tone_coefficient < 1.0 {
                tone_l += tone_coefficient * (wet_l - tone_l);
                tone_r += tone_coefficient * (wet_r - tone_r);
                wet_l = tone_l;
                wet_r = tone_r;
            }
            line_l[position] = *l + wet_r * spec.delay_feedback;
            line_r[position] = *r + wet_l * spec.delay_feedback;
            position = if position + 1 == size { 0 } else { position + 1 };
            *l = wet_l;
            *r = wet_r;
        }
    }

    /// The reverb as it was before `reverb.type` existed, kept here as the reference.
    fn reverb_before_types(sample_rate: f64, signal: &mut (Vec<f32>, Vec<f32>), spec: &SendEffectsSpec) {
        let length = (sample_rate * 0.5) as usize + 1;
        let (mut pre_l, mut pre_r, mut pre_position) = (vec![0.0f32; length], vec![0.0f32; length], 0usize);
        let comb = |size: i32| Comb { data: vec![0.0; (size as f64 * sample_rate / 44100.0) as usize + 1], position: 0, filter: 0.0 };
        let allpass = |size: i32| Allpass { data: vec![0.0; (size as f64 * sample_rate / 44100.0) as usize + 1], position: 0 };
        let (mut comb_l, mut comb_r) = (COMB_SIZES.map(comb), COMB_SIZES.map(|size| comb(size + 23)));
        let (mut allpass_l, mut allpass_r) = (ALLPASS_SIZES.map(allpass), ALLPASS_SIZES.map(|size| allpass(size + 23)));
        let feedback = 0.28 + spec.reverb_size * 0.67;
        let lag = (length - 1).min((spec.reverb_predelay as f64 * sample_rate) as usize);
        for (l, r) in signal.0.iter_mut().zip(signal.1.iter_mut()) {
            let (mut rev_l, mut rev_r) = (*l, *r);
            if spec.reverb_predelay > 0.0 {
                pre_l[pre_position] = rev_l;
                pre_r[pre_position] = rev_r;
                let read = (pre_position + length - lag) % length;
                rev_l = pre_l[read];
                rev_r = pre_r[read];
                pre_position = if pre_position + 1 == length { 0 } else { pre_position + 1 };
            }
            let (in_l, in_r) = ((rev_l + rev_r * 0.2) * 0.075, (rev_r + rev_l * 0.2) * 0.075);
            let (mut wet_l, mut wet_r) = (0.0f32, 0.0f32);
            for c in 0..8 {
                wet_l += comb_l[c].process(in_l, feedback, spec.reverb_damping);
                wet_r += comb_r[c].process(in_r, feedback, spec.reverb_damping);
            }
            for a in 0..4 {
                wet_l = allpass_l[a].process(wet_l);
                wet_r = allpass_r[a].process(wet_r);
            }
            *l = wet_l;
            *r = wet_r;
        }
    }

    #[test]
    fn a_project_without_the_opt_in_modes_sounds_bit_for_bit_as_before() {
        let default = GraphSpec::empty().effects;
        assert!(!default.delay_ping_pong && !default.reverb_plate, "neither mode is on unless the project asks");
        assert_eq!(default.reverb_diffusion, 0.625);
        // The defaults, and settings that use every part: a synced, filtered delay and a
        // pre-delayed reverb. The plate's diffusion is nothing to the comb reverb.
        let mut busy = default;
        (busy.delay_beats, busy.delay_feedback, busy.delay_tone) = (0.75, 0.8, 0.6);
        (busy.reverb_size, busy.reverb_damping, busy.reverb_predelay, busy.reverb_diffusion) = (0.9, 0.2, 0.031, 0.1);
        for sample_rate in [44_100.0, 48_000.0] {
            for spec in [default, busy] {
                let frames = sample_rate as usize * 2;
                let mut expected = noise(frames);
                delay_before_ping_pong(sample_rate, &mut expected, &spec, 174.0);
                let mut delay = DelayReturn::new(sample_rate);
                let mut got = noise(frames);
                in_blocks(&mut got, 509, |left, right| delay.process(left, right, &spec, 174.0));
                assert!(bits(&got) == bits(&expected), "the delay at {sample_rate} Hz changed");
                assert!(peak(&got, 0..frames) > 0.1);

                let mut expected = noise(frames);
                reverb_before_types(sample_rate, &mut expected, &spec);
                let mut reverb = ReverbReturn::new(sample_rate);
                let mut got = noise(frames);
                in_blocks(&mut got, 509, |left, right| reverb.process(left, right, &spec));
                assert!(bits(&got) == bits(&expected), "the reverb at {sample_rate} Hz changed");
                assert!(peak(&got, 0..frames) > 0.1);
            }
        }
    }

    fn ping_pong_spec() -> SendEffectsSpec {
        let mut spec = GraphSpec::empty().effects;
        spec.delay_ping_pong = true;
        (spec.delay_time, spec.delay_beats, spec.delay_feedback, spec.delay_tone) = (0.01, 0.0, 0.5, 1.0);
        spec
    }

    #[test]
    fn the_ping_pong_delay_alternates_right_and_left_from_the_mono_sum() {
        let spec = ping_pong_spec();
        // An impulse on the left only: 480 frames at 48 kHz between the repeats.
        let wet = delay_impulse(&spec, 48_000.0, 120.0, 2800);
        let expected = [(480, 1.0, 1), (960, 0.5, 0), (1440, 0.25, 1), (1920, 0.125, 0), (2400, 0.0625, 1)];
        for frame in 0..2800 {
            let (left, right) = (wet.0[frame], wet.1[frame]);
            match expected.iter().find(|(at, _, _)| *at == frame) {
                Some(&(_, level, 1)) => assert!(right == level && left == 0.0, "frame {frame}: {left} / {right}"),
                Some(&(_, level, _)) => assert!(left == level && right == 0.0, "frame {frame}: {left} / {right}"),
                None => assert!(left == 0.0 && right == 0.0, "frame {frame} is between repeats: {left} / {right}"),
            }
        }
        // The input is the sum of both channels, whichever side it came in on.
        let mut delay = DelayReturn::new(48_000.0);
        let (mut left, mut right) = (vec![0.0f32; 1000], vec![0.0f32; 1000]);
        (left[0], right[0], right[3]) = (0.25, 0.5, -0.5);
        delay.process(&mut left, &mut right, &spec, 120.0);
        assert_eq!((left[480], right[480]), (0.0, 0.75));
        assert_eq!((left[483], right[483]), (0.0, -0.5));
        assert_eq!((left[960], right[960]), (0.375, 0.0));
        assert_eq!(left[0], 0.0, "the return is wet only");
        assert!(!delay.is_idle());
        // No feedback: one repeat, on the right.
        let mut once = spec;
        once.delay_feedback = 0.0;
        let wet = delay_impulse(&once, 48_000.0, 120.0, 3000);
        assert_eq!(wet.1[480], 1.0);
        assert_eq!(peak(&wet, 481..3000), 0.0);
    }

    #[test]
    fn the_ping_pong_delay_is_a_whole_number_of_frames_at_any_rate() {
        let mut spec = ping_pong_spec();
        spec.delay_feedback = 0.5;
        // Three sixteenths at 140 BPM: 14175 frames at 44.1 kHz (a hair over, in floating
        // point) and 15428.57 at 48 kHz, which is 15429 to the nearest frame.
        spec.delay_beats = 0.75;
        for (sample_rate, frames) in [(44_100.0, 14_175usize), (48_000.0, 15_429)] {
            let wet = delay_impulse(&spec, sample_rate, 140.0, frames * 3 + 10);
            let sounding: Vec<usize> = (0..wet.0.len()).filter(|&frame| wet.0[frame] != 0.0 || wet.1[frame] != 0.0).collect();
            assert_eq!(sounding, [frames, frames * 2, frames * 3], "at {sample_rate} Hz");
            // Whole frames: the impulse is not spread over two of them.
            assert_eq!((wet.1[frames], wet.0[frames * 2], wet.1[frames * 3]), (1.0, 0.5, 0.25));
        }
        // Without sync the time is `delay_time`: 0.0123 s at 48 kHz is 590.4 frames, so 590.
        (spec.delay_beats, spec.delay_time) = (0.0, 0.0123);
        let wet = delay_impulse(&spec, 48_000.0, 140.0, 1000);
        assert_eq!(wet.1[590], 1.0);
        assert_eq!(peak(&wet, 0..590), 0.0);
        // A time beyond the line is the line's length; a time of nothing is one frame.
        (spec.delay_time, spec.delay_feedback) = (60.0, 0.0);
        let wet = delay_impulse(&spec, 8_000.0, 140.0, 33_000);
        assert_eq!(wet.1[32_000], 1.0);
        assert_eq!(peak(&wet, 0..32_000), 0.0);
        spec.delay_time = 0.0;
        let wet = delay_impulse(&spec, 8_000.0, 140.0, 10);
        assert_eq!(wet.1[1], 1.0);
    }

    #[test]
    fn the_ping_pong_tone_darkens_every_echo_more_than_the_one_before() {
        let mut spec = ping_pong_spec();
        (spec.delay_time, spec.delay_feedback) = (0.1, 0.5);
        let open = delay_impulse(&spec, 48_000.0, 120.0, 20_000);
        spec.delay_tone = 0.0;
        let dark = delay_impulse(&spec, 48_000.0, 120.0, 20_000);
        let echo = |signal: &(Vec<f32>, Vec<f32>), number: usize| peak(signal, number * 4800..number * 4800 + 2000);
        assert_eq!((echo(&open, 1), echo(&open, 2), echo(&open, 3)), (1.0, 0.5, 0.25));
        // A 200 Hz low-pass leaves a fraction of the click's peak in the first echo, and the
        // filter is in the ring: each later echo loses more than the feedback alone takes.
        let (first, second, third) = (echo(&dark, 1), echo(&dark, 2), echo(&dark, 3));
        assert!(first > 0.0 && first < 0.25, "the first dark echo peaks at {first}");
        assert!(second < first * 0.5 * 0.9 && third < second * 0.5 * 0.9 && third > 0.0, "dark echoes: {first} {second} {third}");
        // The low-pass passes DC: the area of each echo is what the open one's is.
        let area = |signal: &Vec<f32>, number: usize| signal[number * 4800..(number + 1) * 4800].iter().sum::<f32>();
        assert!((area(&dark.1, 1) - 1.0).abs() < 1e-3 && (area(&dark.0, 2) - 0.5).abs() < 1e-2, "{} {}", area(&dark.1, 1), area(&dark.0, 2));
        // Still right, left, right, and smeared after its time, never before it.
        let side = |signal: &Vec<f32>, number: usize| signal[number * 4800..number * 4800 + 4].iter().fold(0.0f32, |peak, sample| peak.max(sample.abs()));
        assert!(side(&dark.0, 1) == 0.0 && side(&dark.1, 1) > 0.0 && side(&dark.0, 2) > side(&dark.1, 2) * 4.0);
        assert_eq!(peak(&dark, 0..4800), 0.0);
        // Half-way: between the two.
        spec.delay_tone = 0.5;
        let half = echo(&delay_impulse(&spec, 48_000.0, 120.0, 20_000), 1);
        assert!(half > first && half < 1.0, "tone 0.5 leaves {half}");
    }

    #[test]
    fn the_ping_pong_delay_is_the_same_in_any_blocks_and_decays_to_idle() {
        let mut spec = ping_pong_spec();
        (spec.delay_beats, spec.delay_feedback, spec.delay_tone) = (0.75, 0.8, 0.6);
        for sample_rate in [44_100.0, 48_000.0] {
            let frames = sample_rate as usize * 2;
            let mut whole = noise(frames);
            let mut delay = DelayReturn::new(sample_rate);
            delay.process(&mut whole.0, &mut whole.1, &spec, 174.0);
            assert!(peak(&whole, 0..frames) > 0.1 && whole.0.iter().chain(&whole.1).all(|sample| sample.is_finite()));
            for block in [1, 64, 509] {
                let mut delay = DelayReturn::new(sample_rate);
                let mut got = noise(frames);
                in_blocks(&mut got, block, |left, right| delay.process(left, right, &spec, 174.0));
                assert!(bits(&got) == bits(&whole), "blocks of {block} frames at {sample_rate} Hz differ");
            }
            // A cleared delay starts again from nothing.
            delay.clear();
            assert!(delay.is_idle());
            let mut again = noise(frames);
            delay.process(&mut again.0, &mut again.1, &spec, 174.0);
            assert!(bits(&again) == bits(&whole));
        }
        // Stable below a feedback of one: the ring decays to exact silence and the return
        // goes idle, with the darkest tone and with none.
        for tone in [0.0, 1.0] {
            (spec.delay_feedback, spec.delay_tone, spec.delay_beats, spec.delay_time) = (0.9, tone, 0.0, 0.002);
            let mut delay = DelayReturn::new(48_000.0);
            let (mut left, mut right) = (vec![0.0f32; 4800], vec![0.0f32; 4800]);
            (left[0], right[0]) = (1.0, 1.0);
            delay.process(&mut left, &mut right, &spec, 120.0);
            assert!(peak(&(left, right), 0..4800) <= 2.0);
            let mut blocks = 0;
            while !delay.is_idle() {
                let (mut left, mut right) = (vec![0.0f32; 4800], vec![0.0f32; 4800]);
                delay.process(&mut left, &mut right, &spec, 120.0);
                assert!(left.iter().chain(&right).all(|sample| *sample == 0.0 || sample.is_normal()), "no subnormals in the output");
                blocks += 1;
                assert!(blocks < 400, "the repeats die away (tone {tone})");
            }
        }
    }

    fn plate_spec() -> SendEffectsSpec {
        let mut spec = GraphSpec::empty().effects;
        spec.reverb_plate = true;
        (spec.reverb_size, spec.reverb_damping, spec.reverb_diffusion) = (0.9, 0.5, 0.68);
        spec.reverb_predelay = (2500.0 / 44_100.0) as f32;
        spec
    }

    #[test]
    fn the_plate_carries_a_fifth_of_its_mono_input_and_starts_after_the_pre_delay() {
        let spec = plate_spec();
        let mut reverb = ReverbReturn::new(44_100.0);
        assert!(reverb.is_idle());
        let (mut left, mut right) = (vec![0.0f32; 44_100], vec![0.0f32; 44_100]);
        left[0] = 1.0;
        reverb.process(&mut left, &mut right, &spec);
        assert!(!reverb.is_idle());
        // The input is the mono sum, 0.5; a fifth of it is on both channels at once, before
        // the pre-delay, and until the pre-delay has passed nothing else is.
        assert!((left[0] - 0.1).abs() < 1e-7 && (right[0] - 0.1).abs() < 1e-7, "the input's share: {} {}", left[0], right[0]);
        assert!(left[1..2500].iter().chain(&right[1..2500]).all(|sample| *sample == 0.0));
        // The tail starts with the pre-delayed input straight through the low-passes and
        // all-passes of the first half: 0.8 (the tail's share) of twice 0.1 * (0.5 + 0.5),
        // halved by each of the two low-passes (1 - damping), times the diffusion to the
        // power of the six all-passes it passes, an odd number of them inverting. The second
        // half starts the same; the two differ once the loop comes round.
        let first = -0.8 * 2.0 * 0.1 * 0.5 * 0.5 * 0.68f32.powi(6);
        assert!((left[2500] - first).abs() < 1e-6 && (right[2500] - first).abs() < 1e-6, "the onset: {} {} for {first}", left[2500], right[2500]);
        // Without a pre-delay both arrive together.
        let mut direct = spec;
        direct.reverb_predelay = 0.0;
        let mut reverb = ReverbReturn::new(44_100.0);
        let (mut left, mut right) = (vec![0.0f32; 64], vec![0.0f32; 64]);
        right[0] = 1.0;
        reverb.process(&mut left, &mut right, &direct);
        assert!((left[0] - (0.1 + first)).abs() < 1e-6, "the first frame without pre-delay: {}", left[0]);
    }

    /// The plate's answer to the noise burst, rendered in blocks of `block` frames.
    fn plate_noise(sample_rate: f64, spec: &SendEffectsSpec, block: usize, frames: usize) -> (Vec<f32>, Vec<f32>) {
        let mut reverb = ReverbReturn::new(sample_rate);
        let mut signal = noise(frames);
        in_blocks(&mut signal, block, |left, right| reverb.process(left, right, spec));
        signal
    }

    #[test]
    fn the_plate_is_the_same_in_any_blocks_and_after_a_clear() {
        let spec = plate_spec();
        for sample_rate in [44_100.0, 48_000.0] {
            let frames = sample_rate as usize * 3;
            let small = plate_noise(sample_rate, &spec, 64, frames);
            let large = plate_noise(sample_rate, &spec, 4096, frames);
            assert!(small.0.iter().chain(&small.1).all(|sample| sample.is_finite()));
            assert!(bits(&small) == bits(&large), "blocks of 64 and of 4096 frames differ at {sample_rate} Hz");
            // The two channels are different halves of the loop.
            assert!(small.0 != small.1);
            // After a clear everything starts again, the tap oscillator too.
            let mut reverb = ReverbReturn::new(sample_rate);
            let mut first = noise(frames);
            in_blocks(&mut first, 777, |left, right| reverb.process(left, right, &spec));
            reverb.clear();
            assert!(reverb.is_idle());
            let mut second = noise(frames);
            in_blocks(&mut second, 4096, |left, right| reverb.process(left, right, &spec));
            assert!(bits(&second) == bits(&small), "a cleared plate is not a new one at {sample_rate} Hz");
        }
    }

    #[test]
    fn the_plate_rings_decays_and_goes_idle() {
        let spec = plate_spec();
        for sample_rate in [44_100.0, 48_000.0] {
            let second = sample_rate as usize;
            let tail = plate_noise(sample_rate, &spec, 512, second * 12);
            assert!(tail.0.iter().chain(&tail.1).all(|sample| sample.is_finite()));
            let level = |from: usize| peak(&tail, from * second..(from + 1) * second);
            assert!(level(1) > 1e-3, "a tail follows the burst: {}", level(1));
            assert!(level(4) < level(1) * 0.5 && level(8) < level(4) * 0.5 && level(11) < level(8), "the tail decays: {} {} {} {}", level(1), level(4), level(8), level(11));
        }
        let mut reverb = ReverbReturn::new(44_100.0);
        let (mut left, mut right) = (vec![0.0f32; 4410], vec![0.0f32; 4410]);
        left[0] = 1.0;
        reverb.process(&mut left, &mut right, &spec);
        let mut blocks = 0;
        while !reverb.is_idle() {
            let (mut l, mut r) = (vec![0.0f32; 4410], vec![0.0f32; 4410]);
            reverb.process(&mut l, &mut r, &spec);
            assert!(l.iter().chain(&r).all(|sample| sample.is_finite()));
            blocks += 1;
            assert!(blocks < 3000, "the tail decays");
        }
        // Idle is silent: a silent block now gives silence.
        let (mut l, mut r) = (vec![0.0f32; 4410], vec![0.0f32; 4410]);
        reverb.process(&mut l, &mut r, &spec);
        assert!(l.iter().chain(&r).all(|sample| sample.abs() < 1e-6));
    }

    #[test]
    fn the_plate_keeps_its_delays_at_44100_and_scales_them_elsewhere() {
        let plate = Plate::new(44_100.0);
        assert_eq!((plate.diffuser_delays, plate.first_delays, plate.second_delays, plate.tap, plate.tap_depth), ([149, 213, 318, 526], [2181, 2689, 4500], [2524, 2196], 6211.0, 100.0));
        assert_eq!(plate.coefficient.to_bits(), 0x3FFF_FFE7);
        let plate = Plate::new(88_200.0);
        assert_eq!((plate.diffuser_delays, plate.first_delays, plate.tap, plate.tap_depth), ([298, 426, 636, 1052], [4362, 5378, 9000], 12_422.0, 200.0));
        // The oscillator's angle per step is halved at twice the rate (as nearly as a
        // single-precision coefficient this close to 2 can say).
        let angle = |coefficient: f32| (coefficient as f64 / 2.0).acos();
        assert!((angle(plate.coefficient) / angle(f32::from_bits(0x3FFF_FFE7)) - 0.5).abs() < 0.03);
    }

    #[test]
    fn changing_the_reverb_type_starts_the_other_one_empty() {
        let (room, plate) = (GraphSpec::empty().effects, plate_spec());
        let mut reverb = ReverbReturn::new(44_100.0);
        let mut burst = noise(8820);
        reverb.process(&mut burst.0, &mut burst.1, &room);
        let (mut left, mut right) = (vec![0.0f32; 8820], vec![0.0f32; 8820]);
        reverb.process(&mut left, &mut right, &plate);
        assert!(left.iter().chain(&right).all(|sample| *sample == 0.0), "the plate starts without the room's tail");
        let (mut left, mut right) = (vec![0.0f32; 8820], vec![0.0f32; 8820]);
        reverb.process(&mut left, &mut right, &room);
        assert!(left.iter().chain(&right).all(|sample| *sample == 0.0), "and the room without its old one");
    }
}
