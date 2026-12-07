//! The step effects added in 0.2.4, by measurement of the sampler's audio: the filter as a
//! low-pass, high-pass or band-pass, finetune, drive, bit depth, pitch slides, the LFO rate (all of
//! which hold until the next note of their track, in every song), a fade of the sounding note, and
//! a glide from the previous note over a time (portamento).
//!
//! Each is a plain, textbook version in plain units (Hz, cents, bits, semitones per row, rows).

mod engine_support_a;

use engine_support_a::core_helpers::*;
use engine_support_a::tone::*;
use engine_support_a::Engine;
use tracker_engine::engine::*;

const ROW: usize = 6000;

fn step(note: i32, a: STStepFX, b: STStepFX) -> STStep {
    STStep { note, gate: 0.0, fx1: a, fx2: b, ..default_step() }
}

fn none() -> STStepFX {
    fx(ST_FX_NONE, 0.0)
}

/// One track playing the sine test tone through an instrument changed by `change`.
fn song(change: impl FnOnce(&mut STInstrument)) -> Engine {
    let mut e = Engine::new();
    configure(&mut e, TONE);
    e.begin_update();
    let mut instrument = test_tone_instrument(TEST_SINE);
    instrument.attack = 0.0;
    instrument.decay = 0.001;
    instrument.sustain = 1.0;
    instrument.release = 0.01;
    instrument.volume = 0.5;
    change(&mut instrument);
    e.set_instrument(0, instrument);
    e.set_pattern(0, 16);
    e.set_sequence(&[0], 0, 0);
    e
}

fn render_rows(e: &mut Engine, rows: usize) -> Audio {
    e.commit_update();
    e.play(0);
    let mut audio = Audio::new(rows * ROW);
    let mut at = 0;
    while at < audio.l.len() {
        let mut block = Audio::new(250);
        render(e, &mut block);
        audio.l[at..at + 250].copy_from_slice(&block.l);
        audio.r[at..at + 250].copy_from_slice(&block.r);
        at += 250;
    }
    audio
}

/// Upward zero crossings of the left channel in `frames` frames from `start`.
fn crossings(audio: &Audio, start: usize, frames: usize) -> f64 {
    (start + 1..start + frames).filter(|&i| audio.l[i - 1] <= 0.0 && audio.l[i] > 0.0).count() as f64
}

fn row_energy(audio: &Audio, row: usize) -> f64 {
    audio.energy_in(row * ROW + 600, (row + 1) * ROW)
}

fn near(actual: f64, expected: f64, tolerance: f64, what: &str) {
    assert!((actual / expected - 1.0).abs() < tolerance, "{what}: {actual}, expected about {expected}");
}

#[test]
fn the_filter_type_effects_choose_the_filter_of_the_note_and_hold_until_the_next_note() {
    // The rule is the same in a song that keeps the rules of older projects.
    for hold in [true, false] {
        // The tone is a sine at the pitch of the note; note 81 is high above a 150 Hz cutoff.
        let mut e = song(|_| {});
        e.set_step_effect_hold(hold);
        e.set_step(0, 0, 0, step(81, none(), none()), &[]);
        e.set_step(0, 0, 2, step(81, fx(ST_FX_LOWPASS, 150.0), none()), &[]);
        e.set_step(0, 0, 5, step(81, fx(ST_FX_HIGHPASS, 150.0), none()), &[]);
        e.set_step(0, 0, 8, step(81, none(), fx(ST_FX_HIGHPASS, 12000.0)), &[]);
        e.set_step(0, 0, 11, step(81, fx(ST_FX_BANDPASS, 150.0), none()), &[]);
        e.set_step(0, 0, 13, step(81, none(), none()), &[]);
        let audio = render_rows(&mut e, 16);
        let open = row_energy(&audio, 1);
        assert!(open > 1e-4);
        // A low-pass far below the tone: nearly nothing, also on the rows after its step.
        assert!(row_energy(&audio, 2) < open * 0.05 && row_energy(&audio, 4) < open * 0.05, "low-pass");
        // A high-pass far below the tone lets it through, although the instrument's filter is a low-pass.
        near(row_energy(&audio, 6), open, 0.1, "high-pass below the tone");
        // A high-pass far above it: nearly nothing. A band-pass far from it: little.
        assert!(row_energy(&audio, 9) < open * 0.05, "high-pass above the tone");
        assert!(row_energy(&audio, 12) < open * 0.2, "band-pass away from the tone");
        // The next note has the instrument's own filter again.
        near(row_energy(&audio, 14), open, 0.02, "the instrument's filter at the next note");
    }
}

