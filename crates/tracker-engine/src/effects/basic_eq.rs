//! Basic EQ: a low shelf, two peaking bands and a high shelf in series, then an output gain.
//!
//! The four sections are the biquads of Robert Bristow-Johnson's "Cookbook formulae for audio
//! EQ biquad filter coefficients" (the Audio EQ Cookbook): `lowShelf` and `highShelf` with
//! shelf slope S = 1 (the same as Q = 1/sqrt(2)) and `peakingEQ` with the Q of the band. They
//! run in transposed direct form II with double-precision coefficients and state
//! ([`Biquad`]). A band whose gain is 0 dB has identity coefficients, so the default setting
//! passes the signal bit for bit.
//!
//! Smoothing: every frequency, gain and Q moves to its target through a one-pole of 20 ms that
//! is ticked at a control rate of about 3 kHz (every `interval` frames, counted across
//! blocks, so the output does not depend on the block size); the coefficients are recomputed
//! at that rate while something moves and not at all once it has settled. The output gain is
//! smoothed per frame. Frequencies above 0.45 of the sample rate are held there.

use super::common::{core_accessors, db_gain, frame_buffers, pole, Biquad, BiquadType, Core, Descriptor, ParameterInfo as P, Processor, Smoother, MAX_PARAMETERS, PARAMETER_LOG as LOG};

/// Parameters of the four sections, in table order; the output gain follows them.
const SECTION_PARAMETERS: usize = 10;
const OUTPUT: usize = 10;
/// Shelf slope S = 1 in the cookbook's terms.
const SHELF_Q: f64 = std::f64::consts::FRAC_1_SQRT_2;

static PARAMETERS: [P; 11] = [
    P::new(c"low_freq", c"Low Freq", c"Hz", 20.0, 500.0, 100.0, LOG),
    P::new(c"low_gain", c"Low Gain", c"dB", -18.0, 18.0, 0.0, 0),
    P::new(c"mid1_freq", c"Mid 1 Freq", c"Hz", 80.0, 12000.0, 400.0, LOG),
    P::new(c"mid1_gain", c"Mid 1 Gain", c"dB", -18.0, 18.0, 0.0, 0),
    P::new(c"mid1_q", c"Mid 1 Q", c"", 0.3, 8.0, 1.0, LOG),
    P::new(c"mid2_freq", c"Mid 2 Freq", c"Hz", 80.0, 12000.0, 2500.0, LOG),
    P::new(c"mid2_gain", c"Mid 2 Gain", c"dB", -18.0, 18.0, 0.0, 0),
    P::new(c"mid2_q", c"Mid 2 Q", c"", 0.3, 8.0, 1.0, LOG),
    P::new(c"high_freq", c"High Freq", c"Hz", 1000.0, 18000.0, 8000.0, LOG),
    P::new(c"high_gain", c"High Gain", c"dB", -18.0, 18.0, 0.0, 0),
    P::new(c"output", c"Output", c"dB", -18.0, 18.0, 0.0, 0),
];

/// Four-band equalizer.
pub struct BasicEq {
    core: Core,
    /// `[channel][section]`: low shelf, peak, peak, high shelf.
    filters: [[Biquad; 4]; 2],
    /// The smoothed section parameters and the values the coefficients were last made from.
    smooth: [Smoother; SECTION_PARAMETERS],
    applied: [f64; SECTION_PARAMETERS],
    output: Smoother,
    /// Frames until the next control tick, and frames between ticks.
    countdown: u32,
    interval: u32,
    control_pole: f64,
    frame_pole: f64,
}

impl BasicEq {
    pub fn new(sample_rate: f64) -> Self {
        let interval = (sample_rate / 3000.0).round().max(1.0) as u32;
        BasicEq {
            core: Core::new(sample_rate),
            filters: [[Biquad::default(); 4]; 2],
            smooth: [Smoother::default(); SECTION_PARAMETERS],
            applied: [f64::NAN; SECTION_PARAMETERS],
            output: Smoother::default(),
            countdown: 0,
            interval,
            control_pole: pole(20.0, sample_rate / interval as f64),
            frame_pole: pole(20.0, sample_rate),
        }
    }

    /// One control tick: moves the section parameters and, if any moved, the coefficients.
    fn control(&mut self, targets: &[f64; SECTION_PARAMETERS]) {
        let mut moved = false;
        for i in 0..SECTION_PARAMETERS {
            let value = self.smooth[i].tick(targets[i], self.control_pole);
            if !(value == self.applied[i]) {
                self.applied[i] = value;
                moved = true;
            }
        }
        if !moved {
            return;
        }
        let (v, sr) = (&self.applied, self.core.sr);
        let sections = &mut self.filters[0];
        sections[0].set(BiquadType::LowShelf, v[0], SHELF_Q, v[1], sr);
        sections[1].set(BiquadType::Peak, v[2], v[4], v[3], sr);
        sections[2].set(BiquadType::Peak, v[5], v[7], v[6], sr);
        sections[3].set(BiquadType::HighShelf, v[8], SHELF_Q, v[9], sr);
        for i in 0..4 {
            let from = self.filters[0][i];
            let to = &mut self.filters[1][i];
            (to.b0, to.b1, to.b2, to.a1, to.a2) = (from.b0, from.b1, from.b2, from.a1, from.a2);
        }
    }
}

impl Processor for BasicEq {
    core_accessors!(core);

    fn process(&mut self, left: &mut [f32], right: &mut [f32], sidechain_left: Option<&[f32]>, sidechain_right: Option<&[f32]>) {
        let (left, right, _, _) = frame_buffers(left, right, sidechain_left, sidechain_right);
        let mut targets = [0.0; SECTION_PARAMETERS];
        for i in 0..SECTION_PARAMETERS {
            targets[i] = PARAMETERS[i].in_range(self.core.p[i]);
        }
        let output = db_gain(PARAMETERS[OUTPUT].in_range(self.core.p[OUTPUT]));
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            if self.countdown == 0 {
                self.countdown = self.interval;
                self.control(&targets);
            }
            self.countdown -= 1;
            let gain = self.output.tick(output, self.frame_pole);
            let (mut a, mut b) = (*l as f64, *r as f64);
            for section in 0..4 {
                a = self.filters[0][section].tick(a);
                b = self.filters[1][section].tick(b);
            }
            *l = (a * gain) as f32;
            *r = (b * gain) as f32;
        }
    }

    fn settle(&mut self) {
        for smoother in &mut self.smooth {
            smoother.settle();
        }
        self.output.settle();
        self.countdown = 0;
    }

    fn reset(&mut self) {
        for channel in &mut self.filters {
            for section in channel {
                section.reset();
            }
        }
        for smoother in &mut self.smooth {
            smoother.reset();
        }
        self.applied = [f64::NAN; SECTION_PARAMETERS];
        self.output.reset();
        self.countdown = 0;
    }
}

fn no_tail(_: f64, _: &[f64; MAX_PARAMETERS], _: f64) -> f64 {
    0.0
}

static DESCRIPTORS: [Descriptor; 1] = [Descriptor::new(c"basiceq", c"Basic EQ", c"Basic", 0, &PARAMETERS, |sample_rate, _| Box::new(BasicEq::new(sample_rate)), no_tail)];

/// The catalogue entry of the equalizer.
pub fn descriptors() -> &'static [Descriptor] {
    &DESCRIPTORS
}
