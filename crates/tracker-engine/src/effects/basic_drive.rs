//! Basic Drive: a waveshaper with three curves and a tube stage, run at twice the sample rate.
//!
//! ```text
//! in -> drive gain -> x2 up (half-band FIR) -> shaper -> half-band FIR -> x2 down
//!    -> DC removal (asymmetric curve, tube) -> sag (tube) -> tone low-pass -> output gain
//!    -> mix with delayed in
//! ```
//!
//! Curves, with `u` the driven signal (see the chapters on nonlinear processing in Zölzer's
//! DAFX and J. O. Smith's "Physical Audio Signal Processing"):
//!
//! * Soft: `tanh(u)`;
//! * Hard: `u` limited to -1..1;
//! * Asymmetric: a tanh with a bias, `(tanh(u + 0.4) - tanh(0.4)) / (1 + tanh(0.4))`, which
//!   passes through zero, reaches -1 on one side and about 0.45 on the other, and so adds
//!   even harmonics. Its offset under drive is removed after the shaper by subtracting a
//!   10 Hz one-pole average of the signal (a first-order DC blocker); for the two symmetric
//!   curves that subtraction is switched off, so they are not touched by it.
//!
//! Tube (a switch, added in 0.2.3 as a parameter of its own behind the others so that the
//! saved values of Shape keep their meaning): the curve of the Shape is replaced by a
//! single triode stage in its simplest textbook form. The plate current of a triode follows the
//! three-halves power of the grid voltage (the Child-Langmuir law) down to cutoff, where it is
//! zero; a grid driven positive draws current and is held back. The stage here is biased
//! the usual way, midway between cutoff and the point where its grid conducts. With `u` the
//! driven signal:
//!
//! ```text
//! g = u                     for u <= 0     (the grid follows the signal)
//!     1.5 tanh(u / 1.5)     for u > 0      (grid conduction: the swing is held below 1.5)
//! y = (1 + g/1.5)^1.5 - 1   for g > -1.5, and -1 below (cutoff)
//! ```
//!
//! `y` passes through zero with a slope of 1 and bends from the first millivolt (`u + u^2/6`
//! for small `u`: a second harmonic that grows with the level, which is what a triode stage is
//! known for). It runs softly into cutoff at -1 on one side and is held at `2^1.5 - 1`, about
//! 1.83, on the side of the grid: the two halves of the wave are rounded off differently at
//! every level, so the second harmonic rises steadily to about a tenth of the fundamental
//! before both halves are flat. Driven hard, the stage is about 3 dB louder than the Soft
//! curve. Its offset is removed like that of the asymmetric curve. See J. Pakarinen and
//! D. T. Yeh, "A Review of Digital Techniques for Modeling Vacuum-Tube Guitar Amplifiers",
//! Computer Music Journal 33(2), 2009, for the stage, its grid conduction and what follows
//! here; N. Koren, "Improved Vacuum Tube Models for SPICE Simulations", Glass Audio 8(5),
//! 1996, for the three-halves law in circuit models; Zölzer's DAFX (nonlinear processing,
//! valve simulation) for asymmetric soft clipping as the mark of a tube stage.
//!
//! Sag (with Tube): a loud signal draws more current than the power supply of a tube amplifier
//! can deliver at once, its voltage sinks, and the stage gets quieter until the supply has
//! recovered; players know it as the compression of a rectifier tube. Here a follower of the
//! level of the stage's output (20 ms up, 200 ms down) is the load, and the output is divided
//! by `1 + sag * load`: at 100 % a stage driven into both limits loses about 7 dB, a quiet
//! one next to nothing. At 0 % the division is by exactly 1. Each channel has its own supply.
//!
//! Oversampling: the shaper makes harmonics above half the sample rate, which would fold
//! back. Both rate changes use one linear-phase half-band low-pass, a windowed sinc
//! (`h[n] = sinc((n - c)/2)/2` under a Kaiser window, beta = 7, 63 taps: flat to 0.4 of the
//! sample rate and 74 dB down from 0.6 of it; see J. O. Smith, "Spectral Audio Signal
//! Processing", on the window method and the Kaiser window). Every second tap of a half-band filter is zero and the centre tap is
//! 1/2, so each rate change costs 32 multiplications. Harmonics that the doubled rate itself
//! cannot hold (above the original sample rate) still fold; a x2 design lowers aliasing, it
//! does not remove it.
//!
//! The two filters delay the signal by 31 frames, which is reported as latency (the mixer
//! compensates); the dry signal of the mix is delayed by the same amount. The tone filter is
//! a second-order Butterworth low-pass built as a trapezoidal state-variable filter
//! (V. Zavalishin, "The Art of VA Filter Design"; A. Simper, "Linear Trapezoidal Integrated
//! State Variable Filter"), a form that stays well behaved while its cutoff moves; cutoffs
//! above 0.45 of the sample rate are held there. It shifts the phase of the wet signal, so
//! at a mix below 100 % the top octaves of the wet and the dry signal are not quite in phase.
//! Gains, curve weights and the mix are smoothed per frame, the tone frequency (on a
//! logarithmic scale) at a control rate; switching the curve crossfades.

