//! The real port: a USB CDC-ACM serial device opened with raw termios (macOS and Linux) or as a
//! COM port through the Win32 communications API (Windows, `serial_windows.rs`), and the discovery
//! of the controller among the system's serial ports.
//!
//! Discovery never opens a port. It identifies the controller by its USB ids (VID 0x16D0; PID
//! 0x0E9F Original Tracker, 0x1119 Tracker+, 0x1118 Tracker Mini: the table is
//! [`crate::model`]): on macOS from the I/O Registry as `ioreg` prints it, on Linux from
//! `/sys/class/tty/ttyACM*/device/../idVendor`, on Windows from the device instance ids of the
//! Ports class through SetupAPI. Only when the system offers no way to read the
//! ids (no `ioreg`, no sysfs) are the USB modem ports returned as unidentified, for the session
//! to probe with `HELLO`. A port that is not a USB modem port is never returned.

#[cfg(target_os = "linux")]
use std::path::Path;
#[cfg(unix)]
use std::sync::Arc;
use std::time::Duration;
#[cfg(unix)]
use std::time::Instant;

use crate::model::Model;
#[cfg(unix)]
use crate::transport::{PortReader, PortWriter};
use crate::transport::{Connection, Discovery, Transport};

pub use crate::model::USB_VENDOR_ID;
/// The controller firmware's USB product id on the Original Tracker (the Tracker+ and the Mini
/// have their own: [`Model::usb_product_id`]).
pub const USB_PRODUCT_ID: u16 = 0x0E9F;

/// The system's serial ports.
#[derive(Debug, Clone, Copy, Default)]
pub struct SerialTransport;

impl Transport for SerialTransport {
    fn discover(&self) -> Discovery {
        discover_system()
    }

    fn open(&self, path: &str) -> Result<Connection, String> {
        open_port(path)
    }
}

/// Whether discovery may return this port: a USB modem port of the system (on Windows a COM port,
/// which discovery only returns for a device with the controller's USB ids).
pub fn is_usb_modem(path: &str) -> bool {
    #[cfg(windows)]
    if windows::is_com_port(path) {
        return true;
    }
    path.starts_with("/dev/cu.usbmodem") || path.starts_with("/dev/ttyACM")
}

#[cfg(windows)]
#[path = "serial_windows.rs"]
mod windows;
#[cfg(windows)]
pub use windows::usb_ids_of_instance;

#[cfg(windows)]
fn discover_system() -> Discovery {
    windows::discover_system()
}

#[cfg(target_os = "macos")]
fn discover_system() -> Discovery {
    let output = std::process::Command::new("/usr/sbin/ioreg").args(["-r", "-c", "IOUSBHostDevice", "-l", "-w0"]).stderr(std::process::Stdio::null()).output();
    match output {
        Ok(output) if output.status.success() => {
            let text = String::from_utf8_lossy(&output.stdout);
            let models = parse_ioreg_models(&text);
            Discovery { identified: models.iter().map(|(path, _)| path.clone()).collect(), models, unidentified: Vec::new() }
        }
        // No registry to read: probe the USB modem ports.
        _ => Discovery { unidentified: list_dev("cu.usbmodem"), ..Discovery::default() },
    }
}

#[cfg(target_os = "linux")]
fn discover_system() -> Discovery {
    let class = Path::new("/sys/class/tty");
    if !class.is_dir() {
        return Discovery { unidentified: list_dev("ttyACM"), ..Discovery::default() };
    }
    let mut models = Vec::new();
    let mut entries: Vec<String> = std::fs::read_dir(class).into_iter().flatten().flatten().map(|entry| entry.file_name().to_string_lossy().into_owned()).filter(|name| name.starts_with("ttyACM")).collect();
    entries.sort();
    for name in entries {
        // device -> the USB interface; its parent is the USB device with the ids.
        let device = class.join(&name).join("device");
        let read = |file: &str| std::fs::read_to_string(device.join("..").join(file)).ok().and_then(|text| u16::from_str_radix(text.trim(), 16).ok());
        if let Some(model) = read("idVendor").zip(read("idProduct")).and_then(|(vendor, product)| Model::from_usb(vendor, product)) {
            models.push((format!("/dev/{name}"), model));
        }
    }
    Discovery { identified: models.iter().map(|(path, _)| path.clone()).collect(), models, unidentified: Vec::new() }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn discover_system() -> Discovery {
    Discovery::default()
}

/// The `/dev` entries whose names start with `prefix`, sorted.
#[allow(dead_code)]
fn list_dev(prefix: &str) -> Vec<String> {
    let mut paths: Vec<String> = std::fs::read_dir("/dev")
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| name.starts_with(prefix))
        .map(|name| format!("/dev/{name}"))
        .filter(|path| is_usb_modem(path))
        .collect();
    paths.sort();
    paths
}

