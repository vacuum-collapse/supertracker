'use strict';
// Polyend Tracker controller, Song screen and everything else the device asks for (ui/polyend-song.js, the
// handlers in ui/polyend-core.js): SONG and every SONG_OP, the song cursor, every TRANSPORT_OP against the stubbed
// host, pad notes and the pad map, instrument ops, palette commands and the device's screen.
const assert = require('node:assert/strict');
const { session, plain } = require('./polyend_fake_device');
const tests = [], test = (name, run) => tests.push({ name, run });
const NONE = 0xffff;

async function connected() {
  const h = session(), dev = await h.connect();
  h.E = h.proto.enums;
  return { h, dev };
}
const commands = (h, name, from = 0) => h.calls.slice(from).filter(call => call.command === name);

test('SONG: slots, loop and the selected slot follow the app; SONG_OP edits by slot, one undo step each', async () => {
  const { h, dev } = await connected(), O = h.E.SongOp, p = () => h.state.project, model = h.win.STSongModel;
  const op = fields => dev.send('SONG_OP', { op: 0, slot: 0, arg: 0, ...fields });
  const [a, b] = p().patterns.map(pat => pat.id);
  assert.deepEqual(plain(dev.song.slots), plain(p().sequence)); assert.equal(dev.song.loopStart, NONE);
  h.state.undo = [];
  await op({ op: O.SELECT, slot: 2 });
  assert.equal(h.state.sequence, 2); assert.equal(dev.song.selected, 2); assert.equal(h.state.undo.length, 0, 'selection is no undo step');
  h.state.sequence = 1; h.emit('status', {}); await h.settle();
  assert.equal(dev.song.selected, 1, 'the app\'s song cursor reaches the device');
  await op({ op: O.SET_PATTERN, slot: 0, arg: b });
  assert.deepEqual(plain(p().sequence), [b, a, b, b]);
  await op({ op: O.PATTERN_DELTA, slot: 0, arg: -1 });
  assert.deepEqual(plain(p().sequence), [a, a, b, b], 'previous pattern in the pattern list');
  await op({ op: O.INSERT_COPY, slot: 2 });
  assert.deepEqual(plain(p().sequence), [a, a, b, b, b]); assert.equal(h.state.sequence, 3, 'the copy is selected');
  await op({ op: O.INSERT_NEW, slot: 0 });
  const created = p().sequence[1];
  assert.ok(created !== a && created !== b && p().patterns.some(pat => pat.id === created && pat.steps.every(steps => steps.every(step => !step))));
  assert.deepEqual(plain(dev.song.slots), plain(p().sequence)); assert.equal(dev.patterns.length, 3);
  await op({ op: O.REMOVE, slot: 1 });
  assert.deepEqual(plain(p().sequence), [a, a, b, b, b]);
  await op({ op: O.MOVE, slot: 1, arg: 1 });
  assert.deepEqual(plain(p().sequence), [a, b, a, b, b]); assert.equal(h.state.sequence, 2);
  await op({ op: O.SET_LOOP, slot: 3, arg: 4 });
  assert.deepEqual(plain(model.loopRange(p())), { start: 3, end: 4 }); assert.equal(dev.song.loopStart, 3); assert.equal(dev.song.loopEnd, 4);
  // An insert inside the loop grows it; a removal shrinks it.
  await op({ op: O.INSERT_COPY, slot: 3 });
  assert.deepEqual(plain(model.loopRange(p())), { start: 3, end: 5 });
  await op({ op: O.REMOVE, slot: 0 });
  assert.deepEqual(plain(model.loopRange(p())), { start: 2, end: 4 }); assert.equal(dev.song.loopStart, 2);
  await op({ op: O.CLEAR_LOOP });
  assert.equal(model.loopRange(p()), null); assert.equal(dev.song.loopStart, NONE);
  const labels = h.undoLabels();
  assert.equal(labels.length, 10); assert.ok(labels.every(label => label.startsWith('Tracker: song')), labels.join(', '));
  // The last slot cannot go; a refused op sends the song again.
  h.ST.mutate('one', q => { q.sequence = [a]; delete q.songLoop; }); h.emit('status', {}); await h.settle();
  await op({ op: O.REMOVE, slot: 0 });
  assert.deepEqual(plain(p().sequence), [a]); assert.match(dev.lastToast(), /needs at least one pattern/);
  // QUEUE while playing asks the host to switch at the pattern end.
  h.ST.mutate('two', q => { q.sequence = [a, b]; }); h.state.playing = true;
  const mark = h.calls.length;
  await op({ op: O.QUEUE, slot: 1 });
  assert.deepEqual(plain(commands(h, 'transport.queue', mark).map(call => call.payload)), [{ sequence: 1 }]);
  h.state.playing = false;
});