use super::common::{clamp, clean, core_accessors, db_gain, fast_tanh, frame_buffers, max, pole, select, Core, Descriptor, Label, ParameterInfo as P, Processor, Smoother, MAX_PARAMETERS, PARAMETER_INTEGER as INTEGER, PARAMETER_LOG as LOG, PARAMETER_TOGGLE as TOGGLE, PI};

const DRIVE: usize = 0;
const SHAPE: usize = 1;
const TONE: usize = 2;
const OUTPUT: usize = 3;
const MIX: usize = 4;
const TUBE: usize = 5;
const SAG: usize = 6;

/// Taps of the half-band filter (4k + 3) and its centre; the centre is also the latency.
const TAPS: usize = 63;
const CENTRE: usize = (TAPS - 1) / 2;
/// The non-zero taps beside the centre: the even-numbered ones.
const HALF: usize = (TAPS + 1) / 2;
const KAISER_BETA: f64 = 7.0;
/// History length (a power of two above `HALF`) and its index mask.
const HISTORY: usize = 64;
const MASK: usize = HISTORY - 1;
/// Bias of the asymmetric curve.
const BIAS: f64 = 0.4;
/// The tube stage: the grid voltage (in units of the driven signal) below the working point at
/// which the plate current is cut off, the one above it at which the grid conducts, and the
/// time constants in ms of the sagging supply.
const CUTOFF: f64 = 1.5;
const GRID: f64 = 1.5;
const SAG_ATTACK: f64 = 20.0;
const SAG_RELEASE: f64 = 200.0;

static SHAPES: [Label; 3] = [Label::new(c"Soft"), Label::new(c"Hard"), Label::new(c"Asymmetric")];

static PARAMETERS: [P; 7] = [
    P::new(c"drive", c"Drive", c"dB", 0.0, 36.0, 0.0, 0),
    P::choice(c"shape", c"Shape", c"", 0.0, 2.0, 0.0, INTEGER, &SHAPES),
    P::new(c"tone", c"Tone", c"Hz", 500.0, 20000.0, 20000.0, LOG),
    P::new(c"output", c"Output", c"dB", -24.0, 12.0, 0.0, 0),
    P::new(c"mix", c"Mix", c"%", 0.0, 100.0, 100.0, 0),
    P::new(c"tube", c"Tube", c"", 0.0, 1.0, 0.0, TOGGLE),
    P::new(c"sag", c"Sag", c"%", 0.0, 100.0, 0.0, 0),
];

/// The modified Bessel function of the first kind, order 0 (its power series).
fn bessel_i0(x: f64) -> f64 {
    let (mut sum, mut term) = (1.0, 1.0);
    let quarter = x * x / 4.0;
    for k in 1..60 {
        term *= quarter / (k * k) as f64;
        sum += term;
        if term < sum * 1e-17 {
            break;
        }
    }
    sum
}

