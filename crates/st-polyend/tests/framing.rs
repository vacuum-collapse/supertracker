//! Frames on the wire: CRC, COBS round trips, and the streaming decoder's resync.

use st_polyend::framing::{crc16, encode, Decoder, Frame, FrameError, MAX_ENCODED};
use st_polyend::ids::MAX_PAYLOAD;

#[test]
fn the_crc_is_ccitt_false() {
    assert_eq!(crc16(b"123456789"), 0x29B1);
    assert_eq!(crc16(b""), 0xFFFF);
}

#[test]
fn frames_round_trip_whatever_their_payload() {
    let payloads: Vec<Vec<u8>> = vec![
        vec![],
        vec![0],
        vec![0; 300],
        (0..=255).collect(),
        (0..MAX_PAYLOAD).map(|index| (index * 7 % 256) as u8).collect(),
        vec![0xFF; MAX_PAYLOAD],
    ];
    let mut decoder = Decoder::new();
    for (index, payload) in payloads.iter().enumerate() {
        let bytes = encode(22, index as u8, payload);
        assert_eq!(bytes.last(), Some(&0));
        assert!(!bytes[..bytes.len() - 1].contains(&0), "only the delimiter is zero");
        assert!(bytes.len() - 1 <= MAX_ENCODED);
        assert_eq!(decoder.feed(&bytes), vec![Ok(Frame { msg_id: 22, seq: index as u8, payload: payload.clone() })]);
    }
}

#[test]
fn a_known_frame_has_its_known_bytes() {
    // PING token 1, seq 0: body 03 00 01 00 00 00, CRC over it, COBS.
    // The CRC (0xB644, computed independently) goes little endian.
    assert_eq!(crc16(&[3, 0, 1, 0, 0, 0]), 0xB644);
    assert_eq!(encode(3, 0, &[1, 0, 0, 0]), vec![0x02, 0x03, 0x02, 0x01, 0x01, 0x01, 0x03, 0x44, 0xB6, 0x00]);
}

#[test]
fn the_decoder_takes_bytes_in_any_pieces() {
    let mut stream = Vec::new();
    for seq in 0..20u8 {
        stream.extend(encode(8, seq, &vec![seq; seq as usize * 13]));
    }
    for chunk in [1, 2, 3, 7, 64, 1000] {
        let mut decoder = Decoder::new();
        let frames: Vec<Frame> = stream.chunks(chunk).flat_map(|piece| decoder.feed(piece)).map(Result::unwrap).collect();
        assert_eq!(frames.len(), 20, "chunks of {chunk}");
        assert!(frames.iter().enumerate().all(|(index, frame)| frame.seq == index as u8 && frame.payload.len() == index * 13));
    }
}

#[test]
fn the_decoder_resyncs_on_zero_after_garbage() {
    let mut decoder = Decoder::new();
    // Garbage without a delimiter, then a frame: the garbage and the frame run together into one
    // bad block; the next frame decodes.
    let mut bytes = vec![0x13, 0x37, 0x42];
    bytes.extend(encode(1, 0, b"lost"));
    bytes.extend(encode(2, 1, b"kept"));
    let results = decoder.feed(&bytes);
    assert_eq!(results.len(), 2);
    assert!(results[0].is_err());
    assert_eq!(results[1], Ok(Frame { msg_id: 2, seq: 1, payload: b"kept".to_vec() }));

    // A flipped bit: a CRC error, and the next frame is fine.
    let mut corrupt = encode(4, 9, &[1, 2, 3, 4, 5, 6, 7, 8]);
    corrupt[4] ^= 0x10;
    corrupt.extend(encode(4, 10, &[1]));
    assert_eq!(decoder.feed(&corrupt), vec![Err(FrameError::Crc), Ok(Frame { msg_id: 4, seq: 10, payload: vec![1] })]);

    // Too short, empty frames skipped.
    assert_eq!(decoder.feed(&[0, 0, 0x02, 0x05, 0x00]), vec![Err(FrameError::TooShort)]);

    // An endless run without zero is dropped as too long, and decoding resumes after the next zero.
    let mut flood = vec![0x55u8; MAX_ENCODED * 3];
    flood.push(0);
    flood.extend(encode(7, 0, &[]));
    assert_eq!(decoder.feed(&flood), vec![Err(FrameError::TooLong), Ok(Frame { msg_id: 7, seq: 0, payload: vec![] })]);
}
