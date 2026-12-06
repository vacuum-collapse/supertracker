//! Basic Drive: levels, the three curves, aliasing against a shaper without oversampling, DC,
//! the tube stage and its sag.

use crate::{amplitude_at, create, db, on_bin, peak, render, rms, run, set, sine, Noise};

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

// ---- The tube stage -----------------------------------------------------------------------

#[test]
fn the_tube_stage_makes_a_second_harmonic_that_the_symmetric_curves_do_not() {
    let sample_rate = 48_000.0;
    let window = 4800;
    let hz = on_bin(200.0, window, sample_rate);
    let harmonics = |tube: f64, shape: f64, drive: f64, amplitude: f64| {
        let mut effect = create("basicdrive", sample_rate);
        set(&effect, "tube", tube);
        set(&effect, "shape", shape);
        set(&effect, "drive", drive);
        let (left, _) = render(&mut effect, &sine(20 * window, hz, sample_rate, amplitude));
        let measured = &left[19 * window..];
        [2.0, 3.0, 4.0, 5.0].map(|n| db(amplitude_at(measured, hz * n, sample_rate) / amplitude_at(measured, hz, sample_rate)))
    };
    for (drive, amplitude) in [(0.0, 0.25), (6.0, 0.5), (18.0, 0.5)] {
        let tube = harmonics(1.0, 0.0, drive, amplitude);
        let soft = harmonics(0.0, 0.0, drive, amplitude);
        let hard = harmonics(0.0, 1.0, drive, amplitude);
        println!("drive {drive} dB, level {amplitude}: tube 2nd {:.1} 3rd {:.1} 4th {:.1} 5th {:.1} dB; soft 2nd {:.1} dB, hard 2nd {:.1} dB", tube[0], tube[1], tube[2], tube[3], soft[0], hard[0]);
        assert!(tube[0] > -36.0 && tube[0] > soft[0] + 40.0 && tube[0] > hard[0] + 40.0, "drive {drive}: 2nd harmonic {:.1} dB against {:.1} and {:.1} dB", tube[0], soft[0], hard[0]);
    }
    // A quiet signal bends as the curve says: u + u^2/6 puts the second harmonic at a twelfth
    // of the level (-61.6 dB for a sine of 0.01), and the level itself is unchanged.
    let quiet = harmonics(1.0, 0.0, 0.0, 0.01);
    assert!((quiet[0] - db(0.01 / 12.0)).abs() < 1.0, "second harmonic of a quiet sine: {:.2} dB", quiet[0]);
    // The switch replaces the curve whatever the Shape is.
    assert_eq!(harmonics(1.0, 0.0, 12.0, 0.5), harmonics(1.0, 1.0, 12.0, 0.5));
}

#[test]
fn the_tube_stage_is_bounded_leaves_no_dc_and_keeps_the_latency() {
    for sample_rate in crate::RATES {
        for sag in [0.0, 100.0] {
            let mut effect = create("basicdrive", sample_rate);
            set(&effect, "tube", 1.0);
            set(&effect, "drive", 36.0);
            set(&effect, "sag", sag);
            assert_eq!(effect.latency() as usize, LATENCY);
            let second = sample_rate as usize;
            // Full scale: a sine, a square wave, noise and a constant.
            let mut input = sine(2 * second, 100.0, sample_rate, 1.0);
            let sine_end = input.len();
            input.extend((0..second).map(|n| if (n / 97) % 2 == 0 { 1.0f32 } else { -1.0 }));
            input.extend(Noise(8).block(second, 1.0));
            input.extend(vec![1.0f32; second]);
            let (left, right) = render(&mut effect, &input);
            // The stage lies between -1 and 1.83 and the offset that is taken off does too, so
            // their difference stays below 2.83; the overshoot of the band-limiting comes on top.
            assert!(left.iter().all(|x| x.is_finite()) && left == right && peak(&left) < 3.4, "{sample_rate} Hz, sag {sag}: peak {}", peak(&left));
            let last = &left[sine_end - second..sine_end];
            let mean = last.iter().map(|x| *x as f64).sum::<f64>() / last.len() as f64;
            assert!(mean.abs() < 2e-3 && rms(last) > 0.4, "{sample_rate} Hz, sag {sag}: mean {mean}, rms {}", rms(last));
        }
    }
}

