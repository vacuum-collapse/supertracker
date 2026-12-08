'use strict';
// Polyend Tracker controller, Pattern screen (ui/polyend-pattern.js): FX table and unit conversions, cell mapping,
// the pattern window stream (PATTERN_BEGIN / CELLS / END, runs, the 2048-byte limit, row diffs), cursor sync without
// echo, STEP_WRITE gestures, every RANGE_OP, FILL, PATTERN_OP, TRACK_OP and refused plug-in locks. The fake device
// keeps the window cache the firmware keeps; after every edit it must show exactly the host's cells.
const assert = require('node:assert/strict');
const { session, plain, DEVICE, DEVICE_0_1_2, DEVICE_0_1_6, DEVICE_0_1_7 } = require('./polyend_fake_device');
const tests = [], test = (name, run) => tests.push({ name, run });
const NONE = 0xffff;

async function viewing(trackCount = 8, trackStart = 0, device = null) {
  const h = session(), dev = await h.connect(device ? { device } : {});
  await dev.send('VIEW_PATTERN', { patternId: NONE, trackStart, trackCount });
  h.E = h.proto.enums; h.B = h.E.CellBits;
  return { h, dev };
}
/** The device's window equals the host's cells, cell by cell. */
function mirrors(h, dev, message = 'device shows the host cells') {
  const w = dev.window, pat = h.state.project.patterns.find(item => item.id === w.patternId);
  assert.ok(w && w.ended, 'a complete window');
  assert.equal(w.length, pat.length, 'length');
  for (let r = 0; r < pat.length; r++) for (let t = w.trackStart; t < w.trackStart + w.trackCount; t++) {
    assert.deepEqual(plain(dev.cell(t, r)), plain(h.PT.stepToCell(pat.steps[t][r])), `${message}: track ${t} row ${r}`);
  }
  assert.deepEqual(dev.errors, []);
}
const write = (track, row, fields) => ({ track, row, setMask: 0, clearMask: 0, note: 0, instr: 0, fx1Type: 0, fx1Value: 0, fx2Type: 0, fx2Value: 0, vel: 0, micro: 0, ...fields });
function clearPattern(h, pat = h.ST.pattern()) { pat.steps = pat.steps.map(steps => steps.map(() => null)); }

test('FX table: stock letters, device ranges, and every device value survives device -> host -> device', () => {
  const h = session(), PT = h.PT;
  const letters = Object.fromEntries(PT.FX_TABLE.map(entry => [entry.key, entry.letter]));
  assert.deepEqual(letters, { volume: 'V', pan: 'P', pitch: 'U', cutoff: 'L', resonance: 'Q', delay: 's', reverb: 't', probability: 'C', ratchet: 'R',
    reverse: 'r', offset: 'o', glide: 'G', microtiming: 'm', arpeggio: 'A', slice: 'S', position: 'p', plugin: 'X',
    lowpass: 'F', highpass: 'H', bandpass: 'B', finetune: 'f', drive: 'D', bitDepth: 'b', slide: 'u', fade: 'z', portamento: 'g', lfoRate: 'y', lfo2Rate: 'Y' });
  const F = h.proto.enums.FxFormat;
  for (const [key, format] of [['pan', F.SIGNED], ['pitch', F.SIGNED], ['glide', F.SIGNED], ['reverse', F.DIRECTION], ['arpeggio', F.HEX], ['volume', F.INT]]) assert.equal(PT.FX_BY_KEY.get(key).format, format, key);
  assert.equal(new Set(PT.FX_TABLE.map(entry => entry.type)).size, PT.FX_TABLE.length, 'unique wire types');
  for (const key of Object.keys(h.ST.FX)) assert.ok(PT.FX_BY_KEY.has(key), `every app effect has a device entry: ${key}`);
  for (const entry of PT.FX_TABLE) {
    for (let d = entry.min; d <= entry.max; d++) {
      const host = PT.fxToHost(entry.key, d);
      if (entry.key !== 'plugin') { const [min, max] = h.ST.FX[entry.key]; assert.ok(host >= min - 1e-9 && host <= max + 1e-9, `${entry.key} ${d} -> ${host} in the app range`); }
      assert.equal(PT.fxToDevice(entry.key, host), d, `${entry.key}: ${d} -> ${host} -> back`);
    }
  }
  // Host values map to the nearest device unit.
  assert.equal(PT.fxToDevice('volume', .5), 50); assert.equal(PT.fxToDevice('pan', -1), -50); assert.equal(PT.fxToDevice('pan', .3), 15);
  assert.equal(PT.fxToDevice('cutoff', 20), 0); assert.equal(PT.fxToDevice('cutoff', 20000), 100); assert.equal(PT.fxToDevice('cutoff', 632), 50);
  assert.equal(PT.fxToHost('cutoff', 50), 632); assert.equal(PT.fxToDevice('resonance', .95), 100); assert.equal(PT.fxToDevice('microtiming', .25), 25);
  assert.equal(PT.fxToDevice('probability', .5), 50); assert.equal(PT.fxToDevice('ratchet', 3), 3); assert.equal(PT.fxToDevice('arpeggio', 0x37), 0x37);
  assert.equal(PT.fxToDevice('volume', 7), 200, 'clamped'); assert.equal(PT.fxToDevice('volume', 1), 100); assert.equal(PT.fxToHost('volume', 150), 1.5);
});

test('cells: note, OFF, CUT, none, instrument, velocity, micro-timing, effects and EXTRA both ways', () => {
  const h = session(), PT = h.PT, N = h.proto.enums.Note, B = h.proto.enums.CellBits;
  assert.equal(PT.stepToCell(null), null);
  assert.equal(PT.stepToCell({ note: -3 }), null);
  assert.deepEqual(plain(PT.stepToCell({ note: 60, instrument: 2, velocity: 90, gate: 0 })), { note: 60, instr: 2, vel: 90 });
  assert.deepEqual(plain(PT.stepToCell({ note: 60 })), { note: 60, vel: 100 }, 'velocity is always there with a note');
  assert.deepEqual(plain(PT.stepToCell({ note: -1, instrument: 1, velocity: 100 })), { note: N.OFF, instr: 1 });
  assert.deepEqual(plain(PT.stepToCell({ note: -2 })), { note: N.CUT });
  assert.deepEqual(plain(PT.stepToCell({ note: 60, instrument: -1, velocity: 100, delay: .25 })), { note: 60, vel: 100, micro: 25 }, 'instrument -1 is absent');
  assert.deepEqual(plain(PT.stepToCell({ note: 48, instrument: 0, velocity: 100, chord: [0, 4, 7] })), { note: 48, instr: 0, vel: 100, extra: true });
  assert.deepEqual(plain(PT.stepToCell({ note: 48, instrument: 0, velocity: 100, columns: [null, { note: 52 }] })), { note: 48, instr: 0, vel: 100, extra: true });
  assert.deepEqual(plain(PT.stepToCell({ note: -3, fx1: { type: 'pan', value: -.5 }, fx2: { type: 'plugin', instanceID: 'a', address: '3', name: 'Cut', value: .25 } })),
      { fx1Type: PT.FX_BY_KEY.get('pan').type, fx1Value: -25, fx2Type: PT.locks.wireType('a', '3'), fx2Value: 25 });
  // Device -> host.
  const p = h.state.project;
  h.state.instrument = 3; h.state.keyVelocity = 77;
  const created = PT.writeCell(p, null, write(0, 0, { setMask: B.NOTE, note: 64 }));
  assert.deepEqual(plain(created), { note: 64, instrument: 3, velocity: 77, gate: 0 }, 'a new note takes the current instrument and velocity');
  const off = PT.writeCell(p, null, write(0, 0, { setMask: B.NOTE, note: N.OFF }));
  assert.equal(off.note, -1); assert.equal(PT.writeCell(p, null, write(0, 0, { setMask: B.NOTE, note: N.CUT })).note, -2);
  const full = PT.writeCell(p, { note: 60, instrument: 0, velocity: 100, gate: 0 }, write(0, 0, { setMask: B.INSTR | B.VEL | B.MICRO | B.FX1, instr: 2, vel: 30, micro: 40, fx1Type: PT.FX_BY_KEY.get('ratchet').type, fx1Value: 4 }));
  assert.deepEqual(plain(full), { note: 60, instrument: 2, velocity: 30, gate: 0, delay: .4, fx1: { type: 'ratchet', value: 4 } });
  const cleared = PT.writeCell(p, full, write(0, 0, { clearMask: B.NOTE | B.FX1 }));
  assert.equal(cleared, null, 'clearing the note and the only effect empties the step');
  assert.deepEqual(plain(PT.writeCell(p, full, write(0, 0, { clearMask: B.MICRO | B.FX1 }))), { note: 60, instrument: 2, velocity: 30, gate: 0 });
  const chord = PT.writeCell(p, { note: 48, instrument: 0, velocity: 100, chord: [0, 4, 7] }, write(0, 0, { setMask: B.NOTE, note: 50 }));
  assert.deepEqual(plain(chord.chord), [0, 4, 7], 'a chord stays with its note');
});

test('PATTERN_BEGIN / CELLS / END: the cursor rows first, then the rest; the device ends with the host\'s window', async () => {
  const { h, dev } = await viewing(8);
  const batch = dev.batches.at(-1).map(message => message.$name);
  assert.equal(batch[0], 'PATTERN_BEGIN'); assert.equal(batch.at(-1), 'PATTERN_END');
  const cells = dev.batches.at(-1).filter(message => message.$name === 'PATTERN_CELLS');
  assert.ok(cells[0].rowStart <= h.state.row && cells[0].rowStart + cells[0].rowCount > h.state.row, 'first rows hold the cursor');
  assert.equal(dev.window.trackCount, 8, 'the window is clamped to the 8 tracks');
  mirrors(h, dev);
  // The device cursor further down: those rows come first in a new stream.
  await dev.send('CURSOR', { patternId: h.ST.pattern().id, track: 0, row: 40, column: 0, flags: 0, selTrack0: NONE });
  await dev.send('VIEW_PATTERN', { patternId: NONE, trackStart: 2, trackCount: 4 });
  const first = dev.batches.at(-1).find(message => message.$name === 'PATTERN_CELLS');
  assert.ok(first.rowStart <= 40 && first.rowStart + first.rowCount > 40);
  assert.equal(dev.window.trackStart, 2); assert.equal(dev.window.trackCount, 4);
  mirrors(h, dev);
});

test('a 256-row, 16-track pattern full of data streams in messages of at most 2048 bytes, runs across rows', async () => {
  const h = session(), p = h.state.project, pat = h.ST.pattern();
  h.ST.mutate('tracks', q => { for (let i = 0; i < 8; i++) h.app.appendInstrumentTrack(q, 0, `X${i}`); });
  h.ST.mutate('long', q => {
    const target = q.patterns.find(item => item.id === pat.id);
    target.length = 256;
    target.steps = q.tracks.map((_, t) => Array.from({ length: 256 }, (_, r) => (r + t) % 5 === 4 ? null
      : { note: 24 + (r + t) % 90, instrument: t % 8, velocity: 1 + (r * 7) % 127, gate: 0, delay: r % 3 ? .1 : 0,
        fx1: { type: 'pan', value: ((r % 21) - 10) / 10 }, fx2: { type: 'cutoff', value: 200 + r * 10 }, ...(r % 11 === 0 ? { chord: [0, 3, 7] } : {}) }));
    // Empty rows 200..230: runs that cross row ends.
    for (const steps of target.steps) for (let r = 200; r <= 230; r++) steps[r] = null;
  });
  const dev = await h.connect();
  await dev.send('VIEW_PATTERN', { patternId: NONE, trackStart: 0, trackCount: 16 });
  const cells = dev.batches.at(-1).filter(message => message.$name === 'PATTERN_CELLS');
  assert.ok(cells.length > 2, `several messages (${cells.length})`);
  for (const message of cells) assert.ok(h.proto.encode('PATTERN_CELLS', message).length - 1 <= 2048, 'payload within 2048');
  const across = cells.find(message => message.rowStart <= 200 && message.rowStart + message.rowCount > 231);
  assert.ok(across, 'one message covers the empty rows');
  const data = [...across.data], at = data.findIndex((byte, i) => byte === 0xff && data[i + 1] === 0xff && data[i + 2] === 0xff);
  assert.ok(at >= 0, 'the 31 empty rows (496 cells) are a few run bytes of 127 cells');
  assert.equal(dev.window.trackCount, 16); assert.equal(dev.window.length, 256);
  mirrors(h, dev);
  void p;
});

test('after an edit on the Mac only the changed rows are sent', async () => {
  const { h, dev } = await viewing(8);
  const mark = dev.log.length;
  h.ST.mutate('mac edit', q => { const pat = q.patterns.find(item => item.id === q.activePattern); pat.steps[1][5] = { note: 70, instrument: 1, velocity: 50, gate: 0 }; pat.steps[3][9] = { note: 30, instrument: 0, velocity: 100, gate: 0 }; });
  h.emit('status', {}); await h.settle();
  const cells = dev.sent('PATTERN_CELLS', mark);
  assert.deepEqual(cells.map(message => [message.rowStart, message.rowCount]), [[5, 1], [9, 1]]);
  assert.equal(dev.sent('PATTERN_BEGIN', mark).length, 0);
  mirrors(h, dev);
  // Nothing more when nothing changed.
  const mark2 = dev.log.length; h.emit('status', {}); await h.settle();
  assert.equal(dev.sent('PATTERN_CELLS', mark2).length, 0);
});

test('a new PATTERN_BEGIN when the followed pattern, its length or the window\'s tracks change', async () => {
  const { h, dev } = await viewing(8);
  const rev = dev.window.rev, other = h.state.project.patterns[1].id;
  h.ST.selectPattern(other); h.emit('status', {}); await h.settle();
  assert.equal(dev.window.patternId, other); assert.ok(dev.window.rev !== rev); mirrors(h, dev, 'other pattern');
  const rev2 = dev.window.rev;
  h.ST.mutate('len', q => { const pat = q.patterns.find(item => item.id === other); pat.length = 32; pat.steps.forEach(steps => { steps.length = 32; }); });
  h.emit('status', {}); await h.settle();
  assert.equal(dev.window.length, 32); assert.ok(dev.window.rev !== rev2);
  const rev3 = dev.window.rev;
  h.ST.mutate('reorder', q => { q.tracks.splice(0, 0, q.tracks.splice(2, 1)[0]); q.patterns.forEach(pat => pat.steps.splice(0, 0, pat.steps.splice(2, 1)[0])); });
  h.emit('status', {}); await h.settle();
  assert.ok(dev.window.rev !== rev3, 'reordered tracks'); mirrors(h, dev, 'reordered');
  // Cells of an old rev are dropped by the device.
  assert.equal(dev.dropped, 0);
});

test('undo / redo of a step edit is not a project load: only the changed row, no PATTERN_BEGIN, nothing else resent', async () => {
  const { h, dev } = await viewing(8), B = h.B, id = h.ST.pattern().id, before = h.step(2, 5)?.note ?? null;
  await dev.send('STEP_WRITE', { patternId: id, gesture: 0, cells: [write(2, 5, { setMask: B.NOTE, note: before === 72 ? 73 : 72 })] });
  const edited = h.step(2, 5).note;
  const rev = dev.window.rev;
  for (const redo of [false, true]) {
    const mark = dev.log.length;
    h.app.applyUndo(redo); await h.settle();
    assert.equal(h.step(2, 5)?.note ?? null, redo ? edited : before);
    const sent = dev.log.slice(mark).map(message => message.$name);
    assert.equal(dev.sent('PATTERN_BEGIN', mark).length, 0, `${redo ? 'redo' : 'undo'}: no PATTERN_BEGIN`);
    assert.deepEqual(dev.sent('PATTERN_CELLS', mark).map(message => [message.rowStart, message.rowCount]), [[5, 1]], 'the changed row only');
    for (const name of ['FX_TABLE', 'SCALES', 'TRACKS', 'INSTRUMENTS', 'SONG', 'PAD_MAP', 'PATTERN_END']) assert.ok(!sent.includes(name), `${name} not resent: ${sent}`);
    assert.ok(sent.length <= 4, `a few messages: ${sent}`);
    assert.equal(dev.window.rev, rev);
    mirrors(h, dev, redo ? 'after redo' : 'after undo');
  }
});

test('undo of a length change or of a track add / remove sends a new PATTERN_BEGIN; the device shows the host\'s window', async () => {
  const { h, dev } = await viewing(16), O = h.E.PatternOp, id = h.ST.pattern().id;
  await dev.send('PATTERN_OP', { op: O.SET_LENGTH, patternId: id, arg: 32 });
  assert.equal(dev.window.length, 32);
  let mark = dev.log.length;
  h.app.applyUndo(); await h.settle();
  assert.equal(dev.sent('PATTERN_BEGIN', mark).length, 1, 'length undone: PATTERN_BEGIN');
  assert.equal(dev.window.length, h.ST.pattern().length); mirrors(h, dev, 'length undone');
  const tracks = h.state.project.tracks.length;
  await dev.send('TRACK_OP', { op: h.E.TrackOp.ADD, track: 0xffff });
  assert.equal(h.state.project.tracks.length, tracks + 1); assert.equal(dev.window.trackCount, tracks + 1);
  mark = dev.log.length;
  h.app.applyUndo(); await h.settle();
  assert.equal(dev.sent('PATTERN_BEGIN', mark).length, 1, 'track add undone: PATTERN_BEGIN');
  assert.equal(dev.window.trackCount, tracks); mirrors(h, dev, 'track add undone');
  await dev.send('TRACK_OP', { op: h.E.TrackOp.DELETE, track: 3 });
  assert.equal(dev.window.trackCount, tracks - 1);
  mark = dev.log.length;
  h.app.applyUndo(); await h.settle();
  assert.equal(dev.sent('PATTERN_BEGIN', mark).length, 1, 'track removal undone: PATTERN_BEGIN');
  assert.equal(dev.window.trackCount, tracks); mirrors(h, dev, 'track removal undone');
});

test('COMMAND undo from the device behaves the same: the changed row only', async () => {
  const { h, dev } = await viewing(8), B = h.B, id = h.ST.pattern().id;
  await dev.send('STEP_WRITE', { patternId: id, gesture: 0, cells: [write(1, 9, { setMask: B.NOTE, note: 50 })] });
  const mark = dev.log.length;
  await dev.send('COMMAND', { id: 'undo' }); await h.settle();
  assert.notEqual(h.step(1, 9)?.note, 50, 'undone');
  assert.equal(dev.sent('PATTERN_BEGIN', mark).length, 0);
  assert.deepEqual(dev.sent('PATTERN_CELLS', mark).map(message => [message.rowStart, message.rowCount]), [[9, 1]]);
  mirrors(h, dev, 'after COMMAND undo');
});

test('a real project load still resends everything: the global resources and a new PATTERN_BEGIN', async () => {
  const { h, dev } = await viewing(8);
  const rev = dev.window.rev, mark = dev.log.length;
  h.state.project = h.ST.demoProject(); h.ST.normalize(h.state.project);
  h.API.event('project.loaded', {}); await h.settle();
  const sent = dev.log.slice(mark).map(message => message.$name);
  for (const name of ['FX_TABLE', 'SCALES', 'PROJECT', 'TRACKS', 'INSTRUMENTS', 'PATTERNS', 'SONG', 'PAD_MAP', 'PATTERN_BEGIN', 'PATTERN_END']) assert.ok(sent.includes(name), `${name} in ${sent}`);
  assert.notEqual(dev.window.rev, rev);
  mirrors(h, dev, 'after load');
});

test('SCALES: index 0 is "No scale", then the app\'s scales; FILL.param indexes the same list', async () => {
  const { h, dev } = await viewing(8), E = h.E, PT = h.PT, id = h.ST.pattern().id;
  const list = PT.scaleList();
  assert.equal(dev.scales[0], 'No scale'); assert.equal(list[0].key, null);
  assert.ok(!list.some(entry => entry.key === 'chromatic'), 'chromatic is "No scale"');
  assert.deepEqual(plain(dev.scales), plain(list.map(entry => entry.name.slice(0, h.proto.limits.scaleName))));
  assert.ok(dev.scales.every(name => name.length <= 16)); assert.ok(dev.scales.length <= h.proto.limits.maxScales);
  const fill = param => dev.send('FILL', { patternId: id, track0: 0, row0: 0, track1: 0, row1: 11, column: E.FillColumn.NOTE, where: E.FillWhere.NO_NOTE, density: 0, param,
    type: E.FillType.FROM_TO, from: 60, to: 71 });
  const notes = () => Array.from({ length: 12 }, (_, r) => h.step(0, r)?.note ?? null);
  h.state.root = 2;
  clearPattern(h); await fill(0);
  assert.deepEqual(notes(), [60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71], 'entry 0 does not snap');
  const dorian = list.findIndex(entry => entry.key === 'dorian'), intervals = h.ST.scales.dorian;
  assert.ok(dorian > 1, 'a non-trivial index'); assert.equal(dev.scales[dorian], 'Dorian');
  clearPattern(h); await fill(dorian);
  notes().forEach(note => assert.ok(intervals.includes(((note - 2) % 12 + 12) % 12), `${note} in D Dorian`));
  assert.ok(new Set(notes()).size < 12, 'snapped');
  // A changed scale list reaches the device.
  h.ST.scales.testScale = [0, 7];
  try {
    const mark = dev.log.length; h.emit('status', {}); await h.settle();
    assert.equal(dev.sent('SCALES', mark).length >= 1, true); assert.equal(dev.scales.at(-1), 'testScale');
  } finally { delete h.ST.scales.testScale; }
});

