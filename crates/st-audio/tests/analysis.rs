//! Probes on the strips of a rendering engine and what the analysis says about them.

mod common;

use common::*;
use serde_json::json;
use st_audio::analysis::{capture_live, report, ReportOptions, Resolution};
use st_audio::PlayOptions;

#[test]
fn probes_capture_strips_after_their_faders_aligned_in_the_engines_time() {
    let mut project = project(2);
    project["tracks"][0]["volume"] = json!(0.5);
    project["tracks"][1]["pan"] = json!(-0.5);
    project["audioPlugins"] = json!([effect("track:a", 0, "lat", "test:latency:200")]);
    let engine = engine();
    engine.publish(&parse(&project)).unwrap();
    assert!(engine.probe_strips(&["track:nobody".into()]).err().unwrap().contains("no channel track:nobody"));
    let mut probes = engine.probe_strips(&["track:a".into(), "track:b".into(), "master".into()]).unwrap();
    engine.play(&PlayOptions { song: false, from_start: true, ..PlayOptions::default() });
    let (mut rendered, mut common) = (Vec::new(), 0);
    for _ in 0..4 {
        rendered.extend(engine.render_offline(12_000, 500).0);
        common = probes.drain();
    }
    assert_eq!(common, 48_000 - 200, "the delayed strip's last 200 frames are not there yet");
    let captures = probes.finish(40_000);
    let [a, b, master] = &captures[..] else { panic!("three captures") };
    assert_eq!((a.left.len(), b.right.len(), master.left.len()), (40_000, 40_000, 40_000));
    assert_eq!((a.arrival, b.arrival, master.arrival, a.dropped + b.dropped + master.dropped), (200, 0, 200, 0));
    assert!(peak(&b.left) > 0.3 && (peak(&b.right) / peak(&b.left) - 0.5).abs() < 1e-4, "after the fader and the pan: {} {}", peak(&b.left), peak(&b.right));
    for frame in 0..40_000 {
        assert!((a.left[frame] - 0.5 * b.left[frame]).abs() < 1e-6, "frame {frame}: the strip with the latent insert lines up with the other");
        assert!((master.left[frame] - a.left[frame] - b.left[frame]).abs() < 1e-5 && (master.right[frame] - a.right[frame] - b.right[frame]).abs() < 1e-5, "frame {frame}: the master is the sum");
        assert_eq!(master.left[frame], rendered[frame + 200], "frame {frame}: the master's probe is what the engine put out");
    }
    // The probes are gone: the same three can be armed again.
    drop(engine.probe_strips(&["track:a".into(), "track:b".into(), "master".into()]).unwrap());

    let folder = std::env::temp_dir().join(format!("st-analysis-{}", std::process::id()));
    std::fs::create_dir_all(&folder).unwrap();
    let options = ReportOptions { resolution: Resolution::Full, labels: vec!["Bass / DI".into(), "Lead".into(), "Master".into()], spectrum_path: Some(folder.join("spectrum.csv")), wav_path: Some(folder.join("take.wav")), ..Default::default() };
    let result = report(&captures, RATE, &options).unwrap();
    assert_eq!((result["sampleRate"].as_f64(), result["frames"].as_u64(), result["fftSize"].as_u64(), result["spectrumResolution"].as_str()), (Some(48_000.0), Some(40_000), Some(32_768), Some("full")));
    let lead = &result["channels"][1];
    // Note 57 plays the 220 Hz tone three semitones down.
    assert!((lead["dominantHz"].as_f64().unwrap() - 185.0).abs() < 0.3 && (lead["peakDb"].as_f64().unwrap() - 20.0 * (peak(&b.left) as f64).log10()).abs() < 0.01 && (lead["balanceDb"].as_f64().unwrap() + 6.02).abs() < 0.05, "{lead}");
    assert!(lead.get("spectrum").is_none(), "a spectrum that is written is not answered too");
    assert_eq!(result["pairs"][0]["correlation"], json!(1.0));
    let csv = std::fs::read_to_string(folder.join("spectrum.csv")).unwrap();
    assert!(csv.starts_with("hz,Bass / DI avg dBFS,Bass / DI hold dBFS,Lead avg dBFS,") && csv.lines().count() == 16_386);
    let paths: Vec<&str> = result["channels"].as_array().unwrap().iter().map(|channel| channel["wavPath"].as_str().unwrap()).collect();
    assert!(paths[0].ends_with("take-Bass___DI.wav") && paths[2].ends_with("take-Master.wav"), "{paths:?}");
    let written = st_audio::samples::read_wav(&std::fs::read(paths[1]).unwrap()).unwrap();
    assert_eq!((written.frames(), written.left[12_345]), (40_000, b.left[12_345]));

    let fine = report(&captures[1..2], RATE, &ReportOptions { resolution: Resolution::Fine, ..Default::default() }).unwrap();
    let spectrum = &fine["channels"][0]["spectrum"];
    assert!(spectrum["hz"].as_array().unwrap().len() > 240 && spectrum["hz"].as_array().unwrap().len() == spectrum["holdDb"].as_array().unwrap().len() && fine.get("spectrumPath").is_none());
    assert!(report(&captures, RATE, &ReportOptions { resolution: Resolution::Full, ..Default::default() }).unwrap_err().contains("spectrumPath"));
    let _ = std::fs::remove_dir_all(&folder);
}

#[test]
fn a_live_capture_of_an_engine_nothing_renders_says_so() {
    let engine = engine();
    engine.publish(&parse(&project(1))).unwrap();
    assert!(capture_live(&engine, &["master".into()], 0.05).unwrap_err().contains("not running"));
    assert!(engine.probe_strips(&["master".into()]).is_ok(), "the probe was released");
}
