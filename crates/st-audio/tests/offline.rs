//! Offline renders of small projects, checked against what the mixer's rules say they must be.
//!
//! Each test renders a reference (one track at unity straight to the master) and a variation,
//! and compares them frame by frame, so nothing here depends on how the engine's sampler shapes
//! the tone.

mod common;

use common::*;
use serde_json::json;

const FRAMES: usize = 24_000;

fn reference() -> (Vec<f32>, Vec<f32>) {
    let (left, right) = render(&project(1), FRAMES);
    assert!(peak(&left) > 0.2 && left == right, "the reference tone is audible and centred");
    (left, right)
}

#[test]
fn a_fader_scales_and_a_pan_is_a_balance() {
    let (reference, _) = reference();
    let mut half = project(1);
    half["tracks"][0]["volume"] = json!(0.5);
    let (left, right) = render(&half, FRAMES);
    assert_signal(&left, |i| reference[i] * 0.5, 1e-7, "volume 0.5");
    assert_eq!(left, right);

    let mut loud = project(1);
    loud["tracks"][0]["volume"] = json!(2.0);
    loud["masterVolume"] = json!(0.25);
    assert_signal(&render(&loud, FRAMES).0, |i| reference[i] * 0.5, 1e-6, "track at 2, master at 0.25");

    // Pan right by 0.5: the left channel loses half, the right one stays at unity.
    let mut panned = project(1);
    panned["tracks"][0]["pan"] = json!(0.5);
    let (left, right) = render(&panned, FRAMES);
    assert_signal(&left, |i| reference[i] * 0.5, 1e-7, "pan 0.5, left");
    assert_signal(&right, |i| reference[i], 0.0, "pan 0.5, right");
    panned["tracks"][0]["pan"] = json!(-1.0);
    let (left, right) = render(&panned, FRAMES);
    assert_signal(&left, |i| reference[i], 0.0, "pan -1, left");
    assert_eq!(peak(&right), 0.0, "hard left leaves nothing on the right");

    let mut muted = project(1);
    muted["tracks"][0]["mute"] = json!(true);
    let (left, right) = render(&muted, FRAMES);
    assert_eq!((peak(&left), peak(&right)), (0.0, 0.0), "a muted track is silent");
}

#[test]
fn a_group_bus_sums_its_tracks_and_a_disconnected_track_is_silent() {
    let (reference, _) = reference();
    let mut grouped = project(3);
    grouped["routing"]["buses"] = json!([bus("g", "group", 0.5)]);
    grouped["routing"]["outputs"] = json!({ "track:a": "bus:g", "track:b": "bus:g", "track:c": null });
    grouped["tracks"][1]["volume"] = json!(0.5);
    // (a + 0.5 b) through a bus at 0.5; c is disconnected.
    assert_signal(&render(&grouped, FRAMES).0, |i| reference[i] * 0.75, 1e-6, "group bus");
    grouped["routing"]["buses"][0]["pan"] = json!(1.0);
    let (left, right) = render(&grouped, FRAMES);
    assert_eq!(peak(&left), 0.0, "a bus pans like a track");
    assert_signal(&right, |i| reference[i] * 0.75, 1e-6, "group bus, panned right");
    grouped["routing"]["buses"][0]["mute"] = json!(true);
    assert_eq!(peak(&render(&grouped, FRAMES).1), 0.0, "a muted bus silences its tracks");
}

#[test]
fn sends_tap_before_or_after_the_fader_with_their_gain() {
    let (reference, _) = reference();
    let send = |tap: &str, gain: f64| json!({ "id": "s", "source": "track:a", "tap": tap, "destination": "bus:r", "gain": gain, "enabled": true });
    let mut sent = project(1);
    sent["routing"]["buses"] = json!([bus("r", "return", 1.0)]);
    sent["routing"]["sends"] = json!([send("postFader", 0.25)]);
    sent["tracks"][0]["volume"] = json!(0.5);
    // Dry 0.5 plus 0.25 of the post-fader 0.5.
    assert_signal(&render(&sent, FRAMES).0, |i| reference[i] * 0.625, 1e-6, "post-fader send");
    // A pre-fader send ignores the fader: with the track's output disconnected only it remains.
    sent["routing"]["sends"] = json!([send("preFader", 0.25)]);
    sent["routing"]["outputs"] = json!({ "track:a": null });
    assert_signal(&render(&sent, FRAMES).0, |i| reference[i] * 0.25, 1e-6, "pre-fader send");
    sent["tracks"][0]["mute"] = json!(true);
    assert_signal(&render(&sent, FRAMES).0, |i| reference[i] * 0.25, 1e-6, "a pre-fader send of a muted track still passes");
    sent["routing"]["sends"] = json!([send("postFader", 0.25)]);
    assert_eq!(peak(&render(&sent, FRAMES).0), 0.0, "a post-fader send of a muted track is silent");
    let mut disabled = send("preFader", 0.25);
    disabled["enabled"] = json!(false);
    sent["routing"]["sends"] = json!([disabled]);
    assert_eq!(peak(&render(&sent, FRAMES).0), 0.0, "a disabled send passes nothing");
}

