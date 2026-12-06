'use strict';
// Polyend Tracker controller, the Config screen (ui/polyend-pages-config.js on ui/polyend-pages.js): the MENU layout
// with the groups list and the items list (values in `right`), the description text, Enter on a choice item (the
// options list, Apply / Cancel), Enter on a number item (a VALUE the jog turns, Apply / Cancel), app-state items,
// controller preferences and read-only info.
const assert = require('node:assert/strict');
const { session, plain, proto } = require('./polyend_fake_device');
const tests = [], test = (name, run) => tests.push({ name, run });
const E = proto.enums;

async function open(setup) {
  const h = session();
  if (setup) setup(h, h.state.project);
  const dev = await h.connect();
  await dev.showScreen(E.Screen.CONFIG);
  return { h, dev, p: () => h.state.project };
}
const items = list => list.items.map(item => `${item.text}=${item.right}`);
/** Select group g and item i as the device does (LIST_SELECT on each list). */
async function select(dev, g, i) { await dev.selectList(0, g); await dev.selectList(1, i); }

test('menu: groups over buttons 0-1, items with values over 2-5, description, Back / Enter, MENU layout', async () => {
  const { dev, p } = await open((h, p) => { Object.assign(p, { bpm: 126, swing: .1, linesPerBeat: 4, loopSong: true }); });
  assert.equal(dev.page.layout, E.Layout.MENU); assert.equal(dev.page.title, 'Config'); assert.equal(dev.page.rightTitle, p().name);
  assert.deepEqual(dev.lists[0].items.map(item => item.text), ['Project', 'Notes', 'Metronome', 'Controller', 'Info']);
  assert.equal(dev.lists[0].slotStart, 0); assert.equal(dev.lists[0].slotSpan, 2); assert.equal(dev.lists[0].title, 'Project');
  assert.equal(dev.lists[1].slotStart, 2); assert.equal(dev.lists[1].slotSpan, 4);
  assert.deepEqual(items(dev.lists[1]), ['Tempo=126.0 BPM', 'Swing=10', 'Lines per beat=4', 'Beats per bar=4', 'Beat unit=4', 'Song loop=On']);
  assert.ok(dev.lists[1].items.every(item => item.flags & E.ItemFlags.VALUE));
  assert.equal(dev.slot(0).kind, E.SlotKind.LIST); assert.equal(dev.slot(0).top, 'Project'); assert.equal(dev.slot(2).kind, E.SlotKind.LIST);
  assert.equal(dev.slot(2).top, 'Tempo', 'label 2 shows the selected item');
  assert.deepEqual(dev.labels().slice(6), ['Back|', 'Enter|']);
  assert.match(dev.text, /tempo/i);
  await dev.selectList(1, 1); assert.equal(dev.slot(2).top, 'Swing'); assert.match(dev.text, /second line/);
  await dev.selectList(0, 2);
  assert.deepEqual(items(dev.lists[1]), ['State=Off', 'Volume=40']); assert.equal(dev.lists[1].selected, 0, 'a new group starts at its first item');
  assert.equal(dev.lists[0].title, 'Metronome'); assert.equal(dev.slot(0).top, 'Metronome');
  // The jog on the focused items list moves it (LIST_SELECT); the page follows.
  await dev.pressSlot(2); await dev.turn(1); assert.equal(dev.slot(2).top, 'Volume');
  assert.deepEqual(dev.errors, []);
});

test('Enter on a choice item: the options list (current CHECKED), jog picks, Apply sets it in one undo step; Cancel leaves it', async () => {
  const { h, dev, p } = await open((h, p) => { p.linesPerBeat = 4; });
  await select(dev, 0, 2);
  await dev.pressSlot(7);
  assert.equal(dev.lists[1].title, 'Lines per beat');
  assert.deepEqual(dev.lists[1].items.map(item => item.text), ['1', '2', '3', '4', '6', '8', '12', '16']);
  assert.equal(dev.lists[1].selected, 3); assert.ok(dev.lists[1].items[3].flags & E.ItemFlags.CHECKED);
  assert.ok(dev.lists[1].flags & E.ListFlags.ACTIVE); assert.equal(dev.focus, 2, 'focus on the options');
  assert.deepEqual(dev.labels().slice(6), ['Cancel|', 'Apply|']);
  await dev.turn(2); assert.equal(dev.lists[1].selected, 5); assert.equal(p().linesPerBeat, 4, 'nothing until Apply');
  await dev.pressSlot(7);
  assert.equal(p().linesPerBeat, 8); assert.deepEqual(h.undoLabels(), ['Tracker: lines per beat']);
  assert.equal(dev.lists[1].items[2].right, '8'); assert.equal(dev.focus, 2, 'back on the items');
  await dev.pressSlot(7); await dev.selectList(1, 0); await dev.pressSlot(6);
  assert.equal(p().linesPerBeat, 8); assert.equal(h.undoLabels().length, 1);
  assert.equal(dev.lists[1].items[0].text, 'Tempo');
  // Song loop, time signature.
  await dev.selectList(1, 5); await dev.pressSlot(7); await dev.selectList(1, 0); await dev.pressSlot(7);
  assert.equal(p().loopSong, false);
  await dev.selectList(1, 3); await dev.pressSlot(7); await dev.selectList(1, 2); await dev.pressSlot(7);
  await dev.selectList(1, 4); await dev.pressSlot(7); await dev.selectList(1, 2); await dev.pressSlot(7);
  assert.deepEqual(plain(p().timeSignature), { numerator: 3, denominator: 8 });
  assert.deepEqual(dev.errors, []);
});

