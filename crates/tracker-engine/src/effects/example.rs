//! Gain: the smallest complete internal effect, kept as the worked example of the effect
//! interface. It shows everything a processor needs: a parameter table in physical units, a
//! [`Processor`] that renders in place without allocating, and a [`Descriptor`] that puts it in
//! the catalogue. `docs/BUILTIN_EFFECTS.md` walks through adding another one.

use super::common::{core_accessors, db_gain, frame_buffers, Core, Descriptor, ParameterInfo as P, Processor, MAX_PARAMETERS, PARAMETER_TOGGLE as TOGGLE};

/// Level change with a short ramp, and an optional polarity flip.
pub struct Gain {
    core: Core,
    /// The gain the last frame was rendered with; it moves to the target a little every frame.
    current: f64,
    /// Share of the remaining distance covered per frame (about 5 ms to settle).
    step: f64,
}

impl Gain {
    pub fn new(sample_rate: f64) -> Self {
        Gain { core: Core::new(sample_rate), current: 1.0, step: 1.0 - (-1.0 / (0.005 * sample_rate)).exp() }
    }

    fn target(&self) -> f64 {
        let gain = db_gain(self.core.p[0]);
        if self.core.p[1] >= 0.5 {
            -gain
        } else {
            gain
        }
    }
}

impl Processor for Gain {
    core_accessors!(core);

    fn process(&mut self, left: &mut [f32], right: &mut [f32], sidechain_left: Option<&[f32]>, sidechain_right: Option<&[f32]>) {
        let (left, right, _, _) = frame_buffers(left, right, sidechain_left, sidechain_right);
        let target = self.target();
        for (l, r) in left.iter_mut().zip(right.iter_mut()) {
            self.current += (target - self.current) * self.step;
            *l = (*l as f64 * self.current) as f32;
            *r = (*r as f64 * self.current) as f32;
        }
    }

    fn reset(&mut self) {
        self.current = self.target();
    }
}

static PARAMETERS: [P; 2] = [P::new(c"gain", c"Gain", c"dB", -60.0, 24.0, 0.0, 0), P::new(c"invert", c"Invert", c"", 0.0, 1.0, 0.0, TOGGLE)];

fn no_tail(_: f64, _: &[f64; MAX_PARAMETERS], _: f64) -> f64 {
    0.0
}

static DESCRIPTORS: [Descriptor; 1] = [Descriptor::new(c"gain", c"Gain", c"Utility", 0, &PARAMETERS, |sample_rate, _| Box::new(Gain::new(sample_rate)), no_tail)];

/// The catalogue entry of the example effect.
pub fn descriptors() -> &'static [Descriptor] {
    &DESCRIPTORS
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::effects::Effect;

    #[test]
    fn the_catalogue_lists_the_example() {
        assert!(crate::effects::find(c"gain").is_some() && Effect::create("gain", 48_000.0, 64).is_some());
        assert_eq!(crate::effects::catalogue().count(), 7, "Gain and the six basic effects");
    }
    
    #[test]
    fn gain_scales_both_channels_and_inverts() {
        let mut effect = Effect::from_descriptor(&descriptors()[0], 48_000.0, 64).expect("the example effect");
        let (mut left, mut right) = ([0.5f32; 4800], [-0.25f32; 4800]);
        assert!(effect.process(&mut left, &mut right, crate::effects::Sidechain::None));
        assert!((left[4799] - 0.5).abs() < 1e-6 && (right[4799] + 0.25).abs() < 1e-6, "0 dB leaves the signal as it is");
        let info = &descriptors()[0].params;
        effect.set_parameter(0, info[0].normalized(-6.0));
        effect.set_parameter(1, 1.0);
        let (mut left, mut right) = ([0.5f32; 4800], [-0.25f32; 4800]);
        assert!(effect.process(&mut left, &mut right, crate::effects::Sidechain::None));
        let gain = 10f32.powf(-6.0 / 20.0);
        assert!((left[4799] + 0.5 * gain).abs() < 1e-4 && (right[4799] - 0.25 * gain).abs() < 1e-4, "-6 dB, inverted: {} {}", left[4799], right[4799]);
        assert_eq!((effect.latency(), effect.tail_seconds()), (0, 0.0));
    }
}
