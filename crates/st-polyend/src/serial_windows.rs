//! The real port on Windows: the controller's USB CDC-ACM interface as a COM port (Windows'
//! own `usbser.sys` driver), opened exclusively through the Win32 communications API, and its
//! discovery through SetupAPI.
//!
//! Discovery lists the present devices of the Ports class, reads each one's device instance id
//! (`USB\VID_16D0&PID_0E9F&MI_00\…`) for the USB ids and its `PortName` (`COM5`) from the device's
//! registry key. Nothing is opened. Every port it can see has readable ids, so nothing is ever
//! returned as unidentified.
//!
//! The port is opened for overlapped I/O: a read waits at most its timeout and is cancelled after
//! it, a write fails when the device takes nothing for the no-progress limit, and the reader and
//! the writer work on the same handle from their own threads.

use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::sync::Arc;
use std::time::{Duration, Instant};

use windows_sys::Win32::Devices::Communication::{
    EscapeCommFunction, GetCommState, PurgeComm, SetCommState, SetCommTimeouts, COMMTIMEOUTS, DCB, NOPARITY, ONESTOPBIT, PURGE_RXABORT, PURGE_RXCLEAR,
    PURGE_TXABORT, PURGE_TXCLEAR, SETDTR,
};
use windows_sys::Win32::Devices::DeviceAndDriverInstallation::{
    SetupDiDestroyDeviceInfoList, SetupDiEnumDeviceInfo, SetupDiGetClassDevsW, SetupDiGetDeviceInstanceIdW, SetupDiOpenDevRegKey, DICS_FLAG_GLOBAL,
    DIGCF_PRESENT, DIREG_DEV, GUID_DEVCLASS_PORTS, SP_DEVINFO_DATA,
};
use windows_sys::Win32::Foundation::{
    ERROR_ACCESS_DENIED, ERROR_IO_PENDING, ERROR_OPERATION_ABORTED, ERROR_SHARING_VIOLATION, GENERIC_READ, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE,
    WAIT_TIMEOUT,
};
use windows_sys::Win32::Storage::FileSystem::{CreateFileW, ReadFile, WriteFile, FILE_FLAG_OVERLAPPED, OPEN_EXISTING};
use windows_sys::Win32::System::Registry::{RegCloseKey, RegQueryValueExW, KEY_READ, REG_SZ};
use windows_sys::Win32::System::Threading::{CreateEventW, WaitForSingleObject, INFINITE};
use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};

use crate::model::Model;
use crate::transport::{Connection, Discovery, PortReader, PortWriter};

/// The USB ids in a device instance id such as `USB\VID_16D0&PID_0E9F&MI_00\6&2A…`.
pub fn usb_ids_of_instance(instance: &str) -> Option<(u16, u16)> {
    let upper = instance.to_ascii_uppercase();
    let hex_after = |key: &str| -> Option<u16> {
        let start = upper.find(key)? + key.len();
        let digits = upper.get(start..start + 4)?;
        u16::from_str_radix(digits, 16).ok()
    };
    if !upper.starts_with("USB\\") {
        return None;
    }
    Some((hex_after("VID_")?, hex_after("PID_")?))
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(std::iter::once(0)).collect()
}

