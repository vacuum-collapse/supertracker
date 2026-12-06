//! Free-running sampler LFOs (`lfo_free_run` / `lfo2_free_run`): a new voice takes the phase of
//! the LFO clock (the song position while playing, the engine's frame counter while stopped)
//! instead of restarting at 0, so notes started at different times share one LFO; the phase
//! lines up with the song position after a seek and across a song loop, and renders (shape
//! Random included) are reproducible. With the flags off every note restarts, as before.
//!
//! The voices play a constant sample with LFO 1 on the pan and LFO 2 on the level, so a track's
//! output is a function of the two LFO phases only; two tracks playing the same instrument then
//! match sample for sample once their LFOs agree.
// The tests index their buffers in plain loops.
#![allow(clippy::needless_range_loop)]

mod engine_support_a;

use engine_support_a::core_helpers::*;
use engine_support_a::{assert_zero_render_allocations, Engine};
use tracker_engine::engine::*;

/// LFO 1: sine on the pan (1.3 Hz, or a 3-beat cycle when `sync`); LFO 2: triangle on the level
/// at 0.7 Hz. Both free-running when `free`.
fn instrument(free: bool, sync: bool, shape: i32) -> STInstrument {
    let mut p = modulation_instrument();
    p.type_ = ST_INSTRUMENT_SAMPLE;
    p.mode = ST_MODE_FORWARD;
    p.release = 0.002;
    p.lfo_depth = 0.8;
    p.lfo_target = ST_MOD_PAN;
    p.lfo_shape = shape;
    if sync {
        p.lfo_sync = 1;
        p.lfo_beats = 3.0;
    } else {
        p.lfo_rate = 1.3;
    }
    p.lfo2_depth = 0.5;
    p.lfo2_target = ST_MOD_VOLUME;
    p.lfo2_shape = ST_LFO_TRIANGLE;
    p.lfo2_rate = 0.7;
    p.lfo_free_run = free as i32;
    p.lfo2_free_run = free as i32;
    p
}

/// Two tracks at 120 BPM (a row is 6000 frames, the 16-row pattern 4 beats), instrument 0 = `p`
/// on a constant sample, and notes `(track, row, gate)` of instrument 0.
fn setup(e: &mut Engine, p: STInstrument, notes: &[(i32, i32, f32)], loop_song: i32) {
    configure(e, ST_INSTRUMENT_SAMPLE);
    e.begin_update();
    e.set_timing(120.0, 4, 0.0);
    e.set_instrument(0, p);
    e.set_sample(0, &[0.2f32; 2048], 48000.0);
    e.set_pattern(0, 16);
    for &(track, row, gate) in notes {
        let mut step = default_step();
        step.instrument = 0;
        step.gate = gate;
        e.set_step(0, track, row, step, &[]);
    }
    e.set_sequence(&[0], loop_song, 0);
    e.commit_update();
}

/// Renders `frames` frames from `*clock` and returns the buses of tracks 0 and 1.
fn tracks(e: &mut Engine, clock: &mut u64, frames: usize) -> (Audio, Audio) {
    let (mut a, mut b) = (Audio::new(frames), Audio::new(frames));
    bus_render_many(e, &[0, 1], *clock, &mut [&mut a, &mut b]);
    *clock += frames as u64;
    (a, b)
}

/// The largest sample difference of `a` and `b` over `range` (both channels).
fn max_difference(a: &Audio, b: &Audio, range: std::ops::Range<usize>) -> f32 {
    range.map(|n| (a.l[n] - b.l[n]).abs().max((a.r[n] - b.r[n]).abs())).fold(0.0, f32::max)
}

/// The first frame from `from` on that is not silent.
fn onset(a: &Audio, from: usize) -> usize {
    (from..a.l.len()).find(|&n| a.l[n] != 0.0 || a.r[n] != 0.0).expect("a note")
}

#[test]
fn free_running_lfo_continues_across_live_notes() {
    // Stopped: the second note (another track) joins the first one's LFO.
    for (free, sync) in [(true, false), (true, true), (false, false)] {
        let mut e = Engine::new();
        setup(&mut e, instrument(free, sync, ST_LFO_SINE), &[], 0);
        let mut clock = 0;
        e.note_on(0, 0, 60, 127);
        tracks(&mut e, &mut clock, 10007);
        e.note_on(1, 0, 60, 127);
        let (a, b) = tracks(&mut e, &mut clock, 40000);
        assert!(a.energy() > 1e-4 && b.energy() > 1e-4);
        let difference = max_difference(&a, &b, 16..40000);
        if free {
            assert!(difference < 1e-4, "free-running LFOs differ by {difference}");
        } else {
            // Retriggered: the later note starts its LFO at phase 0.
            assert!(difference > 1e-2, "retriggered LFOs agree ({difference})");
        }
    }
    assert_zero_render_allocations();
}

#[test]
fn free_running_lfo_continues_across_sequenced_notes() {
    // Playing: notes at rows 0 and 5 on two tracks share the LFO of the song position.
    for (free, sync) in [(true, false), (true, true), (false, true)] {
        let mut e = Engine::new();
        setup(&mut e, instrument(free, sync, ST_LFO_SINE), &[(0, 0, 0.0), (1, 5, 0.0)], 0);
        e.play(0);
        let mut clock = 0;
        let (a, b) = tracks(&mut e, &mut clock, 16 * 6000);
        assert_eq!(onset(&b, 0), 5 * 6000);
        let difference = max_difference(&a, &b, 5 * 6000 + 16..16 * 6000);
        if free {
            assert!(difference < 1e-4, "free-running LFOs differ by {difference}");
        } else {
            assert!(difference > 1e-2, "retriggered LFOs agree ({difference})");
        }
    }
    assert_zero_render_allocations();
}

