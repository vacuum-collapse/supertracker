//! Basic Delay: where the echoes fall, how they decay, which side they are on.

use crate::{create, largest_step, peak, render, rms, run, set, sine, Noise};

/// The frames of the samples of `signal` that are not zero.
fn echoes(signal: &[f32]) -> Vec<usize> {
    signal.iter().enumerate().filter(|(_, x)| x.abs() > 1e-9).map(|(n, _)| n).collect()
}

fn impulse(frames: usize) -> Vec<f32> {
    let mut signal = vec![0.0f32; frames];
    signal[0] = 1.0;
    signal
}

#[test]
fn a_mix_of_zero_is_the_dry_signal() {
    let mut effect = create("basicdelay", 48_000.0);
    set(&effect, "mix", 0.0);
    let input = Noise(21).block(30_000, 0.9);
    let (left, right) = render(&mut effect, &input);
    assert!(left == input && right == input);
    assert_eq!(effect.latency(), 0);
}

#[test]
fn the_echo_falls_on_the_set_time_to_the_frame() {
    for sample_rate in crate::RATES {
        for milliseconds in [1.0, 10.0, 37.3, 250.0, 1234.5, 2000.0] {
            let mut effect = create("basicdelay", sample_rate);
            for (id, value) in [("time", milliseconds), ("feedback", 0.0), ("mix", 100.0)] {
                set(&effect, id, value);
            }
            let (left, right) = render(&mut effect, &impulse((sample_rate * 2.2) as usize));
            // The parameter is stored normalized on a logarithmic scale; this is what it holds.
            let held = effect.descriptor().params[0].physical(effect.parameter(0));
            assert!((held - milliseconds).abs() < 1e-6);
            let expected = (held * 0.001 * sample_rate).round() as usize;
            assert_eq!((echoes(&left), echoes(&right)), (vec![expected], vec![expected]), "{milliseconds} ms at {sample_rate} Hz");
            assert_eq!(left[expected], 1.0, "the first echo is the input itself");
            assert!((expected as f64 / sample_rate * 1000.0 - milliseconds).abs() <= 500.0 / sample_rate + 1e-9, "within half a frame");
        }
    }
}

#[test]
fn a_synced_delay_is_the_note_value_at_the_song_tempo() {
    let sample_rate = 48_000.0;
    let labels: Vec<&str> = {
        let info = &create("basicdelay", sample_rate).descriptor().params[2];
        (0..info.label_count()).map(|i| info.label(i).unwrap().to_str().unwrap()).collect()
    };
    assert_eq!(labels, ["1/32T", "1/32", "1/32D", "1/16T", "1/16", "1/16D", "1/8T", "1/8", "1/8D", "1/4T", "1/4", "1/4D", "1/2T", "1/2", "1/2D", "1 bar"]);
    // (division, tempo, seconds)
    let cases = [
        (1.0, 120.0, 0.0625),
        (0.0, 120.0, 0.0625 * 2.0 / 3.0),
        (4.0, 120.0, 0.125),
        (7.0, 120.0, 0.25),
        (6.0, 120.0, 0.25 * 2.0 / 3.0),
        (8.0, 120.0, 0.375),
        (10.0, 90.0, 60.0 / 90.0),
        (11.0, 140.0, 1.5 * 60.0 / 140.0),
        (13.0, 174.0, 2.0 * 60.0 / 174.0),
        (15.0, 120.0, 2.0),
        // A bar at 40 BPM is 6 s, more than the lines hold: halved to 3 s.
        (15.0, 40.0, 3.0),
        // ... and at 20 BPM it is 12 s: halved twice.
        (15.0, 20.0, 3.0),
    ];
    for (division, tempo, seconds) in cases {
        let mut effect = create("basicdelay", sample_rate);
        for (id, value) in [("sync", 1.0), ("division", division), ("feedback", 0.0), ("mix", 100.0), ("time", 5.0)] {
            set(&effect, id, value);
        }
        effect.set_tempo(tempo);
        let (left, _) = render(&mut effect, &impulse((sample_rate * 3.2) as usize));
        assert_eq!(echoes(&left), vec![(seconds * sample_rate).round() as usize], "{} at {tempo} BPM", labels[division as usize]);
    }
}