test('CURSOR moves the app cursor and selection without an undo step and is not echoed; app moves send CURSOR_SET', async () => {
  const { h, dev } = await viewing(8);
  const C = h.E.Column, id = h.ST.pattern().id, undo = h.state.undo.length;
  const mark = dev.log.length;
  await dev.send('CURSOR', { patternId: id, track: 2, row: 7, column: C.FX1, flags: 1, selTrack0: NONE });
  assert.equal(h.state.track, 2); assert.equal(h.state.row, 7); assert.equal(h.state.column, 3); assert.equal(h.state.selection, null);
  assert.equal(h.state.undo.length, undo); assert.equal(h.PT.device.editMode, true);
  assert.equal(dev.sent('CURSOR_SET', mark).length, 0, 'no echo');
  await dev.send('CURSOR', { patternId: id, track: 3, row: 9, column: C.NOTE, flags: 0, selTrack0: 1, selRow0: 4, selTrack1: 3, selRow1: 9 });
  assert.deepEqual(plain(h.ST.selectedBounds()), { r0: 4, r1: 9, t0: 1, t1: 3 });
  assert.equal(dev.sent('CURSOR_SET', mark).length, 0, 'no echo');
  // The app's cursor moves on the Mac.
  h.state.selection = null; h.state.track = 5; h.state.row = 12; h.state.column = 4;
  h.emit('status', {}); await h.settle();
  const set = dev.sent('CURSOR_SET', mark);
  assert.equal(set.length, 1); assert.deepEqual([set[0].track, set[0].row, set[0].column, set[0].patternId], [5, 12, C.FX2, id]);
  h.emit('status', {}); await h.settle();
  assert.equal(dev.sent('CURSOR_SET', mark).length, 1, 'sent once');
});

test('STEP_WRITE: one undo step per gesture, new notes take the current instrument, the device gets the host\'s cells', async () => {
  const { h, dev } = await viewing(8), B = h.B;
  clearPattern(h); h.state.undo = []; h.emit('status', {}); await h.settle();
  const id = h.ST.pattern().id;
  h.state.instrument = 2; h.state.keyVelocity = 90;
  await dev.send('STEP_WRITE', { patternId: id, gesture: 0, cells: [write(0, 0, { setMask: B.NOTE, note: 60 })] });
  assert.deepEqual(plain(h.step(0, 0)), { note: 60, instrument: 2, velocity: 90, gate: 0 });
  assert.deepEqual(h.undoLabels(), ['Tracker: edit step']);
  // A jog gesture: note up three times, one undo step.
  for (const note of [61, 62, 63]) { h.clock.now += 50; await dev.send('STEP_WRITE', { patternId: id, gesture: 7, cells: [write(0, 0, { setMask: B.NOTE, note })] }); }
  assert.equal(h.step(0, 0).note, 63); assert.equal(h.state.undo.length, 2);
  h.app.applyUndo(); h.emit('status', {}); await h.settle();
  assert.equal(h.step(0, 0).note, 60, 'one undo takes back the whole gesture');
  mirrors(h, dev, 'after undo');
  // Several cells at once (chord entry over tracks), a write that changes nothing adds no step.
  await dev.send('STEP_WRITE', { patternId: id, gesture: 0, cells: [write(1, 4, { setMask: B.NOTE | B.VEL, note: 64, vel: 10 }), write(2, 4, { setMask: B.NOTE, note: 67 })] });
  assert.equal(h.step(1, 4).velocity, 10); assert.equal(h.step(2, 4).note, 67); assert.equal(h.undoLabels().at(-1), 'Tracker: edit 2 steps');
  const steps = h.state.undo.length;
  await dev.send('STEP_WRITE', { patternId: id, gesture: 0, cells: [write(1, 4, { setMask: B.VEL, vel: 10 })] });
  assert.equal(h.state.undo.length, steps, 'no-op write');
  // A refused write (instrument out of range): the device gets the old cell back and a toast.
  dev.window.cells[4][1] = { note: 1 };
  await dev.send('STEP_WRITE', { patternId: id, gesture: 0, cells: [write(1, 4, { setMask: B.INSTR, instr: 99 })] });
  assert.match(dev.lastToast(), /no instrument 100/);
  mirrors(h, dev, 'refused write');
});

test('RANGE_OP: clear, insert / delete rows, transpose, instrument, effects, velocity, micro-timing and invert', async () => {
  const { h, dev } = await viewing(8), B = h.B, R = h.E.RangeOp, PT = h.PT;
  const id = h.ST.pattern().id;
  const op = (fields) => dev.send('RANGE_OP', { patternId: id, track0: 0, row0: 0, track1: 0, row1: 3, columns: 0, arg1: 0, arg2: 0, gesture: 0, ...fields });
  const set = rows => h.ST.mutate('setup', q => { const pat = q.patterns.find(item => item.id === id); clearPattern(h, pat); rows.forEach(([t, r, step]) => { pat.steps[t][r] = step; }); });
  const n = (note, extra = {}) => ({ note, instrument: 0, velocity: 100, gate: 0, ...extra });
  set([[0, 0, n(60, { fx1: { type: 'volume', value: .5 } })], [0, 1, n(62)], [0, 2, n(64, { fx2: { type: 'pan', value: 0 } })], [0, 3, n(65)], [1, 0, n(40)]]);
  h.state.undo = [];

  await op({ op: R.TRANSPOSE, arg1: 12 });
  assert.deepEqual([0, 1, 2, 3].map(r => h.step(0, r).note), [72, 74, 76, 77]); assert.equal(h.step(1, 0).note, 40, 'other tracks untouched');
  await op({ op: R.VELOCITY_DELTA, arg1: -30 });
  assert.equal(h.step(0, 1).velocity, 70);
  await op({ op: R.MICRO_DELTA, arg1: 20, row1: 0 });
  assert.equal(h.step(0, 0).delay, .2);
  await op({ op: R.FX_VALUE_DELTA, arg1: 10, arg2: 0 });
  assert.equal(h.step(0, 0).fx1.value, .6);
  await op({ op: R.SET_FX_VALUE, arg1: -50, arg2: 1 });
  assert.equal(h.step(0, 2).fx2.value, -1);
  await op({ op: R.FX_TYPE_SET, arg1: PT.FX_BY_KEY.get('ratchet').type, arg2: 0 });
  assert.equal(h.step(0, 0).fx1.type, 'ratchet'); assert.equal(h.step(0, 1).fx1.type, 'ratchet', 'non-empty steps of the range get the type');
  await op({ op: R.SET_INSTRUMENT, arg1: 3 });
  assert.equal(h.step(0, 2).instrument, 3);
  await op({ op: R.INSTRUMENT_DELTA, arg1: -1 });
  assert.equal(h.step(0, 2).instrument, 2);
  await op({ op: R.INVERT, columns: B.NOTE });
  assert.deepEqual([0, 1, 2, 3].map(r => h.step(0, r).note), [77, 76, 74, 72]); assert.equal(h.step(0, 0).fx1.type, 'ratchet', 'only the note element moved');
  await op({ op: R.INVERT, columns: 0 });
  assert.deepEqual([0, 1, 2, 3].map(r => h.step(0, r).note), [72, 74, 76, 77], 'whole steps');
  await op({ op: R.CLEAR, columns: B.FX1 | B.FX2, row1: 3 });
  assert.ok(!h.step(0, 0).fx1 && !h.step(0, 2).fx2 && h.step(0, 0).note === 72);
  await op({ op: R.INSERT_ROWS, row0: 1, arg1: 2 });
  assert.equal(h.step(0, 1), null); assert.equal(h.step(0, 3).note, 74); assert.equal(h.step(1, 0).note, 40);
  await op({ op: R.DELETE_ROWS, row0: 1, arg1: 2 });
  assert.equal(h.step(0, 1).note, 74);
  await op({ op: R.CLEAR, columns: 0, track1: 1, row1: 0 });
  assert.equal(h.step(0, 0), null); assert.equal(h.step(1, 0), null);
  const labels = h.undoLabels();
  assert.ok(labels.every(label => label.startsWith('Tracker: ')), labels.join(', '));
  assert.equal(labels.length, 14, 'one step per op');
  mirrors(h, dev);
});

test('RANGE_OP copy / cut / paste use the app\'s clipboard (shared with the Mac keyboard), columns respected', async () => {
  const { h, dev } = await viewing(8), B = h.B, R = h.E.RangeOp;
  const id = h.ST.pattern().id;
  h.ST.mutate('setup', q => { const pat = q.patterns.find(item => item.id === id); clearPattern(h, pat);
    pat.steps[0][0] = { note: 60, instrument: 1, velocity: 80, gate: 0, fx1: { type: 'volume', value: .3 } }; pat.steps[1][1] = { note: 62, instrument: 1, velocity: 100, gate: 0 }; });
  await dev.send('RANGE_OP', { patternId: id, op: R.COPY, track0: 0, row0: 0, track1: 1, row1: 1, columns: 0 });
  assert.equal(h.state.clipboard.length, 2); assert.equal(h.state.clipboard[0][0].note, 60);
  assert.ok(dev.project.flags & h.E.ProjectFlags.CLIPBOARD, 'PROJECT says there is a clipboard');
  // Paste on the Mac (the app's paste) at the cursor.
  h.state.track = 2; h.state.row = 8; h.state.selection = null; h.ST.pasteSelection(); h.emit('status', {}); await h.settle();
  assert.equal(h.step(2, 8).note, 60); assert.equal(h.step(3, 9).note, 62);
  // Device paste of the note element only onto a step with an effect.
  h.ST.mutate('fx', q => { q.patterns.find(item => item.id === id).steps[4][20] = { note: 50, instrument: 0, velocity: 100, gate: 0, fx2: { type: 'pan', value: .5 } }; });
  await dev.send('RANGE_OP', { patternId: id, op: R.PASTE, track0: 4, row0: 20, track1: 4, row1: 20, columns: B.NOTE });
  assert.equal(h.step(4, 20).note, 60); assert.deepEqual(plain(h.step(4, 20).fx2), { type: 'pan', value: .5 }); assert.equal(h.step(4, 20).fx1, undefined, 'FX1 not pasted');
  // Cut.
  await dev.send('RANGE_OP', { patternId: id, op: R.CUT, track0: 2, row0: 8, track1: 3, row1: 9, columns: 0 });
  assert.equal(h.step(2, 8), null); assert.equal(h.step(3, 9), null); assert.equal(h.state.clipboard[0][0].note, 60);
  // A copy on the Mac pastes on the device.
  h.state.track = 0; h.state.row = 0; h.state.selection = null; h.ST.copySelection();
  await dev.send('RANGE_OP', { patternId: id, op: R.PASTE, track0: 6, row0: 30, track1: 6, row1: 30, columns: 0 });
  assert.equal(h.step(6, 30).note, 60);
  mirrors(h, dev);
});

test('RANGE_OP interpolate and humanize run the app\'s tools on the range; render opens the app\'s render', async () => {
  const { h, dev } = await viewing(8), R = h.E.RangeOp, B = h.B;
  const id = h.ST.pattern().id;
  h.ST.mutate('setup', q => { const pat = q.patterns.find(item => item.id === id); clearPattern(h, pat);
    for (let r = 0; r < 5; r++) pat.steps[0][r] = { note: 60, instrument: 0, velocity: r === 0 ? 20 : r === 4 ? 100 : 50, gate: 0 }; });
  h.state.undo = [];
  const cursor = [h.state.track, h.state.row];
  await dev.send('RANGE_OP', { patternId: id, op: R.INTERPOLATE, track0: 0, row0: 0, track1: 0, row1: 4, columns: B.VEL });
  assert.deepEqual([0, 1, 2, 3, 4].map(r => h.step(0, r).velocity), [20, 40, 60, 80, 100]);
  assert.equal(h.undoLabels().at(-1), 'Tracker: interpolate');
  assert.deepEqual([h.state.track, h.state.row], cursor, 'the cursor and selection come back');
  await dev.send('RANGE_OP', { patternId: id, op: R.HUMANIZE, track0: 0, row0: 0, track1: 0, row1: 4, columns: B.VEL, arg1: 5 });
  assert.equal(h.undoLabels().at(-1), 'Tracker: humanize');
  mirrors(h, dev);
  let opened = 0; h.win.STRenderSelection = { open() { opened++; } };
  await dev.send('RANGE_OP', { patternId: id, op: R.RENDER, track0: 0, row0: 0, track1: 1, row1: 3, columns: 0 });
  assert.equal(opened, 1); assert.deepEqual(plain(h.ST.selectedBounds()), { r0: 0, r1: 3, t0: 0, t1: 1 });
});

test('FILL: where (note / no note / fx / no fx / random / each / euclidean), type (constant / from-to / random), columns', async () => {
  const { h, dev } = await viewing(8), E = h.E, PT = h.PT;
  const id = h.ST.pattern().id;
  const reset = () => h.ST.mutate('setup', q => { const pat = q.patterns.find(item => item.id === id); clearPattern(h, pat);
    pat.steps[0][0] = { note: 60, instrument: 0, velocity: 100, gate: 0 }; pat.steps[0][4] = { note: 61, instrument: 0, velocity: 100, gate: 0, fx1: { type: 'volume', value: 1 } }; });
  const fill = fields => dev.send('FILL', { patternId: id, track0: 0, row0: 0, track1: 0, row1: 7, column: E.FillColumn.NOTE, where: E.FillWhere.NOTE, density: 0, param: 0,
    type: E.FillType.CONSTANT, from: 48, to: 48, ...fields });
  const notes = () => Array.from({ length: 8 }, (_, r) => h.step(0, r)?.note ?? null);
  reset(); h.state.instrument = 5; h.state.keyVelocity = 64;
  await fill({ where: E.FillWhere.NOTE });
  assert.deepEqual(notes(), [48, null, null, null, 48, null, null, null]);
  assert.equal(h.state.instrument, 0, 'a fill makes the filled steps\' instrument current (the current instrument follows the edit)');
  reset(); h.state.instrument = 5; await fill({ where: E.FillWhere.NO_NOTE });
  assert.deepEqual(notes(), [60, 48, 48, 48, 61, 48, 48, 48]);
  assert.deepEqual(plain(h.step(0, 1)), { note: 48, instrument: 5, velocity: 64, gate: 0 }, 'new notes as the app\'s note entry makes them');
  reset(); await fill({ where: E.FillWhere.EACH, density: 3 });
  assert.deepEqual(notes(), [48, null, null, 48, 61, null, 48, null]);
  reset(); await fill({ where: E.FillWhere.EUCLIDEAN, density: 3 });
  assert.equal(notes().filter(note => note === 48).length, 3); assert.equal(notes()[0], 48);
  reset(); await fill({ where: E.FillWhere.FX });
  assert.deepEqual(notes(), [60, null, null, null, 48, null, null, null]);
  reset(); await fill({ where: E.FillWhere.NO_FX, type: E.FillType.FROM_TO, from: 40, to: 47 });
  assert.deepEqual(notes(), [40, 41, 42, 43, 61, 45, 46, 47], 'from-to is linear across the range');
  reset(); PT.random = (() => { const values = [.1, .9, .3, .7, .2, .8, .4, .6, .5, .5, .5, .5, .5, .5, .5, .5]; let i = 0; return () => values[i++ % values.length]; })();
  await fill({ where: E.FillWhere.RANDOM, density: 50 });
  assert.deepEqual(notes().map(note => note === null ? 0 : 1), [1, 0, 1, 0, 1, 0, 1, 0]);
  reset(); PT.random = () => .999; await fill({ where: E.FillWhere.NO_NOTE, type: E.FillType.RANDOM, from: 50, to: 52 });
  assert.equal(h.step(0, 1).note, 52);
  // Notes snapped to a scale: param = index in the app's scale list.
  reset(); h.state.root = 0;
  const major = PT.scaleList().findIndex(entry => entry.key === 'major');
  await fill({ where: E.FillWhere.NO_NOTE, type: E.FillType.FROM_TO, from: 60, to: 67, param: major });
  notes().forEach((note, row) => { if (row !== 4) assert.ok([0, 2, 4, 5, 7, 9, 11].includes(note % 12), `${note} in C major`); });
  // Other columns.
  reset(); await fill({ column: E.FillColumn.VEL, where: E.FillWhere.NOTE, from: 33 });
  assert.equal(h.step(0, 0).velocity, 33); assert.equal(h.step(0, 4).velocity, 33);
  reset(); await fill({ column: E.FillColumn.MICRO, where: E.FillWhere.NOTE, from: 30 });
  assert.equal(h.step(0, 0).delay, .3);
  reset(); await fill({ column: E.FillColumn.INSTR, where: E.FillWhere.NOTE, from: 2 });
  assert.equal(h.step(0, 4).instrument, 2);
  reset(); await fill({ column: E.FillColumn.FX2, where: E.FillWhere.NO_NOTE, param: PT.FX_BY_KEY.get('probability').type, from: 25, row1: 2 });
  assert.deepEqual(plain(h.step(0, 1)), { note: -3, fx2: { type: 'probability', value: .25 } });
  assert.ok(h.undoLabels().filter(label => label === 'Tracker: fill').length >= 10);
  mirrors(h, dev);
});

test('PATTERN_OP: select, delta, queue, length, create, duplicate, rename, double, expand, shrink, copy / paste, delete, edit step, octave', async () => {
  const { h, dev } = await viewing(8), O = h.E.PatternOp;
  const p = () => h.state.project, first = p().patterns[0].id, second = p().patterns[1].id;
  const op = fields => dev.send('PATTERN_OP', { op: 0, patternId: NONE, arg: 0, text: '', ...fields });
  await op({ op: O.SELECT, patternId: second });
  assert.equal(p().activePattern, second); assert.equal(dev.project.activePattern, second); assert.equal(dev.window.patternId, second);
  await op({ op: O.SELECT_DELTA, arg: -1 });
  assert.equal(p().activePattern, first);
  await op({ op: O.QUEUE, patternId: second });
  assert.equal(p().activePattern, second, 'queue while stopped selects');
  h.state.undo = [];
  await op({ op: O.SET_LENGTH, patternId: second, arg: 48 });
  assert.equal(h.ST.pattern().length, 48); assert.equal(dev.window.length, 48);
  const before = plain(h.ST.pattern().steps.map(steps => steps.slice(0, 48)));
  await op({ op: O.EXPAND, patternId: second });
  assert.equal(h.ST.pattern().length, 96); assert.deepEqual(plain(h.ST.pattern().steps[0][2]), before[0][1]); assert.equal(h.ST.pattern().steps[0][1], null);
  await op({ op: O.SHRINK, patternId: second });
  assert.equal(h.ST.pattern().length, 48); assert.deepEqual(plain(h.ST.pattern().steps.map(steps => steps.slice(0, 48))), before, 'shrink undoes expand');
  await op({ op: O.DOUBLE, patternId: second });
  assert.equal(h.ST.pattern().length, 96); assert.deepEqual(plain(h.ST.pattern().steps[0][48]), before[0][0]);
  await op({ op: O.RENAME, patternId: second, text: 'Chorus' });
  assert.equal(h.ST.pattern().name, 'Chorus'); assert.equal(dev.window.name, 'Chorus'); assert.ok(dev.patterns.some(entry => entry.name === 'Chorus'));
  await op({ op: O.COPY_PATTERN, patternId: second });
  await op({ op: O.PASTE_PATTERN, patternId: first });
  const one = p().patterns.find(pat => pat.id === first);
  assert.equal(one.length, 96); assert.deepEqual(plain(one.steps), plain(h.ST.pattern().steps));
  await op({ op: O.CREATE, text: 'Fresh' });
  const created = h.ST.pattern();
  assert.equal(created.name, 'Fresh'); assert.ok(created.steps.every(steps => steps.every(step => !step))); assert.equal(dev.window.patternId, created.id);
  await op({ op: O.DUPLICATE, patternId: second });
  assert.match(h.ST.pattern().name, /Chorus copy/); assert.equal(p().patterns.length, 4);
  await op({ op: O.DELETE, patternId: created.id });
  assert.ok(!p().patterns.some(pat => pat.id === created.id)); assert.equal(dev.patterns.length, 3);
  const labels = h.undoLabels();
  assert.deepEqual(labels, ['Tracker: set pattern length 48', 'Tracker: expand pattern', 'Tracker: shrink pattern', 'Tracker: double pattern', 'Tracker: rename pattern',
    'Tracker: paste pattern', 'Tracker: create pattern', 'Tracker: duplicate pattern', 'Tracker: delete pattern']);
  await op({ op: O.SET_EDIT_STEP, arg: 4 });
  assert.equal(h.state.editStep, 4); assert.equal(dev.project.editStep, 4);
  await op({ op: O.SET_OCTAVE, arg: 2 });
  assert.equal(h.PT.prefs.padOctave, 2); assert.equal(dev.project.octave, 2);
  assert.equal(dev.pads.notes[36], 36, 'the pads follow the octave');
  assert.equal(h.undoLabels().length, labels.length, 'edit step and octave are no undo steps');
  mirrors(h, dev);
});

