//! Basic Reverb: the decay time it is set to, stability, no DC.

use crate::{create, largest_step, peak, render, rms, set, sine, Noise};
use std::f64::consts::PI;

/// A band-pass (RBJ, constant peak gain) around `hz`, for measuring in one band.
fn band_pass(signal: &[f32], hz: f64, q: f64, sample_rate: f64) -> Vec<f64> {
    let w = 2.0 * PI * hz / sample_rate;
    let alpha = w.sin() / (2.0 * q);
    let (b0, b2, a0, a1, a2) = (alpha, -alpha, 1.0 + alpha, -2.0 * w.cos(), 1.0 - alpha);
    let (mut x1, mut x2, mut y1, mut y2) = (0.0, 0.0, 0.0, 0.0);
    signal
        .iter()
        .map(|x| {
            let x = *x as f64;
            let y = (b0 * x + b2 * x2 - a1 * y1 - a2 * y2) / a0;
            (x2, x1, y2, y1) = (x1, x, y1, y);
            y
        })
        .collect()
}

/// The decay time (60 dB) of an impulse response: Schroeder's backward integration, and a
/// straight line through the energy decay curve between -5 and -30 dB.
fn decay_time(response: &[f64], sample_rate: f64) -> f64 {
    let mut energy = vec![0.0; response.len()];
    let mut sum = 0.0;
    for n in (0..response.len()).rev() {
        sum += response[n] * response[n];
        energy[n] = sum;
    }
    let curve: Vec<f64> = energy.iter().map(|e| 10.0 * (e / energy[0]).max(1e-30).log10()).collect();
    let points: Vec<(f64, f64)> = curve.iter().enumerate().filter(|(_, level)| **level <= -5.0 && **level >= -30.0).map(|(n, level)| (n as f64 / sample_rate, *level)).collect();
    assert!(points.len() > 100, "the response decays through -5 ... -30 dB");
    let count = points.len() as f64;
    let (mean_t, mean_l) = (points.iter().map(|p| p.0).sum::<f64>() / count, points.iter().map(|p| p.1).sum::<f64>() / count);
    let slope = points.iter().map(|p| (p.0 - mean_t) * (p.1 - mean_l)).sum::<f64>() / points.iter().map(|p| (p.0 - mean_t) * (p.0 - mean_t)).sum::<f64>();
    -60.0 / slope
}

fn impulse_response(sample_rate: f64, settings: &[(&str, f64)], seconds: f64) -> (Vec<f32>, Vec<f32>) {
    let mut effect = create("basicreverb", sample_rate);
    set(&effect, "mix", 100.0);
    set(&effect, "predelay", 0.0);
    for (id, value) in settings {
        set(&effect, id, *value);
    }
    let mut input = vec![0.0f32; (seconds * sample_rate) as usize];
    input[0] = 1.0;
    render(&mut effect, &input)
}

#[test]
fn a_mix_of_zero_is_the_dry_signal() {
    let mut effect = create("basicreverb", 48_000.0);
    set(&effect, "mix", 0.0);
    let input = Noise(21).block(30_000, 0.9);
    let (left, right) = render(&mut effect, &input);
    assert!(left == input && right == input);
    assert_eq!(effect.latency(), 0);
}

#[test]
fn the_decay_time_is_the_set_one_within_fifteen_percent() {
    let mut report = Vec::new();
    for (sample_rate, decay, size, damping, band) in [
        (48_000.0, 1.0, 50.0, 0.0, 1000.0),
        (48_000.0, 1.0, 50.0, 0.0, 4000.0),
        (48_000.0, 2.5, 100.0, 0.0, 1000.0),
        (48_000.0, 0.4, 0.0, 0.0, 1000.0),
        (44_100.0, 1.8, 50.0, 0.0, 500.0),
        (96_000.0, 1.5, 75.0, 0.0, 2000.0),
        // With the default damping the low and middle bands keep the set time.
        (48_000.0, 1.8, 50.0, 40.0, 500.0),
        (48_000.0, 3.0, 100.0, 40.0, 250.0),
    ] {
        let (left, right) = impulse_response(sample_rate, &[("decay", decay), ("size", size), ("damping", damping)], decay * 1.2 + 0.3);
        for (side, response) in [("left", &left), ("right", &right)] {
            let measured = decay_time(&band_pass(response, band, 1.0, sample_rate), sample_rate);
            report.push(format!("{decay} s, size {size} %, damping {damping} %, {band} Hz, {sample_rate} Hz, {side}: {measured:.3} s ({:+.1} %)", (measured / decay - 1.0) * 100.0));
            assert!((measured / decay - 1.0).abs() < 0.15, "{}", report.last().unwrap());
        }
    }
    println!("{}", report.join("\n"));
}

