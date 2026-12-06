//! The installed hardware editor plug-ins (Minilogue XD, Circuit Mono Station, Summit) in the
//! container: their packaged states load, they speak the base-patch protocol, and what they save
//! is what they were given. Opt-in, because it needs the editors and must not reach the synths:
//!
//! ```text
//! ST_HARDWARE_EDITOR_DISABLE_MIDI=1 ST_HARDWARE_EDITOR_DESCRIPTORS=/absolute/descriptors.json \
//!     cargo test -p stpc-container --test hardware_editors -- --nocapture
//! ```
//!
//! The descriptors are those of `supertracker --install-hardware-template`. The editors open no
//! MIDI device with `ST_HARDWARE_EDITOR_DISABLE_MIDI=1`, which the test insists on. Without the
//! descriptors variable the test does nothing.

mod common;

use common::*;

const BASE64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

fn base64_decode(text: &str) -> Vec<u8> {
    let (mut out, mut word, mut bits) = (Vec::new(), 0u32, 0);
    for byte in text.bytes().filter(|byte| *byte != b'=') {
        let value = BASE64.iter().position(|candidate| *candidate == byte).expect("base64") as u32;
        word = word << 6 | value;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((word >> bits) as u8);
        }
    }
    out
}

/// The text of `"key": "value"` in a flat JSON object (the descriptors hold no escapes but `\/`).
fn field<'a>(object: &'a str, key: &str) -> &'a str {
    let start = object.find(&format!("\"{key}\"")).unwrap_or_else(|| panic!("no {key}")) + key.len() + 2;
    let open = start + object[start..].find('"').unwrap() + 1;
    &object[open..open + object[open..].find('"').unwrap()]
}

#[test]
fn installed_editors_load_their_state_and_keep_a_base_patch() {
    let Some(descriptors) = std::env::var_os("ST_HARDWARE_EDITOR_DESCRIPTORS") else { return };
    assert_eq!(std::env::var("ST_HARDWARE_EDITOR_DISABLE_MIDI").as_deref(), Ok("1"), "set ST_HARDWARE_EDITOR_DISABLE_MIDI=1: this test must not reach the synths");
    let text = std::fs::read_to_string(descriptors).unwrap();
    let states = &text[text.find("\"editorStates\"").unwrap()..];
    let env = TestEnv::new(GroupingPolicy::Shared);
    for key in ["xd", "circuit", "summit", "summitA", "summitB"] {
        let Some(at) = states.find(&format!("\"{key}\":")) else { continue };
        let object = &states[at..at + states[at..].find('}').unwrap()];
        let (component, bundle, saved) = (field(object, "component"), field(object, "bundlePath"), base64_decode(field(object, "state")));
        let config = InstanceConfig {
            plugin_id: component.trim_start_matches("vst3:").to_string(),
            name: field(object, "name").to_string(),
            options: bundle.to_string(),
            deadline: Some(LONG),
            ..InstanceConfig::instrument("vst3", "")
        };
        let editor = active(env.sup(), config);
        editor.set_state(&saved).unwrap_or_else(|error| panic!("{key}: the saved state was refused: {error}"));
        let flags = editor.base_patch().unwrap();
        assert!(flags & BASE_PATCH_STATE_IS_BASELINE != 0, "{key}: the editor does not keep a base patch (flags {flags})");
        let again = editor.state().unwrap();
        println!("{key}: base patch flags {flags}, {} parameters, state {} bytes in, {} out, {}", editor.parameters().unwrap().len(), saved.len(), again.len(), if again == saved { "identical" } else { "different" });
        // A deliberate edit changes the saved base patch; putting the value back restores it.
        // The Summit's Part B editor holds Part B only: its Part A controls are not in its patch.
        let part = if key == "summitB" { "B " } else { "" };
        if let Some(parameter) = editor.parameters().unwrap().into_iter().find(|parameter| parameter.flags & (PARAM_READ_ONLY | PARAM_HIDDEN) == 0 && parameter.name.starts_with(part)) {
            let before = editor.parameter(parameter.id).unwrap().unwrap_or(parameter.default);
            let other = if (before - parameter.min).abs() > (parameter.max - parameter.min) / 4.0 { parameter.min } else { parameter.max };
            editor.set_parameter(parameter.id, other).unwrap();
            let edited = editor.state().unwrap();
            editor.set_parameter(parameter.id, before).unwrap();
            let restored = editor.state().unwrap();
            println!("{key}: editing \"{}\" {} the saved state; restoring it gives {}", parameter.name, if edited != again { "changes" } else { "does not change" }, if restored == again { "the same state again" } else { "another state" });
            // An editor that has not received a patch yet (a fresh state) has no base field to edit.
            let captured = BASE_PATCH_MANUAL_EDITS | BASE_PATCH_CAPTURE_READY;
            if flags & captured == captured {
                assert!(edited != again, "{key}: a manual edit did not reach the base patch");
                assert!(restored == again, "{key}: the base patch did not return with the value");
                // Capturing the unchanged live patch leaves the base patch as it is.
                assert_eq!(editor.capture_base_patch().unwrap() & BASE_PATCH_STATE_IS_BASELINE, BASE_PATCH_STATE_IS_BASELINE);
                println!("{key}: capture {} the saved state", if editor.state().unwrap() == again { "keeps" } else { "changes" });
            } else {
                assert!(editor.capture_base_patch().is_err(), "{key}: a capture without a patch must be refused");
            }
        }
    }
    env.finish();
}