test('PATTERN_OP whole-pattern operations carry the automation lanes of every track (duplicate, double, expand, shrink, copy / paste)', async () => {
  const { h, dev } = await viewing(8), O = h.E.PatternOp, p = () => h.state.project;
  const op = fields => dev.send('PATTERN_OP', { op: 0, patternId: NONE, arg: 0, text: '', ...fields });
  const first = p().patterns[0].id, second = p().patterns[1].id, byId = id => p().patterns.find(pat => pat.id === id);
  const routing = p().tracks[2].routingID;
  h.ST.mutate('lanes', q => {
    const pat = q.patterns[1];
    pat.automation = [
      { id: 'l0', track: 0, target: 'cutoff', name: 'cutoff', interpolation: 'linear', points: [{ row: 0, value: 100 }, { row: 31, value: 2000 }, { row: 63, value: 300 }] },
      { id: 'l3', track: 3, target: 'pan', name: 'pan', interpolation: 'linear', points: [{ row: 5, value: -1 }, { row: 33, value: 1 }] },
      { id: 'lp', owner: `track:${routing}`, target: 'plugin:instrument:0:7', name: 'macro', interpolation: 'linear', points: [{ row: 1, value: .2 }, { row: 7.5, value: .9 }] }];
  });
  h.state.undo = [];
  const rows = id => plain(byId(id).automation.map(lane => [lane.target, lane.points.map(point => point.row)]));
  // Duplicate: every lane, new lane ids.
  await op({ op: O.DUPLICATE, patternId: second });
  const dup = h.ST.pattern();
  assert.deepEqual(rows(dup.id), rows(second)); assert.ok(dup.automation.every(lane => !['l0', 'l3', 'lp'].includes(lane.id)), 'new lane ids');
  // Shrink keeps every point (odd and fractional rows too), halved; Expand doubles them back.
  await op({ op: O.SHRINK, patternId: dup.id });
  assert.deepEqual(rows(dup.id), [['cutoff', [0, 15.5, 31.5]], ['pan', [2.5, 16.5]], ['plugin:instrument:0:7', [.5, 3.75]]]);
  await op({ op: O.EXPAND, patternId: dup.id });
  assert.deepEqual(rows(dup.id), rows(second));
  // Double (the app's own double pattern): the lanes repeat in the second half.
  await op({ op: O.DOUBLE, patternId: dup.id });
  assert.deepEqual(rows(dup.id)[1], ['pan', [5, 33, 69, 97]]);
  // Copy / paste a whole pattern: deep copies (a later edit of the source does not reach the clipboard).
  await op({ op: O.COPY_PATTERN, patternId: second });
  h.ST.mutate('edit source', q => { q.patterns[1].automation[1].points[0].value = 0; });
  await op({ op: O.PASTE_PATTERN, patternId: first });
  assert.deepEqual(rows(first), [['cutoff', [0, 31, 63]], ['pan', [5, 33]], ['plugin:instrument:0:7', [1, 7.5]]]);
  assert.equal(byId(first).automation[1].points[0].value, -1, 'the copy, not the edited source');
  assert.equal(byId(first).automation[2].owner, `track:${routing}`);
  assert.ok(byId(first).automation.every(lane => !['l0', 'l3', 'lp'].includes(lane.id)));
  mirrors(h, dev);
});

test('TRACK_OP: mute, solo, arm, rename, select, add, delete, clear mutes', async () => {
  const { h, dev } = await viewing(8), T = h.E.TrackOp, F = h.E.TrackFlags;
  const op = fields => dev.send('TRACK_OP', { op: 0, track: 0, arg: 0, text: '', ...fields });
  h.state.undo = [];
  await op({ op: T.MUTE_TOGGLE, track: 2 });
  assert.equal(h.state.project.tracks[2].mute, true); assert.ok(dev.tracks[2].flags & F.MUTE);
  await op({ op: T.SOLO_TOGGLE, track: 3 });
  assert.ok(dev.tracks[3].flags & F.SOLO);
  await op({ op: T.MUTE_TOGGLE, track: 4 });
  await op({ op: T.CLEAR_MUTES });
  assert.ok(!h.state.project.tracks.some(track => track.mute));
  await op({ op: T.RENAME, track: 1, text: 'Bass line' });
  assert.equal(dev.tracks[1].name, 'Bass line');
  await op({ op: T.SELECT, track: 5 });
  assert.equal(h.state.track, 5); assert.equal(h.state.instrument, h.state.project.tracks[5].instrument);
  await op({ op: T.ARM_TOGGLE, track: 6 });
  assert.equal(h.state.track, 6); assert.equal(h.state.recording, true); assert.ok(dev.tracks[6].flags & F.ARMED);
  await op({ op: T.ARM_TOGGLE, track: 6 });
  assert.equal(h.state.recording, false);
  const rev = dev.window.rev;
  await op({ op: T.ADD });
  assert.equal(h.state.project.tracks.length, 9); assert.equal(dev.tracks.length, 9);
  await dev.send('VIEW_PATTERN', { patternId: NONE, trackStart: 0, trackCount: 16 });
  assert.equal(dev.window.trackCount, 9);
  await op({ op: T.DELETE, track: 0 });
  assert.equal(h.state.project.tracks.length, 8); assert.ok(dev.window.rev !== rev && dev.window.trackCount === 8, 'a new window when tracks go');
  assert.deepEqual(h.undoLabels(), ['Tracker: mute track', 'Tracker: solo track', 'Tracker: mute track', 'Tracker: clear mutes', 'Tracker: rename track', 'Tracker: add track', 'Tracker: remove track']);
  mirrors(h, dev);
});

test('TRACK_OP NEXT_AT_END (Right past the last track, protocol 1.4): one new lane, one undo step, the cursor on it; never two empty lanes', async () => {
  const { h, dev } = await viewing(8), T = h.E.TrackOp, C = h.E.Column;
  const p = () => h.state.project, id = h.ST.pattern().id;
  const atEnd = track => dev.send('TRACK_OP', { op: T.NEXT_AT_END, track, arg: 0, text: '' });
  const last = () => p().tracks.length - 1;
  const emptyLast = () => { const i = last(); p().patterns.forEach(pat => { pat.steps[i] = pat.steps[i].map(() => null); pat.automation = (pat.automation || []).filter(lane => lane.track !== i && lane.owner !== `track:${p().tracks[i].routingID}`); }); };
  // The device's cursor on the last track, row 5; the last track holds a note.
  const n0 = p().tracks.length;
  p().patterns[0].steps[n0 - 1][3] = { note: 60, instrument: 0, velocity: 100, gate: 0 };
  h.state.instrument = 0;
  await dev.send('CURSOR', { patternId: id, track: n0 - 1, row: 5, column: C.NOTE, flags: 0, selTrack0: NONE });
  h.state.undo = [];
  let mark = dev.log.length;
  await atEnd(n0 - 1); await h.settle();
  assert.equal(p().tracks.length, n0 + 1, 'one lane added');
  assert.equal(h.state.track, n0, 'the app cursor on the new lane'); assert.equal(h.state.row, 5, 'the row stays');
  assert.deepEqual(h.undoLabels(), ['Tracker: add track'], 'one undo step');
  assert.ok(p().patterns.every(pat => pat.steps[n0].length === pat.length && pat.steps[n0].every(step => step === null)), 'the lane is empty in every pattern');
  assert.equal(p().tracks[n0].instrument, 0, 'bound to the current (sample) instrument');
  assert.equal(dev.tracks.length, n0 + 1, 'the device knows the new track');
  const sets = dev.sent('CURSOR_SET', mark);
  assert.equal(sets.length, 1, 'one CURSOR_SET'); assert.deepEqual([sets[0].track, sets[0].row], [n0, 5], 'CURSOR_SET onto the new lane');
  const names = dev.log.slice(mark).map(m => m.$name);
  assert.ok(names.indexOf('TRACKS') >= 0 && names.indexOf('TRACKS') < names.indexOf('CURSOR_SET'), 'TRACKS before CURSOR_SET (the firmware places the cursor only on a track it knows)');
  // The device reports the cursor there; Right again: the last lane is empty, nothing more.
  await dev.send('CURSOR', { patternId: id, track: n0, row: 5, column: C.NOTE, flags: 0, selTrack0: NONE });
  mark = dev.log.length;
  await atEnd(n0); await h.settle();
  assert.equal(p().tracks.length, n0 + 1, 'no second empty lane'); assert.equal(h.state.undo.length, 1, 'no undo step');
  assert.equal(dev.sent('CURSOR_SET', mark).length, 0, 'no CURSOR_SET');
  // A stale device (its last track is not the host's last): nothing.
  await atEnd(n0 - 1); await h.settle();
  assert.equal(p().tracks.length, n0 + 1, 'not the last track: nothing');
  // Undo takes the lane away in one step.
  h.app.undo(); h.emit('status', {}); await h.settle();
  assert.equal(p().tracks.length, n0, 'undo removes the lane'); assert.equal(h.state.undo.length, 0);
  mirrors(h, dev);
});

test('NEXT_AT_END: "empty" ignores the instrument binding; steps, automation, clips, plug-ins, inserts and a line input make a lane used', async () => {
  const { h, dev } = await viewing(8), T = h.E.TrackOp;
  const p = () => h.state.project, last = () => p().tracks.length - 1, owner = i => `track:${p().tracks[i].routingID}`;
  const atEnd = () => dev.send('TRACK_OP', { op: T.NEXT_AT_END, track: last(), arg: 0, text: '' });
  const reset = () => {
    const i = last();
    p().patterns.forEach(pat => { pat.steps[i] = pat.steps[i].map(() => null); pat.automation = (pat.automation || []).filter(lane => lane.track !== i && lane.owner !== owner(i)); });
    p().audioPlugins = (p().audioPlugins || []).filter(plugin => plugin.owner !== owner(i));
    p().audioClips = (p().audioClips || []).filter(clip => clip.track !== i);
    delete p().tracks[i].audioInput;
  };
  const tryOnce = async (what, setup, adds) => {
    reset(); setup?.(last()); h.state.undo = [];
    const n = p().tracks.length;
    await atEnd(); await h.settle();
    assert.equal(p().tracks.length, adds ? n + 1 : n, `${what}: ${adds ? 'adds a lane' : 'nothing'}`);
    assert.equal(h.state.undo.length, adds ? 1 : 0, `${what}: undo steps`);
    if (adds) { h.app.undo(); h.emit('status', {}); await h.settle(); assert.equal(p().tracks.length, n, `${what}: undone`); }
  };
  // An empty last lane bound to any instrument (the binding is not content): nothing.
  for (const instrument of [0, 1, p().instruments.length - 1]) await tryOnce(`empty, bound to instrument ${instrument}`, i => { p().tracks[i].instrument = instrument; }, false);
  await tryOnce('a step in another pattern', i => {
    const pat = h.ST.pattern(); const other = { ...JSON.parse(JSON.stringify(pat)), id: 9999, name: 'other' };
    other.steps = p().tracks.map(() => new Array(other.length).fill(null)); other.steps[i][0] = { note: 48, instrument: 0, velocity: 100, gate: 0 }; other.automation = [];
    p().patterns.push(other);
  }, true);
  p().patterns = p().patterns.filter(pat => pat.id !== 9999);
  await tryOnce('an automation lane', i => { h.ST.pattern().automation = [...(h.ST.pattern().automation || []), { id: 'auto-x', owner: owner(i), target: 'volume', points: [{ row: 0, value: .5 }] }]; }, true);
  await tryOnce('an audio clip', i => { p().audioClips = [...(p().audioClips || []), { id: 'clip-x', track: i, row: 0 }]; }, true);
  await tryOnce('an instrument plug-in', i => { p().audioPlugins = [...(p().audioPlugins || []), { owner: owner(i), kind: 'instrument', slot: 0, instanceID: 'inst-x', name: 'Synth' }]; }, true);
  await tryOnce('an insert effect', i => { p().audioPlugins = [...(p().audioPlugins || []), { owner: owner(i), kind: 'effect', slot: 0, instanceID: 'fx-x', name: 'EQ' }]; }, true);
  await tryOnce('a line input', i => { p().tracks[i].audioInput = { enabled: true, channels: [0, 1] }; }, true);
  await tryOnce('a disabled line input setting', i => { p().tracks[i].audioInput = { enabled: false, channels: [0, 1] }; }, false);
  reset();
  assert.deepEqual(dev.errors, []);
});

test('NEXT_AT_END: at the app\'s track limit nothing; a plug-in current instrument does not bind the new lane', async () => {
  const { h, dev } = await viewing(8), T = h.E.TrackOp;
  const p = () => h.state.project, last = () => p().tracks.length - 1;
  const atEnd = () => dev.send('TRACK_OP', { op: T.NEXT_AT_END, track: last(), arg: 0, text: '' });
  p().patterns[0].steps[last()][0] = { note: 60, instrument: 0, velocity: 100, gate: 0 };
  const limit = h.win.TRACK_SANITY_LIMIT, toasts = h.calls.length;
  h.win.TRACK_SANITY_LIMIT = p().tracks.length;
  try {
    h.state.undo = [];
    await atEnd(); await h.settle();
    assert.equal(p().tracks.length, h.win.TRACK_SANITY_LIMIT, 'at the limit: no lane'); assert.equal(h.state.undo.length, 0);
  } finally { h.win.TRACK_SANITY_LIMIT = limit; }
  assert.ok(h.calls.length >= toasts);
  // The current instrument is a plug-in (bound to its own track): the new lane gets a sample-kind instrument.
  const plugin = p().instruments.length;
  p().instruments.push({ ...JSON.parse(JSON.stringify(p().instruments[0])), name: 'Plug', type: 'plugin' });
  h.state.instrument = plugin;
  const n = p().tracks.length;
  await atEnd(); await h.settle();
  assert.equal(p().tracks.length, n + 1);
  assert.notEqual(p().instruments[p().tracks[n].instrument].type, 'plugin', 'not bound to the plug-in instrument');
  assert.notEqual(p().instruments[h.state.instrument].type, 'plugin', 'the current instrument follows the new lane (as a cursor move)');
});

test('RENAME with an empty text (device page 3 Pattern Name / Track Name): the host asks on the device keyboard', async () => {
  const { h, dev } = await viewing(8), O = h.E.PatternOp, T = h.E.TrackOp;
  const pat = h.ST.pattern(), index = h.state.project.patterns.indexOf(pat);
  h.state.undo = [];
  await dev.send('PATTERN_OP', { op: O.RENAME, patternId: pat.id, arg: 0, text: '' });
  let input = dev.textInputs.at(-1);
  assert.ok(input, 'TEXT_INPUT sent');
  assert.equal(input.title, `Edit Pattern ${index + 1} Name`); assert.equal(input.initial, h.proto.sanitize(pat.name, 20)); assert.equal(input.maxLen, 20);
  assert.deepEqual(input.buttons.map(b => [b.slot, b.label]), [[6, 'Cancel'], [7, 'Save']]);
  await dev.send('TEXT_RESULT', { id: input.id, slot: 6, text: 'Nope' });
  assert.equal(h.ST.pattern().name, pat.name, 'Cancel keeps the name'); assert.equal(h.state.undo.length, 0);
  const original = pat.name;
  await dev.send('PATTERN_OP', { op: O.RENAME, patternId: pat.id, arg: 0, text: '' });
  await dev.send('TEXT_RESULT', { id: dev.textInputs.at(-1).id, slot: 7, text: dev.textInputs.at(-1).initial });
  assert.equal(h.ST.pattern().name, original, 'Save unchanged keeps the app name (not its ASCII copy)'); assert.equal(h.state.undo.length, 0);
  await dev.send('PATTERN_OP', { op: O.RENAME, patternId: pat.id, arg: 0, text: '' });
  await dev.send('TEXT_RESULT', { id: dev.textInputs.at(-1).id, slot: 7, text: 'Verse two' });
  assert.equal(h.ST.pattern().name, 'Verse two'); assert.equal(dev.window.name, 'Verse two');
  await dev.send('TRACK_OP', { op: T.RENAME, track: 2, arg: 0, text: '' });
  input = dev.textInputs.at(-1);
  assert.equal(input.title, 'Edit Track 3 Name'); assert.equal(input.initial, h.proto.sanitize(h.state.project.tracks[2].name, 12)); assert.equal(input.maxLen, 12);
  await dev.send('TEXT_RESULT', { id: input.id, slot: 7, text: 'Kick 2' });
  assert.equal(h.state.project.tracks[2].name, 'Kick 2'); assert.equal(dev.tracks[2].name, 'Kick 2');
  assert.deepEqual(h.undoLabels(), ['Tracker: rename pattern', 'Tracker: rename track']);
  mirrors(h, dev);
});

test('an edit of a frozen track is refused and the device gets the authoritative cells', async () => {
  const { h, dev } = await viewing(8), B = h.B;
  const id = h.ST.pattern().id, before = plain(h.step(0, 0));
  let refused = 0;
  h.win.STFreeze = { ...(h.win.STFreeze || {}), checkMutation: () => ({ track: 0 }), explain: () => { refused++; } };
  dev.window.cells[0][0] = { note: 1 };
  await dev.send('STEP_WRITE', { patternId: id, gesture: 0, cells: [write(0, 0, { setMask: B.NOTE, note: 1 })] });
  assert.equal(refused, 1); assert.deepEqual(plain(h.step(0, 0)), before);
  mirrors(h, dev, 'refused by freeze');
});

// ---- Auditioning edits (ui/polyend-core.js "Auditioning edits", auditionWrite / auditionRange here) -------------
const previews = (h, from = 0) => h.calls.slice(from).filter(call => call.command === 'step.preview').map(call => plain(call.payload));
const commandsOf = (h, name, from = 0) => h.calls.slice(from).filter(call => call.command === name);
const isStop = payload => payload.step.note === -1 && payload.duration === .03;
async function editing(track = 0, row = 0) {
  const { h, dev } = await viewing(8);
  clearPattern(h); h.state.undo = []; h.emit('status', {}); await h.settle();
  h.state.scale = 'chromatic'; h.state.octave = 4; h.state.root = 0; h.state.keyVelocity = 100;
  const id = h.ST.pattern().id;
  await dev.send('CURSOR', { patternId: id, track, row, column: h.E.Column.NOTE, flags: 1, selTrack0: NONE });
  return { h, dev, id };
}
/** Device-to-host messages as one polyend.frames event without letting the clock run (settle moves it 100 ms). */
async function emitNow(h, list) {
  h.emit('polyend.frames', { session: h.sessionId, frames: list.map(([name, fields]) => h.proto.hex(name, fields)) });
  for (let i = 0; i < 80; i++) await Promise.resolve();
}

