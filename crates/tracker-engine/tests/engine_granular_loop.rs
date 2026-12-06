//! Sampler Granular with `grain_loop`: one looped grain (forward, backward, ping-pong).
//!
//! The read position is followed frame by frame through the voice playhead snapshot (its
//! window is the grain's region, its one grain the read position and window level), and the
//! sound is checked against the sample with slow signals that the voice filter leaves alone.
#![cfg(feature = "engine")]

mod engine_support_b;

use engine_support_b::engine::Engine;
use tracker_engine::engine::*;

const N: usize = 48000;

fn looped(grain_loop: i32, shape: i32, position: f32, size: f32) -> STInstrument {
    let mut p = default_instrument();
    p.mode = ST_MODE_GRANULAR;
    (p.attack, p.decay, p.sustain, p.release) = (0.0, 0.0, 1.0, 0.005);
    p.volume = 1.0;
    p.cutoff = 22000.0;
    (p.grain_loop, p.grain_shape, p.grain_position, p.grain_size) = (grain_loop, shape, position, size);
    // The start and end points are not the looped grain's: these would leave it no room.
    (p.start, p.end) = (0.4, 0.45);
    p
}

fn engine_at(p: STInstrument, left: &[f32], right: Option<&[f32]>, rate: f64) -> Engine {
    let mut e = Engine::new();
    e.begin_update();
    e.set_track_count(1);
    e.set_timing(120.0, 4, 0.0);
    let mut track = default_track();
    (track.volume, track.delay_send, track.reverb_send) = (1.0, 0.0, 0.0);
    e.set_track(0, track);
    e.set_instrument(0, p);
    assert!(e.set_sample(0, left, right, rate));
    e.set_pattern(0, 16);
    e.commit_update();
    e.watch_voice_positions(0);
    e
}

fn engine(p: STInstrument, pcm: &[f32]) -> Engine {
    engine_at(p, pcm, None, 48000.0)
}

/// A ramp from 0.1 to 0.9 over `frames` frames: its value tells where it was read.
fn ramp(frames: usize) -> Vec<f32> {
    (0..frames).map(|frame| 0.1 + 0.8 * frame as f32 / frames as f32).collect()
}

fn ramp_at(frames: usize, place: f64) -> f64 {
    0.1 + 0.8 * place / frames as f64
}

/// One output frame and the grain as the snapshot has it after that frame.
#[derive(Clone, Copy, Debug)]
struct Frame {
    l: f32,
    r: f32,
    /// Where the sample was read for this frame, and the window it was multiplied by.
    read: f64,
    window: f32,
    direction: i32,
    /// The region: first frame and one past its last.
    first: f64,
    end: f64,
}

/// Renders `frames` frames one at a time, reading the snapshot after each.
fn follow(e: &mut Engine, frames: usize) -> Vec<Frame> {
    let mut out = Vec::with_capacity(frames);
    let mut snapshot = vec![STVoicePosition::default(); ST_VOICE_POSITION_CAPACITY];
    for _ in 0..frames {
        let (mut l, mut r) = ([0.0f32], [0.0f32]);
        e.render(&mut l, &mut r);
        let (count, _) = e.voice_positions(&mut snapshot);
        assert_eq!(count, 1, "one voice sounds");
        let v = snapshot[0];
        assert_eq!(v.grain_count, 1, "a looped grain is one grain");
        out.push(Frame { l: l[0], r: r[0], read: v.grain_positions[0], window: v.grain_levels[0], direction: v.direction, first: v.window_start, end: v.window_end });
    }
    out
}

fn play(p: STInstrument, pcm: &[f32], note: i32, frames: usize) -> Vec<Frame> {
    let mut e = engine(p, pcm);
    e.note_on(0, 0, note, 127);
    follow(&mut e, frames)
}

/// The same note as a reversed voice (the step's Reverse effect).
fn play_reversed(p: STInstrument, pcm: &[f32], frames: usize) -> Vec<Frame> {
    let mut e = engine(p, pcm);
    let mut step = default_step();
    (step.note, step.velocity) = (60, 127);
    step.fx1 = STStepFX { type_: ST_FX_REVERSE, value: 1.0 };
    e.preview_step(0, step, &[], 10.0);
    follow(&mut e, frames)
}

