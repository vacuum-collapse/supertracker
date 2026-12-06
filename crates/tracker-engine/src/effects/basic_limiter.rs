//! Basic Limiter: a look-ahead peak limiter whose output never exceeds the ceiling.
//!
//! The textbook look-ahead structure (see U. Zölzer (ed.), "DAFX: Digital Audio Effects",
//! 2nd ed., chapter 4 on dynamics, and the moving-minimum plus moving-average gain smoothing
//! commonly used for brick-wall limiters):
//!
//! 1. the input is scaled by the input gain; the gain each frame needs is
//!    `g[n] = min(1, ceiling / max(|left|, |right|))` (one gain for both channels);
//! 2. `m[n]` is the minimum of `g` over the last `L + 1` frames (a monotonic queue, O(1) per
//!    frame), `L` being the look-ahead of 2 ms;
//! 3. release: `r[n] = m[n]` when that is lower than `r[n-1]`, else
//!    `a r[n-1] + (1 - a) m[n]` with `a = exp(-1 / (release * sample rate))`, so `r <= m`;
//! 4. attack: `s[n]` is the mean of `r` over the last `L` frames, a linear ramp that arrives
//!    exactly when the peak leaves the delay;
//! 5. the output is the input delayed by `L` frames times `s[n]`.
//!
//! Why the ceiling holds: each of the `L` values averaged in step 4 is a minimum over a
//! window that contains frame `n - L`, so each is at most `g[n - L]`, and so is their mean:
//! `|x[n - L]| s[n] <= ceiling`. A hard clip at the ceiling follows as a guard against
//! rounding and against a ceiling that is being turned down (it clips at the lower of the
//! smoothed and the target ceiling). The effect reports `L` frames of latency, which the
//! mixer compensates.

use super::common::{clamp, core_accessors, db_gain, frame_buffers, pole, Core, Descriptor, ParameterInfo as P, Processor, Smoother, MAX_PARAMETERS, PARAMETER_LOG as LOG};

const INPUT: usize = 0;
const CEILING: usize = 1;
const RELEASE: usize = 2;
/// Look-ahead in seconds.
const LOOKAHEAD: f64 = 0.002;

static PARAMETERS: [P; 3] = [
    P::new(c"input", c"Input Gain", c"dB", 0.0, 24.0, 0.0, 0),
    P::new(c"ceiling", c"Ceiling", c"dB", -24.0, 0.0, -0.3, 0),
    P::new(c"release", c"Release", c"ms", 10.0, 1000.0, 100.0, LOG),
];

fn lookahead_frames(sample_rate: f64) -> usize {
    ((LOOKAHEAD * sample_rate).round() as usize).max(1)
}

/// Look-ahead brick-wall limiter.
pub struct BasicLimiter {
    core: Core,
    /// The look-ahead `L` in frames: the length of the delay and of the moving average.
    lookahead: usize,
    delay_left: Vec<f64>,
    delay_right: Vec<f64>,
    /// Index into the delay lines and the moving-average window (both hold `L` values).
    position: usize,
    /// Monotonic queue of the moving minimum: values ascending from the front, each with
    /// the frame number it belongs to, in a ring of `L + 2` slots.
    queue_value: Vec<f64>,
    queue_frame: Vec<u64>,
    queue_head: usize,
    queue_length: usize,
    frame: u64,
    /// The gain after the release stage.
    released: f64,
    window: Vec<f64>,
    window_sum: f64,
    input: Smoother,
    ceiling: Smoother,
    frame_pole: f64,
}

impl BasicLimiter {
    pub fn new(sample_rate: f64) -> Self {
        let lookahead = lookahead_frames(sample_rate);
        BasicLimiter {
            core: Core::new(sample_rate),
            lookahead,
            delay_left: vec![0.0; lookahead],
            delay_right: vec![0.0; lookahead],
            position: 0,
            queue_value: vec![1.0; lookahead + 2],
            queue_frame: vec![0; lookahead + 2],
            queue_head: 0,
            queue_length: 0,
            frame: 0,
            released: 1.0,
            window: vec![1.0; lookahead],
            window_sum: lookahead as f64,
            input: Smoother::default(),
            ceiling: Smoother::default(),
            frame_pole: pole(20.0, sample_rate),
        }
    }