test('Enter on a number item: a VALUE over buttons 2-5 turned live (one step per gesture, Shift fine); Apply keeps, Cancel restores', async () => {
  const { h, dev, p } = await open((h, p) => { p.bpm = 120; p.swing = 0; p.metronomeVolume = .4; p.metronome = false; });
  await dev.pressSlot(7);
  assert.equal(dev.slot(2).kind, E.SlotKind.VALUE); assert.equal(dev.slot(2).span, 4); assert.ok(dev.slot(3).flags & E.SlotFlags.CONTINUED);
  assert.equal(dev.slot(2).top, 'Tempo'); assert.equal(dev.slot(2).bottom, '120.0 BPM'); assert.equal(dev.focus, 2);
  await dev.turn(6); await dev.turn(4); await dev.turn(5, { shift: true });
  assert.equal(p().bpm, 130.5); assert.equal(dev.slot(2).bottom, '130.5 BPM'); assert.deepEqual(h.undoLabels(), ['Tracker: tempo']);
  await dev.pressSlot(7); assert.equal(dev.lists[1].items[0].right, '130.5 BPM'); assert.equal(dev.slot(2).kind, E.SlotKind.LIST);
  await dev.pressSlot(7); await dev.turn(20, { gesture: 99 }); assert.equal(p().bpm, 151, 'whole steps snap to the grid');
  await dev.pressSlot(6); assert.equal(p().bpm, 130.5, 'Cancel puts the old value back');
  // Swing in percent, metronome volume.
  await dev.selectList(1, 1); await dev.pressSlot(7); await dev.turn(30); assert.equal(p().swing, .3); await dev.pressSlot(7);
  await select(dev, 2, 1); await dev.pressSlot(7); await dev.turn(-10); assert.equal(p().metronomeVolume, .3); await dev.pressSlot(7);
  await dev.selectList(1, 0); await dev.pressSlot(7); await dev.selectList(1, 1); await dev.pressSlot(7); assert.equal(p().metronome, true);
  assert.deepEqual(dev.errors, []);
});

test('Notes: scale, root, octave, chord, chord set, edit step, pad velocity change the app\'s keyboard settings (pad map follows)', async () => {
  const { h, dev } = await open();
  await dev.selectList(0, 1);
  const labels = dev.lists[1].items.map(item => item.text);
  assert.deepEqual(labels, ['Scale', 'Root note', 'Octave', 'Chord', 'Chord set', 'Edit step', 'Pad velocity']);
  assert.equal(dev.lists[1].items[0].right, 'Chromatic'); assert.equal(dev.lists[1].items[1].right, 'C');
  const pick = async (item, index) => { await dev.selectList(1, item); await dev.pressSlot(7); await dev.selectList(1, index); await dev.pressSlot(7); };
  const pads = dev.pads.rev;
  await pick(0, 2); assert.equal(h.state.scale, 'minor'); assert.equal(h.state.project.performance.scale, 'minor');
  assert.notEqual(dev.pads.rev, pads, 'PAD_MAP follows');
  await pick(1, 9); assert.equal(h.state.root, 9); assert.equal(dev.lists[1].items[1].right, 'A');
  // The pads have their own octave: the app's (computer keyboard) stays as it was.
  const appOctave = h.state.octave;
  await pick(2, 3); assert.equal(h.PT.prefs.padOctave, 3); assert.equal(h.PT.padOctave(), 3); assert.equal(dev.project.octave, 3); assert.equal(h.state.octave, appOctave);
  { const kept = h.PT.prefs.padOctave; delete h.PT.prefs.padOctave; assert.equal(h.PT.padOctave(), 2, 'the pads start at octave 2 until set'); h.PT.prefs.padOctave = kept; }
  await pick(3, 1); assert.equal(h.state.chord, 'major');
  await pick(4, 1); assert.equal(h.state.chordSet, h.ST.chordSets[0].id);
  await pick(5, 4); assert.equal(h.state.editStep, 4); assert.equal(dev.project.editStep, 4);
  await pick(6, 0); assert.equal(h.state.keyVelocity, 127);
  assert.deepEqual(dev.errors, []);
});

