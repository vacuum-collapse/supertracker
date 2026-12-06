//! The Polyend Tracker area through the bridge, against `st-polyend`'s in-memory device, with the
//! engine on the null device (for the fast path).

use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use st_host::areas::audio::{AudioOptions, AudioOutput};
use st_host::areas::polyend::{PolyendOptions, PolyendPorts};
use st_host::areas::services::ServiceOptions;
use st_host::testing::{TempDir, TestHost};
use st_host::{install, Host, HostOptions, NoDialogs};
use st_polyend::fake::{FakeDevice, FakeTransport};
use st_polyend::ids::{bye_reason, msg, transport_flags};

struct Fixture {
    host: TestHost,
    services: Host,
    transport: FakeTransport,
    device: FakeDevice,
}

fn start(support: &std::path::Path) -> Fixture {
    start_with(support, true)
}

fn start_with(support: &std::path::Path, audio: bool) -> Fixture {
    let transport = FakeTransport::new();
    let device = FakeDevice::new();
    transport.add("/dev/cu.usbmodem1", &device, Some(true));
    let mut services = None;
    let host = TestHost::start(|bridge| {
        let mut options = HostOptions::new(support.to_path_buf(), Arc::new(NoDialogs));
        options.autosave_every = None;
        options.audio = audio.then_some(AudioOptions { output: AudioOutput::Null });
        options.plugins = None;
        options.services = ServiceOptions { polyend: Some(PolyendOptions { ports: PolyendPorts::Parts { transport: Arc::new(transport.clone()) } }), ..ServiceOptions::none() };
        services = Some(install(bridge, options).expect("install the host"));
    });
    host.request("ready", json!({})).expect("the handshake");
    Fixture { host, services: services.unwrap(), transport, device }
}

fn wait_for(what: &str, mut condition: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !condition() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn status(host: &TestHost) -> Value {
    host.request("polyend.status", json!({})).unwrap()
}

#[test]
fn the_controller_is_off_by_default_and_linked_through_the_bridge_once_enabled() {
    let folder = TempDir::new("polyend");
    let support = folder.path().join("support");
    let fixture = start(&support);
    let host = &fixture.host;
    let ready = host.request("ready", json!({})).unwrap();
    for command in ["polyend.configure", "polyend.connect", "polyend.disconnect", "polyend.status", "polyend.send"] {
        assert!(ready["commands"].as_array().unwrap().contains(&json!(command)), "{command} is implemented");
    }

    // Off by default: nothing is looked for or opened.
    std::thread::sleep(Duration::from_millis(50));
    assert_eq!(status(host), json!({"enabled": false, "connected": false, "session": 0, "port": null, "error": null, "device": null}));
    assert_eq!((fixture.device.opens(), fixture.transport.discoveries()), (0, 0));
    assert_eq!(host.request("polyend.connect", json!({})).unwrap_err(), "Polyend Tracker support is off. Turn it on in Settings first.");
    assert_eq!(host.request("polyend.send", json!({"frames": ["10"]})), Ok(json!({"queued": 0})));

    // Turned on: a session, the setting stored.
    let on = host.request("polyend.configure", json!({"enabled": true})).unwrap();
    assert_eq!(on["enabled"], true);
    wait_for("the session", || status(host)["connected"] == true);
    let connected = status(host);
    assert_eq!((connected["session"].clone(), connected["port"].clone(), connected["device"]["fwVersion"].clone()), (json!(1), json!("/dev/cu.usbmodem1"), json!("0.1.0")), "{connected}");
    assert_eq!(fixture.services.settings.get_raw("polyend"), Some(json!({"enabled": true, "port": null})));
    let event = host.wait_for_event("polyend.status", Duration::from_secs(5)).expect("status changes are events");
    assert!(event.get("session").is_some() && event.get("device").is_some(), "{event}");

    // The fast path: a TRANSPORT right after the session started, from the engine (stopped).
    let transport = fixture.device.wait_for(Duration::from_secs(5), |frame| frame.msg_id == msg::TRANSPORT).expect("a TRANSPORT after the session started");
    assert_eq!(transport.payload.len(), 17);
    assert_eq!(transport.payload[0] & transport_flags::PLAYING, 0, "stopped");
    assert_eq!(&transport.payload[7..9], &[0xFF, 0xFF], "nothing queued");
    let bpm100 = u32::from_le_bytes(transport.payload[9..13].try_into().unwrap());
    assert!(bpm100 > 0, "the engine's tempo: {bpm100}");

    // polyend.send: the frames reach the device in order, framed, with consecutive seq.
    assert_eq!(host.request("polyend.send", json!({"frames": ["1001020304", "1aFF", "07"]})), Ok(json!({"queued": 3})));
    assert!(fixture.device.wait_until(Duration::from_secs(5), |frames| frames.iter().any(|frame| frame.msg_id == 7)));
    let frames = fixture.device.frames();
    let start = frames.iter().position(|frame| frame.msg_id == 16).unwrap();
    assert_eq!(frames[start].payload, vec![1, 2, 3, 4]);
    let ours: Vec<&st_polyend::framing::Frame> = frames[start..].iter().filter(|frame| [16, 26, 7].contains(&frame.msg_id)).collect();
    assert_eq!(ours.iter().map(|frame| frame.message()).collect::<Vec<_>>(), vec![vec![16, 1, 2, 3, 4], vec![26, 0xFF], vec![7]]);
    let hello = frames.iter().rposition(|frame| frame.msg_id == msg::HELLO).unwrap();
    for (index, frame) in frames[hello..].iter().enumerate() {
        assert_eq!(frame.seq, index as u8, "consecutive seq from HELLO on");
    }
    assert!(fixture.device.receive_errors().is_empty());

    // Malformed requests.
    assert!(host.request("polyend.send", json!({"frames": ["1"]})).unwrap_err().contains("not hex"));
    assert!(host.request("polyend.send", json!({"frames": ["zz"]})).unwrap_err().contains("not hex"));
    assert!(host.request("polyend.send", json!({"frames": [""]})).unwrap_err().contains("empty"));
    assert!(host.request("polyend.send", json!({"frames": ["10".repeat(2050)]})).unwrap_err().contains("2049 payload bytes"));
    assert_eq!(host.request("polyend.send", json!({"frames": ["10".repeat(2049)]})), Ok(json!({"queued": 1})));

    // Device messages arrive as polyend.frames, as hex.
    fixture.device.send(&[80, 1, 0]);
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let event = host.wait_for_event("polyend.frames", deadline.saturating_duration_since(Instant::now())).expect("the device's SCREEN as an event");
        if event == json!({"session": 1, "frames": ["500100"]}) {
            break;
        }
    }

    // Disconnect: BYE, port closed; connect: a new session.
    let off = host.request("polyend.disconnect", json!({})).unwrap();
    assert_eq!((off["connected"].clone(), off["enabled"].clone()), (json!(false), json!(true)));
    assert!(!fixture.device.is_open());
    assert_eq!(fixture.device.frames_of(msg::BYE).last().unwrap().payload, vec![bye_reason::QUIT]);
    host.request("polyend.connect", json!({})).unwrap();
    wait_for("session 2", || status(host)["session"] == 2 && status(host)["connected"] == true);

    // Quitting says BYE and closes the port.
    fixture.device.clear();
    fixture.services.services.shutdown();
    assert!(!fixture.device.is_open());
    assert_eq!(fixture.device.frames().last().map(|frame| (frame.msg_id, frame.payload.clone())), Some((msg::BYE, vec![bye_reason::QUIT])));
}

