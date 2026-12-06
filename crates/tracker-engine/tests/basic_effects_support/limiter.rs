//! Basic Limiter: the ceiling holds for every input, and what is below it passes untouched.

use crate::{create, peak, run, set, sine, Noise};
use tracker_engine::effects::Effect;

/// The ceiling the effect holds, as a linear value, from the parameter as the effect has it.
fn ceiling_of(effect: &Effect) -> f64 {
    let info = &effect.descriptor().params[1];
    assert_eq!(info.id().to_bytes(), b"ceiling");
    10f64.powf(info.physical(effect.parameter(1)) / 20.0)
}

/// Inputs that are hard to limit, as (left, right).
fn hard_inputs(sample_rate: f64) -> Vec<(&'static str, Vec<f32>, Vec<f32>)> {
    let frames = (sample_rate * 0.5) as usize;
    let mut noise = Noise(2024);
    let square = |period: usize, level: f32| -> Vec<f32> { (0..frames).map(|n| if (n / period) % 2 == 0 { level } else { -level }).collect() };
    let impulses = |every: usize, level: f32| -> Vec<f32> { (0..frames).map(|n| if n % every == 0 { level } else { 0.0 }).collect() };
    let burst: Vec<f32> = (0..frames).map(|n| if (n / 3000) % 2 == 0 { 0.01 } else { 4.0 } * noise.next() as f32).collect();
    vec![
        ("noise", noise.block(frames, 1.0), noise.block(frames, 1.0)),
        ("loud noise", noise.block(frames, 30.0), noise.block(frames, 3.0)),
        ("square", square(50, 1.0), square(50, 1.0)),
        ("fast square", square(1, 1.0), square(3, 1.0)),
        ("slow loud square", square(5000, 8.0), square(700, 2.0)),
        ("impulses", impulses(997, 1.0), impulses(13, 1.0)),
        ("huge impulses", impulses(4001, 1000.0), impulses(1, 0.5)),
        ("bursts", burst.clone(), burst.iter().rev().copied().collect()),
        ("sine with a step", sine(frames, 55.0, sample_rate, 3.0), (0..frames).map(|n| if n > frames / 2 { 20.0 } else { 0.0 }).collect()),
    ]
}

#[test]
fn the_output_never_exceeds_the_ceiling() {
    let mut cases = 0;
    for sample_rate in crate::RATES {
        for (ceiling, input_gain, release) in [(-0.3, 0.0, 100.0), (0.0, 24.0, 10.0), (-6.0, 12.0, 1000.0), (-24.0, 24.0, 30.0), (-1.0, 6.0, 300.0)] {
            for (name, left, right) in hard_inputs(sample_rate) {
                for block in [512usize, 37] {
                    let mut effect = create("basiclimiter", sample_rate);
                    for (id, value) in [("ceiling", ceiling), ("input", input_gain), ("release", release)] {
                        set(&effect, id, value);
                    }
                    let limit = ceiling_of(&effect);
                    let (mut left, mut right) = (left.clone(), right.clone());
                    run(&mut effect, &mut left, &mut right, block);
                    let loudest = peak(&left).max(peak(&right));
                    assert!(loudest <= limit, "{name} at {sample_rate} Hz, ceiling {ceiling} dB, gain {input_gain} dB: peak {loudest} above {limit}");
                    assert!(loudest > 0.0);
                    cases += 1;
                }
            }
        }
    }
    println!("{cases} cases, none above its ceiling");
}

#[test]
fn the_ceiling_holds_while_the_parameters_move() {
    let sample_rate = 48_000.0;
    let mut effect = create("basiclimiter", sample_rate);
    let mut noise = Noise(31);
    for round in 0..200 {
        let ceiling = -24.0 * noise.unit();
        set(&effect, "ceiling", ceiling);
        set(&effect, "input", 24.0 * noise.unit());
        set(&effect, "release", 10.0 + 990.0 * noise.unit());
        let limit = ceiling_of(&effect);
        let (mut left, mut right) = (noise.block(480, 2.0), noise.block(480, 2.0));
        run(&mut effect, &mut left, &mut right, 480);
        assert!(peak(&left).max(peak(&right)) <= limit, "round {round}: above the new ceiling of {ceiling} dB");
    }
}

#[test]
fn a_signal_below_the_ceiling_comes_out_delayed_by_the_latency_and_otherwise_unchanged() {
    for sample_rate in crate::RATES {
        let mut effect = create("basiclimiter", sample_rate);
        let latency = effect.latency() as usize;
        assert_eq!(latency, (0.002 * sample_rate).round() as usize, "2 ms of look-ahead");
        let input = Noise(4).block(30_000, 0.9);
        let (mut left, mut right) = (input.clone(), input.clone());
        run(&mut effect, &mut left, &mut right, 512);
        assert!(left[..latency].iter().all(|x| *x == 0.0));
        let worst = left[latency..].iter().zip(&input).fold(0.0f32, |worst, (a, b)| worst.max((a - b).abs()));
        assert!(worst < 1e-6 && left == right, "{sample_rate} Hz: {worst}");
    }
}

#[test]
fn the_gain_comes_down_before_the_peak_and_recovers_with_the_release_time() {
    let sample_rate = 48_000.0;
    for release in [20.0, 200.0] {
        let mut effect = create("basiclimiter", sample_rate);
        set(&effect, "ceiling", 0.0);
        set(&effect, "release", release);
        let latency = effect.latency() as usize;
        // A constant 0.5 with one sample of 4 (12 dB over) at frame 10000.
        let mut input = vec![0.5f32; 48_000];
        input[10_000] = 4.0;
        let (mut left, mut right) = (input.clone(), input.clone());
        run(&mut effect, &mut left, &mut right, 512);
        let gain = |frame: usize| left[frame] as f64 / input[frame - latency] as f64;
        assert!((gain(10_000 + latency) - 0.25).abs() < 1e-6, "the peak leaves at the ceiling: gain {}", gain(10_000 + latency));
        assert!((gain(10_000 - 1) - 1.0).abs() < 1e-6, "untouched until the peak is in sight");
        // The gain ramps down over the look-ahead without a jump, and never goes up on the way.
        let ramp: Vec<f64> = (10_000..=10_000 + latency).map(gain).collect();
        assert!(ramp.windows(2).all(|pair| pair[1] <= pair[0] + 1e-9 && pair[0] - pair[1] < 1.5 * 0.75 / latency as f64), "a linear ramp down");
        // One release time after the peak has left the look-ahead window, 1/e of the reduction
        // is left (smeared by the 2 ms average, hence the tolerance).
        let at = 10_000 + latency + (release * 0.001 * sample_rate) as usize;
        let left_over = (1.0 - gain(at + latency / 2)) / 0.75;
        assert!((left_over - (-1.0f64).exp()).abs() < 0.03, "release {release} ms: {left_over:.3} of the reduction left");
        let expected = 1.0 - 0.75 * (-((47_999 - 10_000 - 2 * latency) as f64) / (release * 0.001 * sample_rate)).exp();
        assert!((gain(47_999) - expected).abs() < 0.002, "recovering along the exponential: {} against {expected}", gain(47_999));
    }
}
