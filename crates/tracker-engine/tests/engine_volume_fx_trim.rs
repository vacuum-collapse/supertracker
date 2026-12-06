//! The Volume step effect is a factor under the track's volume: the engine reports it as its
//! own target (`ST_TARGET_VOLUME_TRIM`, the host's strip gain = volume × trim), never locks the
//! volume lane with it, holds it after its row, keeps it across a project adoption (a fader
//! moved while playing) and returns it to 1 at play, seek and a song pattern change.

mod engine_support_a;

use engine_support_a::core_helpers::*;
use engine_support_a::{assert_zero_render_allocations, Engine};
use tracker_engine::engine::*;

fn volume_fx(value: f32) -> STStep {
    let mut step = default_step();
    step.note = -3;
    step.fx1 = STStepFX { type_: ST_FX_VOLUME, value };
    step
}

/// Two tracks of plug-in instrument type `kind` (their level is the strip), one 16-row pattern
/// with Volume `value` on row `row` of track 0.
fn song(kind: i32, row: i32, value: f32) -> Engine {
    let mut e = Engine::new();
    configure(&mut e, kind);
    e.begin_update();
    e.set_pattern(0, 16);
    e.set_step(0, 0, row, volume_fx(value), &[]);
    e.set_sequence(&[0], 0, 0);
    e.commit_update();
    e
}

fn values(events: &[Timed], target: i32) -> Vec<(u64, f64)> {
    parameter_changes(events, target).iter().map(|v| (v.frame, v.e.value)).collect()
}

#[test]
fn volume_fx_is_a_held_factor_under_the_fader() {
    for kind in [ST_INSTRUMENT_AU, ST_INSTRUMENT_SAMPLE] {
        let mut e = song(kind, 1, 0.5);
        e.begin_update();
        e.set_track(0, STTrack { volume: 0.5, ..default_track() });
        e.commit_update();
        e.play(0);
        let events = render_events(&mut e, 4 * 6000);
        // The fader stays the base; the factor is 1 until row 1, then 0.5 and held: strip gain
        // 0.5 × 0.5 = 0.25 from row 1 on.
        assert_eq!(values(&events, ST_TARGET_VOLUME), vec![(0, 0.5)]);
        assert_eq!(values(&events, ST_TARGET_VOLUME_TRIM), vec![(0, 1.0), (6000, 0.5)]);
        // A fader move while the factor holds: the adopted project sends the new fader and the
        // held factor at once.
        e.begin_update();
        e.set_track(0, STTrack { volume: 0.25, ..default_track() });
        e.commit_update();
        let events = render_events(&mut e, 256);
        assert_eq!(values(&events, ST_TARGET_VOLUME), vec![(0, 0.25)]);
        assert_eq!(values(&events, ST_TARGET_VOLUME_TRIM), vec![(0, 0.5)]);
        // An automation refresh (a new mixer plan) gets it back too.
        e.refresh_automation();
        let events = render_events(&mut e, 256);
        assert_eq!(values(&events, ST_TARGET_VOLUME_TRIM), vec![(0, 0.5)]);
        // Stop and Play returns it to 1.
        e.stop();
        render_events(&mut e, 256);
        e.play(0);
        let events = render_events(&mut e, 256);
        assert_eq!(values(&events, ST_TARGET_VOLUME_TRIM), vec![(0, 1.0)]);
        // A seek returns it to 1 as well.
        e.seek(0, 4, 0);
        let events = render_events(&mut e, 6000);
        assert_eq!(values(&events, ST_TARGET_VOLUME_TRIM), vec![(0, 1.0)]);
    }
    assert_zero_render_allocations();
}

#[test]
fn volume_fx_scales_a_running_volume_lane() {
    let mut e = song(ST_INSTRUMENT_AU, 2, 0.5);
    e.begin_update();
    // A linear lane from 0.8 down to 0.4 over the pattern: it is not locked by the step effect.
    e.add_automation_point(0, 0, ST_TARGET_VOLUME, 0, 0.0, 0.8);
    e.add_automation_point(0, 0, ST_TARGET_VOLUME, 0, 16.0, 0.4);
    e.commit_update();
    e.play(0);
    let events = render_events(&mut e, 8 * 6000);
    let lane = values(&events, ST_TARGET_VOLUME);
    assert!((lane[0].1 - 0.8).abs() < 1e-6);
    // The lane keeps moving on and after the step effect's row...
    assert!(lane.iter().any(|&(frame, _)| (2 * 6000..3 * 6000).contains(&frame)));
    assert!(lane.iter().any(|&(frame, _)| frame >= 3 * 6000));
    assert!(lane.windows(2).all(|pair| pair[1].1 < pair[0].1));
    // ...while the factor is 0.5 from row 2 on (strip gain = lane × 0.5, e.g. 0.8 → 0.4 at the start).
    assert_eq!(values(&events, ST_TARGET_VOLUME_TRIM), vec![(0, 1.0), (2 * 6000, 0.5)]);
    assert_zero_render_allocations();
}

#[test]
fn volume_fx_returns_to_unity_at_the_next_song_pattern() {
    let mut e = Engine::new();
    configure(&mut e, ST_INSTRUMENT_AU);
    e.begin_update();
    e.set_pattern(0, 4);
    e.set_pattern(1, 4);
    e.set_step(0, 0, 1, volume_fx(0.3), &[]);
    e.set_sequence(&[0, 1], 0, 0);
    e.commit_update();
    e.play(1);
    let events = render_events(&mut e, 6 * 6000);
    assert_eq!(values(&events, ST_TARGET_VOLUME_TRIM), vec![(0, 1.0), (6000, 0.3f32 as f64), (4 * 6000, 1.0)]);
    // The same song renders the same events every time.
    let again = |()| {
        let mut e = Engine::new();
        configure(&mut e, ST_INSTRUMENT_AU);
        e.begin_update();
        e.set_pattern(0, 4);
        e.set_pattern(1, 4);
        e.set_step(0, 0, 1, volume_fx(0.3), &[]);
        e.set_sequence(&[0, 1], 0, 0);
        e.commit_update();
        e.play(1);
        values(&render_events(&mut e, 6 * 6000), ST_TARGET_VOLUME_TRIM)
    };
    assert_eq!(again(()), again(()));
    assert_zero_render_allocations();
}
