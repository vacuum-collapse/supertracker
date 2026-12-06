//! Tests of the six basic effects (EQ, compressor, limiter, delay, reverb, drive): what all of
//! them must do, here, and each one's own behaviour in the files of `basic_effects_support/`.

#![allow(clippy::needless_range_loop)]

use tracker_engine::effects::{self, common::Processor, Effect, Sidechain};

#[path = "basic_effects_support/comp.rs"]
mod comp;
#[path = "basic_effects_support/delay.rs"]
mod delay;
#[path = "basic_effects_support/drive.rs"]
mod drive;
#[path = "basic_effects_support/eq.rs"]
mod eq;
#[path = "basic_effects_support/limiter.rs"]
mod limiter;
#[path = "basic_effects_support/reverb.rs"]
mod reverb;

pub const IDS: [&str; 6] = ["basiceq", "basiccomp", "basiclimiter", "basicdelay", "basicreverb", "basicdrive"];
pub const NAMES: [&str; 6] = ["Basic EQ", "Basic Compressor", "Basic Limiter", "Basic Delay", "Basic Reverb", "Basic Drive"];
pub const RATES: [f64; 3] = [22_050.0, 48_000.0, 192_000.0];

// ---- Helpers ------------------------------------------------------------------------------

/// A deterministic generator of uniform numbers in -1..1 (xorshift).
pub struct Noise(pub u64);

impl Noise {
    pub fn next(&mut self) -> f64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 11) as f64 / (1u64 << 52) as f64 - 1.0
    }

    /// A number in 0..1.
    pub fn unit(&mut self) -> f64 {
        0.5 * (self.next() + 1.0)
    }

    pub fn block(&mut self, frames: usize, level: f64) -> Vec<f32> {
        (0..frames).map(|_| (self.next() * level) as f32).collect()
    }
}

pub fn create(id: &str, sample_rate: f64) -> Effect {
    Effect::create(id, sample_rate, 512).unwrap_or_else(|| panic!("{id} at {sample_rate} Hz"))
}

/// Sets parameter `parameter` (by id) to a physical value.
pub fn set(effect: &Effect, parameter: &str, value: f64) {
    let (index, info) = effect
        .descriptor()
        .params
        .iter()
        .enumerate()
        .find(|(_, info)| info.id().to_bytes() == parameter.as_bytes())
        .unwrap_or_else(|| panic!("{:?} has no parameter {parameter}", effect.id()));
    assert!(effect.set_parameter(index as u32, info.normalized(value)));
}

/// Processes a stereo signal in place, in blocks of `block` frames.
pub fn run(effect: &mut Effect, left: &mut [f32], right: &mut [f32], block: usize) {
    for (l, r) in left.chunks_mut(block).zip(right.chunks_mut(block)) {
        assert!(effect.process(l, r, Sidechain::None));
    }
}

/// Processes a mono signal on both channels and returns the two outputs.
pub fn render(effect: &mut Effect, input: &[f32]) -> (Vec<f32>, Vec<f32>) {
    let (mut left, mut right) = (input.to_vec(), input.to_vec());
    run(effect, &mut left, &mut right, 512);
    (left, right)
}

pub fn sine(frames: usize, hz: f64, sample_rate: f64, amplitude: f64) -> Vec<f32> {
    (0..frames).map(|n| (amplitude * (2.0 * std::f64::consts::PI * hz * n as f64 / sample_rate).sin()) as f32).collect()
}

/// The amplitude of the component at `hz` in `signal` (which must hold whole cycles of it).
pub fn amplitude_at(signal: &[f32], hz: f64, sample_rate: f64) -> f64 {
    let (mut re, mut im) = (0.0, 0.0);
    for (n, x) in signal.iter().enumerate() {
        let phase = 2.0 * std::f64::consts::PI * hz * n as f64 / sample_rate;
        re += *x as f64 * phase.cos();
        im += *x as f64 * phase.sin();
    }
    2.0 * (re * re + im * im).sqrt() / signal.len() as f64
}

/// The frequency nearest to `hz` that has a whole number of cycles in `frames` frames.
pub fn on_bin(hz: f64, frames: usize, sample_rate: f64) -> f64 {
    (hz * frames as f64 / sample_rate).round().max(1.0) * sample_rate / frames as f64
}

