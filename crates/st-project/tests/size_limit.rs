//! The project file size limit: one policy for what is read and what is written, so Save and the
//! recovery copy never produce a file that Open refuses. Alone in this file (its own process):
//! the tests lower the process-wide limit, one after the other in a single test.

mod common;

use common::{minimal, TempDir};
use st_project::files::{read_project, read_project_revision, set_stored_limit_for_tests, MAX_PROJECT_FILE_BYTES};
use st_project::media::sha256_hex;
use st_project::session::Session;
use std::fs;

#[test]
fn a_save_never_writes_a_file_that_open_refuses() {
    let root = TempDir::new("size-limit");
    let mut small = minimal(None);
    small.name = Some("Small".to_string());
    let mut grown = minimal(None);
    grown.name = Some("Grown by one byte".to_string());

    let mut session = Session::new(root.join("support")).unwrap();
    session.update(small.clone(), true).unwrap();
    let file = root.join("Song.supertracker");
    session.save_as(&file).unwrap();
    let small_bytes = fs::read(&file).unwrap();
    let small_recovery = fs::read(session.recovery_file()).unwrap();
    let small_record = fs::read(session.recovery_record_file()).unwrap();

    // The size the grown project takes on disk, newline included.
    let probe = root.join("Probe.supertracker");
    let mut other = Session::new(root.join("probe-support")).unwrap();
    other.update(grown.clone(), true).unwrap();
    other.save_as(&probe).unwrap();
    let grown_len = fs::metadata(&probe).unwrap().len();
    assert!(grown_len > small_bytes.len() as u64);

    // Exactly at the limit: refused, and nothing on disk changes.
    set_stored_limit_for_tests(grown_len);
    session.update(grown.clone(), true).unwrap();
    let refused = session.save().unwrap_err().to_string();
    assert!(refused.contains("too large to save"), "{refused}");
    assert_eq!(fs::read(&file).unwrap(), small_bytes, "the readable file is kept");
    assert!(session.is_dirty());
    assert!(session.autosave().unwrap_err().to_string().contains("too large to save"));
    assert_eq!(fs::read(session.recovery_file()).unwrap(), small_recovery, "the readable recovery copy is kept");
    assert_eq!(fs::read(session.recovery_record_file()).unwrap(), small_record, "and so is its record");
    assert_eq!(read_project(&file).unwrap().name.as_deref(), Some("Small"));
    // Open refuses a file of exactly that size too (the same policy), read through one handle.
    assert!(read_project(&probe).unwrap_err().to_string().contains("too large"));

    // One byte under the limit: written, and what was written opens, as file and as recovery copy.
    set_stored_limit_for_tests(grown_len + 1);
    session.save().unwrap();
    assert_eq!(fs::metadata(&file).unwrap().len(), grown_len);
    let (opened, digest) = read_project_revision(&file).unwrap();
    assert_eq!(opened.name.as_deref(), Some("Grown by one byte"));
    assert_eq!(digest, sha256_hex(&fs::read(&file).unwrap()));
    let mut relaunched = Session::new(root.join("support")).unwrap();
    assert_eq!(relaunched.restore().unwrap().unwrap().name.as_deref(), Some("Grown by one byte"));

    // A compact file that opens but would pass the limit when written again is refused before
    // the file is replaced.
    let compact = serde_json::to_vec(&serde_json::from_slice::<serde_json::Value>(&fs::read(&file).unwrap()).unwrap()).unwrap();
    fs::write(&file, &compact).unwrap();
    set_stored_limit_for_tests(compact.len() as u64 + 1);
    let mut session = Session::new(root.join("compact-support")).unwrap();
    session.open(&file).unwrap();
    assert!(session.save().unwrap_err().to_string().contains("too large to save"));
    assert_eq!(fs::read(&file).unwrap(), compact);
    assert!(read_project(&file).is_ok());

    set_stored_limit_for_tests(MAX_PROJECT_FILE_BYTES);
}
