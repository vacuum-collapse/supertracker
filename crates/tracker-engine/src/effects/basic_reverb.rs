//! Basic Reverb: a feedback delay network of eight lines.
//!
//! The structure is the feedback delay network of J.-M. Jot and A. Chaigne, "Digital delay
//! networks for designing artificial reverberators", AES 90th Convention, 1991 (see also
//! J. O. Smith, "Physical Audio Signal Processing", the chapter on feedback delay networks,
//! and M. R. Schroeder, "Natural sounding artificial reverberation", JAES 10(3), 1962, for
//! the all-pass diffusers):
//!
//! ```text
//! in -> pre-delay -> low cut -> 4 all-passes -> + -> 8 delay lines -> absorption -> out taps
//!                                               ^                          |
//!                                               +---- Hadamard matrix <----+
//! ```
//!
//! * Mixing matrix: the 8 x 8 Hadamard matrix scaled by 1/sqrt(8). It is orthogonal, so the
//!   loop without absorption is lossless and all decay comes from the absorption filters.
//! * Delay lengths (the rule, no table): line `i` of 8 is `20 ms * (75/20)^(i/7)` long at
//!   full size, a geometric series from 20 to 75 ms, times `0.3 + 0.7 * size`, converted to
//!   frames and moved up to the next prime number that no earlier line uses. Prime lengths are
//!   mutually prime, so the echoes of different lines never line up.
//! * Decay: line `i` of `M_i` frames gets the gain `g_i = 10^(-3 M_i / (T60 fs))`, which
//!   makes every mode of the network decay by 60 dB in `T60` seconds (Jot's condition).
//! * Damping: each `g_i` is followed by a one-pole low-pass `b_i` chosen so that at 5 kHz
//!   the decay time is `T60 * 10^(-damping/100)` (the same at 0 %, a tenth at 100 %): the
//!   pole solves `|(1 - b)/(1 - b z^-1)| = g_i^(1/alpha - 1)` at 5 kHz, `alpha` being that
//!   ratio. Low frequencies keep the set decay time.
//! * Input diffusion: four Schroeder all-passes (coefficient 0.5) per channel. Their delays
//!   follow the golden ratio `phi`: `phi^k` ms for the left channel and `phi^(k + 1/2)` ms for
//!   the right, k = 1..4, again moved up to the next unused prime number of frames.
//! * Low cut: a second-order Butterworth high-pass (RBJ cookbook) before the network, which
//!   also keeps DC out of the loop.
//! * The left input feeds the even lines and the right input the odd ones; the outputs are
//!   two different sign patterns over all eight lines (rows of the Hadamard matrix).
//!
//! A change of size gives new line lengths; the old read taps fade out and the new ones in
//! over 50 ms (no click, no pitch glide); a change of the pre-delay is faded the same way.
//! Line gains, absorption poles and the mix are smoothed per frame; the low cut is smoothed
//! at a control rate.

use super::common::{clean, core_accessors, frame_buffers, pole, Biquad, BiquadType, Core, DelayLine, Descriptor, ParameterInfo as P, Processor, Smoother, MAX_PARAMETERS, PARAMETER_LOG as LOG, PI};

const SIZE: usize = 0;
const DECAY: usize = 1;
const DAMPING: usize = 2;
const PREDELAY: usize = 3;
const LOWCUT: usize = 4;
const MIX: usize = 5;

