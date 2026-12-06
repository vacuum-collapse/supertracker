//! The three Trackers the controller firmware builds for, and how the host tells them apart: the
//! USB ids of the port (discovery), the suffix of `HELLO_ACK.fwVersion` (`0.1.8`, `0.1.8-plus`,
//! `0.1.8-mini`) and the prefix of a firmware file's name.
//!
//! | | Original Tracker | Tracker+ | Tracker Mini |
//! |---|---|---|---|
//! | USB | 16D0:0E9F | 16D0:1119 | 16D0:1118 |
//! | `fwVersion` | `x.y.z` | `x.y.z-plus` | `x.y.z-mini` |
//! | Controller image | `PolyendTracker_STC_<v>.ptf` | `TrackerPlus_STC_<v>.ptf` | `TrackerMini_STC_<v>.ptf` |
//! | Any firmware file | `PolyendTrac*.ptf` | `TrackerPlus*.ptf` | `TrackerMini*.ptf` |
//! | Device screen | Shift + Config | Shift + Config | Shift + Menu |
//!
//! The Original Tracker is the one in daily use. The Tracker+ and Tracker Mini firmware is tested
//! in emulation only: neither was ever connected to this host as real hardware.

use serde::Serialize;

/// The USB vendor id of every controller firmware.
pub const USB_VENDOR_ID: u16 = 0x16D0;

/// Which Tracker.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Model {
    /// The Original Polyend Tracker (MK66).
    Original,
    /// The Polyend Tracker+.
    Plus,
    /// The Polyend Tracker Mini.
    Mini,
}

/// One row per model: the single table every lookup below reads.
struct Row {
    model: Model,
    product_id: u16,
    /// What follows `x.y.z` in `HELLO_ACK.fwVersion`.
    suffix: &'static str,
    /// The prefix of every firmware file name the device takes.
    file_prefix: &'static str,
    /// The prefix of the controller firmware's files.
    controller_prefix: &'static str,
    name: &'static str,
    /// "the connected device is ...".
    a: &'static str,
    /// "This image is for ...".
    the: &'static str,
    /// The keys that open the firmware's Device screen.
    device_keys: &'static str,
}

const TABLE: [Row; 3] = [
    Row {
        model: Model::Original,
        product_id: 0x0E9F,
        suffix: "",
        file_prefix: "PolyendTrac",
        controller_prefix: "PolyendTracker_STC_",
        name: "Original Tracker",
        a: "an original Tracker",
        the: "the original Tracker",
        device_keys: "Shift + Config",
    },
    Row {
        model: Model::Plus,
        product_id: 0x1119,
        suffix: "-plus",
        file_prefix: "TrackerPlus",
        controller_prefix: "TrackerPlus_STC_",
        name: "Tracker+",
        a: "a Tracker+",
        the: "the Tracker+",
        device_keys: "Shift + Config",
    },
    Row {
        model: Model::Mini,
        product_id: 0x1118,
        suffix: "-mini",
        file_prefix: "TrackerMini",
        controller_prefix: "TrackerMini_STC_",
        name: "Tracker Mini",
        a: "a Tracker Mini",
        the: "the Tracker Mini",
        device_keys: "Shift + Menu",
    },
];

impl Model {
    /// All models, the Original first.
    pub const ALL: [Model; 3] = [Model::Original, Model::Plus, Model::Mini];