#[test]
fn free_running_synced_lfo_follows_the_song_position() {
    // Song mode, one note at row 4 (beat 1 of a 3-beat LFO cycle), the song loops after 4 beats.
    let note = [(0, 4, 2.0)];
    let window = 2 * 6000 + 2000;
    let render_song = |free: bool| -> (Audio, usize, usize) {
        let mut e = Engine::new();
        setup(&mut e, instrument(free, true, ST_LFO_SINE), &note, 1);
        e.play(1);
        let mut clock = 0;
        let (a, _) = tracks(&mut e, &mut clock, 2 * 16 * 6000 + window);
        let first = onset(&a, 0);
        let second = onset(&a, 16 * 6000);
        (a, first, second)
    };
    let (song, first, second) = render_song(true);
    assert_eq!((first, second), (4 * 6000, 20 * 6000));
    // Across the song loop: the note of the second pass hears the same LFO as the first's.
    for n in 0..window {
        assert!((song.l[first + n] - song.l[second + n]).abs() < 1e-6 && (song.r[first + n] - song.r[second + n]).abs() < 1e-6);
    }
    // After a seek to row 4: the same LFO as when the song played up to there.
    let mut e = Engine::new();
    setup(&mut e, instrument(true, true, ST_LFO_SINE), &note, 1);
    e.seek(0, 4, 0);
    e.play(1);
    let mut clock = 0;
    let (sought, _) = tracks(&mut e, &mut clock, window + 16);
    let start = onset(&sought, 0);
    assert_eq!(start, 0);
    for n in 0..window {
        assert!((song.l[first + n] - sought.l[start + n]).abs() < 1e-6 && (song.r[first + n] - sought.r[start + n]).abs() < 1e-6);
    }
    // A retriggered LFO starts at phase 0 there instead (a third of a cycle earlier).
    let (retriggered, at, _) = render_song(false);
    let difference = (0..window)
        .map(|n| (retriggered.l[at + n] - song.l[first + n]).abs().max((retriggered.r[at + n] - song.r[first + n]).abs()))
        .fold(0.0, f32::max);
    assert!(difference > 1e-2);
    assert_zero_render_allocations();
}

#[test]
fn free_running_random_lfo_is_deterministic() {
    // Shape Random: the held value comes from the clock's cycle, so two notes started at
    // different times hold the same values (up to a sample at the steps)...
    let mut p = instrument(true, false, ST_LFO_RANDOM);
    p.lfo_rate = 6.0;
    let mut e = Engine::new();
    setup(&mut e, p, &[], 0);
    let mut clock = 0;
    e.note_on(0, 0, 60, 127);
    tracks(&mut e, &mut clock, 7001);
    e.note_on(1, 0, 60, 127);
    let (a, b) = tracks(&mut e, &mut clock, 48000);
    let mismatched = (16..48000).filter(|&n| (a.l[n] - b.l[n]).abs() > 1e-4 || (a.r[n] - b.r[n]).abs() > 1e-4).count();
    assert!(mismatched <= 8, "{mismatched} frames differ");
    // ...the held value changes from cycle to cycle...
    let mut levels: Vec<i64> = (16..48000).step_by(1000).map(|n| (a.l[n] / (a.r[n].abs() + 1e-9) * 1000.0) as i64).collect();
    levels.dedup();
    assert!(levels.len() >= 3);
    // ...and a render of a song is the same every time.
    let song = || {
        let mut e = Engine::new();
        let mut p = instrument(true, false, ST_LFO_RANDOM);
        p.lfo_rate = 9.0;
        p.lfo2_shape = ST_LFO_RANDOM;
        p.lfo2_free_run = 1;
        setup(&mut e, p, &[(0, 0, 3.0), (1, 3, 0.0), (0, 6, 1.0), (0, 11, 2.0)], 1);
        e.play(1);
        let mut out = Audio::new(3 * 16 * 6000);
        render(&mut e, &mut out);
        out
    };
    let (first, second) = (song(), song());
    assert!(first.energy() > 1e-4);
    assert!(first.l == second.l && first.r == second.r);
    assert_zero_render_allocations();
}

#[test]
fn retriggered_lfo_is_unchanged_by_the_new_fields() {
    // The defaults keep restarting the LFO; an explicit 0 is the same instrument.
    let defaults = default_instrument();
    assert!(defaults.lfo_free_run == 0 && defaults.lfo2_free_run == 0);
    let mut p = instrument(false, false, ST_LFO_RANDOM);
    let before = modulation_audio(p, 30000, 256);
    p.lfo_free_run = 0;
    p.lfo2_free_run = 0;
    let after = modulation_audio(p, 30000, 256);
    assert!(before.l == after.l && before.r == after.r);
    // A note on a fresh engine starts at frame 0 of both clocks: free-running then matches the
    // retriggered LFO (phase 0); only the Random values differ (cycle hash, not voice generator).
    let mut free = instrument(true, false, ST_LFO_SINE);
    let mut retriggered = free;
    retriggered.lfo_free_run = 0;
    retriggered.lfo2_free_run = 0;
    let (x, y) = (modulation_audio(free, 30000, 256), modulation_audio(retriggered, 30000, 256));
    assert!(max_difference(&x, &y, 0..30000) < 1e-5);
    free.lfo_shape = ST_LFO_RANDOM;
    assert!(modulation_audio(free, 30000, 256).energy() > 1e-4);
    assert_zero_render_allocations();
}