/// The level of a full-scale constant sample through the voice (velocity, pan law, track).
fn unit_gain() -> f64 {
    let frames = play(looped(ST_GRAIN_LOOP_FORWARD, ST_GRAIN_SHAPE_SQUARE, 0.5, 0.1), &vec![1.0f32; N], 60, 2000);
    let gain = frames[1999].l as f64;
    assert!(gain > 0.3 && gain < 2.0 && (frames[1500].l as f64 - gain).abs() < 1e-5, "a constant comes out constant: {gain}");
    gain
}

/// The frames at which the read position wrapped or turned (the first frame of each new pass).
fn passes(frames: &[Frame]) -> Vec<usize> {
    (1..frames.len())
        .filter(|&n| {
            let (before, now) = (frames[n - 1], frames[n]);
            now.direction != before.direction || ((now.read - now.first) - (before.read - before.first)) * before.direction as f64 <= 0.0
        })
        .collect()
}

#[test]
fn the_region_is_centred_on_the_position_and_moved_inward_at_the_ends() {
    let pcm = ramp(N);
    let region = |position: f32, size: f32| {
        let frames = play(looped(ST_GRAIN_LOOP_FORWARD, ST_GRAIN_SHAPE_SQUARE, position, size), &pcm, 60, 4);
        (frames[0].first, frames[0].end)
    };
    // 0.1 s is 4800 frames, half of them on each side of the position.
    assert_eq!(region(0.5, 0.1), (21600.0, 26400.0));
    assert_eq!(region(0.25, 0.05), (10800.0, 13200.0));
    // (The instrument's start and end, 0.4 and 0.45 here, do not hold it.)
    assert_eq!(region(0.9, 0.1), (40800.0, 45600.0));
    // Past an end of the sample the region is moved inward at its full length.
    assert_eq!(region(0.0, 0.1), (0.0, 4800.0));
    assert_eq!(region(0.01, 0.1), (0.0, 4800.0));
    assert_eq!(region(1.0, 0.1), (43200.0, 48000.0));
    assert_eq!(region(0.99, 0.1), (43200.0, 48000.0));
    // The longest grain is a second: here the whole sample, wherever the position is.
    assert_eq!(region(0.2, 1.0), (0.0, 48000.0));
    assert_eq!(region(0.5, 0.75), (6000.0, 42000.0));
    // The shortest the instrument can ask for.
    assert_eq!(region(0.5, 0.002), (23952.0, 24048.0));

    // A grain is never longer than the sample.
    let short = ramp(1000);
    let frames = play(looped(ST_GRAIN_LOOP_FORWARD, ST_GRAIN_SHAPE_SQUARE, 0.3, 0.5), &short, 60, 2100);
    assert_eq!((frames[0].first, frames[0].end), (0.0, 1000.0));
    assert_eq!(passes(&frames), [1000, 2000]);

    // The length is in seconds of the sample: 0.1 s of a 44.1 kHz sample is 4410 frames.
    let p = looped(ST_GRAIN_LOOP_FORWARD, ST_GRAIN_SHAPE_SQUARE, 0.5, 0.1);
    let mut e = engine_at(p, &ramp(44100), None, 44100.0);
    e.note_on(0, 0, 60, 127);
    let frames = follow(&mut e, 4);
    assert_eq!((frames[0].first, frames[0].end), (19845.0, 24255.0));

    // The first frame is read at the region's start, and the sound is the sample there.
    let gain = unit_gain();
    let frames = play(looped(ST_GRAIN_LOOP_FORWARD, ST_GRAIN_SHAPE_SQUARE, 0.25, 0.05), &pcm, 60, 2400);
    assert_eq!(frames[0].read, 10800.0);
    for n in [600, 1200, 2399] {
        assert!((frames[n].l as f64 / gain - ramp_at(N, 10800.0 + n as f64)).abs() < 2e-3, "frame {n}: {}", frames[n].l as f64 / gain);
    }
}