#[test]
fn solo_keeps_what_feeds_and_what_follows_the_soloed_strip() {
    let (reference, _) = reference();
    let level = |project: &serde_json::Value| -> f32 {
        let (left, _) = render(project, FRAMES);
        // Every case is the reference times a constant: find it at the loudest frame.
        let (at, _) = reference.iter().enumerate().fold((0, 0.0f32), |best, (index, sample)| if sample.abs() > best.1 { (index, sample.abs()) } else { best });
        let gain = left[at] / reference[at];
        assert_signal(&left, |i| reference[i] * gain, 2e-6, "solo case");
        (gain * 1000.0).round() / 1000.0
    };
    // a -> group g (0.5) -> master; b -> master; c -> master, and c sends 0.25 to return r.
    let mut base = project(3);
    base["routing"]["buses"] = json!([bus("g", "group", 0.5), bus("r", "return", 1.0)]);
    base["routing"]["outputs"] = json!({ "track:a": "bus:g" });
    base["routing"]["sends"] = json!([{ "id": "s", "source": "track:c", "tap": "postFader", "destination": "bus:r", "gain": 0.25 }]);
    assert_eq!(level(&base), 0.5 + 1.0 + 1.25, "nothing soloed");

    let solo = |owners: &[&str]| {
        let mut project = base.clone();
        for owner in owners {
            match owner.strip_prefix("track:") {
                Some(name) => project["tracks"][(name.as_bytes()[0] - b'a') as usize]["solo"] = json!(true),
                None => {
                    let index = if *owner == "bus:g" { 0 } else { 1 };
                    project["routing"]["buses"][index]["solo"] = json!(true);
                }
            }
        }
        project
    };
    assert_eq!(level(&solo(&["track:a"])), 0.5, "a soloed track plays through its group");
    assert_eq!(level(&solo(&["track:b"])), 1.0, "solo silences the other tracks");
    assert_eq!(level(&solo(&["track:c"])), 1.25, "a soloed track keeps its send's return (solo-safe)");
    assert_eq!(level(&solo(&["bus:g"])), 0.5, "a soloed bus plays what feeds it");
    assert_eq!(level(&solo(&["bus:r"])), 0.25, "a soloed return plays only what is sent to it");
    assert_eq!(level(&solo(&["track:a", "track:b"])), 1.5, "solos add up");
    let mut muted = solo(&["track:b"]);
    muted["tracks"][1]["mute"] = json!(true);
    assert_eq!(level(&muted), 0.0, "mute wins over solo on the same strip");
}

#[test]
fn a_latent_insert_is_compensated_so_parallel_paths_stay_aligned() {
    let (reference, _) = reference();
    // Track a runs through 257 frames of latency, track b does not: the mixer delays b.
    let mut latent = project(2);
    latent["audioPlugins"] = json!([effect("track:a", 0, "lat", "test:latency:257")]);
    let engine = engine();
    engine.publish(&parse(&latent)).unwrap();
    engine.play(&st_audio::PlayOptions { from_start: true, ..Default::default() });
    let (left, _) = engine.render_offline(FRAMES, 512);
    assert_signal(&left, |i| if i < 257 { 0.0 } else { reference[i - 257] * 2.0 }, 1e-6, "two aligned tracks, 257 frames late");
    engine.tick();
    assert_eq!(engine.status()["latencyCompensation"]["frames"], 257);
    assert_eq!(engine.inserts()[0].latency_frames, 257);

    // A send into a latent return: the dry path waits for the wet one.
    let mut wet = project(1);
    wet["routing"]["buses"] = json!([bus("r", "return", 1.0)]);
    wet["routing"]["sends"] = json!([{ "id": "s", "source": "track:a", "tap": "postFader", "destination": "bus:r", "gain": 0.5 }]);
    wet["audioPlugins"] = json!([effect("bus:r", 0, "lat", "test:latency:100")]);
    assert_signal(&render(&wet, FRAMES).0, |i| if i < 100 { 0.0 } else { reference[i - 100] * 1.5 }, 1e-6, "dry and wet aligned");

    // Latency inside a group: the group's other track is delayed at the group's input, and a
    // track outside the group at the master's.
    let mut grouped = project(3);
    grouped["routing"]["buses"] = json!([bus("g", "group", 1.0)]);
    grouped["routing"]["outputs"] = json!({ "track:a": "bus:g", "track:b": "bus:g" });
    grouped["audioPlugins"] = json!([effect("track:a", 0, "lat", "test:latency:64"), effect("bus:g", 0, "lat2", "test:latency:36")]);
    assert_signal(&render(&grouped, FRAMES).0, |i| if i < 100 { 0.0 } else { reference[i - 100] * 3.0 }, 2e-6, "three paths aligned at 100 frames");
}

