//! Basic Delay: a stereo feedback delay with tempo sync, damping and a ping-pong mode.
//!
//! Two delay lines of the same length, one per channel (a recirculating delay as in
//! J. O. Smith, "Physical Audio Signal Processing", and Zölzer's DAFX chapter on delays):
//!
//! ```text
//! stereo:     line L <- in L + fb * LP(out L)        line R <- in R + fb * LP(out R)
//! ping-pong:  line L <- (in L + in R)/2 + fb * LP(out R)   line R <- fb * LP(out L)
//! ```
//!
//! `LP` is the damping: a one-pole low-pass `y += g (x - y)`, `g = 1 - exp(-2 pi f / fs)`,
//! in the feedback path only, so the first echo is as bright as the input and every later
//! one is darker. In ping-pong mode the echoes alternate left, right, left ..., each `fb`
//! times the one before. The two routings are blended while the mode switch moves.
//!
//! Time: free (1 ms to 2 s) or a note value at the song tempo (a bar is four quarter notes).
//! The delay is a whole number of frames, so the lines are read without interpolation and
//! repeats lose nothing. A synced time longer than the lines hold (4 s) is halved until it
//! fits. When the time changes the read tap does not move: a second tap at the new time is
//! faded in over 30 ms while the old one fades out (a linear crossfade), so there is no click
//! and no pitch glide; a further change waits for the fade to finish.
//!
//! Feedback, the damping coefficient, the mode and the mix are smoothed per frame (20 ms).

use super::common::{core_accessors, frame_buffers, pole, Core, Descriptor, Label, ParameterInfo as P, Processor, Smoother, MAX_PARAMETERS, PARAMETER_INTEGER as INTEGER, PARAMETER_LOG as LOG, PARAMETER_TOGGLE as TOGGLE, PI};

const TIME: usize = 0;
const SYNC: usize = 1;
const DIVISION: usize = 2;
const FEEDBACK: usize = 3;
const DAMPING: usize = 4;
const MODE: usize = 5;
const MIX: usize = 6;

/// The longest delay the lines hold, in seconds.
const MAX_SECONDS: f64 = 4.0;
/// Length of the crossfade between two delay times, in seconds.
const FADE_SECONDS: f64 = 0.03;

static DIVISIONS: [Label; 16] = [
    Label::new(c"1/32T"),
    Label::new(c"1/32"),
    Label::new(c"1/32D"),
    Label::new(c"1/16T"),
    Label::new(c"1/16"),
    Label::new(c"1/16D"),
    Label::new(c"1/8T"),
    Label::new(c"1/8"),
    Label::new(c"1/8D"),
    Label::new(c"1/4T"),
    Label::new(c"1/4"),
    Label::new(c"1/4D"),
    Label::new(c"1/2T"),
    Label::new(c"1/2"),
    Label::new(c"1/2D"),
    Label::new(c"1 bar"),
];
static MODES: [Label; 2] = [Label::new(c"Stereo"), Label::new(c"Ping-Pong")];

static PARAMETERS: [P; 7] = [
    P::new(c"time", c"Time", c"ms", 1.0, 2000.0, 250.0, LOG),
    P::new(c"sync", c"Sync", c"", 0.0, 1.0, 0.0, TOGGLE),
    P::choice(c"division", c"Division", c"", 0.0, 15.0, 7.0, INTEGER, &DIVISIONS),
    P::new(c"feedback", c"Feedback", c"%", 0.0, 95.0, 30.0, 0),
    P::new(c"damping", c"Damping", c"Hz", 500.0, 20000.0, 8000.0, LOG),
    P::choice(c"mode", c"Mode", c"", 0.0, 1.0, 0.0, INTEGER, &MODES),
    P::new(c"mix", c"Mix", c"%", 0.0, 100.0, 25.0, 0),
];