#[test]
fn the_loop_is_as_long_as_the_grain_at_any_pitch() {
    let pcm = ramp(N);
    // 0.05 s: 2400 frames of the sample. Notes: unison, an octave up and down, a fifth up.
    for (note, rate) in [(60, 1.0f64), (72, 2.0), (48, 0.5), (67, 2.0f64.powf(7.0 / 12.0)), (53, 2.0f64.powf(-7.0 / 12.0))] {
        let frames = play(looped(ST_GRAIN_LOOP_FORWARD, ST_GRAIN_SHAPE_SQUARE, 0.5, 0.05), &pcm, note, 30_000);
        let wraps = passes(&frames);
        let period = 2400.0 / rate;
        assert!(wraps.len() >= 5, "note {note} wraps");
        for (number, &at) in wraps.iter().enumerate() {
            // The frames left over at one wrap are carried into the next pass: the wraps stay
            // on the grid of the grain's length and do not drift.
            let expected = period * (number + 1) as f64;
            assert!((at as f64 - expected).abs() < 1.0 + 1e-6 * expected, "note {note}: wrap {number} at frame {at}, not {expected:.2}");
        }
        // Between wraps the position moves by the note's rate, inside the region.
        for n in 1..frames.len() {
            assert!(frames[n].read >= 22800.0 && frames[n].read < 25200.0, "note {note}: frame {n} reads {}", frames[n].read);
            if !wraps.contains(&n) {
                assert!((frames[n].read - frames[n - 1].read - rate).abs() < 1e-3 * rate, "note {note}: frame {n} steps {}", frames[n].read - frames[n - 1].read);
            }
        }
        if rate == rate.round() || rate == 0.5 {
            let exact: Vec<usize> = (1..=wraps.len()).map(|number| (period * number as f64) as usize).collect();
            assert_eq!(wraps, exact, "note {note}");
        }
    }
}

#[test]
fn forward_backward_and_ping_pong_travel_as_named() {
    let pcm = ramp(N);
    let gain = unit_gain();
    let (first, length) = (22800.0, 2400.0);
    let heard = |frames: &[Frame], n: usize| frames[n].l as f64 / gain;

    let forward = play(looped(ST_GRAIN_LOOP_FORWARD, ST_GRAIN_SHAPE_SQUARE, 0.5, 0.05), &pcm, 60, 7300);
    for (n, frame) in forward.iter().enumerate() {
        assert_eq!((frame.read, frame.direction), (first + (n % 2400) as f64, 1), "forward, frame {n}");
    }
    assert_eq!(passes(&forward), [2400, 4800, 7200]);
    // What sounds is the sample at the read position: the end of one pass, then its start.
    assert!((heard(&forward, 2399) - ramp_at(N, first + 2399.0)).abs() < 2e-3);
    assert!((heard(&forward, 2400 + 600) - ramp_at(N, first + 600.0)).abs() < 2e-3);

    let backward = play(looped(ST_GRAIN_LOOP_BACKWARD, ST_GRAIN_SHAPE_SQUARE, 0.5, 0.05), &pcm, 60, 7300);
    for (n, frame) in backward.iter().enumerate() {
        assert_eq!((frame.read, frame.direction), (first + length - (n % 2400) as f64, -1), "backward, frame {n}");
    }
    assert!((heard(&backward, 1800) - ramp_at(N, first + length - 1800.0)).abs() < 2e-3);
    assert!((heard(&backward, 2400 + 1800) - ramp_at(N, first + length - 1800.0)).abs() < 2e-3);

    let ping_pong = play(looped(ST_GRAIN_LOOP_PINGPONG, ST_GRAIN_SHAPE_SQUARE, 0.5, 0.05), &pcm, 60, 9700);
    for (n, frame) in ping_pong.iter().enumerate() {
        let (pass, within) = (n / 2400, (n % 2400) as f64);
        let expected = if pass % 2 == 0 { (first + within, 1) } else { (first + length - within, -1) };
        assert_eq!((frame.read, frame.direction), expected, "ping-pong, frame {n}");
    }
    // It turns at both ends, so the sound is continuous there: no step at either turn.
    for turn in [2400, 4800, 7200] {
        assert!((heard(&ping_pong, turn) - heard(&ping_pong, turn - 1)).abs() < 1e-3, "a step at the turn at {turn}");
    }
    assert!((heard(&ping_pong, 2400 + 1200) - ramp_at(N, first + 1200.0)).abs() < 2e-3);
    // A forward loop does step, from the region's end back to its start.
    assert!(heard(&forward, 2399) - heard(&forward, 2400 + 40) > 0.03);

    // An octave up, ping-pong: 1200 frames each way.
    let fast = play(looped(ST_GRAIN_LOOP_PINGPONG, ST_GRAIN_SHAPE_SQUARE, 0.5, 0.05), &pcm, 72, 5000);
    assert_eq!(passes(&fast), [1200, 2400, 3600, 4800]);
    assert_eq!((fast[1199].read, fast[1200].read, fast[1201].read), (first + 2398.0, first + 2400.0, first + 2398.0));
}

