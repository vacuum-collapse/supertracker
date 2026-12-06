//! The service and its session against fake devices: discovery, session start, version mismatch,
//! ping timeout, resync, ordering and sequence numbers, the fast path, event batching, BYE.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use st_polyend::fake::{default_info, FakeDevice, FakeTransport};
use st_polyend::framing::to_hex;
use st_polyend::ids::{bye_reason, msg, PROTO_MAJOR, PROTO_MINOR};
use st_polyend::{Configure, Meters, PolyendOptions, PolyendService, PolyendSettings, TransportState};

type Events = Arc<Mutex<Vec<(String, Value)>>>;

struct Rig {
    service: Arc<PolyendService>,
    transport: FakeTransport,
    events: Events,
    saved: Arc<Mutex<Vec<PolyendSettings>>>,
}

fn rig(transport: FakeTransport, settings: PolyendSettings, tune: impl FnOnce(&mut PolyendOptions)) -> Rig {
    let events: Events = Arc::default();
    let saved: Arc<Mutex<Vec<PolyendSettings>>> = Arc::default();
    let mut options = PolyendOptions::with(
        Arc::new(transport.clone()),
        settings,
        Box::new({
            let saved = saved.clone();
            move |settings| {
                saved.lock().unwrap().push(settings.clone());
                Ok(())
            }
        }),
        Box::new({
            let events = events.clone();
            move |name, payload| events.lock().unwrap().push((name.to_string(), payload))
        }),
    );
    options.log = Box::new(|_| {});
    options.discovery_interval = Duration::from_millis(20);
    options.hello_interval = Duration::from_millis(50);
    options.ping_interval = Duration::from_millis(20);
    options.pong_timeout = Duration::from_millis(300);
    options.probe_timeout = Duration::from_millis(100);
    options.read_tick = Duration::from_millis(2);
    tune(&mut options);
    let service = PolyendService::new(options);
    service.start();
    Rig { service, transport, events, saved }
}

fn enabled() -> PolyendSettings {
    PolyendSettings { enabled: true, port: None, firmware_dir: None }
}

fn wait_for(what: &str, mut condition: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !condition() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(2));
    }
}

impl Rig {
    fn wait_session(&self, session: u32) {
        wait_for(&format!("session {session}"), || self.service.active_session() == Some(session));
    }

    fn events_named(&self, name: &str) -> Vec<Value> {
        self.events.lock().unwrap().iter().filter(|(event, _)| event == name).map(|(_, payload)| payload.clone()).collect()
    }
}

/// One device, identified by discovery.
fn one_device() -> (FakeTransport, FakeDevice) {
    let transport = FakeTransport::new();
    let device = FakeDevice::new();
    transport.add("/dev/cu.usbmodem1", &device, Some(true));
    (transport, device)
}

#[test]
fn nothing_is_opened_while_support_is_off() {
    let (transport, device) = one_device();
    let rig = rig(transport, PolyendSettings::default(), |_| {});
    std::thread::sleep(Duration::from_millis(80));
    assert_eq!((device.opens(), rig.transport.discoveries()), (0, 0));
    let status = rig.service.status_now();
    assert_eq!(json!(status), json!({"enabled": false, "connected": false, "session": 0, "port": null, "error": null, "device": null}));
    assert_eq!(rig.service.connect(serde::de::IgnoredAny).unwrap_err().0, "Polyend Tracker support is off. Turn it on in Settings first.");
    assert_eq!(rig.service.send(vec![vec![msg::LOG]]), Ok(0), "no session: nothing queued");
    assert!(!rig.service.set_transport_state(&TransportState::default()));
    // The status event at start.
    assert_eq!(rig.events_named("polyend.status").len(), 1);
}