test('auditioning edits: a jog-style STEP_WRITE plays the whole resulting step (note, effects, instrument, velocity); FX only, refused: nothing; OFF stops', async () => {
  const { h, dev, id } = await editing(0, 0), B = h.B, PT = h.PT;
  h.state.instrument = 2;
  const sw = (cells, gesture = 5) => dev.send('STEP_WRITE', { patternId: id, gesture, cells });
  let mark = h.calls.length;
  const last = () => previews(h, mark).at(-1);
  const plays = (track, row, message) => {
    const payload = last();
    assert.ok(payload && !isStop(payload), message + ': a step.preview');
    assert.deepEqual(payload.step, plain(h.step(track, row)), message + ': the whole resulting step');
    assert.equal(payload.track, track, message + ': track');
    assert.equal(payload.instrument, h.step(track, row).instrument ?? h.state.project.tracks[track].instrument, message + ': instrument');
    assert.equal(payload.duration, .35, message + ': the app\'s duration');
  };
  await sw([write(0, 0, { setMask: B.NOTE, note: 60 })]); plays(0, 0, 'note');
  assert.equal(last().instrument, 2);
  await sw([write(0, 0, { setMask: B.NOTE, note: 61 })]); plays(0, 0, 'transpose by jog'); assert.equal(last().step.note, 61);
  await sw([write(0, 0, { setMask: B.FX1, fx1Type: PT.FX_BY_KEY.get('reverse').type, fx1Value: 1 })]); plays(0, 0, 'reverse');
  assert.deepEqual(last().step.fx1, { type: 'reverse', value: 1 });
  await sw([write(0, 0, { setMask: B.FX2, fx2Type: PT.FX_BY_KEY.get('offset').type, fx2Value: 50 })]); plays(0, 0, 'offset');
  assert.deepEqual(last().step.fx2, { type: 'offset', value: .5 }); assert.deepEqual(last().step.fx1, { type: 'reverse', value: 1 }, 'both effects');
  await sw([write(0, 0, { setMask: B.FX2, fx2Type: PT.FX_BY_KEY.get('position').type, fx2Value: 30 })]); plays(0, 0, 'position');
  await sw([write(0, 0, { setMask: B.FX1, fx1Type: PT.FX_BY_KEY.get('pitch').type, fx1Value: -7 })]); plays(0, 0, 'pitch');
  assert.deepEqual(last().step.fx1, { type: 'pitch', value: -7 });
  await sw([write(0, 0, { setMask: B.FX1, fx1Type: PT.FX_BY_KEY.get('slice').type, fx1Value: 3 })]); plays(0, 0, 'slice');
  await sw([write(0, 0, { setMask: B.INSTR, instr: 3 })]); plays(0, 0, 'instrument'); assert.equal(last().instrument, 3);
  await sw([write(0, 0, { setMask: B.VEL, vel: 40 })]); plays(0, 0, 'velocity'); assert.equal(last().step.velocity, 40);
  assert.equal(commandsOf(h, 'note.on', mark).length, 0, 'no plain notes');
  // A step with effects only plays nothing (as stock).
  mark = h.calls.length;
  await sw([write(1, 2, { setMask: B.FX1, fx1Type: PT.FX_BY_KEY.get('volume').type, fx1Value: 50 })]);
  assert.ok(h.step(1, 2).fx1); assert.equal(previews(h, mark).length, 0, 'FX only: nothing');
  // OFF / CUT entered: the running audition stops (the app's stop request).
  await sw([write(0, 0, { setMask: B.NOTE, note: 62 })]);
  mark = h.calls.length;
  await sw([write(0, 0, { setMask: B.NOTE, note: h.E.Note.OFF })]);
  assert.equal(h.step(0, 0).note, -1);
  assert.deepEqual(previews(h, mark), [{ track: 0, step: { note: -1 }, duration: .03 }]);
  // A refused write plays nothing.
  await sw([write(0, 4, { setMask: B.NOTE, note: 62 })]);
  mark = h.calls.length;
  await sw([write(0, 4, { setMask: B.INSTR, instr: 99 })]);
  assert.match(dev.lastToast(), /no instrument 100/); assert.equal(previews(h, mark).length, 0, 'refused: nothing');
  // Several cells: the one at the device cursor.
  await dev.send('CURSOR', { patternId: id, track: 2, row: 4, column: h.E.Column.NOTE, flags: 1, selTrack0: NONE });
  mark = h.calls.length;
  await sw([write(1, 4, { setMask: B.NOTE, note: 64 }), write(2, 4, { setMask: B.NOTE, note: 67 })], 0);
  assert.equal(previews(h, mark).length, 1); plays(2, 4, 'the cursor cell of several');
  mirrors(h, dev);
});

test('auditioning edits: a fast jog burst is rate-limited and ends on the final step', async () => {
  const { h, id } = await editing(0, 0), B = h.B;
  await emitNow(h, [['STEP_WRITE', { patternId: id, gesture: 0, cells: [write(0, 0, { setMask: B.NOTE, note: 40 })] }]]);
  h.advance(1000);
  const mark = h.calls.length;
  for (let i = 1; i <= 20; i++) {
    await emitNow(h, [['STEP_WRITE', { patternId: id, gesture: 9, cells: [write(0, 0, { setMask: B.NOTE, note: 40 + i })] }]]);
    h.advance(5);
  }
  const during = previews(h, mark).length;
  await h.settle();
  const list = previews(h, mark);
  assert.ok(during <= 4, `at most one request per 40 ms during the burst (${during})`);
  assert.ok(list.length >= 2 && list.length <= 5, `a bounded number of requests (${list.length})`);
  assert.equal(list.at(-1).step.note, 60, 'the last request carries the final step');
  assert.deepEqual(list.at(-1).step, plain(h.step(0, 0)));
  assert.equal(h.step(0, 0).note, 60);
});

test('auditioning edits: pad entry in edit mode plays one held step audition in either order, stopped on release', async () => {
  const { h, id } = await editing(0, 3), B = h.B;
  h.state.instrument = 1;
  const padOn = ['NOTE', { on: 1, pad: 36, note: 0xff, velocity: 100, track: NONE, instrument: NONE }];
  const padOff = ['NOTE', { on: 0, pad: 36, note: 0xff, velocity: 0, track: NONE, instrument: NONE }];
  const noteWrite = note => ['STEP_WRITE', { patternId: id, gesture: 0, cells: [write(0, 3, { setMask: B.NOTE | B.INSTR, note, instr: 1 })] }];
  const sounding = mark => commandsOf(h, 'note.on', mark).length - commandsOf(h, 'note.off', mark).length;
  const check = async (order, list, note) => {
    let mark = h.calls.length;
    for (const batch of list) { await emitNow(h, batch); h.advance(30); }
    await h.settle(0);
    const held = previews(h, mark).filter(payload => payload.duration === 4);
    assert.equal(held.length, 1, `${order}: one held step audition`);
    assert.deepEqual(held[0].step, plain(h.step(0, 3)), `${order}: with the step's settings`); assert.equal(held[0].step.note, note);
    assert.equal(held[0].track, 0); assert.equal(held[0].instrument, 1);
    assert.equal(sounding(mark), 0, `${order}: no plain note left playing`);
    mark = h.calls.length;
    await emitNow(h, [padOff]); await h.settle(0);
    assert.deepEqual(previews(h, mark), [{ track: 0, step: { note: -1 }, duration: .03 }], `${order}: stopped on release`);
    h.advance(1000);
  };
  // One batch, both orders: no plain note at all.
  let mark = h.calls.length;
  await check('NOTE then STEP_WRITE, one batch', [[padOn, noteWrite(60)]], 60);
  await check('STEP_WRITE then NOTE, one batch', [[noteWrite(62), padOn]], 62);
  assert.equal(commandsOf(h, 'note.on', mark).length, 0, 'one batch: no plain note');
  // Separate batches 30 ms apart.
  await check('NOTE, then STEP_WRITE 30 ms later', [[padOn], [noteWrite(64)]], 64);
  mark = h.calls.length;
  await check('STEP_WRITE, then NOTE 30 ms later', [[noteWrite(65)], [padOn]], 65);
  assert.equal(commandsOf(h, 'note.on', mark).length, 0, 'the write came first: no plain note');
  // An FX column pad write (no NOTE) is a short audition.
  mark = h.calls.length;
  await emitNow(h, [['STEP_WRITE', { patternId: id, gesture: 0, cells: [write(0, 3, { setMask: B.FX1, fx1Type: h.PT.FX_BY_KEY.get('reverse').type, fx1Value: 1 })] }]]);
  await h.settle();
  assert.deepEqual(previews(h, mark).map(payload => payload.duration), [.35]);
  // A pad alone in edit mode (no write follows) still sounds as a plain note.
  h.advance(1000); mark = h.calls.length;
  await emitNow(h, [padOn]); await h.settle();
  assert.equal(commandsOf(h, 'note.on', mark).length, 1); assert.equal(previews(h, mark).length, 0);
  await emitNow(h, [padOff]); await h.settle();
  assert.equal(sounding(mark), 0);
});

// ---- Chord entry from pads (PROTOCOL.md section 9, firmware 0.1.1) ------------------------------------------------
test('chord entry: EXTRA writes build the app\'s chord (lowest note + sorted offsets), one undo step, "+" on the device; duplicates, limit, clear', async () => {
  const { h, dev, id } = await editing(0, 3), B = h.B, R = h.E.RangeOp;
  h.state.instrument = 1; h.state.keyVelocity = 90;
  await dev.chord(0, 3, [60, 64, 67], undefined, { instr: 1, patternId: id });
  assert.deepEqual(plain(h.step(0, 3)), { note: 60, instrument: 1, velocity: 90, gate: 0, chord: [0, 4, 7] }, 'the app\'s chord representation');
  assert.deepEqual(h.undoLabels(), ['Tracker: edit step'], 'one undo step for the whole chord');
  assert.equal(dev.cell(0, 3).extra, true, 'the device shows "+"'); assert.equal(dev.cell(0, 3).note, 60);
  mirrors(h, dev, 'after a chord');
  h.app.applyUndo(); h.emit('status', {}); await h.settle();
  assert.equal(h.step(0, 3), null, 'one undo takes back the whole chord'); mirrors(h, dev, 'after undo');
  // A note below the first one: the step's note becomes the lowest, as the app records a held chord.
  await dev.chord(0, 4, [64, 60, 67], undefined, { patternId: id });
  assert.equal(h.step(0, 4).note, 60); assert.deepEqual(plain(h.step(0, 4).chord), [0, 4, 7]);
  // Pads more than 800 ms apart (the first pad held): still one undo step.
  let undo = h.state.undo.length;
  await dev.chord(0, 5, [48, 55, 63], undefined, { patternId: id, gapMs: 1500 });
  assert.deepEqual(plain(h.step(0, 5).chord), [0, 7, 15]); assert.equal(h.state.undo.length, undo + 1, 'a slow chord is one undo step');
  // The first note again, or a note already in the chord: ignored.
  undo = h.state.undo.length;
  await dev.chord(0, 6, [60, 60, 64, 64], undefined, { patternId: id });
  assert.deepEqual(plain(h.step(0, 6).chord), [0, 4]); assert.equal(h.state.undo.length, undo + 1);
  // More than eight notes: refused with a toast, the device gets the host's cell back.
  await dev.chord(0, 7, [60, 61, 62, 63, 64, 65, 66, 67], undefined, { patternId: id });
  assert.equal(h.step(0, 7).chord.length, 8);
  dev.window.cells[7][0] = { note: 68 };
  await dev.send('STEP_WRITE', { patternId: id, gesture: dev.gesture, cells: [write(0, 7, { setMask: B.EXTRA, note: 68 })] });
  assert.equal(dev.lastToast(), 'A step holds at most 8 notes'); assert.equal(h.step(0, 7).chord.length, 8);
  mirrors(h, dev, 'refused chord note');
  // EXTRA on a step without a note: a plain note write (the current instrument).
  await dev.send('STEP_WRITE', { patternId: id, gesture: 0, cells: [write(0, 9, { setMask: B.EXTRA, note: 57 })] });
  assert.deepEqual(plain(h.step(0, 9)), { note: 57, instrument: 1, velocity: 90, gate: 0 });
  assert.notEqual(dev.cell(0, 9).extra, true);
  // EXTRA with other set bits: those first (velocity), then the chord note.
  await dev.send('STEP_WRITE', { patternId: id, gesture: 0, cells: [write(0, 9, { setMask: B.EXTRA | B.VEL, note: 60, vel: 40 })] });
  assert.deepEqual(plain(h.step(0, 9)), { note: 57, instrument: 1, velocity: 40, gate: 0, chord: [0, 3] });
  // clearMask EXTRA: chord and extra note columns go; the first note and everything else stay.
  h.ST.mutate('fx', q => { const s = q.patterns.find(item => item.id === id).steps[0][9]; s.fx1 = { type: 'volume', value: .5 }; s.columns = [{ note: 70, velocity: 100, gate: 0 }]; });
  h.emit('status', {}); await h.settle();
  await dev.send('STEP_WRITE', { patternId: id, gesture: 0, cells: [write(0, 9, { clearMask: B.EXTRA })] });
  assert.deepEqual(plain(h.step(0, 9)), { note: 57, instrument: 1, velocity: 40, gate: 0, fx1: { type: 'volume', value: .5 } });
  assert.notEqual(dev.cell(0, 9).extra, true, 'no "+" any more');
  // RANGE_OP TRANSPOSE moves a device chord as the app's own transpose moves an app chord.
  h.ST.mutate('app chord', q => { q.patterns.find(item => item.id === id).steps[1][3] = plain(h.step(0, 5)); });
  await dev.send('RANGE_OP', { patternId: id, op: R.TRANSPOSE, track0: 0, row0: 5, track1: 0, row1: 5, columns: 0, arg1: 2, arg2: 0, gesture: 0 });
  h.state.track = 1; h.state.row = 3; h.state.selection = null; h.state.noteColumn = 0; h.app.transpose(2); h.emit('status', {}); await h.settle();
  assert.deepEqual(plain(h.step(0, 5)), plain(h.step(1, 3)), 'same as the app\'s transpose');
  assert.equal(h.step(0, 5).note, 50); assert.deepEqual(plain(h.step(0, 5).chord), [0, 7, 15]);
  // Copy / paste keep the chord.
  await dev.send('RANGE_OP', { patternId: id, op: R.COPY, track0: 0, row0: 5, track1: 0, row1: 5, columns: 0 });
  await dev.send('RANGE_OP', { patternId: id, op: R.PASTE, track0: 2, row0: 12, track1: 2, row1: 12, columns: 0 });
  assert.deepEqual(plain(h.step(2, 12)), plain(h.step(0, 5))); assert.equal(dev.cell(2, 12).extra, true);
  mirrors(h, dev);
});

test('chord entry: on a track with several note columns the notes take the free columns, then the chord', async () => {
  const { h, dev, id } = await editing(0, 3);
  h.ST.mutate('columns', q => { q.tracks[0].noteColumns = 3; }); h.state.undo = []; h.emit('status', {}); await h.settle();
  h.state.instrument = 2;
  await dev.chord(0, 3, [60, 64, 67, 71], undefined, { patternId: id });
  assert.deepEqual(plain(h.step(0, 3)), { note: 60, instrument: 2, velocity: 100, gate: 0, chord: [0, 11],
    columns: [{ note: 64, instrument: 2, velocity: 100, gate: 0 }, { note: 67, instrument: 2, velocity: 100, gate: 0 }] });
  assert.equal(h.state.undo.length, 1); assert.equal(dev.cell(0, 3).extra, true);
  mirrors(h, dev);
});

test('chord entry: the held audition restarts with the whole chord and stops only when its last pad is released', async () => {
  const { h, dev, id } = await editing(0, 3);
  h.state.instrument = 1;
  const sounding = mark => commandsOf(h, 'note.on', mark).length - commandsOf(h, 'note.off', mark).length;
  const stop = [{ track: 0, step: { note: -1 }, duration: .03 }];
  for (const [name, order] of [['first pad released first', [0, 1, 2]], ['last pad released first', [2, 1, 0]], ['middle first', [1, 0, 2]]]) {
    let mark = h.calls.length;
    const pads = [20, 24, 27];
    await dev.chord(0, 3, [60, 64, 67], pads, { patternId: id, release: 'none' });
    const held = previews(h, mark);
    assert.deepEqual(held.map(payload => payload.duration), [4, 4, 4], `${name}: each pad restarts the held audition`);
    assert.deepEqual(plain(held.at(-1).step), plain(h.step(0, 3)), `${name}: the whole chord`);
    assert.deepEqual(plain(held.at(-1).step.chord), [0, 4, 7]);
    assert.equal(commandsOf(h, 'note.on', mark).length, 0, `${name}: no plain notes`);
    mark = h.calls.length;
    await dev.padUp(pads[order[0]]); await dev.padUp(pads[order[1]]);
    assert.deepEqual(previews(h, mark), [], `${name}: still sounding with pads held`);
    await dev.padUp(pads[order[2]]);
    assert.deepEqual(previews(h, mark), stop, `${name}: stopped after the last release`);
    assert.equal(sounding(mark), 0);
    h.ST.mutate('clear', q => { q.patterns.find(item => item.id === id).steps[0][3] = null; }); h.advance(1000);
  }
  // The chord note's STEP_WRITE before its pad's NOTE (separate batches): restarted once, the pad joins the audition.
  let mark = h.calls.length;
  const gesture = dev.newGesture();
  await emitNow(h, [['NOTE', dev.padFields(20, 1)], ['STEP_WRITE', { patternId: id, gesture, cells: [write(0, 3, { setMask: h.B.NOTE, note: 60 })] }]]); h.advance(30);
  await emitNow(h, [['STEP_WRITE', { patternId: id, gesture, cells: [write(0, 3, { setMask: h.B.EXTRA, note: 63 })] }]]); h.advance(30);
  await emitNow(h, [['NOTE', dev.padFields(24, 1)]]); await h.settle();
  assert.deepEqual(previews(h, mark).map(payload => payload.duration), [4, 4]);
  assert.deepEqual(plain(previews(h, mark).at(-1).step.chord), [0, 3]);
  assert.equal(commandsOf(h, 'note.on', mark).length, 0, 'no plain note for the late pad');
  mark = h.calls.length;
  await dev.padUp(20); assert.deepEqual(previews(h, mark), []);
  await dev.padUp(24); assert.deepEqual(previews(h, mark), stop);
  // Audition edits off: the pads are plain notes, the chord is still written.
  h.PT.prefs.auditionEdits = false; h.advance(1000);
  mark = h.calls.length;
  await dev.chord(0, 6, [60, 64, 67], [20, 24, 27], { patternId: id });
  assert.deepEqual(plain(h.step(0, 6).chord), [0, 4, 7]);
  assert.equal(commandsOf(h, 'note.on', mark).length, 3); assert.equal(sounding(mark), 0); assert.equal(previews(h, mark).length, 0);
  h.PT.prefs.auditionEdits = true;
});

test('auditioning edits: edit mode off and the Config switch off keep plain pad notes; a plug-in of another track is skipped silently', async () => {
  const { h, dev, id } = await editing(0, 0), B = h.B;
  const pad = on => dev.send('NOTE', { on, pad: 36, note: 0xff, velocity: on ? 100 : 0, track: NONE, instrument: NONE });
  // Edit mode off: a plain note, recorded as before; no step audition.
  await dev.send('CURSOR', { patternId: id, track: 0, row: 0, column: h.E.Column.NOTE, flags: 0, selTrack0: NONE });
  let mark = h.calls.length;
  await pad(1);
  assert.equal(commandsOf(h, 'note.on', mark).at(-1).payload.note, 60); assert.equal(previews(h, mark).length, 0);
  await pad(0); assert.equal(commandsOf(h, 'note.off', mark).length, 1);
  // Setting off: no step audition, pads are plain notes in edit mode too.
  h.PT.prefs.auditionEdits = false;
  await dev.send('CURSOR', { patternId: id, track: 0, row: 0, column: h.E.Column.NOTE, flags: 1, selTrack0: NONE });
  mark = h.calls.length;
  await dev.sendMany([['NOTE', { on: 1, pad: 36, note: 0xff, velocity: 100, track: NONE, instrument: NONE }],
    ['STEP_WRITE', { patternId: id, gesture: 0, cells: [write(0, 0, { setMask: B.NOTE, note: 60 })] }]]);
  assert.equal(h.step(0, 0).note, 60);
  assert.equal(commandsOf(h, 'note.on', mark).length, 1); assert.equal(previews(h, mark).length, 0);
  await pad(0); assert.equal(commandsOf(h, 'note.off', mark).length, 1);
  await dev.send('STEP_WRITE', { patternId: id, gesture: 3, cells: [write(0, 0, { setMask: B.NOTE, note: 61 })] });
  await dev.send('RANGE_OP', { patternId: id, op: h.E.RangeOp.TRANSPOSE, track0: 0, row0: 0, track1: 0, row1: 0, columns: 0, arg1: 1, arg2: 0, gesture: 0 });
  assert.equal(previews(h, mark).length, 0, 'setting off: no step.preview');
  h.PT.prefs.auditionEdits = true;
  // A plug-in instrument that is not the track's: skipped, no toast, nothing plays.
  h.ST.mutate('plug-in', q => { Object.assign(q.instruments[5], { type: 'plugin', name: 'Synth' }); q.patterns.find(item => item.id === id).steps[0][6] = { note: 60, instrument: 5, velocity: 100, gate: 0 }; });
  h.emit('status', {}); await h.settle();
  const toasts = dev.toasts.length;
  mark = h.calls.length;
  await dev.send('STEP_WRITE', { patternId: id, gesture: 0, cells: [write(0, 6, { setMask: B.VEL, vel: 50 })] });
  assert.equal(h.step(0, 6).velocity, 50);
  assert.equal(previews(h, mark).length, 0); assert.equal(commandsOf(h, 'note.on', mark).length, 0); assert.equal(dev.toasts.length, toasts, 'no toast');
});