test('TRANSPORT_OP: play pattern from a row, play song from a slot, stop, panic, tempo (one undo step per run), tap, metronome', async () => {
  const { h, dev } = await connected(), O = h.E.TransportOp, p = () => h.state.project;
  const op = fields => dev.send('TRANSPORT_OP', { op: 0, arg: 0, arg2: 0, ...fields });
  let mark = h.calls.length;
  h.state.row = 3;
  await op({ op: O.PLAY_PATTERN, arg: 16 });
  const play = commands(h, 'transport.play', mark).at(-1);
  assert.equal(play.payload.mode, 'pattern'); assert.equal(play.payload.row, 16); assert.equal(play.payload.pattern, h.ST.pattern().id);
  assert.equal(h.state.row, 3, 'the cursor stays'); assert.equal(h.state.playing, true);
  mark = h.calls.length;
  await op({ op: O.STOP });
  assert.equal(commands(h, 'transport.stop', mark).length, 1); assert.equal(h.state.playing, false);
  mark = h.calls.length;
  await op({ op: O.PLAY_SONG, arg: 2 });
  const song = commands(h, 'transport.play', mark).at(-1);
  assert.equal(song.payload.mode, 'song'); assert.equal(song.payload.sequence, 2); assert.equal(song.payload.pattern, p().sequence[2]);
  assert.equal(h.state.playbackMode, 'song'); assert.equal(dev.project.flags & h.E.ProjectFlags.SONG_MODE, h.E.ProjectFlags.SONG_MODE);
  mark = h.calls.length;
  await op({ op: O.PLAY_SONG, arg: -1 });
  assert.equal(commands(h, 'transport.stop', mark).length, 1, 'playing: stop first');
  assert.equal(commands(h, 'transport.play', mark).at(-1).payload.sequence, 2, '-1 = the selected slot');
  mark = h.calls.length;
  await op({ op: O.PANIC });
  assert.equal(commands(h, 'engine.panic', mark).length, 1);
  await op({ op: O.STOP });
  h.state.undo = [];
  const bpm = p().bpm;
  await op({ op: O.SET_BPM100, arg: 12550 });
  assert.equal(p().bpm, 125.5); assert.equal(dev.project.bpm100, 12550);
  for (let i = 0; i < 3; i++) { h.clock.now += 100; await op({ op: O.BPM_DELTA10, arg: -5 }); }
  assert.equal(p().bpm, 124); assert.equal(h.state.undo.length, 1, 'a run of tempo turns is one undo step');
  h.app.applyUndo(); assert.equal(p().bpm, bpm);
  h.clock.now += 2000;
  // Each device message settles 100 ms of the fake clock.
  for (let i = 0; i < 4; i++) { await op({ op: O.TAP_TEMPO }); h.clock.now += 400; }
  assert.equal(p().bpm, 120, 'four taps 500 ms apart');
  const metronome = !!p().metronome;
  await op({ op: O.METRONOME_TOGGLE });
  assert.equal(!!p().metronome, !metronome); assert.equal(h.undoLabels().at(-1), 'Tracker: metronome'); assert.ok(!!(dev.project.flags & h.E.ProjectFlags.METRONOME) === !metronome);
});