#[test]
fn a_sidechain_reaches_its_insert_and_is_not_heard_by_itself() {
    let (reference, _) = reference();
    // Track a is multiplied by |key| of track b (the test "key" insert); b itself is disconnected.
    let mut keyed = project(2);
    keyed["routing"]["outputs"] = json!({ "track:b": null });
    keyed["routing"]["sidechains"] = json!([{
        "id": "k", "source": "track:b", "tap": "postFader", "gain": 1, "enabled": true,
        "destination": "key",
    }]);
    keyed["audioPlugins"] = json!([effect("track:a", 0, "key", "test:key")]);
    assert_signal(&render(&keyed, FRAMES).0, |i| reference[i] * reference[i].abs(), 1e-6, "keyed by track b");
    // Solo on a: the detector still hears b, although b's audible paths are closed.
    keyed["tracks"][0]["solo"] = json!(true);
    assert_signal(&render(&keyed, FRAMES).0, |i| reference[i] * reference[i].abs(), 1e-6, "solo keeps the key");
    // Without the sidechain the key insert hears silence.
    keyed["routing"]["sidechains"] = json!([]);
    assert_eq!(peak(&render(&keyed, FRAMES).0), 0.0);
}

#[test]
fn the_built_in_sends_feed_the_delay_and_reverb_returns() {
    let (reference, _) = reference();
    let mut delayed = project(1);
    delayed["delay"] = json!({ "time": 0.05, "feedback": 0, "mix": 0.5 });
    delayed["tracks"][0]["delaySend"] = json!(0.5);
    // Dry plus the tone 2400 frames later at send 0.5 x return 0.5.
    assert_signal(&render(&delayed, FRAMES).0, |i| reference[i] + if i < 2400 { 0.0 } else { reference[i - 2400] * 0.25 }, 1e-4, "delay send");
    let mut reverbed = project(1);
    reverbed["tracks"][0]["reverbSend"] = json!(1.0);
    let (left, _) = render(&reverbed, FRAMES);
    let difference: Vec<f32> = left.iter().zip(&reference).map(|(wet, dry)| wet - dry).collect();
    assert!(peak(&difference) > 0.01, "the reverb return is audible");
    reverbed["reverb"] = json!({ "mix": 0 });
    assert_signal(&render(&reverbed, FRAMES).0, |i| reference[i], 0.0, "a return at 0 adds nothing");
}

