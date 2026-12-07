//! A Polyend Tracker running the SuperTracker controller firmware (the Original Tracker, MK66;
//! since firmware 0.1.8 also the Tracker+ and the Tracker Mini, see [`model`]), as a control
//! surface: a USB CDC serial link with COBS frames and CRC-16 (`docs/polyend/PROTOCOL.md`,
//! `docs/polyend/protocol.json`), the session (HELLO, PING, resync), and the service the host
//! registers as the `polyend.*` commands. The controller's logic is in the page
//! (`ui/polyend-*.js`): this crate moves bytes, keeps the session alive and sends the playhead
//! and meters (`TRANSPORT`, `METERS`) straight from the engine.
//!
//! | Module | Contents | Hardware? |
//! |---|---|---|
//! | [`ids`] | message ids, enums and limits, generated from `protocol.json` | no |
//! | [`framing`] | CRC-16/CCITT-FALSE, COBS, frames, the streaming decoder, hex | no |
//! | [`messages`] | the payloads encoded or decoded here (session, `TRANSPORT`, `METERS`) | no |
//! | [`model`] | the three Trackers: USB ids, `fwVersion` suffix, firmware file names | no |
//! | [`transport`] | the port interface and discovery result | (interface) |
//! | [`serial`] | the real port (raw termios) and discovery (I/O Registry, sysfs) | yes |
//! | [`firmware`] | firmware update over the link: file checks, CRC-32, the transfer | no |
//! | [`import`] | importing a project from the Tracker's card: the `TP_*` messages, the item reader, step data, the import | no |
//! | [`card`] | the files on the Tracker's card: listing a folder, copying a file into the cache | no |
//! | [`fake`] | an in-memory device for tests (with the device half of the file transfer) | no |
//! | [`PolyendService`] | settings, commands, events, the session threads | through the interface |
//!
//! # What is verified and what is not
//!
//! Tested without hardware: framing, the session against [`fake`] devices (start, version
//! mismatch, ping timeout, resync, ordering, coalescing, shutdown), the termios setup on a pseudo
//! terminal, the parsing of `ioreg` text, and the model table (USB ids, version suffix, file
//! names). The Original Tracker is used with this crate daily. **Not verified: a Tracker+ or a
//! Tracker Mini was never connected** (their firmware is tested in emulation only), so their USB
//! enumeration, the `ioreg` output for them, the DTR handling of their CDC stack and their
//! firmware update over the link are untested on real hardware.

#![warn(missing_docs)]

pub mod card;
pub mod fake;
pub mod firmware;
pub mod framing;
pub mod ids;
pub mod import;
pub mod messages;
pub mod model;
pub mod serial;
mod service;
pub mod transport;

pub use firmware::{FirmwareAction, FirmwareStarted, FirmwareUpdate};
pub use card::CardTimings;
pub use import::ImportTimings;
pub use messages::{DeviceInfo, Meters, TransportState};
pub use model::Model;
pub use service::{CardPath, Configure, Error, EventCallback, ImportProject, PolyendOptions, PolyendService, PolyendSettings, Queued, SaveSettings, Status};
