'use strict';
// Polyend Tracker controller core (ui/polyend-core.js): sessions, the resource publisher (only changed messages,
// everything again on a new session in PROTOCOL.md section 3 order, one polyend.send per tick), status-driven
// liveness, gestures as one undo step, toasts, dialogs and text input, the settings section and palette commands.
const assert = require('node:assert/strict');
const { session, plain } = require('./polyend_fake_device');
const tests = [], test = (name, run) => tests.push({ name, run });
const names = batch => Array.from(batch, message => message.$name);

test('a new session sends the whole state once, in the protocol order, as one polyend.send', async () => {
  const h = session();
  const dev = await h.connect();
  assert.equal(dev.batches.length, 1, 'one batch');
  const order = names(dev.batches[0]).filter(name => name !== 'TOAST' && name !== 'CURSOR_SET');
  assert.deepEqual(order, ['FX_TABLE', 'SCALES', 'PROJECT', 'TRACKS', 'INSTRUMENTS', 'PATTERNS', 'SONG', 'PAD_MAP']);
  assert.equal(dev.scales[0], 'No scale'); assert.deepEqual(plain(dev.scales), plain(h.PT.scaleList().map(entry => entry.name.slice(0, 16))));
  assert.ok(!names(dev.batches[0]).includes('TRANSPORT') && !names(dev.batches[0]).includes('METERS'), 'TRANSPORT and METERS are the native side\'s');
  assert.equal(dev.project.trackCount, 8); assert.equal(dev.project.activePattern, h.pattern().id); assert.equal(dev.project.bpm100, Math.round(h.state.project.bpm * 100));
  assert.equal(dev.tracks.length, 8); assert.equal(dev.tracks[0].name, h.state.project.tracks[0].name.slice(0, 12));
  assert.equal(dev.instruments.length, h.state.project.instruments.length);
  assert.deepEqual(plain(dev.patterns.map(entry => entry.id)), plain(h.state.project.patterns.map(pat => pat.id)));
  assert.ok(dev.patterns[0].usedMask > 0 && dev.patterns[0].flags & h.proto.enums.PatternFlags.IN_SONG);
  assert.deepEqual(plain(dev.song.slots), plain(h.state.project.sequence));
  assert.equal(dev.fx.length, h.PT.STANDARD_FX.length, 'the standard effects (no plug-in track: no macros)'); assert.equal(String.fromCharCode(dev.fx[0].letter), 'V');
  assert.equal(dev.pads.notes.length, 48);
  assert.deepEqual(dev.errors, []);
});

test('only messages whose bytes changed are sent again; unchanged state sends nothing', async () => {
  const h = session(), dev = await h.connect();
  const before = h.sends().length;
  h.emit('status', { playing: false, row: 0 }); await h.settle();
  h.emit('status', { playing: false, row: 0 }); await h.settle();
  assert.equal(h.sends().length, before, 'status events with nothing new send nothing');
  // A rename on the Mac: TRACKS only (the chunk that holds the track), and the PROJECT flags (dirty, can undo).
  const mark = dev.log.length;
  h.ST.mutate('rename', p => { p.tracks[2].name = 'Changed'; });
  h.emit('status', { playing: false }); await h.settle();
  const sent = names(dev.log.slice(mark));
  assert.deepEqual(sent.filter(name => name !== 'TOAST').sort(), ['PROJECT', 'TRACKS'].sort(), `sent ${sent}`);
  assert.equal(dev.tracks[2].name, 'Changed');
  // Chunked lists resend only changed chunks: 142 tracks are two TRACKS messages; renaming track 130 resends the second.
  h.ST.mutate('add tracks', p => { for (let i = 0; i < 134; i++) h.app.appendInstrumentTrack(p, 0, `T${i}`); });
  h.emit('status', {}); await h.settle();
  assert.equal(dev.tracks.length, 142);
  const mark2 = dev.log.length;
  h.ST.mutate('rename 130', p => { p.tracks[130].name = 'One thirty'; });
  h.emit('status', {}); await h.settle();
  const tracks = dev.sent('TRACKS', mark2);
  assert.equal(tracks.length, 1, 'one chunk'); assert.ok(tracks[0].start > 0 && tracks[0].start <= 130);
  assert.equal(dev.tracks[130].name, 'One thirty');
  assert.ok(dev.sent('TRACKS', mark2).every(message => message.entries.length <= 255));
});

