//! A step effect that sets a value holds from its step until the next note of its track: the
//! one rule of project format 3. By measurement: mixer values as the events the host gets,
//! pitch and cutoff as the audio of the sampler.
//!
//! - a note ends everything its track holds (values go back to the track's or the instrument's
//!   own, a lane resumes), then applies its own effects;
//! - a step without a note sets or replaces an effect for the sounding note: an effect in a
//!   column ends what that column held, the other column goes on; a target set from the other
//!   column belongs to that column from then on;
//! - OFF and CUT end nothing; play, a seek and a song pattern change reset as before; an edit
//!   while the song plays keeps what is held.

mod engine_support_a;

use engine_support_a::core_helpers::*;
use engine_support_a::{assert_zero_render_allocations, Engine};
use tracker_engine::engine::*;

const ROW: u64 = 6000;

fn step(note: i32, a: STStepFX, b: STStepFX) -> STStep {
    STStep { note, gate: 0.0, fx1: a, fx2: b, ..default_step() }
}

fn none() -> STStepFX {
    fx(ST_FX_NONE, 0.0)
}

/// Two tracks of instrument type `kind`; track 0 pans 0.25 and sends 0.1 / 0.2; a 16-row pattern.
fn song(kind: i32) -> Engine {
    let mut e = Engine::new();
    configure(&mut e, kind);
    e.begin_update();
    e.set_track(0, STTrack { pan: 0.25, delay_send: 0.1, reverb_send: 0.2, ..default_track() });
    e.set_pattern(0, 16);
    e.set_sequence(&[0], 0, 0);
    e
}

fn values(events: &[Timed], target: i32) -> Vec<(u64, f64)> {
    parameter_changes(events, target).iter().map(|v| (v.frame, (v.e.value * 1e6).round() / 1e6)).collect()
}

#[test]
fn mixer_values_hold_until_the_next_note_and_each_column_holds_one_effect() {
    let mut e = song(ST_INSTRUMENT_AU);
    e.set_step(0, 0, 0, step(60, fx(ST_FX_PAN, -0.5), fx(ST_FX_DELAY, 0.7)), &[]);
    e.set_step(0, 0, 2, step(-1, none(), none()), &[]);
    e.set_step(0, 0, 4, step(62, none(), none()), &[]);
    e.set_step(0, 0, 5, step(-3, fx(ST_FX_REVERB, 0.9), none()), &[]);
    e.set_step(0, 0, 6, step(-3, none(), fx(ST_FX_VOLUME, 0.5)), &[]);
    e.set_step(0, 0, 7, step(-3, fx(ST_FX_PAN, 0.3), none()), &[]);
    e.set_step(0, 0, 8, step(-3, none(), fx(ST_FX_PAN, -1.0)), &[]);
    e.set_step(0, 0, 9, step(-3, fx(ST_FX_DELAY, 0.5), none()), &[]);
    e.set_step(0, 0, 10, step(64, none(), none()), &[]);
    // A note of another track ends nothing here.
    e.set_step(0, 1, 1, step(60, none(), none()), &[]);
    e.commit_update();
    e.play(0);
    let events = render_events(&mut e, 12 * ROW as usize);
    // Pan: with the note of row 0, held over the OFF of row 2, back at the note of row 4; set
    // on row 7 without a note, set again from the other column on row 8, back at the note of row 10.
    assert_eq!(values(&events, ST_TARGET_PAN), vec![(0, -0.5), (4 * ROW, 0.25), (7 * ROW, 0.3), (8 * ROW, -1.0), (10 * ROW, 0.25)]);
    // Delay send: the same; on row 9 column 1 holds nothing any more (the pan went to column 2),
    // so the new effect ends nothing.
    assert_eq!(values(&events, ST_TARGET_DELAY), vec![(0, 0.7), (4 * ROW, 0.1), (9 * ROW, 0.5), (10 * ROW, 0.1)]);
    // Reverb send: set on row 5 in column 1, ended by the pan that takes column 1 on row 7.
    assert_eq!(values(&events, ST_TARGET_REVERB), vec![(0, 0.2), (5 * ROW, 0.9), (7 * ROW, 0.2)]);
    // Volume: the factor from row 6 in column 2, ended by the pan that takes column 2 on row 8.
    assert_eq!(values(&events, ST_TARGET_VOLUME_TRIM), vec![(0, 1.0), (6 * ROW, 0.5), (8 * ROW, 1.0)]);
    assert_zero_render_allocations();
}

#[test]
fn a_lane_waits_while_the_effect_holds_and_resumes_at_the_next_note() {
    let mut e = song(ST_INSTRUMENT_AU);
    for (row, value) in [(0.0, -1.0), (2.0, 0.0), (6.0, 1.0)] {
        e.add_automation_point(0, 0, ST_TARGET_PAN, 1, row, value);
    }
    e.set_step(0, 0, 1, step(60, fx(ST_FX_PAN, 0.5), none()), &[]);
    e.set_step(0, 0, 5, step(62, none(), none()), &[]);
    e.commit_update();
    e.play(0);
    let events = render_events(&mut e, 8 * ROW as usize);
    // The lane's change on row 2 is not heard; the note of row 5 gives the lane back, at its value there.
    assert_eq!(values(&events, ST_TARGET_PAN), vec![(0, -1.0), (ROW, 0.5), (5 * ROW, 0.0), (6 * ROW, 1.0)]);
    assert_zero_render_allocations();
}