test('auditioning edits: every sound-changing RANGE_OP plays the step at the device cursor (else the first changed one)', async () => {
  const { h, dev, id } = await editing(0, 0), R = h.E.RangeOp, PT = h.PT;
  const n = (note, extra = {}) => ({ note, instrument: 0, velocity: 100, gate: 0, fx1: { type: 'volume', value: .5 }, ...extra });
  h.ST.mutate('setup', q => { const pat = q.patterns.find(item => item.id === id); [0, 1, 2, 3].forEach(r => { pat.steps[0][r] = n(60 + r); pat.steps[1][r] = n(50 + r); }); });
  h.emit('status', {}); await h.settle();
  // A selection over tracks 0-1, rows 0-3, the cursor on track 1 row 2.
  await dev.send('CURSOR', { patternId: id, track: 1, row: 2, column: h.E.Column.NOTE, flags: 1, selTrack0: 0, selRow0: 0, selTrack1: 1, selRow1: 3 });
  const op = fields => dev.send('RANGE_OP', { patternId: id, track0: 0, row0: 0, track1: 1, row1: 3, columns: 0, arg1: 0, arg2: 0, gesture: 0, ...fields });
  const cases = [
    ['TRANSPOSE', { op: R.TRANSPOSE, arg1: 1 }], ['INSTRUMENT_DELTA', { op: R.INSTRUMENT_DELTA, arg1: 1 }], ['SET_INSTRUMENT', { op: R.SET_INSTRUMENT, arg1: 4 }],
    ['FX_VALUE_DELTA', { op: R.FX_VALUE_DELTA, arg1: 10, arg2: 0 }], ['SET_FX_VALUE', { op: R.SET_FX_VALUE, arg1: 30, arg2: 0 }],
    ['FX_TYPE_SET', { op: R.FX_TYPE_SET, arg1: PT.FX_BY_KEY.get('reverse').type, arg2: 1 }], ['VELOCITY_DELTA', { op: R.VELOCITY_DELTA, arg1: -10 }]
  ];
  for (const [name, fields] of cases) {
    const mark = h.calls.length;
    await op(fields);
    const list = previews(h, mark);
    assert.equal(list.length, 1, `${name}: one audition`);
    assert.equal(list[0].track, 1, name); assert.deepEqual(list[0].step, plain(h.step(1, 2)), `${name}: the cursor step`);
    assert.equal(list[0].instrument, h.step(1, 2).instrument, name);
  }
  // Ops that do not change the sound play nothing.
  let mark = h.calls.length;
  await op({ op: R.MICRO_DELTA, arg1: 10 }); await op({ op: R.COPY });
  assert.equal(previews(h, mark).length, 0, 'micro-timing, copy: nothing');
  // A single pasted cell is auditioned.
  h.state.clipboard = [[n(70)]]; h.state.clipboardInstruments = [0];
  await dev.send('CURSOR', { patternId: id, track: 2, row: 5, column: h.E.Column.NOTE, flags: 1, selTrack0: NONE });
  mark = h.calls.length;
  await op({ op: R.PASTE, track0: 2, row0: 5, track1: 2, row1: 5 });
  assert.equal(h.step(2, 5).note, 70); assert.deepEqual(previews(h, mark).map(payload => [payload.track, payload.step.note]), [[2, 70]]);
  // The cursor step has no note: the first changed step with one.
  await dev.send('CURSOR', { patternId: id, track: 3, row: 0, column: h.E.Column.NOTE, flags: 1, selTrack0: 0, selRow0: 0, selTrack1: 3, selRow1: 0 });
  mark = h.calls.length;
  await op({ op: R.TRANSPOSE, arg1: 2, track1: 3, row1: 0 });
  assert.deepEqual(previews(h, mark).map(payload => [payload.track, payload.step.note]), [[0, h.step(0, 0).note]]);
  mirrors(h, dev);
});

// ---- Plug-in macros as step FX (dynamic FX_TABLE entries, PT.locks) -------------------------------------------------
/* Track 1 plays "Analog Lab" (NKS pages: Cutoff, Reso, Env on page Main, Wave on page Osc), track 2 "Pigments" (plug-in
   pages generated from `pigCount` parameters, Param 1..n), track 0 a sampler. */
async function macroRig({ pigCount = 12, scripts = [], pigSteps = 0 } = {}) {
  const h = session({ scripts }), p = h.state.project;
  const plug = (track, inst, entry) => {
    Object.assign(p.instruments[inst], { type: 'plugin', name: entry.name });
    p.tracks[track].instrument = inst;
    p.audioPlugins.push({ owner: `track:${p.tracks[track].routingID}`, kind: 'instrument', slot: 0, component: 'aufx:test', format: 'AU', ...entry });
  };
  const nksParam = (slot, name, id) => ({ slot, name, mapped: true, parameterID: id });
  plug(1, 1, { instanceID: 'nks-1', name: 'Analog Lab',
    nks: { name: 'Analog Lab', pages: [{ name: 'Main', parameters: [nksParam(0, 'Cutoff', 10), nksParam(1, 'Reso', 11), nksParam(3, 'Env', 12)] }, { name: 'Osc', parameters: [nksParam(0, 'Wave', 20)] }] },
    parameters: [['10', 'Cutoff', .64], ['11', 'Reso', .1], ['12', 'Env', .3], ['20', 'Wave', .5]].map(([address, name, normalized]) => ({ address, name, normalized, display: `${normalized}`, writable: true })) });
  plug(2, 2, { instanceID: 'pig-1', name: 'Pigments',
    parameters: Array.from({ length: pigCount }, (_, i) => ({ address: String(i), name: `Param ${i + 1}`, normalized: i / 100, display: `${i}%`, writable: true,
      ...(pigSteps && i === 0 ? { stepCount: pigSteps } : {}) })) });
  clearPattern(h, p.patterns.find(item => item.id === p.activePattern));
  // The engine answers parameter reads with the plug-in's parameters.
  h.replies['plugin.parameters'] = payload => {
    const plugin = h.state.project.audioPlugins.find(item => item.instanceID === payload.instanceID || (item.owner === payload.owner && item.kind === (payload.kind || 'instrument')));
    return { parameters: plugin ? plugin.parameters : [] };
  };
  const dev = await h.connect();
  await dev.send('VIEW_PATTERN', { patternId: NONE, trackStart: 0, trackCount: 8 });
  h.E = h.proto.enums; h.B = h.E.CellBits;
  const id = h.ST.pattern().id;
  const cursor = async (track, row = 0, column = h.E.Column.FX1) => dev.send('CURSOR', { patternId: id, track, row, column, flags: 1, selTrack0: NONE });
  // The standard effects: the 16 of 0.2.3 and the 11 added in 0.2.4.
  const macros = () => dev.fx.slice(STANDARD_COUNT);
  const names = () => macros().map(entry => `${String.fromCharCode(entry.letter)}:${entry.name}`);
  const typeOf = (instanceID, address) => h.PT.locks.wireType(instanceID, address);
  return { h, dev, id, cursor, macros, names, typeOf };
}

const STANDARD_COUNT = 27;
test('macros: the cursor track\'s NKS macros follow the standard effects (digits, names, current value as default); a sampler track lists none', async () => {
  const { h, dev, cursor, macros, names } = await macroRig();
  const standard = dev.fx.slice(0, STANDARD_COUNT).map(entry => [entry.type, String.fromCharCode(entry.letter)]);
  assert.deepEqual(standard, plain(h.PT.STANDARD_FX.map(entry => [entry.type, entry.letter])), 'standard effects keep order and ids');
  assert.equal(standard.length, STANDARD_COUNT);
  assert.equal(dev.fx.length, STANDARD_COUNT, 'track 0 (sampler): no macros, no legacy X');
  const before = dev.sent('FX_TABLE').length;
  await cursor(1);
  assert.deepEqual(names(), ['1:Cutoff', '2:Reso', '3:Env', '4:Wave']);
  assert.deepEqual(macros().map(entry => [entry.min, entry.max, entry.def, entry.format]), [[0, 100, 64, 0], [0, 100, 10, 0], [0, 100, 30, 0], [0, 100, 50, 0]]);
  assert.ok(macros().every(entry => entry.type >= 32), 'ids from 32');
  assert.equal(dev.sent('FX_TABLE').length, before + 1, 'sent once on the track change');
  // Moving inside the track (another row) does not resend.
  await cursor(1, 5); await cursor(1, 6);
  assert.equal(dev.sent('FX_TABLE').length, before + 1, 'no resend without a change');
  await cursor(0);
  assert.equal(dev.fx.length, STANDARD_COUNT, 'back on the sampler track: none');
  assert.deepEqual(dev.errors, []);
});

test('macros: another plug-in track swaps the entries; ids stay stable and cells round-trip (cell -> host fx -> cell)', async () => {
  const { h, dev, id, cursor, macros, names, typeOf } = await macroRig({ pigCount: 12 }), PT = h.PT;
  await cursor(1);
  const cutoff = macros()[0].type;
  await cursor(2);
  assert.deepEqual(names().slice(0, 11), ['1:Param 1', '2:Param 2', '3:Param 3', '4:Param 4', '5:Param 5', '6:Param 6', '7:Param 7', '8:Param 8', '9:Param 9', '0:Param 10', 'a:11 Param 11']);
  assert.equal(macros().length, 12);
  await cursor(1);
  assert.equal(macros()[0].type, cutoff, 'the same id after the table changed twice');
  assert.equal(typeOf('nks-1', '10'), cutoff);
  // Round trip.
  const fx = { type: 'plugin', instanceID: 'pig-1', address: '3', name: 'Param 4', value: .37 };
  const wire = PT.fxToWire(fx);
  assert.deepEqual(plain(wire), { type: typeOf('pig-1', '3'), value: 37 });
  assert.deepEqual(plain(PT.fxFromWire(wire.type, wire.value, fx, { track: 2 })), fx);
  assert.deepEqual(plain(PT.fxToWire(PT.fxFromWire(wire.type, 80, null, { track: 2 }))), { type: wire.type, value: 80 });
  assert.equal(PT.locks.paramOf(cutoff).address, '10');
  void id; assert.deepEqual(dev.errors, []);
});

test('macros: existing locks in the window are always in the table (other tracks too, with their letter), also when the cap is hit', async () => {
  const { h, dev, id, cursor, macros, names, typeOf } = await macroRig({ pigCount: 40 });
  const lock = (instanceID, address, name, value) => ({ type: 'plugin', instanceID, address, name, value });
  h.ST.mutate('locks', q => { const pat = q.patterns.find(item => item.id === id);
    pat.steps[1][4] = { note: 60, instrument: 1, velocity: 100, gate: 0, fx1: lock('nks-1', '12', 'Env', .25) };
    pat.steps[2][9] = { note: -3, fx2: lock('pig-1', '39', 'Param 40', .5) };
    pat.steps[0][3] = { note: -3, fx1: lock('gone-1', '7', 'Old', .1) }; });
  h.emit('status', {}); await h.settle();
  // Cursor on the sampler: the window's locks only.
  assert.deepEqual(names(), ['X:Old', '3:T2 Env', `${h.PT.locks.letterFor(40)}:T3 Param 40`], 'letters: the macro position on its own track; X for a parameter on no page');
  assert.equal(dev.cell(1, 4).fx1Type, typeOf('nks-1', '12')); assert.equal(dev.cell(1, 4).fx1Value, 25);
  assert.equal(dev.cell(0, 3).fx1Type, typeOf('gone-1', '7'), 'a lock of a removed plug-in still has its own type');
  // Cursor on Pigments (40 macros): 48 entries at most, every lock kept.
  await cursor(2);
  assert.equal(dev.fx.length, 48, 'the cap');
  const listed = new Set(macros().map(entry => entry.type));
  for (const [i, a] of [['nks-1', '12'], ['pig-1', '39'], ['gone-1', '7']]) assert.ok(listed.has(typeOf(i, a)), `${i}/${a} is listed`);
  assert.equal(macros()[0].name, 'Param 1', 'the cursor track first');
  const p40 = macros().find(entry => entry.type === typeOf('pig-1', '39'));
  assert.equal(p40.name, '40 Param 40'); assert.equal(String.fromCharCode(p40.letter), h.PT.locks.letterFor(40));
  assert.deepEqual(dev.errors, []);
});

test('macros: STEP_WRITE creates a lock (type only: the current value), edits keep identity, refusals send the old cells back, delete clears', async () => {
  const { h, dev, id, cursor, typeOf } = await macroRig(), B = h.B;
  await cursor(1, 2);
  const cut = typeOf('nks-1', '10');
  // The device took the default (64) from the table: the lock starts from the parameter's exact value.
  await dev.send('STEP_WRITE', { patternId: id, gesture: 4, cells: [write(1, 2, { setMask: B.FX1, fx1Type: cut, fx1Value: 64 })] });
  assert.deepEqual(plain(h.step(1, 2)), { note: -3, fx1: { type: 'plugin', instanceID: 'nks-1', address: '10', name: 'Cutoff', value: .64 } });
  assert.equal(dev.cell(1, 2).fx1Type, cut);
  await dev.send('STEP_WRITE', { patternId: id, gesture: 4, cells: [write(1, 2, { setMask: B.FX1, fx1Type: cut, fx1Value: 70 })] });
  await dev.send('STEP_WRITE', { patternId: id, gesture: 4, cells: [write(1, 2, { setMask: B.FX1, fx1Type: cut, fx1Value: 71 })] });
  assert.deepEqual(plain(h.step(1, 2).fx1), { type: 'plugin', instanceID: 'nks-1', address: '10', name: 'Cutoff', value: .71 });
  assert.deepEqual(h.undoLabels(), ['Tracker: edit step'], 'one undo step per gesture');
  // A second lock in FX2 with an explicit value.
  await dev.send('STEP_WRITE', { patternId: id, gesture: 0, cells: [write(1, 2, { setMask: B.FX2, fx2Type: typeOf('nks-1', '20'), fx2Value: 15 })] });
  assert.deepEqual(plain(h.step(1, 2).fx2), { type: 'plugin', instanceID: 'nks-1', address: '20', name: 'Wave', value: .15 });
  // Analog Lab's macro on track 2 (Pigments): refused, the old cell back.
  dev.window.cells[3][2] = { fx1Type: cut, fx1Value: 50 };
  const undo = h.state.undo.length;
  await dev.send('STEP_WRITE', { patternId: id, gesture: 0, cells: [write(2, 3, { setMask: B.FX1, fx1Type: cut, fx1Value: 50 })] });
  assert.equal(dev.lastToast(), "That macro belongs to another track's plug-in");
  assert.equal(h.step(2, 3), null); assert.equal(h.state.undo.length, undo);
  mirrors(h, dev, 'refused macro');
  // The legacy X still cannot create a lock.
  await dev.send('STEP_WRITE', { patternId: id, gesture: 0, cells: [write(1, 7, { setMask: B.FX1, fx1Type: h.PT.PLUGIN_TYPE, fx1Value: 50 })] });
  assert.equal(dev.lastToast(), h.PT.LOCK_REFUSAL); assert.equal(h.step(1, 7), null);
  // Delete.
  await dev.send('STEP_WRITE', { patternId: id, gesture: 0, cells: [write(1, 2, { clearMask: B.FX1 })] });
  assert.equal(h.step(1, 2).fx1, undefined); assert.equal(h.step(1, 2).fx2.address, '20');
  mirrors(h, dev);
});

test('macros: an existing lock of a removed plug-in keeps its identity when its value is rewritten', async () => {
  const { h, dev, id, typeOf } = await macroRig(), B = h.B;
  h.ST.mutate('lock', q => { q.patterns.find(item => item.id === id).steps[0][2] = { note: 60, instrument: 0, velocity: 100, gate: 0, fx1: { type: 'plugin', instanceID: 'inst-1', address: '42', name: 'Cutoff', value: .2 } }; });
  h.emit('status', {}); await h.settle();
  const type = typeOf('inst-1', '42');
  assert.equal(dev.cell(0, 2).fx1Type, type); assert.equal(dev.cell(0, 2).fx1Value, 20);
  await dev.send('STEP_WRITE', { patternId: id, gesture: 3, cells: [write(0, 2, { setMask: B.FX1, fx1Type: type, fx1Value: 75 })] });
  assert.deepEqual(plain(h.step(0, 2).fx1), { type: 'plugin', instanceID: 'inst-1', address: '42', name: 'Cutoff', value: .75 });
  // The legacy type 17 still rewrites an existing lock.
  await dev.send('STEP_WRITE', { patternId: id, gesture: 0, cells: [write(0, 2, { setMask: B.FX1, fx1Type: h.PT.PLUGIN_TYPE, fx1Value: 30 })] });
  assert.equal(h.step(0, 2).fx1.value, .3); assert.equal(h.step(0, 2).fx1.address, '42');
  mirrors(h, dev);
});

test('macros: FILL From-To over 8 rows writes a ramp of locks; another track\'s plug-in is refused', async () => {
  const { h, dev, id, cursor, typeOf } = await macroRig(), E = h.E;
  await cursor(2);
  const type = typeOf('pig-1', '1');
  await dev.send('FILL', { patternId: id, track0: 2, row0: 0, track1: 2, row1: 7, column: E.FillColumn.FX1, where: E.FillWhere.EACH, density: 1, param: type, type: E.FillType.FROM_TO, from: 0, to: 70 });
  assert.deepEqual(Array.from({ length: 8 }, (_, r) => h.step(2, r)?.fx1?.value), [0, .1, .2, .3, .4, .5, .6, .7]);
  assert.deepEqual(plain(h.step(2, 3).fx1), { type: 'plugin', instanceID: 'pig-1', address: '1', name: 'Param 2', value: .3 });
  assert.deepEqual(h.undoLabels(), ['Tracker: fill']);
  await dev.send('FILL', { patternId: id, track0: 1, row0: 0, track1: 1, row1: 7, column: E.FillColumn.FX1, where: E.FillWhere.EACH, density: 1, param: type, type: E.FillType.CONSTANT, from: 10 });
  assert.equal(dev.lastToast(), "That macro belongs to another track's plug-in"); assert.equal(h.step(1, 0), null);
  assert.equal(h.undoLabels().length, 1);
  mirrors(h, dev);
});

test('macros: FX_TYPE_SET / SET_FX_VALUE / FX_VALUE_DELTA on a selection; paste of another track\'s lock is refused', async () => {
  const { h, dev, id, cursor, typeOf } = await macroRig(), B = h.B, R = h.E.RangeOp;
  await cursor(1);
  const op = fields => dev.send('RANGE_OP', { patternId: id, track0: 1, row0: 0, track1: 2, row1: 3, columns: B.FX1, arg1: 0, arg2: 0, gesture: 0, ...fields });
  h.ST.mutate('notes', q => { const pat = q.patterns.find(item => item.id === id); for (let r = 0; r < 4; r++) { pat.steps[1][r] = { note: 60, instrument: 1, velocity: 100, gate: 0 }; pat.steps[2][r] = { note: 62, instrument: 2, velocity: 100, gate: 0 }; } });
  h.emit('status', {}); await h.settle();
  const reso = typeOf('nks-1', '11');
  await op({ op: R.FX_TYPE_SET, arg1: reso });
  assert.deepEqual([0, 1, 2, 3].map(r => h.step(1, r).fx1?.value), [.1, .1, .1, .1], 'track 1: Reso at its current value');
  assert.deepEqual([0, 1, 2, 3].map(r => h.step(2, r).fx1), [undefined, undefined, undefined, undefined], 'track 2: refused');
  assert.equal(dev.lastToast(), "That macro belongs to another track's plug-in");
  await op({ op: R.SET_FX_VALUE, arg1: 40 });
  assert.deepEqual([0, 1, 2, 3].map(r => h.step(1, r).fx1.value), [.4, .4, .4, .4]);
  await op({ op: R.FX_VALUE_DELTA, arg1: 5, gesture: 9 }); await op({ op: R.FX_VALUE_DELTA, arg1: 5, gesture: 9 });
  assert.deepEqual(plain(h.step(1, 2).fx1), { type: 'plugin', instanceID: 'nks-1', address: '11', name: 'Reso', value: .5 });
  assert.equal(h.undoLabels().filter(label => label === 'Tracker: change effect').length, 2, 'one step for SET, one for the delta gesture');
  // Copy track 1 row 0 (a Reso lock) and paste it onto track 2: the lock is not pasted, the note is.
  await dev.send('RANGE_OP', { patternId: id, op: R.COPY, track0: 1, row0: 0, track1: 1, row1: 0, columns: 0, arg1: 0, arg2: 0, gesture: 0 });
  await dev.send('RANGE_OP', { patternId: id, op: R.PASTE, track0: 2, row0: 6, track1: 2, row1: 6, columns: 0, arg1: 0, arg2: 0, gesture: 0 });
  assert.equal(h.step(2, 6).note, 60); assert.equal(h.step(2, 6).fx1, undefined);
  assert.equal(dev.lastToast(), "That macro belongs to another track's plug-in");
  // Pasting on its own track keeps it.
  await dev.send('RANGE_OP', { patternId: id, op: R.PASTE, track0: 1, row0: 6, track1: 1, row1: 6, columns: 0, arg1: 0, arg2: 0, gesture: 0 });
  assert.equal(h.step(1, 6).fx1.address, '11');
  // Clear of the FX column removes the locks.
  await op({ op: R.CLEAR, track1: 1 });
  assert.deepEqual([0, 1, 2, 3].map(r => h.step(1, r).fx1), [undefined, undefined, undefined, undefined]);
  mirrors(h, dev);
});