#[test]
fn every_echo_is_the_feedback_times_the_one_before() {
    let sample_rate = 48_000.0;
    for feedback in [25.0, 50.0, 95.0] {
        let mut effect = create("basicdelay", sample_rate);
        for (id, value) in [("time", 100.0), ("feedback", feedback), ("damping", 20_000.0), ("mix", 100.0)] {
            set(&effect, id, value);
        }
        // A plateau of 20 ms: long enough for the damping filter (wide open) to settle on it.
        let mut input = vec![0.0f32; 48_000];
        input[..960].fill(0.5);
        let (left, _) = render(&mut effect, &input);
        let plateau = |echo: usize| left[echo * 4800 + 900] as f64;
        assert_eq!(plateau(1), 0.5);
        for echo in 2..9 {
            let ratio = plateau(echo) / plateau(echo - 1);
            assert!((ratio - feedback * 0.01).abs() < 1e-3, "feedback {feedback} %: echo {echo} is {ratio:.5} of the one before");
        }
        // The tail estimate covers the audible part of the echoes.
        let tail = effect.tail_seconds();
        let expected = 0.1 * ((-4.5 * std::f64::consts::LN_10 / (feedback * 0.01f64).ln()).ceil() + 1.0) + 0.05;
        assert!((tail - expected).abs() < 1e-9, "tail {tail}");
    }
}

#[test]
fn the_damping_darkens_every_echo_after_the_first() {
    let sample_rate = 48_000.0;
    let mut effect = create("basicdelay", sample_rate);
    for (id, value) in [("time", 100.0), ("feedback", 90.0), ("damping", 500.0), ("mix", 100.0)] {
        set(&effect, id, value);
    }
    let mut input = vec![0.0f32; 30_000];
    input[..2400].copy_from_slice(&Noise(6).block(2400, 0.8));
    let (left, _) = render(&mut effect, &input);
    assert!(left[4800..7200] == input[..2400], "the first echo is not filtered");
    // How bright an echo is: the level of its sample-to-sample differences against its level.
    let brightness = |echo: usize| {
        let part = &left[echo * 4800..echo * 4800 + 2400];
        let steps: Vec<f32> = part.windows(2).map(|pair| pair[1] - pair[0]).collect();
        rms(&steps) / rms(part)
    };
    assert!(brightness(2) < 0.25 * brightness(1), "the second echo is darker: {} against {}", brightness(2), brightness(1));
    assert!(brightness(3) < 0.8 * brightness(2) && brightness(4) < brightness(3), "and the later ones darker still");
}

#[test]
fn ping_pong_echoes_alternate_between_left_and_right() {
    let sample_rate = 48_000.0;
    let mut effect = create("basicdelay", sample_rate);
    for (id, value) in [("time", 50.0), ("feedback", 80.0), ("damping", 20_000.0), ("mode", 1.0), ("mix", 100.0)] {
        set(&effect, id, value);
    }
    // A short burst on the left only: both channels' inputs go into the echoes as their sum.
    let mut left = vec![0.0f32; 24_000];
    left[..480].copy_from_slice(&sine(480, 1000.0, sample_rate, 0.8));
    let mut right = vec![0.0f32; 24_000];
    run(&mut effect, &mut left, &mut right, 512);
    let level = |signal: &[f32], echo: usize| rms(&signal[echo * 2400..echo * 2400 + 480]);
    let mut before = f64::INFINITY;
    for echo in 1..8 {
        let (here, there) = if echo % 2 == 1 { (&left, &right) } else { (&right, &left) };
        assert!(level(there, echo) < 1e-9, "echo {echo} is on one side only");
        assert!(level(here, echo) > 1e-3 && level(here, echo) < before, "echo {echo} is there, and lower than the one before");
        if echo > 1 {
            assert!((level(here, echo) / before - 0.8).abs() < 0.02, "echo {echo}: {} of the one before", level(here, echo) / before);
        }
        before = level(here, echo);
    }
    // In stereo mode each side keeps its own echoes.
    let mut effect = create("basicdelay", sample_rate);
    for (id, value) in [("time", 50.0), ("feedback", 80.0), ("mix", 100.0)] {
        set(&effect, id, value);
    }
    let mut left = vec![0.0f32; 24_000];
    left[..480].copy_from_slice(&sine(480, 1000.0, sample_rate, 0.8));
    let mut right = vec![0.0f32; 24_000];
    run(&mut effect, &mut left, &mut right, 512);
    assert!(peak(&right) == 0.0 && level(&left, 1) > 0.1 && level(&left, 2) > 0.05);
}

