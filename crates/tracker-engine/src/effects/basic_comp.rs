//! Basic Compressor: a feed-forward compressor with a soft knee, working in the log domain.
//!
//! The design is the one recommended in D. Giannoulis, M. Massberg and J. D. Reiss, "Digital
//! Dynamic Range Compressor Design - A Tutorial and Analysis", J. Audio Eng. Soc. 60(6), 2012:
//!
//! 1. level: `x_G = 20 log10(max(|left|, |right|))`, one detector for both channels (stereo
//!    link), floored at -120 dB;
//! 2. gain computer with threshold T, ratio R and knee width W (their eq. 4):
//!    `y_G = x_G` below the knee, `x_G + (1/R - 1)(x_G - T + W/2)^2 / (2W)` inside it and
//!    `T + (x_G - T)/R` above it;
//! 3. the wanted reduction `x_G - y_G` goes through the smooth branching peak detector (their
//!    eq. 17): `y[n] = a_A y[n-1] + (1 - a_A) x[n]` while the reduction grows and the same
//!    with `a_R` while it shrinks, `a = exp(-1 / (time * sample rate))`. Attack and release
//!    are therefore time constants: after one attack time 63 % of a step in reduction is done;
//! 4. gain: make-up minus the smoothed reduction, back to linear, applied to both channels.
//!
//! The dry/wet mix blends the input with the compressed signal (parallel compression); the
//! two are in phase because there is no look-ahead. Threshold, ratio, knee, make-up and mix
//! are smoothed per frame over 20 ms.

use super::common::{clean, core_accessors, fast_db_gain, frame_buffers, pole, select, Core, Descriptor, ParameterInfo as P, Processor, Smoother, MAX_PARAMETERS, PARAMETER_LOG as LOG};

const THRESHOLD: usize = 0;
const RATIO: usize = 1;
const ATTACK: usize = 2;
const RELEASE: usize = 3;
const KNEE: usize = 4;
const MAKEUP: usize = 5;
const MIX: usize = 6;

static PARAMETERS: [P; 7] = [
    P::new(c"threshold", c"Threshold", c"dB", -60.0, 0.0, -18.0, 0),
    P::new(c"ratio", c"Ratio", c":1", 1.0, 20.0, 3.0, LOG),
    P::new(c"attack", c"Attack", c"ms", 0.1, 200.0, 10.0, LOG),
    P::new(c"release", c"Release", c"ms", 10.0, 2000.0, 150.0, LOG),
    P::new(c"knee", c"Knee", c"dB", 0.0, 24.0, 6.0, 0),
    P::new(c"makeup", c"Make-Up", c"dB", 0.0, 24.0, 0.0, 0),
    P::new(c"mix", c"Mix", c"%", 0.0, 100.0, 100.0, 0),
];

/// Feed-forward soft-knee compressor.
pub struct BasicCompressor {
    core: Core,
    /// The smoothed gain reduction in dB (0 or more).
    reduction: f64,
    threshold: Smoother,
    /// `1/R - 1`: the slope of the reduction above the threshold (0 for 1:1, towards -1).
    slope: Smoother,
    knee: Smoother,
    makeup: Smoother,
    mix: Smoother,
    frame_pole: f64,
}

impl BasicCompressor {
    pub fn new(sample_rate: f64) -> Self {
        BasicCompressor {
            core: Core::new(sample_rate),
            reduction: 0.0,
            threshold: Smoother::default(),
            slope: Smoother::default(),
            knee: Smoother::default(),
            makeup: Smoother::default(),
            mix: Smoother::default(),
            frame_pole: pole(20.0, sample_rate),
        }
    }
}

/// The static curve: how many dB a level `over` dB above the threshold is turned down
/// (`slope` is `1/R - 1`, `knee` the knee width in dB).
#[inline(always)]
fn reduction_for(over: f64, slope: f64, knee: f64) -> f64 {
    if 2.0 * over > knee {
        -slope * over
    } else if 2.0 * over >= -knee && knee > 0.0 {
        let into = over + 0.5 * knee;
        -slope * into * into / (2.0 * knee)
    } else {
        0.0
    }
}

impl Processor for BasicCompressor {
    core_accessors!(core);

    fn process(&mut self, left: &mut [f32], right: &mut [f32], sidechain_left: Option<&[f32]>, sidechain_right: Option<&[f32]>) {
        let (left, right, _, _) = frame_buffers(left, right, sidechain_left, sidechain_right);
        let value = |index: usize| PARAMETERS[index].in_range(self.core.p[index]);
        let threshold = value(THRESHOLD);
        let slope = 1.0 / value(RATIO) - 1.0;
        let knee = value(KNEE);
        let makeup = value(MAKEUP);
        let mix = value(MIX) * 0.01;
        let attack = pole(value(ATTACK), self.core.sr);
        let release = pole(value(RELEASE), self.core.sr);
        let smoothing = self.frame_pole;
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            let threshold = self.threshold.tick(threshold, smoothing);
            let slope = self.slope.tick(slope, smoothing);
            let knee = self.knee.tick(knee, smoothing);
            let makeup = self.makeup.tick(makeup, smoothing);
            let mix = self.mix.tick(mix, smoothing);
            let (a, b) = (*l as f64, *r as f64);
            let peak = a.abs().max(b.abs()).max(1e-6);
            let level = 20.0 * peak.log10();
            let wanted = reduction_for(level - threshold, slope, knee);
            let coefficient = select(wanted > self.reduction, attack, release);
            self.reduction = clean(coefficient * self.reduction + (1.0 - coefficient) * wanted);
            let gain = fast_db_gain(makeup - self.reduction);
            *l = (a + (a * gain - a) * mix) as f32;
            *r = (b + (b * gain - b) * mix) as f32;
        }
    }

    fn settle(&mut self) {
        self.threshold.settle();
        self.slope.settle();
        self.knee.settle();
        self.makeup.settle();
        self.mix.settle();
    }

    fn reset(&mut self) {
        self.reduction = 0.0;
        self.threshold.reset();
        self.slope.reset();
        self.knee.reset();
        self.makeup.reset();
        self.mix.reset();
    }
}

fn no_tail(_: f64, _: &[f64; MAX_PARAMETERS], _: f64) -> f64 {
    0.0
}

static DESCRIPTORS: [Descriptor; 1] =
    [Descriptor::new(c"basiccomp", c"Basic Compressor", c"Basic", 0, &PARAMETERS, |sample_rate, _| Box::new(BasicCompressor::new(sample_rate)), no_tail)];

/// The catalogue entry of the compressor.
pub fn descriptors() -> &'static [Descriptor] {
    &DESCRIPTORS
}