#[test]
fn a_reversed_voice_starts_at_the_end_and_travels_the_other_way() {
    let pcm = ramp(N);
    let (first, length) = (22800.0, 2400.0);
    // Forward, reversed: from the end down, and round again from the end.
    let frames = play_reversed(looped(ST_GRAIN_LOOP_FORWARD, ST_GRAIN_SHAPE_SQUARE, 0.5, 0.05), &pcm, 5000);
    for (n, frame) in frames.iter().enumerate() {
        assert_eq!((frame.read, frame.direction), (first + length - (n % 2400) as f64, -1), "forward reversed, frame {n}");
    }
    // Backward, reversed: from the end... of its travel, which is the region's start, upward.
    // A reversed voice starts at the region's end; the backward mode reversed runs up, so its
    // first pass begins where an upward pass begins.
    let frames = play_reversed(looped(ST_GRAIN_LOOP_BACKWARD, ST_GRAIN_SHAPE_SQUARE, 0.5, 0.05), &pcm, 5000);
    for (n, frame) in frames.iter().enumerate() {
        assert_eq!((frame.read, frame.direction), (first + (n % 2400) as f64, 1), "backward reversed, frame {n}");
    }
    // Ping-pong, reversed: down first, then up.
    let frames = play_reversed(looped(ST_GRAIN_LOOP_PINGPONG, ST_GRAIN_SHAPE_SQUARE, 0.5, 0.05), &pcm, 5000);
    for (n, frame) in frames.iter().enumerate() {
        let (pass, within) = (n / 2400, (n % 2400) as f64);
        let expected = if pass % 2 == 1 { (first + within, 1) } else { (first + length - within, -1) };
        assert_eq!((frame.read, frame.direction), expected, "ping-pong reversed, frame {n}");
    }
    // The same region as the voice that is not reversed.
    assert_eq!((frames[0].first, frames[0].end), (first, first + length));
}