test('a new session (or a reconnect) resends everything; frames of an old session are dropped', async () => {
  const h = session(); let dev = await h.connect();
  const first = dev.batches[0].length;
  dev = await h.connect();
  assert.equal(dev.batches.length, 1); assert.ok(dev.batches[0].length >= first - 1, 'whole state again');
  assert.equal(dev.batches[0][0].$name, 'FX_TABLE');
  const sessionBefore = h.sessionId;
  // A stale frame from session 1 is ignored.
  h.emit('polyend.frames', { session: sessionBefore - 1, frames: [h.proto.hex('VIEW_PATTERN', { patternId: 0xffff, trackStart: 0, trackCount: 4 })] });
  await h.settle();
  assert.equal(h.PT.patternView.requested, null);
  await h.disconnect();
  assert.equal(h.PT.session.connected, false);
  const sends = h.sends().length;
  h.ST.mutate('rename', p => { p.name = 'Offline'; }); h.emit('status', {}); await h.settle();
  assert.equal(h.sends().length, sends, 'nothing is sent while disconnected');
  dev = await h.connect();
  assert.equal(dev.project.name, 'Offline');
});

test('handler replies and the publisher\'s changes of one tick are one polyend.send', async () => {
  const h = session(), dev = await h.connect();
  const before = h.sends().length;
  // One frames event with three messages: a view request, a track rename and a cursor move.
  await dev.sendMany([['VIEW_PATTERN', { patternId: 0xffff, trackStart: 0, trackCount: 8 }], ['TRACK_OP', { op: h.proto.enums.TrackOp.RENAME, track: 1, text: 'Lead' }],
    ['CURSOR', { patternId: h.pattern().id, track: 1, row: 3, column: 0, flags: 0, selTrack0: 0xffff }]]);
  assert.equal(h.sends().length, before + 1, 'one polyend.send');
  const batch = names(dev.batches.at(-1));
  for (const name of ['PROJECT', 'TRACKS', 'PATTERN_BEGIN', 'PATTERN_CELLS', 'PATTERN_END']) assert.ok(batch.includes(name), `${name} in ${batch}`);
  assert.ok(!batch.includes('CURSOR_SET'), 'the device\'s own cursor is not echoed');
  assert.equal(dev.tracks[1].name, 'Lead');
  assert.equal(h.state.row, 3); assert.equal(h.state.track, 1);
});

test('gestures: writes with the same gesture within 800 ms are one undo step; a new gesture or a pause is a new one', () => {
  const h = session(), PT = h.PT;
  const bump = gesture => PT.edit('tempo', p => { p.bpm += 1; }, { gesture, key: 'g' });
  const bpm = h.state.project.bpm;
  assert.ok(bump(5)); h.clock.now += 100; assert.ok(bump(5)); h.clock.now += 700; assert.ok(bump(5));
  assert.equal(h.state.undo.length, 1, 'one undo step'); assert.equal(h.state.undo[0].label, 'Tracker: tempo');
  assert.equal(h.state.project.bpm, bpm + 3);
  h.app.applyUndo();
  assert.equal(h.state.project.bpm, bpm, 'undo removes the whole merged gesture');
  h.app.applyUndo(true);
  assert.equal(h.state.project.bpm, bpm + 3);
  h.clock.now += 900; bump(5);
  assert.equal(h.state.undo.length, 2, 'a pause of 900 ms starts a new step');
  h.clock.now += 10; bump(6);
  assert.equal(h.state.undo.length, 3, 'another gesture number');
  h.clock.now += 10; bump(0); h.clock.now += 10; bump(0);
  assert.equal(h.state.undo.length, 5, 'gesture 0 is always its own step');
  // Undo between two writes of a gesture: the next write is a new step.
  h.clock.now += 10; bump(9); h.app.applyUndo(); h.clock.now += 10; bump(9);
  assert.equal(h.state.undo.at(-1).label, 'Tracker: tempo');
  assert.equal(h.state.project.bpm, bpm + 8);
  assert.equal(h.win.STPendingEdits.hasPending(), false, 'nothing is ever pending');
});

test('toasts, dialogs and text input go to the device and resolve on its answer', async () => {
  const h = session(), dev = await h.connect(), PT = h.PT, K = h.proto.enums;
  PT.toast('Héllo', 'error'); await h.settle();
  assert.equal(dev.lastToast(), 'Hello'); assert.equal(dev.toasts.at(-1).kind, K.ToastKind.ERROR);
  // The app's toasts are mirrored to the device.
  h.ST.toast('Saved song'); await h.settle();
  assert.equal(dev.lastToast(), 'Saved song');
  const answer = PT.dialog({ title: 'Delete', text: 'Delete pattern?', buttons: [[6, 'Cancel'], [7, 'Delete']] });
  await h.settle();
  const shown = dev.dialogs.at(-1);
  assert.equal(shown.title, 'Delete'); assert.deepEqual(shown.buttons.map(b => [b.slot, b.label]), [[6, 'Cancel'], [7, 'Delete']]);
  await dev.send('DIALOG_REPLY', { id: shown.id, slot: 7 });
  assert.equal(await answer, 7);
  const text = PT.textInput({ title: 'Name', initial: 'Drop', maxLen: 12 });
  await h.settle();
  const keyboard = dev.textInputs.at(-1);
  assert.equal(keyboard.initial, 'Drop'); assert.equal(keyboard.maxLen, 12);
  await dev.send('TEXT_RESULT', { id: keyboard.id, slot: 7, text: 'Drop 2' });
  assert.deepEqual({ ...(await text) }, { slot: 7, text: 'Drop 2' });
  // A dialog still open when the session ends answers -1.
  const open = PT.dialog({ title: 'x' }); await h.settle();
  await h.disconnect();
  assert.equal(await open, -1);
});

