'use strict';
// Polyend Tracker controller, the Master screen (ui/polyend-pages-mixer.js on ui/polyend-pages.js): Master 1/3 with
// its Reverb and Delay sub-pages, the Track Mixer and Global Mixer (MIXER layout, SLOT_METERS, names in text2),
// the Master key cycling, every parameter turn with one undo step per gesture, mute / solo by tap, volume by hold +
// jog, the focused strip with Left / Right (KEYS_RAW) across banks (the device's frame follows by page id and
// focusSlot), rename through the keyboard.
const assert = require('node:assert/strict');
const { session, plain, proto } = require('./polyend_fake_device');
const tests = [], test = (name, run) => tests.push({ name, run });
const E = proto.enums, MS = E.MeterSource;

async function open(setup) {
  const h = session();
  if (setup) setup(h, h.state.project);
  const dev = await h.connect();
  await dev.showScreen(E.Screen.MASTER);
  return { h, dev, p: () => h.state.project };
}
const dbText = v => `${(Math.round(20 * Math.log10(v) * 100) / 100).toFixed(2)} dB`;
const addTracks = (h, count) => {
  const p = h.state.project;
  while (p.tracks.length < count) p.tracks.push({ ...JSON.parse(JSON.stringify(p.tracks[0])), name: `T${p.tracks.length + 1}`, routingID: `r${p.tracks.length}`, mute: false, solo: false });
};

test('Master 1/3: stock labels and formats; the Master key cycles Master -> Track Mixer -> Global Mixer -> Master', async () => {
  const { h, dev, p } = await open((h, p) => { Object.assign(p, { masterVolume: .5, bpm: 126, swing: .1, metronome: true, metronomeVolume: .4 }); });
  assert.equal(dev.page.title, 'Master 1/3'); assert.equal(dev.page.layout, E.Layout.BARS);
  assert.equal(dev.page.pageCount, 3); assert.equal(dev.page.rightTitle, p().name);
  assert.deepEqual(dev.labels(), ['Volume|-6.02 dB', 'Reverb|', 'Delay|', 'Inserts|', 'Metronome|On', 'Metro vol|40', 'Tempo|126.0 BPM', 'Swing|10']);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map(i => dev.slot(i).kind), [E.SlotKind.BAR, E.SlotKind.ACTION, E.SlotKind.ACTION, E.SlotKind.ACTION,
    E.SlotKind.OPTIONS, E.SlotKind.BAR, E.SlotKind.VALUE, E.SlotKind.BAR]);
  await dev.showScreen(E.Screen.MASTER); assert.equal(dev.page.title, 'Track Mixer 2/3');
  await dev.showScreen(E.Screen.MASTER); assert.equal(dev.page.title, 'Global Mixer 3/3');
  await dev.showScreen(E.Screen.MASTER); assert.equal(dev.page.title, 'Master 1/3');
  assert.deepEqual(dev.errors, []);
  void h;
});

test('Master 1/3 turns: volume, metronome, metronome volume, tempo (Shift fine), swing; one undo step per gesture; reset', async () => {
  const { h, dev, p } = await open((h, p) => { Object.assign(p, { masterVolume: .5, bpm: 120, swing: 0, metronome: false, metronomeVolume: .4 }); });
  dev.focus = 0; await dev.turn(5); await dev.turn(5);
  assert.equal(p().masterVolume, .6); assert.deepEqual(h.undoLabels(), ['Tracker: master volume']);
  await dev.pressSlot(4); await dev.pressSlot(4); assert.equal(p().metronome, true);
  await dev.pressSlot(5); await dev.turn(-10); assert.equal(p().metronomeVolume, .3);
  await dev.pressSlot(6); await dev.turn(6); await dev.turn(3, { shift: true }); assert.equal(p().bpm, 126.3);
  assert.equal(dev.slot(6).bottom, '126.3 BPM');
  await dev.pressSlot(7); await dev.turn(20); assert.equal(p().swing, .2);
  await dev.turn(100); assert.equal(p().swing, .75, 'clamped to the app\'s 75 %');
  assert.deepEqual(h.undoLabels(), ['Tracker: master volume', 'Tracker: metronome', 'Tracker: metronome volume', 'Tracker: tempo', 'Tracker: swing']);
  await dev.resetParam({ slots: [6] }); assert.equal(p().bpm, 120);
  assert.deepEqual(dev.errors, []);
});

test('Inserts opens the Plug-ins screen at the Master level', async () => {
  const { h, dev } = await open();
  await dev.pressSlot(3);
  assert.equal(dev.screenSet.screen, E.Screen.PLUGIN);
  assert.equal(h.PT.pages.stateOf(E.Screen.PLUGIN).level, 'master');
});