/// The even-numbered taps `h[0], h[2], ... h[62]` of the half-band low-pass, scaled so that
/// they add up to 1/2 (with the centre tap of 1/2 the gain at DC is 1).
fn half_band_taps() -> [f64; HALF] {
    let mut taps = [0.0; HALF];
    let mut sum = 0.0;
    for j in 0..HALF {
        let offset = (2 * j) as f64 - CENTRE as f64;
        let x = PI * offset / 2.0;
        let position = offset / CENTRE as f64;
        let window = bessel_i0(KAISER_BETA * (1.0 - position * position).max(0.0).sqrt()) / bessel_i0(KAISER_BETA);
        taps[j] = 0.5 * x.sin() / x * window;
        sum += taps[j];
    }
    for tap in &mut taps {
        *tap *= 0.5 / sum;
    }
    taps
}

/// The histories of one channel: the input, and the shaped signal split into its even and
/// odd frames at the doubled rate.
#[derive(Clone)]
struct Channel {
    input: [f64; HISTORY],
    even: [f64; HISTORY],
    odd: [f64; HISTORY],
    dry: [f64; HISTORY],
    /// The 10 Hz average of the shaped signal.
    offset: f64,
    /// The two integrator states of the tone filter.
    tone: [f64; 2],
    /// The load on the tube stage's supply: the followed level of its output.
    load: f64,
}

impl Channel {
    fn new() -> Self {
        Channel { input: [0.0; HISTORY], even: [0.0; HISTORY], odd: [0.0; HISTORY], dry: [0.0; HISTORY], offset: 0.0, tone: [0.0; 2], load: 0.0 }
    }
}

/// The curve weights of one frame.
#[derive(Clone, Copy)]
struct Curve {
    soft: f64,
    hard: f64,
    asymmetric: f64,
    /// How much of the tube stage replaces the three curves above (0 to 1).
    tube: f64,
}

/// The triode stage: three-halves law with cutoff at `-CUTOFF`, the positive grid held by its
/// own conduction (see the module comment).
#[inline(always)]
fn tube_stage(u: f64) -> f64 {
    let grid = select(u > 0.0, GRID * fast_tanh(u / GRID), u);
    let current = max(1.0 + grid / CUTOFF, 0.0);
    current * current.sqrt() - 1.0
}

impl Curve {
    #[inline(always)]
    fn shape(&self, u: f64) -> f64 {
        let mut y = 0.0;
        if self.soft > 0.0 {
            y += self.soft * fast_tanh(u);
        }
        if self.hard > 0.0 {
            y += self.hard * clamp(u, -1.0, 1.0);
        }
        if self.asymmetric > 0.0 {
            let bias = fast_tanh(BIAS);
            y += self.asymmetric * (fast_tanh(u + BIAS) - bias) / (1.0 + bias);
        }
        if self.tube > 0.0 {
            y += self.tube * (tube_stage(u) - y);
        }
        y
    }
}

/// Oversampled waveshaper.
pub struct BasicDrive {
    core: Core,
    taps: [f64; HALF],
    channels: [Channel; 2],
    position: usize,
    drive: Smoother,
    weights: [Smoother; 3],
    output: Smoother,
    mix: Smoother,
    tube: Smoother,
    sag: Smoother,
    /// The natural logarithm of the tone frequency, smoothed, the value the coefficients were
    /// made from, and the coefficients `a1, a2, a3` of the state-variable filter.
    tone_log: Smoother,
    tone_applied: f64,
    tone: [f64; 3],
    countdown: u32,
    interval: u32,
    control_pole: f64,
    frame_pole: f64,
    weight_pole: f64,
    offset_rate: f64,
    sag_attack: f64,
    sag_release: f64,
}