#[test]
fn a_song_pattern_change_a_seek_and_play_reset_and_an_edit_keeps_what_is_held() {
    let mut e = song(ST_INSTRUMENT_AU);
    e.set_pattern(0, 4);
    e.set_pattern(1, 4);
    e.set_step(0, 0, 1, step(60, fx(ST_FX_PAN, -0.5), fx(ST_FX_VOLUME, 0.5)), &[]);
    e.set_sequence(&[0, 1], 0, 0);
    e.commit_update();
    e.play(1);
    let events = render_events(&mut e, 3 * ROW as usize);
    assert_eq!(values(&events, ST_TARGET_PAN), vec![(0, 0.25), (ROW, -0.5)]);
    // An edit while it plays: the fader moves, the held pan and factor stay.
    e.begin_update();
    e.set_track(0, STTrack { volume: 0.5, pan: 0.25, delay_send: 0.1, reverb_send: 0.2, ..default_track() });
    e.commit_update();
    let events = render_events(&mut e, 256);
    assert_eq!(values(&events, ST_TARGET_VOLUME), vec![(0, 0.5)]);
    assert_eq!(values(&events, ST_TARGET_PAN), vec![(0, -0.5)]);
    assert_eq!(values(&events, ST_TARGET_VOLUME_TRIM), vec![(0, 0.5)]);
    // The next pattern of the song starts from the track's own values.
    let events = render_events(&mut e, 2 * ROW as usize);
    let change = ROW - 256;
    assert_eq!(values(&events, ST_TARGET_PAN), vec![(change, 0.25)]);
    assert_eq!(values(&events, ST_TARGET_VOLUME_TRIM), vec![(change, 1.0)]);
    // A seek back onto the held rows: nothing is held until the effect's step plays again.
    e.seek(0, 2, 0);
    let events = render_events(&mut e, 256);
    assert_eq!(values(&events, ST_TARGET_PAN), vec![(0, 0.25)]);
}

/// Zero crossings (upwards) of the left channel in rows `from..to`.
fn crossings(audio: &Audio, from: u64, to: u64) -> usize {
    let (start, end) = ((from * ROW) as usize, (to * ROW) as usize);
    (start + 1..end).filter(|&i| audio.l[i - 1] <= 0.0 && audio.l[i] > 0.0).count()
}

fn render_rows(e: &mut Engine, rows: u64) -> Audio {
    let mut audio = Audio::new((rows * ROW) as usize);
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

#[test]
fn pitch_holds_for_the_note_and_the_next_note_plays_at_its_own_pitch() {
    for hold in [true, false] {
        let mut e = song(TONE);
        e.set_step_effect_hold(hold);
        e.set_step(0, 0, 0, step(57, fx(ST_FX_PITCH, 12.0), none()), &[]);
        e.set_step(0, 0, 4, step(57, none(), none()), &[]);
        // Without a note: the sounding note goes up an octave from row 9 on.
        e.set_step(0, 0, 9, step(-3, none(), fx(ST_FX_PITCH, 12.0)), &[]);
        e.commit_update();
        e.play(0);
        let audio = render_rows(&mut e, 12);
        let (first, held, second, raised) = (crossings(&audio, 0, 1), crossings(&audio, 2, 3), crossings(&audio, 5, 6), crossings(&audio, 10, 11));
        assert!(first > 20, "{first}");
        // An octave up on the effect's row and on the rows after it, while the note sounds.
        assert!((held as f64 / first as f64 - 1.0).abs() < 0.05, "{first} {held}");
        if hold {
            // The next note is at its own pitch: half the crossings.
            assert!((second as f64 * 2.0 / first as f64 - 1.0).abs() < 0.05, "{first} {second}");
            assert!((raised as f64 / first as f64 - 1.0).abs() < 0.05, "{first} {raised}");
        } else {
            // By the rules of older projects a pitch without a lane stayed where it was put:
            // the next note is still an octave up.
            assert!((second as f64 / first as f64 - 1.0).abs() < 0.05, "{first} {second}");
        }
    }
}

#[test]
fn cutoff_and_resonance_hold_for_the_note_and_the_next_note_has_the_instruments_filter() {
    let mut e = song(TONE);
    e.set_step(0, 0, 0, step(81, fx(ST_FX_CUTOFF, 150.0), none()), &[]);
    e.set_step(0, 0, 4, step(81, none(), none()), &[]);
    e.set_step(0, 0, 8, step(-3, fx(ST_FX_CUTOFF, 150.0), fx(ST_FX_RESONANCE, 0.1)), &[]);
    e.commit_update();
    e.play(0);
    let audio = render_rows(&mut e, 12);
    let row = |n: u64| audio.energy_in((n * ROW) as usize, ((n + 1) * ROW) as usize);
    let (closed, still_closed, open, closed_again) = (row(1), row(3), row(5), row(10));
    assert!(open > 0.0);
    assert!(closed < open * 0.1 && still_closed < open * 0.1, "{closed} {still_closed} {open}");
    assert!(closed_again < open * 0.1, "a step without a note closes the filter of the sounding note: {closed_again} {open}");
    assert!((row(7) / open - 1.0).abs() < 0.05, "the note of row 4 keeps its open filter until the effect of row 8");
}