pub fn db(x: f64) -> f64 {
    20.0 * x.max(1e-30).log10()
}

pub fn peak(signal: &[f32]) -> f64 {
    signal.iter().fold(0.0f64, |peak, x| peak.max(x.abs() as f64))
}

pub fn rms(signal: &[f32]) -> f64 {
    (signal.iter().map(|x| (*x as f64) * (*x as f64)).sum::<f64>() / signal.len().max(1) as f64).sqrt()
}

/// The largest difference between neighbouring samples.
pub fn largest_step(signal: &[f32]) -> f64 {
    signal.windows(2).fold(0.0f64, |step, pair| step.max((pair[1] as f64 - pair[0] as f64).abs()))
}

/// A setting of every parameter, drawn from `noise`: mostly anywhere in the range, sometimes
/// an end of it.
fn random_setting(effect: &Effect, noise: &mut Noise) {
    for index in 0..effect.descriptor().params.len() {
        let pick = noise.unit();
        let value = if pick < 0.15 {
            0.0
        } else if pick < 0.3 {
            1.0
        } else {
            noise.unit()
        };
        assert!(effect.set_parameter(index as u32, value));
    }
}

// ---- The catalogue ------------------------------------------------------------------------

#[test]
fn the_catalogue_lists_the_six_basic_effects_once_each() {
    let listed: Vec<(String, String, String)> = effects::catalogue()
        .map(|d| (d.info.id().to_str().unwrap().to_string(), d.info.name().to_str().unwrap().to_string(), d.info.category().to_str().unwrap().to_string()))
        .collect();
    println!("catalogue ({}): {}", listed.len(), listed.iter().map(|(id, name, category)| format!("{id} \"{name}\" [{category}]")).collect::<Vec<_>>().join(", "));
    for (id, name) in IDS.iter().zip(NAMES) {
        let found: Vec<_> = listed.iter().filter(|(listed_id, _, _)| listed_id == id).collect();
        assert_eq!(found.len(), 1, "{id} is listed once");
        assert_eq!((found[0].1.as_str(), found[0].2.as_str()), (name, "Basic"));
        assert_eq!(listed.iter().filter(|(_, listed_name, _)| listed_name == name).count(), 1, "no other effect is called {name}");
        assert!(effects::find_str(id).is_some() && Effect::create(id, 48_000.0, 64).is_some());
    }
    // The six are the last entries, in this order, and no id is used twice in the catalogue.
    let tail: Vec<&str> = listed[listed.len() - 6..].iter().map(|(id, _, _)| id.as_str()).collect();
    assert_eq!(tail, IDS);
    let mut ids: Vec<&str> = listed.iter().map(|(id, _, _)| id.as_str()).collect();
    ids.sort_unstable();
    ids.dedup();
    assert_eq!(ids.len(), listed.len(), "every id is unique");
}