impl BasicDrive {
    pub fn new(sample_rate: f64) -> Self {
        let interval = (sample_rate / 3000.0).round().max(1.0) as u32;
        BasicDrive {
            core: Core::new(sample_rate),
            taps: half_band_taps(),
            channels: [Channel::new(), Channel::new()],
            position: 0,
            drive: Smoother::default(),
            weights: [Smoother::default(); 3],
            output: Smoother::default(),
            mix: Smoother::default(),
            tube: Smoother::default(),
            sag: Smoother::default(),
            tone_log: Smoother::default(),
            tone_applied: f64::NAN,
            tone: [0.0; 3],
            countdown: 0,
            interval,
            // A 5 ms time constant: a step has settled (to 1 %) after about 20 ms. (20 ms
            // until 0.2.0, which took 100 ms to settle: an automated step was heard gliding.)
            control_pole: pole(5.0, sample_rate / interval as f64),
            frame_pole: pole(5.0, sample_rate),
            weight_pole: pole(10.0, sample_rate),
            offset_rate: 1.0 - (-2.0 * PI * 10.0 / sample_rate).exp(),
            sag_attack: 1.0 - pole(SAG_ATTACK, sample_rate),
            sag_release: 1.0 - pole(SAG_RELEASE, sample_rate),
        }
    }
}

/// One frame of one channel through the oversampled shaper: `driven` in, the shaped signal
/// back at the original rate out, 31 frames later.
#[inline(always)]
fn shape_frame(channel: &mut Channel, taps: &[f64; HALF], position: usize, driven: f64, curve: Curve) -> f64 {
    channel.input[position] = driven;
    // Up: the even output frame is the filtered input (twice the taps, for the gain lost to
    // the inserted zeros), the odd one is the input delayed by the centre tap.
    let mut up = 0.0;
    for j in 0..HALF {
        up += taps[j] * channel.input[(position + HISTORY - j) & MASK];
    }
    let even = curve.shape(2.0 * up);
    let odd = curve.shape(channel.input[(position + HISTORY - (CENTRE - 1) / 2) & MASK]);
    channel.even[position] = even;
    channel.odd[position] = odd;
    // Down: filter at the doubled rate and keep every second frame.
    let mut down = 0.5 * channel.odd[(position + HISTORY - (CENTRE + 1) / 2) & MASK];
    for j in 0..HALF {
        down += taps[j] * channel.even[(position + HISTORY - j) & MASK];
    }
    down
}

impl Processor for BasicDrive {
    core_accessors!(core);