#[test]
fn the_window_is_a_function_of_the_place_in_the_region() {
    let gain = unit_gain();
    let constant = vec![1.0f32; N];
    let (first, length) = (22800.0, 2400.0);
    let analytic = |shape: i32, x: f64| match shape {
        ST_GRAIN_SHAPE_TRIANGLE => 1.0 - (2.0 * x - 1.0).abs(),
        ST_GRAIN_SHAPE_SINE => (std::f64::consts::PI * x).sin(),
        _ => 1.0,
    };
    for shape in [ST_GRAIN_SHAPE_SQUARE, ST_GRAIN_SHAPE_TRIANGLE, ST_GRAIN_SHAPE_SINE] {
        for (mode, note) in [(ST_GRAIN_LOOP_FORWARD, 60), (ST_GRAIN_LOOP_BACKWARD, 60), (ST_GRAIN_LOOP_PINGPONG, 60), (ST_GRAIN_LOOP_FORWARD, 67), (ST_GRAIN_LOOP_PINGPONG, 55)] {
            let frames = play(looped(mode, shape, 0.5, 0.05), &constant, note, 8000);
            for (n, frame) in frames.iter().enumerate() {
                let expected = analytic(shape, (frame.read - first) / length);
                assert!((frame.window as f64 - expected).abs() < 1e-6, "shape {shape} mode {mode} note {note}, frame {n}: window {} at {}", frame.window, frame.read);
                // The sound of a constant sample is the window itself. (The voice's filter
                // rounds the corner of the triangle and the square's first frames a little.)
                if n > 40 {
                    assert!((frame.l as f64 / gain - expected).abs() < 5e-3, "shape {shape} mode {mode} note {note}, frame {n}: {} for {expected}", frame.l as f64 / gain);
                }
            }
        }
    }
    // The shapes at a quarter and half of the region.
    let at = |shape: i32, n: usize| play(looped(ST_GRAIN_LOOP_FORWARD, shape, 0.5, 0.05), &constant, 60, n + 1)[n].window;
    assert_eq!((at(ST_GRAIN_SHAPE_SQUARE, 0), at(ST_GRAIN_SHAPE_SQUARE, 600), at(ST_GRAIN_SHAPE_SQUARE, 1200)), (1.0, 1.0, 1.0));
    assert_eq!((at(ST_GRAIN_SHAPE_TRIANGLE, 0), at(ST_GRAIN_SHAPE_TRIANGLE, 600), at(ST_GRAIN_SHAPE_TRIANGLE, 1200)), (0.0, 0.5, 1.0));
    assert!(at(ST_GRAIN_SHAPE_SINE, 0) == 0.0 && (at(ST_GRAIN_SHAPE_SINE, 600) - 0.5f32.sqrt()).abs() < 1e-6 && at(ST_GRAIN_SHAPE_SINE, 1200) == 1.0);
}

#[test]
fn a_new_position_or_size_waits_for_the_wrap() {
    let pcm = ramp(N);
    // Live parameters, forward: the grain in progress ends where it was going to.
    let mut e = engine(looped(ST_GRAIN_LOOP_FORWARD, ST_GRAIN_SHAPE_TRIANGLE, 0.25, 0.05), &pcm);
    e.note_on(0, 0, 60, 127);
    let mut frames = follow(&mut e, 1000);
    assert!(e.set_instrument_parameter(0, ST_TARGET_GRAIN_POSITION, 0.75));
    assert!(e.set_instrument_parameter(0, ST_TARGET_GRAIN_SIZE, 0.1));
    frames.extend(follow(&mut e, 7000));
    for (n, frame) in frames.iter().enumerate() {
        let expected = if n < 2400 { (10800.0, 13200.0, 10800.0 + n as f64) } else { (33600.0, 38400.0, 33600.0 + ((n - 2400) % 4800) as f64) };
        assert_eq!((frame.first, frame.end, frame.read), expected, "frame {n}");
    }
    // No crossfade: the frame after the wrap is the new region's first, at the window's foot.
    assert_eq!((frames[2399].window > 0.0, frames[2400].window), (true, 0.0));

    // Ping-pong: a change waits for the next turn, at either end.
    let mut e = engine(looped(ST_GRAIN_LOOP_PINGPONG, ST_GRAIN_SHAPE_SQUARE, 0.25, 0.05), &pcm);
    e.note_on(0, 0, 60, 127);
    let mut frames = follow(&mut e, 3000);
    assert!(e.set_instrument_parameter(0, ST_TARGET_GRAIN_POSITION, 0.5));
    frames.extend(follow(&mut e, 3000));
    assert_eq!((frames[2999].first, frames[4799].first, frames[4799].read), (10800.0, 10800.0, 10801.0));
    // The turn at the bottom takes the new region; the pass that follows runs up from its start.
    assert_eq!((frames[4800].first, frames[4800].end, frames[4800].read, frames[4800].direction), (22800.0, 25200.0, 22800.0, 1));

    // Modulation: an LFO on the position moves the region from grain to grain, never inside one.
    let mut p = looped(ST_GRAIN_LOOP_FORWARD, ST_GRAIN_SHAPE_SQUARE, 0.5, 0.02);
    (p.lfo_target, p.lfo_shape, p.lfo_rate, p.lfo_depth, p.lfo_sync) = (ST_MOD_POSITION, ST_LFO_SINE, 2.0, 0.5, 0);
    let frames = play(p, &pcm, 60, 24_000);
    let wraps = passes(&frames);
    assert_eq!(wraps, (1..25).map(|number| number * 960).collect::<Vec<_>>());
    let mut regions = std::collections::BTreeSet::new();
    for n in 1..frames.len() {
        assert_eq!(frames[n].end - frames[n].first, 960.0);
        if !wraps.contains(&n) {
            assert_eq!(frames[n].first, frames[n - 1].first, "the region moved inside a grain, at frame {n}");
        }
        regions.insert(frames[n].first as i64);
    }
    assert!(regions.len() >= 8, "the LFO moves the region: {regions:?}");

    // And on the size: every grain keeps the length it started with.
    let mut p = looped(ST_GRAIN_LOOP_FORWARD, ST_GRAIN_SHAPE_SQUARE, 0.5, 0.02);
    (p.lfo_target, p.lfo_shape, p.lfo_rate, p.lfo_depth, p.lfo_sync) = (ST_MOD_GRAIN_SIZE, ST_LFO_SINE, 2.0, 0.5, 0);
    let frames = play(p, &pcm, 60, 24_000);
    let wraps = passes(&frames);
    let mut lengths = std::collections::BTreeSet::new();
    let mut start = 0;
    for &wrap in &wraps {
        let length = frames[start].end - frames[start].first;
        assert_eq!((wrap - start) as f64, length, "a grain of {length} frames ran {} frames", wrap - start);
        assert!(frames[start..wrap].iter().all(|frame| frame.end - frame.first == length));
        lengths.insert(length as i64);
        start = wrap;
    }
    assert!(lengths.len() >= 8 && *lengths.first().unwrap() >= 480 && *lengths.last().unwrap() <= 1920, "the LFO changes the length: {lengths:?}");
}

