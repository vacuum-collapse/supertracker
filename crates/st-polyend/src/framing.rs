//! Frames on the wire (`docs/polyend/PROTOCOL.md`, section 2):
//! `COBS(msgId, seq, payload..., crc16 LE)` followed by one `0x00`, with CRC-16/CCITT-FALSE over
//! `msgId, seq, payload`.

use crate::ids::MAX_PAYLOAD;

/// CRC-16/CCITT-FALSE: polynomial 0x1021, initial value 0xFFFF, no reflection, no final xor.
pub fn crc16(bytes: &[u8]) -> u16 {
    let mut crc: u16 = 0xFFFF;
    for &byte in bytes {
        crc ^= (byte as u16) << 8;
        for _ in 0..8 {
            crc = if crc & 0x8000 != 0 { (crc << 1) ^ 0x1021 } else { crc << 1 };
        }
    }
    crc
}

/// COBS-encodes `data`: the result has no zero byte. The frame delimiter is not added.
pub fn cobs_encode(data: &[u8]) -> Vec<u8> {
    // The canonical encoding: a run of 254 non-zero bytes at the very end gets no empty block
    // after it (Cheshire and Baker; the examples on Wikipedia).
    let mut out = Vec::with_capacity(data.len() + data.len() / 254 + 2);
    let mut code_at = 0;
    out.push(0);
    let mut code: u8 = 1;
    for (index, &byte) in data.iter().enumerate() {
        if byte == 0 {
            out[code_at] = code;
            code_at = out.len();
            out.push(0);
            code = 1;
            continue;
        }
        out.push(byte);
        code += 1;
        if code == 0xFF && index + 1 < data.len() {
            out[code_at] = code;
            code_at = out.len();
            out.push(0);
            code = 1;
        }
    }
    out[code_at] = code;
    out
}

/// Decodes a COBS block (without its delimiter). `None` if it is malformed.
pub fn cobs_decode(data: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(data.len());
    let mut index = 0;
    while index < data.len() {
        let code = data[index] as usize;
        let end = index + code;
        if code == 0 || end > data.len() {
            return None;
        }
        out.extend_from_slice(&data[index + 1..end]);
        index = end;
        if code != 0xFF && index < data.len() {
            out.push(0);
        }
    }
    Some(out)
}

/// One decoded frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    /// The message id.
    pub msg_id: u8,
    /// The sender's frame counter.
    pub seq: u8,
    /// The payload.
    pub payload: Vec<u8>,
}

impl Frame {
    /// `[msgId, payload...]`, the form the service's `send` and the `polyend.frames` event use.
    pub fn message(&self) -> Vec<u8> {
        let mut message = Vec::with_capacity(self.payload.len() + 1);
        message.push(self.msg_id);
        message.extend_from_slice(&self.payload);
        message
    }
}

/// Encodes one frame, delimiter included. The payload must not exceed [`MAX_PAYLOAD`] bytes
/// (the caller checks; longer payloads are still encoded).
pub fn encode(msg_id: u8, seq: u8, payload: &[u8]) -> Vec<u8> {
    let mut body = Vec::with_capacity(payload.len() + 4);
    body.push(msg_id);
    body.push(seq);
    body.extend_from_slice(payload);
    let crc = crc16(&body);
    body.extend_from_slice(&crc.to_le_bytes());
    let mut frame = cobs_encode(&body);
    frame.push(0);
    frame
}

/// Why a frame was not accepted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FrameError {
    /// The COBS block was malformed.
    Cobs,
    /// Fewer than four bytes (msgId, seq, crc).
    TooShort,
    /// More than the largest frame; the bytes up to the next `0x00` were dropped.
    TooLong,
    /// The checksum did not match.
    Crc,
}

impl std::fmt::Display for FrameError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            FrameError::Cobs => "a malformed frame (COBS)",
            FrameError::TooShort => "a frame that is too short",
            FrameError::TooLong => "a frame that is too long",
            FrameError::Crc => "a frame with a wrong checksum",
        })
    }
}

/// The longest COBS block a valid frame can have: msgId, seq, the largest payload and the CRC, plus
/// one code byte per 254 bytes and one more.
pub const MAX_ENCODED: usize = (MAX_PAYLOAD + 4) + (MAX_PAYLOAD + 4) / 254 + 2;