#[test]
fn a_session_starts_with_hello_and_reports_the_device() {
    let (transport, device) = one_device();
    let rig = rig(transport, PolyendSettings::default(), |_| {});
    let status = rig.service.configure(Configure { enabled: Some(true), port: None, firmware_dir: None }).unwrap();
    assert!(status.enabled);
    assert_eq!(rig.saved.lock().unwrap().last(), Some(&enabled()));
    rig.wait_session(1);
    let status = rig.service.status_now();
    assert_eq!(
        json!(status),
        json!({"enabled": true, "connected": true, "session": 1, "port": "/dev/cu.usbmodem1", "error": null,
               "device": {"fwVersion": "0.1.0", "buildId": "test", "protoMajor": PROTO_MAJOR, "protoMinor": PROTO_MINOR, "serial": 4242, "caps": 63, "maxPayload": 2048},
               // The fake port has no USB ids (no usbModel); the firmware version names the model.
               "model": "original", "modelName": "Original Tracker"})
    );
    // The first bytes: a lone zero, then HELLO with seq 0.
    let raw = device.raw();
    assert_eq!(raw[0], 0);
    let hello = &device.frames()[0];
    assert_eq!((hello.msg_id, hello.seq), (msg::HELLO, 0));
    assert_eq!(&hello.payload[..2], &[PROTO_MAJOR, PROTO_MINOR]);
    assert_eq!(&hello.payload[2..15], b"\x0cSuperTracker");
    // PINGs follow, answered, and the session stays up.
    assert!(device.wait_until(Duration::from_secs(2), |frames| frames.iter().filter(|frame| frame.msg_id == msg::PING).count() >= 5));
    assert_eq!(rig.service.active_session(), Some(1));
    // Status events: connected with session 1 among them.
    assert!(rig.events_named("polyend.status").iter().any(|status| status["connected"] == true && status["session"] == 1));
}

#[test]
fn an_explicit_port_wins_over_discovery() {
    let transport = FakeTransport::new();
    let discovered = FakeDevice::new();
    let explicit = FakeDevice::new();
    transport.add("/dev/cu.usbmodem1", &discovered, Some(true));
    transport.add("/dev/ttys009", &explicit, None);
    let rig = rig(transport, PolyendSettings { enabled: true, port: Some("/dev/ttys009".into()), firmware_dir: None }, |_| {});
    rig.wait_session(1);
    assert_eq!(rig.service.status_now().port.as_deref(), Some("/dev/ttys009"));
    assert_eq!((explicit.opens(), discovered.opens(), rig.transport.discoveries()), (1, 0, 0));

    // A port that does not exist: the error says so, and it is retried.
    rig.service.configure(Configure { enabled: None, port: Some(Some("/dev/ttys404".into())), firmware_dir: None }).unwrap();
    wait_for("the previous port to close", || !explicit.is_open());
    // `port` is the open port, else the one in Settings.
    wait_for("the new port in the status", || rig.service.status_now().port.as_deref() == Some("/dev/ttys404"));
    assert_eq!(explicit.frames_of(msg::BYE).last().map(|frame| frame.payload.clone()), Some(vec![bye_reason::QUIT]));
    wait_for("the open error", || rig.service.status_now().error.is_some_and(|error| error.contains("/dev/ttys404")));
    wait_for("retries", || rig.transport.opened().iter().filter(|path| *path == "/dev/ttys404").count() >= 2);

    // Back to discovery.
    rig.service.configure(Configure { enabled: None, port: Some(None), firmware_dir: None }).unwrap();
    rig.wait_session(2);
    assert_eq!(rig.service.status_now().port.as_deref(), Some("/dev/cu.usbmodem1"));
}

#[test]
fn unidentified_ports_are_probed_and_the_one_that_answers_is_kept() {
    let transport = FakeTransport::new();
    let silent = FakeDevice::new();
    silent.set_hello_ack(None);
    let tracker = FakeDevice::new();
    transport.add("/dev/cu.usbmodemA", &silent, Some(false));
    transport.add("/dev/cu.usbmodemB", &tracker, Some(false));
    // Not a USB modem port: never touched even if discovery offered it.
    let other = FakeDevice::new();
    transport.add("/dev/cu.Bluetooth-Incoming-Port", &other, Some(false));
    let rig = rig(transport, enabled(), |_| {});
    rig.wait_session(1);
    assert_eq!(rig.service.status_now().port.as_deref(), Some("/dev/cu.usbmodemB"));
    assert!(!silent.is_open(), "the port that did not answer was closed");
    assert!(silent.frames_of(msg::HELLO).len() >= 1 && silent.frames_of(msg::BYE).is_empty());
    assert_eq!(other.opens(), 0);
}