const LINES: usize = 8;
const DIFFUSERS: usize = 4;
/// Shortest and longest line at full size, in seconds.
const SHORTEST: f64 = 0.020;
const LONGEST: f64 = 0.075;
/// The frequency at which the damping sets the decay time, in Hz.
const DAMPING_HZ: f64 = 5000.0;
const DIFFUSION: f64 = 0.5;
/// Length of the crossfade between two sets of line lengths, in seconds.
const FADE_SECONDS: f64 = 0.05;
const HADAMARD_SCALE: f64 = 0.35355339059327373; // 1/sqrt(8)
/// Signs of the lines in the left and the right output, and of the inputs into the lines.
const OUT_LEFT: [f64; LINES] = [1.0, 1.0, -1.0, -1.0, 1.0, 1.0, -1.0, -1.0];
const OUT_RIGHT: [f64; LINES] = [1.0, -1.0, -1.0, 1.0, 1.0, -1.0, -1.0, 1.0];
const INJECT: [f64; LINES] = [1.0, 1.0, -1.0, -1.0, 1.0, 1.0, -1.0, -1.0];

static PARAMETERS: [P; 6] = [
    P::new(c"size", c"Size", c"%", 0.0, 100.0, 50.0, 0),
    P::new(c"decay", c"Decay", c"s", 0.2, 20.0, 1.8, LOG),
    P::new(c"damping", c"Damping", c"%", 0.0, 100.0, 40.0, 0),
    P::new(c"predelay", c"Pre-Delay", c"ms", 0.0, 200.0, 10.0, 0),
    P::new(c"lowcut", c"Low Cut", c"Hz", 20.0, 500.0, 80.0, LOG),
    P::new(c"mix", c"Mix", c"%", 0.0, 100.0, 25.0, 0),
];

fn is_prime(n: usize) -> bool {
    if n < 4 {
        return n >= 2;
    }
    if n % 2 == 0 {
        return false;
    }
    let mut divisor = 3;
    while divisor * divisor <= n {
        if n % divisor == 0 {
            return false;
        }
        divisor += 2;
    }
    true
}

/// The smallest prime that is at least `from` and not in `used`.
fn next_free_prime(from: usize, used: &[usize]) -> usize {
    let mut candidate = from.max(2);
    while !is_prime(candidate) || used.contains(&candidate) {
        candidate += 1;
    }
    candidate
}

/// The line lengths in frames for a size of 0..1 (see the module documentation).
fn line_lengths(sample_rate: f64, size: f64) -> [usize; LINES] {
    let scale = 0.3 + 0.7 * size;
    let mut lengths = [0usize; LINES];
    for i in 0..LINES {
        let seconds = SHORTEST * (LONGEST / SHORTEST).powf(i as f64 / (LINES - 1) as f64) * scale;
        lengths[i] = next_free_prime((seconds * sample_rate).round() as usize, &lengths[..i]);
    }
    lengths
}

/// The all-pass delays in frames of channel 0 (left) or 1 (right).
fn diffuser_lengths(sample_rate: f64, channel: usize) -> [usize; DIFFUSERS] {
    const PHI: f64 = 1.6180339887498949;
    let mut lengths = [0usize; DIFFUSERS];
    for k in 0..DIFFUSERS {
        let milliseconds = PHI.powf((k + 1) as f64 + 0.5 * channel as f64);
        lengths[k] = next_free_prime((milliseconds * 0.001 * sample_rate).round() as usize, &lengths[..k]);
    }
    lengths
}

/// A Schroeder all-pass: `H(z) = (z^-M - c) / (1 - c z^-M)`.
struct Diffuser {
    data: Vec<f64>,
    position: usize,
}

impl Diffuser {
    fn new(length: usize) -> Self {
        Diffuser { data: vec![0.0; length.max(1)], position: 0 }
    }

    #[inline(always)]
    fn tick(&mut self, x: f64) -> f64 {
        let delayed = self.data[self.position];
        let y = delayed - DIFFUSION * x;
        self.data[self.position] = clean(x + DIFFUSION * y);
        self.position += 1;
        if self.position == self.data.len() {
            self.position = 0;
        }
        y
    }

    fn reset(&mut self) {
        self.data.fill(0.0);
        self.position = 0;
    }
}