test('TRANSPORT_OP: live record arms and plays, punch in arms, play selection loops, preview selection plays once', async () => {
  const { h, dev } = await connected(), O = h.E.TransportOp;
  const op = fields => dev.send('TRANSPORT_OP', { op: 0, arg: 0, arg2: 0, ...fields });
  let mark = h.calls.length;
  await op({ op: O.LIVE_RECORD });
  assert.ok(commands(h, 'transport.recordArm', mark).some(call => call.payload.armed === true)); assert.equal(commands(h, 'transport.play', mark).length, 1);
  assert.equal(h.state.recording, true); assert.ok(dev.project.flags & h.E.ProjectFlags.RECORD_ARMED);
  await h.ST.setNoteRecording(false); await op({ op: O.PUNCH_IN });
  assert.equal(h.state.recording, true);
  await h.ST.setNoteRecording(false); await op({ op: O.STOP });
  mark = h.calls.length;
  await op({ op: O.PLAY_SELECTION, arg: 8, arg2: 15 });
  const loop = commands(h, 'transport.play', mark).at(-1).payload;
  assert.equal(loop.row, 8); assert.deepEqual(plain(loop.loop), { start: 8, end: 15 }); assert.equal(h.state.patternLoop.start, 8);
  // While playing in Pattern mode a new selection only changes the loop.
  mark = h.calls.length;
  await op({ op: O.PLAY_SELECTION, arg: 0, arg2: 3 });
  assert.deepEqual(plain(commands(h, 'transport.loop', mark).at(-1).payload.loop), { start: 0, end: 3 });
  await op({ op: O.STOP });
  mark = h.calls.length;
  await op({ op: O.PREVIEW_SELECTION, arg: 4, arg2: 7 });
  const once = commands(h, 'transport.play', mark).at(-1).payload;
  assert.equal(once.row, 4); assert.equal(once.loop, undefined, 'no loop');
  const pattern = h.ST.pattern().id;
  h.clock.now += 400;
  h.emit('status', { playing: true, pattern, row: 6 }); await h.settle();
  assert.equal(commands(h, 'transport.stop', mark).length, 0);
  h.emit('status', { playing: true, pattern, row: 8 }); await h.settle();
  assert.equal(commands(h, 'transport.stop', mark).length, 1, 'stops when the playhead leaves the rows');
});

test('TRANSPORT_OP: Play from the cursor row (arg -1), the Play from switch, explicit rows; STOP pauses on the current row (firmware 0.1.1)', async () => {
  const { h, dev } = await connected(), O = h.E.TransportOp, C = h.E.Column;
  const op = fields => dev.send('TRANSPORT_OP', { op: 0, arg: 0, arg2: 0, ...fields });
  const id = h.ST.pattern().id;
  const playRow = mark => commands(h, 'transport.play', mark).at(-1).payload.row;
  const seekRow = mark => commands(h, 'transport.seek', mark).at(-1).payload.row;
  // arg -1: the device's cursor row on the active pattern.
  await dev.send('CURSOR', { patternId: id, track: 0, row: 37, column: C.NOTE, flags: 0, selTrack0: NONE });
  let mark = h.calls.length;
  await op({ op: O.PLAY_PATTERN, arg: -1 });
  assert.equal(playRow(mark), 37); assert.equal(seekRow(mark), 37, 'the app seeks to the row and plays from it');
  await op({ op: O.STOP });
  // Without a device cursor for this pattern: the app's cursor row.
  h.PT.device.cursor = null; h.state.row = 9;
  mark = h.calls.length;
  await op({ op: O.PLAY_PATTERN, arg: -1 });
  assert.equal(playRow(mark), 9);
  await op({ op: O.STOP });
  // "Play from: Pattern start": arg -1 is row 0; explicit rows are honoured in both modes.
  await dev.send('CURSOR', { patternId: id, track: 0, row: 37, column: C.NOTE, flags: 0, selTrack0: NONE });
  h.PT.prefs.playFrom = 'start';
  mark = h.calls.length;
  await op({ op: O.PLAY_PATTERN, arg: -1 });
  assert.equal(playRow(mark), 0);
  await op({ op: O.STOP });
  mark = h.calls.length;
  await op({ op: O.PLAY_PATTERN, arg: 12 });
  assert.equal(playRow(mark), 12);
  await op({ op: O.STOP });
  h.PT.prefs.playFrom = 'cursor';
  mark = h.calls.length;
  await op({ op: O.PLAY_PATTERN, arg: 12 });
  assert.equal(playRow(mark), 12);
  // STOP, then the device's CURSOR on the stop row (one batch, as the firmware sends them): the app's row is 21,
  // and no CURSOR_SET to row 0 (or any other row) goes to the device.
  h.emit('status', { playing: true, pattern: id, row: 21 }); await h.settle();
  let log = dev.log.length;
  await dev.sendMany([['TRANSPORT_OP', { op: O.STOP, arg: 0, arg2: 0 }], ['CURSOR', { patternId: id, track: 0, row: 21, column: C.NOTE, flags: 0, selTrack0: NONE }]]);
  await h.settle();
  assert.equal(h.state.playing, false); assert.equal(h.state.row, 21, 'paused on the current row');
  assert.deepEqual(dev.sent('CURSOR_SET', log).map(set => set.row), [], 'no CURSOR_SET after the stop');
  // STOP alone (older firmware: no CURSOR follows): the row playback stopped on, never row 0.
  mark = h.calls.length;
  await op({ op: O.PLAY_PATTERN, arg: 4 });
  h.emit('status', { playing: true, pattern: id, row: 30 }); await h.settle();
  log = dev.log.length;
  await op({ op: O.STOP }); await h.settle();
  assert.equal(h.state.row, 30);
  assert.ok(!dev.sent('CURSOR_SET', log).some(set => set.row === 0), 'the publisher sends no CURSOR_SET(0) after a stop');
  // Edit (Rec) mode: the device's cursor is the cell being worked on. STOP alone leaves it there, not on the playhead.
  await op({ op: O.PLAY_PATTERN, arg: 4 });
  await dev.send('CURSOR', { patternId: id, track: 0, row: 9, column: C.NOTE, flags: 1, selTrack0: NONE });
  h.emit('status', { playing: true, pattern: id, row: 40 }); await h.settle();
  log = dev.log.length;
  await op({ op: O.STOP }); await h.settle();
  assert.equal(h.state.row, 9, 'in edit mode Stop keeps the selected cell');
  assert.ok(!dev.sent('CURSOR_SET', log).some(set => set.row === 40 || set.row === 0), 'the device is not sent to the playhead');
  await dev.send('CURSOR', { patternId: id, track: 0, row: 9, column: C.NOTE, flags: 0, selTrack0: NONE });
  // STOP while stopped keeps the cursor too.
  h.state.row = 17; log = dev.log.length;
  await op({ op: O.STOP }); await h.settle();
  assert.equal(h.state.row, 17); assert.ok(!dev.sent('CURSOR_SET', log).some(set => set.row === 0));
});

