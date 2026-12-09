//! The hardware-editor project template: eight tracks, the first three (or four) playing the
//! Minilogue XD, Circuit Mono Station and Summit editor plug-ins, each with the synth's audio
//! return as the track's live input. See `docs/HARDWARE_TEMPLATE.md`.
//!
//! This is optional support for the example editor plug-ins in `Examples/hardware-editors`. The
//! application does not ship those plug-ins and never creates this template by itself: it exists
//! only after someone runs `supertracker --install-hardware-template`. The editor names, class ids
//! and interface channels below describe our setup and serve as an example to adapt.
//!
//! Construction is pure: no plug-in is loaded, no interface opened, no MIDI sent. The plug-in
//! states are supplied by the caller (packaged by `tools/package_hardware_template_states.py`)
//! and already hold the note-forwarding configuration of each editor.
//!
//! The editors make no sound themselves: they send MIDI to the synth. [`editor_on_track`] is how
//! the offline renders (freeze, render selection) recognise such a track.

use crate::error::{Error, Result};
use crate::files;
use crate::media::sha256_hex;
use crate::model::{Project, FORMAT_VERSION};
use crate::session::{Session, Template};
use serde_json::{json, Map, Value};

/// One hardware editor plug-in and the place of its synth's return on the audio interface.
#[derive(Debug)]
pub struct Editor {
    /// The key of its state in the descriptors (`xd`, `circuit`, `summit`, `summitB`).
    pub key: &'static str,
    /// The plug-in's name.
    pub name: &'static str,
    /// The plug-in's component: `vst3:<class id>`.
    pub component: &'static str,
    /// The interface's input channels (0-based) the synth returns on: one for mono, two for stereo.
    pub channels: &'static [i64],
    /// The track's name, where it is not the plug-in's.
    pub title: Option<&'static str>,
    /// The keys its state is looked up by, in order; empty means `key` alone.
    pub states: &'static [&'static str],
}

const SUMMIT: &str = "vst3:ABCDEF019182FAEB5374647453756D65";

/// The editors of the template, in track order.
pub static EDITORS: [Editor; 3] = [
    Editor { key: "xd", name: "Minilogue XD Editor", component: "vst3:ABCDEF019182FAEB537464744D786564", channels: &[4, 5], title: None, states: &[] },
    Editor { key: "circuit", name: "Circuit Mono Station Editor", component: "vst3:ABCDEF019182FAEB53746474436D7365", channels: &[3], title: None, states: &[] },
    Editor { key: "summit", name: "Summit Editor", component: SUMMIT, channels: &[6, 7], title: None, states: &[] },
];

/// With per-part Summit states (keys `summitA` and `summitB`) the Summit gets two tracks. Part A
/// shares the global MIDI channel, so its track plays a Single patch too; Part B adds the second
/// part and the Summit's second output, which returns on interface inputs 1–2.
pub static SUMMIT_PARTS: [Editor; 2] = [
    Editor { key: "summit", name: "Summit Editor", component: SUMMIT, channels: &[6, 7], title: Some("Summit A"), states: &["summitA", "summit"] },
    Editor { key: "summitB", name: "Summit Editor", component: SUMMIT, channels: &[0, 1], title: Some("Summit B"), states: &["summitB"] },
];

/// The template's identity in the templates folder.
pub const TEMPLATE_ID: &str = "hardware-editors";
/// The template's display name.
pub const TEMPLATE_NAME: &str = "Hardware editors";

const TRACKS: usize = 8;
const ROWS: usize = 64;

/// Whether `component` is one of the hardware editors.
pub fn is_hardware_editor(component: &str) -> bool {
    EDITORS.iter().chain(SUMMIT_PARTS.iter()).any(|editor| editor.component.eq_ignore_ascii_case(component))
}

/// The name of the hardware editor among `track`'s plug-ins in `project` (the project JSON), if
/// the track has one. Such a track's sound is made outside the computer.
pub fn editor_on_track(project: &Value, track: &Value) -> Option<String> {
    let owner = format!("track:{}", track["routingID"].as_str().filter(|id| !id.is_empty())?);
    let plugin = project["audioPlugins"]
        .as_array()?
        .iter()
        .find(|plugin| plugin["owner"].as_str() == Some(owner.as_str()) && plugin["component"].as_str().is_some_and(is_hardware_editor))?;
    Some(plugin["name"].as_str().filter(|name| !name.is_empty()).unwrap_or("a hardware editor").to_string())
}

/// The editors for these states, in track order: the Summit as one track, or as Part A and
/// Part B when a `summitB` state is there.
pub fn layout(editor_states: &Map<String, Value>) -> Vec<&'static Editor> {
    if editor_states.contains_key("summitB") {
        EDITORS.iter().take(2).chain(SUMMIT_PARTS.iter()).collect()
    } else {
        EDITORS.iter().collect()
    }
}

