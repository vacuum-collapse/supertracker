//! Checks the generated constants of `ids.rs` and the field layouts of `messages.rs` against
//! `docs/polyend/protocol.json`.

use serde_json::Value;

use super::*;

fn protocol() -> Value {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/polyend/protocol.json");
    serde_json::from_str(&std::fs::read_to_string(&path).expect("docs/polyend/protocol.json exists")).expect("protocol.json parses")
}

fn message<'a>(protocol: &'a Value, name: &str) -> &'a Value {
    protocol["messages"].as_array().unwrap().iter().find(|message| message["name"] == name).unwrap_or_else(|| panic!("{name} is in protocol.json"))
}

fn enum_value(protocol: &Value, name: &str, key: &str) -> u64 {
    protocol["enums"][name][key].as_u64().unwrap_or_else(|| panic!("{name}.{key} is in protocol.json"))
}

#[test]
fn matches_protocol_json() {
    let protocol = protocol();
    assert_eq!(protocol["version"]["major"], PROTO_MAJOR as u64);
    assert_eq!(protocol["version"]["minor"], PROTO_MINOR as u64);
    assert_eq!(protocol["limits"]["maxPayload"], MAX_PAYLOAD as u64);
    for (key, value) in [
        ("fileChunk", FILE_CHUNK),
        ("fileWindow", FILE_WINDOW),
        ("fileMaxSize", FILE_MAX_SIZE),
        ("fileName", FILE_NAME),
        ("importChunk", IMPORT_CHUNK),
        ("maxListItemsPerMessage", MAX_LIST_ITEMS_PER_MESSAGE),
    ] {
        assert_eq!(protocol["limits"][key], value as u64, "limits.{key}");
    }
    for (name, id) in [
        ("HELLO", msg::HELLO),
        ("HELLO_ACK", msg::HELLO_ACK),
        ("PING", msg::PING),
        ("PONG", msg::PONG),
        ("BYE", msg::BYE),
        ("ERROR", msg::ERROR),
        ("RESYNC", msg::RESYNC),
        ("LOG", msg::LOG),
        ("TRANSPORT", msg::TRANSPORT),
        ("METERS", msg::METERS),
        ("FILE_BEGIN", msg::FILE_BEGIN),
        ("FILE_DATA", msg::FILE_DATA),
        ("FILE_END", msg::FILE_END),
        ("FILE_ABORT", msg::FILE_ABORT),
        ("FILE_STATUS", msg::FILE_STATUS),
        ("TP_LIST_REQ", msg::TP_LIST_REQ),
        ("TP_LIST", msg::TP_LIST),
        ("TP_OPEN", msg::TP_OPEN),
        ("TP_STATUS", msg::TP_STATUS),
        ("TP_READ", msg::TP_READ),
        ("TP_DATA", msg::TP_DATA),
        ("TP_CLOSE", msg::TP_CLOSE),
        ("CARD_DIR_REQ", msg::CARD_DIR_REQ),
        ("CARD_DIR", msg::CARD_DIR),
        ("CARD_READ", msg::CARD_READ),
        ("CARD_DATA", msg::CARD_DATA),
    ] {
        assert_eq!(message(&protocol, name)["id"], id as u64, "{name}");
        assert_eq!(msg::name(id), Some(name));
    }
    for (key, value) in [
        ("PLAYING", transport_flags::PLAYING),
        ("SONG_MODE", transport_flags::SONG_MODE),
        ("RECORDING", transport_flags::RECORDING),
        ("COUNT_IN", transport_flags::COUNT_IN),
        ("LOOP", transport_flags::LOOP),
        ("AUDIO_RECORDING", transport_flags::AUDIO_RECORDING),
    ] {
        assert_eq!(enum_value(&protocol, "TransportFlags", key), value as u64, "TransportFlags.{key}");
    }
    for (key, value) in [("QUIT", bye_reason::QUIT), ("DISABLED", bye_reason::DISABLED), ("POWER_OFF", bye_reason::POWER_OFF), ("FIRMWARE_UPDATE", bye_reason::FIRMWARE_UPDATE)] {
        assert_eq!(enum_value(&protocol, "ByeReason", key), value as u64, "ByeReason.{key}");
    }
    for (key, value) in [
        ("CRC", error_code::CRC),
        ("FRAMING", error_code::FRAMING),
        ("SEQUENCE", error_code::SEQUENCE),
        ("UNKNOWN_MESSAGE", error_code::UNKNOWN_MESSAGE),
        ("BAD_PAYLOAD", error_code::BAD_PAYLOAD),
        ("VERSION", error_code::VERSION),
        ("OVERFLOW", error_code::OVERFLOW),
    ] {
        assert_eq!(enum_value(&protocol, "ErrorCode", key), value as u64, "ErrorCode.{key}");
    }
    for (key, value) in [
        ("PADS", caps::PADS),
        ("LEDS", caps::LEDS),
        ("JOG", caps::JOG),
        ("DISPLAY", caps::DISPLAY),
        ("SD", caps::SD),
        ("DIN_MIDI", caps::DIN_MIDI),
        ("PROJECT_IMPORT", caps::PROJECT_IMPORT),
        ("CARD_FILES", caps::CARD_FILES),
    ] {
        assert_eq!(enum_value(&protocol, "Caps", key), value as u64, "Caps.{key}");
    }
    assert_eq!(enum_value(&protocol, "FileKind", "FIRMWARE"), file_kind::FIRMWARE as u64);
    for (key, value) in [("STORE", file_action::STORE), ("FLASH", file_action::FLASH)] {
        assert_eq!(enum_value(&protocol, "FileAction", key), value as u64, "FileAction.{key}");
    }
    for (key, value) in [
        ("READY", file_state::READY),
        ("PROGRESS", file_state::PROGRESS),
        ("STORED", file_state::STORED),
        ("FLASHING", file_state::FLASHING),
        ("ERROR", file_state::ERROR),
        ("CANCELLED", file_state::CANCELLED),
    ] {
        assert_eq!(enum_value(&protocol, "FileState", key), value as u64, "FileState.{key}");
    }
    for (key, value) in [
        ("NONE", file_error::NONE),
        ("NO_CARD", file_error::NO_CARD),
        ("BAD_NAME", file_error::BAD_NAME),
        ("WRITE", file_error::WRITE),
        ("CRC", file_error::CRC),
        ("BUSY", file_error::BUSY),
        ("TOO_LARGE", file_error::TOO_LARGE),
        ("SEQUENCE", file_error::SEQUENCE),
        ("NOT_FIRMWARE", file_error::NOT_FIRMWARE),
    ] {
        assert_eq!(enum_value(&protocol, "FileError", key), value as u64, "FileError.{key}");
    }
    for (key, value) in [("WORKSPACE", import_list_flags::WORKSPACE), ("NO_CARD", import_list_flags::NO_CARD)] {
        assert_eq!(enum_value(&protocol, "ImportListFlags", key), value as u64, "ImportListFlags.{key}");
    }
    for (key, value) in [("CLOSED", import_state::CLOSED), ("OPEN", import_state::OPEN), ("ERROR", import_state::ERROR)] {
        assert_eq!(enum_value(&protocol, "ImportState", key), value as u64, "ImportState.{key}");
    }
    for (key, value) in [
        ("NONE", import_error::NONE),
        ("NO_CARD", import_error::NO_CARD),
        ("NOT_FOUND", import_error::NOT_FOUND),
        ("UNREADABLE", import_error::UNREADABLE),
        ("BUSY", import_error::BUSY),
    ] {
        assert_eq!(enum_value(&protocol, "ImportError", key), value as u64, "ImportError.{key}");
    }
    for (key, value) in [("INFO", import_kind::INFO), ("PATTERN", import_kind::PATTERN), ("INSTRUMENT", import_kind::INSTRUMENT), ("SAMPLE", import_kind::SAMPLE)] {
        assert_eq!(enum_value(&protocol, "ImportKind", key), value as u64, "ImportKind.{key}");
    }
    for (key, value) in [
        ("OK", import_read_status::OK),
        ("NOT_OPEN", import_read_status::NOT_OPEN),
        ("NO_SUCH_ITEM", import_read_status::NO_SUCH_ITEM),
        ("READ_ERROR", import_read_status::READ_ERROR),
        ("BAD_OFFSET", import_read_status::BAD_OFFSET),
    ] {
        assert_eq!(enum_value(&protocol, "ImportReadStatus", key), value as u64, "ImportReadStatus.{key}");
    }
    assert_eq!(enum_value(&protocol, "CardEntryFlags", "DIR"), card_entry_flags::DIR as u64);
    for (key, value) in [
        ("OK", card_status::OK),
        ("NO_CARD", card_status::NO_CARD),
        ("NOT_FOUND", card_status::NOT_FOUND),
        ("WRONG_KIND", card_status::WRONG_KIND),
        ("READ_ERROR", card_status::READ_ERROR),
        ("BAD_OFFSET", card_status::BAD_OFFSET),
        ("BUSY", card_status::BUSY),
    ] {
        assert_eq!(enum_value(&protocol, "CardStatus", key), value as u64, "CardStatus.{key}");
    }
    // Every enum the module has, completely: a key added to protocol.json needs the script.
    for (name, count) in [("TransportFlags", 6), ("ByeReason", 4), ("ErrorCode", 7), ("Caps", 8), ("FileKind", 1), ("FileAction", 2), ("FileState", 6), ("FileError", 9), ("ImportListFlags", 2), ("ImportState", 3), ("ImportError", 5), ("ImportKind", 4), ("ImportReadStatus", 5), ("CardEntryFlags", 1), ("CardStatus", 7)] {
        assert_eq!(protocol["enums"][name].as_object().unwrap().len(), count, "{name}: run scripts/polyend-protocol-rs.py");
    }
}

#[test]
fn the_encoded_messages_have_the_layouts_of_protocol_json() {
    let protocol = protocol();
    for (name, fields) in crate::messages::LAYOUTS {
        let expected: Vec<(String, String)> = message(&protocol, name)["fields"]
            .as_array()
            .unwrap()
            .iter()
            .map(|field| (field[0].as_str().unwrap().to_string(), field[1].as_str().unwrap().to_string()))
            .collect();
        let actual: Vec<(String, String)> = fields.iter().map(|(field, kind)| (field.to_string(), kind.to_string())).collect();
        assert_eq!(actual, expected, "{name}");
    }
}