/// The callout devices (`IOCalloutDevice`) under USB devices with these ids, from the text of
/// `ioreg -r -c IOUSBHostDevice -l -w0`. Each serial port is matched against its nearest
/// enclosing `IOUSBHostDevice` (hubs list their children's devices inside their own tree).
pub fn parse_ioreg(text: &str, vendor: u16, product: u16) -> Vec<String> {
    parse_ioreg_with(text, |found_vendor, found_product| (found_vendor == vendor as u32 && found_product == product as u32).then_some(())).into_iter().map(|(path, ())| path).collect()
}

/// The callout devices under the controller firmware's USB devices, each with the model its USB
/// ids name ([`Model::from_usb`]: Original Tracker, Tracker+, Tracker Mini), from the same text.
pub fn parse_ioreg_models(text: &str) -> Vec<(String, Model)> {
    parse_ioreg_with(text, |vendor, product| Model::from_usb(u16::try_from(vendor).ok()?, u16::try_from(product).ok()?))
}

/// The callout devices whose nearest enclosing `IOUSBHostDevice` has ids `accept` takes, with
/// what it returned.
fn parse_ioreg_with<T>(text: &str, accept: impl Fn(u32, u32) -> Option<T>) -> Vec<(String, T)> {
    struct Node {
        column: usize,
        usb_device: bool,
        vendor: Option<u32>,
        product: Option<u32>,
    }
    let mut stack: Vec<Node> = Vec::new();
    let mut found: Vec<(String, T)> = Vec::new();
    for line in text.lines() {
        if let Some(column) = line.find("+-o ") {
            while stack.last().is_some_and(|node| node.column >= column) {
                stack.pop();
            }
            stack.push(Node { column, usb_device: line.contains("<class IOUSBHostDevice,"), vendor: None, product: None });
            continue;
        }
        let Some((key, value)) = property(line) else { continue };
        let Some(node) = stack.last_mut() else { continue };
        match key {
            "idVendor" => node.vendor = value.parse().ok(),
            "idProduct" => node.product = value.parse().ok(),
            "IOCalloutDevice" => {
                let path = value.trim_matches('"').to_string();
                let device = stack.iter().rev().find(|node| node.usb_device);
                let accepted = device.and_then(|device| accept(device.vendor?, device.product?));
                if let Some(accepted) = accepted {
                    if is_usb_modem(&path) && !found.iter().any(|(known, _)| *known == path) {
                        found.push((path, accepted));
                    }
                }
            }
            _ => {}
        }
    }
    found
}

/// `"key" = value` of an ioreg property line.
fn property(line: &str) -> Option<(&str, &str)> {
    let start = line.find('"')?;
    let rest = &line[start + 1..];
    let end = rest.find('"')?;
    let key = &rest[..end];
    let value = rest[end + 1..].trim_start().strip_prefix('=')?.trim();
    Some((key, value))
}

#[cfg(target_os = "macos")]
mod ioctls {
    // <sys/ttycom.h>; the libc crate does not have them for Apple systems.
    pub const TIOCEXCL: libc::c_ulong = 0x2000_740d;
    pub const TIOCMBIS: libc::c_ulong = 0x8004_746c;
    pub const TIOCM_DTR: libc::c_int = 0x2;
}