test('Master Reverb: Size, Damping, Predelay, Diffusion (plate only), Type, Mix, Back; writes the app\'s reverb fields', async () => {
  const { h, dev, p } = await open((h, p) => { p.reverb = { size: .7, damping: .4, mix: .25, predelay: 0 }; });
  await dev.pressSlot(1);
  assert.equal(dev.page.title, 'Master Reverb');
  assert.deepEqual(dev.labels(), ['Size|70', 'Damping|40', 'Predelay|0 ms', 'Diffusion|63', 'Type|Room', 'Mix|25', '|', 'Back|']);
  assert.ok(dev.slot(3).flags & E.SlotFlags.INACTIVE, 'Diffusion is the plate\'s');
  dev.focus = 0; await dev.turn(10); assert.equal(p().reverb.size, .8);
  await dev.pressSlot(1); await dev.turn(100); assert.equal(p().reverb.damping, .99);
  await dev.pressSlot(2); await dev.turn(12); assert.equal(p().reverb.predelay, .012); assert.equal(dev.slot(2).bottom, '12 ms');
  await dev.pressSlot(4); await dev.pressSlot(4); assert.equal(p().reverb.type, 'plate');
  assert.ok(!(dev.slot(3).flags & E.SlotFlags.INACTIVE));
  await dev.pressSlot(3); await dev.turn(-13); assert.equal(p().reverb.diffusion, .5);
  await dev.pressSlot(5); await dev.turn(5); assert.equal(p().reverb.mix, .3);
  assert.deepEqual(h.undoLabels(), ['Tracker: reverb size', 'Tracker: reverb damping', 'Tracker: reverb predelay', 'Tracker: reverb type', 'Tracker: reverb diffusion', 'Tracker: reverb mix']);
  await dev.pressSlot(7); assert.equal(dev.page.title, 'Master 1/3');
  // The Master key on a sub-page goes on to the Track Mixer and comes back to the sub-page it left (stock).
  await dev.pressSlot(1); await dev.showScreen(E.Screen.MASTER); assert.equal(dev.page.title, 'Track Mixer 2/3');
  await dev.showScreen(E.Screen.MASTER); await dev.showScreen(E.Screen.MASTER); assert.equal(dev.page.title, 'Master Reverb');
  assert.deepEqual(dev.errors, []);
});

test('Master Delay: PingPong, Sync, Rate (synced), Time (free, stock ms steps), Feedback, Filter, Mix, Back', async () => {
  const { h, dev, p } = await open((h, p) => { p.bpm = 120; p.delay = { time: .09, feedback: .35, mix: .3, tone: 1, sync: null, beats: 0 }; });
  await dev.pressSlot(2);
  assert.equal(dev.page.title, 'Master Delay');
  assert.deepEqual(dev.labels(), ['PingPong|Off', 'Sync|Off', 'Rate|1/16T', 'Time|90 ms', 'Feedback|35', 'Filter|Open', 'Mix|30', 'Back|']);
  assert.ok(dev.slot(2).flags & E.SlotFlags.INACTIVE, 'Rate only when synced'); assert.ok(!(dev.slot(3).flags & E.SlotFlags.INACTIVE));
  dev.focus = 0; await dev.pressSlot(0); assert.equal(p().delay.pingPong, true);
  // Time: 1 ms below 100, 10 below 500, then 30.
  await dev.pressSlot(3); await dev.turn(15);
  assert.equal(Math.round(p().delay.time * 1000), 150);
  await dev.turn(40); assert.equal(Math.round(p().delay.time * 1000), 650, "35 x 10 ms to 500, then 5 x 30");
  assert.equal(h.undoLabels().filter(label => label === 'Tracker: delay time').length, 1, 'one gesture');
  await dev.pressSlot(4); await dev.turn(100); assert.equal(p().delay.feedback, .95);
  await dev.pressSlot(5); await dev.turn(-50); assert.equal(p().delay.tone, .5); assert.equal(dev.slot(5).bottom, '2.0 kHz');
  await dev.pressSlot(6); await dev.turn(-10); assert.equal(p().delay.mix, .2);
  // Sync on: the nearest division; Rate lists the divisions and sets them; Time shows the synced time, inactive.
  await dev.pressSlot(1); await dev.pressSlot(1);
  assert.equal(p().delay.sync, '1/2T', 'nearest to 650 ms at 120 BPM'); assert.ok(dev.slot(3).flags & E.SlotFlags.INACTIVE); assert.ok(!(dev.slot(2).flags & E.SlotFlags.INACTIVE));
  assert.equal(dev.slot(2).options.length, 14);
  await dev.pressSlot(2); await dev.turn(-8); assert.equal(p().delay.sync, '1/16');
  assert.equal(dev.slot(3).bottom, '125 ms');
  await dev.pressSlot(1); await dev.pressSlot(1); assert.equal(p().delay.sync, null); assert.equal(Math.round(p().delay.time * 1000), 125);
  assert.deepEqual(dev.errors, []);
});