    /// The minimum of the needed gain over the last `L + 1` frames, this one included.
    #[inline(always)]
    fn moving_minimum(&mut self, needed: f64) -> f64 {
        let capacity = self.queue_value.len();
        // Values that are not below the new one can never be the minimum again.
        while self.queue_length > 0 {
            let back = (self.queue_head + self.queue_length - 1) % capacity;
            if self.queue_value[back] >= needed {
                self.queue_length -= 1;
            } else {
                break;
            }
        }
        // The front has left the window when it is more than L frames old.
        while self.queue_length > 0 && self.queue_frame[self.queue_head] + (self.lookahead as u64) < self.frame {
            self.queue_head = (self.queue_head + 1) % capacity;
            self.queue_length -= 1;
        }
        let slot = (self.queue_head + self.queue_length) % capacity;
        self.queue_value[slot] = needed;
        self.queue_frame[slot] = self.frame;
        self.queue_length += 1;
        self.frame = self.frame.wrapping_add(1);
        self.queue_value[self.queue_head]
    }
}

impl Processor for BasicLimiter {
    core_accessors!(core);

    fn process(&mut self, left: &mut [f32], right: &mut [f32], sidechain_left: Option<&[f32]>, sidechain_right: Option<&[f32]>) {
        let (left, right, _, _) = frame_buffers(left, right, sidechain_left, sidechain_right);
        let value = |index: usize| PARAMETERS[index].in_range(self.core.p[index]);
        let input = db_gain(value(INPUT));
        let ceiling = db_gain(value(CEILING));
        let release = pole(value(RELEASE), self.core.sr);
        let smoothing = self.frame_pole;
        let length = self.lookahead as f64;
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            let gain = self.input.tick(input, smoothing);
            let limit = self.ceiling.tick(ceiling, smoothing);
            let (a, b) = (*l as f64 * gain, *r as f64 * gain);
            let peak = a.abs().max(b.abs());
            let needed = if peak > limit { limit / peak } else { 1.0 };
            let minimum = self.moving_minimum(needed);
            self.released = if minimum < self.released { minimum } else { release * self.released + (1.0 - release) * minimum };
            let position = self.position;
            self.window_sum += self.released - self.window[position];
            self.window[position] = self.released;
            let (delayed_left, delayed_right) = (self.delay_left[position], self.delay_right[position]);
            self.delay_left[position] = a;
            self.delay_right[position] = b;
            self.position += 1;
            if self.position == self.lookahead {
                self.position = 0;
                // The running sum is rebuilt once per window, so rounding cannot accumulate.
                let mut sum = 0.0;
                for value in &self.window {
                    sum += *value;
                }
                self.window_sum = sum;
            }
            let smoothed = clamp(self.window_sum / length, 0.0, 1.0);
            // The guard, as the largest single-precision value that is not above the ceiling.
            let guard = if ceiling < limit { ceiling } else { limit };
            let mut guard_f32 = guard as f32;
            if guard_f32 as f64 > guard {
                guard_f32 = f32::from_bits(guard_f32.to_bits() - 1);
            }
            *l = clamp(delayed_left * smoothed, -guard, guard) as f32;
            *r = clamp(delayed_right * smoothed, -guard, guard) as f32;
            if l.abs() > guard_f32 {
                *l = guard_f32.copysign(*l);
            }
            if r.abs() > guard_f32 {
                *r = guard_f32.copysign(*r);
            }
        }
    }

    fn settle(&mut self) {
        self.input.settle();
        self.ceiling.settle();
    }

    fn reset(&mut self) {
        self.delay_left.fill(0.0);
        self.delay_right.fill(0.0);
        self.position = 0;
        self.queue_head = 0;
        self.queue_length = 0;
        self.frame = 0;
        self.released = 1.0;
        self.window.fill(1.0);
        self.window_sum = self.lookahead as f64;
        self.input.reset();
        self.ceiling.reset();
    }

    fn latency(&self) -> u32 {
        self.lookahead as u32
    }

    fn tail(&self) -> f64 {
        LOOKAHEAD
    }
}

fn tail(_: f64, _: &[f64; MAX_PARAMETERS], _: f64) -> f64 {
    LOOKAHEAD
}

static DESCRIPTORS: [Descriptor; 1] =
    [Descriptor::new(c"basiclimiter", c"Basic Limiter", c"Basic", 0, &PARAMETERS, |sample_rate, _| Box::new(BasicLimiter::new(sample_rate)), tail)];

/// The catalogue entry of the limiter.
pub fn descriptors() -> &'static [Descriptor] {
    &DESCRIPTORS
}