#[cfg(all(unix, not(target_os = "macos")))]
mod ioctls {
    pub const TIOCEXCL: libc::Ioctl = libc::TIOCEXCL;
    pub const TIOCMBIS: libc::Ioctl = libc::TIOCMBIS;
    pub const TIOCM_DTR: libc::c_int = libc::TIOCM_DTR;
}

#[cfg(unix)]
struct Fd(libc::c_int);

#[cfg(unix)]
impl Drop for Fd {
    fn drop(&mut self) {
        // SAFETY: the descriptor is owned by this value and closed once. Unread input is
        // dropped; output is not (the last thing written is usually BYE).
        unsafe {
            libc::tcflush(self.0, libc::TCIFLUSH);
            libc::close(self.0);
        }
    }
}

#[cfg(unix)]
fn last_error() -> String {
    std::io::Error::last_os_error().to_string()
}

/// How long a write may make no progress at all before the port counts as failed: a device that
/// drains a large batch slowly but steadily is fine; one that takes nothing for this long is not.
pub const WRITE_STALL: Duration = Duration::from_secs(2);

/// Opens `path` as a raw serial port: 8N1, no flow control, no echo or line editing, DTR raised,
/// exclusive (Unix: `TIOCEXCL`, so other processes cannot open it while it is open here, plus an
/// advisory `flock`; Windows: no sharing), non-blocking. Writes fail after [`WRITE_STALL`]
/// without progress. On Windows `path` is a port name such as `COM5`.
pub fn open_port(path: &str) -> Result<Connection, String> {
    open_port_with(path, WRITE_STALL)
}

/// [`open_port`] with another no-progress limit for writes (`stall`; tests shorten it).
#[cfg(windows)]
pub fn open_port_with(path: &str, stall: Duration) -> Result<Connection, String> {
    windows::open_port_with(path, stall)
}

/// [`open_port`] with another no-progress limit for writes (`stall`; tests shorten it).
#[cfg(unix)]
pub fn open_port_with(path: &str, stall: Duration) -> Result<Connection, String> {
    let name = std::ffi::CString::new(path).map_err(|_| format!("{path}: not a path"))?;
    // SAFETY: plain system calls on a descriptor this function owns.
    unsafe {
        let fd = libc::open(name.as_ptr(), libc::O_RDWR | libc::O_NOCTTY | libc::O_NONBLOCK | libc::O_CLOEXEC);
        if fd < 0 {
            // Linux refuses the open itself when another program holds the port exclusively.
            if std::io::Error::last_os_error().raw_os_error() == Some(libc::EBUSY) {
                return Err(format!("{path}: in use by another program"));
            }
            return Err(format!("{path}: {}", last_error()));
        }
        let fd = Fd(fd);
        // Exclusive: TIOCEXCL keeps other processes from opening a real serial port (pseudo
        // terminals ignore it); the advisory lock also keeps a second SuperTracker away.
        if libc::flock(fd.0, libc::LOCK_EX | libc::LOCK_NB) != 0 {
            return Err(format!("{path}: in use by another program"));
        }
        if libc::ioctl(fd.0, ioctls::TIOCEXCL as _) != 0 {
            return Err(format!("{path}: cannot be opened exclusively: {}", last_error()));
        }
        let mut options: libc::termios = std::mem::zeroed();
        if libc::tcgetattr(fd.0, &mut options) != 0 {
            return Err(format!("{path}: not a serial port: {}", last_error()));
        }
        libc::cfmakeraw(&mut options);
        options.c_cflag |= libc::CLOCAL | libc::CREAD | libc::CS8;
        options.c_cflag &= !(libc::CSTOPB | libc::PARENB | libc::CRTSCTS);
        options.c_iflag &= !(libc::IXON | libc::IXOFF | libc::IXANY);
        options.c_cc[libc::VMIN] = 0;
        options.c_cc[libc::VTIME] = 0;
        // The baud rate means nothing to a CDC-ACM device; some drivers want one set.
        libc::cfsetispeed(&mut options, libc::B115200);
        libc::cfsetospeed(&mut options, libc::B115200);
        if libc::tcsetattr(fd.0, libc::TCSANOW, &options) != 0 {
            return Err(format!("{path}: the port settings were refused: {}", last_error()));
        }
        // DTR tells the device a host is there. A pseudo terminal (an emulated device) has no
        // modem lines; that is not an error.
        let dtr: libc::c_int = ioctls::TIOCM_DTR;
        libc::ioctl(fd.0, ioctls::TIOCMBIS as _, &dtr);
        libc::tcflush(fd.0, libc::TCIOFLUSH);
        let shared = Arc::new(fd);
        Ok(Connection {
            reader: Box::new(SerialEnd { fd: shared.clone(), path: path.to_string(), stall }),
            writer: Box::new(SerialEnd { fd: shared, path: path.to_string(), stall }),
        })
    }
}