/// The 8-point Walsh-Hadamard transform in place (unscaled).
#[inline(always)]
fn hadamard(v: &mut [f64; LINES]) {
    let mut span = 1;
    while span < LINES {
        let mut start = 0;
        while start < LINES {
            for i in start..start + span {
                let (a, b) = (v[i], v[i + span]);
                v[i] = a + b;
                v[i + span] = a - b;
            }
            start += 2 * span;
        }
        span *= 2;
    }
}

/// Feedback delay network reverb.
pub struct BasicReverb {
    core: Core,
    predelay_left: DelayLine,
    predelay_right: DelayLine,
    /// The pre-delay in frames in use and being faded in, and the progress of that fade.
    predelay: usize,
    predelay_next: usize,
    predelay_fading: bool,
    predelay_fade: f64,
    low_cut: [Biquad; 2],
    low_cut_hz: Smoother,
    low_cut_applied: f64,
    countdown: u32,
    interval: u32,
    control_pole: f64,
    diffusers: [[Diffuser; DIFFUSERS]; 2],
    /// The eight lines, all of the same allocated size, written at one index.
    lines: [Vec<f64>; LINES],
    write: usize,
    /// Line lengths in use and being faded in.
    current: [usize; LINES],
    next: [usize; LINES],
    fading: bool,
    fade: f64,
    fade_step: f64,
    /// False until the first frame after a reset, which takes its lengths without a fade.
    primed: bool,
    /// The line lengths the size asks for, and the size they were computed for.
    wanted: [usize; LINES],
    wanted_size: f64,
    /// The decay and damping the absorption targets were last computed for.
    computed: [f64; 2],
    /// Per line: gain times (1 - pole), and the pole, of the absorption filter.
    gain_target: [f64; LINES],
    pole_target: [f64; LINES],
    gain: [Smoother; LINES],
    pole: [Smoother; LINES],
    absorb: [f64; LINES],
    mix: Smoother,
    frame_pole: f64,
}

impl BasicReverb {
    pub fn new(sample_rate: f64) -> Self {
        let interval = (sample_rate / 3000.0).round().max(1.0) as u32;
        // The longest line at full size, with room for the step up to the next free prime.
        let line_size = (LONGEST * sample_rate).ceil() as usize + 256;
        let predelay_size = (PARAMETERS[PREDELAY].maximum * 0.001 * sample_rate).ceil() as usize + 8;
        let diffusers = |channel: usize| {
            let lengths = diffuser_lengths(sample_rate, channel);
            std::array::from_fn(|k| Diffuser::new(lengths[k]))
        };
        BasicReverb {
            core: Core::new(sample_rate),
            predelay_left: DelayLine::new(predelay_size),
            predelay_right: DelayLine::new(predelay_size),
            predelay: 0,
            predelay_next: 0,
            predelay_fading: false,
            predelay_fade: 0.0,
            low_cut: [Biquad::default(); 2],
            low_cut_hz: Smoother::default(),
            low_cut_applied: f64::NAN,
            countdown: 0,
            interval,
            control_pole: pole(20.0, sample_rate / interval as f64),
            diffusers: [diffusers(0), diffusers(1)],
            lines: std::array::from_fn(|_| vec![0.0; line_size]),
            write: 0,
            current: [1; LINES],
            next: [1; LINES],
            fading: false,
            fade: 0.0,
            fade_step: 1.0 / (FADE_SECONDS * sample_rate).max(1.0),
            primed: false,
            wanted: [1; LINES],
            wanted_size: f64::NAN,
            computed: [f64::NAN; 2],
            gain_target: [0.0; LINES],
            pole_target: [0.0; LINES],
            gain: [Smoother::default(); LINES],
            pole: [Smoother::default(); LINES],
            absorb: [0.0; LINES],
            mix: Smoother::default(),
            frame_pole: pole(20.0, sample_rate),
        }
    }