#[test]
fn finetune_drive_and_bit_depth_take_effect_for_the_note() {
    let mut e = song(|_| {});
    e.set_step(0, 0, 0, step(57, none(), none()), &[]);
    e.set_step(0, 0, 2, step(57, fx(ST_FX_FINETUNE, 1200.0), none()), &[]);
    e.set_step(0, 0, 4, step(57, fx(ST_FX_FINETUNE, -1200.0), none()), &[]);
    e.set_step(0, 0, 6, step(57, fx(ST_FX_DRIVE, 1.0), none()), &[]);
    e.set_step(0, 0, 8, step(57, none(), fx(ST_FX_BIT_DEPTH, 2.0)), &[]);
    e.set_step(0, 0, 10, step(57, none(), none()), &[]);
    // Without a note: the sounding note changes from this row on.
    e.set_step(0, 0, 12, step(-3, fx(ST_FX_FINETUNE, 1200.0), none()), &[]);
    let audio = render_rows(&mut e, 14);
    let base = crossings(&audio, ROW, ROW);
    assert!(base > 20.0);
    near(crossings(&audio, 3 * ROW, ROW), base * 2.0, 0.05, "1200 cents up is an octave");
    near(crossings(&audio, 5 * ROW, ROW), base / 2.0, 0.08, "1200 cents down");
    near(crossings(&audio, 11 * ROW, ROW), base, 0.03, "the next note is in tune");
    near(crossings(&audio, 13 * ROW, ROW), base * 2.0, 0.05, "finetune on a step without a note");
    // Drive flattens the sine: the same peak, more energy.
    let peak = |row: usize| audio.l[row * ROW + 600..(row + 1) * ROW].iter().fold(0.0f32, |peak, sample| peak.max(sample.abs()));
    near(peak(7) as f64, peak(1) as f64, 0.05, "drive keeps the peak");
    assert!(row_energy(&audio, 7) > row_energy(&audio, 1) * 1.5, "drive: {} against {}", row_energy(&audio, 7), row_energy(&audio, 1));
    // Two bits: the wave has a handful of levels.
    let levels = |row: usize| {
        let mut values: Vec<i32> = audio.l[row * ROW + 600..(row + 1) * ROW].iter().map(|sample| (sample * 10_000.0).round() as i32).collect();
        values.sort_unstable();
        values.dedup();
        values.len()
    };
    assert!(levels(9) <= 8 && levels(1) > 100, "{} levels at two bits, {} without", levels(9), levels(1));
    assert!(levels(11) > 100, "the next note has the instrument's bit depth");
}

#[test]
fn slides_move_the_pitch_by_semitones_per_row_while_they_hold() {
    let mut e = song(|_| {});
    e.set_step(0, 0, 0, step(57, fx(ST_FX_SLIDE_UP, 6.0), none()), &[]);
    // Two rows later the pitch is an octave up; a slide of 0 keeps it there.
    e.set_step(0, 0, 2, step(-3, fx(ST_FX_SLIDE_UP, 0.0), none()), &[]);
    // Down again by 12 a row: a row later it is back at the note.
    e.set_step(0, 0, 4, step(-3, fx(ST_FX_SLIDE_DOWN, 12.0), none()), &[]);
    e.set_step(0, 0, 5, step(-3, fx(ST_FX_SLIDE_DOWN, 0.0), none()), &[]);
    e.set_step(0, 0, 7, step(57, none(), none()), &[]);
    e.set_step(0, 0, 9, step(57, fx(ST_FX_SLIDE_DOWN, 12.0), none()), &[]);
    e.set_step(0, 0, 11, step(57, none(), none()), &[]);
    let audio = render_rows(&mut e, 13);
    let base = crossings(&audio, 7 * ROW, ROW);
    assert!(base > 20.0);
    near(crossings(&audio, 3 * ROW, ROW), base * 2.0, 0.04, "an octave up after two rows of 6 semitones");
    near(crossings(&audio, 5 * ROW, ROW), base, 0.04, "back after a row of 12 down");
    // While it slides the pitch is in between: more crossings than the note, fewer than the octave.
    let rising = crossings(&audio, ROW, ROW);
    assert!(rising > base * 1.3 && rising < base * 1.9, "{rising} against {base}");
    near(crossings(&audio, 10 * ROW, ROW), base / 2.0 * 0.75, 0.2, "the second row of a slide down by an octave a row");
    near(crossings(&audio, 12 * ROW, ROW), base, 0.03, "the next note starts at its own pitch");
}