#[test]
fn a_change_of_time_or_mode_does_not_click() {
    let sample_rate = 48_000.0;
    let input = sine(96_000, 220.0, sample_rate, 0.5);
    let steepest = 0.5 * 2.0 * std::f64::consts::PI * 220.0 / sample_rate;
    for (changes, feedback) in [(vec![("time", 100.0)], 0.0), (vec![("time", 1.0)], 0.0), (vec![("time", 2000.0)], 50.0), (vec![("sync", 1.0)], 30.0), (vec![("mode", 1.0)], 50.0), (vec![("mix", 0.0)], 50.0), (vec![("feedback", 0.0)], 50.0), (vec![("damping", 500.0)], 50.0)] {
        let mut effect = create("basicdelay", sample_rate);
        for (id, value) in [("time", 250.0), ("feedback", feedback), ("mix", 100.0), ("damping", 20_000.0)] {
            set(&effect, id, value);
        }
        let (before, _) = render(&mut effect, &input[..48_000]);
        for (id, value) in &changes {
            set(&effect, id, *value);
        }
        let (after, right) = render(&mut effect, &input[48_000..]);
        let joined: Vec<f32> = before[40_000..].iter().chain(&after).copied().collect();
        // The output is a sum of sines of 220 Hz with a total level below 0.5 / (1 - feedback)
        // (0.5 * 1.5 while two taps cross): its steepest step, and a little for the fades.
        let allowed = steepest * (1.0 / (1.0 - feedback * 0.01)).max(1.0) * 1.6 + 0.002;
        assert!(largest_step(&joined) < allowed && largest_step(&right) < allowed, "{changes:?}: step {} (allowed {allowed})", largest_step(&joined));
    }
    // More feedback makes the echoes louder, smoothly: the steps grow with the level, no faster.
    // (200 Hz and 10 ms: every echo is in phase with the one before, so the level only rises.)
    let input = sine(96_000, 200.0, sample_rate, 0.5);
    let mut effect = create("basicdelay", sample_rate);
    for (id, value) in [("time", 10.0), ("feedback", 0.0), ("mix", 100.0), ("damping", 20_000.0)] {
        set(&effect, id, value);
    }
    render(&mut effect, &input[..48_000]);
    set(&effect, "feedback", 95.0);
    let (after, _) = render(&mut effect, &input[48_000..]);
    let settled = largest_step(&after[40_000..]);
    assert!(largest_step(&after) <= settled * 1.05, "feedback: step {} against a settled {settled}", largest_step(&after));
    // Several changes in a row, each before the fade of the one before is over.
    let mut effect = create("basicdelay", sample_rate);
    set(&effect, "mix", 100.0);
    let mut output = Vec::new();
    for (round, chunk) in input.chunks(480).enumerate() {
        set(&effect, "time", 50.0 + 400.0 * ((round * 37) % 11) as f64 / 11.0);
        output.extend(render(&mut effect, chunk).0);
    }
    assert!(largest_step(&output) < steepest * 2.0 + 0.002, "step {}", largest_step(&output));
}