/// The decay time (60 dB) in a narrow band around one frequency: four band-passes in a row
/// (which keep the slower-decaying lower bands out), then Schroeder's integration.
fn decay_time_at(response: &[f32], hz: f64, sample_rate: f64) -> f64 {
    let mut band: Vec<f32> = response.to_vec();
    for _ in 0..4 {
        band = band_pass(&band, hz, 6.0, sample_rate).iter().map(|x| *x as f32).collect();
    }
    decay_time(&band.iter().map(|x| *x as f64).collect::<Vec<f64>>(), sample_rate)
}

#[test]
fn the_damping_shortens_the_decay_of_the_high_frequencies_as_set() {
    // At 5 kHz the decay time is the set one times 10^(-damping/100).
    let sample_rate = 48_000.0;
    for (damping, decay) in [(50.0, 2.0), (100.0, 3.0), (30.0, 1.0), (0.0, 1.0)] {
        let (left, _) = impulse_response(sample_rate, &[("decay", decay), ("size", 60.0), ("damping", damping)], decay * 1.2 + 0.3);
        let high = decay_time_at(&left, 5000.0, sample_rate);
        let low = decay_time(&band_pass(&left, 200.0, 1.0, sample_rate), sample_rate);
        let expected = decay * 10f64.powf(-damping / 100.0);
        println!("damping {damping} %, {decay} s: {high:.3} s at 5 kHz (expected {expected:.3} s), {low:.3} s at 200 Hz");
        assert!((high / expected - 1.0).abs() < 0.15, "damping {damping} %: {high:.3} s at 5 kHz, expected {expected:.3} s");
        assert!((low / decay - 1.0).abs() < 0.15, "damping {damping} %: {low:.3} s at 200 Hz");
    }
}

#[test]
fn the_longest_decay_and_the_largest_size_stay_bounded_and_die_away() {
    for sample_rate in [22_050.0, 48_000.0] {
        let mut effect = create("basicreverb", sample_rate);
        for (id, value) in [("decay", 20.0), ("size", 100.0), ("damping", 0.0), ("mix", 100.0), ("lowcut", 20.0)] {
            set(&effect, id, value);
        }
        // Six seconds of full-scale noise and square wave, then silence.
        let frames = (6.0 * sample_rate) as usize;
        let mut noise = Noise(5);
        let input: Vec<f32> = (0..frames).map(|n| if n % 2000 < 1000 { noise.next() as f32 } else if (n / 40) % 2 == 0 { 1.0 } else { -1.0 }).collect();
        let (driven, _) = render(&mut effect, &input);
        assert!(peak(&driven) < 30.0, "bounded while driven: {}", peak(&driven));
        let second = sample_rate as usize;
        let (tail, _) = render(&mut effect, &vec![0.0f32; 8 * second]);
        assert!(tail.iter().all(|x| x.is_finite()));
        let levels: Vec<f64> = (0..8).map(|s| rms(&tail[s * second..(s + 1) * second])).collect();
        assert!(levels.windows(2).all(|pair| pair[1] < pair[0]), "every second is quieter than the one before: {levels:?}");
        // 20 s for 60 dB is 3 dB per second.
        let per_second = 20.0 * (levels[7] / levels[1]).log10() / 6.0;
        assert!((per_second + 3.0).abs() < 0.5, "{per_second:.2} dB per second");
    }
}

#[test]
fn a_constant_input_does_not_build_up_dc() {
    let sample_rate = 48_000.0;
    for lowcut in [20.0, 80.0, 500.0] {
        // A short decay: once the onset has died away nothing is left, however long the input
        // stays constant.
        let mut effect = create("basicreverb", sample_rate);
        for (id, value) in [("decay", 0.5), ("size", 100.0), ("mix", 100.0), ("lowcut", lowcut)] {
            set(&effect, id, value);
        }
        let (left, right) = render(&mut effect, &vec![0.8f32; 5 * 48_000]);
        for output in [&left, &right] {
            assert!(peak(&output[4 * 48_000..]) < 1e-5, "low cut {lowcut} Hz: peak {}", peak(&output[4 * 48_000..]));
        }
        // The longest decay: the onset still rings, around zero, and gets quieter.
        let mut effect = create("basicreverb", sample_rate);
        for (id, value) in [("decay", 20.0), ("size", 100.0), ("mix", 100.0), ("lowcut", lowcut)] {
            set(&effect, id, value);
        }
        let (left, right) = render(&mut effect, &vec![0.8f32; 8 * 48_000]);
        for output in [&left, &right] {
            let mean = |from: usize, to: usize| output[from * 48_000..to * 48_000].iter().map(|x| *x as f64).sum::<f64>() / ((to - from) * 48_000) as f64;
            assert!(mean(4, 8).abs() < 1e-3, "low cut {lowcut} Hz: mean {}", mean(4, 8));
            assert!(rms(&output[7 * 48_000..]) < rms(&output[3 * 48_000..4 * 48_000]), "low cut {lowcut} Hz: dying away");
        }
    }
}

