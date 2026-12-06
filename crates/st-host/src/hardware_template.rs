//! `supertracker --install-hardware-template <descriptors.json> [--make-default] [--support <folder>]`:
//! saves the hardware-editor template (`st_project::hardware_template`); with `--make-default` it
//! also becomes the default for new projects. No window, no audio engine, no plug-in and no MIDI:
//! only the templates folder (and, on request, the default-template preference) is written.
//! Optional support for the example editors in `Examples/hardware-editors`; nothing runs this
//! command by itself. See `docs/HARDWARE_TEMPLATE.md`.

use std::path::Path;

use serde_json::{json, Value};

/// Runs the command, printing a report to standard output. Returns the exit code.
pub fn install(descriptors: &Path, support: Option<&Path>, make_default: bool) -> i32 {
    match run(descriptors, support, make_default) {
        Ok(report) => {
            println!("{}", serde_json::to_string_pretty(&report).unwrap_or_else(|_| report.to_string()));
            0
        }
        Err(message) => {
            eprintln!("Template installation failed: {message}");
            1
        }
    }
}

fn run(descriptors: &Path, support: Option<&Path>, make_default: bool) -> std::result::Result<Value, String> {
    if !descriptors.is_absolute() {
        return Err("Usage: supertracker --install-hardware-template /absolute/descriptors.json [--make-default] [--support /absolute/folder]".to_string());
    }
    let support = match support {
        Some(folder) if folder.is_absolute() => folder.to_path_buf(),
        Some(_) => return Err("--support requires an absolute directory.".to_string()),
        None => crate::support_dir().map_err(|error| error.to_string())?,
    };
    let bytes = std::fs::read(descriptors).map_err(|error| format!("{} could not be read: {error}.", descriptors.display()))?;
    let input: Value = serde_json::from_slice(&bytes).map_err(|error| format!("{} is not valid JSON ({error}).", descriptors.display()))?;
    let session = st_project::session::Session::new(support.clone()).map_err(|error| error.to_string())?;
    let template = st_project::hardware_template::install(&session, &input, make_default).map_err(|error| error.to_string())?;
    Ok(json!({
        "template": { "id": template.id, "name": template.name, "path": template.path.to_string_lossy() },
        "defaultID": session.default_template_id().map_err(|error| error.to_string())?,
        "madeDefault": make_default,
        "support": support.to_string_lossy(),
        "currentProjectChanged": false,
        "hardwareAccessed": false
    }))
}