/// A quiet tone, one second of a loud one, the quiet tone again: the level (dB against the
/// input) of the quiet tone before, of the loud one at its end, of the quiet one in the 50 ms
/// after the loud one (from 10 ms on), and one second later.
fn sag_levels(sag: f64) -> [f64; 4] {
    let sample_rate = 48_000.0;
    let hz = 200.0;
    let (quiet, loud) = (0.02, 0.9);
    let mut effect = create("basicdrive", sample_rate);
    set(&effect, "tube", 1.0);
    set(&effect, "drive", 12.0);
    set(&effect, "sag", sag);
    let mut input = sine(48_000, hz, sample_rate, quiet);
    input.extend(sine(48_000, hz, sample_rate, loud));
    input.extend(sine(96_000, hz, sample_rate, quiet));
    let (left, _) = render(&mut effect, &input);
    let level = |from: usize, frames: usize, amplitude: f64| db(amplitude_at(&left[from + LATENCY..from + LATENCY + frames], hz, sample_rate) / amplitude);
    [level(43_200, 4800, quiet), level(91_200, 4800, loud), level(96_480, 2400, quiet), level(186_000, 4800, quiet)]
}

#[test]
fn sag_lowers_the_gain_while_a_loud_tone_lasts_and_recovers_after_it() {
    let [before, during, after, later] = sag_levels(100.0);
    let [plain_before, plain_during, plain_after, plain_later] = sag_levels(0.0);
    println!("sag 100 %: quiet {before:.2} dB, loud {during:.2} dB, 10-60 ms after {after:.2} dB, 1 s after {later:.2} dB");
    println!("sag   0 %: quiet {plain_before:.2} dB, loud {plain_during:.2} dB, 10-60 ms after {plain_after:.2} dB, 1 s after {plain_later:.2} dB");
    // A quiet tone hardly loads the supply: 12 dB of drive is 12 dB of gain either way.
    assert!((plain_before - 12.0).abs() < 0.1 && (before - plain_before).abs() < 0.8, "quiet: {before:.2} dB against {plain_before:.2} dB");
    // The loud tone is several dB quieter with sag, and the quiet tone right after it still is
    // (the supply takes 200 ms to come back), then returns to where it was.
    assert!(during < plain_during - 3.0 && during > plain_during - 8.0, "loud: {during:.2} dB against {plain_during:.2} dB");
    assert!(after < before - 2.0, "right after: {after:.2} dB against {before:.2} dB before");
    assert!((later - before).abs() < 0.1, "recovered: {later:.2} dB against {before:.2} dB");
    // Without sag the gain of the quiet tone does not depend on what came before it (right
    // after the loud tone it rides on what is left of the removed offset, a slightly
    // different point of the curve).
    assert!((plain_after - plain_before).abs() < 0.6 && (plain_later - plain_before).abs() < 0.01, "sag 0: {plain_after:.3} and {plain_later:.3} dB against {plain_before:.3} dB");
}