    fn process(&mut self, left: &mut [f32], right: &mut [f32], sidechain_left: Option<&[f32]>, sidechain_right: Option<&[f32]>) {
        let (left, right, _, _) = frame_buffers(left, right, sidechain_left, sidechain_right);
        let value = |index: usize| PARAMETERS[index].in_range(self.core.p[index]);
        let drive = db_gain(value(DRIVE));
        let shape = value(SHAPE).round() as usize;
        let tone = value(TONE).ln();
        let output = db_gain(value(OUTPUT));
        let mix = value(MIX) * 0.01;
        let tube = if value(TUBE) >= 0.5 { 1.0 } else { 0.0 };
        let sag = value(SAG) * 0.01;
        let smoothing = self.frame_pole;
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            if self.countdown == 0 {
                self.countdown = self.interval;
                let log = self.tone_log.tick(tone, self.control_pole);
                if !(log == self.tone_applied) {
                    self.tone_applied = log;
                    let g = (PI * log.exp().min(0.45 * self.core.sr) / self.core.sr).tan();
                    let a1 = 1.0 / (1.0 + g * (g + std::f64::consts::SQRT_2));
                    self.tone = [a1, g * a1, g * g * a1];
                }
            }
            self.countdown -= 1;
            let drive = self.drive.tick(drive, smoothing);
            let curve = Curve {
                soft: self.weights[0].tick(if shape == 0 { 1.0 } else { 0.0 }, self.weight_pole),
                hard: self.weights[1].tick(if shape == 1 { 1.0 } else { 0.0 }, self.weight_pole),
                asymmetric: self.weights[2].tick(if shape == 2 { 1.0 } else { 0.0 }, self.weight_pole),
                tube: self.tube.tick(tube, self.weight_pole),
            };
            // How much of the offset is taken off, and how deep the supply sags under a full load.
            let unblocked = curve.asymmetric + curve.tube * (1.0 - curve.asymmetric);
            let sag = self.sag.tick(sag, smoothing) * curve.tube;
            let output = self.output.tick(output, smoothing);
            let mix = self.mix.tick(mix, smoothing);
            self.position = (self.position + 1) & MASK;
            let position = self.position;
            let [a1, a2, a3] = self.tone;
            let samples: [&mut f32; 2] = [l, r];
            for (channel, sample) in self.channels.iter_mut().zip(samples) {
                let input = *sample as f64;
                channel.dry[position] = input;
                let dry = channel.dry[(position + HISTORY - CENTRE) & MASK];
                let shaped = shape_frame(channel, &self.taps, position, input * drive, curve);
                channel.offset += self.offset_rate * (shaped - channel.offset);
                if channel.offset.abs() < 1e-30 {
                    channel.offset = 0.0;
                }
                let stage = shaped - unblocked * channel.offset;
                // The supply: its load follows the level of the stage, fast up and slowly down.
                let level = stage.abs();
                channel.load += select(level > channel.load, self.sag_attack, self.sag_release) * (level - channel.load);
                if channel.load < 1e-30 {
                    channel.load = 0.0;
                }
                let stage = stage / (1.0 + sag * channel.load);
                // The tone low-pass: one step of the state-variable filter.
                let v3 = stage - channel.tone[1];
                let v1 = a1 * channel.tone[0] + a2 * v3;
                let v2 = channel.tone[1] + a2 * channel.tone[0] + a3 * v3;
                channel.tone = [clean(2.0 * v1 - channel.tone[0]), clean(2.0 * v2 - channel.tone[1])];
                let wet = v2 * output;
                *sample = (dry + (wet - dry) * mix) as f32;
            }
        }
    }

    fn settle(&mut self) {
        self.drive.settle();
        for weight in &mut self.weights {
            weight.settle();
        }
        self.output.settle();
        self.mix.settle();
        self.tube.settle();
        self.sag.settle();
        self.tone_log.settle();
        self.countdown = 0;
    }

    fn reset(&mut self) {
        self.channels = [Channel::new(), Channel::new()];
        self.position = 0;
        self.drive.reset();
        for weight in &mut self.weights {
            weight.reset();
        }
        self.output.reset();
        self.mix.reset();
        self.tube.reset();
        self.sag.reset();
        self.tone_log.reset();
        self.tone_applied = f64::NAN;
        self.countdown = 0;
    }

    fn latency(&self) -> u32 {
        CENTRE as u32
    }
}

fn no_tail(_: f64, _: &[f64; MAX_PARAMETERS], _: f64) -> f64 {
    0.0
}

static DESCRIPTORS: [Descriptor; 1] = [Descriptor::new(c"basicdrive", c"Basic Drive", c"Basic", 0, &PARAMETERS, |sample_rate, _| Box::new(BasicDrive::new(sample_rate)), no_tail)];

