//! Recording as the interface uses it, on the null device and the null input.

use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use st_host::areas::audio::{AudioOptions, AudioOutput};
use st_host::testing::{TempDir, TestHost};
use st_host::{install, Host, HostOptions, NoDialogs};

struct Fixture {
    folder: TempDir,
    host: TestHost,
    #[allow(dead_code)]
    services: Host,
}

fn start(folder: TempDir) -> Fixture {
    let mut services = None;
    let host = TestHost::start(|bridge| {
        let mut options = HostOptions::new(folder.path().join("support"), Arc::new(NoDialogs));
        options.autosave_every = None;
        options.audio = Some(AudioOptions { output: AudioOutput::Null });
        options.plugins = None;
        services = Some(install(bridge, options).expect("install the host"));
    });
    host.request("ready", json!({})).expect("the handshake");
    Fixture { folder, host, services: services.unwrap() }
}

fn demo() -> Value {
    serde_json::from_str(include_str!("../../st-project/tests/fixtures/demo.json")).unwrap()
}

fn status_where(host: &TestHost, what: &str, wanted: impl Fn(&Value) -> bool) -> Value {
    let deadline = Instant::now() + Duration::from_secs(10);
    while Instant::now() < deadline {
        if let Some(status) = host.events().into_iter().filter(|(name, _)| name == "status").map(|(_, payload)| payload).find(|status| wanted(status)) {
            return status;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    panic!("no status where {what}");
}

#[test]
fn the_master_output_is_recorded_to_a_new_file() {
    let fixture = start(TempDir::new("record-master"));
    let host = &fixture.host;
    host.request("engine.project", json!({ "project": demo() })).unwrap();
    assert_eq!(host.request("audio.stopRecord", json!({})).unwrap(), json!({ "recording": false }));
    let started = host.request("audio.record", json!({ "source": "master", "name": "Jam / take: 1" })).unwrap();
    let path = started["path"].as_str().unwrap().to_string();
    assert_eq!((started["recording"].clone(), started["channels"].clone()), (json!(true), json!(2)));
    assert!(path.starts_with(&*fixture.folder.path().join("support").join("Recordings").to_string_lossy()) && path.contains("Jam  take 1-") && path.ends_with(".wav"), "{path}");
    assert!(host.request("audio.record", json!({ "source": "master" })).unwrap_err().contains("already running"));
    assert!(host.request("audio.configure", json!({ "bufferSize": 256 })).unwrap_err().contains("Finish recording"));
    host.request("transport.play", json!({ "mode": "song", "fromStart": true })).unwrap();
    let status = status_where(host, "the take runs and is heard", |status| status["recording"] == true && status["recordingDuration"].as_f64().unwrap_or(0.0) > 0.6 && status["peakL"].as_f64().unwrap_or(0.0) > 0.01);
    assert_eq!(status["recordingStopping"], false);
    let stopped = host.request("audio.stopRecord", json!({})).unwrap();
    assert_eq!((stopped["recording"].clone(), stopped["path"].clone(), stopped["channels"].clone(), stopped["partial"].clone(), stopped["source"].clone()), (json!(false), json!(path), json!(2), json!(false), json!("master")));
    let file = st_audio::samples::read_wav(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!((file.frames() as u64, file.sample_rate), (stopped["frames"].as_u64().unwrap(), 48_000.0));
    assert!((stopped["duration"].as_f64().unwrap() - file.frames() as f64 / 48_000.0).abs() < 1e-9 && stopped["duration"].as_f64().unwrap() > 0.6);
    let (start, end): (i64, i64) = (stopped["sourceStartFrame"].as_str().unwrap().parse().unwrap(), stopped["sourceEndFrame"].as_str().unwrap().parse().unwrap());
    assert_eq!(end - start, file.frames() as i64, "the file holds exactly the frames between Record and Stop on the output's clock");
    assert!(file.left.iter().fold(0.0f32, |peak, sample| peak.max(sample.abs())) > 0.01, "the song is in the take");
    // The take began before Play: it says where in the file playback began and that it began
    // at the song's first frame (or, when Play was applied before the take's first block, that
    // the take's first frame is the song's first). The file is silent before that frame.
    assert_eq!(stopped["songMode"], json!(true));
    let began = if stopped["songStartFrame"].is_null() {
        assert_eq!(stopped["playbackStart"]["songFrame"], json!("0"));
        stopped["playbackStart"]["fileFrame"].as_u64().expect("where playback began in the take") as usize
    } else {
        assert_eq!((stopped["songStartFrame"].clone(), stopped["playbackStart"].clone()), (json!("0"), Value::Null));
        0
    };
    assert!(began < file.frames());
    assert!(file.left[..began].iter().all(|sample| *sample == 0.0), "nothing sounds before playback began");
    assert!(file.left[began..began + 4_800].iter().any(|sample| sample.abs() > 1e-4), "the song's first notes follow it");
    let events = host.events();
    let recording: Vec<&Value> = events.iter().filter(|(name, _)| name == "audio.recording").map(|(_, payload)| payload).collect();
    assert!(recording.iter().any(|event| event["recording"] == false && event["path"] == json!(path)));
    status_where(host, "the status is back to idle", |status| status["recording"] == false);
    // The page loads the take like any other sample.
    assert_eq!(host.request("sample.load", json!({ "path": path, "instrument": 2 })).unwrap()["frames"], stopped["frames"]);
}

#[test]
fn the_input_is_chosen_metered_and_recorded() {
    let fixture = start(TempDir::new("record-input"));
    let host = &fixture.host;
    let devices = host.request("audio.devices", json!({})).unwrap();
    // On the null output the null input is offered and is the default.
    assert!(devices["inputs"].as_array().unwrap().iter().any(|input| input["uid"] == "null" && input["id"] == 0 && input["inputChannels"] == 2), "{}", devices["inputs"]);
    assert_eq!((devices["inputChannels"].clone(), devices["inputMetering"].clone(), devices["monitoring"].clone(), devices["inputRunning"].clone()), (json!([0, 1]), json!(false), json!(false), json!(false)));
    // The test input (a 440 Hz sine on channel 0), metered.
    let configured = host.request("audio.configure", json!({ "input": "null:tone", "inputChannels": [0], "inputMeter": true, "monitor": true, "monitorVolume": 0.4 })).unwrap();
    assert_eq!((configured["inputUid"].clone(), configured["inputChannels"].clone(), configured["inputMetering"].clone(), configured["monitoring"].clone(), configured["monitorVolume"].as_f64().map(|volume| (volume * 10.0).round())), (json!("null:tone"), json!([0]), json!(true), json!(true), Some(4.0)));
    assert_eq!(configured["inputRunning"], true);
    let status = status_where(host, "the input meter moves", |status| status["inputMetering"] == true && status["inputPeakLeft"].as_f64().unwrap_or(0.0) > 0.2);
    assert!((status["inputPeakLeft"].as_f64().unwrap() - 0.25).abs() < 0.01);

    let path = fixture.folder.path().join("take.wav").to_string_lossy().into_owned();
    let started = host.request("audio.record", json!({ "source": "input", "path": path, "instrument": 3, "owner": "page-7", "monitor": false })).unwrap();
    assert_eq!((started["path"].clone(), started["channels"].clone()), (json!(path), json!(1)), "one chosen channel is a mono take");
    std::thread::sleep(Duration::from_millis(400));
    let stopped = host.request("audio.stopRecord", json!({})).unwrap();
    assert_eq!((stopped["source"].clone(), stopped["instrument"].clone(), stopped["owner"].clone(), stopped["partial"].clone(), stopped["channels"].clone()), (json!("input"), json!(3), json!("page-7"), json!(false), json!(1)));
    // The null devices have no latency of their own. What is left out of the take's start is
    // the block the input waits on its way to the render thread, which records it.
    assert_eq!((stopped["latencyCompensation"]["frames"].clone(), stopped["sampleRate"].clone()), (json!(512), json!(48_000)));
    let (start, end): (i64, i64) = (stopped["sourceStartFrame"].as_str().unwrap().parse().unwrap(), stopped["sourceEndFrame"].as_str().unwrap().parse().unwrap());
    assert_eq!(end - start, stopped["frames"].as_i64().unwrap(), "an input take is on the output's clock too: one frame per frame rendered");
    let file = st_audio::samples::read_wav(&std::fs::read(&path).unwrap()).unwrap();
    assert!(file.frames() > 9_600 && file.frames() < 48_000, "{} frames", file.frames());
    let peak = file.left.iter().fold(0.0f32, |peak, sample| peak.max(sample.abs()));
    let crossings = file.left[..4_800].windows(2).filter(|pair| (pair[0] < 0.0) != (pair[1] < 0.0)).count();
    assert!((peak - 0.25).abs() < 0.01 && (86..=90).contains(&crossings), "440 Hz at a quarter of full scale: peak {peak}, {crossings} crossings");
    // An existing file is never recorded over; an unknown input is refused.
    assert!(host.request("audio.record", json!({ "source": "input", "path": path })).is_err());
    assert!(host.request("audio.configure", json!({ "inputDevice": 987_654 })).unwrap_err().contains("not connected"));
    let off = host.request("audio.configure", json!({ "inputMeter": false, "monitor": false })).unwrap();
    assert_eq!((off["inputRunning"].clone(), off["inputMetering"].clone()), (json!(false), json!(false)));
}

#[test]
fn channels_are_measured_from_the_playing_engine() {
    let fixture = start(TempDir::new("analyze-live"));
    let host = &fixture.host;
    host.request("engine.project", json!({ "project": demo() })).unwrap();
    let targets = host.request("routing.capabilities", json!({})).unwrap()["exportTargets"].clone();
    let track = targets.as_array().unwrap().iter().find(|target| target["owner"].as_str().unwrap().starts_with("track:")).unwrap()["owner"].as_str().unwrap().to_string();
    let analyze = |payload: Value| {
        let id = host.send("audio.analyze", payload);
        host.reply_within(id, Duration::from_secs(60))
    };
    let stopped = analyze(json!({ "seconds": 0.3 })).unwrap();
    assert_eq!((stopped["playing"].clone(), stopped["channels"][0]["channel"].clone(), stopped["channels"][0]["silent"].clone()), (json!(false), json!("master"), json!(true)));
    assert!(stopped["note"].as_str().unwrap().contains("not playing") && stopped["channels"][0]["note"].as_str().unwrap().contains("Nothing sounded"));
    host.request("transport.play", json!({ "mode": "song", "fromStart": true })).unwrap();
    let csv = fixture.folder.path().join("spectrum.csv");
    let wav = fixture.folder.path().join("capture.wav");
    let result = analyze(json!({ "channels": ["master", track], "labels": ["Master", "First"], "seconds": 1.5, "resolution": "fine", "spectrumPath": csv, "wavPath": wav })).unwrap();
    assert_eq!((result["playing"].clone(), result["sampleRate"].clone(), result["frames"].clone(), result["fftSize"].clone()), (json!(true), json!(48_000.0), json!(72_000), json!(32_768)));
    assert!(result.get("note").is_none(), "{}", result["note"]);
    let master = &result["channels"][0];
    assert!(master["silent"] == false && master["rmsDb"].as_f64().unwrap() > -60.0 && master["bands"].as_array().unwrap().len() == 32 && !master["peaks"].as_array().unwrap().is_empty(), "{master}");
    assert_eq!(result["spectrumPath"], json!(csv));
    let text = std::fs::read_to_string(&csv).unwrap();
    assert!(text.starts_with("hz,Master avg dBFS,Master hold dBFS,First avg dBFS,First hold dBFS\n20.000,") && text.lines().count() > 240);
    for (channel, name) in result["channels"].as_array().unwrap().iter().zip(["capture-Master.wav", "capture-First.wav"]) {
        let file = st_audio::samples::read_wav(&std::fs::read(channel["wavPath"].as_str().unwrap()).unwrap()).unwrap();
        assert!(channel["wavPath"].as_str().unwrap().ends_with(name) && file.frames() == 72_000);
    }
    assert!(analyze(json!({ "channels": ["track:nobody"] })).unwrap_err().contains("no channel"));
    assert!(analyze(json!({ "resolution": "full" })).unwrap_err().contains("spectrumPath"));
    assert!(analyze(json!({ "wavPath": "relative.wav" })).unwrap_err().contains("absolute"));
    host.request("transport.stop", json!({})).unwrap();
}

/// A take that begins while the song plays is placed by the song position of its first frame:
/// the file is, sample for sample, what an offline render of the song has from that frame on.
#[test]
fn a_take_begun_during_playback_knows_its_song_position_to_the_sample() {
    let fixture = start(TempDir::new("record-playing"));
    let host = &fixture.host;
    host.request("engine.project", json!({ "project": demo() })).unwrap();
    host.request("transport.play", json!({ "mode": "song", "fromStart": true })).unwrap();
    status_where(host, "the song plays", |status| status["playing"] == true && status["seconds"].as_f64().unwrap_or(0.0) > 0.4);
    let started = host.request("audio.record", json!({ "source": "master", "name": "During" })).unwrap();
    let path = started["path"].as_str().unwrap().to_string();
    status_where(host, "the take runs", |status| status["recordingDuration"].as_f64().unwrap_or(0.0) > 0.5);
    let stopped = host.request("audio.stopRecord", json!({})).unwrap();
    host.request("transport.stop", json!({})).unwrap();
    let song_start: usize = stopped["songStartFrame"].as_str().expect("the song played as the take began").parse().unwrap();
    assert_eq!(stopped["playbackStart"], Value::Null);
    assert!(song_start > 48_000 * 4 / 10, "the take began after 0.4 s of the song: {song_start}");
    let take = st_audio::samples::read_wav(&std::fs::read(&path).unwrap()).unwrap();
    // The same song, rendered offline from its start.
    let reference = fixture.folder.path().join("reference.wav");
    host.request("audio.export", json!({ "path": reference, "mode": "song", "encoding": "pcm24", "sampleRate": 48000, "project": demo() })).unwrap();
    let rendered = st_audio::samples::read_wav(&std::fs::read(&reference).unwrap()).unwrap();
    let frames = 9_600.min(take.frames());
    let error = |lag: usize| (0..frames).map(|index| (take.left[index] - rendered.left[lag + index]).abs()).fold(0.0f32, f32::max);
    assert!(take.left[..frames].iter().any(|sample| sample.abs() > 0.01), "the take holds the song");
    assert!(error(song_start) < 2e-4, "the take is the song from frame {song_start} on (difference {})", error(song_start));
    assert!(error(song_start + 1) > 10.0 * error(song_start).max(1e-6) && error(song_start - 1) > 10.0 * error(song_start).max(1e-6), "and from no neighbouring frame");
}

/// Takes that nothing refers to are removed: only this run's, only from `Recordings`, never one
/// the interface still holds or one that the recovery copy or the project's file names.
#[test]
fn unreferenced_takes_are_removed_and_referenced_ones_are_kept() {
    let fixture = start(TempDir::new("record-clean"));
    let host = &fixture.host;
    host.request("engine.project", json!({ "project": demo() })).unwrap();
    let take = |name: &str| {
        let started = host.request("audio.record", json!({ "source": "master", "name": name })).unwrap();
        status_where(host, "the take runs", |status| status["recordingDuration"].as_f64().unwrap_or(0.0) > 0.05);
        host.request("audio.stopRecord", json!({})).unwrap();
        started["path"].as_str().unwrap().to_string()
    };
    let (undone, held, in_recovery, elsewhere) = (take("Undone"), take("Held"), take("Recovered"), fixture.folder.path().join("elsewhere.wav"));
    // A take recorded to a path of the caller's choosing is not the recorder's to remove.
    host.request("audio.record", json!({ "source": "master", "path": elsewhere })).unwrap();
    host.request("audio.stopRecord", json!({})).unwrap();
    // A file of an earlier run in the same folder.
    let earlier = std::path::Path::new(&undone).with_file_name("Earlier run-00000000.wav");
    std::fs::copy(&undone, &earlier).unwrap();
    // The session's project uses one take as a sample: the recovery copy names it.
    let mut project = demo();
    project["instruments"][0]["samplePath"] = json!(in_recovery);
    host.request("project.autosave", json!({ "project": project })).unwrap();
    // Nothing is removed while a take runs.
    host.request("audio.record", json!({ "source": "master", "name": "Running" })).unwrap();
    assert_eq!(host.request("audio.cleanRecordings", json!({ "keep": [] })).unwrap(), json!({ "removed": [] }));
    let running = host.request("audio.stopRecord", json!({})).unwrap()["path"].as_str().unwrap().to_string();
    let removed = host.request("audio.cleanRecordings", json!({ "keep": [held, running] })).unwrap();
    assert_eq!(removed, json!({ "removed": [undone] }));
    for kept in [&held, &in_recovery, &running] {
        assert!(std::path::Path::new(kept).exists(), "{kept} is kept");
    }
    assert!(!std::path::Path::new(&undone).exists() && earlier.exists() && elsewhere.exists());
    // Once nothing holds them, the takes go; the one the recovery copy names stays, also after
    // the project stops using it (it was part of a written session).
    host.request("project.autosave", json!({ "project": demo() })).unwrap();
    let removed = host.request("audio.cleanRecordings", json!({})).unwrap();
    let mut removed: Vec<String> = removed["removed"].as_array().unwrap().iter().map(|path| path.as_str().unwrap().to_string()).collect();
    removed.sort();
    let mut expected = vec![held.clone(), running.clone()];
    expected.sort();
    assert_eq!(removed, expected);
    assert!(std::path::Path::new(&in_recovery).exists() && earlier.exists() && elsewhere.exists());

    // The newest take is not removed by a cleanup that does not know it yet (it may have been
    // sent before Stop's answer arrived); once the interface has named it, it is like the others.
    let newest = take("Newest");
    assert_eq!(host.request("audio.cleanRecordings", json!({})).unwrap(), json!({ "removed": [] }));
    assert!(std::path::Path::new(&newest).exists());
    assert_eq!(host.request("audio.cleanRecordings", json!({ "keep": [newest] })).unwrap(), json!({ "removed": [] }));
    assert_eq!(host.request("audio.cleanRecordings", json!({})).unwrap(), json!({ "removed": [newest] }));

    // A take that a project saved in this run names stays, also when another project is open
    // later and nothing else refers to it.
    let in_saved_project = take("Saved");
    let mut project = demo();
    project["instruments"][0]["samplePath"] = json!(in_saved_project);
    host.request("engine.project", json!({ "project": project })).unwrap();
    host.request("project.save", json!({ "path": fixture.folder.path().join("Song.supertracker"), "collectSamples": false })).unwrap();
    host.request("project.new", json!({ "blank": true })).unwrap();
    host.request("engine.project", json!({ "project": demo() })).unwrap();
    host.request("project.autosave", json!({ "project": demo() })).unwrap();
    assert_eq!(host.request("audio.cleanRecordings", json!({})).unwrap(), json!({ "removed": [] }));
    assert!(std::path::Path::new(&in_saved_project).exists());
}