#[test]
fn no_controller_is_an_error_and_discovery_repeats() {
    let rig = rig(FakeTransport::new(), enabled(), |_| {});
    wait_for("the error", || rig.service.status_now().error.is_some());
    assert_eq!(rig.service.status_now().error.unwrap(), "No Polyend Tracker found (USB 16d0:0e9f, 16d0:1119 or 16d0:1118). Connect it and start the controller firmware.");
    wait_for("discovery to repeat", || rig.transport.discoveries() >= 3);
    // Plugged in later: found.
    let device = FakeDevice::new();
    rig.transport.add("/dev/cu.usbmodem7", &device, Some(true));
    rig.wait_session(1);
    assert_eq!(rig.service.status_now().error, None);
}

#[test]
fn another_major_version_gets_no_session() {
    let (transport, device) = one_device();
    device.set_hello_ack(Some(st_polyend::DeviceInfo { proto_major: PROTO_MAJOR + 1, proto_minor: 3, ..default_info() }));
    let rig = rig(transport, enabled(), |_| {});
    wait_for("the mismatch", || rig.service.status_now().error.is_some_and(|error| error.contains("protocol 2.3")));
    let status = rig.service.status_now();
    assert!(!status.connected && status.session == 0);
    assert_eq!(status.device.unwrap().proto_major, PROTO_MAJOR + 1);
    wait_for("the port to close", || !device.is_open());
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(device.opens(), 1, "no retry until asked");
    assert!(device.frames_of(msg::PING).is_empty() && device.frames_of(msg::BYE).is_empty());
    // Fixed firmware, connect again: a session.
    device.set_hello_ack(Some(default_info()));
    rig.service.connect(serde::de::IgnoredAny).unwrap();
    rig.wait_session(1);
}

#[test]
fn no_pong_closes_the_port_and_a_new_session_follows() {
    let (transport, device) = one_device();
    let rig = rig(transport, enabled(), |_| {});
    rig.wait_session(1);
    device.set_pong(false);
    wait_for("the session to end for want of PONG", || rig.service.status_now().error.is_some_and(|error| error.contains("no PONG")));
    assert_eq!(rig.service.active_session(), None);
    device.set_pong(true);
    rig.wait_session(2);
    assert_eq!(device.opens(), 2, "the port was closed and opened again");
}

#[test]
fn resync_and_bad_frames_start_a_new_session_on_the_open_port() {
    let (transport, device) = one_device();
    let rig = rig(transport, enabled(), |_| {});
    rig.wait_session(1);
    device.clear();
    // ERROR SEQUENCE then RESYNC, as the firmware sends them, in one burst.
    let mut burst = st_polyend::framing::encode(msg::ERROR, 40, &[3, 50, 0, 0]);
    burst.extend(st_polyend::framing::encode(msg::RESYNC, 41, &[]));
    device.send_raw(&burst);
    rig.wait_session(2);
    assert!(!device.frames_of(msg::HELLO).is_empty(), "the new session starts with HELLO");
    assert_eq!(device.opens(), 1);
    // ERROR and RESYNC were passed on to the page, in one event (one read).
    wait_for("the frames event", || rig.events_named("polyend.frames").iter().any(|event| event["frames"] == json!(["0603320000", "07"])));

    // A frame that does not decode: the same.
    device.send_raw(&[0x05, 0x01, 0x02, 0x03, 0x04, 0x00]);
    rig.wait_session(3);
    assert_eq!(device.opens(), 1);
}

#[test]
fn sent_frames_arrive_in_order_with_consecutive_sequence_numbers() {
    let (transport, device) = one_device();
    let rig = rig(transport, enabled(), |options| options.ping_interval = Duration::from_millis(5));
    rig.wait_session(1);
    let frames: Vec<Vec<u8>> = (0..300u16).map(|index| vec![16, (index & 0xFF) as u8, (index >> 8) as u8, 0, 1]).collect();
    for chunk in frames.chunks(7) {
        assert_eq!(rig.service.send(chunk.to_vec()), Ok(chunk.len()));
    }
    assert!(device.wait_until(Duration::from_secs(5), |received| received.iter().filter(|frame| frame.msg_id == 16).count() == 300));
    let received = device.frames();
    let ours: Vec<Vec<u8>> = received.iter().filter(|frame| frame.msg_id == 16).map(|frame| frame.message()).collect();
    assert_eq!(ours, frames, "in order, unchanged");
    // From the last HELLO on, every frame's seq is the previous one + 1 (PINGs interleave).
    let start = received.iter().rposition(|frame| frame.msg_id == msg::HELLO).unwrap();
    for (index, frame) in received[start..].iter().enumerate() {
        assert_eq!(frame.seq, index as u8, "frame {index} after HELLO ({})", frame.msg_id);
    }
    assert!(device.receive_errors().is_empty());

    // Limits.
    assert!(rig.service.send(vec![vec![]]).unwrap_err().0.contains("empty"));
    assert!(rig.service.send(vec![vec![16; 2050]]).unwrap_err().0.contains("2049 payload bytes"));
    assert_eq!(rig.service.send(vec![vec![16; 2049]]), Ok(1));
}