#[test]
fn automation_lands_on_its_frame_and_ramps_in_control_steps() {
    let (reference, _) = reference();
    let gain_at = |left: &[f32], frame: usize| -> f32 {
        // Read the gain where the reference is loud enough to divide by.
        let at = (frame..frame + 100).find(|index| reference[*index].abs() > 0.1).expect("a loud frame");
        left[at] / reference[at]
    };
    // Master volume, stepped: 1 from row 0, 0.25 from row 2.
    let mut stepped = project(1);
    stepped["patterns"][0]["automation"] = json!([{ "id": "l", "owner": "master", "target": "volume", "interpolation": "step", "points": [{ "row": 0, "value": 1.0 }, { "row": 2, "value": 0.25 }] }]);
    let (left, _) = render(&stepped, FRAMES);
    assert_signal(&left, |i| reference[i] * if i < 2 * ROW { 1.0 } else { 0.25 }, 1e-6, "a stepped lane changes at its exact frame");

    // A bus fader, linear from 0 at row 0 to 1 at row 4: a staircase of 32-frame steps on the line.
    let mut ramp = project(1);
    ramp["routing"]["buses"] = json!([bus("g", "group", 1.0)]);
    ramp["routing"]["outputs"] = json!({ "track:a": "bus:g" });
    ramp["patterns"][0]["automation"] = json!([{ "id": "l", "owner": "bus:g", "target": "volume", "interpolation": "linear", "points": [{ "row": 0, "value": 0.0 }, { "row": 4, "value": 1.0 }] }]);
    let (left, _) = render(&ramp, FRAMES);
    for frame in [0usize, 3_200, 9_600, 16_000, 20_800, 23_968] {
        let line = frame as f32 / (4 * ROW) as f32;
        for inside in [frame, frame + 13, frame + 31] {
            if reference[inside].abs() > 0.05 {
                assert!((left[inside] / reference[inside] - line).abs() < 1e-4, "frame {inside}: gain {} for a line value of {line}", left[inside] / reference[inside]);
            }
        }
    }
    assert_eq!(left[0], 0.0, "the ramp starts at zero");

    // Track volume belongs to the engine's sequencer: its lane arrives as timed events.
    let mut track = project(1);
    track["patterns"][0]["automation"] = json!([{ "id": "l", "track": 0, "target": "volume", "interpolation": "step", "points": [{ "row": 0, "value": 1.0 }, { "row": 1, "value": 0.5 }, { "row": 3, "value": 2.0 }] }]);
    let (left, _) = render(&track, FRAMES);
    assert_signal(&left, |i| reference[i] * if i < ROW { 1.0 } else if i < 3 * ROW { 0.5 } else { 2.0 }, 1e-6, "track volume lane");
    // The same for a step effect: volume 0.25 on row 2 holds until something changes it.
    let mut locked = project(1);
    locked["patterns"][0]["steps"][0][2] = json!({ "fx1": { "type": "volume", "value": 0.25 } });
    let (left, _) = render(&locked, FRAMES);
    assert!((gain_at(&left, ROW) - 1.0).abs() < 1e-6 && (gain_at(&left, 2 * ROW) - 0.25).abs() < 1e-6);

    // A send's gain, by route id.
    let mut send = project(1);
    send["routing"]["buses"] = json!([bus("r", "return", 1.0)]);
    send["routing"]["outputs"] = json!({ "track:a": null });
    send["routing"]["sends"] = json!([{ "id": "s", "source": "track:a", "tap": "postFader", "destination": "bus:r", "gain": 1.0 }]);
    send["patterns"][0]["automation"] = json!([{ "id": "l", "owner": "track:a", "target": "send:s", "interpolation": "step", "points": [{ "row": 0, "value": 0.5 }, { "row": 1, "value": 1.5 }] }]);
    let (left, _) = render(&send, FRAMES);
    assert_signal(&left, |i| reference[i] * if i < ROW { 0.5 } else { 1.5 }, 1e-6, "send gain lane");
}