#[test]
fn stereo_samples_keep_their_channels_and_mono_ones_are_centred() {
    let gain = unit_gain();
    let (left, right): (Vec<f32>, Vec<f32>) = (ramp(N), ramp(N).iter().map(|x| 0.5 - x).collect());
    for mode in [ST_GRAIN_LOOP_FORWARD, ST_GRAIN_LOOP_BACKWARD, ST_GRAIN_LOOP_PINGPONG] {
        let mut e = engine_at(looped(mode, ST_GRAIN_SHAPE_SINE, 0.5, 0.05), &left, Some(&right), 48000.0);
        e.note_on(0, 0, 60, 127);
        let frames = follow(&mut e, 6000);
        for (n, frame) in frames.iter().enumerate().skip(40) {
            let value = ramp_at(N, frame.read) * frame.window as f64;
            let other = (0.5 - ramp_at(N, frame.read)) * frame.window as f64;
            assert!((frame.l as f64 / gain - value).abs() < 5e-3 && (frame.r as f64 / gain - other).abs() < 5e-3, "mode {mode}, frame {n}: {} / {}", frame.l, frame.r);
        }
        let mono = play(looped(mode, ST_GRAIN_SHAPE_SINE, 0.5, 0.05), &left, 60, 3000);
        assert!(mono.iter().all(|frame| frame.l == frame.r) && mono[1200].l > 0.1);
    }
}

