//! The payloads the Rust side encodes or decodes itself: the session messages, `TRANSPORT` and
//! `METERS` (the project import's `TP_*` messages are in [`crate::import`]). Every other message is made and read by the page (`ui/polyend-*.js`) and passes
//! through the service as bytes. Field layouts are those of `docs/polyend/protocol.json`
//! ([`LAYOUTS`] is checked against it).

use serde::Serialize;

use crate::ids::msg;

/// The fields of the messages this module encodes or decodes, as `protocol.json` lists them.
pub const LAYOUTS: &[(&str, &[(&str, &str)])] = &[
    ("HELLO", &[("protoMajor", "u8"), ("protoMinor", "u8"), ("hostName", "str"), ("hostVersion", "str")]),
    ("HELLO_ACK", &[("protoMajor", "u8"), ("protoMinor", "u8"), ("caps", "u32"), ("maxPayload", "u16"), ("serial", "u32"), ("fwVersion", "str"), ("buildId", "str")]),
    ("PING", &[("token", "u32")]),
    ("PONG", &[("token", "u32"), ("uptimeMs", "u32")]),
    ("BYE", &[("reason", "u8")]),
    ("TRANSPORT", &[("flags", "u8"), ("patternId", "u16"), ("row", "u16"), ("songSlot", "u16"), ("queuedPattern", "u16"), ("bpm100", "u32"), ("seconds10", "u32")]),
    ("METERS", &[("masterL", "u8"), ("masterR", "u8"), ("trackStart", "u16"), ("peaks", "bytes")]),
    // Project import (`crate::import`).
    ("TP_LIST_REQ", &[("start", "u16")]),
    ("TP_LIST", &[("start", "u16"), ("total", "u16"), ("flags", "u8"), ("names", "str[]")]),
    ("TP_OPEN", &[("name", "str")]),
    ("TP_STATUS", &[("state", "u8"), ("error", "u8"), ("detail", "u16")]),
    ("TP_READ", &[("req", "u16"), ("kind", "u8"), ("index", "u16"), ("offset", "u32")]),
    ("TP_DATA", &[("req", "u16"), ("kind", "u8"), ("index", "u16"), ("offset", "u32"), ("total", "u32"), ("status", "u8"), ("data", "bytes")]),
    ("TP_CLOSE", &[]),
];

/// The most track peaks one `METERS` carries.
pub const MAX_METER_TRACKS: usize = 64;

/// A `str` field: u8 length, then printable ASCII; anything else becomes `?`, and the text is cut
/// to 255 bytes.
pub fn put_str(out: &mut Vec<u8>, text: &str) {
    let bytes: Vec<u8> = text.chars().map(|c| if (' '..='~').contains(&c) { c as u8 } else { b'?' }).take(255).collect();
    out.push(bytes.len() as u8);
    out.extend_from_slice(&bytes);
}

/// Reads fields from a payload. Reading past the end fails.
struct Reader<'a> {
    bytes: &'a [u8],
}

impl<'a> Reader<'a> {
    fn take(&mut self, count: usize) -> Option<&'a [u8]> {
        if self.bytes.len() < count {
            return None;
        }
        let (head, tail) = self.bytes.split_at(count);
        self.bytes = tail;
        Some(head)
    }
    fn u8(&mut self) -> Option<u8> {
        Some(self.take(1)?[0])
    }
    fn u16(&mut self) -> Option<u16> {
        let bytes = self.take(2)?;
        Some(u16::from_le_bytes([bytes[0], bytes[1]]))
    }
    fn u32(&mut self) -> Option<u32> {
        let bytes = self.take(4)?;
        Some(u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]))
    }
    fn str(&mut self) -> Option<String> {
        let length = self.u8()? as usize;
        Some(String::from_utf8_lossy(self.take(length)?).into_owned())
    }
}

/// `[HELLO, protoMajor, protoMinor, hostName, hostVersion]`.
pub fn hello(host_name: &str, host_version: &str) -> Vec<u8> {
    let mut message = vec![msg::HELLO, crate::ids::PROTO_MAJOR, crate::ids::PROTO_MINOR];
    put_str(&mut message, host_name);
    put_str(&mut message, host_version);
    message
}

/// `[PING, token]`.
pub fn ping(token: u32) -> Vec<u8> {
    let mut message = vec![msg::PING];
    message.extend_from_slice(&token.to_le_bytes());
    message
}

/// `[BYE, reason]` (`ByeReason`).
pub fn bye(reason: u8) -> Vec<u8> {
    vec![msg::BYE, reason]
}

/// The device as its `HELLO_ACK` describes it; the `device` of `polyend.status`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    /// Firmware version text.
    pub fw_version: String,
    /// Firmware build id.
    pub build_id: String,
    /// Protocol major version of the firmware.
    pub proto_major: u8,
    /// Protocol minor version of the firmware.
    pub proto_minor: u8,
    /// Serial number.
    pub serial: u32,
    /// `Caps` bits.
    pub caps: u32,
    /// The largest payload the device takes.
    pub max_payload: u16,
}

impl DeviceInfo {
    /// Decodes a `HELLO_ACK` payload. Trailing bytes (fields of a later minor version) are ignored.
    pub fn parse(payload: &[u8]) -> Option<DeviceInfo> {
        let mut reader = Reader { bytes: payload };
        let proto_major = reader.u8()?;
        let proto_minor = reader.u8()?;
        let caps = reader.u32()?;
        let max_payload = reader.u16()?;
        let serial = reader.u32()?;
        let fw_version = reader.str()?;
        let build_id = reader.str()?;
        Some(DeviceInfo { fw_version, build_id, proto_major, proto_minor, serial, caps, max_payload })
    }