#[test]
fn the_devices_max_payload_is_respected() {
    let (transport, device) = one_device();
    device.set_hello_ack(Some(st_polyend::DeviceInfo { max_payload: 64, ..default_info() }));
    let rig = rig(transport, enabled(), |_| {});
    rig.wait_session(1);
    assert_eq!(rig.service.send(vec![vec![16; 65]]), Ok(1));
    assert!(rig.service.send(vec![vec![16; 66]]).unwrap_err().0.contains("at most 64"));
}

/// A port whose writes block until the test lets them through: the writer falls behind.
mod slow {
    use std::sync::{Arc, Condvar, Mutex};
    use std::time::Duration;

    use st_polyend::fake::{FakeDevice, FakeTransport};
    use st_polyend::transport::{Connection, Discovery, PortWriter, Transport};

    #[derive(Clone)]
    pub struct Gate(pub Arc<(Mutex<bool>, Condvar)>);

    impl Gate {
        pub fn set(&self, open: bool) {
            *self.0 .0.lock().unwrap() = open;
            self.0 .1.notify_all();
        }
    }

    pub struct SlowTransport {
        pub inner: FakeTransport,
        pub gate: Gate,
    }

    struct SlowWriter {
        inner: Box<dyn PortWriter>,
        gate: Gate,
    }

    impl PortWriter for SlowWriter {
        fn write(&mut self, bytes: &[u8]) -> Result<(), String> {
            let mut open = self.gate.0 .0.lock().unwrap();
            while !*open {
                open = self.gate.0 .1.wait_timeout(open, Duration::from_millis(50)).unwrap().0;
            }
            drop(open);
            self.inner.write(bytes)
        }
    }

    impl Transport for SlowTransport {
        fn discover(&self) -> Discovery {
            self.inner.discover()
        }
        fn open(&self, path: &str) -> Result<Connection, String> {
            let connection = self.inner.open(path)?;
            Ok(Connection { reader: connection.reader, writer: Box::new(SlowWriter { inner: connection.writer, gate: self.gate.clone() }) })
        }
    }

    pub fn device() -> (SlowTransport, FakeDevice) {
        let (inner, device) = super::one_device();
        (SlowTransport { inner, gate: Gate(Arc::default()) }, device)
    }
}

