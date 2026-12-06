//! Basic Compressor: the static curve and the attack and release time constants.

use crate::{create, db, peak, render, set, sine, Noise};

/// The textbook static curve (Giannoulis, Massberg and Reiss 2012, eq. 4): output level in dB.
fn curve(level: f64, threshold: f64, ratio: f64, knee: f64) -> f64 {
    let over = level - threshold;
    if 2.0 * over < -knee {
        level
    } else if 2.0 * over.abs() <= knee && knee > 0.0 {
        level + (1.0 / ratio - 1.0) * (over + knee / 2.0).powi(2) / (2.0 * knee)
    } else {
        threshold + over / ratio
    }
}

#[test]
fn a_ratio_of_one_or_a_mix_of_zero_leaves_the_signal_alone() {
    for (parameter, value) in [("ratio", 1.0), ("mix", 0.0)] {
        let mut effect = create("basiccomp", 48_000.0);
        set(&effect, "threshold", -40.0);
        set(&effect, parameter, value);
        let input = Noise(8).block(30_000, 0.9);
        let (left, right) = render(&mut effect, &input);
        let worst = left.iter().chain(&right).zip(input.iter().chain(&input)).fold(0.0f32, |worst, (a, b)| worst.max((a - b).abs()));
        assert!(worst < 1e-6, "{parameter} = {value}: {worst}");
        assert_eq!((effect.latency(), effect.tail_seconds()), (0, 0.0));
    }
}

#[test]
fn the_static_curve_is_the_textbook_curve_with_its_knee() {
    let mut worst = 0.0f64;
    for sample_rate in [44_100.0, 96_000.0] {
        for (threshold, ratio, knee, makeup) in [(-24.0, 4.0, 12.0, 0.0), (-18.0, 3.0, 6.0, 0.0), (-30.0, 20.0, 0.0, 6.0), (-12.0, 1.5, 24.0, 3.0), (-60.0, 8.0, 10.0, 0.0), (0.0, 10.0, 24.0, 0.0)] {
            let mut effect = create("basiccomp", sample_rate);
            for (id, value) in [("threshold", threshold), ("ratio", ratio), ("knee", knee), ("makeup", makeup), ("attack", 1.0), ("release", 20.0)] {
                set(&effect, id, value);
            }
            let mut level = -66.0;
            while level <= 0.0 {
                // A constant input is a constant level: the detector settles on it exactly.
                effect.reset();
                let amplitude = 10f64.powf(level / 20.0);
                let (left, _) = render(&mut effect, &vec![amplitude as f32; (sample_rate * 0.4) as usize]);
                let measured = db(*left.last().unwrap() as f64);
                let expected = curve(level, threshold, ratio, knee) + makeup;
                worst = worst.max((measured - expected).abs());
                assert!((measured - expected).abs() < 0.05, "T {threshold} R {ratio} W {knee}: in {level} dB, out {measured:.3} dB, expected {expected:.3} dB");
                level += 3.0;
            }
        }
    }
    println!("largest deviation from the static curve (constant input): {worst:.5} dB");
}

#[test]
fn a_sine_follows_the_static_curve_within_half_a_decibel() {
    let sample_rate = 48_000.0;
    let mut worst = 0.0f64;
    for (threshold, ratio, knee) in [(-24.0, 4.0, 12.0), (-18.0, 3.0, 6.0), (-30.0, 20.0, 0.0)] {
        let mut effect = create("basiccomp", sample_rate);
        // A fast attack and a slow release: the detector holds the peaks of the sine.
        for (id, value) in [("threshold", threshold), ("ratio", ratio), ("knee", knee), ("attack", 0.1), ("release", 2000.0)] {
            set(&effect, id, value);
        }
        let mut level = -60.0;
        while level <= 0.0 {
            effect.reset();
            let (left, _) = render(&mut effect, &sine(48_000, 1000.0, sample_rate, 10f64.powf(level / 20.0)));
            let measured = db(peak(&left[40_000..]));
            let expected = curve(level, threshold, ratio, knee);
            worst = worst.max((measured - expected).abs());
            assert!((measured - expected).abs() < 0.5, "T {threshold} R {ratio} W {knee}: in {level} dB, out {measured:.2} dB, expected {expected:.2} dB");
            level += 4.0;
        }
    }
    println!("largest deviation from the static curve (1 kHz sine): {worst:.3} dB");
}