#[test]
fn every_parameter_has_a_name_a_range_and_labels_where_it_is_a_choice() {
    for id in IDS {
        let descriptor = effects::find_str(id).unwrap();
        assert_eq!(descriptor.info.parameter_count as usize, descriptor.params.len());
        let mut seen = Vec::new();
        for info in descriptor.params {
            let (parameter, name, unit) = (info.id().to_str().unwrap(), info.name().to_str().unwrap(), info.unit().to_str().unwrap());
            assert!(!parameter.is_empty() && parameter.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_'), "{id}: id {parameter:?}");
            assert!(!name.is_empty() && name.len() <= 12, "{id}: name {name:?}");
            assert!(!seen.contains(&parameter), "{id}: {parameter} twice");
            seen.push(parameter);
            assert!(info.minimum < info.maximum && (info.minimum..=info.maximum).contains(&info.default_value), "{id}.{parameter}: range");
            // The units the parameter pages know how to show.
            assert!(["", "Hz", "dB", "ms", "s", "%", ":1"].contains(&unit), "{id}.{parameter}: unit {unit:?}");
            if info.label_count() > 0 {
                assert_eq!(info.label_count() as f64, info.maximum - info.minimum + 1.0, "{id}.{parameter}: one label per value");
                assert!(info.flags & effects::common::PARAMETER_INTEGER != 0);
            }
            assert!((info.physical(info.default_normalized()) - info.default_value).abs() < 1e-9);
        }
    }
}

// ---- What every effect must do ------------------------------------------------------------

/// One second of busy input: noise with a level that moves, never silent.
fn busy_input(sample_rate: f64, seed: u64) -> (Vec<f32>, Vec<f32>) {
    let mut noise = Noise(seed);
    let frames = sample_rate as usize / 2;
    let level = |n: usize| 0.2 + 0.7 * (0.5 + 0.5 * (n as f64 * 40.0 / sample_rate).sin());
    ((0..frames).map(|n| (noise.next() * level(n)) as f32).collect(), (0..frames).map(|n| (noise.next() * level(n + 999)) as f32).collect())
}

#[test]
fn the_output_does_not_depend_on_the_block_size() {
    for id in IDS {
        for setting in 0..3u64 {
            let (input_left, input_right) = busy_input(48_000.0, 77 + setting);
            let mut outputs = Vec::new();
            for block in [1usize, 64, 512] {
                let mut effect = create(id, 48_000.0);
                if setting > 0 {
                    random_setting(&effect, &mut Noise(1234 + setting * 17 + IDS.iter().position(|i| *i == id).unwrap() as u64));
                }
                effect.set_tempo(133.0);
                let (mut left, mut right) = (input_left.clone(), input_right.clone());
                run(&mut effect, &mut left, &mut right, block);
                outputs.push((left, right));
            }
            for (block, output) in [64, 512].iter().zip(&outputs[1..]) {
                assert!(output == &outputs[0], "{id}, setting {setting}: blocks of {block} differ from blocks of 1");
            }
            assert!(setting > 0 || peak(&outputs[0].0) > 0.0, "{id}: the default setting gives sound");
        }
    }
}

#[test]
fn a_saved_setting_restored_in_a_new_instance_gives_the_same_output() {
    for (index, id) in IDS.iter().enumerate() {
        let mut original = create(id, 44_100.0);
        random_setting(&original, &mut Noise(99 + index as u64));
        // What a project saves of a built-in effect: the normalized value of every parameter.
        let saved: Vec<f64> = (0..original.descriptor().params.len()).map(|i| original.parameter(i as u32)).collect();
        let mut restored = create(id, 44_100.0);
        for (i, value) in saved.iter().enumerate() {
            assert!(restored.set_parameter(i as u32, *value));
            assert_eq!(restored.parameter(i as u32), *value, "{id}: parameter {i} reads back what was set");
        }
        let (input_left, input_right) = busy_input(44_100.0, 5);
        let (mut a_left, mut a_right) = (input_left.clone(), input_right.clone());
        let (mut b_left, mut b_right) = (input_left, input_right);
        run(&mut original, &mut a_left, &mut a_right, 512);
        run(&mut restored, &mut b_left, &mut b_right, 512);
        assert!(a_left == b_left && a_right == b_right, "{id}");
        assert_eq!((original.latency(), original.tail_seconds()), (restored.latency(), restored.tail_seconds()));
    }
}

#[test]
fn a_reset_clears_every_tail() {
    for id in IDS {
        for sample_rate in [22_050.0, 96_000.0] {
            let mut effect = create(id, sample_rate);
            if id == "basicdelay" {
                set(&effect, "feedback", 95.0);
            }
            if id == "basicreverb" {
                set(&effect, "decay", 20.0);
            }
            let (mut left, mut right) = busy_input(sample_rate, 3);
            run(&mut effect, &mut left, &mut right, 512);
            effect.reset();
            let (mut left, mut right) = (vec![0.0f32; 4096], vec![0.0f32; 4096]);
            run(&mut effect, &mut left, &mut right, 512);
            assert!(left.iter().chain(&right).all(|x| *x == 0.0), "{id} at {sample_rate} Hz is silent after a reset");
        }
    }
}

/// The inputs of the fuzz test, one block each.
fn hostile_block(kind: u64, frames: usize, noise: &mut Noise) -> Vec<f32> {
    match kind % 8 {
        0 => vec![0.0; frames],
        1 => vec![1.0; frames],
        2 => vec![-0.75; frames],
        3 => (0..frames).map(|n| if (n / 23) % 2 == 0 { 1.0 } else { -1.0 }).collect(),
        4 => noise.block(frames, 1.0),
        5 => noise.block(frames, 1000.0),
        6 => (0..frames).map(|n| if n % 97 == 0 { 1.0e6 } else { 0.0 }).collect(),
        _ => (0..frames).map(|n| [f32::NAN, f32::INFINITY, f32::NEG_INFINITY, 1e-38, 0.3][n % 5]).collect(),
    }
}

#[test]
fn fuzzed_parameters_and_inputs_never_give_a_value_that_is_not_finite() {
    for (index, id) in IDS.iter().enumerate() {
        for sample_rate in RATES {
            let mut noise = Noise(0xC0FFEE + index as u64);
            let mut effect = create(id, sample_rate);
            for round in 0..60u64 {
                random_setting(&effect, &mut noise);
                assert!(!effect.set_parameter(0, f64::NAN) && !effect.set_parameter(0, f64::INFINITY), "a value that is not finite is refused");
                effect.set_tempo([20.0, 120.0, 999.0, f64::NAN][(round % 4) as usize]);
                let frames = [1usize, 7, 64, 512, 2000][(round % 5) as usize];
                let (mut left, mut right) = (hostile_block(round, frames, &mut noise), hostile_block(round / 2 + 3, frames, &mut noise));
                assert!(effect.process(&mut left, &mut right, Sidechain::None));
                assert!(left.iter().chain(&right).all(|x| x.is_finite() && x.abs() <= 1.0e6), "{id} at {sample_rate} Hz, round {round}");
                assert!(effect.tail_seconds().is_finite() && effect.tail_seconds() >= 0.0);
            }
        }
    }
}

/// The processor itself (as the mixer drives it, without the `Effect` handle's clean-up)
/// with parameter slots that hold NaN, infinities and values far outside the range.
#[test]
fn a_processor_survives_parameters_that_are_not_numbers() {
    for id in IDS {
        let descriptor = effects::find_str(id).unwrap();
        for sample_rate in RATES {
            let mut processor: Box<dyn Processor> = (descriptor.create)(sample_rate, 512);
            for (slot, info) in processor.core_mut().p.iter_mut().zip(descriptor.params.iter()) {
                *slot = info.default_value;
            }
            processor.reset();
            let mut noise = Noise(42);
            for round in 0..40usize {
                let count = descriptor.params.len();
                for slot in 0..count {
                    let bad = [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 1.0e300, -1.0e300, 0.0][(round + slot) % 6];
                    processor.core_mut().p[slot] = if (round + slot * 3) % 4 == 0 { descriptor.params[slot].default_value } else { bad };
                }
                processor.core_mut().tempo = [120.0, f64::NAN, 0.0, -5.0, f64::INFINITY][round % 5];
                let (mut left, mut right) = (noise.block(300, 1.0), hostile_block(round as u64, 300, &mut noise));
                // The mixer hands a processor finite samples only.
                for x in right.iter_mut() {
                    if !x.is_finite() {
                        *x = 0.0;
                    }
                }
                processor.process(&mut left, &mut right, None, None);
                assert!(left.iter().chain(&right).all(|x| x.is_finite()), "{id} at {sample_rate} Hz, round {round}");
                let tail = processor.tail_for_parameters(&processor.core().p, processor.core().tempo);
                assert!(tail.is_finite() && tail >= 0.0, "{id}: tail {tail}");
            }
        }
    }
}

#[test]
fn every_effect_can_be_made_at_every_supported_sample_rate_and_is_silent_for_silence() {
    for id in IDS {
        for sample_rate in [8_000.0, 22_050.0, 44_100.0, 48_000.0, 88_200.0, 96_000.0, 192_000.0, 384_000.0] {
            let mut effect = create(id, sample_rate);
            let (left, right) = render(&mut effect, &vec![0.0f32; 2048]);
            assert!(left.iter().chain(&right).all(|x| *x == 0.0), "{id} at {sample_rate} Hz");
        }
    }
}