    fn row(self) -> &'static Row {
        TABLE.iter().find(|row| row.model == self).expect("every model has a row")
    }

    /// The model with these USB ids; `None` for any other device (also another product of the
    /// same vendor id, which is shared by many makers).
    pub fn from_usb(vendor: u16, product: u16) -> Option<Model> {
        if vendor != USB_VENDOR_ID {
            return None;
        }
        TABLE.iter().find(|row| row.product_id == product).map(|row| row.model)
    }

    /// The model a `HELLO_ACK.fwVersion` names: `x.y.z` is the Original Tracker, `x.y.z-plus` the
    /// Tracker+, `x.y.z-mini` the Mini. Anything else (no leading `x.y.z`, another suffix) is
    /// `Err` with what follows the version: a device this host does not know.
    pub fn from_fw_version(fw_version: &str) -> Result<Model, String> {
        let text = fw_version.trim();
        let Some((_, rest)) = split_version(text) else { return Err(text.to_string()) };
        TABLE.iter().find(|row| row.suffix == rest).map(|row| row.model).ok_or_else(|| rest.to_string())
    }

    /// The model a firmware file is for, by the prefix of its name; `None`: no Tracker takes it.
    pub fn of_file_name(name: &str) -> Option<Model> {
        TABLE.iter().find(|row| name.starts_with(row.file_prefix)).map(|row| row.model)
    }

    /// Its USB product id (the vendor id is [`USB_VENDOR_ID`]).
    pub fn usb_product_id(self) -> u16 {
        self.row().product_id
    }

    /// What follows `x.y.z` in its `HELLO_ACK.fwVersion` (`""`, `"-plus"`, `"-mini"`).
    pub fn version_suffix(self) -> &'static str {
        self.row().suffix
    }

    /// The prefix of every firmware file name it takes (`PolyendTrac`, `TrackerPlus`,
    /// `TrackerMini`): the stock boot loader's naming.
    pub fn file_prefix(self) -> &'static str {
        self.row().file_prefix
    }

    /// The prefix of its controller firmware files (`PolyendTracker_STC_`, `TrackerPlus_STC_`,
    /// `TrackerMini_STC_`).
    pub fn controller_prefix(self) -> &'static str {
        self.row().controller_prefix
    }

    /// `Original Tracker`, `Tracker+`, `Tracker Mini`.
    pub fn name(self) -> &'static str {
        self.row().name
    }

    /// With an indefinite article: `an original Tracker`, `a Tracker+`, `a Tracker Mini`.
    pub fn a(self) -> &'static str {
        self.row().a
    }

    /// With the definite article: `the original Tracker`, `the Tracker+`, `the Tracker Mini`.
    pub fn the(self) -> &'static str {
        self.row().the
    }

    /// The keys that open the firmware's Device screen: `Shift + Config`; on the Mini, which has
    /// no Config key, `Shift + Menu`.
    pub fn device_keys(self) -> &'static str {
        self.row().device_keys
    }
}

/// The USB ids of all models, for messages: `16d0:0e9f, 16d0:1119 or 16d0:1118`.
pub fn usb_ids_text() -> String {
    let ids: Vec<String> = TABLE.iter().map(|row| format!("{USB_VENDOR_ID:04x}:{:04x}", row.product_id)).collect();
    format!("{} or {}", ids[..ids.len() - 1].join(", "), ids[ids.len() - 1])
}

/// The leading `x.y.z` of a version text and what follows it.
fn split_version(text: &str) -> Option<([u64; 3], &str)> {
    let mut numbers = [0u64; 3];
    let mut rest = text;
    for (index, number) in numbers.iter_mut().enumerate() {
        if index > 0 {
            rest = rest.strip_prefix('.')?;
        }
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        *number = rest.get(..digits).filter(|part| !part.is_empty())?.parse().ok()?;
        rest = &rest[digits..];
    }
    Some((numbers, rest))
}

/// The leading `x.y.z` of a firmware version text as numbers, whatever follows it:
/// `"0.1.8"`, `"0.1.8-plus"` and `"0.1.8-mini"` are all `[0, 1, 8]`. They compare as versions
/// (`[0, 1, 10] > [0, 1, 8]`). `None`: the text does not start with three numbers.
pub fn version_numbers(fw_version: &str) -> Option<[u64; 3]> {
    split_version(fw_version.trim()).map(|(numbers, _)| numbers)
}