test('paste: the Mac keyboard and the device paste the same clipboard to the same steps (own track, another plug-in\'s track, a group member)', async () => {
  const { h, dev, id } = await macroRig(), R = h.E.RangeOp;
  const lock = { type: 'plugin', instanceID: 'nks-1', address: '11', name: 'Reso', value: .4 };
  const copied = [[{ note: 60, instrument: 1, velocity: 100, gate: 0, fx1: lock, fx2: { type: 'pan', value: .25 } }, null, { note: 64, instrument: 7, velocity: 90, gate: 0 }]];
  // Paste the clipboard copied from track 1 at (track, 8) over `prior` on both paths; each path's result, as written.
  async function both(track, prior) {
    const results = {};
    for (const path of ['keyboard', 'device']) {
      h.ST.mutate('prior', q => { const pat = q.patterns.find(item => item.id === id); for (let r = 8; r < 11; r++) pat.steps[track][r] = r === 8 && prior ? structuredClone(prior) : null; });
      h.emit('status', {}); await h.settle();
      h.state.clipboard = structuredClone(copied); h.state.clipboardInstruments = [1];
      dev.toasts.length = 0;
      if (path === 'keyboard') { h.state.track = track; h.state.row = 8; h.state.selection = null; h.ST.pasteSelection(); h.emit('status', {}); await h.settle(); }
      else await dev.send('RANGE_OP', { patternId: id, op: R.PASTE, track0: track, row0: 8, track1: track, row1: 8, columns: 0, arg1: 0, arg2: 0, gesture: 0 });
      results[path] = plain([8, 9, 10].map(r => h.step(track, r) ?? null));
    }
    assert.deepEqual(results.keyboard, results.device, `track ${track}: both paths write the same steps`);
    mirrors(h, dev, `paste onto track ${track}`);
    return results.keyboard;
  }
  // (a) Its own track: the lock is pasted as copied.
  const own = await both(1, null);
  assert.deepEqual(own[0], plain(copied[0][0])); assert.equal(own[1], null); assert.deepEqual(own[2], plain(copied[0][2]));
  // (b) Another track with another plug-in (Pigments): the Analog Lab lock is not pasted; the slot keeps what it had.
  const other = await both(2, { note: -3, fx1: { type: 'reverse', value: 1 } });
  assert.deepEqual(other[0], { note: 60, instrument: 1, velocity: 100, gate: 0, fx1: { type: 'reverse', value: 1 }, fx2: { type: 'pan', value: .25 } });
  assert.equal((await both(2, null))[0].fx1, undefined, 'the keyboard path no longer carries a lock of another track\'s plug-in');
  // (c) Tracks 1 and 2 as members of one group: the source track's instrument becomes the member's (2); another stays (7).
  h.ST.mutate('group', q => { q.groups = [{ id: 'g', name: 'Synths', busID: 'gb' }]; q.tracks[1].groupID = 'g'; q.tracks[2].groupID = 'g'; });
  assert.ok(h.win.STGroups.ofTrack(h.state.project, 2), 'track 2 is a group member');
  const member = await both(2, null);
  assert.equal(member[0].instrument, 2); assert.equal(member[0].fx1, undefined); assert.equal(member[2].instrument, 7);
});

test('macros: a stepped parameter snaps to its steps (and the jog moves at least one step)', async () => {
  const { h, dev, id, cursor, typeOf } = await macroRig({ scripts: ['fine-control.js'], pigSteps: 4 }), B = h.B, R = h.E.RangeOp;
  await cursor(2);
  assert.equal(h.PT.locks.forTrack(2)[0].stepCount, 4);
  const type = typeOf('pig-1', '0');
  await dev.send('STEP_WRITE', { patternId: id, gesture: 0, cells: [write(2, 0, { setMask: B.FX1, fx1Type: type, fx1Value: 60 })] });
  assert.equal(h.step(2, 0).fx1.value, .5, '60 -> the nearest of 0, .25, .5, .75, 1');
  assert.equal(dev.cell(2, 0).fx1Value, 50, 'the device gets the snapped value');
  await dev.send('STEP_WRITE', { patternId: id, gesture: 0, cells: [write(2, 0, { setMask: B.FX1, fx1Type: type, fx1Value: 51 })] });
  assert.equal(h.step(2, 0).fx1.value, .75, 'one jog detent up: the next step');
  await dev.send('RANGE_OP', { patternId: id, op: R.FX_VALUE_DELTA, track0: 2, row0: 0, track1: 2, row1: 0, columns: B.FX1, arg1: -1, arg2: 0, gesture: 0 });
  assert.equal(h.step(2, 0).fx1.value, .5);
  h.PT.locks.write(id, 2, 1, 0, { instanceID: 'pig-1', address: '0', name: 'Param 1' }, .3);
  assert.equal(h.step(2, 1).fx1.value, .25);
  await h.settle();
  mirrors(h, dev);
});

test('macros: a lock write on a step with a note auditions the step with the lock; PT.locks.write refuses other tracks', async () => {
  const { h, dev, id, cursor, typeOf } = await macroRig(), B = h.B;
  await cursor(1, 4);
  h.ST.mutate('note', q => { q.patterns.find(item => item.id === id).steps[1][4] = { note: 60, instrument: 1, velocity: 100, gate: 0 }; });
  h.emit('status', {}); await h.settle();
  let mark = h.calls.length;
  await dev.send('STEP_WRITE', { patternId: id, gesture: 0, cells: [write(1, 4, { setMask: B.FX1, fx1Type: typeOf('nks-1', '12'), fx1Value: 80 })] });
  const list = previews(h, mark);
  assert.equal(list.length, 1, 'one audition');
  const at = name => h.calls.findIndex((call, i) => i >= mark && call.command === name);
  assert.ok(at('engine.project') >= 0 && at('engine.project') < at('step.preview'), 'the engine gets the project before the audition plays');
  assert.deepEqual(list[0].step.fx1, { type: 'plugin', instanceID: 'nks-1', address: '12', name: 'Env', value: .8 });
  // The API: the follow-up's "hold FX and turn a macro".
  mark = h.calls.length;
  assert.equal(h.PT.locks.write(id, 1, 4, null, { instanceID: 'nks-1', address: '10', name: 'Cutoff' }, .5, { gesture: 2 }), true);
  assert.equal(h.step(1, 4).fx2.address, '10', 'the first free slot');
  h.PT.locks.write(id, 1, 4, null, { instanceID: 'nks-1', address: '10', name: 'Cutoff' }, .55, { gesture: 2 });
  assert.equal(h.step(1, 4).fx2.value, .55, 'the same slot again');
  assert.equal(h.undoLabels().filter(label => label === 'Tracker: step lock').length, 1, 'one undo step per gesture');
  await h.settle();
  assert.ok(previews(h, mark).length >= 1, 'auditioned');
  assert.equal(h.PT.locks.write(id, 2, 4, null, { instanceID: 'nks-1', address: '10' }, .5), false);
  await h.settle();
  assert.equal(dev.lastToast(), "That macro belongs to another track's plug-in");
  assert.deepEqual(plain(h.PT.locks.forTrack(1).map(m => [m.n, m.name, m.address, m.value])), [[1, 'Cutoff', '10', .64], [2, 'Reso', '11', .1], [3, 'Env', '12', .3], [4, 'Wave', '20', .5]]);
  await h.settle();
  mirrors(h, dev);
});

// ---- The current instrument and the device cursor (Config "Instrument follows track") -----------------------------
test('current instrument: kept across sample tracks (Polyend-style); plug-in and MIDI tracks select their own; back to the last sample one', async () => {
  const { h, dev, id } = await editing(0, 0), B = h.B, p = h.state.project;
  h.ST.mutate('setup', q => {
    Object.assign(q.instruments[6], { type: 'plugin', name: 'Synth' }); q.tracks[6].instrument = 6;
    q.audioPlugins.push({ owner: `track:${q.tracks[6].routingID}`, kind: 'instrument', slot: 0, instanceID: 'syn-1', name: 'Synth', component: 'aufx:syn', format: 'AU', parameters: [] });
    Object.assign(q.instruments[7], { type: 'midi', name: 'Summit', midiChannel: 1 }); q.tracks[7].instrument = 7;
    q.tracks[1].instrument = 5;
  });
  h.emit('status', {}); await h.settle();
  const cursor = (track, row = 0) => dev.send('CURSOR', { patternId: id, track, row, column: h.E.Column.NOTE, flags: 1, selTrack0: NONE });
  h.state.instrument = 3; h.emit('status', {}); await h.settle();
  assert.equal(dev.project.currentInstrument, 3);
  await cursor(1);
  assert.equal(h.state.track, 1); assert.equal(h.state.instrument, 3, 'sample track B (own instrument 5): 3 stays current');
  assert.equal(dev.project.currentInstrument, 3, 'PROJECT.currentInstrument stays 3');
  // A pad note on track B: written and auditioned with 3 (note only, and with the device's explicit instrument).
  let mark = h.calls.length;
  await dev.send('STEP_WRITE', { patternId: id, gesture: 0, cells: [write(1, 0, { setMask: B.NOTE, note: 60 })] });
  assert.equal(h.step(1, 0).instrument, 3);
  assert.equal(previews(h, mark).at(-1)?.instrument, 3, 'auditioned with 3');
  await dev.send('STEP_WRITE', { patternId: id, gesture: 0, cells: [write(1, 1, { setMask: B.NOTE | B.INSTR, note: 62, instr: dev.project.currentInstrument })] });
  assert.equal(h.step(1, 1).instrument, 3);
  // Onto the plug-in track: its plug-in becomes current, a note there is written with it.
  await cursor(6);
  assert.equal(h.state.instrument, 6); assert.equal(dev.project.currentInstrument, 6);
  mark = h.calls.length;
  await dev.send('STEP_WRITE', { patternId: id, gesture: 0, cells: [write(6, 0, { setMask: B.NOTE, note: 64 })] });
  assert.equal(h.step(6, 0).instrument, 6); assert.equal(previews(h, mark).at(-1)?.instrument, 6);
  // MIDI track: its own instrument; back to a sample track: the last sample instrument (3), not the track's (5).
  await cursor(7); assert.equal(h.state.instrument, 7);
  await cursor(1); assert.equal(h.state.instrument, 3, 'back to the last sample instrument');
  // On: the app's behaviour, the track's instrument on every track change.
  h.PT.prefs.instrumentFollowsTrack = true;
  await cursor(2); assert.equal(h.state.instrument, p.tracks[2].instrument);
  await cursor(1); assert.equal(h.state.instrument, 5);
  h.PT.prefs.instrumentFollowsTrack = false;
  mirrors(h, dev);
});

test('current instrument follows what you work on: a noted step under the cursor, not an empty one; playhead riding waits for the stop; range edits; an explicit pick wins', async () => {
  const { h, dev, id } = await editing(0, 0), R = h.E.RangeOp, C = h.E.Column;
  h.ST.mutate('setup', q => {
    const pat = q.patterns.find(item => item.id === id);
    q.tracks[2].instrument = 4; q.instruments[4].name = 'Vocal chops';
    pat.steps[2][3] = { note: 60, velocity: 100, gate: 0 };                     // no instrument of its own: the track's (4)
    pat.steps[2][5] = { note: 64, instrument: 2, velocity: 100, gate: 0 };      // its own: 2
    pat.steps[2][9] = { note: 67, velocity: 100, gate: 0 };
  });
  h.state.instrument = 1; h.emit('status', {}); await h.settle();
  const cursor = (track, row, fields = {}) => dev.send('CURSOR', { patternId: id, track, row, column: C.NOTE, flags: 0, selTrack0: NONE, ...fields });
  await cursor(2, 0); assert.equal(h.state.instrument, 1, 'an empty step keeps the instrument');
  await cursor(2, 3); assert.equal(h.state.instrument, 4, 'a step with a note: the track\'s instrument'); assert.equal(dev.project.currentInstrument, 4);
  await cursor(2, 5); assert.equal(h.state.instrument, 2, 'the step\'s own instrument');
  await cursor(2, 6); assert.equal(h.state.instrument, 2, 'empty: kept');
  // An explicit pick wins until the cursor goes to another step with a note.
  await cursor(2, 5);
  await dev.send('INSTRUMENT_OP', { op: h.E.InstrumentOp.SELECT, instrument: 6 });
  await cursor(2, 5, { column: C.INSTR }); assert.equal(h.state.instrument, 6, 'the same step: the pick stays');
  await cursor(2, 6); assert.equal(h.state.instrument, 6);
  await cursor(2, 3); assert.equal(h.state.instrument, 4, 'another noted step adopts again');
  // Playback (edit mode off: the cursor rides the playhead): nothing on the way, once when it stops.
  h.state.instrument = 1;
  h.emit('status', { playing: true, pattern: id, row: 4 }); await h.settle();
  for (const row of [4, 5, 6, 7, 8, 9]) await cursor(2, row);
  assert.equal(h.state.instrument, 1, 'no change while the cursor rides the playhead');
  h.emit('status', { playing: false, pattern: id, row: 9 }); await h.settle(); h.emit('status', { playing: false }); await h.settle();
  assert.equal(h.state.row, 9); assert.equal(h.state.instrument, 4, 'stopped: the step under the cursor (row 9, track instrument 4)');
  // Playing in edit mode: the cursor is the user's, it adopts.
  h.emit('status', { playing: true, pattern: id, row: 0 }); await h.settle();
  await cursor(2, 5, { flags: 1 }); assert.equal(h.state.instrument, 2);
  h.emit('status', { playing: false }); await h.settle();
  // A range edit: the step at the cursor, else the first changed step with a note.
  await cursor(0, 0); h.state.instrument = 1;
  await dev.send('RANGE_OP', { patternId: id, op: R.TRANSPOSE, track0: 0, row0: 0, track1: 3, row1: 15, columns: h.B.NOTE, arg1: 2 });
  assert.equal(h.step(2, 3).note, 62); assert.equal(h.state.instrument, 4, 'the first changed step with a note (cursor step empty)');
  await cursor(2, 5, { selTrack0: 0, selRow0: 0, selTrack1: 3, selRow1: 15 });
  await dev.send('RANGE_OP', { patternId: id, op: R.SET_INSTRUMENT, track0: 0, row0: 0, track1: 3, row1: 15, columns: h.B.INSTR, arg1: 7 });
  assert.equal(h.state.instrument, 7, 'SET_INSTRUMENT: the new instrument');
  // Setting On: the track's instrument on track changes, as that mode defines (no step adoption).
  h.PT.prefs.instrumentFollowsTrack = true;
  await cursor(1, 0); assert.equal(h.state.instrument, h.state.project.tracks[1].instrument);
  await cursor(2, 9); assert.equal(h.state.instrument, 4);
  h.PT.prefs.instrumentFollowsTrack = false;
  mirrors(h, dev);
});

test('the owner\'s scenario: cursor on a vocal step, select all, transpose, Params: the Instrument page shows the vocal instrument', async () => {
  const { h, dev, id } = await editing(0, 0), C = h.E.Column;
  h.ST.mutate('setup', q => {
    const pat = q.patterns.find(item => item.id === id);
    q.tracks[3].instrument = 5; q.instruments[5].name = 'Vocal';
    for (const r of [0, 4, 8]) pat.steps[3][r] = { note: 57 + r, velocity: 100, gate: 0 };
  });
  h.state.instrument = 0; h.emit('status', {}); await h.settle();
  await dev.send('CURSOR', { patternId: id, track: 3, row: 2, column: C.NOTE, flags: 1, selTrack0: NONE });
  assert.equal(h.state.instrument, 0, 'an empty vocal row: kept so far');
  // Select all on the vocal track (Shift + Up twice = the whole pattern) and transpose by jog.
  const len = h.ST.pattern().length;
  await dev.send('CURSOR', { patternId: id, track: 3, row: 0, column: C.NOTE, flags: 1, selTrack0: 0, selRow0: 0, selTrack1: 7, selRow1: len - 1 });
  await dev.send('RANGE_OP', { patternId: id, op: h.E.RangeOp.TRANSPOSE, track0: 0, row0: 0, track1: 7, row1: len - 1, columns: h.B.NOTE, arg1: 1 });
  assert.equal(h.step(3, 0).note, 58);
  assert.equal(h.state.instrument, 5); assert.equal(dev.project.currentInstrument, 5);
  await dev.showScreen(h.E.Screen.INSTRUMENT);
  assert.equal(dev.page.rightTitle, '6. Vocal', 'the Instrument page is the vocal instrument');
});

// ---- Device edits reach the engine at once (polyend-core.js publishNow) ---------------------------------------------
const projectSends = (h, from = 0) => h.calls.slice(from).filter(call => call.command === 'engine.project');
test('engine: a burst of 20 STEP_WRITEs 5 ms apart is published DURING the burst (coalesced), the last one with the final step', async () => {
  const { h, dev } = await viewing(8), B = h.B, id = h.ST.pattern().id;
  clearPattern(h); h.emit('status', {}); await h.settle();
  const mark = h.calls.length, during = [];
  for (let i = 0; i < 20; i++) {
    await emitNow(h, [['STEP_WRITE', { patternId: id, gesture: 7, cells: [write(0, 0, { setMask: B.NOTE, note: 40 + i })] }]]);
    during.push(projectSends(h, mark).length);
    h.advance(5);
  }
  assert.ok(during[0] >= 1, 'the first edit is published at once');
  assert.ok(during[9] >= 2 && during[19] > during[9], `published while the burst runs: ${during.join(',')}`);
  await h.settle();
  const sent = projectSends(h, mark);
  assert.ok(sent.length <= 12, `coalesced (at most one per 16 ms): ${sent.length}`);
  assert.equal(sent.at(-1).payload.project.patterns.find(pat => pat.id === id).steps[0][0].note, 59, 'the last publication carries the final step');
  assert.deepEqual(h.undoLabels(), ['Tracker: edit step'], 'still one undo step for the gesture');
});

test('engine: a mute toggle and a tempo jog from the device publish at once', async () => {
  const { h, dev } = await viewing(8), T = h.E.TrackOp, O = h.E.TransportOp;
  await h.settle(1000);
  let mark = h.calls.length;
  await emitNow(h, [['TRACK_OP', { op: T.MUTE_TOGGLE, track: 2, arg: 0, text: '' }]]);
  assert.equal(h.state.project.tracks[2].mute, true);
  assert.equal(projectSends(h, mark).length, 1, 'mute: published without waiting for the debounce');
  assert.equal(projectSends(h, mark)[0].payload.project.tracks[2].mute, true);
  await h.settle(1000);
  mark = h.calls.length;
  const bpm = h.state.project.bpm, counts = [];
  for (let i = 0; i < 6; i++) { await emitNow(h, [['TRANSPORT_OP', { op: O.BPM_DELTA10, arg: 10, arg2: 0 }]]); counts.push(projectSends(h, mark).length); h.advance(20); }
  assert.ok(counts[0] >= 1 && counts[5] >= 3, `tempo published during the turn: ${counts.join(',')}`);
  await h.settle();
  assert.equal(projectSends(h, mark).at(-1).payload.project.bpm, Number((bpm + 6).toFixed(2)));
  void dev;
});

// ---- Rec arms SuperTracker (ui/polyend-core.js) and pads handed to the host (ui/polyend-pattern.js) ----------------
/** Viewing, empty pattern, cursor track 0 row 4, edit step 2, the stored placement `placement` (a localStorage spy). */
async function recSession({ placement = 'live', device = null } = {}) {
  const { h, dev } = await viewing(8, 0, device);
  clearPattern(h); h.state.undo = []; h.state.redo = [];
  Object.assign(h.state, { recordPlacement: placement, editStep: 2, track: 0, row: 4, instrument: h.state.project.tracks[0].instrument,
    scale: 'chromatic', octave: 4, root: 0, keyVelocity: 100, view: 'pattern' });
  const stored = [];
  h.win.localStorage.setItem = (key, value) => stored.push([key, value]);
  h.emit('status', { playing: false }); await h.settle();
  const id = h.ST.pattern().id, C = h.E.Column;
  const cursor = (flags, fields = {}) => dev.send('CURSOR', { patternId: id, track: h.state.track, row: h.state.row, column: C.NOTE, flags, selTrack0: NONE, ...fields });
  // A MIDI keyboard key as the native side reports it while armed: pending, then the audio thread's acknowledgement.
  let requestID = 0;
  const edges = new Map();
  const midiPending = (on, token, note) => {
    const payload = { on, inputOwner: token, recordingPending: true, source: 1, channel: 1, track: h.state.track, instrument: h.state.instrument, note, velocity: 93 };
    edges.set(token + ':' + on, { payload, context: plain(h.win.STInputCapture.recordingContext()), requestID: String(++requestID) });
    h.win.nativeEvent({ type: 'midi.note', payload });
  };
  const midiAck = (on, token, extra = {}) => {
    const { payload, context, requestID: rid } = edges.get(token + ':' + on), status = h.state.status || {};
    h.win.nativeEvent({ type: 'midi.note', payload: { ...payload, recordingPending: false, recordingOnly: true, inputAcknowledgement: { inputOwner: token, requestID: rid,
      status: 'applied', applied: true, playing: !!h.state.playing, recording: true, on, pattern: status.pattern ?? id, row: status.row ?? 0, sequence: 0, track: payload.track,
      instrument: payload.instrument, note: payload.note, velocity: payload.velocity, applyNote: true, recordingContext: context,
      ...(h.state.playing ? { recordingClock: { distanceBeats: 1, runID: '1' } } : {}), ...extra } } });
  };
  /** A chord from the MIDI keyboard: all keys down (one chord window), acknowledged, then all released. */
  const chord = async notes => {
    const tokens = notes.map(() => 'midi-' + (++requestID));
    notes.forEach((note, i) => midiPending(true, tokens[i], note));
    notes.forEach((note, i) => midiAck(true, tokens[i]));
    await h.settle(0);
    notes.forEach((note, i) => midiPending(false, tokens[i], note));
    notes.forEach((note, i) => midiAck(false, tokens[i]));
    // The host's status events (about 20 per second) let the page publish what the app changed.
    await h.settle(0); h.emit('status', { ...(h.state.status || {}) }); await h.settle();
  };
  const arms = from => commandsOf(h, 'transport.recordArm', from).map(call => call.payload.armed);
  return { h, dev, id, cursor, chord, arms, stored, C };
}