#[test]
fn the_pre_delay_holds_the_reverb_back_and_the_low_cut_removes_the_lows() {
    let sample_rate = 48_000.0;
    for milliseconds in [0.0, 50.0, 200.0] {
        let (left, right) = impulse_response(sample_rate, &[("predelay", milliseconds)], 0.5);
        let first = left.iter().zip(&right).position(|(l, r)| l.abs() > 1e-7 || r.abs() > 1e-7).unwrap();
        let earliest = (milliseconds * 0.001 * sample_rate) as usize;
        // After the pre-delay the sound still has to cross the diffusers and the shortest line.
        assert!(first >= earliest && first < earliest + 2400, "{milliseconds} ms: first sound at frame {first}");
    }
    let level_at = |lowcut: f64, hz: f64| {
        let mut effect = create("basicreverb", sample_rate);
        for (id, value) in [("mix", 100.0), ("lowcut", lowcut), ("damping", 0.0)] {
            set(&effect, id, value);
        }
        let (left, _) = render(&mut effect, &sine(4 * 48_000, hz, sample_rate, 0.25));
        rms(&left[3 * 48_000..])
    };
    assert!(level_at(500.0, 60.0) < 0.05 * level_at(20.0, 60.0), "60 Hz is cut by a 500 Hz low cut");
    let (cut, open) = (level_at(500.0, 4000.0), level_at(20.0, 4000.0));
    assert!((cut / open - 1.0).abs() < 0.1, "4 kHz is not: {cut} against {open}");
}

#[test]
fn the_two_outputs_differ_and_the_wet_level_is_moderate() {
    let (left, right) = impulse_response(48_000.0, &[], 3.0);
    let (energy_left, energy_right): (f64, f64) = (left.iter().map(|x| (*x as f64).powi(2)).sum(), right.iter().map(|x| (*x as f64).powi(2)).sum());
    let cross: f64 = left.iter().zip(&right).map(|(l, r)| *l as f64 * *r as f64).sum();
    let correlation = cross / (energy_left * energy_right).sqrt();
    println!("default setting: wet energy of an impulse {:.2} dB (left), {:.2} dB (right), correlation {correlation:.3}", 10.0 * energy_left.log10(), 10.0 * energy_right.log10());
    assert!(correlation.abs() < 0.5, "decorrelated outputs: {correlation}");
    assert!((0.05..4.0).contains(&energy_left) && (0.05..4.0).contains(&energy_right) && (energy_left / energy_right).log10().abs() < 0.3);
}

#[test]
fn a_change_of_size_pre_delay_or_decay_does_not_click() {
    let sample_rate = 48_000.0;
    let input = sine(144_000, 220.0, sample_rate, 0.5);
    for (id, value) in [("size", 100.0), ("size", 0.0), ("predelay", 150.0), ("decay", 20.0), ("decay", 0.2), ("damping", 100.0), ("lowcut", 500.0), ("mix", 0.0)] {
        let mut effect = create("basicreverb", sample_rate);
        set(&effect, "mix", 100.0);
        let (before, _) = render(&mut effect, &input[..72_000]);
        set(&effect, id, value);
        let (after, _) = render(&mut effect, &input[72_000..]);
        // The wet signal of a 220 Hz sine is a 220 Hz sine; its steepest step scales with its
        // level. Nothing during the change is steeper than twice the steeper steady state.
        let settled = largest_step(&before[48_000..]).max(largest_step(&after[48_000..]));
        let joined: Vec<f32> = before[70_000..].iter().chain(&after[..48_000]).copied().collect();
        assert!(largest_step(&joined) < 2.0 * settled + 0.002, "{id} to {value}: step {} against a settled {settled}", largest_step(&joined));
    }
}