/// The present ports of the Ports class: (instance id, port name).
fn system_ports() -> Vec<(String, String)> {
    let mut ports = Vec::new();
    // SAFETY: SetupAPI calls on a device information set this function creates and destroys;
    // every buffer is passed with its size.
    unsafe {
        let set = SetupDiGetClassDevsW(&GUID_DEVCLASS_PORTS, std::ptr::null(), std::ptr::null_mut(), DIGCF_PRESENT);
        if set == INVALID_HANDLE_VALUE as isize || set == 0 {
            return ports;
        }
        for index in 0.. {
            let mut device: SP_DEVINFO_DATA = std::mem::zeroed();
            device.cbSize = std::mem::size_of::<SP_DEVINFO_DATA>() as u32;
            if SetupDiEnumDeviceInfo(set, index, &mut device) == 0 {
                break;
            }
            let mut instance = [0u16; 512];
            let mut length = 0u32;
            if SetupDiGetDeviceInstanceIdW(set, &device, instance.as_mut_ptr(), instance.len() as u32, &mut length) == 0 {
                continue;
            }
            let instance = String::from_utf16_lossy(&instance[..(length as usize).saturating_sub(1).min(instance.len())]);
            let key = SetupDiOpenDevRegKey(set, &device, DICS_FLAG_GLOBAL, 0, DIREG_DEV, KEY_READ);
            if key.is_null() || key == INVALID_HANDLE_VALUE {
                continue;
            }
            let mut name = [0u16; 64];
            let mut bytes = (name.len() * 2) as u32;
            let mut kind = 0u32;
            let read = RegQueryValueExW(key, wide("PortName").as_ptr(), std::ptr::null(), &mut kind, name.as_mut_ptr().cast(), &mut bytes);
            RegCloseKey(key);
            if read != 0 || kind != REG_SZ {
                continue;
            }
            let characters = (bytes as usize / 2).min(name.len());
            let port = String::from_utf16_lossy(&name[..characters]).trim_end_matches('\0').to_string();
            if is_com_port(&port) {
                ports.push((instance, port));
            }
        }
        SetupDiDestroyDeviceInfoList(set);
    }
    ports
}

/// `COM` followed by a number.
pub fn is_com_port(name: &str) -> bool {
    name.len() > 3 && name[..3].eq_ignore_ascii_case("COM") && name[3..].bytes().all(|byte| byte.is_ascii_digit())
}

pub(super) fn discover_system() -> Discovery {
    let mut models: Vec<(String, Model)> = system_ports()
        .into_iter()
        .filter_map(|(instance, port)| usb_ids_of_instance(&instance).and_then(|(vendor, product)| Model::from_usb(vendor, product)).map(|model| (port, model)))
        .collect();
    // COM2 before COM10.
    models.sort_by_key(|(port, _)| port[3..].parse::<u32>().unwrap_or(u32::MAX));
    Discovery { identified: models.iter().map(|(path, _)| path.clone()).collect(), models, unidentified: Vec::new() }
}

/// The device path of a port name: `COM12` → `\\.\COM12` (needed from COM10 on).
fn device_path(path: &str) -> String {
    if path.starts_with(r"\\") {
        path.to_string()
    } else {
        format!(r"\\.\{path}")
    }
}

struct Port(OwnedHandle);

impl Port {
    fn handle(&self) -> HANDLE {
        self.0.as_raw_handle() as HANDLE
    }
}

impl Drop for Port {
    fn drop(&mut self) {
        // Unread input is dropped; output is not (the last thing written is usually BYE).
        // SAFETY: the handle is valid until the OwnedHandle closes it after this.
        unsafe { PurgeComm(self.handle(), PURGE_RXABORT | PURGE_RXCLEAR) };
    }
}