/// The length of division `index` in quarter notes: 1/32 ... 1/2 as triplet (2/3), straight
/// and dotted (3/2), then one bar of four quarters.
fn division_beats(index: usize) -> f64 {
    if index >= 15 {
        return 4.0;
    }
    let straight = 0.125 * (1u32 << (index / 3)) as f64;
    match index % 3 {
        0 => straight * 2.0 / 3.0,
        1 => straight,
        _ => straight * 1.5,
    }
}

/// The delay time in seconds for physical parameter values and a tempo.
fn delay_seconds(values: &[f64; MAX_PARAMETERS], tempo: f64) -> f64 {
    if PARAMETERS[SYNC].in_range(values[SYNC]) >= 0.5 {
        let tempo = if tempo.is_finite() && tempo >= 1.0 { tempo } else { 120.0 };
        let mut seconds = division_beats(PARAMETERS[DIVISION].in_range(values[DIVISION]).round() as usize) * 60.0 / tempo;
        while seconds > MAX_SECONDS {
            seconds *= 0.5;
        }
        seconds
    } else {
        PARAMETERS[TIME].in_range(values[TIME]) * 0.001
    }
}

/// Stereo feedback delay.
pub struct BasicDelay {
    core: Core,
    left: Vec<f32>,
    right: Vec<f32>,
    write: usize,
    /// The delay in frames of the tap in use, and of the tap being faded in.
    current: usize,
    next: usize,
    fading: bool,
    /// Progress of the fade, 0..1, and its step per frame.
    fade: f64,
    fade_step: f64,
    /// False until the first frame after a reset, which takes its time without a fade.
    primed: bool,
    feedback: Smoother,
    damping: Smoother,
    ping_pong: Smoother,
    mix: Smoother,
    filter_left: f64,
    filter_right: f64,
    frame_pole: f64,
}

impl BasicDelay {
    pub fn new(sample_rate: f64) -> Self {
        let size = (MAX_SECONDS * sample_rate).ceil() as usize + 2;
        BasicDelay {
            core: Core::new(sample_rate),
            left: vec![0.0; size],
            right: vec![0.0; size],
            write: 0,
            current: 1,
            next: 1,
            fading: false,
            fade: 0.0,
            fade_step: 1.0 / (FADE_SECONDS * sample_rate).max(1.0),
            primed: false,
            feedback: Smoother::default(),
            damping: Smoother::default(),
            ping_pong: Smoother::default(),
            mix: Smoother::default(),
            filter_left: 0.0,
            filter_right: 0.0,
            frame_pole: pole(20.0, sample_rate),
        }
    }

    /// What both lines held `delay` frames ago (1 <= delay < size).
    #[inline(always)]
    fn tap(&self, delay: usize) -> (f64, f64) {
        let size = self.left.len();
        let mut index = self.write + size - delay;
        if index >= size {
            index -= size;
        }
        (self.left[index] as f64, self.right[index] as f64)
    }
}

/// A sample as the lines store it: tiny values become exact zeros.
#[inline(always)]
fn stored(x: f64) -> f32 {
    if x.abs() > 1e-30 {
        x as f32
    } else {
        0.0
    }
}

impl Processor for BasicDelay {
    core_accessors!(core);