#[test]
fn the_fast_path_keeps_only_the_newest_transport_and_meters() {
    let (transport, device) = slow::device();
    let gate = transport.gate.clone();
    gate.set(true);
    let events: Events = Arc::default();
    let mut options = PolyendOptions::with(Arc::new(transport), enabled(), Box::new(|_| Ok(())), Box::new({
        let events = events.clone();
        move |name, payload| events.lock().unwrap().push((name.to_string(), payload))
    }));
    options.log = Box::new(|_| {});
    options.ping_interval = Duration::from_secs(60);
    options.pong_timeout = Duration::from_secs(60);
    options.read_tick = Duration::from_millis(2);
    let service = PolyendService::new(options);
    service.start();
    wait_for("the session", || service.active_session() == Some(1));
    // Hold the writer inside a write.
    gate.set(false);
    assert_eq!(service.send(vec![vec![16, 0]]), Ok(1));
    std::thread::sleep(Duration::from_millis(30));
    // While it is blocked: page frames queue up, fast-path messages replace each other.
    for row in 0..50u16 {
        assert!(service.set_transport_state(&TransportState { flags: 1, row, queued_pattern: 0xFFFF, ..TransportState::default() }));
        assert!(service.set_meters(&Meters { master_l: row as u8, master_r: 0, track_start: 0, peaks: vec![row as u8; 4] }));
        assert_eq!(service.send(vec![vec![16, row as u8 + 1]]), Ok(1));
    }
    gate.set(true);
    assert!(device.wait_until(Duration::from_secs(5), |frames| frames.iter().filter(|frame| frame.msg_id == 16).count() == 51 && frames.iter().any(|frame| frame.msg_id == msg::METERS)));
    std::thread::sleep(Duration::from_millis(50));
    let frames = device.frames();
    let transports: Vec<_> = frames.iter().filter(|frame| frame.msg_id == msg::TRANSPORT).collect();
    let meters: Vec<_> = frames.iter().filter(|frame| frame.msg_id == msg::METERS).collect();
    assert_eq!(transports.len(), 1, "one TRANSPORT: the newest");
    assert_eq!(transports[0].payload, TransportState { flags: 1, row: 49, queued_pattern: 0xFFFF, ..TransportState::default() }.message()[1..].to_vec());
    assert_eq!(meters.len(), 1, "one METERS: the newest");
    assert_eq!(meters[0].payload, vec![49, 0, 0, 0, 49, 49, 49, 49]);
    let page: Vec<u8> = frames.iter().filter(|frame| frame.msg_id == 16).map(|frame| frame.payload[0]).collect();
    assert_eq!(page, (0..=50).collect::<Vec<u8>>(), "no page frame was dropped or reordered");
    service.shutdown();
}

#[test]
fn frames_of_one_read_arrive_as_one_event() {
    let (transport, device) = one_device();
    let rig = rig(transport, enabled(), |_| {});
    rig.wait_session(1);
    rig.events.lock().unwrap().clear();
    // Three messages in one burst: one read.
    let mut burst = Vec::new();
    for (seq, message) in [vec![msg::LOG, 1, 2, b'h', b'i'], vec![48, 0xFF, 0xFF, 0, 0, 16], vec![80, 1, 0]].iter().enumerate() {
        burst.extend(st_polyend::framing::encode(message[0], seq as u8 + 100, &message[1..]));
    }
    device.send_raw(&burst);
    wait_for("the frames event", || !rig.events_named("polyend.frames").is_empty());
    let events = rig.events_named("polyend.frames");
    let log = format!("080102{}", to_hex(b"hi"));
    assert_eq!(events, vec![json!({"session": 1, "frames": [log, "30ffff000010", "500100"]})]);
    // PONGs are not passed on.
    std::thread::sleep(Duration::from_millis(60));
    assert_eq!(rig.events_named("polyend.frames").len(), 1);
}

#[test]
fn disconnect_and_shutdown_say_bye() {
    let (transport, device) = one_device();
    let rig = rig(transport, enabled(), |_| {});
    rig.wait_session(1);
    let status = rig.service.disconnect(serde::de::IgnoredAny).unwrap();
    assert!(!status.connected && status.enabled);
    assert!(!device.is_open());
    assert_eq!(device.frames_of(msg::BYE).last().unwrap().payload, vec![bye_reason::QUIT]);
    std::thread::sleep(Duration::from_millis(60));
    assert_eq!(device.opens(), 1, "stays closed after disconnect");

    rig.service.connect(serde::de::IgnoredAny).unwrap();
    rig.wait_session(2);
    let status = rig.service.configure(Configure { enabled: Some(false), port: None, firmware_dir: None }).unwrap();
    assert!(!status.connected && !status.enabled);
    assert_eq!(device.frames_of(msg::BYE).last().unwrap().payload, vec![bye_reason::DISABLED]);
    assert!(!device.is_open());

    rig.service.configure(Configure { enabled: Some(true), port: None, firmware_dir: None }).unwrap();
    rig.wait_session(3);
    device.clear();
    rig.service.shutdown();
    assert!(!device.is_open());
    let frames = device.frames();
    assert_eq!(frames.last().map(|frame| (frame.msg_id, frame.payload.clone())), Some((msg::BYE, vec![bye_reason::QUIT])));
    assert!(rig.service.connect(serde::de::IgnoredAny).is_err());
}

