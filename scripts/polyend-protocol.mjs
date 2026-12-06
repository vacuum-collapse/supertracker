#!/usr/bin/env node
/* Generates ui/polyend-protocol.js from docs/polyend/protocol.json (docs/polyend/PROTOCOL.md): the message
   definition embedded as data plus a generic codec driven by it. Nobody types a message id or an enum value by hand.

     node scripts/polyend-protocol.mjs           write ui/polyend-protocol.js
     node scripts/polyend-protocol.mjs --check   exit 1 when ui/polyend-protocol.js is stale

   The codec below is emitted as source text (codec.toString()), so this file is the only place to edit it. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = path.join(ROOT, 'docs/polyend/protocol.json');
const TARGET = path.join(ROOT, 'ui/polyend-protocol.js');

/* The codec. It runs inside the generated file with the definition as its only input: no closures over this
   module. Returns the public API (window.STPolyendProtocol / module.exports). */
function codec(DEF) {
  const enums = DEF.enums, limits = DEF.limits;
  const byName = Object.create(null), byId = Object.create(null);
  for (const message of DEF.messages) { byName[message.name] = message; byId[message.id] = message; }
  const ids = Object.fromEntries(DEF.messages.map(message => [message.name, message.id]));
  const SCALARS = {
    u8: [1, 0, 0xff], i8: [1, -0x80, 0x7f], u16: [2, 0, 0xffff], i16: [2, -0x8000, 0x7fff],
    u32: [4, 0, 0xffffffff], i32: [4, -0x80000000, 0x7fffffff]
  };
  /* Maximum string lengths by "Message.field" or "Struct.field" (PROTOCOL.md sections 4 and 9, `limits`); every str
     is at most 255. The codec cuts every string to its limit here, so callers need not. For a str[] field the limit
     is each element's. */
  const STRING_LIMITS = {
    'TrackEntry.name': 12, 'InstrumentEntry.name': 22, 'PatternEntry.name': 20, 'PATTERN_BEGIN.name': 20,
    'PROJECT.name': limits.projectName, 'TOAST.text': limits.toastText, 'DIALOG.title': limits.dialogTitle, 'DIALOG.text': limits.dialogText,
    'DialogButton.label': limits.buttonLabel, 'PAGE_TEXT.text': limits.pageText, 'PAGE_TEXT.text2': limits.pageText,
    'LIST_INFO.title': limits.listTitle, 'TEXT_INPUT.title': limits.textInputTitle, 'TEXT_INPUT.initial': limits.textInputMax,
    'Slot.top': limits.slotText, 'Slot.bottom': limits.slotText, 'SLOT_UPDATE.top': limits.slotText, 'SLOT_UPDATE.bottom': limits.slotText,
    'SLOT_OPTIONS.options': limits.optionText, 'ListItem.text': limits.listItemText, 'ListItem.right': limits.listItemRight,
    'SCALES.names': limits.scaleName
  };
  // The only fields that may carry a line break (LF, 0x0A; PROTOCOL.md section 9). Everywhere else LF is a space.
  const MULTILINE = { 'DIALOG.text': true, 'PAGE_TEXT.text': true, 'PAGE_TEXT.text2': true, 'TOAST.text': true };

  // ---- Strings: printable ASCII only ---------------------------------------------------------------------
  const TRANSLIT = {
    'ß': 'ss', 'æ': 'ae', 'Æ': 'AE', 'ø': 'o', 'Ø': 'O', 'œ': 'oe', 'Œ': 'OE', 'ł': 'l', 'Ł': 'L', 'đ': 'd', 'Đ': 'D',
    'ð': 'd', 'Ð': 'D', 'þ': 'th', 'Þ': 'Th', 'ı': 'i', '‘': "'", '’': "'", '‚': "'", '‛': "'", '“': '"', '”': '"',
    '„': '"', '«': '"', '»': '"', '‹': "'", '›': "'", '–': '-', '—': '-', '−': '-', '‐': '-', '…': '...', '•': '*',
    '·': '.', '×': 'x', '÷': '/', 'µ': 'u', 'μ': 'u', '♯': '#', '♭': 'b', '°': 'o', '€': 'EUR', '£': 'L', '¥': 'Y',
    '©': '(c)', '®': '(R)', '™': 'TM', ' ': ' ', ' ': ' ', ' ': ' ', '⟲': '@', '∞': 'oo', '≈': '~',
    '←': '<', '→': '>', '↑': '^', '↓': 'v', '◄': '<', '►': '>', '▲': '^', '▼': 'v', '½': '1/2', '¼': '1/4', '¾': '3/4'
  };
  /** Printable ASCII (0x20..0x7E): common accented letters lose their accents, known symbols are spelled out,
      tabs and line breaks become spaces, anything else becomes '?'. Cut to `max` characters (at most 255).
      multiline: keep line breaks as LF (CR LF and a lone CR become LF); only for the MULTILINE fields. */
  function sanitize(text, max = 255, multiline = false) {
    let out = '';
    const limit = Math.max(0, Math.min(255, Number.isFinite(max) ? Math.floor(max) : 255));
    let source = String(text ?? '');
    if (multiline) source = source.replace(/\r\n?/g, '\n');
    for (const ch of source) {
      if (out.length >= limit) break;
      const code = ch.codePointAt(0);
      if (code >= 0x20 && code <= 0x7e) out += ch;
      else if (multiline && ch === '\n') out += ch;
      else if (ch === '\t' || ch === '\n' || ch === '\r') out += ' ';
      else if (TRANSLIT[ch] !== undefined) out += TRANSLIT[ch];
      else {
        const base = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
        out += base && /^[\x20-\x7e]+$/.test(base) ? base : '?';
      }
    }
    return out.slice(0, limit);
  }

  // ---- Bytes ---------------------------------------------------------------------------------------------
  function toHex(bytes) {
    let out = '';
    for (const byte of bytes) out += (byte & 0xff).toString(16).padStart(2, '0');
    return out;
  }
  function fromHex(text) {
    const hex = String(text ?? '').trim();
    if (hex.length % 2 || /[^0-9a-f]/i.test(hex)) throw new Error(`Not a hex byte string: "${hex.slice(0, 40)}"`);
    const out = new Uint8Array(hex.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return out;
  }
  const asBytes = value => typeof value === 'string' ? fromHex(value) : value instanceof Uint8Array ? value : Uint8Array.from(value || []);

  // ---- Encoding ------------------------------------------------------------------------------------------
  function writeScalar(out, type, value, where) {
    const [size, min, max] = SCALARS[type];
    const number = value === undefined || value === null || value === false ? 0 : value === true ? 1 : Number(value);
    if (!Number.isFinite(number)) throw new TypeError(`${where}: ${JSON.stringify(value)} is not a number (${type})`);
    const n = Math.round(number);
    if (n < min || n > max) throw new RangeError(`${where}: ${n} does not fit ${type} (${min}..${max})`);
    let v = n < 0 ? n + 2 ** (size * 8) : n;
    for (let i = 0; i < size; i++) { out.push(v % 256); v = Math.floor(v / 256); }
  }
  function writeValue(out, type, value, where, limitKey) {
    if (SCALARS[type]) return writeScalar(out, type, value, where);
    if (type === 'str') {
      const text = sanitize(value, STRING_LIMITS[limitKey] ?? 255, !!MULTILINE[limitKey]);
      out.push(text.length);
      for (let i = 0; i < text.length; i++) out.push(text.charCodeAt(i));
      return;
    }
    if (type === 'bytes') {
      const bytes = value === undefined || value === null ? [] : typeof value === 'string' ? fromHex(value) : value;
      for (const byte of bytes) {
        if (!Number.isInteger(byte) || byte < 0 || byte > 255) throw new RangeError(`${where}: byte ${byte} is not 0..255`);
        out.push(byte);
      }
      return;
    }
    if (type.endsWith('[]')) {
      const element = type.slice(0, -2), list = value === undefined || value === null ? [] : value;
      if (!Array.isArray(list)) throw new TypeError(`${where}: expected an array (${type})`);
      if (list.length > 255) throw new RangeError(`${where}: ${list.length} elements; at most 255 fit ${type}`);
      out.push(list.length);
      list.forEach((item, index) => writeValue(out, element, item, `${where}[${index}]`, DEF.structs[element] ? element : limitKey));
      return;
    }
    const struct = DEF.structs[type];
    if (!struct) throw new Error(`${where}: unknown type ${type}`);
    const object = value || {};
    for (const [field, fieldType] of struct) writeValue(out, fieldType, object[field], `${where}.${field}`, `${type}.${field}`);
  }
  /** encode(name, object) -> Uint8Array of msgId + payload. Missing fields are 0, '' or empty. */
  function encode(name, object = {}) {
    const message = byName[name];
    if (!message) throw new Error(`Unknown message ${name}`);
    const out = [message.id];
    for (const [field, type] of message.fields) writeValue(out, type, object[field], `${name}.${field}`, `${name}.${field}`);
    return Uint8Array.from(out);
  }

  // ---- Decoding ------------------------------------------------------------------------------------------
  class Reader {
    constructor(bytes, name) { this.bytes = bytes; this.at = 0; this.name = name; }
    need(count, field) {
      if (this.at + count > this.bytes.length) {
        throw new Error(`${this.name}: truncated payload: "${field}" needs ${count} byte${count === 1 ? '' : 's'} at offset ${this.at - 1}, `
            + `only ${Math.max(0, this.bytes.length - this.at)} left`);
      }
    }
    scalar(type, field) {
      const [size, min] = SCALARS[type];
      this.need(size, field);
      let v = 0;
      for (let i = size - 1; i >= 0; i--) v = v * 256 + this.bytes[this.at + i];
      this.at += size;
      return min < 0 && v >= 2 ** (size * 8 - 1) ? v - 2 ** (size * 8) : v;
    }
  }
  function readValue(reader, type, field) {
    if (SCALARS[type]) return reader.scalar(type, field);
    if (type === 'str') {
      const length = reader.scalar('u8', field);
      reader.need(length, field);
      let text = '';
      for (let i = 0; i < length; i++) text += String.fromCharCode(reader.bytes[reader.at + i]);
      reader.at += length;
      return text;
    }
    if (type === 'bytes') { const rest = reader.bytes.slice(reader.at); reader.at = reader.bytes.length; return Uint8Array.from(rest); }
    if (type.endsWith('[]')) {
      const element = type.slice(0, -2), count = reader.scalar('u8', field), list = [];
      for (let i = 0; i < count; i++) list.push(readValue(reader, element, `${field}[${i}]`));
      return list;
    }
    const struct = DEF.structs[type];
    if (!struct) throw new Error(`${reader.name}: unknown type ${type}`);
    const object = {};
    for (const [name, fieldType] of struct) object[name] = readValue(reader, fieldType, `${field}.${name}`);
    return object;
  }
  /** decode(bytes | hex) -> { id, name, ...fields, $id, $name }. A field called id or name (PROJECT.name, COMMAND.id,
      DIALOG.id, ...) wins over the message's own, so $id and $name always give the message. Trailing bytes are
      ignored (newer minor versions add fields at the end); a payload that ends inside a field throws. An unknown id
      gives { id, name: null, $id, $name: null, payload }. */
  function decode(input) {
    const bytes = asBytes(input);
    if (!bytes.length) throw new Error('Empty message: no message id');
    const message = byId[bytes[0]];
    if (!message) return { id: bytes[0], name: null, $id: bytes[0], $name: null, payload: Uint8Array.from(bytes.slice(1)) };
    const reader = new Reader(bytes, message.name), fields = {};
    reader.at = 1;
    for (const [field, type] of message.fields) fields[field] = readValue(reader, type, field);
    return { id: message.id, name: message.name, ...fields, $id: message.id, $name: message.name };
  }

  // ---- PATTERN_CELLS data (PROTOCOL.md section 5) ---------------------------------------------------------
  const BIT = enums.CellBits;
  const CELL_FIELDS = [[BIT.NOTE, 'note', ['u8']], [BIT.INSTR, 'instr', ['u16']], [BIT.FX1, 'fx1', ['u8', 'i16']],
    [BIT.FX2, 'fx2', ['u8', 'i16']], [BIT.VEL, 'vel', ['u8']], [BIT.MICRO, 'micro', ['u8']]];
  /** The mask of a cell object { note?, instr?, fx1Type?, fx1Value?, fx2Type?, fx2Value?, vel?, micro?, extra? }. */
  function cellMask(cell) {
    if (!cell) return 0;
    let mask = 0;
    if (cell.note !== undefined && cell.note !== null) mask |= BIT.NOTE;
    if (cell.instr !== undefined && cell.instr !== null) mask |= BIT.INSTR;
    if (cell.fx1Type !== undefined && cell.fx1Type !== null) mask |= BIT.FX1;
    if (cell.fx2Type !== undefined && cell.fx2Type !== null) mask |= BIT.FX2;
    if (cell.vel !== undefined && cell.vel !== null) mask |= BIT.VEL;
    if (cell.micro !== undefined && cell.micro !== null) mask |= BIT.MICRO;
    if (cell.extra) mask |= BIT.EXTRA;
    return mask;
  }
  /** One non-empty cell: mask byte + its fields. */
  function encodeCell(cell, where = 'cell') {
    const mask = cellMask(cell), out = [mask];
    if (mask & BIT.NOTE) writeScalar(out, 'u8', cell.note, `${where}.note`);
    if (mask & BIT.INSTR) writeScalar(out, 'u16', cell.instr, `${where}.instr`);
    if (mask & BIT.FX1) { writeScalar(out, 'u8', cell.fx1Type, `${where}.fx1Type`); writeScalar(out, 'i16', cell.fx1Value, `${where}.fx1Value`); }
    if (mask & BIT.FX2) { writeScalar(out, 'u8', cell.fx2Type, `${where}.fx2Type`); writeScalar(out, 'i16', cell.fx2Value, `${where}.fx2Value`); }
    if (mask & BIT.VEL) writeScalar(out, 'u8', cell.vel, `${where}.vel`);
    if (mask & BIT.MICRO) writeScalar(out, 'u8', cell.micro, `${where}.micro`);
    return out;
  }
  function pushRun(out, count) {
    // One empty cell is a 0 mask; longer runs are RUN bytes of up to 127 cells each.
    while (count > 0) {
      if (count === 1) { out.push(0); return; }
      const n = Math.min(127, count);
      out.push(BIT.RUN | n);
      count -= n;
    }
  }
  /** rows: an array of rows, each an array of trackCount cells (object or null). Empty cells across row ends
      are one run. Returns the data bytes as a plain array. */
  function encodeCells(rows) {
    const out = [];
    let empty = 0;
    rows.forEach((row, r) => row.forEach((cell, t) => {
      if (!cellMask(cell)) { empty++; return; }
      pushRun(out, empty); empty = 0;
      for (const byte of encodeCell(cell, `row ${r} track ${t}`)) out.push(byte);
    }));
    pushRun(out, empty);
    return out;
  }
  /** data -> rows (rowCount arrays of trackCount cells, null when empty). Throws when the data does not describe
      exactly rowCount * trackCount cells or ends inside a cell. */
  function decodeCells(input, rowCount, trackCount) {
    const bytes = asBytes(input), total = rowCount * trackCount, cells = [], reader = new Reader(bytes, 'PATTERN_CELLS.data');
    while (reader.at < bytes.length) {
      const head = bytes[reader.at++];
      if (head & BIT.RUN) {
        const count = head & 0x7f;
        if (!count) throw new Error('PATTERN_CELLS.data: a run of 0 cells');
        for (let i = 0; i < count; i++) cells.push(null);
      } else if (!head) cells.push(null);
      else {
        const cell = {};
        if (head & BIT.NOTE) cell.note = reader.scalar('u8', 'note');
        if (head & BIT.INSTR) cell.instr = reader.scalar('u16', 'instr');
        if (head & BIT.FX1) { cell.fx1Type = reader.scalar('u8', 'fx1Type'); cell.fx1Value = reader.scalar('i16', 'fx1Value'); }
        if (head & BIT.FX2) { cell.fx2Type = reader.scalar('u8', 'fx2Type'); cell.fx2Value = reader.scalar('i16', 'fx2Value'); }
        if (head & BIT.VEL) cell.vel = reader.scalar('u8', 'vel');
        if (head & BIT.MICRO) cell.micro = reader.scalar('u8', 'micro');
        if (head & BIT.EXTRA) cell.extra = true;
        cells.push(cell);
      }
      if (cells.length > total) throw new Error(`PATTERN_CELLS.data describes more than ${rowCount} x ${trackCount} cells`);
    }
    if (cells.length !== total) throw new Error(`PATTERN_CELLS.data describes ${cells.length} cells, expected ${rowCount} x ${trackCount} = ${total}`);
    const rows = [];
    for (let r = 0; r < rowCount; r++) rows.push(cells.slice(r * trackCount, (r + 1) * trackCount));
    return rows;
  }

  /* PATTERN_HITS data (protocol 1.5): per row ceil(trackCount / 4) bytes; track t of the row in bits 2 (t % 4) ..
     2 (t % 4) + 1 of byte t >> 2, a Hit code (NONE, NOTE, OFF, OTHER). */
  const hitRowBytes = trackCount => (trackCount + 3) >> 2;
  /** rows: an array of rows, each an array of trackCount Hit codes (0..3). Returns the data bytes as a plain array. */
  function encodeHits(rows, trackCount) {
    const per = hitRowBytes(trackCount), out = new Array(rows.length * per).fill(0);
    rows.forEach((row, r) => {
      if (row.length !== trackCount) throw new Error(`PATTERN_HITS row ${r}: ${row.length} codes, expected ${trackCount}`);
      row.forEach((code, t) => {
        if (!Number.isInteger(code) || code < 0 || code > 3) throw new Error(`PATTERN_HITS row ${r} track ${t}: code ${code}`);
        out[r * per + (t >> 2)] |= code << (2 * (t & 3));
      });
    });
    return out;
  }
  /** data -> rows (rowCount arrays of trackCount Hit codes). Throws unless the data is exactly rowCount rows. */
  function decodeHits(input, rowCount, trackCount) {
    const bytes = asBytes(input), per = hitRowBytes(trackCount);
    if (bytes.length !== rowCount * per) throw new Error(`PATTERN_HITS.data is ${bytes.length} bytes, expected ${rowCount} x ${per}`);
    const rows = [];
    for (let r = 0; r < rowCount; r++) {
      const row = [];
      for (let t = 0; t < trackCount; t++) row.push((bytes[r * per + (t >> 2)] >> (2 * (t & 3))) & 3);
      rows.push(row);
    }
    return rows;
  }

  /* PATTERN_NOTES data (protocol 1.6): one OverviewNote byte per track and row, rows first: the note 0..127, 128 +
     note for a step with more note columns (EXTRA .. EXTRA_MAX: notes 0..123), OTHER (content but no note), CUT, OFF,
     NONE (empty). */
  /** rows: an array of rows, each an array of trackCount bytes (0..255). Returns the data bytes as a plain array. */
  function encodeNotes(rows, trackCount) {
    const out = [];
    rows.forEach((row, r) => {
      if (row.length !== trackCount) throw new Error(`PATTERN_NOTES row ${r}: ${row.length} bytes, expected ${trackCount}`);
      row.forEach((value, t) => {
        if (!Number.isInteger(value) || value < 0 || value > 255) throw new Error(`PATTERN_NOTES row ${r} track ${t}: byte ${value}`);
        out.push(value);
      });
    });
    return out;
  }
  /** data -> rows (rowCount arrays of trackCount bytes). Throws unless the data is exactly rowCount rows. */
  function decodeNotes(input, rowCount, trackCount) {
    const bytes = asBytes(input);
    if (bytes.length !== rowCount * trackCount) throw new Error(`PATTERN_NOTES.data is ${bytes.length} bytes, expected ${rowCount} x ${trackCount}`);
    const rows = [];
    for (let r = 0; r < rowCount; r++) rows.push(Array.from(bytes.slice(r * trackCount, (r + 1) * trackCount)));
    return rows;
  }

  return {
    DEF, version: DEF.version, limits, enums, ids, messages: byName, byId, STRING_LIMITS, MULTILINE,
    encode, decode, toHex, fromHex, sanitize, cellMask, encodeCell, encodeCells, decodeCells,
    hitRowBytes, encodeHits, decodeHits, encodeNotes, decodeNotes,
    /** Hex of encode(name, object): what polyend.send takes. */
    hex: (name, object) => toHex(encode(name, object))
  };
}

// JSON with every object or array that fits in the line width on one line.
function format(value, indent = '  ', width = 116) {
  const flat = JSON.stringify(value);
  if (value === null || typeof value !== 'object' || indent.length + flat.length <= width) return flat;
  const inner = indent + '  ';
  const items = Array.isArray(value)
    ? value.map(item => inner + format(item, inner, width))
    : Object.entries(value).map(([key, item]) => `${inner}${JSON.stringify(key)}: ${format(item, inner, width)}`);
  return `${Array.isArray(value) ? '[' : '{'}\n${items.join(',\n')}\n${indent}${Array.isArray(value) ? ']' : '}'}`;
}

function generate() {
  const def = JSON.parse(fs.readFileSync(SOURCE, 'utf8'));
  const data = format(def);
  return `/* GENERATED by scripts/polyend-protocol.mjs from docs/polyend/protocol.json: do not edit by hand.
   Run \`node scripts/polyend-protocol.mjs\` after changing protocol.json; \`--check\` fails while this file is stale.

   Polyend Tracker controller link, protocol ${def.version.major}.${def.version.minor} (docs/polyend/PROTOCOL.md): the definition as
   data and a generic codec driven by it. window.STPolyendProtocol (module.exports in Node):
     encode(name, object) -> Uint8Array (msgId + payload)     decode(bytes | hex) -> { id, name, ...fields }
     hex(name, object), toHex(bytes), fromHex(text)          sanitize(text, max, multiline): printable ASCII, cut to max
     encodeCells(rows) / decodeCells(data, rowCount, trackCount): PATTERN_CELLS data with runs of empty cells
     encodeHits(rows, trackCount) / decodeHits(data, rowCount, trackCount): PATTERN_HITS data, 2 bits per track
     encodeNotes(rows, trackCount) / decodeNotes(data, rowCount, trackCount): PATTERN_NOTES data, a byte per track
     enums, ids, messages, limits, DEF */
(() => {
  'use strict';
  const DEF = ${data};
  const api = (${codec.toString()})(DEF);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.STPolyendProtocol = api;
})();
`;
}

const text = generate();
if (process.argv.includes('--check')) {
  const current = fs.existsSync(TARGET) ? fs.readFileSync(TARGET, 'utf8') : '';
  if (current !== text) {
    console.error('ui/polyend-protocol.js is stale: run node scripts/polyend-protocol.mjs');
    process.exit(1);
  }
  console.log('ui/polyend-protocol.js is up to date');
} else {
  fs.writeFileSync(TARGET, text);
  console.log(`wrote ${path.relative(ROOT, TARGET)}`);
}