#[test]
fn insert_parameters_follow_lanes_and_step_locks_and_return_to_their_base() {
    let (reference, _) = reference();
    // The test gain insert multiplies by twice parameter 0; its base value 0.5 is unity.
    let mut lane = project(1);
    lane["audioPlugins"] = json!([effect("track:a", 0, "gain", "test:gain")]);
    lane["patterns"][0]["automation"] = json!([{ "id": "l", "owner": "track:a", "target": "plugin:effect:0:0", "interpolation": "step", "points": [{ "row": 0, "value": 0.5 }, { "row": 1, "value": 0.25 }, { "row": 2, "value": 1.0 }] }]);
    let (left, _) = render(&lane, FRAMES);
    assert_signal(&left, |i| reference[i] * if i < ROW { 1.0 } else if i < 2 * ROW { 0.5 } else { 2.0 }, 1e-6, "insert parameter lane");

    // A step lock holds until the next note of its track; there the parameter returns to the base
    // value. (The track's note is on row 0; a second one on row 3 ends the lock of row 1.)
    let mut lock = project(1);
    lock["audioPlugins"] = json!([effect("track:a", 0, "gain", "test:gain")]);
    lock["patterns"][0]["steps"][0][1] = json!({ "fx1": { "type": "plugin", "instanceID": "gain", "address": "0", "value": 0.125 } });
    let (left, _) = render(&lock, FRAMES);
    assert_signal(&left, |i| reference[i] * if i >= ROW { 0.25 } else { 1.0 }, 1e-6, "a plug-in step lock holds over the rows after it");
    let mut ended = lock.clone();
    ended["patterns"][0]["steps"][0][3] = json!({ "note": 57, "instrument": 0, "velocity": 100, "gate": 0 });
    let mut plain = project(1);
    plain["patterns"][0]["steps"][0][3] = ended["patterns"][0]["steps"][0][3].clone();
    let (two_notes, _) = render(&plain, FRAMES);
    let (left, _) = render(&ended, FRAMES);
    // (The second note starts over the first one's release: compare from a little after it.)
    assert_signal(&left[..3 * ROW], |i| two_notes[i] * if i >= ROW { 0.25 } else { 1.0 }, 1e-6, "the lock until the next note");
    assert_signal(&left[3 * ROW + 64..], |i| two_notes[3 * ROW + 64 + i], 1e-6, "the base value from the next note on");
    // In a song saved before format 3 a step lock holds for its row; the next row returns to the base value.
    lock["stepEffects"] = json!("row");
    let (left, _) = render(&lock, FRAMES);
    assert_signal(&left, |i| reference[i] * if (ROW..2 * ROW).contains(&i) { 0.25 } else { 1.0 }, 1e-6, "plug-in step lock of an older song");

    // A parameter address is 64 bits (Audio Unit addresses are): one above the 32-bit range, and
    // the largest, reach the insert like any other, as a step lock and as a turned knob.
    for address in [u32::MAX as u64 + 1, 0x1234_5678_9abc_def0, u64::MAX] {
        let mut wide = project(1);
        wide["stepEffects"] = json!("row");
        wide["audioPlugins"] = json!([effect("track:a", 0, "gain", &format!("test:gain:{address}"))]);
        wide["patterns"][0]["steps"][0][1] = json!({ "fx1": { "type": "plugin", "instanceID": "gain", "address": address.to_string(), "value": 0.125 } });
        let (left, _) = render(&wide, FRAMES);
        assert_signal(&left, |i| reference[i] * if (ROW..2 * ROW).contains(&i) { 0.25 } else { 1.0 }, 1e-6, "step lock at a 64-bit address");
        wide["patterns"][0]["steps"][0][1] = serde_json::Value::Null;
        let engine = engine();
        engine.publish(&parse(&wide)).unwrap();
        assert!(engine.set_insert_parameter("gain", address, 0.25), "a knob at address {address}");
        engine.play(&st_audio::PlayOptions { song: false, from_start: true, ..st_audio::PlayOptions::default() });
        let (left, _) = engine.render_offline(FRAMES, 512);
        assert_signal(&left, |i| reference[i] * 0.5, 1e-6, "knob at a 64-bit address");
    }

    // An instrument's insert runs on every track that plays the instrument, and its lane reaches each.
    let mut chain = project(2);
    chain["audioPlugins"] = json!([effect("instrument:0", 0, "igain", "test:gain")]);
    chain["patterns"][0]["automation"] = json!([{ "id": "l", "owner": "instrument:0", "target": "plugin:effect:0:0", "interpolation": "step", "points": [{ "row": 0, "value": 0.25 }] }]);
    let (left, _) = render(&chain, FRAMES);
    assert_signal(&left, |i| reference[i] * 1.0, 2e-6, "two tracks at half gain each");

    // Bypass, and a saved state as the base value.
    let mut bypassed = project(1);
    bypassed["audioPlugins"] = json!([effect("track:a", 0, "gain", "test:gain")]);
    bypassed["audioPlugins"][0]["state"] = json!("0.25");
    assert_signal(&render(&bypassed, FRAMES).0, |i| reference[i] * 0.5, 1e-6, "saved state");
    bypassed["audioPlugins"][0]["bypass"] = json!(true);
    assert_signal(&render(&bypassed, FRAMES).0, |i| reference[i], 0.0, "bypassed");
}

/// A knob turned and not saved does not survive reopening the song: an opened or replaced
/// project brings its own values, also for an insert that keeps its id.
#[test]
fn reopening_a_song_forgets_a_knob_that_was_turned_and_not_saved() {
    let (reference, _) = reference();
    let mut song = project(1);
    song["audioPlugins"] = json!([effect("track:a", 0, "gain", "test:gain")]);
    let engine = engine();
    engine.publish(&parse(&song)).unwrap();
    assert!(engine.set_insert_parameter("gain", 0, 0.25));
    // An edit of the same session keeps the knob where the user left it.
    engine.publish(&parse(&song)).unwrap();
    engine.play(&st_audio::PlayOptions { song: false, from_start: true, ..st_audio::PlayOptions::default() });
    assert_signal(&engine.render_offline(FRAMES, 512).0, |i| reference[i] * 0.5, 1e-6, "the turned knob, within the session");
    engine.stop();
    // Reopening the file (without saving) does not.
    engine.publish_with(&parse(&song), true).unwrap();
    engine.play(&st_audio::PlayOptions { song: false, from_start: true, ..st_audio::PlayOptions::default() });
    assert_signal(&engine.render_offline(FRAMES, 512).0, |i| reference[i], 1e-6, "the saved value after reopening");
}