    /// Encodes it as a `HELLO_ACK` payload (the fake device answers with it).
    pub fn encode(&self) -> Vec<u8> {
        let mut payload = vec![self.proto_major, self.proto_minor];
        payload.extend_from_slice(&self.caps.to_le_bytes());
        payload.extend_from_slice(&self.max_payload.to_le_bytes());
        payload.extend_from_slice(&self.serial.to_le_bytes());
        put_str(&mut payload, &self.fw_version);
        put_str(&mut payload, &self.build_id);
        payload
    }
}

/// Decodes a `PONG` payload: `(token, uptimeMs)`.
pub fn parse_pong(payload: &[u8]) -> Option<(u32, u32)> {
    let mut reader = Reader { bytes: payload };
    Some((reader.u32()?, reader.u32()?))
}

/// The playhead, as `TRANSPORT` carries it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct TransportState {
    /// `TransportFlags` bits.
    pub flags: u8,
    /// The playing (or active) pattern's id.
    pub pattern_id: u16,
    /// The row of the playhead.
    pub row: u16,
    /// The song slot that plays.
    pub song_slot: u16,
    /// The pattern queued to play next, 0xFFFF = none.
    pub queued_pattern: u16,
    /// Tempo × 100.
    pub bpm100: u32,
    /// Play time in tenths of a second.
    pub seconds10: u32,
}

impl TransportState {
    /// `[TRANSPORT, flags, patternId, row, songSlot, queuedPattern, bpm100, seconds10]`.
    pub fn message(&self) -> Vec<u8> {
        let mut message = Vec::with_capacity(18);
        message.push(msg::TRANSPORT);
        message.push(self.flags);
        for value in [self.pattern_id, self.row, self.song_slot, self.queued_pattern] {
            message.extend_from_slice(&value.to_le_bytes());
        }
        message.extend_from_slice(&self.bpm100.to_le_bytes());
        message.extend_from_slice(&self.seconds10.to_le_bytes());
        message
    }
}

/// Peaks, as `METERS` carries them (0..255, linear, 255 = full scale).
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Meters {
    /// Master left.
    pub master_l: u8,
    /// Master right.
    pub master_r: u8,
    /// The track of `peaks[0]`.
    pub track_start: u16,
    /// One byte per track, at most [`MAX_METER_TRACKS`] (more are dropped).
    pub peaks: Vec<u8>,
}

impl Meters {
    /// A linear peak (1.0 = full scale) as a meter byte: clamped to 0..255.
    pub fn level(peak: f64) -> u8 {
        if peak.is_nan() {
            return 0;
        }
        (peak.clamp(0.0, 1.0) * 255.0).round() as u8
    }

    /// `[METERS, masterL, masterR, trackStart, peaks...]`.
    pub fn message(&self) -> Vec<u8> {
        let peaks = &self.peaks[..self.peaks.len().min(MAX_METER_TRACKS)];
        let mut message = Vec::with_capacity(5 + peaks.len());
        message.extend_from_slice(&[msg::METERS, self.master_l, self.master_r]);
        message.extend_from_slice(&self.track_start.to_le_bytes());
        message.extend_from_slice(peaks);
        message
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn transport_and_meters_are_laid_out_as_protocol_json_says() {
        let state = TransportState { flags: 0x03, pattern_id: 0x0102, row: 0x0304, song_slot: 0x0506, queued_pattern: 0xFFFF, bpm100: 12000, seconds10: 0x0A0B0C0D };
        assert_eq!(
            state.message(),
            vec![22, 0x03, 0x02, 0x01, 0x04, 0x03, 0x06, 0x05, 0xFF, 0xFF, 0xE0, 0x2E, 0x00, 0x00, 0x0D, 0x0C, 0x0B, 0x0A]
        );
        let meters = Meters { master_l: Meters::level(1.5), master_r: Meters::level(0.5), track_start: 0, peaks: vec![7; 70] };
        let message = meters.message();
        assert_eq!(&message[..5], &[23, 255, 128, 0, 0]);
        assert_eq!(message.len(), 5 + MAX_METER_TRACKS);
        assert_eq!((Meters::level(-1.0), Meters::level(f64::NAN)), (0, 0));
    }

    #[test]
    fn hello_ack_round_trips_and_ignores_trailing_fields() {
        let info = DeviceInfo { fw_version: "0.1.0".into(), build_id: "abc".into(), proto_major: 1, proto_minor: 2, serial: 77, caps: 15, max_payload: 1024 };
        let mut payload = info.encode();
        assert_eq!(DeviceInfo::parse(&payload), Some(info.clone()));
        payload.extend_from_slice(&[9, 9, 9]);
        assert_eq!(DeviceInfo::parse(&payload), Some(info));
        assert_eq!(DeviceInfo::parse(&[1, 0, 0]), None);
        let hello = hello("SuperTracker", "0.2.0\u{e9}");
        assert_eq!(&hello[..4], &[msg::HELLO, crate::ids::PROTO_MAJOR, crate::ids::PROTO_MINOR, 12]);
        assert!(hello.ends_with(b"\x060.2.0?"));
    }
}