#[cfg(unix)]
struct SerialEnd {
    fd: Arc<Fd>,
    path: String,
    /// The longest a write may go without any byte taken.
    stall: Duration,
}

#[cfg(unix)]
/// Waits up to `timeout` until the descriptor is ready for `events`. `Ok(false)`: timed out.
fn wait(fd: libc::c_int, events: libc::c_short, timeout: Duration) -> Result<bool, String> {
    let mut poll = libc::pollfd { fd, events, revents: 0 };
    let millis = timeout.as_millis().min(i32::MAX as u128) as libc::c_int;
    // SAFETY: one pollfd on the stack.
    let ready = unsafe { libc::poll(&mut poll, 1, millis) };
    if ready < 0 {
        let error = std::io::Error::last_os_error();
        return if error.kind() == std::io::ErrorKind::Interrupted { Ok(false) } else { Err(error.to_string()) };
    }
    if ready == 0 {
        return Ok(false);
    }
    if poll.revents & (libc::POLLERR | libc::POLLNVAL) != 0 {
        return Err("the port is gone".into());
    }
    Ok(true)
}

#[cfg(unix)]
impl PortReader for SerialEnd {
    fn read(&mut self, buffer: &mut [u8], timeout: Duration) -> Result<usize, String> {
        let fd = self.fd.0;
        if !wait(fd, libc::POLLIN, timeout).map_err(|error| format!("{}: {error}", self.path))? {
            return Ok(0);
        }
        // SAFETY: reads into the caller's buffer, at most its length.
        let count = unsafe { libc::read(fd, buffer.as_mut_ptr().cast(), buffer.len()) };
        if count > 0 {
            return Ok(count as usize);
        }
        if count == 0 {
            // Readable with nothing to read: the device hung up.
            return Err(format!("{}: the device was disconnected", self.path));
        }
        let error = std::io::Error::last_os_error();
        match error.kind() {
            std::io::ErrorKind::WouldBlock | std::io::ErrorKind::Interrupted => Ok(0),
            _ => Err(format!("{}: {error}", self.path)),
        }
    }
}