#[test]
fn fade_brings_the_sounding_note_to_silence_in_a_straight_line() {
    let mut e = song(|_| {});
    e.set_step(0, 0, 0, step(57, none(), none()), &[]);
    e.set_step(0, 0, 2, step(-3, fx(ST_FX_FADE, 2.0), none()), &[]);
    e.set_step(0, 0, 6, step(57, none(), none()), &[]);
    let audio = render_rows(&mut e, 8);
    let full = audio.energy_in(ROW, 2 * ROW);
    // Halfway through the fade the level is a half: a quarter of the energy.
    near(audio.energy_in(3 * ROW - 300, 3 * ROW + 300), full * 0.25, 0.1, "the middle of the fade");
    assert!(audio.energy_in(2 * ROW, 3 * ROW) > audio.energy_in(3 * ROW, 4 * ROW));
    assert_eq!(audio.energy_in(4 * ROW + 1, 6 * ROW), 0.0, "silence after the fade");
    near(audio.energy_in(6 * ROW + 600, 7 * ROW), full, 0.02, "the next note is not faded");
}

#[test]
fn portamento_glides_from_the_note_before_over_its_rows() {
    let mut e = song(|_| {});
    e.set_step(0, 0, 0, step(81, none(), none()), &[]);
    e.set_step(0, 0, 2, step(93, fx(ST_FX_PORTAMENTO, 2.0), none()), &[]);
    // The first note of a track has nothing to glide from.
    e.set_step(0, 1, 0, step(-3, none(), none()), &[]);
    let audio = render_rows(&mut e, 6);
    let low = crossings(&audio, ROW, 1000);
    assert!(low > 12.0);
    near(crossings(&audio, 2 * ROW + 20, 1000), low, 0.15, "it starts at the pitch of the note before");
    near(crossings(&audio, 4 * ROW + 20, 1000), low * 2.0, 0.08, "and is at its own pitch after two rows");
    near(crossings(&audio, 5 * ROW, 1000), low * 2.0, 0.08, "where it stays");
    let middle = crossings(&audio, 3 * ROW - 500, 1000);
    assert!(middle > low * 1.25 && middle < low * 1.6, "halfway (six semitones up): {middle} against {low}");
}

#[test]
fn the_lfo_rate_effects_set_the_rate_for_the_note() {
    for synced in [0, 1] {
        // A volume LFO that is too slow to hear within a row (a cycle of 32 beats, or 0.05 Hz).
        let mut e = song(|instrument| {
            instrument.lfo_target = ST_MOD_VOLUME;
            instrument.lfo_shape = ST_LFO_SINE;
            instrument.lfo_depth = 1.0;
            instrument.lfo_rate = 0.05;
            instrument.lfo_sync = synced;
            instrument.lfo_beats = 32.0;
        });
        e.set_step(0, 0, 0, step(69, none(), none()), &[]);
        e.set_step(0, 0, 2, step(69, fx(ST_FX_LFO_RATE, 40.0), none()), &[]);
        e.set_step(0, 0, 4, step(69, none(), none()), &[]);
        let audio = render_rows(&mut e, 6);
        // The level in windows of 5 ms: steady without the effect, swinging 40 times a second with it.
        let swing = |row: usize| {
            let windows: Vec<f64> = (0..20).map(|n| audio.energy_in(row * ROW + 600 + n * 240, row * ROW + 600 + (n + 1) * 240)).collect();
            let (low, high) = windows.iter().fold((f64::MAX, 0.0f64), |(low, high), value| (low.min(*value), high.max(*value)));
            (high - low) / high.max(1e-12)
        };
        assert!(swing(1) < 0.2, "slow LFO: {}", swing(1));
        assert!(swing(3) > 0.6, "40 Hz from the effect (synced {synced}): {}", swing(3));
        assert!(swing(5) < 0.2, "the next note has the instrument's rate: {}", swing(5));
    }
}