test('pads: the stock pad board (bottom row lowest) in the app\'s scale and octave, root LEDs brighter, slices for a sliced instrument', async () => {
  const { h, dev } = await connected();
  h.state.octave = 4; h.state.root = 0; h.state.scale = 'chromatic'; h.emit('status', {}); await h.settle();
  assert.equal(dev.pads.mode, h.E.PadMode.NOTES);
  assert.equal(dev.pads.notes[36], 60, 'bottom left = C of the octave'); assert.equal(dev.pads.notes[47], 71); assert.equal(dev.pads.notes[0], 96, 'top left 3 octaves up');
  assert.ok(dev.pads.leds[36] > dev.pads.leds[37] && dev.pads.leds[37] > 0, 'root brighter than other notes');
  const rev = dev.pads.rev;
  h.ST.setPerformance({ scale: 'minor', root: 2 }, false); h.emit('status', {}); await h.settle();
  assert.ok(dev.pads.rev !== rev, 'a new rev');
  const minor = h.ST.scales.minor;
  for (const note of dev.pads.notes.filter(n => n !== 255)) assert.ok(minor.includes(((note - 2) % 12 + 12) % 12), `${note} in D minor`);
  assert.equal(dev.pads.notes[36], 62); assert.equal(dev.pads.notes[37], 64);
  // A sliced instrument: pad n = slice n.
  h.ST.mutate('slice', q => { Object.assign(q.instruments[0], { mode: 'slice', sliceCount: 8, rootNote: 36 }); }); h.state.instrument = 0;
  h.emit('status', {}); await h.settle();
  assert.equal(dev.pads.mode, h.E.PadMode.SLICES); assert.deepEqual(plain(dev.pads.notes.slice(0, 9)), [36, 37, 38, 39, 40, 41, 42, 43, 255]);
});