    /// The absorption filter of every line for the lengths the network is moving to.
    fn absorption(&mut self, lengths: &[usize; LINES], decay: f64, damping: f64) {
        let sr = self.core.sr;
        let ratio = 10f64.powf(-damping * 0.01);
        let cosine = (2.0 * PI * DAMPING_HZ / sr).cos();
        for i in 0..LINES {
            let gain = 10f64.powf(-3.0 * lengths[i] as f64 / (decay * sr));
            // The extra loss wanted at DAMPING_HZ, as a gain, and the pole that gives it.
            let loss = gain.powf(1.0 / ratio - 1.0);
            let k = loss * loss;
            let pole = if k < 1.0 - 1e-12 {
                let p = 1.0 - k * cosine;
                let q = 1.0 - k;
                ((p - (p * p - q * q).max(0.0).sqrt()) / q).clamp(0.0, 0.999)
            } else {
                0.0
            };
            self.gain_target[i] = gain * (1.0 - pole);
            self.pole_target[i] = pole;
        }
    }

    #[inline(always)]
    fn line_tap(&self, line: usize, delay: usize) -> f64 {
        let data = &self.lines[line];
        let mut index = self.write + data.len() - delay;
        if index >= data.len() {
            index -= data.len();
        }
        data[index]
    }
}

impl Processor for BasicReverb {
    core_accessors!(core);