/// A streaming decoder: feed it bytes as they arrive, take complete frames and errors. A `0x00`
/// always ends a frame, so after garbage the next frame decodes again.
#[derive(Debug, Default)]
pub struct Decoder {
    buffer: Vec<u8>,
    overflow: bool,
}

impl Decoder {
    /// An empty decoder.
    pub fn new() -> Self {
        Decoder::default()
    }

    /// Forgets a partial frame.
    pub fn reset(&mut self) {
        self.buffer.clear();
        self.overflow = false;
    }

    /// Feeds bytes; returns the frames (and errors) they completed, in order. Empty frames (two
    /// zero bytes in a row) are skipped.
    pub fn feed(&mut self, bytes: &[u8]) -> Vec<Result<Frame, FrameError>> {
        let mut out = Vec::new();
        for &byte in bytes {
            if byte != 0 {
                if self.buffer.len() >= MAX_ENCODED {
                    self.overflow = true;
                    self.buffer.clear();
                }
                if !self.overflow {
                    self.buffer.push(byte);
                }
                continue;
            }
            if std::mem::take(&mut self.overflow) {
                self.buffer.clear();
                out.push(Err(FrameError::TooLong));
                continue;
            }
            if self.buffer.is_empty() {
                continue;
            }
            let block = std::mem::take(&mut self.buffer);
            out.push(decode_block(&block));
        }
        out
    }
}

fn decode_block(block: &[u8]) -> Result<Frame, FrameError> {
    let body = cobs_decode(block).ok_or(FrameError::Cobs)?;
    if body.len() < 4 {
        return Err(FrameError::TooShort);
    }
    let (content, crc) = body.split_at(body.len() - 2);
    if crc16(content) != u16::from_le_bytes([crc[0], crc[1]]) {
        return Err(FrameError::Crc);
    }
    Ok(Frame { msg_id: content[0], seq: content[1], payload: content[2..].to_vec() })
}

/// Lowercase hex of `bytes`.
pub fn to_hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut text = String::with_capacity(bytes.len() * 2);
    for &byte in bytes {
        text.push(DIGITS[(byte >> 4) as usize] as char);
        text.push(DIGITS[(byte & 15) as usize] as char);
    }
    text
}

/// Parses hex (either case, an even number of digits, nothing else).
pub fn from_hex(text: &str) -> Option<Vec<u8>> {
    let digits = text.as_bytes();
    if digits.len() % 2 != 0 {
        return None;
    }
    let value = |digit: u8| (digit as char).to_digit(16).map(|value| value as u8);
    digits.chunks(2).map(|pair| Some(value(pair[0])? << 4 | value(pair[1])?)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cobs_round_trips_edge_cases() {
        let cases: Vec<Vec<u8>> = vec![
            vec![],
            vec![0],
            vec![0, 0],
            vec![1, 2, 3],
            vec![1, 0, 2, 0],
            (1..=254).collect(),
            (1..=255).collect(),
            (0..=255).cycle().take(1000).collect(),
            vec![0xFF; 600],
        ];
        for case in cases {
            let encoded = cobs_encode(&case);
            assert!(!encoded.contains(&0), "{case:?}");
            assert_eq!(cobs_decode(&encoded), Some(case.clone()), "{case:?}");
        }
        assert_eq!(cobs_encode(&[0x11, 0x22, 0x00, 0x33]), vec![0x03, 0x11, 0x22, 0x02, 0x33]);
        assert_eq!(cobs_decode(&[0x05, 0x11]), None);
        // Wikipedia's examples 9 and 11.
        let run: Vec<u8> = (1..=254).collect();
        assert_eq!(cobs_encode(&run), [&[0xFF][..], &run].concat());
        let longer: Vec<u8> = (1..=255).collect();
        assert_eq!(cobs_encode(&longer), [&[0xFF][..], &longer[..254], &[0x02, 0xFF]].concat());
    }

    #[test]
    fn hex_round_trips() {
        assert_eq!(to_hex(&[0x00, 0xAB, 0x7f]), "00ab7f");
        assert_eq!(from_hex("00AB7f"), Some(vec![0x00, 0xAB, 0x7F]));
        assert_eq!(from_hex("0"), None);
        assert_eq!(from_hex("zz"), None);
        assert_eq!(from_hex(""), Some(vec![]));
    }
}
