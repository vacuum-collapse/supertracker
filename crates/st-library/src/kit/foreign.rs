//! Kit files in formats other than the application's own `.stkit` package.
//!
//! A format is one [`Format`] entry in [`FORMATS`]: its file extension, how its browsing header
//! is read and how the file is imported as a group project. The kit code asks this table and
//! knows no format by name; a build without entries reads `.stkit` packages only.

use super::GroupHeader;
use crate::api::KitReadResponse;
use crate::error::Result;

/// One foreign kit format.
pub struct Format {
    /// File extension, lower case, without the dot.
    pub extension: &'static str,
    /// The `kitFormat` the commands report.
    pub kit_format: &'static str,
    /// What one such file is called in messages.
    pub label: &'static str,
    /// Reads the browsing header of the file at a path; `None` when it has none that is understood.
    pub header_at: fn(&str) -> Option<GroupHeader>,
    /// Imports the file at a path as `kit.read` returns it.
    pub read: fn(&str) -> Result<KitReadResponse>,
}

/// The foreign formats of this build.
pub const FORMATS: &[Format] = &[
];

/// The format with this (lower-case) extension.
pub fn of_extension(extension: &str) -> Option<&'static Format> {
    FORMATS.iter().find(|format| format.extension == extension)
}

/// The `kitFormat` of a file with this extension.
pub fn kit_format(extension: &str) -> &'static str {
    match of_extension(extension) {
        Some(format) => format.kit_format,
        None => "supertracker-kit",
    }
}

/// "Choose a .stkit kit …", naming every format that can be chosen.
pub(crate) fn choose_message() -> String {
    let mut message = "Choose a .stkit kit".to_string();
    for format in FORMATS {
        let (first, rest) = format.label.split_once(' ').unwrap_or((format.label, "file"));
        message.push_str(&format!(" or {first} .{} {rest}", format.extension));
    }
    message + "."
}

/// What [`super::read`] answers for a file that is not a `.stkit` package.
pub(crate) fn importer_message(extension: &str) -> String {
    match of_extension(extension) {
        Some(format) => format!("{0}s require the {0} importer.", format.label),
        None => choose_message(),
    }
}