#[test]
fn sag_of_zero_is_no_sag_and_sag_without_the_tube_stage_does_nothing() {
    let sample_rate = 48_000.0;
    let input: Vec<f32> = Noise(4).block(48_000, 1.0).iter().enumerate().map(|(n, x)| x * if (n / 6000) % 2 == 0 { 1.0 } else { 0.05 }).collect();
    // The three curves: every Sag value gives, bit for bit, what the effect gave before it had one.
    for shape in [0.0, 1.0, 2.0] {
        let output = |sag: f64| {
            let mut effect = create("basicdrive", sample_rate);
            set(&effect, "shape", shape);
            set(&effect, "drive", 18.0);
            set(&effect, "sag", sag);
            render(&mut effect, &input).0
        };
        assert!(output(0.0) == output(100.0), "shape {shape}");
    }
    // The tube stage at Sag 0 is a curve without memory (but for the 10 Hz offset removal):
    // a signal and the same signal after a loud passage come out the same.
    let mut effect = create("basicdrive", sample_rate);
    set(&effect, "tube", 1.0);
    set(&effect, "drive", 18.0);
    let tone = sine(24_000, 300.0, sample_rate, 0.05);
    let mut signal = tone.clone();
    signal.extend(sine(24_000, 300.0, sample_rate, 1.0));
    signal.extend(vec![0.0f32; 48_000]);
    signal.extend(&tone);
    let (left, _) = render(&mut effect, &signal);
    let (first, second) = (&left[12_000..24_000], &left[96_000 + 12_000..96_000 + 24_000]);
    let difference = first.iter().zip(second).fold(0.0f64, |worst, (a, b)| worst.max((*a as f64 - *b as f64).abs()));
    assert!(difference < 1e-4 * peak(first), "difference {difference} at a peak of {}", peak(first));
    // And with sag the two differ while the loud passage is still in the supply.
    let mut effect = create("basicdrive", sample_rate);
    set(&effect, "tube", 1.0);
    set(&effect, "drive", 18.0);
    set(&effect, "sag", 100.0);
    let mut signal = sine(24_000, 300.0, sample_rate, 1.0);
    signal.extend(&tone);
    let (sagging, _) = render(&mut effect, &signal);
    assert!(rms(&sagging[24_100..26_000]) < 0.8 * rms(&first[100..2000]));
}

#[test]
fn the_tube_stage_does_not_depend_on_the_block_size_and_its_switches_do_not_click() {
    let sample_rate = 48_000.0;
    let input: Vec<f32> = Noise(31).block(40_000, 1.0).iter().enumerate().map(|(n, x)| x * (0.1 + 0.9 * (0.5 + 0.5 * (n as f32 * 0.0007).sin()))).collect();
    let mut outputs = Vec::new();
    for block in [1usize, 7, 64, 512, 4096] {
        let mut effect = create("basicdrive", sample_rate);
        set(&effect, "tube", 1.0);
        set(&effect, "drive", 15.0);
        set(&effect, "sag", 60.0);
        set(&effect, "tone", 6000.0);
        set(&effect, "mix", 80.0);
        let (mut left, mut right) = (input.clone(), input.iter().rev().copied().collect::<Vec<f32>>());
        run(&mut effect, &mut left, &mut right, block);
        outputs.push((left, right));
    }
    assert!(outputs[1..].iter().all(|output| output == &outputs[0]), "the same output for every block size");
    assert!(outputs[0].0 != outputs[0].1, "the two channels sag on their own");
    let input = sine(96_000, 110.0, sample_rate, 0.25);
    for (tube, id, value) in [(0.0, "tube", 1.0), (1.0, "tube", 0.0), (1.0, "sag", 100.0), (1.0, "drive", 36.0)] {
        let mut effect = create("basicdrive", sample_rate);
        set(&effect, "drive", 6.0);
        set(&effect, "tube", tube);
        let (before, _) = render(&mut effect, &input[..48_000]);
        set(&effect, id, value);
        let (after, _) = render(&mut effect, &input[48_000..]);
        let settled = crate::largest_step(&before[24_000..]).max(crate::largest_step(&after[24_000..]));
        let joined: Vec<f32> = before[40_000..].iter().chain(&after[..24_000]).copied().collect();
        assert!(crate::largest_step(&joined) <= settled * 1.25 + 1e-4, "{id} to {value}: step {} against a settled {settled}", crate::largest_step(&joined));
    }
}
