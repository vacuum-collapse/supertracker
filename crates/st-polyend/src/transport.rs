//! The byte stream to the controller as the session sees it. The real one is
//! [`crate::serial`] (a USB CDC serial port through termios); [`crate::fake`] has an in-memory
//! one for tests.

use std::time::Duration;

use crate::model::Model;

/// Finds and opens the controller's port.
pub trait Transport: Send + Sync {
    /// Looks for the controller. Never opens anything.
    fn discover(&self) -> Discovery;
    /// Opens a port.
    fn open(&self, path: &str) -> Result<Connection, String>;
}

/// What [`Transport::discover`] found.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Discovery {
    /// Ports identified as the controller by their USB ids (VID 0x16D0; PID 0x0E9F Original
    /// Tracker, 0x1119 Tracker+, 0x1118 Tracker Mini).
    pub identified: Vec<String>,
    /// The model the USB ids of an identified port name, where discovery knows it (a port that is
    /// not listed here has no known USB model).
    pub models: Vec<(String, Model)>,
    /// Ports that may be the controller but could not be identified, because the system offers no
    /// way to read their USB ids. The session probes them: it opens each one, sends `HELLO` and
    /// keeps the one that answers `HELLO_ACK` in time. Only ever USB modem ports
    /// (`/dev/cu.usbmodem*`, `/dev/ttyACM*`).
    pub unidentified: Vec<String>,
}

impl Discovery {
    /// The model the USB ids of `path` name, if discovery knows it.
    pub fn model_of(&self, path: &str) -> Option<Model> {
        self.models.iter().find(|(known, _)| known == path).map(|(_, model)| *model)
    }
}

/// An open port: one end for each of the session's threads. The port closes when both are
/// dropped.
pub struct Connection {
    /// Bytes from the device.
    pub reader: Box<dyn PortReader>,
    /// Bytes to the device.
    pub writer: Box<dyn PortWriter>,
}

/// The reading end.
pub trait PortReader: Send {
    /// Waits up to `timeout` for bytes and puts them into `buffer`: `Ok(0)` when none came. An
    /// error means the port is gone (unplugged, closed).
    fn read(&mut self, buffer: &mut [u8], timeout: Duration) -> Result<usize, String>;
}

/// The writing end.
pub trait PortWriter: Send {
    /// Writes all of `bytes`.
    fn write(&mut self, bytes: &[u8]) -> Result<(), String>;
}