#[test]
fn any_parameters_on_any_sample_stay_finite() {
    let mut seed = 0x1234_5678u32;
    let mut next = move || {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        seed as f64 / u32::MAX as f64
    };
    let wild = |x: f64| match (x * 12.0) as i32 {
        0 => f32::NAN,
        1 => f32::INFINITY,
        2 => -1.0e30,
        3 => 1.0e30,
        4 => 0.0,
        5 => 1.0,
        _ => (x * 3.0 - 1.0) as f32,
    };
    for round in 0..160 {
        let frames = match round % 8 {
            0 => 1,
            1 => 2,
            2 => 3,
            3 => 5,
            4 => 47,
            _ => 1 + (next() * 30_000.0) as usize,
        };
        let rate = [48000.0, 44100.0, 8000.0, 192_000.0, 1000.0][(next() * 5.0) as usize];
        let left: Vec<f32> = (0..frames).map(|_| (next() * 2.0 - 1.0) as f32).collect();
        let right: Vec<f32> = (0..frames).map(|_| (next() * 2.0 - 1.0) as f32).collect();
        let mode = [ST_GRAIN_LOOP_FORWARD, ST_GRAIN_LOOP_BACKWARD, ST_GRAIN_LOOP_PINGPONG][(next() * 3.0) as usize];
        let shape = [ST_GRAIN_SHAPE_SQUARE, ST_GRAIN_SHAPE_TRIANGLE, ST_GRAIN_SHAPE_SINE][(next() * 3.0) as usize];
        let mut p = looped(mode, shape, wild(next()), wild(next()));
        (p.start, p.end) = (next() as f32, next() as f32);
        // Both LFOs at full depth on the position and the size, fast.
        (p.lfo_target, p.lfo_shape, p.lfo_rate, p.lfo_depth) = (ST_MOD_POSITION, (next() * 5.0) as i32, (next() * 60.0) as f32, 1.0);
        (p.lfo2_target, p.lfo2_shape, p.lfo2_rate, p.lfo2_depth) = (ST_MOD_GRAIN_SIZE, (next() * 5.0) as i32, (next() * 60.0) as f32, 1.0);
        let mut e = engine_at(p, &left, if round % 3 == 0 { Some(&right) } else { None }, rate);
        let note = (next() * 128.0) as i32;
        if round % 2 == 0 {
            e.note_on(0, 0, note, 127);
        } else {
            let mut step = default_step();
            (step.note, step.velocity) = (note, 127);
            step.fx1 = STStepFX { type_: ST_FX_REVERSE, value: 1.0 };
            step.fx2 = STStepFX { type_: ST_FX_OFFSET, value: next() as f32 };
            e.preview_step(0, step, &[], 10.0);
        }
        let (mut peak, mut energy) = (0.0f32, 0.0f64);
        for block in 0..40 {
            let (mut l, mut r) = (vec![0.0f32; 257], vec![0.0f32; 257]);
            e.render(&mut l, &mut r);
            for x in l.iter().chain(&r) {
                assert!(x.is_finite(), "round {round}: not a number");
                peak = peak.max(x.abs());
                energy += (*x as f64).powi(2);
            }
            // Parameters thrown at the sounding voice, the mode and shape among them.
            if block % 4 == 1 {
                e.set_instrument_parameter(0, ST_TARGET_GRAIN_POSITION, wild(next()));
                e.set_instrument_parameter(0, ST_TARGET_GRAIN_SIZE, wild(next()));
            }
            if block == 20 {
                p.grain_loop = [ST_GRAIN_LOOP_FORWARD, ST_GRAIN_LOOP_BACKWARD, ST_GRAIN_LOOP_PINGPONG][(next() * 3.0) as usize];
                p.grain_shape = (next() * 3.0) as i32;
                p.grain_size = wild(next());
                e.begin_update();
                e.set_instrument(0, p);
                e.commit_update();
            }
        }
        // The grain is the sample times a window of at most one (the filter may ring a little).
        assert!(peak < 4.0, "round {round}: peak {peak}");
        let _ = energy;
    }

    // An instrument without a sample is silent.
    let mut e = Engine::new();
    e.begin_update();
    e.set_track_count(1);
    e.set_instrument(0, looped(ST_GRAIN_LOOP_PINGPONG, ST_GRAIN_SHAPE_SINE, 0.5, 0.1));
    e.set_pattern(0, 16);
    e.commit_update();
    e.note_on(0, 0, 60, 127);
    let (mut l, mut r) = (vec![1.0f32; 512], vec![1.0f32; 512]);
    e.render(&mut l, &mut r);
    assert!(l.iter().chain(&r).all(|x| *x == 0.0));
}
