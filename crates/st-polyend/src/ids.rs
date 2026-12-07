//! Generated from `docs/polyend/protocol.json` by `scripts/polyend-protocol-rs.py`. Do not edit:
//! run the script again. `tests::matches_protocol_json` checks that this file is current.

/// `version.major`: a device with another major version is refused.
pub const PROTO_MAJOR: u8 = 1;
/// `version.minor`.
pub const PROTO_MINOR: u8 = 7;
/// `limits.maxPayload`: the largest payload of one frame, in bytes.
pub const MAX_PAYLOAD: usize = 2048;
/// `limits.fileChunk`.
pub const FILE_CHUNK: usize = 1024;
/// `limits.fileWindow`.
pub const FILE_WINDOW: usize = 8;
/// `limits.fileMaxSize`.
pub const FILE_MAX_SIZE: usize = 4194304;
/// `limits.fileName`.
pub const FILE_NAME: usize = 31;
/// `limits.importChunk`.
pub const IMPORT_CHUNK: usize = 1024;
/// `limits.maxListItemsPerMessage`.
pub const MAX_LIST_ITEMS_PER_MESSAGE: usize = 24;

/// Message ids (`messages[].id`).
pub mod msg {
    /// `HELLO` (h2d).
    pub const HELLO: u8 = 1;
    /// `HELLO_ACK` (d2h).
    pub const HELLO_ACK: u8 = 2;
    /// `PING` (h2d).
    pub const PING: u8 = 3;
    /// `PONG` (d2h).
    pub const PONG: u8 = 4;
    /// `BYE` (both).
    pub const BYE: u8 = 5;
    /// `ERROR` (d2h).
    pub const ERROR: u8 = 6;
    /// `RESYNC` (d2h).
    pub const RESYNC: u8 = 7;
    /// `LOG` (d2h).
    pub const LOG: u8 = 8;
    /// `TRANSPORT` (h2d).
    pub const TRANSPORT: u8 = 22;
    /// `METERS` (h2d).
    pub const METERS: u8 = 23;
    /// `FILE_BEGIN` (h2d).
    pub const FILE_BEGIN: u8 = 112;
    /// `FILE_DATA` (h2d).
    pub const FILE_DATA: u8 = 113;
    /// `FILE_END` (h2d).
    pub const FILE_END: u8 = 114;
    /// `FILE_ABORT` (h2d).
    pub const FILE_ABORT: u8 = 115;
    /// `FILE_STATUS` (d2h).
    pub const FILE_STATUS: u8 = 116;
    /// `TP_LIST_REQ` (h2d).
    pub const TP_LIST_REQ: u8 = 120;
    /// `TP_LIST` (d2h).
    pub const TP_LIST: u8 = 121;
    /// `TP_OPEN` (h2d).
    pub const TP_OPEN: u8 = 122;
    /// `TP_STATUS` (d2h).
    pub const TP_STATUS: u8 = 123;
    /// `TP_READ` (h2d).
    pub const TP_READ: u8 = 124;
    /// `TP_DATA` (d2h).
    pub const TP_DATA: u8 = 125;
    /// `TP_CLOSE` (h2d).
    pub const TP_CLOSE: u8 = 126;
    /// `CARD_DIR_REQ` (h2d).
    pub const CARD_DIR_REQ: u8 = 127;
    /// `CARD_DIR` (d2h).
    pub const CARD_DIR: u8 = 128;
    /// `CARD_READ` (h2d).
    pub const CARD_READ: u8 = 129;
    /// `CARD_DATA` (d2h).
    pub const CARD_DATA: u8 = 130;

