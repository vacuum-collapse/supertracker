//! Songs saved before project format 3 keep their step effect rules (`stepEffects: "row"`,
//! `set_step_effect_hold(false)`): Volume holds until the next Volume effect, the other value
//! effects lock their lane for one row, and a plug-in lock lasts one row. This song uses every
//! value effect, with and without lanes and notes; its audio and events were recorded with the
//! engine as it was before step effects held until the next note, and must not change.

mod engine_support_a;

use engine_support_a::core_helpers::*;
use engine_support_a::Engine;
use tracker_engine::engine::*;

fn fnv(hash: u64, bytes: &[u8]) -> u64 {
    bytes.iter().fold(hash, |hash, byte| (hash ^ *byte as u64).wrapping_mul(0x100000001b3))
}

/// The rules of older projects.
fn older_rules(e: &mut Engine) {
    e.set_step_effect_hold(false);
}

fn song() -> Engine {
    let mut e = Engine::new();
    configure(&mut e, TONE);
    e.begin_update();
    older_rules(&mut e);
    let mut second = default_instrument();
    second.type_ = ST_INSTRUMENT_AU;
    e.set_instrument_count(2);
    e.set_instrument(1, second);
    e.set_track(1, STTrack { instrument: 1, pan: 0.25, delay_send: 0.1, reverb_send: 0.2, ..default_track() });
    e.set_pattern(0, 16);
    e.set_pattern(1, 8);
    let note = |note: i32, a: STStepFX, b: STStepFX| STStep { note, gate: 0.0, fx1: a, fx2: b, ..default_step() };
    let none = fx(ST_FX_NONE, 0.0);
    // Track 0, the sampler: what the voices hear.
    e.set_step(0, 0, 0, note(57, fx(ST_FX_PITCH, 7.0), fx(ST_FX_CUTOFF, 900.0)), &[]);
    e.set_step(0, 0, 2, note(-3, fx(ST_FX_RESONANCE, 0.6), none), &[]);
    e.set_step(0, 0, 3, note(60, fx(ST_FX_VOLUME, 0.5), fx(ST_FX_PAN, -0.5)), &[]);
    e.set_step(0, 0, 5, note(-3, fx(ST_FX_PITCH, -5.0), fx(ST_FX_DELAY, 0.4)), &[]);
    e.set_step(0, 0, 6, note(-1, none, none), &[]);
    e.set_step(0, 0, 8, note(64, fx(ST_FX_REVERB, 0.3), fx(ST_FX_POSITION, 0.5)), &[]);
    e.set_step(0, 0, 10, note(62, none, none), &[]);
    e.set_step(0, 0, 12, note(-3, fx(ST_FX_VOLUME, 1.5), fx(ST_FX_CUTOFF, 300.0)), &[]);
    e.set_step(0, 0, 14, note(65, fx(ST_FX_PAN, 0.75), none), &[]);
    e.add_automation_point(0, 0, ST_TARGET_PAN, 0, 0.0, -1.0);
    e.add_automation_point(0, 0, ST_TARGET_PAN, 0, 16.0, 1.0);
    e.add_automation_point(0, 0, ST_TARGET_CUTOFF, 1, 0.0, 4000.0);
    e.add_automation_point(0, 0, ST_TARGET_CUTOFF, 1, 9.0, 1500.0);
    e.add_automation_point(0, 0, ST_TARGET_PITCH, 0, 4.0, 0.0);
    e.add_automation_point(0, 0, ST_TARGET_PITCH, 0, 12.0, 2.0);
    // Track 1, a plug-in instrument: what the host is told.
    e.set_step(0, 1, 1, note(60, fx(ST_FX_PAN, 0.5), fx(ST_FX_DELAY, 0.7)), &[]);
    e.set_step(0, 1, 4, note(-3, fx(ST_FX_REVERB, 0.9), fx(ST_FX_VOLUME, 0.25)), &[]);
    e.set_step(0, 1, 7, note(62, none, none), &[]);
    e.set_step(0, 1, 9, note(-2, fx(ST_FX_PAN, -1.0), none), &[]);
    e.set_step(0, 1, 11, note(64, fx(ST_FX_VOLUME, 0.75), none), &[]);
    e.add_automation_point(0, 1, ST_TARGET_REVERB, 1, 0.0, 0.2);
    e.add_automation_point(0, 1, ST_TARGET_REVERB, 1, 6.0, 0.6);
    e.set_step(0, 1, 2, note(-3, none, none), &[]);
    e.set_step(0, 1, 13, note(-3, none, none), &[]);
    assert!(e.set_plugin_step_fx(0, 1, 2, 0, 3, 77, 0.8));
    assert!(e.set_plugin_step_fx(0, 1, 13, 1, 3, 78, 0.3));
    e.add_host_automation_point(0, 3, 77, 1, 0.0, 0.1);
    e.add_host_automation_point(0, 3, 77, 0, 16.0, 0.9);
    // The second pattern: what a pattern change keeps and resets.
    e.set_step(1, 0, 0, note(59, none, none), &[]);
    e.set_step(1, 0, 3, note(-3, fx(ST_FX_PITCH, 3.0), none), &[]);
    e.set_step(1, 1, 2, note(60, fx(ST_FX_PAN, 0.1), none), &[]);
    e.set_sequence(&[0, 1], 0, 0);
    e.commit_update();
    e
}

/// The audio and the events of the whole song (24 rows of 6000 frames) and of one more pass in
/// Pattern mode, as two hashes.
fn rendered() -> (u64, u64) {
    let mut e = song();
    let (mut audio, mut events) = (0xcbf29ce484222325u64, 0xcbf29ce484222325u64);
    for mode in [1, 0] {
        e.play(mode);
        let mut at = 0u64;
        while at < 26 * 6000 {
            let mut a = Audio::new(250);
            render(&mut e, &mut a);
            for (l, r) in a.l.iter().zip(&a.r) {
                audio = fnv(fnv(audio, &l.to_bits().to_le_bytes()), &r.to_bits().to_le_bytes());
            }
            while let Some(v) = e.pop_event() {
                for word in [at + v.frame_offset as u64, v.type_ as u64, v.track as u64, v.target as u64, v.address, v.value.to_bits(), v.note as u64] {
                    events = fnv(events, &word.to_le_bytes());
                }
            }
            at += 250;
        }
        e.stop();
        render_events(&mut e, 512);
    }
    (audio, events)
}

#[test]
fn a_song_under_the_older_rules_renders_as_it_did_before() {
    let (audio, events) = rendered();
    assert_eq!(events, EVENTS, "events {events:#018x}");
    if AUDIO_APPLIES {
        assert_eq!(audio, AUDIO, "audio {audio:#018x}");
    }
    assert_eq!(rendered(), (audio, events), "the render is repeatable");
}

/// Recorded with the engine of 0.2.3 (before the hold rule existed), on arm64. The audio differs in
/// its last bits between processor types (fused multiply-add), so its hash is compared on arm64 only;
/// the events are the same everywhere.
const AUDIO: u64 = 0x68695528cdade775;
const AUDIO_APPLIES: bool = cfg!(target_arch = "aarch64");
const EVENTS: u64 = 0xc5df7883e312b735;