test('Rec arms SuperTracker: edit mode on arms the app (selected placement in memory), a MIDI chord goes into the cursor step, the device follows; off disarms', async () => {
  const { h, dev, id, cursor, chord, arms, stored } = await recSession({ placement: 'live' });
  let mark = h.calls.length;
  await cursor(1);
  assert.deepEqual(arms(mark), [true], 'the app\'s own arm (transport.recordArm)'); assert.equal(h.state.recording, true);
  assert.equal(h.state.recordPlacement, 'selected', 'the Tracker\'s arm places at the selected step'); assert.deepEqual(stored.filter(([key]) => key === 'st.recordPlacement'), [], 'the stored preference is not written');
  assert.ok(dev.project.flags & h.E.ProjectFlags.RECORD_ARMED); assert.ok(dev.tracks[0].flags & h.E.TrackFlags.ARMED, 'the cursor track shows armed');
  // Stopped: a three-note chord from the MIDI keyboard.
  const undo = h.state.undo.length;
  mark = h.calls.length;
  await chord([60, 64, 67]);
  assert.equal(h.step(0, 4).note, 60); assert.deepEqual(plain(h.step(0, 4).chord), [0, 4, 7], 'stored as the app stores chords');
  // The app's stopped chord entry (app-stopped-input.js) makes one "record note" step per chord note, as when armed on the Mac.
  assert.deepEqual(h.undoLabels().slice(undo), ['record note', 'record note', 'record note'], 'the app\'s own undo steps, nothing from the Tracker side');
  assert.equal(h.state.row, 6, 'the cursor moved on by the edit step');
  assert.deepEqual(plain(dev.cell(0, 4)), plain(h.PT.stepToCell(h.step(0, 4))), 'the device got the changed row'); assert.ok(dev.cell(0, 4).extra, 'shown with "+"');
  assert.deepEqual([dev.cursorSet?.track, dev.cursorSet?.row], [0, 6], 'CURSOR_SET to the new row');
  // Edit mode off: disarmed, the placement back.
  mark = h.calls.length;
  await cursor(0); await h.settle();
  assert.deepEqual(arms(mark), [false]); assert.equal(h.state.recording, false); assert.equal(h.state.recordPlacement, 'live');
  assert.equal(h.PT.recArm.owned, false);
  mirrors(h, dev);
});

test('Rec arms SuperTracker: while playing in edit mode a note goes to the cursor step, not to the playhead', async () => {
  const { h, id, cursor, chord } = await recSession({ placement: 'live' });
  await cursor(1);
  h.state.playing = true; h.emit('status', { playing: true, pattern: id, row: 12, transportRecording: true }); await h.settle();
  assert.equal(h.state.recordPlacement, 'selected');
  await chord([62]);
  assert.equal(h.step(0, 4)?.note, 62, 'the cursor step'); assert.equal(h.step(0, 12), null, 'not the playhead row');
  assert.equal(h.state.row, 4, 'the selected-step placement holds the cursor while playing (the app\'s rule)');
});

test('Rec arms SuperTracker: a disarm on the Mac stays until Rec toggles; the setting Off arms nothing; a session end cleans up', async () => {
  const { h, dev, cursor, arms } = await recSession({ placement: 'live' });
  await cursor(1);
  await h.ST.setNoteRecording(false); h.emit('status', {}); await h.settle();
  assert.equal(h.state.recording, false); assert.equal(h.PT.recArm.owned, false); assert.equal(h.state.recordPlacement, 'live', 'the override ends with the Mac disarm');
  let mark = h.calls.length;
  await cursor(1, { row: 5 }); await cursor(1, { row: 6 });
  assert.deepEqual(arms(mark), [], 'cursor moves in edit mode do not arm again');
  await cursor(0); assert.deepEqual(arms(mark), [], 'nothing to disarm');
  await cursor(1); assert.deepEqual(arms(mark), [true], 'the next Rec arms');
  // A project load disarms in the app (a new arm session); the device is still in edit mode: armed again.
  mark = h.calls.length;
  h.app.acceptProject(h.ST.demoProject()); h.emit('project.loaded', {}); h.emit('status', {}); await h.settle(); h.emit('status', {}); await h.settle();
  assert.deepEqual(arms(mark), [false, true]); assert.equal(h.state.recording, true); assert.equal(h.state.recordPlacement, 'selected');
  // A session end: disarmed, the placement back.
  mark = h.calls.length;
  await h.disconnect();
  assert.deepEqual(arms(mark), [false]); assert.equal(h.state.recording, false); assert.equal(h.state.recordPlacement, 'live');
  // Setting Off: the edit mode is the device's own.
  await h.connect(); await dev.send('VIEW_PATTERN', { patternId: NONE, trackStart: 0, trackCount: 8 });
  h.PT.prefs.recArmsApp = false;
  mark = h.calls.length;
  await cursor(1);
  assert.deepEqual(arms(mark), []); assert.equal(h.state.recording, false); assert.equal(h.state.recordPlacement, 'live');
  // Switched on while edit mode is on: follows the device; switched off: disarms.
  h.PT.prefs.recArmsApp = true; h.PT.recArmSetting(); await h.settle();
  assert.equal(h.state.recording, true); assert.equal(h.state.recordPlacement, 'selected');
  h.PT.prefs.recArmsApp = false; h.PT.recArmSetting(); await h.settle();
  assert.equal(h.state.recording, false); assert.equal(h.state.recordPlacement, 'live');
});

test('Rec arms SuperTracker: Rec + Play (LIVE_RECORD) records with the real placement; its edit-mode-off report does not disarm', async () => {
  const { h, dev, id, cursor, arms } = await recSession({ placement: 'live' });
  await cursor(1);                                                         // Rec pressed: edit mode on
  let mark = h.calls.length;
  // Play while Rec is held: LIVE_RECORD, then the device's CURSOR with edit mode off (one batch, firmware order).
  await dev.sendMany([['TRANSPORT_OP', { op: h.E.TransportOp.LIVE_RECORD, arg: 0, arg2: 0 }],
    ['CURSOR', { patternId: id, track: 0, row: 4, column: h.E.Column.NOTE, flags: 0, selTrack0: NONE }]]);
  await h.settle();
  assert.ok(!arms(mark).includes(false), 'never disarmed'); assert.equal(commandsOf(h, 'transport.play', mark).length, 1);
  assert.equal(h.state.recording, true); assert.equal(h.state.recordPlacement, 'live', 'the user\'s placement applies to the live take');
  assert.equal(h.PT.recArm.owned, false, 'the arm is the app\'s now');
  // Stop: the app's own state stays (no disarm from the Tracker side).
  mark = h.calls.length;
  h.emit('status', { playing: false }); await h.settle();
  assert.deepEqual(arms(mark), []);
  // From edit mode on (Rec toggles it off first, then Play): disarm, then LIVE_RECORD arms again.
  await h.ST.setNoteRecording(false); await h.settle();
  await cursor(1); mark = h.calls.length;
  await cursor(0); await h.settle();
  await dev.send('TRANSPORT_OP', { op: h.E.TransportOp.LIVE_RECORD, arg: 0, arg2: 0 });
  assert.deepEqual(arms(mark), [false, true]); assert.equal(h.state.recording, true); assert.equal(h.state.recordPlacement, 'live');
});

test('Rec arms SuperTracker: device pads in edit mode write exactly once with the app armed, in both "Audition edits" modes', async () => {
  for (const audition of [true, false]) {
    const { h, dev, id, cursor } = await recSession({ placement: 'selected' });
    h.PT.prefs.auditionEdits = audition;
    await cursor(1);
    const B = h.B, pad = (on, n) => ['NOTE', { on, pad: n, note: 0xff, velocity: on ? 100 : 0, track: NONE, instrument: NONE }];
    // Not handed over (the device writes, as without the arm): NOTE + STEP_WRITE.
    let mark = h.calls.length, undo = h.state.undo.length;
    await dev.sendMany([pad(1, 36), ['STEP_WRITE', { patternId: id, gesture: 7, cells: [write(0, 4, { setMask: B.NOTE | B.INSTR, note: 60, instr: h.state.instrument })] }]]);
    await dev.send(...pad(0, 36));
    assert.equal(h.step(0, 4).note, 60); assert.equal(h.state.undo.length, undo + 1, `${audition}: one write`);
    assert.equal(commandsOf(h, 'note.on', mark).filter(call => call.payload.captureInput).length, 0, `${audition}: no app capture of the pad`);
    // The device sees RECORDING (transportRecording): it only sends the pad's NOTE, the host makes the device's write.
    h.emit('status', { playing: false, transportRecording: true }); await h.settle();
    await cursor(1, { row: 8 });
    mark = h.calls.length; undo = h.state.undo.length;
    await dev.send(...pad(1, 37));
    assert.equal(h.step(0, 8)?.note, 61); assert.equal(h.step(0, 8).instrument, h.state.instrument); assert.equal(h.state.row, 8, 'the cursor waits for the release');
    await dev.send(...pad(1, 40));                                            // a second pad held: a chord on the step
    assert.deepEqual(plain(h.step(0, 8).chord), [0, 3]); assert.equal(h.state.undo.length, undo + 1, `${audition}: one undo step for the chord`);
    await dev.send(...pad(0, 37)); assert.equal(h.state.row, 8);
    await dev.send(...pad(0, 40));
    assert.equal(h.state.row, 10, 'on by the edit step when the last pad is released'); assert.deepEqual([dev.cursorSet.track, dev.cursorSet.row], [0, 10]);
    assert.equal(commandsOf(h, 'note.on', mark).filter(call => call.payload.captureInput).length, 0, `${audition}: never captured by the app`);
    if (audition) assert.ok(previews(h, mark).some(payload => payload.duration === 4), 'the held step audition as before');
    else assert.ok(commandsOf(h, 'note.on', mark).length >= 2, 'plain pad notes');
    // Instr column: the pad's instrument, on by the edit step. FX column: the pad only sounds.
    await cursor(1, { row: 8, column: h.E.Column.INSTR });
    await dev.send(...pad(1, 2)); await dev.send(...pad(0, 2));
    assert.equal(h.step(0, 8).instrument, 2); assert.equal(h.state.row, 10);
    const snap = JSON.stringify(plain(h.ST.pattern().steps));
    await cursor(1, { row: 8, column: h.E.Column.FX1 });
    await dev.send(...pad(1, 5)); await dev.send(...pad(0, 5));
    assert.equal(JSON.stringify(plain(h.ST.pattern().steps)), snap, 'FX column: nothing written'); assert.equal(h.state.row, 8);
    mirrors(h, dev);
  }
});

// ---- Firmware 0.1.2 (protocol 1.2): the device writes edit-mode pads itself; the Mac's arm sets its edit mode ----------
test('Firmware version gates: the host pad write is for 0.1.0 / 0.1.1 only, EDIT_MODE_SET for protocol 1.2', async () => {
  const h = session();
  for (const [device, padsWrite, editModeSet] of [
    [DEVICE, false, false], [{ ...DEVICE, fwVersion: '0.1.1', protoMinor: 1 }, false, false], [{ ...DEVICE, fwVersion: '0.1.2', protoMinor: 1 }, true, false],
    [DEVICE_0_1_2, true, true], [{ ...DEVICE, fwVersion: '0.2.0', protoMinor: 1 }, true, false], [{ ...DEVICE, fwVersion: '', protoMinor: 2 }, true, true],
    [{ ...DEVICE, fwVersion: '0.0.9', protoMinor: 0 }, false, false]]) {
    await h.connect({ device });
    assert.equal(h.PT.devicePadsWrite(), padsWrite, `pads write: ${device.fwVersion} / 1.${device.protoMinor}`);
    assert.equal(h.PT.deviceEditModeSet(), editModeSet, `EDIT_MODE_SET: ${device.fwVersion} / 1.${device.protoMinor}`);
  }
});

test('0.1.2: device pads in edit mode with the app armed: the device\'s STEP_WRITE is the only write, a NOTE alone writes nothing', async () => {
  for (const audition of [true, false]) {
    const { h, dev, id, cursor } = await recSession({ placement: 'selected', device: DEVICE_0_1_2 });
    h.PT.prefs.auditionEdits = audition;
    await cursor(1);
    assert.equal(h.state.recording, true, 'Rec on the Tracker arms the app');
    assert.deepEqual(dev.editModeSets, [], 'the Tracker\'s own edit mode is not sent back');
    h.emit('status', { playing: false, transportRecording: true }); await h.settle();
    await cursor(1, { row: 8 });
    const B = h.B, pad = (on, n) => ['NOTE', { on, pad: n, note: 0xff, velocity: on ? 100 : 0, track: NONE, instrument: NONE }];
    let mark = h.calls.length;
    const undo = h.state.undo.length;
    await dev.sendMany([pad(1, 37), ['STEP_WRITE', { patternId: id, gesture: 9, cells: [write(0, 8, { setMask: B.NOTE | B.INSTR, note: 61, instr: h.state.instrument })] }]]);
    await dev.sendMany([pad(1, 40), ['STEP_WRITE', { patternId: id, gesture: 9, cells: [write(0, 8, { setMask: B.EXTRA, note: 64 })] }]]);
    await dev.send(...pad(0, 40)); await dev.send(...pad(0, 37));
    assert.equal(h.step(0, 8).note, 61); assert.deepEqual(plain(h.step(0, 8).chord), [0, 3], `${audition}: the device's chord, once`);
    assert.equal(h.state.undo.length, undo + 1, `${audition}: one undo step`);
    assert.equal(h.state.row, 8, `${audition}: the host leaves the cursor to the device`);
    assert.equal(commandsOf(h, 'note.on', mark).filter(call => call.payload.captureInput).length, 0, `${audition}: never recorded by the app`);
    // A pad NOTE without a STEP_WRITE (FX column, or what 0.1.1 sent): the host writes nothing.
    await cursor(1, { row: 10 });
    const snap = JSON.stringify(plain(h.ST.pattern().steps));
    mark = h.calls.length;
    await dev.send(...pad(1, 38)); await dev.send(...pad(0, 38));
    assert.equal(JSON.stringify(plain(h.ST.pattern().steps)), snap, `${audition}: nothing written by the host`); assert.equal(h.state.row, 10);
    assert.equal(commandsOf(h, 'note.on', mark).filter(call => call.payload.captureInput).length, 0);
    mirrors(h, dev);
  }
});

test('0.1.2: Rec arms SuperTracker both ways: a Mac arm for step input puts the Tracker in edit mode, a disarm takes it out, no echoes', async () => {
  const { h, dev, id, cursor, arms } = await recSession({ placement: 'live', device: DEVICE_0_1_2 });
  // Armed on the Mac while stopped: step input, EDIT_MODE_SET 1.
  let mark = h.calls.length;
  await h.ST.setNoteRecording(true); h.emit('status', {}); await h.settle();
  assert.deepEqual(dev.editModeSets, [1]);
  assert.equal(h.state.recordPlacement, 'live', 'nothing changes before the Tracker reports edit mode');
  await cursor(1);                                                         // the device's answer (CURSOR flags 1)
  assert.equal(h.state.recordPlacement, 'selected', 'then the Tracker\'s arm, as if Rec had been pressed'); assert.equal(h.PT.recArm.owned, true);
  assert.deepEqual(dev.editModeSets, [1], 'the answer is not sent back'); assert.deepEqual(arms(mark).filter(on => !on), [], 'never disarmed');
  // Disarmed on the Mac: EDIT_MODE_SET 0; the device's answer changes nothing more.
  await h.ST.setNoteRecording(false); h.emit('status', {}); await h.settle();
  assert.deepEqual(dev.editModeSets, [1, 0]);
  mark = h.calls.length;
  await cursor(0); await h.settle();
  assert.equal(h.state.recording, false); assert.equal(h.state.recordPlacement, 'live'); assert.deepEqual(arms(mark), []);
  assert.deepEqual(dev.editModeSets, [1, 0]);
  // Rec on the Tracker and off again: the app follows, nothing is sent back.
  await cursor(1); await h.settle();
  assert.equal(h.state.recording, true);
  await cursor(0); await h.settle();
  assert.equal(h.state.recording, false); assert.deepEqual(dev.editModeSets, [1, 0], 'the Tracker\'s own changes are never echoed');
  // Armed on the Mac while playing with the "live" placement: a live take, the Tracker stays out of edit mode.
  h.state.playing = true; h.emit('status', { playing: true, pattern: id, row: 3 }); await h.settle();
  await h.ST.setNoteRecording(true); h.emit('status', { playing: true, pattern: id, row: 5 }); await h.settle();
  assert.equal(h.state.recording, true); assert.deepEqual(dev.editModeSets, [1, 0], 'no EDIT_MODE_SET for a live take');
  // Stopped while still armed: step input again, EDIT_MODE_SET 1.
  h.state.playing = false; h.emit('status', { playing: false }); await h.settle();
  assert.equal(h.state.recording, true, 'still armed after the stop');
  {
    assert.deepEqual(dev.editModeSets, [1, 0, 1]);
    await cursor(1); await h.settle();
    assert.equal(h.state.recordPlacement, 'selected');
    // Play on the Mac with the "live" placement: a live take, the Tracker leaves edit mode, the arm and placement are the app's.
    mark = h.calls.length;
    h.state.playing = true; h.emit('status', { playing: true, pattern: id, row: 0 }); await h.settle();
    assert.deepEqual(dev.editModeSets, [1, 0, 1, 0]); assert.equal(h.state.recordPlacement, 'live'); assert.equal(h.PT.recArm.owned, false);
    await cursor(0); await h.settle();
    assert.equal(h.state.recording, true, 'the device\'s edit-mode-off answer does not disarm'); assert.deepEqual(arms(mark), []);
    h.state.playing = false; h.emit('status', { playing: false }); await h.settle();
    await h.ST.setNoteRecording(false); h.emit('status', {}); await h.settle();
  }
});

test('0.1.2: Rec + Play on the Tracker (LIVE_RECORD) gets no EDIT_MODE_SET, also with the "selected" placement and after the stop', async () => {
  const { h, dev, id } = await recSession({ placement: 'selected', device: DEVICE_0_1_2 });
  await dev.sendMany([['TRANSPORT_OP', { op: h.E.TransportOp.LIVE_RECORD, arg: 0, arg2: 0 }],
    ['CURSOR', { patternId: id, track: 0, row: 4, column: h.E.Column.NOTE, flags: 0, selTrack0: NONE }]]);
  await h.settle();
  h.state.playing = true; h.emit('status', { playing: true, pattern: id, row: 2 }); await h.settle();
  assert.equal(h.state.recording, true); assert.deepEqual(dev.editModeSets, []);
  h.state.playing = false; h.emit('status', { playing: false }); await h.settle();
  h.advance(4000); h.emit('status', { playing: false }); await h.settle();
  assert.deepEqual(dev.editModeSets, [], 'the take\'s arm is the Tracker\'s doing: never sent back');
  await h.ST.setNoteRecording(false); h.emit('status', {}); await h.settle();
  assert.deepEqual(dev.editModeSets, [], 'the Tracker is not in edit mode: nothing to switch off');
});