/// The template's project. `editor_states` has the keys `xd`, `circuit` and `summit` (optionally
/// `summitA` and `summitB`); each value is a plug-in descriptor with `component`, an absolute
/// `bundlePath` and the saved `state`. `make_id` gives a new identifier at every call (routing
/// ids and plug-in instances).
pub fn make(input_device_uid: &str, editor_states: &Map<String, Value>, make_id: &mut dyn FnMut() -> String) -> Result<Project> {
    if input_device_uid.trim().is_empty() {
        return Err(Error::invalid("A verified audio interface UID is required for the hardware template."));
    }
    let editors = layout(editor_states);
    let (mut tracks, mut instruments, mut plugins) = (Vec::new(), Vec::new(), Vec::new());
    for index in 0..TRACKS {
        let routing_id = make_id();
        let editor: Option<&'static Editor> = editors.get(index).copied();
        let name = match editor {
            Some(editor) => editor.title.unwrap_or(editor.name).to_string(),
            None => format!("Track {:02}", index + 1),
        };
        // A track without an editor plays no instrument.
        let instrument: i64 = if editor.is_some() { index as i64 } else { -1 };
        let mut track = json!({
            "id": index, "routingID": routing_id, "name": name, "instrument": instrument,
            "volume": 0.8, "pan": 0.0, "mute": false, "solo": false, "delaySend": 0.0, "reverbSend": 0.0
        });
        if let Some(editor) = editor {
            let title = editor.title.unwrap_or(editor.name);
            let keys: &[&str] = if editor.states.is_empty() { std::slice::from_ref(&editor.key) } else { editor.states };
            let Some(source) = keys.iter().find_map(|key| editor_states.get(*key)).and_then(Value::as_object) else {
                return Err(Error::invalid(format!("A captured plug-in state is required for {title}.")));
            };
            if source.get("state").and_then(Value::as_str).unwrap_or("").is_empty() {
                return Err(Error::invalid(format!("A captured plug-in state is required for {title}.")));
            }
            if !source.get("component").and_then(Value::as_str).is_some_and(|component| component.eq_ignore_ascii_case(editor.component)) {
                return Err(Error::invalid(format!("The captured plug-in identity does not match {}.", editor.name)));
            }
            let path = source.get("bundlePath").and_then(Value::as_str).unwrap_or("");
            if !crate::media::is_absolute(path) || !path.to_lowercase().ends_with(".vst3") {
                return Err(Error::invalid(format!("An absolute installed VST3 bundle path is required for {}.", editor.name)));
            }
            // The descriptor as the host writes it for a track's instrument plug-in.
            let mut descriptor = source.clone();
            descriptor.remove("track");
            descriptor.insert("owner".to_string(), json!(format!("track:{routing_id}")));
            descriptor.insert("kind".to_string(), json!("instrument"));
            descriptor.insert("slot".to_string(), json!(0));
            descriptor.insert("instanceID".to_string(), json!(make_id()));
            descriptor.insert("component".to_string(), json!(editor.component));
            descriptor.insert("format".to_string(), json!("VST3"));
            descriptor.insert("name".to_string(), json!(editor.name));
            // The editors keep a base patch apart from automation (`plugin.captureBasePatch`); whether a
            // patch is there to capture is read from the live editor when the button is used.
            descriptor.insert("basePatch".to_string(), json!({ "version": 1, "supported": true, "captureReady": false, "manualEdits": false }));
            plugins.push(Value::Object(descriptor));
            // MIDI goes to the editor only: the instrument is a plug-in instrument, not an
            // external MIDI instrument, so the host sends the synth nothing itself.
            instruments.push(json!({
                "id": index, "name": title, "type": "plugin", "samplePath": "", "rootNote": 60,
                "volume": 1.0, "pan": 0.0, "tune": 0, "attack": 0.0, "decay": 0.0, "sustain": 1.0, "release": 0.01
            }));
            track["audioInput"] = json!({ "enabled": true, "deviceUID": input_device_uid, "channels": editor.channels, "gain": 1.0 });
        }
        tracks.push(track);
    }
    let name = if editors.len() > EDITORS.len() { "Hardware Editors · XD Circuit Summit A+B" } else { "Hardware Editors · XD Circuit Summit" };
    let steps = vec![vec![Value::Null; ROWS]; TRACKS];
    let project = Project::from_value(json!({
        "version": FORMAT_VERSION, "name": name, "bpm": 120.0, "linesPerBeat": 4,
        "timeSignature": { "numerator": 4, "denominator": 4 }, "masterVolume": 0.8, "metronome": false,
        "tracks": tracks, "instruments": instruments, "audioPlugins": plugins, "audioClips": [],
        "patterns": [{ "id": 0, "name": "Pattern 01", "length": ROWS, "steps": steps, "automation": [] }],
        "activePattern": 0, "sequence": [0],
        // Without buses the tracks play into Master.
        "routing": { "buses": [], "outputs": {}, "sends": [], "sidechains": [] }
    }))?;
    project.validate()?;
    Ok(project)
}

/// Saves the template made from `descriptors` (`{inputDeviceUID, editorStates}`) in `session`'s
/// support folder. With `make_default` it also becomes the default for new projects; otherwise the
/// default is left as it is. The open project and the recovery copy are not touched.
pub fn install(session: &Session, descriptors: &Value, make_default: bool) -> Result<Template> {
    let (Some(uid), Some(states)) = (descriptors["inputDeviceUID"].as_str(), descriptors["editorStates"].as_object()) else {
        return Err(Error::invalid("Descriptors must contain inputDeviceUID and editorStates keyed xd, circuit, summit."));
    };
    let mut fresh_id = || sha256_hex(files::unique_token().as_bytes())[..32].to_string();
    let project = make(uid, states, &mut fresh_id)?;
    let template = session.save_template(&project, TEMPLATE_NAME, Some(TEMPLATE_ID))?;
    if make_default {
        session.set_default_template(Some(TEMPLATE_ID))?;
    }
    Ok(template)
}
