//! The Polyend Tracker (Original, MK66) running the SuperTracker controller firmware, as a control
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
//! | [`transport`] | the port interface and discovery result | (interface) |
//! | [`serial`] | the real port (raw termios) and discovery (I/O Registry, sysfs) | yes |
//! | [`firmware`] | firmware update over the link: file checks, CRC-32, the transfer | no |
//! | [`fake`] | an in-memory device for tests (with the device half of the file transfer) | no |
//! | [`PolyendService`] | settings, commands, events, the session threads | through the interface |
//!
//! # What is verified and what is not
//!
//! Tested without hardware: framing, the session against [`fake`] devices (start, version
//! mismatch, ping timeout, resync, ordering, coalescing, shutdown), the termios setup on a pseudo
//! terminal, and the parsing of `ioreg` text. **Not verified: a real controller was never
//! connected**, so USB enumeration of the firmware, the `ioreg` output for it, DTR handling of its
//! CDC stack and real throughput are untested.

#![warn(missing_docs)]

pub mod fake;
pub mod firmware;
pub mod framing;
pub mod ids;
pub mod messages;
pub mod serial;
mod service;
pub mod transport;

pub use firmware::{FirmwareAction, FirmwareStarted, FirmwareUpdate};
pub use messages::{DeviceInfo, Meters, TransportState};
pub use service::{Configure, Error, EventCallback, PolyendOptions, PolyendService, PolyendSettings, Queued, SaveSettings, Status};