test('Controller and Info: follow device, audition edits, play from, follow playhead; versions and port read-only (Enter inactive), the Shift + Config note', async () => {
  const { h, dev } = await open();
  await dev.selectList(0, 3);
  assert.deepEqual(items(dev.lists[1]), ['Follow device=On', 'Audition edits=On', 'Play from=Cursor', 'Follow playhead=On', 'Instrument follows track=Off', 'Auto preview=On',
    'Rec arms SuperTracker=On']);
  await dev.pressSlot(7); await dev.selectList(1, 0); await dev.pressSlot(7);
  assert.equal(h.PT.prefs.followDevice, false);
  await dev.selectList(1, 1);
  assert.match(dev.text, /Play the step with its settings/);
  await dev.pressSlot(7); await dev.selectList(1, 0); await dev.pressSlot(7);
  assert.equal(h.PT.prefs.auditionEdits, false);
  assert.equal(dev.lists[1].items[1].right, 'Off');
  await dev.selectList(1, 2); await dev.pressSlot(7); await dev.selectList(1, 1); await dev.pressSlot(7);
  assert.equal(h.PT.prefs.playFrom, 'start'); assert.equal(dev.lists[1].items[2].right, 'Pattern start');
  await dev.selectList(1, 3); await dev.pressSlot(7); await dev.selectList(1, 0); await dev.pressSlot(7);
  assert.equal(h.state.follow, false);
  await dev.selectList(1, 4);
  assert.match(dev.text, /a track change selects its instrument/);
  await dev.pressSlot(7); await dev.selectList(1, 1); await dev.pressSlot(7);
  assert.equal(h.PT.prefs.instrumentFollowsTrack, true); assert.equal(dev.lists[1].items[4].right, 'On');
  // Rec arms SuperTracker (default On): Off keeps the Tracker's edit mode to itself (ui/polyend-core.js).
  await dev.selectList(1, 6);
  assert.match(dev.text, /arms the app's note/);
  await dev.pressSlot(7); await dev.selectList(1, 0); await dev.pressSlot(7);
  assert.equal(h.PT.prefs.recArmsApp, false); assert.equal(dev.lists[1].items[6].right, 'Off');
  await dev.selectList(0, 4);
  assert.deepEqual(items(dev.lists[1]), ['Firmware=0.1.0', 'Build=test', 'Protocol=1.0', `Port=${'/dev/cu.usbmodem-test'.slice(0, h.proto.limits.listItemRight)}`], 'the value is cut to limits.listItemRight');
  assert.ok(dev.lists[1].items[0].flags & E.ItemFlags.DIM);
  assert.ok(dev.slot(7).flags & E.SlotFlags.INACTIVE);
  assert.match(dev.text, /Shift \+ Config: device settings/);
  assert.equal(h.undoLabels().length, 0, 'preferences are no undo steps');
  assert.deepEqual(dev.errors, []);
});

test('Back moves the device focus to the groups list (a new page id with focusSlot 0); Mac changes update the values', async () => {
  const { h, dev } = await open();
  await dev.pressSlot(2); assert.equal(dev.focus, 2);
  const id = dev.page.pageId;
  await dev.pressSlot(6); assert.notEqual(dev.page.pageId, id); assert.equal(dev.focus, 0);
  const mark = dev.log.length;
  h.ST.mutate('bpm', p => { p.bpm = 99; }); h.emit('status', {}); await h.settle();
  assert.equal(dev.sent('PAGE', mark).length, 0); assert.equal(dev.lists[1].items[0].right, '99.0 BPM');
});

(async () => {
  let failed = 0, run = 0;
  for (const { name, run: fn } of tests) {
    run++;
    try { await fn(); console.log(`PASS ${name}`); } catch (error) { failed++; console.error(`FAIL ${name}\n${error.stack}`); }
  }
  if (failed) { console.error(`${failed} of ${run} failed`); process.exit(1); }
  console.log(`All ${run} Polyend Config screen tests passed`);
})();
