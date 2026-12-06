//! Basic Drive: levels, the three curves, aliasing against a shaper without oversampling, DC.

use crate::{amplitude_at, create, db, on_bin, peak, render, rms, set, sine, Noise};

const LATENCY: usize = 31;

#[test]
fn a_mix_of_zero_is_the_input_delayed_by_the_latency() {
    for sample_rate in crate::RATES {
        let mut effect = create("basicdrive", sample_rate);
        set(&effect, "mix", 0.0);
        set(&effect, "drive", 36.0);
        assert_eq!(effect.latency() as usize, LATENCY);
        let input = Noise(21).block(30_000, 0.9);
        let (left, right) = render(&mut effect, &input);
        assert!(left[LATENCY..] == input[..30_000 - LATENCY] && left == right && left[..LATENCY].iter().all(|x| *x == 0.0), "{sample_rate} Hz");
    }
}

#[test]
fn a_quiet_signal_passes_the_default_setting_at_its_own_level() {
    // tanh(u) is u for small u; the oversampling filters are flat in the audio band; the wet
    // signal is in time with the dry one (a 50 % mix does not comb).
    for sample_rate in [44_100.0, 48_000.0, 96_000.0] {
        for mix in [100.0, 50.0] {
            let mut effect = create("basicdrive", sample_rate);
            set(&effect, "mix", mix);
            let window = 4800;
            // The tone filter, wide open at 20 kHz, takes a little off the top. At a mix below
            // 100 % its phase shift against the dry signal takes a little more.
            for (wanted, tolerance) in [(50.0, 0.02), (1000.0, 0.02), (5000.0, 0.2), (10_000.0, 0.8), (15_000.0, 2.5)] {
                let hz = on_bin(wanted, window, sample_rate);
                effect.reset();
                let (left, _) = render(&mut effect, &sine(4 * window, hz, sample_rate, 0.001));
                let level = db(amplitude_at(&left[3 * window..], hz, sample_rate) / 0.001);
                assert!(level.abs() < tolerance, "{hz:.0} Hz at {sample_rate} Hz, mix {mix} %: {level:.3} dB");
            }
        }
    }
}

#[test]
fn the_levels_of_the_three_curves_are_what_the_curves_say() {
    let sample_rate = 48_000.0;
    let run = |shape: f64, drive: f64, amplitude: f64| {
        let mut effect = create("basicdrive", sample_rate);
        set(&effect, "shape", shape);
        set(&effect, "drive", drive);
        let (left, _) = render(&mut effect, &sine(48_000, 100.0, sample_rate, amplitude));
        left[24_000..].to_vec()
    };
    // Hard: below the clip level nothing happens; far above it the output is a square wave of
    // level 1 (the band-limiting adds a few percent of overshoot at the edges).
    let clean = run(1.0, 0.0, 0.5);
    assert!((peak(&clean) - 0.5).abs() < 0.002 && (rms(&clean) - 0.5 / 2f64.sqrt()).abs() < 0.002);
    let square = run(1.0, 36.0, 1.0);
    assert!(rms(&square) > 0.97 && rms(&square) < 1.0 && peak(&square) < 1.2, "rms {}, peak {}", rms(&square), peak(&square));
    // Soft: tanh. A sine of level 1 peaks at tanh(1), and heavy drive approaches the square.
    let soft = run(0.0, 0.0, 1.0);
    assert!((peak(&soft) - 1f64.tanh()).abs() < 0.003, "peak {}", peak(&soft));
    let soft = run(0.0, 36.0, 1.0);
    assert!(rms(&soft) > 0.95 && peak(&soft) < 1.2);
    // 12 dB of drive on a quiet signal is 12 dB of gain.
    let quiet = run(0.0, 12.0, 0.001);
    assert!((db(peak(&quiet) / 0.001) - 12.0).abs() < 0.05);
    // Asymmetric: one side reaches 1, the other (1 - tanh 0.4)/(1 + tanh 0.4); after the DC
    // removal the two sides of the square are that far apart.
    let asymmetric = run(2.0, 36.0, 1.0);
    let bias = 0.4f64.tanh();
    let swing = 1.0 + (1.0 - bias) / (1.0 + bias);
    let (top, bottom) = asymmetric.iter().fold((f32::MIN, f32::MAX), |(top, bottom), x| (top.max(*x), bottom.min(*x)));
    assert!(((top - bottom) as f64 - swing).abs() < 0.25, "swing {} against {swing}", top - bottom);
    // The output gain is a plain gain on the wet signal.
    let mut effect = create("basicdrive", sample_rate);
    set(&effect, "shape", 1.0);
    set(&effect, "output", -12.0);
    let (left, _) = render(&mut effect, &sine(48_000, 100.0, sample_rate, 0.5));
    assert!((db(peak(&left[24_000..]) / 0.5) + 12.0).abs() < 0.05);
}

#[test]
fn the_symmetric_curves_make_odd_harmonics_only_and_the_asymmetric_one_even_ones_too() {
    let sample_rate = 48_000.0;
    let window = 4800;
    let hz = on_bin(200.0, window, sample_rate);
    for (shape, name) in [(0.0, "soft"), (1.0, "hard"), (2.0, "asymmetric")] {
        let mut effect = create("basicdrive", sample_rate);
        set(&effect, "shape", shape);
        set(&effect, "drive", 18.0);
        let (left, _) = render(&mut effect, &sine(20 * window, hz, sample_rate, 0.5));
        let measured = &left[19 * window..];
        let harmonic = |n: f64| db(amplitude_at(measured, hz * n, sample_rate) / amplitude_at(measured, hz, sample_rate));
        println!("{name}: 2nd {:.1} dB, 3rd {:.1} dB, 4th {:.1} dB, 5th {:.1} dB", harmonic(2.0), harmonic(3.0), harmonic(4.0), harmonic(5.0));
        assert!(harmonic(3.0) > -20.0, "{name}: a third harmonic");
        if shape < 2.0 {
            assert!(harmonic(2.0) < -80.0 && harmonic(4.0) < -80.0, "{name}: no even harmonics");
        } else {
            assert!(harmonic(2.0) > -25.0, "{name}: a second harmonic");
        }
    }
}

