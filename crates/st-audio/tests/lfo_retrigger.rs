//! `lfoRetrigger` / `lfo2Retrigger` reach the engine through project sync: absent or true, every
//! note restarts the LFO (the renders are bit-identical); false, the second note continues the
//! first note's LFO, and the offline render is the same on every run.

mod common;

use common::*;
use serde_json::json;

const FRAMES: usize = 24_000;

/// One track; notes at rows 0 and 2 (frame 12 000); LFO 1 (2 Hz sine) on the pan and LFO 2
/// (1.5 Hz triangle) on the level.
fn lfo_project(retrigger: Option<bool>) -> serde_json::Value {
    let mut project = project(1);
    project["patterns"][0]["steps"][0][2] = json!({ "note": 57, "instrument": 0, "velocity": 100, "gate": 0 });
    let instrument = &mut project["instruments"][0];
    instrument["lfoRate"] = json!(2.0);
    instrument["lfoDepth"] = json!(1.0);
    instrument["lfoTarget"] = json!("pan");
    instrument["lfo2Rate"] = json!(1.5);
    instrument["lfo2Depth"] = json!(0.5);
    instrument["lfo2Target"] = json!("volume");
    instrument["lfo2Shape"] = json!("triangle");
    if let Some(retrigger) = retrigger {
        instrument["lfoRetrigger"] = json!(retrigger);
        instrument["lfo2Retrigger"] = json!(retrigger);
    }
    project
}

#[test]
fn retrigger_off_keeps_the_lfo_running_into_the_next_note() {
    let absent = render(&lfo_project(None), FRAMES);
    assert!(peak(&absent.0) > 0.05 && peak(&absent.1) > 0.05);
    assert_eq!(render(&lfo_project(Some(true)), FRAMES), absent, "lfoRetrigger true is the default");
    let free = render(&lfo_project(Some(false)), FRAMES);
    assert_eq!(free, render(&lfo_project(Some(false)), FRAMES), "a free-running render is reproducible");
    // Both start at phase 0 on frame 0; at the second note only the retriggered LFO restarts.
    let difference = |range: std::ops::Range<usize>| range.map(|i| (free.0[i] - absent.0[i]).abs()).fold(0.0f32, f32::max);
    assert!(difference(0..11_900) < 1e-6);
    assert!(difference(12_100..FRAMES) > 1e-2);
}
