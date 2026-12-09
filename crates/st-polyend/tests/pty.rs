//! The real serial transport against a device played behind a pseudo terminal: the way an
//! emulated controller is attached (`polyend.configure {port: "/dev/ttys…"}`).
//! Unix only: Windows has no pseudo terminal that stands in for a COM port (that needs a
//! virtual serial port driver); the Windows port code is covered by `serial_windows.rs`'s tests.
#![cfg(unix)]

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use st_polyend::fake::default_info;
use st_polyend::framing::{encode, Decoder};
use st_polyend::ids::{bye_reason, msg};
use st_polyend::serial::SerialTransport;
use st_polyend::{PolyendOptions, PolyendService, PolyendSettings};

/// Opens a pseudo terminal: (master descriptor, slave path, a descriptor of the slave that the
/// test keeps open). On macOS, output not yet read by the master is discarded when the last
/// descriptor of the slave closes; the kept one lets the device read the BYE written just before
/// the service closes the port (a USB device receives it at the write).
fn pty() -> (libc::c_int, String, libc::c_int) {
    // SAFETY: plain system calls; the descriptor is closed by the test.
    unsafe {
        let master = libc::posix_openpt(libc::O_RDWR | libc::O_NOCTTY);
        assert!(master >= 0);
        assert_eq!(libc::grantpt(master), 0);
        assert_eq!(libc::unlockpt(master), 0);
        let flags = libc::fcntl(master, libc::F_GETFL);
        libc::fcntl(master, libc::F_SETFL, flags | libc::O_NONBLOCK);
        let path = std::ffi::CStr::from_ptr(libc::ptsname(master)).to_string_lossy().into_owned();
        let name = std::ffi::CString::new(path.clone()).unwrap();
        let keep = libc::open(name.as_ptr(), libc::O_RDWR | libc::O_NOCTTY | libc::O_NONBLOCK);
        assert!(keep >= 0);
        (master, path, keep)
    }
}

#[test]
fn a_session_runs_over_a_pseudo_terminal() {
    let (master, slave, keep) = pty();
    let stop = Arc::new(AtomicBool::new(false));
    // The device: answers HELLO and PING, records what it got.
    let device = std::thread::spawn({
        let stop = stop.clone();
        move || {
            let mut decoder = Decoder::new();
            let mut received = Vec::new();
            let mut seq = 0u8;
            let mut buffer = [0u8; 4096];
            loop {
                // SAFETY: reads into the local buffer.
                let count = unsafe { libc::read(master, buffer.as_mut_ptr().cast(), buffer.len()) };
                if count <= 0 {
                    // Stops only once everything written before the stop was read.
                    if stop.load(Ordering::SeqCst) {
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(2));
                    continue;
                }
                for frame in decoder.feed(&buffer[..count as usize]).into_iter().flatten() {
                    let reply = match frame.msg_id {
                        msg::HELLO => {
                            seq = 0;
                            Some([&[msg::HELLO_ACK][..], &default_info().encode()].concat())
                        }
                        msg::PING => Some([&[msg::PONG][..], &frame.payload, &[0, 0, 0, 0]].concat()),
                        _ => None,
                    };
                    received.push(frame);
                    if let Some(reply) = reply {
                        let bytes = encode(reply[0], seq, &reply[1..]);
                        seq = seq.wrapping_add(1);
                        // SAFETY: writes from the local vector.
                        unsafe { libc::write(master, bytes.as_ptr().cast(), bytes.len()) };
                    }
                }
            }
            received
        }
    });
    let mut options = PolyendOptions::with(Arc::new(SerialTransport), PolyendSettings { enabled: true, port: Some(slave.clone()), firmware_dir: None }, Box::new(|_| Ok(())), Box::new(|_, _| {}));
    options.log = Box::new(|_| {});
    options.ping_interval = Duration::from_millis(20);
    let service = PolyendService::new(options);
    service.start();
    let deadline = Instant::now() + Duration::from_secs(5);
    while service.active_session() != Some(1) {
        assert!(Instant::now() < deadline, "no session over {slave}: {:?}", service.status_now());
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(service.status_now().port.as_deref(), Some(slave.as_str()));
    // Bytes with zeros, CR and LF pass unchanged in raw mode.
    assert_eq!(service.send(vec![vec![16, 0, 0x0D, 0x0A, 0, 0x11, 0x13]]), Ok(1));
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(service.active_session(), Some(1), "PINGs are answered");
    service.shutdown();
    stop.store(true, Ordering::SeqCst);
    let received = device.join().unwrap();
    assert_eq!(received[0].msg_id, msg::HELLO);
    assert!(received.iter().any(|frame| frame.message() == vec![16, 0, 0x0D, 0x0A, 0, 0x11, 0x13]));
    assert!(received.iter().filter(|frame| frame.msg_id == msg::PING).count() >= 3);
    assert_eq!(received.last().map(|frame| frame.message()), Some(vec![msg::BYE, bye_reason::QUIT]));
    // SAFETY: closes the master opened above.
    unsafe {
        libc::close(keep);
        libc::close(master);
    }
}