#[cfg(unix)]
impl PortWriter for SerialEnd {
    fn write(&mut self, mut bytes: &[u8]) -> Result<(), String> {
        let fd = self.fd.0;
        // No progress for `stall` fails the port; every byte taken starts the wait again, so a
        // large batch the device drains slowly but steadily goes through.
        let mut deadline = Instant::now() + self.stall;
        while !bytes.is_empty() {
            // SAFETY: writes from the caller's slice, at most its length.
            let count = unsafe { libc::write(fd, bytes.as_ptr().cast(), bytes.len()) };
            if count > 0 {
                bytes = &bytes[count as usize..];
                deadline = Instant::now() + self.stall;
                continue;
            }
            let error = std::io::Error::last_os_error();
            match error.kind() {
                std::io::ErrorKind::WouldBlock | std::io::ErrorKind::Interrupted => {
                    let left = deadline.saturating_duration_since(Instant::now());
                    if left.is_zero() {
                        return Err(format!("{}: the device does not take data (nothing for {} ms)", self.path, self.stall.as_millis()));
                    }
                    wait(fd, libc::POLLOUT, left.min(Duration::from_millis(100))).map_err(|error| format!("{}: {error}", self.path))?;
                }
                _ => return Err(format!("{}: {error}", self.path)),
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"+-o USB2.0 Hub@00100000  <class IOUSBHostDevice, id 0x10000bdf5, registered, matched, active, busy 0 (109 ms), retain 39>
  | {
  |   "idVendor" = 8457
  |   "idProduct" = 10274
  | }
  |
  +-o AppleUSB20Hub@00100000  <class AppleUSB20Hub, id 0x10000bdf7>
    +-o AppleUSB20HubPort@00150000  <class AppleUSB20HubPort, id 0x10000bdfd>
    | +-o Polyend Tracker STC@00150000  <class IOUSBHostDevice, id 0x10000bf17>
    |   | {
    |   |   "idProduct" = 3743
    |   |   "idVendor" = 5840
    |   | }
    |   +-o IOUSBHostInterface@0  <class IOUSBHostInterface, id 0x10000bf1c>
    |     | {
    |     |   "idProduct" = 3743
    |     |   "idVendor" = 5840
    |     | }
    |     +-o AppleUSBACMData  <class AppleUSBACMData, id 0x10000bf20>
    |       +-o IOSerialBSDClient  <class IOSerialBSDClient, id 0x10000bf30>
    |           {
    |             "IOCalloutDevice" = "/dev/cu.usbmodem14201"
    |             "IODialinDevice" = "/dev/tty.usbmodem14201"
    |           }
    +-o AppleUSB20HubPort@00160000  <class AppleUSB20HubPort, id 0x10000be02>
      +-o Some Arduino@00160000  <class IOUSBHostDevice, id 0x10000bf40>
        | {
        |   "idProduct" = 67
        |   "idVendor" = 9025
        | }
        +-o IOSerialBSDClient  <class IOSerialBSDClient, id 0x10000bf50>
            {
              "IOCalloutDevice" = "/dev/cu.usbmodem14301"
            }
+-o Polyend Tracker STC@00150000  <class IOUSBHostDevice, id 0x10000bf17>
  | {
  |   "idProduct" = 3743
  |   "idVendor" = 5840
  | }
  +-o IOSerialBSDClient  <class IOSerialBSDClient, id 0x10000bf30>
      {
        "IOCalloutDevice" = "/dev/cu.usbmodem14201"
      }
"#;

    #[test]
    fn ioreg_text_names_the_controllers_port_only() {
        assert_eq!(parse_ioreg(SAMPLE, USB_VENDOR_ID, USB_PRODUCT_ID), vec!["/dev/cu.usbmodem14201".to_string()]);
        assert_eq!(parse_ioreg(SAMPLE, 9025, 67), vec!["/dev/cu.usbmodem14301".to_string()]);
        assert!(parse_ioreg(SAMPLE, 1, 2).is_empty());
        assert!(parse_ioreg("", USB_VENDOR_ID, USB_PRODUCT_ID).is_empty());
    }

    /// One port per model, a device of the same vendor that is not a Tracker, and another vendor
    /// with a Tracker's product id.
    #[test]
    fn ioreg_text_names_all_three_models_and_no_other_device() {
        let device = |name: &str, vendor: u32, product: u32, port: &str| {
            format!(
                "+-o {name}@00150000  <class IOUSBHostDevice, id 0x10000bf17>\n  | {{\n  |   \"idProduct\" = {product}\n  |   \"idVendor\" = {vendor}\n  | }}\n  +-o IOSerialBSDClient  <class IOSerialBSDClient, id 0x10000bf30>\n      {{\n        \"IOCalloutDevice\" = \"/dev/cu.usbmodem{port}\"\n      }}\n"
            )
        };
        let text = [
            device("Tracker Mini STC", 0x16D0, 0x1118, "3"),
            device("Some MCS device", 0x16D0, 0x0E9E, "4"),
            device("Polyend Tracker STC", 0x16D0, 0x0E9F, "1"),
            device("Other vendor", 0x2341, 0x1119, "5"),
            device("Tracker+ STC", 0x16D0, 0x1119, "2"),
        ]
        .concat();
        assert_eq!(
            parse_ioreg_models(&text),
            vec![("/dev/cu.usbmodem3".to_string(), Model::Mini), ("/dev/cu.usbmodem1".to_string(), Model::Original), ("/dev/cu.usbmodem2".to_string(), Model::Plus)]
        );
        assert_eq!(parse_ioreg_models(SAMPLE), vec![("/dev/cu.usbmodem14201".to_string(), Model::Original)]);
        assert!(parse_ioreg_models("").is_empty());
        let found = Discovery { identified: vec!["/dev/cu.usbmodem2".into()], models: vec![("/dev/cu.usbmodem2".into(), Model::Plus)], unidentified: Vec::new() };
        assert_eq!((found.model_of("/dev/cu.usbmodem2"), found.model_of("/dev/cu.usbmodem9")), (Some(Model::Plus), None));
    }

    #[test]
    fn only_usb_modem_ports_are_candidates() {
        assert!(is_usb_modem("/dev/cu.usbmodem14201"));
        assert!(is_usb_modem("/dev/ttyACM0"));
        assert!(!is_usb_modem("/dev/cu.Bluetooth-Incoming-Port"));
        assert!(!is_usb_modem("/dev/tty.usbmodem14201"));
        assert!(!is_usb_modem("/dev/ttys003"));
    }

    #[test]
    fn discovery_runs_without_opening_anything() {
        // Whatever this machine has: no controller is expected, and nothing is opened.
        let found = SerialTransport.discover();
        assert!(found.identified.iter().chain(&found.unidentified).all(|path| is_usb_modem(path)));
    }

    // Unix only: Windows has no pseudo terminal that stands in for a COM port.
    #[cfg(unix)]
    /// A pseudo terminal stands in for the device: the termios setup must take, and bytes must
    /// pass unchanged both ways (raw mode: no echo, no CR/LF translation, zero bytes kept).
    #[test]
    fn a_pseudo_terminal_opens_raw_and_passes_bytes_unchanged() {
        // SAFETY: plain system calls on descriptors this test owns.
        let (master, slave) = unsafe {
            let master = libc::posix_openpt(libc::O_RDWR | libc::O_NOCTTY);
            assert!(master >= 0, "posix_openpt: {}", last_error());
            assert_eq!(libc::grantpt(master), 0);
            assert_eq!(libc::unlockpt(master), 0);
            let name = std::ffi::CStr::from_ptr(libc::ptsname(master)).to_string_lossy().into_owned();
            (master, name)
        };
        let Connection { mut reader, mut writer } = open_port(&slave).expect("the pseudo terminal opens");
        let bytes = [0x00u8, 0x0D, 0x0A, 0x03, 0x11, 0x13, 0x7F, 0xFF];
        writer.write(&bytes).unwrap();
        let mut got = vec![0u8; 64];
        let mut total = 0;
        let deadline = Instant::now() + Duration::from_secs(2);
        while total < bytes.len() && Instant::now() < deadline {
            let mut poll = libc::pollfd { fd: master, events: libc::POLLIN, revents: 0 };
            // SAFETY: as above.
            unsafe {
                if libc::poll(&mut poll, 1, 50) > 0 {
                    let count = libc::read(master, got[total..].as_mut_ptr().cast(), got.len() - total);
                    if count > 0 {
                        total += count as usize;
                    }
                }
            }
        }
        assert_eq!(&got[..total], &bytes, "host to device");
        // SAFETY: as above.
        unsafe { assert_eq!(libc::write(master, bytes.as_ptr().cast(), bytes.len()), bytes.len() as isize) };
        let mut received = Vec::new();
        let deadline = Instant::now() + Duration::from_secs(2);
        let mut buffer = [0u8; 64];
        while received.len() < bytes.len() && Instant::now() < deadline {
            let count = reader.read(&mut buffer, Duration::from_millis(50)).unwrap();
            received.extend_from_slice(&buffer[..count]);
        }
        assert_eq!(received, bytes, "device to host");
        assert_eq!(reader.read(&mut buffer, Duration::from_millis(20)), Ok(0), "a read with nothing waiting times out");
        // Exclusive: a second open is refused (by the advisory lock on macOS, where a pseudo terminal
        // ignores TIOCEXCL; by the open itself on Linux).
        assert_eq!(open_port(&slave).err(), Some(format!("{slave}: in use by another program")));
        drop((reader, writer));
        // SAFETY: as above.
        unsafe { libc::close(master) };
    }

    // Unix only: Windows has no pseudo terminal that stands in for a COM port.
    #[cfg(unix)]
    /// A pseudo terminal whose master end the test drains; returns (master, slave path).
    fn pty() -> (libc::c_int, String) {
        // SAFETY: plain system calls on descriptors the test owns.
        unsafe {
            let master = libc::posix_openpt(libc::O_RDWR | libc::O_NOCTTY);
            assert!(master >= 0, "posix_openpt: {}", last_error());
            assert_eq!(libc::grantpt(master), 0);
            assert_eq!(libc::unlockpt(master), 0);
            (master, std::ffi::CStr::from_ptr(libc::ptsname(master)).to_string_lossy().into_owned())
        }
    }

    // Unix only: Windows has no pseudo terminal that stands in for a COM port.
    #[cfg(unix)]
    /// The write limit is "no progress for `stall`", not one deadline for the whole batch: a device
    /// that takes a few hundred bytes every 100 ms for longer than `stall` in total gets it all.
    #[test]
    fn a_slow_but_steady_device_takes_a_large_batch() {
        let (master, slave) = pty();
        let stall = Duration::from_millis(400);
        let Connection { reader, mut writer } = open_port_with(&slave, stall).expect("the pseudo terminal opens");
        let bytes: Vec<u8> = (0..12 * 1024).map(|i| (i % 251) as u8).collect();
        let expected = bytes.len();
        let drain = std::thread::spawn(move || {
            let mut got = Vec::new();
            let mut buffer = [0u8; 500];
            let deadline = Instant::now() + Duration::from_secs(10);
            while got.len() < expected && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(100));
                let mut poll = libc::pollfd { fd: master, events: libc::POLLIN, revents: 0 };
                // SAFETY: one pollfd on the stack; reads into a local buffer, at most its length.
                unsafe {
                    if libc::poll(&mut poll, 1, 0) > 0 {
                        let count = libc::read(master, buffer.as_mut_ptr().cast(), buffer.len());
                        if count > 0 {
                            got.extend_from_slice(&buffer[..count as usize]);
                        }
                    }
                }
            }
            got
        });
        let started = Instant::now();
        let result = writer.write(&bytes);
        let elapsed = started.elapsed();
        let got = drain.join().unwrap();
        assert_eq!(result, Ok(()), "a steady drain never fails the port");
        // Linux queues the whole batch in the pseudo terminal at once, so only macOS shows the slow drain.
        if cfg!(target_os = "macos") {
            assert!(elapsed > stall * 2, "the drain took {elapsed:?}: longer than the no-progress limit in total");
        }
        assert_eq!(got, bytes);
        drop((reader, writer));
        // SAFETY: as above.
        unsafe { libc::close(master) };
    }

    // Unix only: Windows has no pseudo terminal that stands in for a COM port.
    #[cfg(unix)]
    /// A device that takes nothing at all still fails the write after `stall`.
    #[test]
    fn a_device_that_takes_nothing_fails_the_write() {
        let (master, slave) = pty();
        let stall = Duration::from_millis(300);
        let Connection { reader, mut writer } = open_port_with(&slave, stall).expect("the pseudo terminal opens");
        let bytes = vec![0x55u8; 1024 * 1024];
        let started = Instant::now();
        let error = writer.write(&bytes).expect_err("nobody reads the master end");
        let elapsed = started.elapsed();
        assert!(error.contains("does not take data"), "{error}");
        assert!(elapsed >= stall && elapsed < Duration::from_secs(5), "failed after {elapsed:?}");
        drop((reader, writer));
        // SAFETY: as above.
        unsafe { libc::close(master) };
    }

    #[test]
    fn a_missing_port_is_an_error() {
        let error = open_port("/dev/cu.usbmodem-does-not-exist").err().unwrap();
        assert!(error.starts_with("/dev/cu.usbmodem-does-not-exist: "), "{error}");
    }
}