    fn process(&mut self, left: &mut [f32], right: &mut [f32], sidechain_left: Option<&[f32]>, sidechain_right: Option<&[f32]>) {
        let (left, right, _, _) = frame_buffers(left, right, sidechain_left, sidechain_right);
        let value = |index: usize| PARAMETERS[index].in_range(self.core.p[index]);
        let (size, decay, damping) = (value(SIZE) * 0.01, value(DECAY), value(DAMPING));
        let predelay = (value(PREDELAY) * 0.001 * self.core.sr).round() as usize;
        let low_cut = value(LOWCUT);
        let mix = value(MIX) * 0.01;
        let line_size = self.lines[0].len();
        if !(size == self.wanted_size) {
            self.wanted_size = size;
            self.wanted = line_lengths(self.core.sr, size);
            for length in &mut self.wanted {
                *length = (*length).min(line_size - 1);
            }
        }
        if !self.primed {
            self.primed = true;
            self.current = self.wanted;
            self.predelay = predelay;
        }
        if !(decay == self.computed[0] && damping == self.computed[1]) {
            self.computed = [decay, damping];
            let lengths = if self.fading { self.next } else { self.current };
            self.absorption(&lengths, decay, damping);
        }
        let smoothing = self.frame_pole;
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            if self.countdown == 0 {
                self.countdown = self.interval;
                let hz = self.low_cut_hz.tick(low_cut, self.control_pole);
                if !(hz == self.low_cut_applied) {
                    self.low_cut_applied = hz;
                    self.low_cut[0].set(BiquadType::HighPass, hz, std::f64::consts::FRAC_1_SQRT_2, 0.0, self.core.sr);
                    let from = self.low_cut[0];
                    let to = &mut self.low_cut[1];
                    (to.b0, to.b1, to.b2, to.a1, to.a2) = (from.b0, from.b1, from.b2, from.a1, from.a2);
                }
            }
            self.countdown -= 1;
            if !self.fading && self.wanted != self.current {
                // New line lengths: fade to them, with the absorption that fits them.
                self.fading = true;
                self.next = self.wanted;
                self.fade = 0.0;
                let lengths = self.next;
                self.absorption(&lengths, decay, damping);
            }
            let (in_left, in_right) = (*l as f64, *r as f64);
            // Pre-delay, low cut and diffusion of each input channel.
            self.predelay_left.push(in_left);
            self.predelay_right.push(in_right);
            if !self.predelay_fading && predelay != self.predelay {
                self.predelay_fading = true;
                self.predelay_next = predelay;
                self.predelay_fade = 0.0;
            }
            // (The line's read counts from 1: the frame just pushed.)
            let delay = (1 + self.predelay) as f64;
            let (mut delayed_left, mut delayed_right) = (self.predelay_left.read(delay), self.predelay_right.read(delay));
            if self.predelay_fading {
                self.predelay_fade += self.fade_step;
                let delay = (1 + self.predelay_next) as f64;
                let (new_left, new_right) = (self.predelay_left.read(delay), self.predelay_right.read(delay));
                if self.predelay_fade >= 1.0 {
                    self.predelay_fading = false;
                    self.predelay = self.predelay_next;
                    (delayed_left, delayed_right) = (new_left, new_right);
                } else {
                    delayed_left += (new_left - delayed_left) * self.predelay_fade;
                    delayed_right += (new_right - delayed_right) * self.predelay_fade;
                }
            }
            let mut feed_left = self.low_cut[0].tick(delayed_left);
            let mut feed_right = self.low_cut[1].tick(delayed_right);
            for k in 0..DIFFUSERS {
                feed_left = self.diffusers[0][k].tick(feed_left);
                feed_right = self.diffusers[1][k].tick(feed_right);
            }
            // The line outputs, through their absorption filters.
            if self.fading {
                self.fade += self.fade_step;
                if self.fade >= 1.0 {
                    self.fading = false;
                    self.current = self.next;
                }
            }
            let mut v = [0.0f64; LINES];
            let (mut wet_left, mut wet_right) = (0.0, 0.0);
            for i in 0..LINES {
                let mut tap = self.line_tap(i, self.current[i]);
                if self.fading {
                    tap += (self.line_tap(i, self.next[i]) - tap) * self.fade;
                }
                let gain = self.gain[i].tick(self.gain_target[i], smoothing);
                let feedback = self.pole[i].tick(self.pole_target[i], smoothing);
                self.absorb[i] = clean(gain * tap + feedback * self.absorb[i]);
                v[i] = self.absorb[i];
                wet_left += OUT_LEFT[i] * v[i];
                wet_right += OUT_RIGHT[i] * v[i];
            }
            // Back into the lines through the mixing matrix, with the diffused input.
            hadamard(&mut v);
            for i in 0..LINES {
                let feed = if i % 2 == 0 { feed_left } else { feed_right };
                self.lines[i][self.write] = clean(v[i] * HADAMARD_SCALE + 0.5 * INJECT[i] * feed);
            }
            self.write += 1;
            if self.write == line_size {
                self.write = 0;
            }
            let mix = self.mix.tick(mix, smoothing);
            *l = (in_left + (0.5 * wet_left - in_left) * mix) as f32;
            *r = (in_right + (0.5 * wet_right - in_right) * mix) as f32;
        }
    }

    fn settle(&mut self) {
        self.low_cut_hz.settle();
        self.countdown = 0;
        for smoother in self.gain.iter_mut().chain(self.pole.iter_mut()) {
            smoother.settle();
        }
        self.mix.settle();
    }

    fn reset(&mut self) {
        self.predelay_left.reset();
        self.predelay_right.reset();
        self.predelay_fading = false;
        self.predelay_fade = 0.0;
        for filter in &mut self.low_cut {
            filter.reset();
        }
        self.low_cut_hz.reset();
        self.low_cut_applied = f64::NAN;
        self.countdown = 0;
        for channel in &mut self.diffusers {
            for diffuser in channel {
                diffuser.reset();
            }
        }
        for line in &mut self.lines {
            line.fill(0.0);
        }
        self.write = 0;
        self.fading = false;
        self.fade = 0.0;
        self.primed = false;
        self.computed = [f64::NAN; 2];
        for i in 0..LINES {
            self.gain[i].reset();
            self.pole[i].reset();
        }
        self.absorb = [0.0; LINES];
        self.mix.reset();
    }

    fn tail(&self) -> f64 {
        tail_seconds(PARAMETERS[DECAY].maximum, PARAMETERS[PREDELAY].maximum)
    }

    fn tail_for_parameters(&self, values: &[f64; MAX_PARAMETERS], tempo: f64) -> f64 {
        tail(self.core.sr, values, tempo)
    }
}