test('NOTE: pads play through the app\'s notes on the cursor track (pad map, fixed velocity), explicit notes and tracks too', async () => {
  const { h, dev } = await connected();
  h.state.scale = 'chromatic'; h.state.octave = 4; h.state.root = 0; h.state.track = 1; h.state.instrument = h.state.project.tracks[1].instrument; h.state.keyVelocity = 100;
  let mark = h.calls.length;
  await dev.send('NOTE', { on: 1, pad: 36, note: 0xff, velocity: 0, track: NONE, instrument: NONE });
  const on = commands(h, 'note.on', mark).at(-1);
  assert.deepEqual([on.payload.note, on.payload.track, on.payload.instrument, on.payload.velocity], [60, 1, h.state.instrument, 100]);
  await dev.send('NOTE', { on: 0, pad: 36, note: 0xff, velocity: 0, track: NONE, instrument: NONE });
  assert.equal(commands(h, 'note.off', mark).at(-1).payload.note, 60);
  // The device sends 100 from its pads (they have no velocity): the app's Pad velocity setting wins.
  h.state.keyVelocity = 60; mark = h.calls.length;
  await dev.send('NOTE', { on: 1, pad: 37, note: 0xff, velocity: 100, track: NONE, instrument: NONE });
  assert.equal(commands(h, 'note.on', mark).at(-1).payload.velocity, 60);
  await dev.send('NOTE', { on: 0, pad: 37, note: 0xff, velocity: 0, track: NONE, instrument: NONE });
  h.state.keyVelocity = 100;
  mark = h.calls.length;
  await dev.send('NOTE', { on: 1, pad: 0xff, note: 50, velocity: 33, track: 3, instrument: h.state.project.tracks[3].instrument });
  const explicit = commands(h, 'note.on', mark).at(-1).payload;
  assert.deepEqual([explicit.note, explicit.track, explicit.velocity], [50, 3, 33]);
  await dev.send('NOTE', { on: 0, pad: 0xff, note: 50, velocity: 0, track: 3, instrument: 0 });
  assert.equal(commands(h, 'note.off', mark).at(-1).payload.note, 50);
  // Held pads are released when the session ends.
  mark = h.calls.length;
  await dev.send('NOTE', { on: 1, pad: 40, note: 0xff, velocity: 0, track: NONE, instrument: NONE });
  await h.disconnect();
  assert.equal(commands(h, 'note.off', mark).length, 1);
});

test('SONG_OP PATTERN_DELTA / SET_PATTERN past the last pattern: one new empty pattern, one undo step; no second while it is empty; below the first stops', async () => {
  const { h, dev } = await connected(), O = h.E.SongOp, p = () => h.state.project;
  const op = fields => dev.send('SONG_OP', { op: 0, slot: 0, arg: 0, ...fields });
  const [a, b] = p().patterns.map(pat => pat.id);
  h.ST.mutate('lengths', q => { q.patterns[1].length = 32; q.patterns[1].steps.forEach(steps => { steps.length = 32; }); });
  h.state.undo = []; await h.settle();
  // Slot 2 holds b (the last pattern): + makes pattern 3, empty, as long as b, in that slot only.
  await op({ op: O.PATTERN_DELTA, slot: 2, arg: 1 });
  assert.equal(p().patterns.length, 3);
  const created = p().patterns[2];
  assert.deepEqual(plain(p().sequence), [a, a, created.id, b]);
  assert.equal(created.length, 32); assert.ok(created.steps.every(steps => steps.every(step => !step))); assert.deepEqual(plain(created.automation), []);
  assert.deepEqual(h.undoLabels(), ['Tracker: song slot 3 new pattern'], 'one undo step');
  assert.deepEqual(plain(dev.song.slots), plain(p().sequence)); assert.equal(dev.patterns.length, 3); assert.equal(dev.patterns[2].name, created.name);
  // Held: + again (and Shift +10) makes no second empty pattern while the last one is empty and only this slot plays it.
  await op({ op: O.PATTERN_DELTA, slot: 2, arg: 1 });
  await op({ op: O.PATTERN_DELTA, slot: 2, arg: 10 });
  assert.equal(p().patterns.length, 3); assert.equal(h.undoLabels().length, 1);
  // Slot 3 (b) +: the next pattern is the new one (no creation); + again: past the end, and slot 2 plays the empty
  // pattern too, so slot 3 gets a new one.
  await op({ op: O.PATTERN_DELTA, slot: 3, arg: 1 });
  assert.equal(p().sequence[3], created.id); assert.equal(p().patterns.length, 3);
  await op({ op: O.PATTERN_DELTA, slot: 3, arg: 1 });
  assert.equal(p().patterns.length, 4); assert.equal(p().sequence[3], p().patterns[3].id);
  // Shift (+10) from the first pattern past a last pattern that has steps: a new one, and the slot lands on it.
  h.ST.mutate('fill', q => { q.patterns[3].steps[0][0] = { note: 60, instrument: 0 }; }); await h.settle();
  await op({ op: O.PATTERN_DELTA, slot: 0, arg: 10 });
  assert.equal(p().patterns.length, 5); assert.equal(p().sequence[0], p().patterns[4].id);
  // Below the first stops at the first (no wrap); there again: nothing changes, no undo step.
  await op({ op: O.PATTERN_DELTA, slot: 0, arg: -10 });
  assert.equal(p().sequence[0], a);
  const steps = h.undoLabels().length;
  await op({ op: O.PATTERN_DELTA, slot: 0, arg: -1 });
  assert.equal(p().sequence[0], a); assert.equal(h.undoLabels().length, steps, 'nothing to undo');
  // The empty last pattern is now in no slot: Shift + from slot 1 lands on it instead of making another.
  await op({ op: O.PATTERN_DELTA, slot: 1, arg: 10 });
  assert.equal(p().patterns.length, 5); assert.equal(p().sequence[1], p().patterns[4].id);
  // SET_PATTERN with the id after the last: past the end too (one new pattern); an unknown lower id is refused.
  h.ST.mutate('fill2', q => { q.patterns[4].steps[0][0] = { note: 60, instrument: 0 }; }); await h.settle();
  const top = Math.max(...p().patterns.map(pat => pat.id));
  await op({ op: O.SET_PATTERN, slot: 0, arg: top + 1 });
  assert.equal(p().patterns.length, 6); assert.equal(p().sequence[0], p().patterns[5].id);
  // Undo removes the new pattern again.
  h.app.applyUndo(); assert.equal(p().patterns.length, 5);
  assert.ok(h.undoLabels().filter(label => label.startsWith('Tracker:')).every(label => label.startsWith('Tracker: song')));
});

