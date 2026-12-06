//! Basic EQ: the measured response against the cookbook's analytic one.

use crate::{amplitude_at, create, db, largest_step, on_bin, render, set, sine, Noise};
use std::f64::consts::PI;

/// A biquad as `[b0, b1, b2, a0, a1, a2]`.
type Coefficients = [f64; 6];

/// The RBJ cookbook's peaking EQ.
fn peaking(hz: f64, gain_db: f64, q: f64, sample_rate: f64) -> Coefficients {
    let a = 10f64.powf(gain_db / 40.0);
    let w = 2.0 * PI * hz / sample_rate;
    let alpha = w.sin() / (2.0 * q);
    [1.0 + alpha * a, -2.0 * w.cos(), 1.0 - alpha * a, 1.0 + alpha / a, -2.0 * w.cos(), 1.0 - alpha / a]
}

/// The RBJ cookbook's shelves with slope S = 1; `high` picks the high shelf.
fn shelf(hz: f64, gain_db: f64, high: bool, sample_rate: f64) -> Coefficients {
    let a = 10f64.powf(gain_db / 40.0);
    let w = 2.0 * PI * hz / sample_rate;
    let (c, s) = (w.cos(), w.sin());
    let alpha = s / 2.0 * ((a + 1.0 / a) * (1.0 / 1.0 - 1.0) + 2.0).sqrt();
    let t = 2.0 * a.sqrt() * alpha;
    if high {
        [a * ((a + 1.0) + (a - 1.0) * c + t), -2.0 * a * ((a - 1.0) + (a + 1.0) * c), a * ((a + 1.0) + (a - 1.0) * c - t), (a + 1.0) - (a - 1.0) * c + t, 2.0 * ((a - 1.0) - (a + 1.0) * c), (a + 1.0) - (a - 1.0) * c - t]
    } else {
        [a * ((a + 1.0) - (a - 1.0) * c + t), 2.0 * a * ((a - 1.0) - (a + 1.0) * c), a * ((a + 1.0) - (a - 1.0) * c - t), (a + 1.0) + (a - 1.0) * c + t, -2.0 * ((a - 1.0) + (a + 1.0) * c), (a + 1.0) + (a - 1.0) * c - t]
    }
}

/// `|H(e^jw)|` of a biquad at `hz`.
fn magnitude(k: &Coefficients, hz: f64, sample_rate: f64) -> f64 {
    let w = 2.0 * PI * hz / sample_rate;
    let part = |c0: f64, c1: f64, c2: f64| {
        let (re, im) = (c0 + c1 * w.cos() + c2 * (2.0 * w).cos(), -c1 * w.sin() - c2 * (2.0 * w).sin());
        (re * re + im * im).sqrt()
    };
    part(k[0], k[1], k[2]) / part(k[3], k[4], k[5])
}

/// low freq, low gain, mid 1 freq/gain/Q, mid 2 freq/gain/Q, high freq, high gain, output.
const SETTINGS: [[f64; 11]; 5] = [
    [100.0, 6.0, 400.0, 0.0, 1.0, 2500.0, 0.0, 1.0, 8000.0, 0.0, 0.0],
    [100.0, 0.0, 400.0, -9.0, 4.0, 2500.0, 12.0, 0.5, 8000.0, 0.0, 0.0],
    [250.0, -12.0, 1000.0, 18.0, 8.0, 5000.0, -18.0, 0.3, 4000.0, 9.0, -6.0],
    [20.0, 18.0, 80.0, 6.0, 2.0, 12000.0, 6.0, 2.0, 18000.0, -18.0, 3.0],
    [500.0, -18.0, 150.0, -6.0, 0.7, 700.0, 3.0, 1.5, 1000.0, 18.0, 18.0],
];
const IDS: [&str; 11] = ["low_freq", "low_gain", "mid1_freq", "mid1_gain", "mid1_q", "mid2_freq", "mid2_gain", "mid2_q", "high_freq", "high_gain", "output"];

#[test]
fn the_default_setting_passes_the_signal_bit_for_bit() {
    for sample_rate in crate::RATES {
        let mut effect = create("basiceq", sample_rate);
        let input = Noise(11).block(20_000, 0.9);
        let (left, right) = render(&mut effect, &input);
        assert!(left == input && right == input, "{sample_rate} Hz");
        assert_eq!((effect.latency(), effect.tail_seconds()), (0, 0.0));
    }
}

#[test]
fn the_response_is_the_analytic_response_of_the_four_cookbook_biquads() {
    let mut worst = 0.0f64;
    for sample_rate in [44_100.0, 96_000.0] {
        for setting in SETTINGS {
            let mut effect = create("basiceq", sample_rate);
            for (id, value) in IDS.iter().zip(setting) {
                set(&effect, id, value);
            }
            // The effect holds frequencies at 0.45 of the sample rate.
            let held = |hz: f64| hz.min(0.45 * sample_rate);
            let sections = [
                shelf(held(setting[0]), setting[1], false, sample_rate),
                peaking(held(setting[2]), setting[3], setting[4], sample_rate),
                peaking(held(setting[5]), setting[6], setting[7], sample_rate),
                shelf(held(setting[8]), setting[9], true, sample_rate),
            ];
            let window = (sample_rate / 5.0) as usize;
            for wanted in [25.0, 60.0, 100.0, 250.0, 400.0, 1000.0, 2500.0, 5000.0, 8000.0, 12_000.0, 16_000.0, 19_000.0] {
                let hz = on_bin(wanted, window, sample_rate);
                effect.reset();
                // Three windows: the filters settle in the first two, the last is measured.
                let (left, right) = render(&mut effect, &sine(3 * window, hz, sample_rate, 0.05));
                let expected: f64 = sections.iter().map(|k| db(magnitude(k, hz, sample_rate))).sum::<f64>() + setting[10];
                for output in [&left, &right] {
                    let measured = db(amplitude_at(&output[2 * window..], hz, sample_rate) / 0.05);
                    worst = worst.max((measured - expected).abs());
                    assert!((measured - expected).abs() < 0.03, "{sample_rate} Hz, {setting:?}, {hz:.1} Hz: {measured:.3} dB, expected {expected:.3} dB");
                }
            }
        }
    }
    println!("largest deviation from the analytic response: {worst:.5} dB");
}

#[test]
fn a_jump_of_a_gain_or_a_frequency_does_not_click() {
    let sample_rate = 48_000.0;
    let input = sine(48_000, 110.0, sample_rate, 0.25);
    for (parameter, to) in [("low_gain", 18.0), ("output", 18.0), ("mid1_gain", -18.0), ("low_freq", 500.0)] {
        let mut effect = create("basiceq", sample_rate);
        set(&effect, "low_gain", 6.0);
        set(&effect, "mid1_freq", 110.0);
        let (before, _) = render(&mut effect, &input[..24_000]);
        set(&effect, parameter, to);
        let (after, _) = render(&mut effect, &input[24_000..]);
        // No step between two samples is larger than the steepest step of the louder of the two
        // steady signals (with a tenth to spare): the change is a ramp, not a jump.
        let settled = largest_step(&before[12_000..]).max(largest_step(&after[12_000..]));
        let joined: Vec<f32> = before[23_000..].iter().chain(&after[..12_000]).copied().collect();
        assert!(largest_step(&joined) <= settled * 1.1, "{parameter}: step {} against {settled}", largest_step(&joined));
    }
}