    /// The names of the message ids above, for logs.
    pub fn name(id: u8) -> Option<&'static str> {
        match id {
            HELLO => Some("HELLO"),
            HELLO_ACK => Some("HELLO_ACK"),
            PING => Some("PING"),
            PONG => Some("PONG"),
            BYE => Some("BYE"),
            ERROR => Some("ERROR"),
            RESYNC => Some("RESYNC"),
            LOG => Some("LOG"),
            TRANSPORT => Some("TRANSPORT"),
            METERS => Some("METERS"),
            FILE_BEGIN => Some("FILE_BEGIN"),
            FILE_DATA => Some("FILE_DATA"),
            FILE_END => Some("FILE_END"),
            FILE_ABORT => Some("FILE_ABORT"),
            FILE_STATUS => Some("FILE_STATUS"),
            TP_LIST_REQ => Some("TP_LIST_REQ"),
            TP_LIST => Some("TP_LIST"),
            TP_OPEN => Some("TP_OPEN"),
            TP_STATUS => Some("TP_STATUS"),
            TP_READ => Some("TP_READ"),
            TP_DATA => Some("TP_DATA"),
            TP_CLOSE => Some("TP_CLOSE"),
            CARD_DIR_REQ => Some("CARD_DIR_REQ"),
            CARD_DIR => Some("CARD_DIR"),
            CARD_READ => Some("CARD_READ"),
            CARD_DATA => Some("CARD_DATA"),
            _ => None,
        }
    }
}

/// Enum `TransportFlags`.
pub mod transport_flags {
    /// `TransportFlags.PLAYING`.
    pub const PLAYING: u8 = 1;
    /// `TransportFlags.SONG_MODE`.
    pub const SONG_MODE: u8 = 2;
    /// `TransportFlags.RECORDING`.
    pub const RECORDING: u8 = 4;
    /// `TransportFlags.COUNT_IN`.
    pub const COUNT_IN: u8 = 8;
    /// `TransportFlags.LOOP`.
    pub const LOOP: u8 = 16;
    /// `TransportFlags.AUDIO_RECORDING`.
    pub const AUDIO_RECORDING: u8 = 32;
}

/// Enum `ByeReason`.
pub mod bye_reason {
    /// `ByeReason.QUIT`.
    pub const QUIT: u8 = 0;
    /// `ByeReason.DISABLED`.
    pub const DISABLED: u8 = 1;
    /// `ByeReason.POWER_OFF`.
    pub const POWER_OFF: u8 = 2;
    /// `ByeReason.FIRMWARE_UPDATE`.
    pub const FIRMWARE_UPDATE: u8 = 3;
}

/// Enum `ErrorCode`.
pub mod error_code {
    /// `ErrorCode.CRC`.
    pub const CRC: u8 = 1;
    /// `ErrorCode.FRAMING`.
    pub const FRAMING: u8 = 2;
    /// `ErrorCode.SEQUENCE`.
    pub const SEQUENCE: u8 = 3;
    /// `ErrorCode.UNKNOWN_MESSAGE`.
    pub const UNKNOWN_MESSAGE: u8 = 4;
    /// `ErrorCode.BAD_PAYLOAD`.
    pub const BAD_PAYLOAD: u8 = 5;
    /// `ErrorCode.VERSION`.
    pub const VERSION: u8 = 6;
    /// `ErrorCode.OVERFLOW`.
    pub const OVERFLOW: u8 = 7;
}

/// Enum `Caps`.
pub mod caps {
    /// `Caps.PADS`.
    pub const PADS: u32 = 1;
    /// `Caps.LEDS`.
    pub const LEDS: u32 = 2;
    /// `Caps.JOG`.
    pub const JOG: u32 = 4;
    /// `Caps.DISPLAY`.
    pub const DISPLAY: u32 = 8;
    /// `Caps.SD`.
    pub const SD: u32 = 16;
    /// `Caps.DIN_MIDI`.
    pub const DIN_MIDI: u32 = 32;
    /// `Caps.PROJECT_IMPORT`.
    pub const PROJECT_IMPORT: u32 = 64;
    /// `Caps.CARD_FILES`.
    pub const CARD_FILES: u32 = 128;
}

/// Enum `FileKind`.
pub mod file_kind {
    /// `FileKind.FIRMWARE`.
    pub const FIRMWARE: u8 = 1;
}

/// Enum `FileAction`.
pub mod file_action {
    /// `FileAction.STORE`.
    pub const STORE: u8 = 0;
    /// `FileAction.FLASH`.
    pub const FLASH: u8 = 1;
}

/// Enum `FileState`.
pub mod file_state {
    /// `FileState.READY`.
    pub const READY: u8 = 0;
    /// `FileState.PROGRESS`.
    pub const PROGRESS: u8 = 1;
    /// `FileState.STORED`.
    pub const STORED: u8 = 2;
    /// `FileState.FLASHING`.
    pub const FLASHING: u8 = 3;
    /// `FileState.ERROR`.
    pub const ERROR: u8 = 4;
    /// `FileState.CANCELLED`.
    pub const CANCELLED: u8 = 5;
}