#[test]
fn an_unplugged_device_is_found_again() {
    let (transport, device) = one_device();
    let rig = rig(transport, enabled(), |_| {});
    rig.wait_session(1);
    device.unplug();
    wait_for("the loss", || rig.service.active_session().is_none() && rig.service.status_now().error.is_some());
    device.plug();
    rig.wait_session(2);
}

#[test]
fn configure_takes_null_or_empty_port_as_discovery() {
    let parse = |value: Value| serde_json::from_value::<Configure>(value).unwrap();
    assert_eq!(parse(json!({})), Configure { enabled: None, port: None, firmware_dir: None });
    assert_eq!(parse(json!({"port": null})), Configure { enabled: None, port: Some(None), firmware_dir: None });
    assert_eq!(parse(json!({"port": ""})), Configure { enabled: None, port: Some(None), firmware_dir: None });
    assert_eq!(parse(json!({"enabled": true, "port": "/dev/ttys001"})), Configure { enabled: Some(true), port: Some(Some("/dev/ttys001".into())), firmware_dir: None });
    assert_eq!(parse(json!({"firmwareDir": "/Volumes/Firmware"})), Configure { enabled: None, port: None, firmware_dir: Some(Some("/Volumes/Firmware".into())) });
    assert_eq!(parse(json!({"firmwareDir": ""})), Configure { enabled: None, port: None, firmware_dir: Some(None) });
}

/// The status names the model: by the firmware version's suffix, with the USB ids beside it; when
/// the two disagree the firmware's answer is the model and the status says so; a suffix the host
/// does not know gives no model and a note.
#[test]
fn the_status_names_the_model_of_the_device() {
    use st_polyend::fake::default_info;
    use st_polyend::{DeviceInfo, Model};
    let start = |fw_version: &str, caps: u32, usb: Option<Model>| {
        let transport = FakeTransport::new();
        let device = FakeDevice::new();
        device.set_hello_ack(Some(DeviceInfo { fw_version: fw_version.into(), caps, ..default_info() }));
        transport.add("/dev/cu.usbmodem1", &device, Some(true));
        if let Some(model) = usb {
            transport.set_usb_model("/dev/cu.usbmodem1", model);
        }
        let rig = rig(transport, enabled(), |_| {});
        rig.wait_session(1);
        let status = json!(rig.service.status_now());
        drop(rig);
        status
    };
    let original = start("0.1.8", 0x1F, Some(Model::Original));
    assert_eq!((&original["model"], &original["modelName"], &original["usbModel"], original.get("modelNote")), (&json!("original"), &json!("Original Tracker"), &json!("original"), None));
    let plus = start("0.1.8-plus", 0x1F, Some(Model::Plus));
    assert_eq!((&plus["model"], &plus["modelName"], &plus["usbModel"], plus.get("modelNote")), (&json!("plus"), &json!("Tracker+"), &json!("plus"), None));
    assert_eq!(plus["device"]["fwVersion"], "0.1.8-plus", "the version text is passed on as the device sent it");
    // The Mini: no PADS (1), no LEDS (2).
    let mini = start("0.1.10-mini", 0x1C, Some(Model::Mini));
    assert_eq!((&mini["model"], &mini["modelName"], &mini["usbModel"], &mini["device"]["caps"]), (&json!("mini"), &json!("Tracker Mini"), &json!("mini"), &json!(0x1C)));
    // USB ids of the Tracker+, firmware of the Mini: the firmware decides, the status says so.
    let mixed = start("0.1.8-mini", 0x1C, Some(Model::Plus));
    assert_eq!((&mixed["model"], &mixed["usbModel"]), (&json!("mini"), &json!("plus")));
    assert_eq!(mixed["modelNote"], "The USB ids (16d0:1119) say Tracker+, the firmware version \"0.1.8-mini\" says Tracker Mini. The firmware's answer is used.");
    // A suffix this host does not know: connected, but no model.
    let unknown = start("0.1.8-pro", 0x1F, Some(Model::Plus));
    assert_eq!((unknown["connected"].clone(), unknown.get("model"), unknown.get("modelName"), &unknown["usbModel"]), (json!(true), None, None, &json!("plus")));
    assert!(unknown["modelNote"].as_str().unwrap().contains("cannot tell the model from"), "{unknown}");
}