test('SONG_RANGE_OP: copy / paste / clear song blocks: steps and the tracks\' automation lanes, re-addressed or dropped, one undo step each', async () => {
  const { h, dev } = await connected(), R = h.E.SongRangeOp, p = () => h.state.project;
  const range = (op, slot0, track0, slot1 = slot0, track1 = track0) => dev.send('SONG_RANGE_OP', { op, slot0, track0, slot1, track1 });
  const pat = id => p().patterns.find(item => item.id === id);
  const [a, b] = p().patterns.map(item => item.id); // sequence [a, a, b, b]
  const r1 = p().tracks[1].routingID, r5 = p().tracks[5].routingID;
  h.ST.mutate('setup', q => {
    const A = q.patterns[0], B = q.patterns[1];
    q.audioPlugins = [...(q.audioPlugins || []), { instanceID: 'fx-1', owner: `track:${r1}`, kind: 'effect', slot: 0, name: 'Delay' }];
    for (const t of [0, 1, 6]) A.steps[t] = Array(64).fill(null);
    A.steps[0][0] = { note: 48, instrument: 0 }; A.steps[0][40] = { note: 50, instrument: 0 };
    A.steps[1][2] = { note: 60, instrument: 1, chord: [0, 4, 7], fx1: { type: 'plugin', instanceID: 'fx-1', address: '3', name: 'Time', value: .5 }, fx2: { type: 'volume', value: .5 } };
    A.steps[1][3] = { note: -3, fx1: { type: 'plugin', instanceID: 'fx-1', address: '3', name: 'Time', value: .7 } };
    A.steps[6][0] = { note: 50, instrument: 6 };
    A.automation = [
      { id: 'c0', track: 0, target: 'cutoff', name: 'cut', interpolation: 'linear', points: [{ row: 0, value: 500 }, { row: 31, value: 900 }, { row: 63, value: 2000 }] },
      { id: 'v1', track: 1, target: 'volume', name: 'vol', interpolation: 'linear', points: [{ row: 0, value: 1 }, { row: 16, value: .5 }] },
      { id: 'p1', owner: `track:${r1}`, target: 'plugin:effect:0:3', name: 'Time', interpolation: 'linear', points: [{ row: 4, value: .1 }] },
      { id: 's1', owner: `track:${r1}`, target: 'send:snd-1', name: 'Send', interpolation: 'linear', points: [{ row: 8, value: .3 }] },
      { id: 'k3', track: 3, target: 'pan', name: 'pan', interpolation: 'linear', points: [{ row: 1, value: 0 }] }];
    B.length = 32; B.steps = q.tracks.map(() => Array(32).fill(null));
    B.steps[0][1] = { note: 30, instrument: 0 }; B.steps[6][0] = { note: 70, instrument: 6 };
    B.automation = [{ id: 'old0', track: 0, target: 'cutoff', name: 'old', interpolation: 'linear', points: [{ row: 3, value: 100 }] },
      { id: 'old5', owner: `track:${r5}`, target: 'send:snd-9', name: 'old send', interpolation: 'linear', points: [{ row: 3, value: .2 }] }];
  });
  h.emit('status', {}); await h.settle();
  h.state.undo = []; h.state.clipboard = [[{ note: 1 }]];
  const stepClipboard = plain(h.state.clipboard);
  const lanesOf = (id, t) => plain(pat(id).automation.filter(lane => lane.owner ? lane.owner === `track:${p().tracks[t].routingID}` : lane.track === t)
      .map(lane => [lane.target, lane.points.map(point => point.row)]));

  // COPY writes nothing: a toast, no undo step; the clipboard is a deep copy.
  await range(R.COPY, 0, 0, 0, 1);
  assert.equal(dev.lastToast(), 'Copied 1 x 2 song blocks'); assert.equal(h.state.undo.length, 0);
  h.ST.mutate('later edit', q => { q.patterns[0].steps[0][0].note = 49; q.patterns[0].automation[0].points[0].value = 1; }); h.state.undo = [];

  // PASTE on the same tracks (slot 2 = pattern b, 32 rows): steps, every lane (plug-in and send lanes too: same track),
  // rows and points past 32 dropped, b's own track-0 lane replaced.
  await range(R.PASTE, 2, 0);
  assert.deepEqual(h.undoLabels(), ['Tracker: song paste blocks']); assert.equal(dev.lastToast(), 'Pasted 1 x 2 song blocks');
  assert.equal(pat(b).steps[0].length, 32); assert.equal(pat(b).steps[0][0].note, 48, 'the copy, not the later edit'); assert.equal(pat(b).steps[0][1], null, 'replaced');
  assert.deepEqual(plain(pat(b).steps[1][2]), plain(pat(a).steps[1][2]), 'whole step: chord, FX and the plug-in lock');
  assert.deepEqual(lanesOf(b, 0), [['cutoff', [0, 31]]]);
  assert.equal(pat(b).automation.find(lane => lane.target === 'cutoff').points[0].value, 500);
  assert.deepEqual(lanesOf(b, 1), [['volume', [0, 16]], ['plugin:effect:0:3', [4]], ['send:snd-1', [8]]]);
  assert.ok(!pat(b).automation.some(lane => ['c0', 'v1', 'p1', 's1', 'old0'].includes(lane.id)), 'new lane ids, the old lane gone');
  assert.equal(pat(b).steps[6][0].note, 70, 'other tracks untouched'); assert.deepEqual(lanesOf(b, 5), [['send:snd-9', [3]]]);
  const entry = dev.patterns.find(item => item.id === b);
  assert.equal(entry.usedMask & 0b11, 0b11, 'the device\'s matrix gets the used cells');

  // PASTE on other tracks (4, 5): native lanes re-addressed; plug-in and send lanes dropped; locks of the source track's
  // plug-in dropped (a step that held only that lock goes); the destination's own lanes replaced. One toast.
  await range(R.PASTE, 3, 4);
  assert.equal(h.undoLabels().length, 2);
  assert.deepEqual(lanesOf(b, 4), [['cutoff', [0, 31]]]); assert.deepEqual(lanesOf(b, 5), [['volume', [0, 16]]]);
  assert.equal(pat(b).automation.find(lane => lane.track === 5).target, 'volume');
  assert.deepEqual(plain(pat(b).steps[5][2]), { note: 60, instrument: 1, chord: [0, 4, 7], fx2: { type: 'volume', value: .5 } });
  assert.equal(pat(b).steps[5][3], null);
  assert.match(dev.lastToast(), /2 plug-in automation lanes were not copied to another track/); assert.match(dev.lastToast(), /2 plug-in locks dropped/);

  // At the last track: clipped (only track 7 written); the step clipboard was never touched.
  await range(R.PASTE, 0, 7);
  assert.equal(pat(a).steps[7][0].note, 48); assert.deepEqual(plain(h.state.clipboard), stepClipboard);

  // Two destination slots on one pattern (slots 2 and 3 = b): written once, the last source row wins.
  await range(R.COPY, 1, 6, 2, 6); // [a track 6 (note 50), b track 6 (note 70)]
  assert.equal(dev.lastToast(), 'Copied 2 x 1 song blocks');
  const before = h.undoLabels().length;
  await range(R.PASTE, 2, 7);
  assert.equal(pat(b).steps[7][0].note, 70); assert.equal(h.undoLabels().length, before + 1);
  // At the song end: clipped (only slot 3 = b, from the first source row).
  await range(R.PASTE, 3, 7);
  assert.equal(pat(b).steps[7][0].note, 50);

  // CLEAR: steps and the tracks' lanes of every pattern in the rectangle; other tracks' lanes stay. One undo step.
  await range(R.CLEAR, 0, 0, 1, 1);
  assert.ok(pat(a).steps[0].every(step => !step) && pat(a).steps[1].every(step => !step));
  assert.deepEqual(lanesOf(a, 0), []); assert.deepEqual(lanesOf(a, 1), []);
  assert.deepEqual(lanesOf(a, 3), [['pan', [1]]]); assert.deepEqual(lanesOf(a, 7), [['cutoff', [0, 31, 63]]], 'other tracks keep their lanes');
  assert.equal(h.undoLabels().at(-1), 'Tracker: song clear blocks');
  assert.equal(dev.patterns.find(item => item.id === a).usedMask & 0b11, 0);
  const count = h.undoLabels().length;
  await range(R.CLEAR, 0, 0, 0, 1);
  assert.equal(h.undoLabels().length, count, 'nothing to clear: no undo step');
  h.app.applyUndo();
  assert.equal(pat(a).steps[0][0].note, 49); assert.equal(pat(a).automation.length, 6, 'undo brings the steps and lanes back');
  // A rectangle off the song or the tracks does nothing.
  await range(R.CLEAR, 9, 0); await range(R.PASTE, 0, 8);
  assert.equal(h.undoLabels().length, count - 1);
});