/// Without an audio engine there is no engine status: TRANSPORT carries the project's tempo, not 0.
#[test]
fn without_an_audio_engine_transport_carries_the_projects_tempo() {
    let folder = TempDir::new("polyend-no-audio");
    let fixture = start_with(&folder.path().join("support"), false);
    let host = &fixture.host;
    let project = json!({
        "version": 2, "name": "Tempo", "bpm": 133.5,
        "tracks": [{"name": "Track 01", "routingID": "track-1", "instrument": 0}],
        "instruments": [{"name": "Instrument 01", "type": "sample", "samplePath": ""}],
        "patterns": [{"id": 0, "length": 64, "steps": [[null]]}],
        "sequence": [0], "audioPlugins": [], "routing": {"buses": [], "outputs": {}, "sends": [], "sidechains": []}
    });
    host.request("engine.project", json!({"project": project, "replace": true})).expect("the project is published");
    host.request("polyend.configure", json!({"enabled": true})).unwrap();
    wait_for("the session", || status(host)["connected"] == true);
    let transport = fixture.device.wait_for(Duration::from_secs(5), |frame| frame.msg_id == msg::TRANSPORT).expect("a TRANSPORT after the session started");
    assert_eq!(u32::from_le_bytes(transport.payload[9..13].try_into().unwrap()), 13350, "the project's tempo");
    fixture.services.services.shutdown();
}