/// Enum `FileError`.
pub mod file_error {
    /// `FileError.NONE`.
    pub const NONE: u8 = 0;
    /// `FileError.NO_CARD`.
    pub const NO_CARD: u8 = 1;
    /// `FileError.BAD_NAME`.
    pub const BAD_NAME: u8 = 2;
    /// `FileError.WRITE`.
    pub const WRITE: u8 = 3;
    /// `FileError.CRC`.
    pub const CRC: u8 = 4;
    /// `FileError.BUSY`.
    pub const BUSY: u8 = 5;
    /// `FileError.TOO_LARGE`.
    pub const TOO_LARGE: u8 = 6;
    /// `FileError.SEQUENCE`.
    pub const SEQUENCE: u8 = 7;
    /// `FileError.NOT_FIRMWARE`.
    pub const NOT_FIRMWARE: u8 = 8;
}

/// Enum `ImportListFlags`.
pub mod import_list_flags {
    /// `ImportListFlags.WORKSPACE`.
    pub const WORKSPACE: u8 = 1;
    /// `ImportListFlags.NO_CARD`.
    pub const NO_CARD: u8 = 2;
}

/// Enum `ImportState`.
pub mod import_state {
    /// `ImportState.CLOSED`.
    pub const CLOSED: u8 = 0;
    /// `ImportState.OPEN`.
    pub const OPEN: u8 = 1;
    /// `ImportState.ERROR`.
    pub const ERROR: u8 = 2;
}

/// Enum `ImportError`.
pub mod import_error {
    /// `ImportError.NONE`.
    pub const NONE: u8 = 0;
    /// `ImportError.NO_CARD`.
    pub const NO_CARD: u8 = 1;
    /// `ImportError.NOT_FOUND`.
    pub const NOT_FOUND: u8 = 2;
    /// `ImportError.UNREADABLE`.
    pub const UNREADABLE: u8 = 3;
    /// `ImportError.BUSY`.
    pub const BUSY: u8 = 4;
}

/// Enum `ImportKind`.
pub mod import_kind {
    /// `ImportKind.INFO`.
    pub const INFO: u8 = 1;
    /// `ImportKind.PATTERN`.
    pub const PATTERN: u8 = 2;
    /// `ImportKind.INSTRUMENT`.
    pub const INSTRUMENT: u8 = 3;
    /// `ImportKind.SAMPLE`.
    pub const SAMPLE: u8 = 4;
}

/// Enum `ImportReadStatus`.
pub mod import_read_status {
    /// `ImportReadStatus.OK`.
    pub const OK: u8 = 0;
    /// `ImportReadStatus.NOT_OPEN`.
    pub const NOT_OPEN: u8 = 1;
    /// `ImportReadStatus.NO_SUCH_ITEM`.
    pub const NO_SUCH_ITEM: u8 = 2;
    /// `ImportReadStatus.READ_ERROR`.
    pub const READ_ERROR: u8 = 3;
    /// `ImportReadStatus.BAD_OFFSET`.
    pub const BAD_OFFSET: u8 = 4;
}

/// Enum `CardEntryFlags`.
pub mod card_entry_flags {
    /// `CardEntryFlags.DIR`.
    pub const DIR: u8 = 1;
}

/// Enum `CardStatus`.
pub mod card_status {
    /// `CardStatus.OK`.
    pub const OK: u8 = 0;
    /// `CardStatus.NO_CARD`.
    pub const NO_CARD: u8 = 1;
    /// `CardStatus.NOT_FOUND`.
    pub const NOT_FOUND: u8 = 2;
    /// `CardStatus.WRONG_KIND`.
    pub const WRONG_KIND: u8 = 3;
    /// `CardStatus.READ_ERROR`.
    pub const READ_ERROR: u8 = 4;
    /// `CardStatus.BAD_OFFSET`.
    pub const BAD_OFFSET: u8 = 5;
    /// `CardStatus.BUSY`.
    pub const BUSY: u8 = 6;
}

#[cfg(test)]
#[path = "ids_tests.rs"]
mod tests;
