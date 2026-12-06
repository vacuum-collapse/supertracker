//! The byte stream to the controller as the session sees it. The real one is
//! [`crate::serial`] (a USB CDC serial port through termios); [`crate::fake`] has an in-memory
//! one for tests.

use std::time::Duration;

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
    /// Ports identified as the controller (USB VID 0x16D0, PID 0x0E9F).
    pub identified: Vec<String>,
    /// Ports that may be the controller but could not be identified, because the system offers no
    /// way to read their USB ids. The session probes them: it opens each one, sends `HELLO` and
    /// keeps the one that answers `HELLO_ACK` in time. Only ever USB modem ports
    /// (`/dev/cu.usbmodem*`, `/dev/ttyACM*`).
    pub unidentified: Vec<String>,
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