/// Until the tail is 90 dB down (one and a half decay times), after the pre-delay.
fn tail_seconds(decay: f64, predelay_ms: f64) -> f64 {
    predelay_ms * 0.001 + 1.5 * decay + 0.2
}

fn tail(_: f64, values: &[f64; MAX_PARAMETERS], _: f64) -> f64 {
    tail_seconds(PARAMETERS[DECAY].in_range(values[DECAY]), PARAMETERS[PREDELAY].in_range(values[PREDELAY]))
}

static DESCRIPTORS: [Descriptor; 1] = [Descriptor::new(c"basicreverb", c"Basic Reverb", c"Basic", 0, &PARAMETERS, |sample_rate, _| Box::new(BasicReverb::new(sample_rate)), tail)];

/// The catalogue entry of the reverb.
pub fn descriptors() -> &'static [Descriptor] {
    &DESCRIPTORS
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn line_and_diffuser_lengths_follow_the_rule_and_are_distinct_primes() {
        for sample_rate in [8_000.0, 22_050.0, 44_100.0, 48_000.0, 96_000.0, 192_000.0, 384_000.0] {
            let reverb = BasicReverb::new(sample_rate);
            for size in [0.0, 0.25, 0.5, 0.77, 1.0] {
                let lengths = line_lengths(sample_rate, size);
                assert!(lengths.iter().all(|length| is_prime(*length)) && lengths.windows(2).all(|pair| pair[0] < pair[1]), "{sample_rate} Hz, size {size}: {lengths:?}");
                assert!(lengths[LINES - 1] < reverb.lines[0].len(), "the longest line fits its buffer");
                for i in 0..LINES {
                    let seconds = SHORTEST * (LONGEST / SHORTEST).powf(i as f64 / 7.0) * (0.3 + 0.7 * size);
                    let exact = seconds * sample_rate;
                    // The next prime is never far: within 1 % or a few frames of the rule's length.
                    assert!(lengths[i] as f64 >= exact - 0.5 && (lengths[i] as f64) < exact * 1.01 + 40.0, "{sample_rate} Hz, size {size}, line {i}: {} for {exact:.1}", lengths[i]);
                }
            }
            let (left, right) = (diffuser_lengths(sample_rate, 0), diffuser_lengths(sample_rate, 1));
            assert!(left.iter().chain(&right).all(|length| is_prime(*length)));
            assert!(left.iter().all(|length| !right.contains(length)), "{sample_rate} Hz: {left:?} and {right:?}");
        }
        println!("48 kHz, size 50 %: lines {:?}, diffusers {:?} and {:?}", line_lengths(48_000.0, 0.5), diffuser_lengths(48_000.0, 0), diffuser_lengths(48_000.0, 1));
        assert!([2, 3, 5, 7, 11, 13, 7919].iter().all(|n| is_prime(*n)) && [0, 1, 4, 9, 15, 7917].iter().all(|n| !is_prime(*n)));
        assert_eq!(next_free_prime(14, &[17]), 19);
    }

    #[test]
    fn the_mixing_matrix_is_orthogonal() {
        // Columns of the scaled Hadamard matrix: unit length, and at right angles to each other.
        let column = |index: usize| {
            let mut v = [0.0; LINES];
            v[index] = 1.0;
            hadamard(&mut v);
            v.map(|x| x * HADAMARD_SCALE)
        };
        for a in 0..LINES {
            for b in 0..LINES {
                let dot: f64 = column(a).iter().zip(column(b)).map(|(x, y)| x * y).sum();
                assert!((dot - if a == b { 1.0 } else { 0.0 }).abs() < 1e-12, "columns {a} and {b}: {dot}");
            }
        }
        let dot: f64 = OUT_LEFT.iter().zip(OUT_RIGHT).map(|(x, y)| x * y).sum();
        assert_eq!(dot, 0.0, "the two output patterns are at right angles");
    }
}