/// Firmware update over the link through the bridge: a file stored, then the newest one of a
/// folder flashed; the Tracker restarts and comes back with its new firmware.
#[test]
fn a_firmware_update_runs_through_the_bridge_and_reports_the_new_firmware() {
    let folder = TempDir::new("polyend-firmware");
    let fixture = start_with(&folder.path().join("support"), false);
    let host = &fixture.host;
    let ready = host.request("ready", json!({})).unwrap();
    for command in ["polyend.firmwareUpdate", "polyend.firmwareAbort"] {
        assert!(ready["commands"].as_array().unwrap().contains(&json!(command)), "{command} is implemented");
    }
    let firmware = folder.path().join("Firmware");
    std::fs::create_dir_all(&firmware).unwrap();
    let image = |lines: usize| -> Vec<u8> {
        let mut data = Vec::new();
        for line in 0..lines {
            // A valid record: the checksum makes the bytes of the line add up to zero.
            let address = (line * 16) & 0xFFFF;
            let sum = 0x10 + (address >> 8) + (address & 0xFF) + 0xF8;
            data.extend_from_slice(format!(":10{address:04X}0000112233445566778899AABBCCDDEEFF{:02X}\n", (0x100 - (sum & 0xFF)) & 0xFF).as_bytes());
        }
        data.extend_from_slice(b":00000001FF\n");
        data
    };
    let old = image(100);
    let new = image(150);
    std::fs::write(firmware.join("PolyendTracker_STC_0.1.1.ptf"), &old).unwrap();
    std::fs::write(firmware.join("PolyendTracker_STC_0.1.2.ptf"), &new).unwrap();

    // No session yet: refused, with the reason.
    assert!(host.request("polyend.firmwareUpdate", json!({"path": firmware.join("PolyendTracker_STC_0.1.1.ptf")})).unwrap_err().starts_with("No Polyend Tracker is connected."));
    assert_eq!(host.request("polyend.firmwareAbort", json!({})).unwrap_err(), "No firmware transfer is running.");
    host.request("polyend.configure", json!({"enabled": true})).unwrap();
    wait_for("the session", || status(host)["connected"] == true);
    let wait_firmware = |state: &str| -> Value {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let event = host.wait_for_event("polyend.firmware", deadline.saturating_duration_since(Instant::now())).unwrap_or_else(|| panic!("a polyend.firmware {state} event"));
            assert_ne!(event["state"], "error", "{event}");
            if event["state"] == state {
                return event;
            }
        }
    };

    // Store only.
    let started = host.request("polyend.firmwareUpdate", json!({"path": firmware.join("PolyendTracker_STC_0.1.1.ptf"), "flash": false})).unwrap();
    assert_eq!((started["started"].clone(), started["name"].clone(), started["size"].clone()), (json!(true), json!("PolyendTracker_STC_0.1.1.ptf"), json!(old.len())));
    let sending = wait_firmware("sending");
    assert_eq!((sending["name"].clone(), sending["total"].clone(), sending["flash"].clone()), (json!("PolyendTracker_STC_0.1.1.ptf"), json!(old.len()), json!(false)));
    wait_firmware("stored");
    let done = wait_firmware("done");
    assert_eq!(done["percent"], 100);
    assert_eq!(fixture.device.card().get("PolyendTracker_STC_0.1.1.ptf"), Some(&old));

    // The folder from the setting, flashed: the newest file.
    host.request("polyend.configure", json!({"firmwareDir": firmware})).unwrap();
    assert_eq!(fixture.services.settings.get_raw("polyend"), Some(json!({"enabled": true, "port": null, "firmwareDir": firmware})));
    fixture.device.set_file_behaviour(st_polyend::fake::FileBehaviour {
        new_firmware: Some(st_polyend::DeviceInfo { fw_version: "0.1.2".into(), build_id: "c0ffee".into(), ..st_polyend::fake::default_info() }),
        ..Default::default()
    });
    let started = host.request("polyend.firmwareUpdate", json!({})).unwrap();
    assert_eq!(started["name"], "PolyendTracker_STC_0.1.2.ptf");
    wait_firmware("flashing");
    let done = wait_firmware("done");
    assert_eq!(done["device"], json!({"fwVersion": "0.1.2", "buildId": "c0ffee"}));
    assert_eq!(done["flash"], true);
    let back = status(host);
    assert_eq!((back["connected"].clone(), back["session"].clone(), back["device"]["fwVersion"].clone(), back.get("state").cloned()), (json!(true), json!(2), json!("0.1.2"), None));
    // While it was away the status said "updating", without an error.
    let statuses: Vec<Value> = host.events().into_iter().filter(|(name, _)| name == "polyend.status").map(|(_, payload)| payload).collect();
    assert!(statuses.iter().all(|status| status["error"].is_null()), "{statuses:?}");
    assert_eq!(fixture.device.card().get("PolyendTracker_STC_0.1.2.ptf"), Some(&new));
    // Malformed requests.
    assert!(host.request("polyend.firmwareUpdate", json!({"path": 3})).is_err());
    assert!(host.request("polyend.firmwareUpdate", json!({"file": "x"})).is_err());
    fixture.services.services.shutdown();
}