/// What the host knows about the connected device's model.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Identity {
    /// The model its firmware names (the one firmware images are chosen by); `None`: a firmware
    /// version this host does not know.
    pub model: Option<Model>,
    /// The model its USB ids name; `None`: the port was set by hand or could not be identified.
    pub usb_model: Option<Model>,
    /// Said in the status when the two disagree or the firmware's model is unknown.
    pub note: Option<String>,
}

impl Identity {
    /// From the `fwVersion` of `HELLO_ACK` and the USB ids discovery saw. The firmware's suffix
    /// decides; a USB id that names another model is only reported.
    pub fn of(fw_version: &str, usb_model: Option<Model>) -> Identity {
        match Model::from_fw_version(fw_version) {
            Ok(model) => {
                let note = usb_model.filter(|usb| *usb != model).map(|usb| {
                    format!(
                        "The USB ids ({USB_VENDOR_ID:04x}:{:04x}) say {}, the firmware version \"{}\" says {}. The firmware's answer is used.",
                        usb.usb_product_id(),
                        usb.name(),
                        fw_version.trim(),
                        model.name()
                    )
                });
                Identity { model: Some(model), usb_model, note }
            }
            Err(_) => Identity { model: None, usb_model, note: Some(unknown_text(fw_version)) },
        }
    }
}