#[test]
fn built_in_effects_are_heard_and_plug_ins_pass_through_as_unavailable() {
    let (reference, _) = reference();
    let mut changed = 0;
    let mut total = 0;
    for descriptor in tracker_engine::effects::catalogue() {
        let id = descriptor.info.id().to_string_lossy().into_owned();
        let mut with = project(1);
        with["audioPlugins"] = json!([effect("track:a", 0, "fx", &format!("stfx:{id}"))]);
        let engine = engine();
        engine.publish(&parse(&with)).unwrap();
        engine.play(&st_audio::PlayOptions { from_start: true, ..Default::default() });
        let (left, right) = engine.render_offline(FRAMES, 512);
        assert!(left.iter().chain(&right).all(|sample| sample.is_finite()), "{id} renders finite audio");
        let status = &engine.inserts()[0];
        assert!(status.available, "{id} is available");
        let latency = status.latency_frames as usize;
        let differs = left.iter().enumerate().skip(latency).any(|(index, sample)| (sample - reference[index - latency]).abs() > 1e-3);
        changed += differs as usize;
        total += 1;
        // Bypassed, the effect is out of the path (its latency stays compensated).
        with["audioPlugins"][0]["bypass"] = json!(true);
        let (bypassed, _) = render(&with, FRAMES);
        assert_signal(&bypassed, |i| if i < latency { 0.0 } else { reference[i - latency] }, 1e-6, &format!("{id} bypassed"));
    }
    assert!(total > 0, "the catalogue has effects");

    let mut plugin = project(1);
    plugin["audioPlugins"] = json!([effect("track:a", 0, "p", "com.vendor.reverb")]);
    let engine = engine();
    engine.publish(&parse(&plugin)).unwrap();
    engine.play(&st_audio::PlayOptions { from_start: true, ..Default::default() });
    assert_signal(&engine.render_offline(FRAMES, 512).0, |i| reference[i], 0.0, "a plug-in insert passes through");
    let status = &engine.inserts()[0];
    assert!(!status.available && status.reason.as_deref().unwrap().contains("not hosted yet"));
    assert_eq!(engine.routing_status()["inserts"][0]["available"], false);
}

/// A song saved by a version with more effects still loads and plays: the insert it cannot make
/// passes its signal through and says why.
#[test]
fn a_built_in_effect_this_version_does_not_have_passes_through_and_is_reported() {
    let (reference, _) = reference();
    let mut missing = project(1);
    missing["audioPlugins"] = json!([effect("track:a", 0, "gone", "stfx:no-such-effect")]);
    missing["audioPlugins"][0]["name"] = json!("Old Effect");
    missing["audioPlugins"][0]["state"] = json!("eyJmb3JtYXQiOiJTdXBlclRyYWNrZXIuQnVpbHRpbkZYIiwidmVyc2lvbiI6MSwiaWQiOiJuby1zdWNoLWVmZmVjdCIsInBhcmFtZXRlcnMiOnsibWl4IjowLjV9fQ==");
    let engine = engine();
    engine.publish(&parse(&missing)).unwrap();
    engine.play(&st_audio::PlayOptions { from_start: true, ..Default::default() });
    assert_signal(&engine.render_offline(FRAMES, 512).0, |i| reference[i], 0.0, "the missing effect passes through");
    let status = &engine.inserts()[0];
    assert!(!status.available);
    assert_eq!(status.reason.as_deref(), Some("Old Effect names a built-in effect this version does not have (no-such-effect)."));
    assert_eq!(engine.routing_status()["inserts"][0]["available"], false);
    // The descriptor, with the state it carries, stays in the project for a version that has the effect.
    let kept = &engine.snapshot()["audioPlugins"][0];
    assert_eq!((kept["component"].clone(), kept["state"].clone()), (json!("stfx:no-such-effect"), missing["audioPlugins"][0]["state"].clone()));
}

#[test]
fn the_metronome_goes_through_the_master() {
    let mut click = project(1);
    click["tracks"][0]["mute"] = json!(true);
    click["metronome"] = json!(true);
    click["metronomeVolume"] = json!(0.5);
    let (left, _) = render(&click, FRAMES);
    assert!(peak(&left[..1440]) > 0.1, "a click on the first beat");
    click["masterVolume"] = json!(0.5);
    let (half, _) = render(&click, FRAMES);
    assert_signal(&half, |i| left[i] * 0.5, 1e-7, "the master fader scales the click");
}

