#!/usr/bin/env python3
"""Writes crates/st-polyend/src/ids.rs from docs/polyend/protocol.json.

The Rust side of the Polyend Tracker controller link uses only a few messages and enums of the
protocol: the session messages, TRANSPORT and METERS, the file transfer (firmware update) and the project import (TP_*). They are generated here so that nobody types
a message id by hand; a unit test in the crate (`ids::tests`) parses protocol.json again and fails
when the checked-in module is out of date.

    python3 scripts/polyend-protocol-rs.py
"""

import json
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parent.parent
SOURCE = ROOT / "docs" / "polyend" / "protocol.json"
TARGET = ROOT / "crates" / "st-polyend" / "src" / "ids.rs"

MESSAGES = [
    "HELLO", "HELLO_ACK", "PING", "PONG", "BYE", "ERROR", "RESYNC", "LOG", "TRANSPORT", "METERS",
    "FILE_BEGIN", "FILE_DATA", "FILE_END", "FILE_ABORT", "FILE_STATUS",
    "TP_LIST_REQ", "TP_LIST", "TP_OPEN", "TP_STATUS", "TP_READ", "TP_DATA", "TP_CLOSE",
    "CARD_DIR_REQ", "CARD_DIR", "CARD_READ", "CARD_DATA",
]
ENUMS = [
    "TransportFlags", "ByeReason", "ErrorCode", "Caps", "FileKind", "FileAction", "FileState", "FileError",
    "ImportListFlags", "ImportState", "ImportError", "ImportKind", "ImportReadStatus", "CardEntryFlags", "CardStatus",
]
# limits beyond maxPayload, as `pub const <SNAKE>: usize`.
LIMITS = ["fileChunk", "fileWindow", "fileMaxSize", "fileName", "importChunk", "maxListItemsPerMessage"]


def snake(name: str) -> str:
    return re.sub(r"(?<!^)(?=[A-Z])", "_", name).upper()


def main() -> None:
    protocol = json.loads(SOURCE.read_text())
    by_name = {message["name"]: message for message in protocol["messages"]}
    lines = [
        "//! Generated from `docs/polyend/protocol.json` by `scripts/polyend-protocol-rs.py`. Do not edit:",
        "//! run the script again. `tests::matches_protocol_json` checks that this file is current.",
        "",
        "/// `version.major`: a device with another major version is refused.",
        f"pub const PROTO_MAJOR: u8 = {protocol['version']['major']};",
        "/// `version.minor`.",
        f"pub const PROTO_MINOR: u8 = {protocol['version']['minor']};",
        "/// `limits.maxPayload`: the largest payload of one frame, in bytes.",
        f"pub const MAX_PAYLOAD: usize = {protocol['limits']['maxPayload']};",
    ]
    for limit in LIMITS:
        lines.append(f"/// `limits.{limit}`.")
        lines.append(f"pub const {snake(limit)}: usize = {protocol['limits'][limit]};")
    lines += [
        "",
        "/// Message ids (`messages[].id`).",
        "pub mod msg {",
    ]
    for name in MESSAGES:
        message = by_name[name]
        lines.append(f"    /// `{name}` ({message['dir']}).")
        lines.append(f"    pub const {name}: u8 = {message['id']};")
    lines.append("")
    lines.append("    /// The names of the message ids above, for logs.")
    lines.append("    pub fn name(id: u8) -> Option<&'static str> {")
    lines.append("        match id {")
    for name in MESSAGES:
        lines.append(f"            {name} => Some(\"{name}\"),")
    lines.append("            _ => None,")
    lines.append("        }")
    lines.append("    }")
    lines.append("}")
    for enum in ENUMS:
        lines.append("")
        lines.append(f"/// Enum `{enum}`.")
        lines.append(f"pub mod {snake(enum).lower()} {{")
        for key, value in protocol["enums"][enum].items():
            kind = "u32" if enum == "Caps" else "u8"
            lines.append(f"    /// `{enum}.{key}`.")
            lines.append(f"    pub const {key}: {kind} = {value};")
        lines.append("}")
    lines.append("")
    lines.append("#[cfg(test)]")
    lines.append("#[path = \"ids_tests.rs\"]")
    lines.append("mod tests;")
    TARGET.write_text("\n".join(lines) + "\n")
    print(f"wrote {TARGET.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