test('device ERROR, LOG and unknown ids only log; RESYNC sends everything again', async () => {
  const h = session(), dev = await h.connect();
  const logged = [];
  const warn = console.warn, info = console.info;
  console.warn = (...args) => logged.push(args.join(' ')); console.info = (...args) => logged.push(args.join(' '));
  try {
    await dev.send('ERROR', { code: 1, msgId: 33, detail: 0 });
    await dev.send('LOG', { level: 1, text: 'hello' });
    h.emit('polyend.frames', { session: h.sessionId, frames: ['c80102'] }); await h.settle();
    const before = dev.batches.length;
    await dev.send('RESYNC', {});
    assert.ok(names(dev.batches.at(-1)).includes('FX_TABLE') && dev.batches.length === before + 1, 'whole state after RESYNC');
  } finally { console.warn = warn; console.info = info; }
  assert.ok(logged.some(line => /CRC/.test(line))); assert.ok(logged.some(line => /hello/.test(line))); assert.ok(logged.some(line => /unknown message id 200/.test(line)));
});

test('settings section, enable checkbox (polyend.configure) and palette commands', async () => {
  const h = session();
  h.emit('polyend.status', { enabled: false, connected: false, session: 0 }); await h.settle();
  assert.match(h.API.settingsNote(), /Polyend Tracker controller<\/div>/);
  assert.match(h.API.settingsNote(), /id="polyend-enabled" >/, 'unchecked while off');
  const box = h.element('polyend-enabled');
  h.API.bindSettings(); box.checked = true; await box.onchange(); await h.settle();
  assert.ok(h.calls.some(call => call.command === 'polyend.configure' && call.payload.enabled === true));
  assert.equal(h.PT.session.enabled, true);
  assert.match(h.API.settingsNote(), /checked/);
  await h.connect();
  assert.match(h.API.settingsNote(), /Firmware 0\.1\.0/);
  for (const [id, label] of [['polyendConnect', 'Polyend Tracker: connect'], ['polyendDisconnect', 'Polyend Tracker: disconnect'], ['polyendStatus', 'Polyend Tracker: status']]) {
    assert.ok(h.ST.commands.some(command => command[0] === id && command[1] === label), `${id} in the palette`);
    assert.ok(h.app.hasCommand(id), `${id} has a handler`);
  }
  await h.ST.perform('polyendStatus'); await h.settle();
  assert.ok(h.calls.some(call => call.command === 'polyend.status'));
  await h.ST.perform('polyendDisconnect'); await h.settle();
  assert.equal(h.PT.session.connected, false);
  assert.ok(h.win.STApp.commands.some(command => command[0] === 'polyendConnect'));
});

test('undo reaches the device by itself; a fallback tick and every 20th status rebuild', async () => {
  const h = session(), dev = await h.connect();
  h.ST.mutate('x', p => { p.tracks[0].name = 'Undo me'; }); h.emit('status', {}); await h.settle();
  assert.equal(dev.tracks[0].name, 'Undo me');
  h.app.applyUndo(); await h.settle();
  assert.equal(dev.tracks[0].name, h.state.project.tracks[0].name.slice(0, 12), 'undo reaches the device without a status event');
  // A change outside ST.mutate (no stamp change) still reaches the device within 20 status ticks.
  h.state.project.patterns[0].name = 'Silent';
  for (let i = 0; i < 21; i++) { h.emit('status', {}); await h.settle(0); }
  assert.equal(dev.patterns[0].name, 'Silent');
});

(async () => {
  let failed = 0;
  for (const { name, run } of tests) {
    try { await run(); console.log(`PASS ${name}`); } catch (error) { failed++; console.error(`FAIL ${name}\n${error.stack}`); }
  }
  if (failed) { console.error(`${failed} of ${tests.length} failed`); process.exit(1); }
  console.log(`All ${tests.length} Polyend publisher tests passed`);
})();