test('Track Mixer: 8 strips, dB on top, Mute / Unmute under, names in text2, meters, KEYS_RAW, Shift relabels Solo / Unsolo', async () => {
  const { h, dev, p } = await open((h, p) => { p.tracks[2].mute = true; p.tracks[3].solo = true; p.tracks[0].volume = .5; });
  await dev.showScreen(E.Screen.MASTER);
  assert.equal(dev.page.layout, E.Layout.MIXER); assert.ok(dev.page.flags & E.PageFlags.KEYS_RAW);
  assert.equal(dev.page.rightTitle, `Tracks 1-8: ${p().tracks[0].name}`);
  assert.equal(dev.focus, 0); assert.equal(dev.page.focusSlot, 0);
  assert.ok(dev.slots.every(slot => slot.kind === E.SlotKind.METER_BAR));
  assert.equal(dev.slot(0).top, '-6.02 dB'); assert.equal(dev.slot(0).bottom, 'Mute'); assert.equal(dev.slot(2).bottom, 'Unmute');
  assert.equal(dev.text2.split('\n').length, 8); assert.equal(dev.text2.split('\n')[1], p().tracks[1].name);
  assert.deepEqual(dev.meters, [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.equal(dev.text, '');
  await dev.key(E.Key.SHIFT, { state: E.KeyState.PRESS, release: false });
  assert.equal(dev.slot(0).bottom, 'Solo'); assert.equal(dev.slot(3).bottom, 'Unsolo');
  await dev.key(E.Key.SHIFT, { state: E.KeyState.RELEASE });
  assert.equal(dev.slot(3).bottom, 'Mute');
  assert.deepEqual(dev.errors, []);
  void h;
});

test('Track Mixer: tap = mute, Shift + tap = solo, hold + jog = volume (no mute), each one undo step', async () => {
  const { h, dev, p } = await open((h, p) => { p.tracks[1].volume = .5; });
  await dev.showScreen(E.Screen.MASTER);
  await dev.pressSlot(1); assert.equal(p().tracks[1].mute, true); assert.equal(dev.slot(1).bottom, 'Unmute');
  await dev.pressSlot(1); assert.equal(p().tracks[1].mute, false);
  await dev.pressSlot(4, { mods: E.Mods.SHIFT }); assert.equal(p().tracks[4].solo, true);
  // Hold + jog: press (held), turns for that slot, release: volume changed, no mute.
  await dev.pressSlot(1, { hold: true });
  await dev.turn(5, { slots: [1], gesture: 77 }); await dev.turn(5, { slots: [1], gesture: 77 });
  await dev.releaseSlot(1);
  assert.equal(p().tracks[1].volume, .6); assert.equal(p().tracks[1].mute, false);
  assert.equal(dev.slot(1).top, dbText(.6));
  assert.deepEqual(h.undoLabels(), ['Tracker: mute track', 'Tracker: unmute track', 'Tracker: solo track', 'Tracker: track volume']);
  // A focused strip turns with the jog too (focus by its button).
  await dev.turn(-10); assert.equal(p().tracks[1].volume, .5);
  // Delete resets to 0 dB-ish default (0.8).
  await dev.resetParam({ slots: [1] }); assert.equal(p().tracks[1].volume, .8);
  // Muted strips stay operable (no INACTIVE).
  p().tracks[2].mute = true; h.emit('status', {}); await h.settle();
  assert.ok(!(dev.slot(2).flags & E.SlotFlags.INACTIVE));
  await dev.pressSlot(2); assert.equal(p().tracks[2].mute, false);
  assert.deepEqual(dev.errors, []);
});

test('Track Mixer banks: missing strips are EMPTY, SLOT_METERS follows the bank', async () => {
  const { h, dev } = await open(h => addTracks(h, 13));
  await dev.showScreen(E.Screen.MASTER);
  assert.equal(dev.page.rightTitle, `Tracks 1-8 of 13: ${h.state.project.tracks[0].name}`);
  await dev.key(E.Key.RIGHT, { mods: E.Mods.SHIFT });
  assert.equal(dev.page.rightTitle, 'Tracks 9-13 of 13: T9');
  assert.deepEqual(dev.meters, [8, 9, 10, 11, 12, MS.NONE, MS.NONE, MS.NONE]);
  assert.equal(dev.slot(5).kind, E.SlotKind.EMPTY);
  assert.equal(dev.text2.split('\n')[0], 'T9');
  await dev.pressSlot(0); assert.equal(h.state.project.tracks[8].mute, true);
  await dev.key(E.Key.LEFT, { mods: E.Mods.SHIFT }); assert.equal(dev.page.rightTitle, `Tracks 1-8 of 13: ${h.state.project.tracks[0].name}`);
  assert.deepEqual(dev.meters.slice(0, 2), [0, 1]);
  assert.deepEqual(dev.errors, []);
});

/** Where the device's frame is and what the host shows for it. */
const where = dev => ({ title: dev.page.rightTitle, focus: dev.focus, focusSlot: dev.page.focusSlot });
const names = (h, at) => h.state.project.tracks[at].name;

test('Track Mixer, 18 tracks: Left / Right move the device\'s frame strip by strip, across banks both ways, clamped at the ends', async () => {
  const { h, dev } = await open(h => addTracks(h, 18));
  await dev.showScreen(E.Screen.MASTER);
  assert.deepEqual(where(dev), { title: `Tracks 1-8 of 18: ${names(h, 0)}`, focus: 0, focusSlot: 0 });
  const ids = new Set([dev.page.pageId]);
  for (let i = 1; i < 8; i++) {
    await dev.right();
    assert.equal(dev.focus, i, `Right ${i}: the device's frame on strip ${i}`); assert.equal(dev.page.focusSlot, i);
    assert.equal(dev.page.rightTitle.startsWith('Tracks 1-8 of 18: '), true); ids.add(dev.page.pageId);
  }
  assert.equal(ids.size, 8, 'a page id per strip');
  assert.equal(dev.page.rightTitle, `Tracks 1-8 of 18: ${names(h, 7)}`);
  // Past the last strip: the next bank, its first strip.
  await dev.right();
  assert.deepEqual(where(dev), { title: 'Tracks 9-16 of 18: T9', focus: 0, focusSlot: 0 });
  assert.deepEqual(dev.meters, [8, 9, 10, 11, 12, 13, 14, 15]); assert.equal(dev.text2.split('\n')[0], 'T9');
  // Before the first strip: the previous bank, its last strip.
  await dev.left();
  assert.deepEqual(where(dev), { title: `Tracks 1-8 of 18: ${names(h, 7)}`, focus: 7, focusSlot: 7 });
  assert.deepEqual(dev.meters, [0, 1, 2, 3, 4, 5, 6, 7]);
  // To the end: track 18 is strip 1 of bank 3; the EMPTY slots after it are skipped, Right then stays.
  for (let i = 0; i < 10; i++) await dev.right();
  assert.deepEqual(where(dev), { title: 'Tracks 17-18 of 18: T18', focus: 1, focusSlot: 1 });
  assert.equal(dev.slot(2).kind, E.SlotKind.EMPTY);
  let mark = dev.log.length;
  await dev.right(); await dev.right();
  assert.equal(dev.sent('PAGE', mark).length, 0, 'clamped: no new page'); assert.equal(dev.focus, 1);
  // Back over the boundary into bank 2, then to the very first track; Left there stays.
  await dev.left(); await dev.left();
  assert.deepEqual(where(dev), { title: 'Tracks 9-16 of 18: T16', focus: 7, focusSlot: 7 });
  for (let i = 0; i < 15; i++) await dev.left();
  assert.deepEqual(where(dev), { title: `Tracks 1-8 of 18: ${names(h, 0)}`, focus: 0, focusSlot: 0 });
  mark = dev.log.length;
  await dev.left();
  assert.equal(dev.sent('PAGE', mark).length, 0, 'clamped at the first track'); assert.equal(dev.focus, 0);
  // The firmware repeats PRESS while an arrow is held; a KEY HOLD (none arrives for the arrows) changes nothing.
  await dev.key(E.Key.RIGHT, { state: E.KeyState.HOLD }); assert.equal(dev.focus, 0);
  // The Master key away and back: the same strip.
  await dev.right(); await dev.right();
  await dev.showScreen(E.Screen.MASTER); await dev.showScreen(E.Screen.MASTER); await dev.showScreen(E.Screen.MASTER);
  assert.equal(dev.page.title, 'Track Mixer 2/3'); assert.equal(dev.focus, 2);
  assert.deepEqual(dev.errors, []);
});

test('Track Mixer: Shift + Left / Right jump a bank, keeping the strip (or the bank\'s last)', async () => {
  const { h, dev } = await open(h => addTracks(h, 18));
  await dev.showScreen(E.Screen.MASTER);
  for (let i = 0; i < 3; i++) await dev.right();
  const shiftKey = key => dev.key(key, { mods: E.Mods.SHIFT });
  await shiftKey(E.Key.RIGHT); assert.deepEqual(where(dev), { title: 'Tracks 9-16 of 18: T12', focus: 3, focusSlot: 3 });
  await shiftKey(E.Key.RIGHT); assert.deepEqual(where(dev), { title: 'Tracks 17-18 of 18: T18', focus: 1, focusSlot: 1 }, 'bank 3 has 2 strips');
  const mark = dev.log.length;
  await shiftKey(E.Key.RIGHT); assert.equal(dev.sent('PAGE', mark).length, 0, 'no bank after the last');
  await shiftKey(E.Key.LEFT); assert.deepEqual(where(dev), { title: 'Tracks 9-16 of 18: T10', focus: 1, focusSlot: 1 });
  await shiftKey(E.Key.LEFT); assert.deepEqual(where(dev), { title: `Tracks 1-8 of 18: ${names(h, 1)}`, focus: 1, focusSlot: 1 });
  await shiftKey(E.Key.LEFT); assert.equal(dev.focus, 1, 'no bank before the first');
  await dev.key(E.Key.SHIFT, { state: E.KeyState.RELEASE });
  assert.equal(dev.slot(0).bottom, 'Mute');
  assert.deepEqual(dev.errors, []);
});

test('Track Mixer: a strip\'s button focuses it; tap / hold + jog / Shift + tap keep working; Left moves on from there', async () => {
  const { h, dev, p } = await open(h => { addTracks(h, 18); h.state.project.tracks.forEach(t => { t.volume = .5; }); });
  await dev.showScreen(E.Screen.MASTER);
  // Tap strip 3: mute, the frame on 3 (the device focused it on the press, the host follows on the release).
  const before = dev.page.pageId;
  await dev.pressSlot(3, { hold: true });
  assert.equal(dev.focus, 3); assert.equal(dev.page.pageId, before, 'the id stays while the button is held');
  await dev.releaseSlot(3);
  assert.equal(p().tracks[3].mute, true); assert.equal(dev.slot(3).bottom, 'Unmute');
  assert.deepEqual(where(dev), { title: `Tracks 1-8 of 18: ${names(h, 3)}`, focus: 3, focusSlot: 3 });
  await dev.left(); assert.equal(dev.focus, 2); assert.equal(dev.page.rightTitle, `Tracks 1-8 of 18: ${names(h, 2)}`);
  // Hold strip 3 + jog: volume, no mute; the turns and the release are for the id the press was on.
  const held = dev.page.pageId;
  await dev.pressSlot(3, { hold: true });
  await dev.turn(5, { slots: [3], gesture: 40 }); await dev.turn(5, { slots: [3], gesture: 40 });
  assert.equal(dev.page.pageId, held);
  await dev.releaseSlot(3);
  assert.equal(p().tracks[3].volume, .6); assert.equal(p().tracks[3].mute, true, 'no mute toggle after hold + jog');
  assert.equal(dev.slot(3).top, dbText(.6));
  assert.deepEqual(where(dev), { title: `Tracks 1-8 of 18: ${names(h, 3)}`, focus: 3, focusSlot: 3 });
  // Shift held (KEY SHIFT; the press then carries Shift in its mods, as the firmware sends it) + tap strip 5: solo, the frame on 5.
  await dev.key(E.Key.SHIFT, { state: E.KeyState.PRESS, release: false });
  await dev.pressSlot(5, { mods: E.Mods.SHIFT });
  assert.equal(p().tracks[5].solo, true); assert.equal(p().tracks[5].mute, false);
  assert.equal(dev.focus, 5); assert.equal(dev.slot(5).bottom, 'Unsolo');
  await dev.key(E.Key.SHIFT, { state: E.KeyState.RELEASE });
  // A tap with Shift in its mods (no KEY SHIFT): solo too.
  await dev.pressSlot(6, { mods: E.Mods.SHIFT }); assert.equal(p().tracks[6].solo, true); assert.equal(dev.focus, 6);
  await dev.right(); await dev.right();
  assert.deepEqual(where(dev), { title: 'Tracks 9-16 of 18: T9', focus: 0, focusSlot: 0 });
  // Left while a strip is held starts from the held strip (where the device's frame is); its release is no tap.
  await dev.pressSlot(4, { hold: true });
  await dev.left();
  assert.equal(dev.focus, 3);
  await dev.releaseSlot(4);
  assert.equal(p().tracks[12].mute, false, 'no mute after the move');
  assert.deepEqual(h.undoLabels(), ['Tracker: mute track', 'Tracker: track volume', 'Tracker: solo track', 'Tracker: solo track']);
  assert.deepEqual(dev.errors, []);
});

test('Track Mixer: the jog without a held button turns the strip Left / Right focused', async () => {
  const { h, dev, p } = await open(h => { addTracks(h, 18); h.state.project.tracks.forEach(t => { t.volume = .5; }); });
  await dev.showScreen(E.Screen.MASTER);
  const volumes = () => plain(p().tracks.map(t => t.volume));
  await dev.right(); await dev.right();
  await dev.turn(5);
  assert.deepEqual(volumes().map((v, i) => v !== .5 ? i : -1).filter(i => i >= 0), [2]); assert.equal(p().tracks[2].volume, .55);
  for (let i = 0; i < 7; i++) await dev.right();
  assert.equal(dev.focus, 1); assert.equal(dev.page.rightTitle, 'Tracks 9-16 of 18: T10');
  await dev.turn(-10);
  assert.equal(p().tracks[9].volume, .4); assert.equal(dev.slot(1).top, dbText(.4));
  await dev.left(); await dev.left();
  await dev.turn(1, { shift: true });
  assert.equal(p().tracks[7].volume, .501, 'Shift: fine');
  assert.deepEqual(volumes().map((v, i) => v !== .5 ? i : -1).filter(i => i >= 0), [2, 7, 9]);
  // Delete resets the focused strip.
  await dev.resetParam(); assert.equal(p().tracks[7].volume, .8);
  assert.deepEqual(dev.errors, []);
});

test('Track Mixer: the focused strip follows when the bank shrinks; a long name is cut to the right label', async () => {
  const { h, dev, p } = await open(h => addTracks(h, 13));
  await dev.showScreen(E.Screen.MASTER);
  await dev.key(E.Key.RIGHT, { mods: E.Mods.SHIFT });
  for (let i = 0; i < 4; i++) await dev.right();
  assert.deepEqual(where(dev), { title: 'Tracks 9-13 of 13: T13', focus: 4, focusSlot: 4 });
  h.ST.mutate('remove tracks', q => { q.tracks.splice(10, 3); }); h.emit('status', {}); await h.settle();
  assert.deepEqual(where(dev), { title: 'Tracks 9-10 of 10: T10', focus: 1, focusSlot: 1 });
  h.ST.mutate('rename', q => { q.tracks[9].name = 'A very long track name'; }); h.emit('status', {}); await h.settle();
  assert.equal(dev.page.rightTitle, 'Tracks 9-10 of 10: A very lo..');
  assert.ok(dev.page.rightTitle.length <= 30);
  assert.equal(h.PT.pages.mixer.rightTitle('Tracks', 1, 8, 8, 1, 'Bass'), 'Tracks 1-8: Bass');
  assert.deepEqual(dev.errors, []);
  void p;
});

test('Track Mixer rename: Rec = rename mode ("Edit"), tap opens the keyboard, Save renames in one undo step', async () => {
  const { h, dev, p } = await open();
  await dev.showScreen(E.Screen.MASTER);
  await dev.key(E.Key.REC);
  assert.ok(dev.slots.every(slot => slot.bottom === 'Edit'));
  await dev.pressSlot(2);
  const input = dev.textInputs.at(-1);
  assert.equal(input.initial, p().tracks[2].name); assert.deepEqual(plain(input.buttons), [{ slot: 6, label: 'Cancel' }, { slot: 7, label: 'Save' }]);
  assert.equal(p().tracks[2].mute, false, 'no mute in rename mode');
  await dev.send('TEXT_RESULT', { id: input.id, slot: 7, text: 'Drums' });
  assert.equal(p().tracks[2].name, 'Drums'); assert.deepEqual(h.undoLabels(), ['Tracker: rename track']);
  assert.equal(dev.text2.split('\n')[2], 'Drums');
  await dev.pressSlot(3);
  await dev.send('TEXT_RESULT', { id: dev.textInputs.at(-1).id, slot: 6, text: 'Nope' });
  assert.notEqual(p().tracks[3].name, 'Nope');
  await dev.key(E.Key.REC); assert.equal(dev.slot(0).bottom, 'Mute');
  assert.deepEqual(dev.errors, []);
});

test('Global Mixer: delay and reverb returns, the buses with mute / solo / volume / rename, master L / R meters', async () => {
  const { h, dev, p } = await open((h, p) => {
    p.routing.buses.push({ id: 'b1', name: 'Drums bus', type: 'group', volume: 1, pan: 0, mute: false, solo: false },
      { id: 'b2', name: 'Verb', type: 'return', volume: .5, pan: 0, mute: true, solo: false });
    p.delay = { ...(p.delay || {}), mix: .3 }; p.reverb = { ...(p.reverb || {}), mix: .25 };
  });
  await dev.showScreen(E.Screen.MASTER); await dev.showScreen(E.Screen.MASTER);
  assert.equal(dev.page.title, 'Global Mixer 3/3'); assert.equal(dev.page.layout, E.Layout.MIXER);
  assert.deepEqual(dev.text2.split('\n'), ['Delay', 'Reverb', 'Drums bus', 'Verb', 'Master L', 'Master R']);
  assert.deepEqual(dev.meters, [MS.NONE, MS.NONE, MS.NONE, MS.NONE, MS.MASTER_LEFT, MS.MASTER_RIGHT, MS.NONE, MS.NONE]);
  assert.deepEqual(dev.labels().slice(0, 6), [`${dbText(.3)}|`, `${dbText(.25)}|`, '0.00 dB|Mute', `${dbText(.5)}|Unmute`, `${dbText(p().masterVolume)}|`, `${dbText(p().masterVolume)}|`]);
  await dev.pressSlot(2); assert.equal(p().routing.buses[0].mute, true);
  await dev.pressSlot(3, { mods: E.Mods.SHIFT }); assert.equal(p().routing.buses[1].solo, true);
  await dev.pressSlot(0); assert.equal(p().delay.mix, .3, 'a return has no mute');
  await dev.pressSlot(2, { hold: true }); await dev.turn(10, { slots: [2], gesture: 3 }); await dev.releaseSlot(2);
  assert.equal(p().routing.buses[0].volume, 1.1); assert.equal(p().routing.buses[0].mute, true);
  dev.focus = 1; await dev.turn(-5); assert.equal(p().reverb.mix, .2);
  const master = p().masterVolume; dev.focus = 4; await dev.turn(-10); assert.equal(p().masterVolume, Number((master - .1).toFixed(6)));
  await dev.key(E.Key.REC); assert.equal(dev.slot(2).bottom, 'Edit'); assert.equal(dev.slot(0).bottom, '');
  await dev.pressSlot(2); await dev.send('TEXT_RESULT', { id: dev.textInputs.at(-1).id, slot: 7, text: 'Beats' });
  assert.equal(p().routing.buses[0].name, 'Beats');
  assert.deepEqual(h.undoLabels(), ['Tracker: mute bus', 'Tracker: solo bus', 'Tracker: bus volume', 'Tracker: reverb return level', 'Tracker: master volume', 'Tracker: rename bus']);
  assert.deepEqual(dev.errors, []);
});

test('Global Mixer: Left / Right walk the returns, buses and master across banks; the jog turns the focused strip', async () => {
  const { h, dev, p } = await open((h, p) => {
    for (let i = 1; i <= 8; i++) p.routing.buses.push({ id: `b${i}`, name: `Bus ${i}`, type: 'group', volume: 1, pan: 0, mute: false, solo: false });
  });
  await dev.showScreen(E.Screen.MASTER); await dev.showScreen(E.Screen.MASTER);
  assert.equal(dev.page.title, 'Global Mixer 3/3');
  assert.deepEqual(where(dev), { title: 'Mix 1-8 of 12: Delay', focus: 0, focusSlot: 0 });
  await dev.right(); assert.deepEqual(where(dev), { title: 'Mix 1-8 of 12: Reverb', focus: 1, focusSlot: 1 });
  for (let i = 0; i < 7; i++) await dev.right();
  assert.deepEqual(where(dev), { title: 'Mix 9-12 of 12: Bus 7', focus: 0, focusSlot: 0 });
  assert.deepEqual(dev.text2.split('\n'), ['Bus 7', 'Bus 8', 'Master L', 'Master R']);
  await dev.turn(-10); assert.equal(p().routing.buses[6].volume, .9);
  for (let i = 0; i < 5; i++) await dev.right();
  assert.deepEqual(where(dev), { title: 'Mix 9-12 of 12: Master R', focus: 3, focusSlot: 3 });
  await dev.key(E.Key.LEFT, { mods: E.Mods.SHIFT });
  assert.deepEqual(where(dev), { title: 'Mix 1-8 of 12: Bus 2', focus: 3, focusSlot: 3 });
  await dev.key(E.Key.SHIFT, { state: E.KeyState.RELEASE });
  assert.equal(dev.focus, 3, 'the Shift relabel (same page id) keeps the frame');
  // A tap focuses and mutes; Left goes on from there; the Track Mixer keeps its own strip.
  await dev.pressSlot(6); assert.equal(p().routing.buses[4].mute, true); assert.equal(dev.focus, 6);
  await dev.left(); assert.deepEqual(where(dev), { title: 'Mix 1-8 of 12: Bus 4', focus: 5, focusSlot: 5 });
  await dev.showScreen(E.Screen.MASTER); await dev.showScreen(E.Screen.MASTER);
  assert.equal(dev.page.title, 'Track Mixer 2/3'); assert.equal(dev.focus, 0);
  await dev.showScreen(E.Screen.MASTER); assert.equal(dev.focus, 5);
  assert.deepEqual(dev.errors, []);
  void h;
});

test('Track Mixer frame = the app\'s track: Left / Right and a strip button select the track (no undo step, CURSOR_SET goes out); opening starts on the cursor track; the Global Mixer leaves it', async () => {
  const { h, dev } = await open(h => addTracks(h, 18));
  const p = () => h.state.project;
  p().tracks.forEach((track, i) => { track.instrument = i % p().instruments.length; });
  // Opening the Track Mixer: the frame on the cursor track (track 13 = bank 2, strip 4), the cursor not moved.
  h.state.track = 12; h.state.row = 9; h.state.instrument = 0;
  const pid = h.ST.pattern().id;
  await dev.send('CURSOR', { patternId: pid, track: 12, row: 9, column: E.Column.NOTE, flags: 0, selTrack0: 0xffff });
  await dev.showScreen(E.Screen.PATTERN); await dev.showScreen(E.Screen.MASTER); await dev.showScreen(E.Screen.MASTER);
  assert.equal(dev.page.title, 'Track Mixer 2/3');
  assert.deepEqual(where(dev), { title: 'Tracks 9-16 of 18: T13', focus: 4, focusSlot: 4 });
  assert.equal(h.state.track, 12); assert.equal(h.state.instrument, 0, 'opening moves nothing');
  // Right: track 14 becomes the cursor track with its instrument; CURSOR_SET keeps the row.
  const undo = h.state.undo.length;
  await dev.right();
  assert.equal(h.state.track, 13); assert.equal(h.state.instrument, p().tracks[13].instrument); assert.equal(h.state.row, 9);
  assert.deepEqual([dev.cursorSet?.track, dev.cursorSet?.row], [13, 9], 'CURSOR_SET while the device shows the mixer');
  // Back on Pattern the firmware drops that CURSOR_SET and reports its old cursor: not taken, the app's goes out again.
  await dev.showScreen(E.Screen.PATTERN);
  dev.cursorSet = null;
  await dev.send('CURSOR', { patternId: pid, track: 12, row: 9, column: E.Column.NOTE, flags: 0, selTrack0: 0xffff });
  assert.equal(h.state.track, 13, 'the device\'s old cursor does not undo the selection');
  h.advance(400); h.emit('status', {}); await h.settle();
  assert.deepEqual([dev.cursorSet?.track, dev.cursorSet?.row], [13, 9], 'CURSOR_SET again once the device takes it');
  await dev.send('CURSOR', { patternId: pid, track: 13, row: 9, column: E.Column.NOTE, flags: 0, selTrack0: 0xffff });
  dev.cursorSet = null; h.advance(400); h.emit('status', {}); await h.settle();
  assert.equal(dev.cursorSet, null, 'confirmed: no more');
  await dev.showScreen(E.Screen.MASTER);
  assert.equal(dev.page.title, 'Track Mixer 2/3'); assert.equal(dev.focus, 5);
  // A strip's button (tap = mute): the frame and the track follow on the release.
  await dev.pressSlot(1);
  assert.equal(h.state.track, 9); assert.deepEqual([dev.cursorSet.track, dev.cursorSet.row], [9, 9]);
  assert.deepEqual(h.undoLabels().slice(undo), ['Tracker: mute track'], 'selecting is no undo step');
  // Shift + Left: a bank back, the same strip.
  await dev.key(E.Key.LEFT, { mods: E.Mods.SHIFT }); assert.equal(h.state.track, 1);
  // Perform (the Plug-ins screen): the chain of that track.
  await dev.showScreen(E.Screen.PLUGIN);
  assert.equal(dev.page.rightTitle, `Track: ${p().tracks[1].name}`);
  await dev.showScreen(E.Screen.MASTER);
  assert.equal(dev.page.title, 'Track Mixer 2/3'); assert.equal(dev.focus, 1, 'back on the same strip');
  // The Global Mixer: its frame moves, the cursor track stays.
  await dev.showScreen(E.Screen.MASTER);
  assert.equal(dev.page.title, 'Global Mixer 3/3');
  await dev.right(); await dev.right();
  assert.equal(h.state.track, 1);
  // A track picked elsewhere (the Pattern screen): the Track Mixer opens on it again.
  h.state.track = 16;
  await dev.showScreen(E.Screen.PATTERN); await dev.showScreen(E.Screen.MASTER);           // Global Mixer (kept)
  await dev.showScreen(E.Screen.MASTER); await dev.showScreen(E.Screen.MASTER);           // Master 1/3, Track Mixer
  assert.deepEqual(where(dev), { title: 'Tracks 17-18 of 18: T17', focus: 0, focusSlot: 0 });
  // A rebuild (a Mac edit) does not pull the frame back to the cursor track.
  await dev.right(); h.state.track = 3; h.ST.mutate('bpm', q => { q.bpm = 99; }); h.emit('status', {}); await h.settle();
  assert.equal(dev.focus, 1); assert.equal(h.state.track, 3);
  assert.deepEqual(dev.errors, []);
});

test('A change on the Mac reaches the mixer as SLOT_UPDATE; the same page id keeps the device focus', async () => {
  const { h, dev, p } = await open();
  await dev.showScreen(E.Screen.MASTER);
  await dev.pressSlot(5, { hold: true }); await dev.releaseSlot(5); // tap: mute
  const mark = dev.log.length;
  h.ST.mutate('mute', q => { q.tracks[0].mute = true; }); h.emit('status', {}); await h.settle();
  assert.deepEqual(dev.sent('SLOT_UPDATE', mark).map(message => message.slot), [0]);
  assert.equal(dev.sent('PAGE', mark).length, 0); assert.equal(dev.sent('SLOT_METERS', mark).length, 0);
  assert.equal(dev.slot(0).bottom, 'Unmute'); assert.equal(p().tracks[5].mute, true);
});

(async () => {
  let failed = 0;
  for (const { name, run } of tests) {
    try { await run(); console.log(`PASS ${name}`); } catch (error) { failed++; console.error(`FAIL ${name}\n${error.stack}`); }
  }
  if (failed) { console.error(`${failed} of ${tests.length} failed`); process.exit(1); }
  console.log(`All ${tests.length} Polyend Master screen tests passed`);
})();