#[test]
fn attack_and_release_are_time_constants_of_the_gain_reduction() {
    for sample_rate in [44_100.0, 96_000.0] {
        for (attack, release) in [(20.0, 200.0), (1.0, 50.0), (100.0, 1000.0)] {
            let mut effect = create("basiccomp", sample_rate);
            for (id, value) in [("threshold", -20.0), ("ratio", 4.0), ("knee", 0.0), ("attack", attack), ("release", release)] {
                set(&effect, id, value);
            }
            // -40 dB (below the threshold), then 0 dB: the reduction heads for 15 dB.
            let quiet = (sample_rate * 0.1) as usize;
            let loud = (sample_rate * attack * 0.012) as usize + 16;
            let mut input = vec![0.01f32; quiet];
            input.extend(vec![1.0f32; loud]);
            let (output, _) = render(&mut effect, &input);
            let reduction = |frame: usize| -db(output[frame] as f64 / input[frame] as f64);
            assert!(reduction(quiet - 1).abs() < 1e-3, "no reduction below the threshold");
            let at = quiet + (attack * 0.001 * sample_rate).round() as usize - 1;
            let expected = 15.0 * (1.0 - (-1.0f64).exp());
            assert!((reduction(at) - expected).abs() < 0.15, "attack {attack} ms at {sample_rate} Hz: {:.2} dB after one attack time, expected {expected:.2} dB", reduction(at));
            assert!((reduction(input.len() - 1) - 15.0).abs() < 0.01, "settled on the static curve: {:.3} dB", reduction(input.len() - 1));
            // Back to -40 dB: the reduction falls to 1/e of 15 dB in one release time.
            let tail = vec![0.01f32; (sample_rate * release * 0.004) as usize];
            let (output, _) = render(&mut effect, &tail);
            let at = (release * 0.001 * sample_rate).round() as usize - 1;
            let measured = -db(output[at] as f64 / 0.01);
            let expected = 15.0 * (-1.0f64).exp();
            assert!((measured - expected).abs() < 0.15, "release {release} ms at {sample_rate} Hz: {measured:.2} dB after one release time, expected {expected:.2} dB");
            assert!(-db(*output.last().unwrap() as f64 / 0.01) < 0.35, "released");
        }
    }
}

#[test]
fn both_channels_get_the_gain_of_the_louder_one() {
    let mut effect = create("basiccomp", 48_000.0);
    for (id, value) in [("threshold", -20.0), ("ratio", 4.0), ("knee", 0.0), ("attack", 1.0)] {
        set(&effect, id, value);
    }
    let (mut left, mut right) = (vec![1.0f32; 20_000], vec![0.001f32; 20_000]);
    crate::run(&mut effect, &mut left, &mut right, 512);
    let (gain_left, gain_right) = (db(left[19_999] as f64), db(right[19_999] as f64 / 0.001));
    assert!((gain_left + 15.0).abs() < 0.01 && (gain_right + 15.0).abs() < 0.01, "{gain_left:.3} dB and {gain_right:.3} dB");
}

#[test]
fn the_mix_blends_the_dry_signal_in_and_parameter_jumps_do_not_click() {
    let sample_rate = 48_000.0;
    let mut effect = create("basiccomp", sample_rate);
    for (id, value) in [("threshold", -20.0), ("ratio", 4.0), ("knee", 0.0), ("mix", 50.0)] {
        set(&effect, id, value);
    }
    let (left, _) = render(&mut effect, &vec![1.0f32; 30_000]);
    let expected = 0.5 + 0.5 * 10f64.powf(-15.0 / 20.0);
    assert!((left[29_999] as f64 - expected).abs() < 1e-4, "half dry, half compressed: {}", left[29_999]);
    // A jump of the make-up gain and of the threshold on a constant input is a ramp.
    for (id, value) in [("makeup", 24.0), ("threshold", -60.0), ("mix", 100.0), ("ratio", 20.0)] {
        set(&effect, id, value);
        let (left, _) = render(&mut effect, &vec![1.0f32; 30_000]);
        assert!(crate::largest_step(&left) < 0.02, "{id}: step {}", crate::largest_step(&left));
    }
}