test('INSTRUMENT_OP, COMMAND and SCREEN', async () => {
  const { h, dev } = await connected(), I = h.E.InstrumentOp, SC = h.E.Screen;
  const count = h.state.project.instruments.length;
  h.state.undo = [];
  await dev.send('INSTRUMENT_OP', { op: I.SELECT, instrument: 3 });
  assert.equal(h.state.instrument, 3); assert.equal(dev.project.currentInstrument, 3);
  await dev.send('INSTRUMENT_OP', { op: I.SELECT_DELTA, instrument: NONE, arg: 1 });
  assert.equal(h.state.instrument, 4);
  await dev.send('INSTRUMENT_OP', { op: I.RENAME, instrument: 4, text: 'Snare 2' });
  assert.equal(dev.instruments[4].name, 'Snare 2');
  await dev.send('INSTRUMENT_OP', { op: I.CREATE, instrument: NONE });
  assert.equal(h.state.project.instruments.length, count + 1); assert.equal(dev.instruments.length, count + 1);
  await dev.send('INSTRUMENT_OP', { op: I.DELETE, instrument: count });
  assert.equal(h.state.project.instruments.length, count);
  assert.deepEqual(h.undoLabels(), ['Tracker: rename instrument', 'Tracker: add instrument', 'Tracker: remove instrument']);
  // COMMAND runs a palette command; an unknown id is an error toast on the device.
  await dev.send('COMMAND', { id: 'undo' }); await h.settle();
  assert.equal(h.state.project.instruments.length, count + 1, 'undo ran');
  await dev.send('COMMAND', { id: 'noSuchCommand' });
  assert.equal(dev.lastToast(), 'Unknown command: noSuchCommand'); assert.equal(dev.toasts.at(-1).kind, h.E.ToastKind.ERROR);
  // SCREEN: the app follows the device's screen (setting on by default).
  for (const [screen, view] of [[SC.SONG, 'song'], [SC.INSTRUMENT, 'instrument'], [SC.SAMPLE_PLAYBACK, 'instrument'], [SC.SAMPLE_LOADER, 'browser'], [SC.MASTER, 'mixer'], [SC.PATTERN, 'pattern']]) {
    await dev.send('SCREEN', { screen, flags: 0 });
    assert.equal(h.state.view, view, `screen ${screen}`); assert.equal(h.PT.device.screen, screen);
  }
  h.PT.prefs.followDevice = false;
  await dev.send('SCREEN', { screen: SC.SONG, flags: 0 });
  assert.equal(h.state.view, 'pattern'); assert.equal(h.PT.device.screen, SC.SONG);
});

(async () => {
  let failed = 0;
  for (const { name, run } of tests) {
    try { await run(); console.log(`PASS ${name}`); } catch (error) { failed++; console.error(`FAIL ${name}\n${error.stack}`); }
  }
  if (failed) { console.error(`${failed} of ${tests.length} failed`); process.exit(1); }
  console.log(`All ${tests.length} Polyend song, transport and device tests passed`);
})();