    fn process(&mut self, left: &mut [f32], right: &mut [f32], sidechain_left: Option<&[f32]>, sidechain_right: Option<&[f32]>) {
        let (left, right, _, _) = frame_buffers(left, right, sidechain_left, sidechain_right);
        let value = |index: usize| PARAMETERS[index].in_range(self.core.p[index]);
        let size = self.left.len();
        let seconds = delay_seconds(&self.core.p, self.core.tempo);
        let target = ((seconds * self.core.sr).round() as usize).clamp(1, size - 1);
        let feedback = value(FEEDBACK) * 0.01;
        let damping = 1.0 - (-2.0 * PI * value(DAMPING) / self.core.sr).exp();
        let ping_pong = if value(MODE) >= 0.5 { 1.0 } else { 0.0 };
        let mix = value(MIX) * 0.01;
        let smoothing = self.frame_pole;
        if !self.primed {
            self.primed = true;
            self.current = target;
        }
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            if !self.fading && target != self.current {
                self.fading = true;
                self.next = target;
                self.fade = 0.0;
            }
            let (mut out_left, mut out_right) = self.tap(self.current);
            if self.fading {
                self.fade += self.fade_step;
                if self.fade >= 1.0 {
                    self.fading = false;
                    self.current = self.next;
                    (out_left, out_right) = self.tap(self.current);
                } else {
                    let (new_left, new_right) = self.tap(self.next);
                    out_left += (new_left - out_left) * self.fade;
                    out_right += (new_right - out_right) * self.fade;
                }
            }
            let feedback = self.feedback.tick(feedback, smoothing);
            let damping = self.damping.tick(damping, smoothing);
            let cross = self.ping_pong.tick(ping_pong, smoothing);
            let mix = self.mix.tick(mix, smoothing);
            let (in_left, in_right) = (*l as f64, *r as f64);
            // Feedback sources: each line's own output, or the other line's in ping-pong mode.
            let source_left = out_left + (out_right - out_left) * cross;
            let source_right = out_right + (out_left - out_right) * cross;
            self.filter_left += damping * (source_left - self.filter_left);
            self.filter_right += damping * (source_right - self.filter_right);
            let mono = 0.5 * (in_left + in_right);
            let feed_left = in_left + (mono - in_left) * cross;
            let feed_right = in_right - in_right * cross;
            self.left[self.write] = stored(feed_left + feedback * self.filter_left);
            self.right[self.write] = stored(feed_right + feedback * self.filter_right);
            self.write += 1;
            if self.write == size {
                self.write = 0;
            }
            *l = (in_left + (out_left - in_left) * mix) as f32;
            *r = (in_right + (out_right - in_right) * mix) as f32;
        }
        if self.filter_left.abs() < 1e-30 {
            self.filter_left = 0.0;
        }
        if self.filter_right.abs() < 1e-30 {
            self.filter_right = 0.0;
        }
    }

    fn settle(&mut self) {
        self.feedback.settle();
        self.damping.settle();
        self.ping_pong.settle();
        self.mix.settle();
    }

    fn reset(&mut self) {
        self.left.fill(0.0);
        self.right.fill(0.0);
        self.write = 0;
        self.fading = false;
        self.fade = 0.0;
        self.primed = false;
        self.feedback.reset();
        self.damping.reset();
        self.ping_pong.reset();
        self.mix.reset();
        self.filter_left = 0.0;
        self.filter_right = 0.0;
    }

    fn tail(&self) -> f64 {
        120.0
    }

    fn tail_for_parameters(&self, values: &[f64; MAX_PARAMETERS], tempo: f64) -> f64 {
        tail(self.core.sr, values, tempo)
    }
}

/// Until the echoes are 90 dB down: the delay time for every echo that takes, and one more.
fn tail(_: f64, values: &[f64; MAX_PARAMETERS], tempo: f64) -> f64 {
    let seconds = delay_seconds(values, tempo);
    let feedback = PARAMETERS[FEEDBACK].in_range(values[FEEDBACK]) * 0.01;
    let echoes = if feedback > 0.001 { (-4.5 * std::f64::consts::LN_10 / feedback.ln()).ceil() } else { 1.0 };
    (seconds * (echoes + 1.0) + 0.05).min(120.0)
}

static DESCRIPTORS: [Descriptor; 1] = [Descriptor::new(c"basicdelay", c"Basic Delay", c"Basic", 0, &PARAMETERS, |sample_rate, _| Box::new(BasicDelay::new(sample_rate)), tail)];

/// The catalogue entry of the delay.
pub fn descriptors() -> &'static [Descriptor] {
    &DESCRIPTORS
}