/// See [`super::open_port_with`].
pub(super) fn open_port_with(path: &str, stall: Duration) -> Result<Connection, String> {
    let name = wide(&device_path(path));
    // Share mode 0: nobody else can open the port while it is open here (and a port another
    // program holds cannot be opened).
    // SAFETY: a NUL-terminated path; the handle is owned at once.
    let handle = unsafe { CreateFileW(name.as_ptr(), GENERIC_READ | GENERIC_WRITE, 0, std::ptr::null(), OPEN_EXISTING, FILE_FLAG_OVERLAPPED, std::ptr::null_mut()) };
    if handle == INVALID_HANDLE_VALUE || handle.is_null() {
        let error = std::io::Error::last_os_error();
        if matches!(error.raw_os_error().map(|code| code as u32), Some(ERROR_ACCESS_DENIED | ERROR_SHARING_VIOLATION)) {
            return Err(format!("{path}: in use by another program"));
        }
        return Err(format!("{path}: {error}"));
    }
    // SAFETY: a valid handle nothing else owns.
    let port = Port(unsafe { OwnedHandle::from_raw_handle(handle) });
    // SAFETY: communications calls on the port this function owns, with structures it initializes.
    unsafe {
        let mut dcb: DCB = std::mem::zeroed();
        dcb.DCBlength = std::mem::size_of::<DCB>() as u32;
        if GetCommState(port.handle(), &mut dcb) == 0 {
            return Err(format!("{path}: not a serial port: {}", std::io::Error::last_os_error()));
        }
        // The baud rate means nothing to a CDC-ACM device; some drivers want one set.
        dcb.BaudRate = 115_200;
        dcb.ByteSize = 8;
        dcb.Parity = NOPARITY;
        dcb.StopBits = ONESTOPBIT;
        // The DCB's flag bits: binary mode, DTR on (DTR_CONTROL_ENABLE), RTS on
        // (RTS_CONTROL_ENABLE); no parity check, no CTS/DSR/XON/XOFF flow control, no error
        // replacement, no NUL stripping, no abort on error.
        const BINARY: u32 = 1;
        const DTR_ENABLE: u32 = 1 << 4;
        const RTS_ENABLE: u32 = 1 << 12;
        dcb._bitfield = BINARY | DTR_ENABLE | RTS_ENABLE;
        if SetCommState(port.handle(), &dcb) == 0 {
            return Err(format!("{path}: the port settings were refused: {}", std::io::Error::last_os_error()));
        }
        // A read returns as soon as bytes are there; the wait for them is this module's (below).
        // Writes have no driver timeout; the no-progress limit is this module's too.
        let timeouts = COMMTIMEOUTS { ReadIntervalTimeout: u32::MAX, ReadTotalTimeoutMultiplier: u32::MAX, ReadTotalTimeoutConstant: 1000, ..COMMTIMEOUTS::default() };
        if SetCommTimeouts(port.handle(), &timeouts) == 0 {
            return Err(format!("{path}: the port timeouts were refused: {}", std::io::Error::last_os_error()));
        }
        // DTR tells the device a host is there.
        EscapeCommFunction(port.handle(), SETDTR);
        PurgeComm(port.handle(), PURGE_RXABORT | PURGE_RXCLEAR | PURGE_TXABORT | PURGE_TXCLEAR);
    }
    let shared = Arc::new(port);
    Ok(Connection {
        reader: Box::new(SerialEnd { port: shared.clone(), path: path.to_string(), stall }),
        writer: Box::new(SerialEnd { port: shared, path: path.to_string(), stall }),
    })
}

struct SerialEnd {
    port: Arc<Port>,
    path: String,
    stall: Duration,
}

/// Outcome of one overlapped transfer.
enum Transfer {
    Done(usize),
    /// Nothing happened within the time; the operation was cancelled (it may still have moved
    /// some bytes, counted here).
    TimedOut(usize),
}

/// Runs one overlapped ReadFile or WriteFile and waits at most `timeout` for it.
fn transfer(handle: HANDLE, timeout: Duration, start: impl FnOnce(*mut OVERLAPPED) -> i32) -> std::io::Result<Transfer> {
    // SAFETY: a manual-reset event owned here; the OVERLAPPED lives on this frame and the
    // operation has ended (completed or cancelled and awaited) before the frame is left.
    unsafe {
        let event = CreateEventW(std::ptr::null(), 1, 0, std::ptr::null());
        if event.is_null() {
            return Err(std::io::Error::last_os_error());
        }
        let event = OwnedHandle::from_raw_handle(event);
        let mut overlapped: OVERLAPPED = std::mem::zeroed();
        overlapped.hEvent = event.as_raw_handle() as HANDLE;
        if start(&mut overlapped) == 0 {
            let error = std::io::Error::last_os_error();
            if error.raw_os_error() != Some(ERROR_IO_PENDING as i32) {
                return Err(error);
            }
        }
        let milliseconds = timeout.as_millis().clamp(0, u128::from(INFINITE - 1)) as u32;
        let timed_out = WaitForSingleObject(overlapped.hEvent, milliseconds) == WAIT_TIMEOUT;
        if timed_out {
            CancelIoEx(handle, &overlapped);
        }
        let mut count = 0u32;
        if GetOverlappedResult(handle, &overlapped, &mut count, 1) != 0 {
            return Ok(if timed_out && count == 0 { Transfer::TimedOut(0) } else { Transfer::Done(count as usize) });
        }
        let error = std::io::Error::last_os_error();
        if timed_out && error.raw_os_error() == Some(ERROR_OPERATION_ABORTED as i32) {
            return Ok(Transfer::TimedOut(count as usize));
        }
        Err(error)
    }
}

