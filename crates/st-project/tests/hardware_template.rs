//! The hardware-editor template: eight tracks, the editors in order with their returns on the
//! same tracks, empty unassigned tracks, plug-in state passed through untouched.

use serde_json::{json, Map, Value};
use st_project::hardware_template::{editor_on_track, install, is_hardware_editor, make, EDITORS, TEMPLATE_ID};
use st_project::session::Session;

fn states() -> Map<String, Value> {
    let mut states = Map::new();
    for editor in EDITORS.iter() {
        states.insert(
            editor.key.to_string(),
            json!({ "component": editor.component, "bundlePath": format!("/Fixtures/{}.vst3", editor.name), "state": format!("opaque-{}", editor.key),
                "track": 12, "owner": "track:old", "instanceID": "old" }),
        );
    }
    states
}

fn build(uid: &str, states: &Map<String, Value>) -> Result<Value, String> {
    let mut next = 0;
    let mut make_id = || {
        next += 1;
        format!("fresh-{next}")
    };
    make(uid, states, &mut make_id).map(|project| project.to_value()).map_err(|error| error.to_string())
}

#[test]
fn eight_tracks_with_the_editors_and_their_returns() {
    let states = states();
    let before = states.clone();
    let project = build("verified-interface", &states).unwrap();
    assert_eq!(states, before, "the descriptors are not changed");
    let (tracks, instruments, plugins) = (project["tracks"].as_array().unwrap(), project["instruments"].as_array().unwrap(), project["audioPlugins"].as_array().unwrap());
    assert_eq!((tracks.len(), instruments.len(), plugins.len()), (8, 3, 3));
    assert_eq!(project["version"], st_project::model::FORMAT_VERSION);
    for (index, editor) in EDITORS.iter().enumerate() {
        let (track, plugin) = (&tracks[index], &plugins[index]);
        assert_eq!((&track["name"], &track["instrument"]), (&json!(editor.name), &json!(index)));
        let input = &track["audioInput"];
        assert_eq!((&input["enabled"], &input["deviceUID"], &input["channels"]), (&json!(true), &json!("verified-interface"), &json!(editor.channels)));
        assert_eq!(plugin["owner"], json!(format!("track:{}", track["routingID"].as_str().unwrap())));
        assert_eq!((&plugin["component"], &plugin["state"]), (&json!(editor.component), &json!(format!("opaque-{}", editor.key))));
        assert_eq!((&plugin["kind"], &plugin["slot"], &plugin["format"]), (&json!("instrument"), &json!(0), &json!("VST3")));
        assert!(plugin.get("track").is_none() && plugin["instanceID"] != "old");
        // The editor gets the notes; the host sends the synth nothing itself.
        assert_eq!(instruments[index]["type"], "plugin");
        assert!(instruments[index].get("plugin").is_none());
        assert_eq!(editor_on_track(&project, track).as_deref(), Some(editor.name));
    }
    for track in &tracks[3..] {
        assert_eq!(track["instrument"], -1);
        assert!(track.get("audioInput").is_none() && editor_on_track(&project, track).is_none());
    }
    let pattern = &project["patterns"][0];
    let steps = pattern["steps"].as_array().unwrap();
    assert!(steps.len() == 8 && steps.iter().all(|rows| rows.as_array().unwrap().len() == 64 && rows.as_array().unwrap().iter().all(Value::is_null)));
    assert_eq!(pattern["automation"], json!([]));
    assert!(is_hardware_editor(EDITORS[0].component) && is_hardware_editor(&EDITORS[2].component.to_lowercase()) && !is_hardware_editor("stfx:eq"));
}

#[test]
fn incomplete_descriptors_are_refused() {
    assert!(build(" ", &states()).unwrap_err().contains("audio interface UID"));
    let mut broken = states();
    broken["xd"].as_object_mut().unwrap().remove("state");
    assert!(build("uid", &broken).unwrap_err().contains("captured plug-in state is required for Minilogue XD Editor"));
    let mut broken = states();
    broken["xd"]["component"] = json!("wrong");
    assert!(build("uid", &broken).unwrap_err().contains("identity does not match"));
    let mut broken = states();
    broken["xd"]["bundlePath"] = json!("relative.vst3");
    assert!(build("uid", &broken).unwrap_err().contains("absolute installed VST3 bundle path"));
    let mut broken = states();
    broken.remove("summit");
    assert!(build("uid", &broken).unwrap_err().contains("Summit Editor"));
}

#[test]
fn summit_parts_get_a_track_each() {
    let mut split = states();
    for (key, state) in [("summitA", "opaque-summitA"), ("summitB", "opaque-summitB")] {
        let mut part = split["summit"].clone();
        part["state"] = json!(state);
        split.insert(key.to_string(), part);
    }
    let project = build("verified-interface", &split).unwrap();
    let (tracks, plugins) = (project["tracks"].as_array().unwrap(), project["audioPlugins"].as_array().unwrap());
    assert_eq!((tracks.len(), project["instruments"].as_array().unwrap().len(), plugins.len()), (8, 4, 4));
    assert_eq!((&tracks[2]["name"], &tracks[3]["name"]), (&json!("Summit A"), &json!("Summit B")));
    assert_eq!((&plugins[2]["state"], &plugins[3]["state"]), (&json!("opaque-summitA"), &json!("opaque-summitB")));
    assert_eq!((&tracks[2]["audioInput"]["channels"], &tracks[3]["audioInput"]["channels"]), (&json!([6, 7]), &json!([0, 1])));
    assert!(tracks[4..].iter().all(|track| track["instrument"] == -1));
}

#[test]
fn installing_saves_the_template_and_makes_it_the_default_only_on_request() {
    let support = std::env::temp_dir().join(format!("st-hardware-template-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&support);
    let session = Session::new(support.clone()).unwrap();
    assert!(install(&session, &json!({ "editorStates": {} }), true).is_err());
    assert_eq!(session.default_template_id().unwrap(), None, "a new support folder has no default template");
    let template = install(&session, &json!({ "inputDeviceUID": "verified-interface", "editorStates": states() }), false).unwrap();
    assert_eq!(template.id, TEMPLATE_ID);
    assert_eq!(session.default_template_id().unwrap(), None, "installing alone leaves the default as it was");
    install(&session, &json!({ "inputDeviceUID": "verified-interface", "editorStates": states() }), true).unwrap();
    assert_eq!(session.default_template_id().unwrap().as_deref(), Some(TEMPLATE_ID));
    let saved = session.template_project(TEMPLATE_ID).unwrap().to_value();
    assert_eq!(saved["audioPlugins"].as_array().unwrap().len(), 3);
    assert!(session.project().is_none(), "the open session is not touched");
    let _ = std::fs::remove_dir_all(&support);
}
