//! The Volume step effect scales the track under its fader (or its volume lane): strip gain =
//! fader-or-lane × the last Volume value, held after its row; a fader moved while it holds plays
//! the new fader × the held value.

mod common;

use common::*;
use serde_json::json;

const ROW: usize = 6_000;
const FRAMES: usize = 4 * ROW;

fn reference() -> Vec<f32> {
    let (left, right) = render(&project(1), FRAMES);
    assert!(peak(&left) > 0.2 && left == right);
    left
}

/// `left[i] / reference[i]` near `frame`, where the reference is loud enough to divide by.
fn gain_at(reference: &[f32], left: &[f32], frame: usize) -> f32 {
    let at = (frame..frame + 200).find(|index| reference[*index].abs() > 0.1).expect("a loud frame");
    left[at] / reference[at]
}

fn with_volume_fx(mut project: serde_json::Value, row: usize, value: f64) -> serde_json::Value {
    project["patterns"][0]["steps"][0][row] = json!({ "fx1": { "type": "volume", "value": value } });
    project
}

#[test]
fn volume_fx_multiplies_the_fader_and_holds() {
    let reference = reference();
    let mut half = project(1);
    half["tracks"][0]["volume"] = json!(0.5);
    let fx = with_volume_fx(half, 2, 0.5);
    let (left, right) = render(&fx, FRAMES);
    assert_signal(&left, |i| reference[i] * if i < 2 * ROW { 0.5 } else { 0.25 }, 1e-6, "fader 0.5 × volume 0.5 from row 2");
    assert_eq!(left, right);
    assert_eq!(render(&fx, FRAMES), (left, right), "the render is reproducible");
}

#[test]
fn volume_fx_scales_the_volume_lane_which_keeps_running() {
    let reference = reference();
    let mut lane = project(1);
    lane["patterns"][0]["automation"] = json!([{ "id": "l", "track": 0, "target": "volume", "interpolation": "step", "points": [{ "row": 0, "value": 0.8 }, { "row": 3, "value": 0.6 }] }]);
    let (left, _) = render(&with_volume_fx(lane, 1, 0.5), FRAMES);
    assert_signal(&left, |i| reference[i] * if i < ROW { 0.8 } else if i < 3 * ROW { 0.4 } else { 0.3 }, 1e-6, "lane × volume");
}

#[test]
fn a_fader_moved_while_volume_fx_holds_keeps_the_factor() {
    let reference = reference();
    let held = with_volume_fx(project(1), 1, 0.5);
    let engine = engine();
    engine.publish(&parse(&held)).unwrap();
    engine.play(&st_audio::PlayOptions { from_start: true, ..Default::default() });
    let (mut left, _) = engine.render_offline(2 * ROW, 512);
    assert!((gain_at(&reference, &left, ROW + 100) - 0.5).abs() < 1e-6);
    let mut moved = held.clone();
    moved["tracks"][0]["volume"] = json!(0.5);
    engine.publish(&parse(&moved)).unwrap();
    let (more, _) = engine.render_offline(2 * ROW, 512);
    left.extend(more);
    // From the publication on: the new fader (0.5) × the held step effect (0.5).
    for frame in [2 * ROW + 600, 3 * ROW, 4 * ROW - 300] {
        assert!((gain_at(&reference, &left, frame) - 0.25).abs() < 1e-6, "frame {frame}: gain {}", gain_at(&reference, &left, frame));
    }
}