#[test]
fn the_asymmetric_curve_leaves_no_dc() {
    for sample_rate in [44_100.0, 96_000.0] {
        let mut effect = create("basicdrive", sample_rate);
        set(&effect, "shape", 2.0);
        set(&effect, "drive", 24.0);
        let second = sample_rate as usize;
        let (left, right) = render(&mut effect, &sine(3 * second, 100.0, sample_rate, 0.8));
        for output in [&left, &right] {
            let last = &output[2 * second..];
            let mean = last.iter().map(|x| *x as f64).sum::<f64>() / last.len() as f64;
            // The curve alone would leave the mean of the two sides, about -0.28.
            assert!(mean.abs() < 2e-3 && rms(last) > 0.5, "{sample_rate} Hz: mean {mean}");
        }
        // The symmetric curves are not touched by the DC removal: a constant stays.
        let mut effect = create("basicdrive", sample_rate);
        set(&effect, "shape", 1.0);
        let (left, _) = render(&mut effect, &vec![0.5f32; second]);
        assert!((left[second - 1] - 0.5).abs() < 1e-4, "hard curve, constant input: {}", left[second - 1]);
    }
}

/// The level in dB (against the fundamental) of everything below `limit` Hz that is not a
/// harmonic of `hz`: what folded back.
fn aliasing(signal: &[f32], hz: f64, limit: f64, sample_rate: f64) -> f64 {
    let bin = sample_rate / signal.len() as f64;
    let fundamental = (hz / bin).round() as usize;
    let mut energy = 0.0;
    for k in 1..(limit / bin) as usize {
        if k % fundamental != 0 {
            energy += amplitude_at(signal, k as f64 * bin, sample_rate).powi(2);
        }
    }
    db(energy.sqrt() / amplitude_at(signal, hz, sample_rate))
}

#[test]
fn oversampling_lowers_the_aliasing_of_a_shaper_at_the_plain_rate() {
    let sample_rate = 48_000.0;
    let window = 4800;
    // 5010 Hz: its harmonics above 24 kHz fold onto frequencies that are not harmonics.
    let hz = 5010.0;
    for (shape, name, drive, least) in [(0.0, "soft", 12.0, 20.0), (0.0, "soft", 24.0, 6.0), (1.0, "hard", 12.0, 6.0), (1.0, "hard", 24.0, 3.0)] {
        let mut effect = create("basicdrive", sample_rate);
        set(&effect, "shape", shape);
        set(&effect, "drive", drive);
        let input = sine(5 * window, hz, sample_rate, 0.5);
        let (left, _) = render(&mut effect, &input);
        // The reference: the same curve applied to the samples as they are.
        let gain = 10f64.powf(drive / 20.0);
        let plain: Vec<f32> = input.iter().map(|x| if shape == 0.0 { (*x as f64 * gain).tanh() as f32 } else { (*x as f64 * gain).clamp(-1.0, 1.0) as f32 }).collect();
        let (ours, reference) = (aliasing(&left[4 * window..], hz, 12_000.0, sample_rate), aliasing(&plain[4 * window..], hz, 12_000.0, sample_rate));
        println!("{name}, {drive} dB: aliasing below 12 kHz {ours:.1} dB oversampled, {reference:.1} dB at the plain rate");
        assert!(ours < reference - least, "{name}, {drive} dB: {ours:.1} dB against {reference:.1} dB");
    }
}

#[test]
fn the_tone_filter_is_a_low_pass_and_parameter_jumps_do_not_click() {
    let sample_rate = 48_000.0;
    let window = 4800;
    let level = |tone: f64, hz: f64| {
        let mut effect = create("basicdrive", sample_rate);
        set(&effect, "tone", tone);
        let (left, _) = render(&mut effect, &sine(4 * window, hz, sample_rate, 0.001));
        db(amplitude_at(&left[3 * window..], hz, sample_rate) / 0.001)
    };
    assert!((level(1000.0, 1000.0) + 3.01).abs() < 0.1, "-3 dB at the cutoff: {}", level(1000.0, 1000.0));
    assert!((level(1000.0, 4000.0) + 24.0).abs() < 1.5, "12 dB per octave: {}", level(1000.0, 4000.0));
    assert!(level(1000.0, 100.0).abs() < 0.05);
    let input = sine(96_000, 110.0, sample_rate, 0.25);
    for (id, value) in [("drive", 36.0), ("shape", 1.0), ("shape", 2.0), ("tone", 500.0), ("output", -24.0), ("output", 12.0), ("mix", 0.0)] {
        let mut effect = create("basicdrive", sample_rate);
        set(&effect, "drive", 6.0);
        let (before, _) = render(&mut effect, &input[..48_000]);
        set(&effect, id, value);
        let (after, _) = render(&mut effect, &input[48_000..]);
        let settled = crate::largest_step(&before[24_000..]).max(crate::largest_step(&after[24_000..]));
        let joined: Vec<f32> = before[40_000..].iter().chain(&after[..24_000]).copied().collect();
        assert!(crate::largest_step(&joined) <= settled * 1.25 + 1e-4, "{id} to {value}: step {} against a settled {settled}", crate::largest_step(&joined));
    }
}