#[test]
fn a_new_plan_while_playing_keeps_tails_delays_and_insert_state() {
    // Changing the mixer under a playing song must not disturb what is already sounding. Here
    // the change is one that cannot be heard (a new, unconnected return bus), so the render must
    // be bit-identical to an undisturbed one although the plan was replaced in the middle.
    let mut playing = project(3);
    playing["routing"]["buses"] = json!([bus("g", "group", 0.7)]);
    playing["routing"]["outputs"] = json!({ "track:a": "bus:g" });
    playing["tracks"][0]["delaySend"] = json!(0.5);
    playing["tracks"][1]["reverbSend"] = json!(0.5);
    playing["delay"] = json!({ "time": 0.11, "feedback": 0.6, "mix": 0.5 });
    playing["audioPlugins"] = json!([effect("track:b", 0, "lat", "test:latency:333"), effect("bus:g", 0, "comp", "stfx:compressor"), effect("master", 0, "phase", "stfx:phaser")]);
    playing["patterns"][0]["automation"] = json!([{ "id": "l", "owner": "bus:g", "target": "volume", "interpolation": "linear", "points": [{ "row": 0, "value": 0.2 }, { "row": 8, "value": 0.9 }] }]);
    let undisturbed = render(&playing, 2 * FRAMES);

    let engine = engine();
    engine.publish(&parse(&playing)).unwrap();
    engine.play(&st_audio::PlayOptions { from_start: true, ..Default::default() });
    let (mut left, mut right) = engine.render_offline(FRAMES, 512);
    let mut changed = playing.clone();
    changed["routing"]["buses"].as_array_mut().unwrap().push(bus("spare", "return", 1.0));
    engine.publish(&parse(&changed)).unwrap();
    assert_eq!(engine.status()["routing"]["strips"].as_array().unwrap().len(), 6, "the mixer was recompiled");
    let (more_left, more_right) = engine.render_offline(FRAMES, 512);
    left.extend(more_left);
    right.extend(more_right);
    assert!(peak(&left) > 0.05);
    assert!(left == undisturbed.0 && right == undisturbed.1, "the plan swap changed the audio");
}

#[test]
fn a_note_column_starts_late_by_its_own_delay() {
    // One row is 6000 frames (120 BPM, 4 lines per beat, 48 kHz). The reference note sits in
    // column 0 at row 0.
    let (reference, _) = reference();
    let late = |frames: usize| { let reference = &reference; move |i: usize| if i < frames { 0.0 } else { reference[i - frames] } };

    // Column 0's delay moves the step's own note.
    let mut delayed = project(1);
    delayed["patterns"][0]["steps"][0][0]["delay"] = json!(0.25);
    assert_signal(&render(&delayed, FRAMES).0, late(1500), 0.0, "column 0, a quarter row late");

    // The same note in column 1 with its own delay, on top of the row's microtiming effect.
    let mut column = project(1);
    column["tracks"][0]["noteColumns"] = json!(2);
    column["patterns"][0]["steps"][0][0] = json!({ "note": -3, "fx1": { "type": "microtiming", "value": 0.5 },
        "columns": [{ "note": 57, "instrument": 0, "velocity": 100, "gate": 0, "delay": 0.25 }] });
    assert_signal(&render(&column, FRAMES).0, late(4500), 0.0, "column 1, a quarter row after the row's half");

    // Two columns of one row start at different frames: the sum of the two shifted references.
    let mut strum = project(1);
    strum["tracks"][0]["noteColumns"] = json!(2);
    strum["patterns"][0]["steps"][0][0]["columns"] = json!([{ "note": 57, "instrument": 0, "velocity": 100, "gate": 0, "delay": 0.5 }]);
    let (left, _) = render(&strum, FRAMES);
    assert_signal(&left, |i| reference[i] + if i < 3000 { 0.0 } else { reference[i - 3000] }, 1e-6, "column 0 on the row, column 1 half a row later");
}