test('Firmware 0.1.1: the Mac\'s arm sends nothing (one-way), and the host still writes the pads while armed', async () => {
  const { h, dev, id, cursor } = await recSession({ placement: 'selected', device: { ...DEVICE, fwVersion: '0.1.1', protoMinor: 1 } });
  await h.ST.setNoteRecording(true); h.emit('status', {}); await h.settle();
  await h.ST.setNoteRecording(false); h.emit('status', {}); await h.settle();
  assert.equal(dev.log.filter(message => message.$name === 'EDIT_MODE_SET').length, 0);
  await cursor(1);
  h.emit('status', { playing: false, transportRecording: true }); await h.settle();
  await cursor(1, { row: 8 });
  await dev.send('NOTE', { on: 1, pad: 37, note: 0xff, velocity: 100, track: NONE, instrument: NONE });
  await dev.send('NOTE', { on: 0, pad: 37, note: 0xff, velocity: 0, track: NONE, instrument: NONE });
  assert.equal(h.step(0, 8)?.note, 61, 'the 0.1.1 fallback: the host writes the pad'); assert.equal(h.state.row, 10);
  void id;
});

test('Back on Pattern: 0.1.1\'s old CURSOR is not taken (SCREEN before or after it) and CURSOR_SET follows; 0.1.2 reports the app\'s cursor, nothing repeated', async () => {
  const DEVICE_0_1_1 = { ...DEVICE, fwVersion: '0.1.1', protoMinor: 1 };
  for (const [device, order] of [[DEVICE_0_1_1, 'screen first'], [DEVICE_0_1_1, 'cursor first'], [DEVICE_0_1_2, 'cursor first'], [DEVICE_0_1_2, 'screen first']]) {
    const { h, dev } = await viewing(8, 0, device);
    const id = h.ST.pattern().id, S = h.E.Screen, what = `${device.fwVersion}, ${order}`;
    const cur = (track, row) => ['CURSOR', { patternId: id, track, row, column: h.E.Column.NOTE, flags: 0, selTrack0: NONE }];
    const scr = screen => ['SCREEN', { screen, flags: 0 }];
    await dev.sendMany([cur(1, 10), scr(S.PATTERN)]); await h.settle();
    await dev.send(...scr(S.SONG)); await h.settle();
    h.state.track = 3; h.state.row = 30; h.state.selection = null; h.emit('status', {}); await h.settle();
    const from = dev.log.length, undo = h.state.undo.length;
    // 0.1.1 dropped the CURSOR_SET and reports its old cursor; 0.1.2 applied it and reports the app's cursor.
    const back = device === DEVICE_0_1_2 ? cur(3, 30) : cur(1, 10);
    await dev.sendMany(order === 'screen first' ? [scr(S.PATTERN), back] : [back, scr(S.PATTERN)]); await h.settle(0);
    assert.deepEqual([h.state.track, h.state.row], [3, 30], `${what}: the app keeps its cursor`);
    for (let i = 0; i < 8; i++) { h.emit('status', {}); await h.settle(100); }
    const sets = dev.log.slice(from).filter(m => m.$name === 'CURSOR_SET');
    if (device === DEVICE_0_1_2) assert.equal(sets.length, 0, `${what}: no CURSOR_SET repeated`);
    else assert.ok(sets.length >= 1 && sets.every(m => m.track === 3 && m.row === 30), `${what}: CURSOR_SET to the app's cursor (${sets.length})`);
    assert.deepEqual([h.state.track, h.state.row], [3, 30]); assert.equal(h.state.undo.length, undo, `${what}: no undo step`);
  }
});

// ---- The overview (protocol 1.5, firmware 0.1.6) ---------------------------------------------------------------
/** The device's overview codes equal the host's steps (hitOf), every row and track. */
function hitsMirror(h, dev, message = 'overview codes') {
  const o = dev.hits, pat = h.state.project.patterns.find(item => item.id === o.patternId), H = h.proto.enums.Hit;
  assert.equal(o.length, pat.length, `${message}: length`);
  for (let r = 0; r < pat.length; r++) for (let t = 0; t < o.trackCount; t++) {
    const step = pat.steps[o.trackStart + t]?.[r];
    const want = !step ? H.NONE : step.note >= 0 ? H.NOTE : step.note === -1 || step.note === -2 ? H.OFF
      : Number.isInteger(step.instrument) || step.fx1 || step.fx2 || step.chord?.length > 1 || step.columns?.some(Boolean) ? H.OTHER : H.NONE;
    assert.equal(o.rows[r]?.[t], want, `${message}: track ${o.trackStart + t} row ${r}`);
  }
  assert.deepEqual(dev.errors, []);
}
async function overviewSession(tracks = 24, device = DEVICE_0_1_6) {
  const h = session();
  h.ST.mutate('tracks', q => { while (q.tracks.length < tracks) h.app.appendInstrumentTrack(q, 0, `T${q.tracks.length + 1}`); });
  h.ST.mutate('content', q => {
    const pat = q.patterns.find(item => item.id === q.activePattern);
    pat.steps.forEach((steps, t) => { for (let r = 0; r < pat.length; r++) steps[r] = (r + t) % 5 === 0 ? { note: 40 + t, instrument: 0, velocity: 100, gate: 0 }
      : (r + t) % 7 === 0 ? { note: -1, velocity: 100 } : (r + t) % 11 === 0 ? { note: -3, fx1: { type: 'pan', value: .5 } } : steps[r]; });
  });
  const dev = await h.connect({ device });
  h.H = h.proto.enums.Hit;
  return { h, dev };
}
/** The device's overview notes (protocol 1.6) equal the host's steps, every row and track. */
function notesMirror(h, dev, message = 'overview notes') {
  const o = dev.notes, pat = h.state.project.patterns.find(item => item.id === o.patternId), K = h.proto.enums.OverviewNote;
  assert.equal(o.length, pat.length, `${message}: length`);
  for (let r = 0; r < pat.length; r++) for (let t = 0; t < o.trackCount; t++) {
    const step = pat.steps[o.trackStart + t]?.[r];
    const extra = !!step && (step.chord?.length > 1 || !!step.columns?.some(Boolean));
    const want = !step ? K.NONE : step.note >= 0 ? (extra && step.note <= 123 ? step.note + 128 : step.note) : step.note === -1 ? K.OFF : step.note === -2 ? K.CUT
      : (Number.isInteger(step.instrument) && step.instrument >= 0) || step.fx1 || step.fx2 || extra ? K.OTHER : K.NONE;
    assert.equal(o.rows[r]?.[t], want, `${message}: track ${o.trackStart + t} row ${r}`);
  }
  assert.deepEqual(dev.errors, []);
}

test('overview (1.5): VIEW_OVERVIEW -> PATTERN_HITS of the whole pattern in 64-row chunks, codes as the steps', async () => {
  const { h, dev } = await overviewSession(24), pat = h.ST.pattern();
  assert.equal(h.PT.hitOf(null), h.H.NONE);
  assert.equal(h.PT.hitOf({ note: 60 }), h.H.NOTE);
  assert.equal(h.PT.hitOf({ note: -1 }), h.H.OFF); assert.equal(h.PT.hitOf({ note: -2 }), h.H.OFF);
  assert.equal(h.PT.hitOf({ note: -3, instrument: 2 }), h.H.OTHER); assert.equal(h.PT.hitOf({ note: -3, fx2: { type: 'pan', value: 0 } }), h.H.OTHER);
  assert.equal(h.PT.hitOf({ note: -3 }), h.H.NONE);
  assert.equal(dev.sent('PATTERN_HITS').length, 0, 'nothing before VIEW_OVERVIEW');
  const mark = dev.log.length;
  await dev.send('VIEW_OVERVIEW', { patternId: NONE, trackStart: 0, trackCount: 32 });
  const hits = dev.sent('PATTERN_HITS', mark);
  assert.deepEqual(hits.map(m => [m.rowStart, m.rowCount, m.trackStart, m.trackCount]),
    Array.from({ length: Math.ceil(pat.length / 64) }, (_, i) => [i * 64, Math.min(64, pat.length - i * 64), 0, 24]), 'clamped to the 24 tracks');
  for (const m of hits) assert.ok(h.proto.encode('PATTERN_HITS', m).length - 1 <= 2048);
  assert.equal(dev.hits.patternId, pat.id);
  hitsMirror(h, dev);
  // nothing more while nothing changes
  const mark2 = dev.log.length; h.emit('status', {}); await h.settle();
  assert.equal(dev.sent('PATTERN_HITS', mark2).length, 0);
  // a Mac edit: only the chunk of that row again
  h.ST.mutate('mac edit', q => { const p = q.patterns.find(item => item.id === q.activePattern); p.steps[20][3] = { note: 77, instrument: 0, velocity: 90, gate: 0 }; });
  h.emit('status', {}); await h.settle();
  assert.deepEqual(dev.sent('PATTERN_HITS', mark2).map(m => m.rowStart), [0]);
  hitsMirror(h, dev, 'after the edit');
  // a device edit (STEP_WRITE) far from the 16-track window: the hits follow too
  const mark3 = dev.log.length;
  await dev.send('STEP_WRITE', { patternId: pat.id, gesture: 0, cells: [write(22, 1, { setMask: h.proto.enums.CellBits.NOTE, note: 50 })] });
  assert.ok(dev.sent('PATTERN_HITS', mark3).length >= 1); hitsMirror(h, dev, 'after STEP_WRITE');
  // other tracks
  await dev.send('VIEW_OVERVIEW', { patternId: NONE, trackStart: 4, trackCount: 8 });
  assert.equal(dev.hits.trackStart, 4); assert.equal(dev.hits.trackCount, 8); hitsMirror(h, dev, 'tracks 4..11');
  // the followed pattern changes: everything again for the new one
  await dev.send('VIEW_OVERVIEW', { patternId: NONE, trackStart: 0, trackCount: 32 });
  const other = h.state.project.patterns[1].id, mark4 = dev.log.length;
  h.ST.selectPattern(other); h.emit('status', {}); await h.settle();
  assert.ok(dev.sent('PATTERN_HITS', mark4).length >= 1); assert.equal(dev.hits.patternId, other); hitsMirror(h, dev, 'other pattern');
  // a new length
  h.ST.mutate('len', q => { const p = q.patterns.find(item => item.id === other); p.length = 128; p.steps.forEach(steps => { steps.length = 128; }); });
  h.emit('status', {}); await h.settle();
  assert.equal(dev.hits.length, 128); hitsMirror(h, dev, '128 rows');
  // closed: nothing more, whatever changes
  await dev.send('VIEW_OVERVIEW', { patternId: NONE, trackStart: 0, trackCount: 0 });
  const mark5 = dev.log.length;
  h.ST.mutate('mac edit 2', q => { const p = q.patterns.find(item => item.id === q.activePattern); p.steps[1][1] = { note: 60, instrument: 0, velocity: 90, gate: 0 }; });
  h.emit('status', {}); await h.settle();
  assert.equal(dev.sent('PATTERN_HITS', mark5).length, 0, 'closed');
  // asked again (the screen shown again): the whole pattern once more, even unchanged
  await dev.send('VIEW_OVERVIEW', { patternId: NONE, trackStart: 0, trackCount: 32 });
  assert.equal(dev.sent('PATTERN_HITS', mark5).length, 2); hitsMirror(h, dev, 'asked again');
  assert.deepEqual(dev.errors, []);
});

test('overview: never sent to firmware before protocol 1.5, and gone with the session', async () => {
  const { h, dev } = await overviewSession(20);
  await dev.send('VIEW_OVERVIEW', { patternId: NONE, trackStart: 0, trackCount: 32 });
  assert.ok(dev.sent('PATTERN_HITS').length > 0);
  // a new session with older firmware: a stray VIEW_OVERVIEW gets nothing
  const old = await h.connect({ device: DEVICE_0_1_2 });
  await old.send('VIEW_OVERVIEW', { patternId: NONE, trackStart: 0, trackCount: 32 });
  h.emit('status', {}); await h.settle();
  assert.equal(old.sent('PATTERN_HITS').length, 0);
  // and a new 1.5 session starts without an overview until asked
  const again = await h.connect({ device: DEVICE_0_1_6 });
  h.emit('status', {}); await h.settle();
  assert.equal(again.sent('PATTERN_HITS').length, 0);
});

test('overview (1.6): VIEW_OVERVIEW -> PATTERN_NOTES of the whole pattern in 32-row chunks, a note byte per step', async () => {
  const { h, dev } = await overviewSession(24, DEVICE_0_1_7), pat = h.ST.pattern(), K = h.proto.enums.OverviewNote;
  assert.equal(h.PT.overviewNoteOf(null), K.NONE);
  assert.equal(h.PT.overviewNoteOf({ note: 60 }), 60); assert.equal(h.PT.overviewNoteOf({ note: 0 }), 0); assert.equal(h.PT.overviewNoteOf({ note: 127 }), 127);
  assert.equal(h.PT.overviewNoteOf({ note: 60, chord: [60, 64, 67] }), 188, 'a chord: 128 + note');
  assert.equal(h.PT.overviewNoteOf({ note: 123, chord: [123, 126] }), 251); assert.equal(h.PT.overviewNoteOf({ note: 124, chord: [124, 127] }), 124, 'no room above 251');
  assert.equal(h.PT.overviewNoteOf({ note: -1 }), K.OFF); assert.equal(h.PT.overviewNoteOf({ note: -2 }), K.CUT);
  assert.equal(h.PT.overviewNoteOf({ note: -3, instrument: 2 }), K.OTHER); assert.equal(h.PT.overviewNoteOf({ note: -3, fx2: { type: 'pan', value: 0 } }), K.OTHER);
  assert.equal(h.PT.overviewNoteOf({ note: -3 }), K.NONE);
  // a chord and a cut among the steps
  h.ST.mutate('content 2', q => { const p = q.patterns.find(item => item.id === q.activePattern);
    p.steps[2][8] = { note: 48, chord: [48, 52, 55], instrument: 0, velocity: 100, gate: 0 }; p.steps[3][9] = { note: -2, velocity: 100 }; });
  h.emit('status', {}); await h.settle();
  assert.equal(dev.sent('PATTERN_NOTES').length, 0, 'nothing before VIEW_OVERVIEW');
  const mark = dev.log.length;
  await dev.send('VIEW_OVERVIEW', { patternId: NONE, trackStart: 0, trackCount: 32 });
  const notes = dev.sent('PATTERN_NOTES', mark);
  assert.deepEqual(notes.map(m => [m.rowStart, m.rowCount, m.trackStart, m.trackCount]),
    Array.from({ length: Math.ceil(pat.length / 32) }, (_, i) => [i * 32, Math.min(32, pat.length - i * 32), 0, 24]), 'clamped to the 24 tracks');
  for (const m of notes) assert.ok(h.proto.encode('PATTERN_NOTES', m).length - 1 <= 2048);
  assert.equal(dev.sent('PATTERN_HITS', mark).length, 0, 'no PATTERN_HITS for a 1.6 device');
  assert.equal(dev.notes.patternId, pat.id); assert.equal(dev.notes.rows[8][2], 176); assert.equal(dev.notes.rows[9][3], K.CUT);
  notesMirror(h, dev);
  // nothing more while nothing changes
  const mark2 = dev.log.length; h.emit('status', {}); await h.settle();
  assert.equal(dev.sent('PATTERN_NOTES', mark2).length, 0);
  // a Mac edit: only the chunk of that row again; another pitch on a step that had a note goes out too
  h.ST.mutate('mac edit', q => { const p = q.patterns.find(item => item.id === q.activePattern); p.steps[20][3] = { note: 77, instrument: 0, velocity: 90, gate: 0 }; });
  h.emit('status', {}); await h.settle();
  assert.deepEqual(dev.sent('PATTERN_NOTES', mark2).map(m => m.rowStart), [0]);
  const mark2b = dev.log.length;
  h.ST.mutate('mac edit pitch', q => { const p = q.patterns.find(item => item.id === q.activePattern); p.steps[20][3].note = 78; });
  h.emit('status', {}); await h.settle();
  assert.deepEqual(dev.sent('PATTERN_NOTES', mark2b).map(m => m.rowStart), [0]); assert.equal(dev.notes.rows[3][20], 78);
  notesMirror(h, dev, 'after the edits');
  // a device edit (STEP_WRITE) far from the 16-track window: the notes follow too
  const mark3 = dev.log.length;
  await dev.send('STEP_WRITE', { patternId: pat.id, gesture: 0, cells: [write(22, 40, { setMask: h.proto.enums.CellBits.NOTE, note: 50 })] });
  assert.deepEqual(dev.sent('PATTERN_NOTES', mark3).map(m => m.rowStart), [32]); assert.equal(dev.notes.rows[40][22], 50); notesMirror(h, dev, 'after STEP_WRITE');
  // other tracks
  await dev.send('VIEW_OVERVIEW', { patternId: NONE, trackStart: 4, trackCount: 8 });
  assert.equal(dev.notes.trackStart, 4); assert.equal(dev.notes.trackCount, 8); notesMirror(h, dev, 'tracks 4..11');
  // the followed pattern changes: everything again for the new one
  await dev.send('VIEW_OVERVIEW', { patternId: NONE, trackStart: 0, trackCount: 32 });
  const other = h.state.project.patterns[1].id, mark4 = dev.log.length;
  h.ST.selectPattern(other); h.emit('status', {}); await h.settle();
  assert.ok(dev.sent('PATTERN_NOTES', mark4).length >= 1); assert.equal(dev.notes.patternId, other); notesMirror(h, dev, 'other pattern');
  // a new length
  h.ST.mutate('len', q => { const p = q.patterns.find(item => item.id === other); p.length = 128; p.steps.forEach(steps => { steps.length = 128; }); });
  h.emit('status', {}); await h.settle();
  assert.equal(dev.notes.length, 128); notesMirror(h, dev, '128 rows');
  // closed: nothing more, whatever changes
  await dev.send('VIEW_OVERVIEW', { patternId: NONE, trackStart: 0, trackCount: 0 });
  const mark5 = dev.log.length;
  h.ST.mutate('mac edit 2', q => { const p = q.patterns.find(item => item.id === q.activePattern); p.steps[1][1] = { note: 60, instrument: 0, velocity: 90, gate: 0 }; });
  h.emit('status', {}); await h.settle();
  assert.equal(dev.sent('PATTERN_NOTES', mark5).length, 0, 'closed');
  // asked again (the screen shown again): the whole pattern once more, even unchanged
  await dev.send('VIEW_OVERVIEW', { patternId: NONE, trackStart: 0, trackCount: 32 });
  assert.equal(dev.sent('PATTERN_NOTES', mark5).length, 4); notesMirror(h, dev, 'asked again');
  assert.deepEqual(dev.errors, []);
});

test('overview: PATTERN_NOTES only for protocol 1.6, PATTERN_HITS only for 1.5, a smaller payload gets shorter chunks', async () => {
  const { h, dev } = await overviewSession(20, DEVICE_0_1_7);
  await dev.send('VIEW_OVERVIEW', { patternId: NONE, trackStart: 0, trackCount: 32 });
  assert.ok(dev.sent('PATTERN_NOTES').length > 0); assert.equal(dev.sent('PATTERN_HITS').length, 0);
  // firmware 0.1.6 (protocol 1.5) keeps its PATTERN_HITS and never gets PATTERN_NOTES
  const old = await h.connect({ device: DEVICE_0_1_6 });
  await old.send('VIEW_OVERVIEW', { patternId: NONE, trackStart: 0, trackCount: 32 });
  h.emit('status', {}); await h.settle();
  assert.ok(old.sent('PATTERN_HITS').length > 0); assert.equal(old.sent('PATTERN_NOTES').length, 0);
  // older firmware: a stray VIEW_OVERVIEW gets nothing
  const older = await h.connect({ device: DEVICE_0_1_2 });
  await older.send('VIEW_OVERVIEW', { patternId: NONE, trackStart: 0, trackCount: 32 });
  h.emit('status', {}); await h.settle();
  assert.equal(older.sent('PATTERN_HITS').length + older.sent('PATTERN_NOTES').length, 0);
  // a 1.6 device with a 256-byte payload: 12 rows of 20 tracks per chunk, the same content
  const small = await h.connect({ device: { ...DEVICE_0_1_7, maxPayload: 256 } });
  h.emit('status', {}); await h.settle();
  assert.equal(small.sent('PATTERN_NOTES').length, 0, 'a new session starts without an overview until asked');
  await small.send('VIEW_OVERVIEW', { patternId: NONE, trackStart: 0, trackCount: 32 });
  const chunks = small.sent('PATTERN_NOTES');
  assert.ok(chunks.length > 2 && chunks.every(m => m.rowCount <= 12 && 11 + m.data.length <= 256), JSON.stringify(chunks.map(m => m.rowCount)));
  notesMirror(h, small, 'small payload');
});

(async () => {
  let failed = 0;
  for (const { name, run } of tests) {
    try { await run(); console.log(`PASS ${name}`); } catch (error) { failed++; console.error(`FAIL ${name}\n${error.stack}`); }
  }
  if (failed) { console.error(`${failed} of ${tests.length} failed`); process.exit(1); }
  console.log(`All ${tests.length} Polyend pattern tests passed`);
})();