/// Why no firmware is sent to a device whose `fwVersion` this host cannot read.
pub fn unknown_text(fw_version: &str) -> String {
    format!(
        "The connected Tracker reports firmware version \"{}\", which this SuperTracker cannot tell the model from (expected x.y.z, x.y.z-plus or x.y.z-mini), so no firmware is sent to it over USB. Update SuperTracker, or update the Tracker from its SD card.",
        fw_version.trim()
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_three_usb_ids_name_their_models_and_nothing_else_does() {
        assert_eq!(Model::from_usb(0x16D0, 0x0E9F), Some(Model::Original));
        assert_eq!(Model::from_usb(0x16D0, 0x1119), Some(Model::Plus));
        assert_eq!(Model::from_usb(0x16D0, 0x1118), Some(Model::Mini));
        // The vendor id is shared: another product of it is not a Tracker.
        assert_eq!(Model::from_usb(0x16D0, 0x0E9E), None);
        assert_eq!(Model::from_usb(0x16D0, 0x111A), None);
        assert_eq!(Model::from_usb(0x16D0, 0), None);
        // Another vendor with a Tracker's product id.
        assert_eq!(Model::from_usb(0x2341, 0x0E9F), None);
        assert_eq!(Model::from_usb(0x16C0, 0x1119), None);
        assert_eq!(Model::from_usb(0x1118, 0x16D0), None);
        for model in Model::ALL {
            assert_eq!(Model::from_usb(USB_VENDOR_ID, model.usb_product_id()), Some(model));
        }
        assert_eq!(usb_ids_text(), "16d0:0e9f, 16d0:1119 or 16d0:1118");
    }

    #[test]
    fn the_firmware_version_suffix_names_the_model_and_the_prefixes() {
        assert_eq!(Model::from_fw_version("0.1.8"), Ok(Model::Original));
        assert_eq!(Model::from_fw_version("0.1.0"), Ok(Model::Original));
        assert_eq!(Model::from_fw_version("0.1.8-plus"), Ok(Model::Plus));
        assert_eq!(Model::from_fw_version("0.1.8-mini"), Ok(Model::Mini));
        assert_eq!(Model::from_fw_version(" 0.1.10-plus "), Ok(Model::Plus));
        // Unknown: refused rather than guessed.
        assert_eq!(Model::from_fw_version("0.1.8-pro"), Err("-pro".to_string()));
        assert_eq!(Model::from_fw_version("0.1.8-Plus"), Err("-Plus".to_string()));
        assert_eq!(Model::from_fw_version("0.1.8-plus2"), Err("-plus2".to_string()));
        assert_eq!(Model::from_fw_version("0.1.8.1"), Err(".1".to_string()));
        assert_eq!(Model::from_fw_version("0.1"), Err("0.1".to_string()));
        assert_eq!(Model::from_fw_version(""), Err(String::new()));
        assert_eq!(Model::from_fw_version("dev"), Err("dev".to_string()));

        assert_eq!(Model::Original.controller_prefix(), "PolyendTracker_STC_");
        assert_eq!(Model::Plus.controller_prefix(), "TrackerPlus_STC_");
        assert_eq!(Model::Mini.controller_prefix(), "TrackerMini_STC_");
        assert_eq!(Model::Original.file_prefix(), "PolyendTrac");
        assert_eq!(Model::Plus.file_prefix(), "TrackerPlus");
        assert_eq!(Model::Mini.file_prefix(), "TrackerMini");
        for model in Model::ALL {
            assert!(model.controller_prefix().starts_with(model.file_prefix()));
            assert_eq!(Model::of_file_name(&format!("{}0.1.8.ptf", model.controller_prefix())), Some(model));
            assert_eq!(Model::from_fw_version(&format!("0.1.8{}", model.version_suffix())), Ok(model));
        }
        assert_eq!(Model::of_file_name("PolyendTrack_1.8.0.ptf"), Some(Model::Original));
        assert_eq!(Model::of_file_name("TrackerPlus_CE_1.0.0.ptf"), Some(Model::Plus));
        assert_eq!(Model::of_file_name("Tracker_0.1.1.ptf"), None);
        assert_eq!((Model::Original.device_keys(), Model::Plus.device_keys(), Model::Mini.device_keys()), ("Shift + Config", "Shift + Config", "Shift + Menu"));
        assert_eq!(serde_json::json!([Model::Original, Model::Plus, Model::Mini]), serde_json::json!(["original", "plus", "mini"]));
    }

    #[test]
    fn versions_are_the_leading_numbers_and_order_as_numbers() {
        assert_eq!(version_numbers("0.1.8"), Some([0, 1, 8]));
        assert_eq!(version_numbers("0.1.8-plus"), Some([0, 1, 8]));
        assert_eq!(version_numbers("0.1.8-mini"), Some([0, 1, 8]));
        assert_eq!(version_numbers("0.1.10-plus"), Some([0, 1, 10]));
        assert!(version_numbers("0.1.10-plus") > version_numbers("0.1.8"));
        assert!(version_numbers("0.1.10-plus") > version_numbers("0.1.9-mini"));
        assert!(version_numbers("0.1.8-mini") == version_numbers("0.1.8"));
        assert!(version_numbers("0.2.0") > version_numbers("0.1.10-plus"));
        assert!(version_numbers("1.0.0-mini") > version_numbers("0.9.9"));
        assert_eq!(version_numbers("0.1"), None);
        assert_eq!(version_numbers("fake-1.0"), None);
        assert_eq!(version_numbers(""), None);
    }

    #[test]
    fn the_firmware_decides_and_a_disagreeing_usb_id_is_said() {
        assert_eq!(Identity::of("0.1.8", Some(Model::Original)), Identity { model: Some(Model::Original), usb_model: Some(Model::Original), note: None });
        assert_eq!(Identity::of("0.1.8-mini", None), Identity { model: Some(Model::Mini), usb_model: None, note: None });
        let mixed = Identity::of("0.1.8-mini", Some(Model::Plus));
        assert_eq!((mixed.model, mixed.usb_model), (Some(Model::Mini), Some(Model::Plus)));
        assert_eq!(mixed.note.as_deref(), Some("The USB ids (16d0:1119) say Tracker+, the firmware version \"0.1.8-mini\" says Tracker Mini. The firmware's answer is used."));
        let unknown = Identity::of("0.1.8-pro", Some(Model::Plus));
        assert_eq!((unknown.model, unknown.usb_model), (None, Some(Model::Plus)));
        assert!(unknown.note.unwrap().starts_with("The connected Tracker reports firmware version \"0.1.8-pro\", which this SuperTracker cannot tell the model from"));
    }
}