/// 0.2.1: a lane's value on row 0 holds from the first frame of playback. Basic Drive's Mix
/// (100 % by default: the shaped signal) is automated to 0 % on row 0, so from the first frame
/// the output must be the dry signal, 31 frames late (the effect's latency), and not the
/// shaped one gliding out over the effect's parameter smoothing. A step later in the pattern
/// has settled after 20 ms.
#[test]
fn an_insert_lane_on_the_first_row_applies_from_the_first_frame_and_a_step_settles_in_20_ms() {
    if !tracker_engine::effects::catalogue().any(|descriptor| descriptor.info.id().to_bytes() == b"basicdrive") {
        return;
    }
    let (reference, _) = reference();
    let mut driven = project(1);
    driven["audioPlugins"] = json!([effect("track:a", 0, "drive", "stfx:basicdrive")]);
    let (shaped, _) = render(&driven, FRAMES);
    const LATENCY: usize = 31;
    let differs = |signal: &[f32], from: usize, to: usize| (from..to).map(|i| (signal[i] - reference[i - LATENCY]).abs()).fold(0.0f32, f32::max);
    assert!(differs(&shaped, LATENCY, ROW) > 0.01, "the shaped signal is not the dry one: {}", differs(&shaped, LATENCY, ROW));

    // Mix is parameter 4. Row 0: 0 % (dry).
    let mut dry = driven.clone();
    dry["patterns"][0]["automation"] = json!([{ "id": "l", "owner": "track:a", "target": "plugin:effect:0:4", "interpolation": "step", "points": [{ "row": 0, "value": 0.0 }] }]);
    let (left, _) = render(&dry, FRAMES);
    assert!(differs(&left, LATENCY, FRAMES) < 1e-5, "dry from the first frame: {}", differs(&left, LATENCY, FRAMES));
    // The same when playback starts a second time on the same engine (the smoothers have run).
    let engine = engine();
    engine.publish(&parse(&dry)).unwrap();
    for _ in 0..2 {
        engine.play(&st_audio::PlayOptions { from_start: true, ..Default::default() });
        let (again, _) = engine.render_offline(FRAMES, 512);
        assert!(differs(&again, LATENCY + 4_800, FRAMES) < 1e-5, "dry on every start");
        engine.stop();
        engine.render_offline(4_800, 512);
    }

    // Shaped on row 0, dry from row 1: the step has settled 20 ms (960 frames) after it.
    let mut step = driven.clone();
    step["patterns"][0]["automation"] = json!([{ "id": "l", "owner": "track:a", "target": "plugin:effect:0:4", "interpolation": "step", "points": [{ "row": 0, "value": 1.0 }, { "row": 1, "value": 0.0 }] }]);
    let (left, _) = render(&step, FRAMES);
    assert!((LATENCY..ROW).all(|i| (left[i] - shaped[i]).abs() < 1e-6), "shaped until the step");
    let after = ROW + LATENCY + 960;
    let remaining = differs(&left, after, FRAMES) / differs(&shaped, after, FRAMES);
    assert!(remaining < 0.02, "20 ms after the step {:.1} % of it is left", remaining * 100.0);
}

/// The step effects added in 0.2.4 reach the engine from the project by their names.
#[test]
fn the_added_step_effects_are_published_to_the_engine() {
    let energy = |left: &[f32], from: usize, to: usize| left[from..to].iter().map(|sample| (*sample as f64).powi(2)).sum::<f64>();
    let (plain, _) = render(&project(1), FRAMES);
    for (effect, value, quieter) in [("highpass", 18000.0, true), ("lowpass", 30.0, true), ("bandpass", 18000.0, true), ("fade", 1.0, true), ("drive", 1.0, false)] {
        let mut changed = project(1);
        // The note of row 0 plays on; the effect is on the step itself (fade: on the row after it).
        if effect == "fade" {
            changed["patterns"][0]["steps"][0][1] = json!({ "fx1": { "type": effect, "value": value } });
        } else {
            changed["patterns"][0]["steps"][0][0]["fx1"] = json!({ "type": effect, "value": value });
        }
        st_project::validate::validate(&st_project::Project::from_value(changed.clone()).unwrap()).unwrap();
        let (left, _) = render(&changed, FRAMES);
        let (with, without) = (energy(&left, 2 * ROW, 4 * ROW), energy(&plain, 2 * ROW, 4 * ROW));
        assert!(without > 0.0);
        if quieter {
            assert!(with < without * 0.2, "{effect}: {with} against {without}");
        } else {
            assert!(with > without * 1.3, "{effect}: {with} against {without}");
        }
    }
    // Finetune and slide change the pitch: the audio differs from the plain note's.
    for (effect, value) in [("finetune", 50.0), ("slide", 2.0), ("bitDepth", 3.0), ("lfoRate", 5.0), ("portamento", 1.0)] {
        let mut changed = project(1);
        changed["patterns"][0]["steps"][0][0]["fx1"] = json!({ "type": effect, "value": value });
        let (left, _) = render(&changed, FRAMES);
        let differs = left.iter().zip(&plain).any(|(a, b)| (a - b).abs() > 1e-3);
        // (An LFO rate without LFO depth, and a glide without a note before, change nothing.)
        assert_eq!(differs, !matches!(effect, "lfoRate" | "portamento"), "{effect}");
    }
}