impl PortReader for SerialEnd {
    fn read(&mut self, buffer: &mut [u8], timeout: Duration) -> Result<usize, String> {
        let handle = self.port.handle();
        let length = buffer.len().min(u32::MAX as usize) as u32;
        let deadline = Instant::now() + timeout;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            // SAFETY: reads into the caller's buffer, at most its length; `transfer` waits for the end.
            let outcome = transfer(handle, left, |overlapped| unsafe { ReadFile(handle, buffer.as_mut_ptr(), length, std::ptr::null_mut(), overlapped) });
            match outcome {
                Ok(Transfer::Done(0)) if !left.is_zero() => continue, // the driver's own timeout, not ours
                Ok(Transfer::Done(count) | Transfer::TimedOut(count)) => return Ok(count),
                // An unplugged device fails its reads (access denied, device not connected, …).
                Err(error) => return Err(format!("{}: the device was disconnected ({error})", self.path)),
            }
        }
    }
}

impl PortWriter for SerialEnd {
    fn write(&mut self, mut bytes: &[u8]) -> Result<(), String> {
        let handle = self.port.handle();
        // No progress for `stall` fails the port; every chunk taken starts the wait again, so a
        // large batch the device drains slowly but steadily goes through.
        while !bytes.is_empty() {
            let chunk = &bytes[..bytes.len().min(4096)];
            // SAFETY: writes from the caller's slice, at most its length; `transfer` waits for the end.
            let outcome = transfer(handle, self.stall, |overlapped| unsafe { WriteFile(handle, chunk.as_ptr(), chunk.len() as u32, std::ptr::null_mut(), overlapped) });
            match outcome {
                Ok(Transfer::Done(count)) if count > 0 => bytes = &bytes[count..],
                Ok(Transfer::TimedOut(count)) if count > 0 => bytes = &bytes[count..],
                Ok(_) => return Err(format!("{}: the device does not take data (nothing for {} ms)", self.path, self.stall.as_millis())),
                Err(error) => return Err(format!("{}: {error}", self.path)),
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn device_instance_ids_name_the_usb_ids() {
        assert_eq!(usb_ids_of_instance(r"USB\VID_16D0&PID_0E9F\6&2A6B1D3&0&1"), Some((0x16D0, 0x0E9F)));
        assert_eq!(usb_ids_of_instance(r"USB\VID_16d0&PID_1119&MI_00\7&1234&0&0000"), Some((0x16D0, 0x1119)));
        assert_eq!(usb_ids_of_instance(r"ACPI\PNP0501\1"), None, "a motherboard serial port");
        assert_eq!(usb_ids_of_instance(r"FTDIBUS\VID_0403+PID_6001+A50285BIA\0000"), None, "not a CDC-ACM device");
        assert_eq!(usb_ids_of_instance(r"USB\VID_16D0"), None);
    }

    #[test]
    fn port_names_and_device_paths() {
        assert!(is_com_port("COM3") && is_com_port("com12"));
        assert!(!is_com_port("COM") && !is_com_port("COMX") && !is_com_port("LPT1"));
        assert_eq!(device_path("COM12"), r"\\.\COM12");
        assert_eq!(device_path(r"\\.\COM3"), r"\\.\COM3");
    }
}