/// The catalogue entry of the drive.
pub fn descriptors() -> &'static [Descriptor] {
    &DESCRIPTORS
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The half-band filter's gain in dB at a frequency given as a fraction of the doubled
    /// sample rate.
    fn response(taps: &[f64; HALF], frequency: f64) -> f64 {
        let w = 2.0 * PI * frequency;
        let (mut re, mut im) = (0.5 * (w * CENTRE as f64).cos(), -0.5 * (w * CENTRE as f64).sin());
        for j in 0..HALF {
            re += taps[j] * (w * (2 * j) as f64).cos();
            im -= taps[j] * (w * (2 * j) as f64).sin();
        }
        10.0 * (re * re + im * im).log10()
    }

    #[test]
    fn the_half_band_filter_is_flat_below_and_closed_above() {
        let taps = half_band_taps();
        assert!((taps.iter().sum::<f64>() - 0.5).abs() < 1e-15);
        assert!((0..HALF).all(|j| (taps[j] - taps[HALF - 1 - j]).abs() < 1e-15), "symmetric: linear phase");
        // As fractions of the doubled rate: 0.2 is 0.4 of the original rate (19.2 kHz at 48 kHz),
        // 0.25 the original Nyquist frequency, 0.3 is 0.6 of the original rate.
        let pass = (0..=200).map(|i| response(&taps, 0.2 * i as f64 / 200.0).abs()).fold(0.0, f64::max);
        let stop = (0..=200).map(|i| response(&taps, 0.3 + 0.2 * i as f64 / 200.0)).fold(f64::MIN, f64::max);
        println!("half-band filter: ripple {pass:.5} dB up to 0.4 fs, {:.2} dB at 0.5 fs, stop band {stop:.1} dB from 0.6 fs", response(&taps, 0.25));
        assert!(pass < 0.01, "pass band ripple {pass} dB");
        assert!((response(&taps, 0.25) + 6.02).abs() < 0.01, "half-band: -6 dB at a quarter of the rate");
        assert!(stop < -65.0, "stop band {stop} dB");
    }

    #[test]
    fn the_asymmetric_curve_passes_through_zero_and_is_bounded() {
        let curve = Curve { soft: 0.0, hard: 0.0, asymmetric: 1.0, tube: 0.0 };
        let bias = BIAS.tanh();
        assert!(curve.shape(0.0).abs() < 1e-12);
        assert!((curve.shape(-100.0) + 1.0).abs() < 1e-9 && (curve.shape(100.0) - (1.0 - bias) / (1.0 + bias)).abs() < 1e-9);
        let (soft, hard) = (Curve { soft: 1.0, hard: 0.0, asymmetric: 0.0, tube: 0.0 }, Curve { soft: 0.0, hard: 1.0, asymmetric: 0.0, tube: 0.0 });
        assert!((soft.shape(0.5) - 0.5f64.tanh()).abs() < 1e-11 && hard.shape(0.5) == 0.5 && hard.shape(-3.0) == -1.0);
    }

    #[test]
    fn the_tube_stage_has_unit_slope_at_zero_a_cutoff_and_a_held_grid() {
        assert_eq!(tube_stage(0.0), 0.0);
        assert!((tube_stage(1e9) - 1.8284).abs() < 1e-4);
        // Slope 1 and curvature 1/3 at zero (y = u + u^2/6 + ...), continuous through it.
        let h = 1e-4;
        assert!(((tube_stage(h) - tube_stage(-h)) / (2.0 * h) - 1.0).abs() < 1e-6);
        assert!(((tube_stage(h) + tube_stage(-h)) / (h * h) - 1.0 / 3.0).abs() < 1e-3);
        // Cutoff: exactly -1 from -1.5 down; the other side approaches 2^1.5 - 1.
        let ceiling = (1.0f64 + GRID / CUTOFF).powf(1.5) - 1.0;
        assert!(tube_stage(-CUTOFF) == -1.0 && tube_stage(-1e9) == -1.0 && (tube_stage(1e9) - ceiling).abs() < 1e-9);
        // Rising everywhere between the limits, and never outside them.
        let mut last = tube_stage(-CUTOFF);
        for i in 1..=1000 {
            let y = tube_stage(-CUTOFF + i as f64 * 0.005);
            assert!(y > last && y < ceiling, "at {}", -CUTOFF + i as f64 * 0.005);
            last = y;
        }
        // The tube switch replaces the curve of the Shape, whatever that is.
        let curve = Curve { soft: 0.0, hard: 1.0, asymmetric: 0.0, tube: 1.0 };
        assert!((curve.shape(0.7) - tube_stage(0.7)).abs() < 1e-15);
    }
}
