'use strict';
// Polyend Tracker controller, the Sample Loader screen (ui/polyend-pages-browser.js on ui/polyend-pages.js): the
// library as folders (roots / packs / files, NKS products / banks / presets, plug-ins, kits), labels following the
// selection, Add with and without the stock replace confirmation, Add next, Preview held, Preview Vol, the
// instrument list (select, Rename, Assign, Delete), and the effect insert the plug-in chain screen asks for.
const assert = require('node:assert/strict');
const { session, plain } = require('./polyend_fake_device');
const tests = [], test = (name, run) => tests.push({ name, run });

const ROOTS = [{ path: '/Lib/Drums', name: 'Drums', available: true }, { path: '/Lib/Loops', name: 'Loops', available: true }, { path: '/Volumes/Old', name: 'Old disk', available: false }];
const file = (root, pack, i) => ({ path: `${root}/${pack || 'loose'}/hit${i}.wav`, name: `hit${i}`, kind: 'sample', category: 'Kick', pack: pack || '' });
function library(h) {
  h.replies['library.roots'] = () => ROOTS;
  h.replies['library.search'] = payload => {
    const root = payload.filters?.roots?.[0], pack = payload.filters?.packs?.[0];
    if (root === '/Lib/Drums' && !pack) return { items: [file(root, '', 0)], total: 1, packs: [{ value: '808 Pack', name: '808 Pack', label: '808 Pack', count: 60 }, { value: 'Acoustic', name: 'Acoustic', label: 'Acoustic', count: 3 }] };
    if (root === '/Lib/Drums' && pack === '808 Pack') {
      const all = Array.from({ length: 60 }, (_, i) => file(root, pack, i));
      return { items: all.slice(payload.offset, payload.offset + payload.limit), total: all.length, packs: [] };
    }
    if (root === '/Lib/Loops') return { items: [file(root, '', 1), file(root, '', 2)], total: 2, packs: [] };
    return { items: [], total: 0, packs: [] };
  };
}
async function open(setup) {
  const h = session();
  library(h);
  h.calls.log = () => h.calls.map(call => call.command);
  if (setup) setup(h, h.state.project);
  const dev = await h.connect();
  const E = h.proto.enums;
  await dev.showScreen(E.Screen.SAMPLE_LOADER);
  await h.settle();
  return { h, dev, E };
}
const commands = (h, from = 0) => h.calls.slice(from).map(call => call.command);
const rows = dev => dev.lists[0].items.map(item => item.text);

test('layout: two lists over action buttons (OVER_SLOTS, no LIST slots), Preview Vol, Source; roots as folders', async () => {
  const { h, dev, E } = await open();
  assert.equal(dev.page.layout, E.Layout.BROWSER);
  assert.equal(dev.page.title, 'Sample Loader');
  assert.equal(dev.page.rightTitle, `1. ${h.state.project.instruments[0].name}`);
  assert.deepEqual(dev.labels(), ['Enter|', 'Add next|', 'Preview|', 'Rename|', 'Assign|', 'Delete|', 'Preview Vol|-9.12 dB', `Source|Samples`]);
  for (const i of [0, 1, 2, 3, 4, 5]) assert.equal(dev.slot(i).kind, E.SlotKind.ACTION, `slot ${i}`);
  assert.ok(!dev.slots.some(slot => slot.kind === E.SlotKind.LIST || slot.flags & E.SlotFlags.CONTINUED));
  assert.equal(dev.slot(6).kind, E.SlotKind.BAR); assert.equal(dev.slot(7).kind, E.SlotKind.OPTIONS);
  assert.deepEqual(plain(dev.slot(7).options), ['Samples', 'NKS', 'Plug-ins', 'Kits']);
  assert.ok(dev.slot(1).flags & E.SlotFlags.INACTIVE, 'Add next on a folder'); assert.ok(dev.slot(2).flags & E.SlotFlags.INACTIVE, 'no preview of a folder');
  const [library, instruments] = dev.lists;
  assert.deepEqual([library.slotStart, library.slotSpan, instruments.slotStart, instruments.slotSpan], [0, 3, 3, 3]);
  assert.ok(library.flags & E.ListFlags.OVER_SLOTS); assert.ok(instruments.flags & E.ListFlags.OVER_SLOTS);
  assert.equal(library.title, 'Samples'); assert.deepEqual(rows(dev), ['Drums', 'Loops', 'Old disk']);
  assert.ok(library.items[2].flags & E.ItemFlags.DIM, 'an offline root is drawn dim'); assert.equal(library.items[2].right, 'offline'); assert.ok(!(library.items[0].flags & E.ItemFlags.DIM));
  assert.ok(library.items[0].flags & E.ItemFlags.FOLDER);
  assert.equal(instruments.title, 'Instruments'); assert.equal(instruments.total, h.state.project.instruments.length);
  assert.equal(instruments.items[0].text, `1. ${h.state.project.instruments[0].name}`);
  assert.deepEqual(dev.errors, []);
});

test('Enter goes into a root (its packs), a pack (its files, paged), [..] goes up to the folder it came from; labels follow', async () => {
  const { h, dev, E } = await open();
  await dev.pressSlot(0); await h.settle();
  assert.equal(dev.lists[0].title, 'Samples / Drums');
  assert.deepEqual(rows(dev), ['[..]', '808 Pack', 'Acoustic']);
  await dev.selectList(0, 1); await dev.pressSlot(0); await h.settle();
  assert.equal(dev.lists[0].title, 'Samples / Drums / 808 Pack');
  assert.equal(dev.lists[0].total, 61);
  assert.deepEqual(rows(dev).slice(0, 3), ['[..]', 'hit0', 'hit1']);
  await dev.selectList(0, 3); await h.settle();
  assert.deepEqual(dev.labels().slice(0, 3), ['Add|', 'Add next|', 'Preview|']);
  assert.ok(!(dev.slot(1).flags & E.SlotFlags.INACTIVE)); assert.ok(!(dev.slot(2).flags & E.SlotFlags.INACTIVE));
  // The device asks for a later window: the second page is fetched and pushed.
  await dev.requestWindow(0, 40, 21); await h.settle();
  assert.equal(dev.lists[0].items[60].text, 'hit59');
  // Insert = Enter on "[..]".
  await dev.selectList(0, 0); await dev.key(E.Key.INSERT); await h.settle();
  assert.equal(dev.lists[0].title, 'Samples / Drums'); assert.equal(dev.lists[0].selected, 1, 'the pack it came from');
});

test('Add into the selected slot: the stock replace confirmation when the slot is in use; none for an empty slot', async () => {
  const loads = [];
  const { h, dev } = await open((h, p) => {
    h.ST.loadSample = async (path, index) => { loads.push([path, index]); return { path }; };
    p.instruments[1].samplePath = ''; p.instruments[1].type = 'sample';
  });
  await dev.selectList(0, 1); await dev.pressSlot(0); await h.settle();   // Loops
  await dev.selectList(0, 1); await h.settle();                           // hit1
  await dev.pressSlot(0);
  const shown = dev.dialogs.at(-1);
  assert.equal(shown.text, 'The instrument in this slot will be replaced.\nContinue?');
  assert.deepEqual(plain(shown.buttons), [{ slot: 6, label: 'Cancel' }, { slot: 7, label: 'Yes' }]);
  await dev.send('DIALOG_REPLY', { id: shown.id, slot: 6 });
  assert.deepEqual(loads, [], 'Cancel loads nothing');
  await dev.pressSlot(0); await dev.send('DIALOG_REPLY', { id: dev.dialogs.at(-1).id, slot: 7 });
  assert.deepEqual(loads, [['/Lib/Loops/loose/hit1.wav', 0]]);
  // An empty slot: no question.
  await dev.selectList(1, 1); assert.equal(h.state.instrument, 1, 'the instrument list selects the app instrument');
  const dialogs = dev.dialogs.length;
  await dev.pressSlot(0);
  assert.equal(dev.dialogs.length, dialogs);
  assert.deepEqual(loads.at(-1), ['/Lib/Loops/loose/hit1.wav', 1]);
});

test('Add next: the next free slot, or a new instrument without a track (loadSampleAsNew track: false) when none is free', async () => {
  const calls = [];
  const { h, dev } = await open((h, p) => {
    h.ST.loadSample = async (path, index, options) => { calls.push(['slot', path, index, plain(options)]); };
    h.ST.loadSampleAsNew = async (path, options) => { calls.push(['new', path, plain(options)]); };
  });
  await dev.selectList(0, 1); await dev.pressSlot(0); await h.settle(); await dev.selectList(0, 2); await h.settle();
  await dev.pressSlot(1);
  assert.deepEqual(calls.at(-1), ['new', '/Lib/Loops/loose/hit2.wav', { track: false }], 'the demo has no free slot');
  h.ST.mutate('add empty', p => { p.instruments.push({ ...h.ST.instrumentDefaults(p.instruments.length, 'Empty', 'sample'), samplePath: '' }); });
  await h.settle();
  await dev.pressSlot(1);
  assert.deepEqual(calls.at(-1), ['slot', '/Lib/Loops/loose/hit2.wav', h.state.project.instruments.length - 1, { bind: false }]);
  assert.equal(dev.dialogs.length, 0);
});

// The app's own loaders (ui/app-samples.js) behind the fake native: what a pick does to the project.
async function realLoads() {
  const t = await open(h => { h.replies['sample.load'] = payload => ({ path: payload.path, name: payload.path.split('/').pop().replace(/\.wav$/, '') }); });
  await t.dev.selectList(0, 1); await t.dev.pressSlot(0); await t.h.settle(); await t.dev.selectList(0, 2); await t.h.settle();   // Loops / hit2
  return t;
}
const bindings = p => p.tracks.map(track => track.instrument);

test('Add next (app loaders): a new sampler instrument, no track added or rebound, the cursor stays, one undo step', async () => {
  const { h, dev } = await realLoads();
  const p0 = h.state.project, tracks = p0.tracks.length, instruments = p0.instruments.length, bound = bindings(p0);
  h.state.track = 1; h.state.instrument = p0.tracks[1].instrument; await h.settle();
  const undo = h.state.undo.length;
  await dev.pressSlot(1); await h.settle();
  const p = h.state.project;
  assert.equal(p.tracks.length, tracks, 'no track added');
  assert.deepEqual(bindings(p), bound, 'no track rebound');
  assert.equal(p.instruments.length, instruments + 1);
  assert.equal(p.instruments[instruments].samplePath, '/Lib/Loops/loose/hit2.wav');
  assert.equal(h.state.instrument, instruments, 'the new instrument is current (pads and the Instr column use it)');
  assert.equal(h.state.track, 1, 'the cursor stays on its track');
  assert.equal(h.state.undo.length, undo + 1); assert.equal(h.undoLabels().at(-1), 'Tracker: add sample hit2');
  assert.equal(dev.dialogs.length, 0);
  // A free slot (an empty sampler no track plays) is filled the same way: no binding changes.
  h.ST.mutate('add empty', q => { q.instruments.push({ ...h.ST.instrumentDefaults(q.instruments.length, 'Empty', 'sample'), samplePath: '' }); });
  await h.settle();
  const free = h.state.project.instruments.length - 1, count = h.state.project.tracks.length;
  h.state.instrument = h.state.project.tracks[1].instrument;
  await dev.pressSlot(1); await h.settle();
  assert.equal(h.state.project.instruments[free].samplePath, '/Lib/Loops/loose/hit2.wav');
  assert.equal(h.state.project.tracks.length, count);
  assert.deepEqual(bindings(h.state.project), bound, 'the cursor track keeps its instrument');
  assert.equal(h.state.instrument, free); assert.equal(h.state.track, 1);
  assert.equal(h.undoLabels().at(-1), 'Tracker: load sample hit2');
});

test('Add (app loaders): into the selected slot; a slot no track plays leaves the cursor track and its instrument alone', async () => {
  const { h, dev } = await realLoads();
  h.ST.mutate('add empty', q => { q.instruments.push({ ...h.ST.instrumentDefaults(q.instruments.length, 'Empty', 'sample'), samplePath: '' }); });
  await h.settle();
  const p0 = h.state.project, slot = p0.instruments.length - 1, tracks = p0.tracks.length, bound = bindings(p0);
  h.state.track = 0; await dev.selectList(1, slot); await h.settle();
  assert.equal(h.state.instrument, slot); assert.equal(h.state.track, 0, 'no track plays the slot: the cursor stays');
  await dev.pressSlot(0); await h.settle();
  assert.equal(dev.dialogs.length, 0, 'an empty slot: no question');
  assert.equal(h.state.project.instruments[slot].samplePath, '/Lib/Loops/loose/hit2.wav');
  assert.equal(h.state.project.tracks.length, tracks);
  assert.deepEqual(bindings(h.state.project), bound, 'track 0 keeps its own instrument');
  assert.equal(h.state.instrument, slot); assert.equal(h.state.track, 0);
});

test('Preview: held = sample.preview at the Preview Vol, release stops; moving the selection stops it; Preview Vol is no edit', async () => {
  const { h, dev, E } = await open();
  await dev.selectList(0, 1); await dev.pressSlot(0); await h.settle();
  await dev.selectList(0, 1); await h.settle();
  const mark = h.calls.length;
  await dev.pressSlot(2, { hold: true });
  const preview = h.calls.slice(mark).find(call => call.command === 'sample.preview');
  assert.deepEqual(plain(preview.payload), { path: '/Lib/Loops/loose/hit1.wav', volume: .35 });
  assert.ok(dev.lists[0].items[1].flags & E.ItemFlags.PLAYING);
  await dev.releaseSlot(2);
  assert.ok(commands(h, mark).includes('sample.stopPreview'));
  await dev.pressSlot(2, { hold: true });
  const before = h.calls.length;
  await dev.selectList(0, 2);
  assert.ok(commands(h, before).includes('sample.stopPreview'), 'auto-stop when the selection moves');
  // Preview Vol: the device's preference, no undo step.
  dev.focus = 6; await dev.turn(-10);
  assert.equal(h.PT.prefs.previewVolume, .25); assert.equal(dev.slot(6).bottom, '-12.04 dB');
  assert.deepEqual(h.undoLabels(), []);
  await dev.pressSlot(2, { hold: true });
  assert.equal(h.calls.filter(call => call.command === 'sample.preview').at(-1).payload.volume, .25);
});

test('Rename (keyboard), Assign and Delete (stock confirmation) act on the instrument list selection', async () => {
  const removed = [];
  const { h, dev, E } = await open(h => { h.app.removeInstrument = () => { removed.push(h.state.instrument); h.ST.mutate('remove instrument', () => {}); }; });
  await dev.selectList(1, 2);
  assert.equal(h.state.instrument, 2); assert.equal(dev.page.rightTitle, `3. ${h.state.project.instruments[2].name}`);
  await dev.pressSlot(3);
  const keyboard = dev.textInputs.at(-1);
  assert.equal(keyboard.initial, h.state.project.instruments[2].name);
  assert.deepEqual(plain(keyboard.buttons), [{ slot: 6, label: 'Cancel' }, { slot: 7, label: 'Rename' }]);
  await dev.send('TEXT_RESULT', { id: keyboard.id, slot: 7, text: 'Big Kick' });
  assert.equal(h.state.project.instruments[2].name, 'Big Kick');
  assert.equal(dev.lists[1].items[2].text, '3. Big Kick');
  assert.deepEqual(h.undoLabels(), ['Tracker: rename instrument']);
  await dev.pressSlot(5);
  assert.equal(dev.dialogs.at(-1).text, 'The selected instrument will be deleted.\nContinue?');
  await dev.send('DIALOG_REPLY', { id: dev.dialogs.at(-1).id, slot: 7 });
  assert.deepEqual(removed, [2]);
  assert.equal(h.undoLabels().at(-1), 'Tracker: remove instrument');
  // Delete key while the instrument list was used last.
  await dev.selectList(1, 1); await dev.key(E.Key.DELETE);
  assert.match(dev.dialogs.at(-1).text, /instrument will be deleted/);
  // Assign: the cursor track plays the selection.
  await dev.selectList(1, 3); h.state.track = 0; h.state.project.tracks[0].instrument = 0; h.emit('status', {}); await h.settle();
  const performed = [];
  h.ST.perform = name => { performed.push([name, h.state.instrument]); };
  await dev.pressSlot(4);
  assert.deepEqual(performed, [['assignInstrument', 3]]);
});

test('Plug-ins: the installed instruments, one per plug-in; Add replaces the selected slot through STNKS.loadInstrument', async () => {
  const loads = [];
  const { h, dev, E } = await open((h, p) => {
    h.state.plugins = [{ id: 'au:pig', name: 'Pigments', manufacturer: 'Arturia', format: 'AU', type: 'instrument' },
      { id: 'vst3:pig', name: 'Pigments', manufacturer: 'Arturia', format: 'VST3', type: 'instrument' },
      { id: 'au:ana', name: 'Analog Lab V', manufacturer: 'Arturia', format: 'AU', type: 'instrument' },
      { id: 'au:verb', name: 'Valhalla', manufacturer: 'Valhalla', format: 'AU', type: 'effect' }];
    h.win.STNKS = { loadInstrument: async (command, target, options) => { loads.push([command, plain(target), plain(options), h.state.track]); return true; } };
    h.state.track = 0; p.tracks[0].instrument = 0; p.tracks[2].instrument = 2;
  });
  await dev.pressSlot(7); await dev.pressSlot(7); await dev.pressSlot(7); await h.settle();
  assert.equal(dev.slot(7).bottom, 'Plug-ins'); assert.deepEqual(h.undoLabels(), [], 'changing the source is no edit');
  assert.deepEqual(rows(dev), ['Analog Lab V', 'Pigments']); assert.equal(dev.lists[0].items[1].right, 'AU');
  assert.ok(dev.slot(2).flags & E.SlotFlags.INACTIVE, 'no audio preview of a plug-in');
  await dev.selectList(1, 2); await dev.selectList(0, 1); await dev.pressSlot(0);
  await dev.send('DIALOG_REPLY', { id: dev.dialogs.at(-1).id, slot: 7 });
  assert.deepEqual(loads.at(-1), ['plugin.load', { component: 'au:pig' }, { name: 'Pigments', stay: true, newInstrument: false, replaceInstrument: true }, 2],
    'the cursor goes to the track that plays the slot');
  await dev.pressSlot(1);
  assert.equal(loads.at(-1)[2].newInstrument, true);
});

test('NKS: products, banks, presets; Add through STNKS.load', async () => {
  const loads = [];
  const { h, dev } = await open(h => {
    h.replies['library.nks.browse'] = payload => payload.bank ? { items: [{ path: '/NKS/a.nksf', name: 'Warm Pad', bank: 'Factory', previewPath: '/NKS/a.ogg' }], total: 1 }
      : payload.product ? { items: [], total: 9, banks: [{ name: 'Factory', count: 9 }] } : { items: [], total: 0, products: [{ name: 'Analog Lab', count: 9 }] };
    h.win.STNKS = { load: async (path, options) => { loads.push([path, plain(options)]); return true; } };
  });
  await dev.pressSlot(7); await dev.pressSlot(7); await h.settle();
  assert.equal(dev.slot(7).bottom, 'NKS'); assert.deepEqual(rows(dev), ['Analog Lab']);
  await dev.pressSlot(0); await h.settle(); assert.deepEqual(rows(dev), ['[..]', 'Factory']);
  await dev.selectList(0, 1); await dev.pressSlot(0); await h.settle();
  assert.equal(dev.lists[0].title, 'NKS / Analog Lab / Factory'); assert.deepEqual(rows(dev), ['[..]', 'Warm Pad']);
  await dev.selectList(0, 1); await h.settle();
  const mark = h.calls.length;
  await dev.pressSlot(2, { hold: true });
  assert.equal(h.calls.slice(mark).find(call => call.command === 'sample.preview').payload.path, '/NKS/a.ogg');
  await dev.pressSlot(1);
  assert.deepEqual(loads, [['/NKS/a.nksf', { newInstrument: true, stay: true }]]);
});

test('Kits: expansions then kits; Add through STKitGroups.loadKit', async () => {
  const loads = [];
  const { h, dev } = await open(h => {
    h.replies['library.kits.browse'] = payload => payload.product ? { items: [{ path: '/Kits/k1.stkit', name: 'Kit One' }], total: 1 } : { items: [], total: 0, products: [{ name: 'Expansion A', count: 1 }] };
    h.win.STKitGroups = { loadKit: async (path, options) => { loads.push([path, plain(options)]); return true; } };
  });
  await dev.pressSlot(7, {}); await dev.pressSlot(7); await dev.turn(3); await h.settle();
  assert.equal(dev.slot(7).bottom, 'Kits');
  await dev.pressSlot(0); await h.settle(); await dev.selectList(0, 1); await h.settle();
  await dev.pressSlot(0);
  assert.deepEqual(loads, [['/Kits/k1.stkit', { stay: true }]]);
});

test('an effect insert asked for by the plug-in chain screen: effects only, Add loads it into that slot and returns to Plug-ins', async () => {
  const { h, dev, E } = await open((h, p) => {
    h.state.plugins = [{ id: 'au:verb', name: 'Valhalla', manufacturer: 'Valhalla', format: 'AU', type: 'effect' }, { id: 'au:pig', name: 'Pigments', format: 'AU', type: 'instrument' }];
    h.owner = `track:${p.tracks[0].routingID}`;
    h.replies['plugin.load'] = payload => ({ instanceID: 'fx-1', component: payload.component });
    h.replies['plugin.state'] = () => [...h.state.project.audioPlugins, { owner: h.owner, kind: 'effect', slot: 2, instanceID: 'fx-1', name: 'Valhalla', component: 'au:verb' }];
  });
  h.PT.pages.stateOf(E.Screen.SAMPLE_LOADER).request = { kind: 'effect', owner: h.owner, slot: 2 };
  h.PT.pages.invalidate(); await h.settle();
  assert.equal(dev.page.title, 'Sample Loader - Add effect');
  assert.deepEqual(rows(dev), ['Valhalla']); assert.equal(dev.slot(5).top, 'Cancel'); assert.equal(dev.slot(7).bottom, 'Effects');
  assert.equal(dev.lists.filter(Boolean).length, 1, 'no instrument list while picking an effect');
  const mark = h.calls.length;
  await dev.pressSlot(0); await h.settle();
  assert.deepEqual(plain(h.calls.slice(mark).find(call => call.command === 'plugin.load').payload), { owner: h.owner, kind: 'effect', slot: 2, component: 'au:verb' });
  assert.ok(h.state.project.audioPlugins.some(plugin => plugin.instanceID === 'fx-1'), JSON.stringify(dev.toasts.map(t => t.text)));
  assert.equal(h.undoLabels().at(-1), 'Tracker: load Valhalla');
  assert.equal(dev.screenSet?.screen, E.Screen.PLUGIN, JSON.stringify(dev.toasts.map(t => t.text)));
  // Until the device has left the screen it keeps the effect page (no flash of the ordinary loader, found on the
  // emulated firmware), with Add and Cancel inactive; the request goes when the device shows Plug-ins.
  assert.equal(dev.page.title, 'Sample Loader - Add effect');
  assert.ok(dev.slot(0).flags & E.SlotFlags.INACTIVE); assert.ok(dev.slot(5).flags & E.SlotFlags.INACTIVE);
  await dev.showScreen(E.Screen.PLUGIN); await h.settle();
  assert.equal(h.PT.pages.stateOf(E.Screen.SAMPLE_LOADER).request, undefined);
});

test('the effect insert cancelled: back to Plug-ins, the request dropped once the device shows it', async () => {
  const { h, dev, E } = await open((h, p) => {
    h.state.plugins = [{ id: 'au:verb', name: 'Valhalla', manufacturer: 'Valhalla', format: 'AU', type: 'effect' }];
    h.owner = `track:${p.tracks[0].routingID}`;
  });
  h.PT.pages.stateOf(E.Screen.SAMPLE_LOADER).request = { kind: 'effect', owner: h.owner, slot: 1 };
  h.PT.pages.invalidate(); await h.settle();
  await dev.pressSlot(5); await h.settle();
  assert.equal(dev.screenSet?.screen, E.Screen.PLUGIN);
  assert.equal(dev.page.title, 'Sample Loader - Add effect');
  await dev.showScreen(E.Screen.PLUGIN); await h.settle();
  assert.equal(h.PT.pages.stateOf(E.Screen.SAMPLE_LOADER).request, undefined);
  await dev.showScreen(E.Screen.SAMPLE_LOADER); await h.settle();
  assert.equal(dev.page.title, 'Sample Loader');
});

// ---- Focus, auto-preview, Left at the edge -------------------------------------------------------------------------
const { tick } = require('./polyend_fake_device');
const previews = (h, from = 0) => h.calls.slice(from).filter(call => call.command === 'sample.preview').map(call => plain(call.payload));
const stepPreviews = (h, from = 0) => h.calls.slice(from).filter(call => call.command === 'step.preview').map(call => plain(call.payload));
/** The loader in Samples / Loops with hit1 selected; notes the app plays recorded in h.notes. */
async function inLoops({ reportsFocus = false, auto = false, setup } = {}) {
  const env = await open((h, p) => {
    h.dev.reportsFocus = reportsFocus;
    h.PT.prefs.autoPreview = auto;
    h.notes = [];
    h.ST.noteOn = (...args) => { h.notes.push(['on', ...args]); };
    h.ST.noteOff = key => { h.notes.push(['off', key]); };
    if (setup) setup(h, p);
  });
  const { h, dev } = env;
  await dev.selectList(0, 1); await dev.pressSlot(0); await h.settle();   // Loops
  await dev.selectList(0, 1); await h.settle(400);                        // hit1, at rest
  return env;
}

test('fix A, firmware 0.1.1 (FOCUS): the frame on the instrument list, selection unchanged: Preview plays the instrument, not the file', async () => {
  const { h, dev, E } = await inLoops({ reportsFocus: true });
  assert.ok(dev.focusSent().length >= 1, 'the device reported its focus for the new page');
  await dev.focusList(1);   // Left/Right walked there: FOCUS only, no LIST_SELECT
  assert.deepEqual(plain(h.PT.pages.focus), { pageId: dev.page.pageId, slot: null, list: 1, source: 'device' });
  assert.equal(h.PT.pages.focusReported, true);
  const mark = h.calls.length;
  await dev.pressSlot(2, { hold: true });
  assert.deepEqual(previews(h, mark), [], 'no library preview');
  assert.deepEqual(plain(h.notes.at(-1)), ['on', 60, 'polyend-loader-preview', false, 0, 0, false, 100], 'instrument 1 (index 0) on the cursor track, Preview Vol default = velocity 100');
  assert.ok(dev.lists[1].items[0].flags & E.ItemFlags.PLAYING);
  await dev.releaseSlot(2);
  assert.deepEqual(plain(h.notes.at(-1)), ['off', 'polyend-loader-preview']);
  assert.ok(!(dev.lists[1].items[0].flags & E.ItemFlags.PLAYING));
  // The root note of a sampler; back on the library: the file again.
  h.state.instrument = 3; h.emit('status', {}); await h.settle();
  await dev.pressSlot(2, { hold: true }); await dev.releaseSlot(2);
  assert.equal(h.notes.at(-2)[1], 36, 'Kick plays its root note');
  await dev.focusList(0);
  const mark2 = h.calls.length;
  await dev.pressSlot(2, { hold: true });
  assert.deepEqual(previews(h, mark2), [{ path: '/Lib/Loops/loose/hit1.wav', volume: .35 }]);
  await dev.releaseSlot(2);
  // Preview Vol: instrument auditions follow it as velocity.
  dev.focus = 6; dev.listFocus = -1; await dev.turn(-10);
  await dev.focusList(1);
  await dev.pressSlot(2, { hold: true }); await dev.releaseSlot(2);
  assert.equal(h.notes.at(-2)[7], Math.round(100 * .25 / .35));
  assert.deepEqual(dev.errors, []);
});

test('fix A, firmware 0.1.0 (no FOCUS): the list moved last counts; a turned Preview Vol or a list move changes it, an ACTION press does not', async () => {
  const { h, dev } = await inLoops();
  await dev.focusList(1);   // 0.1.0: the host is not told
  assert.equal(h.PT.pages.focusReported, false);
  let mark = h.calls.length;
  await dev.pressSlot(2, { hold: true }); await dev.releaseSlot(2);
  assert.equal(previews(h, mark).length, 1, 'still the library (list 0 moved last)');
  await dev.selectList(1, 0);   // a move on the instrument list (the same instrument)
  assert.deepEqual(plain(h.PT.pages.focus), { pageId: dev.page.pageId, slot: null, list: 1, source: 'fallback' });
  mark = h.calls.length;
  await dev.pressSlot(2, { hold: true });
  assert.deepEqual(previews(h, mark), []); assert.equal(h.notes.at(-1)[0], 'on');
  await dev.releaseSlot(2);
  assert.equal(h.PT.pages.focus.list, 1, 'the Preview press (an ACTION) did not move the fallback');
  dev.focus = 6; dev.listFocus = -1; await dev.turn(1);
  assert.deepEqual(plain(h.PT.pages.focus), { pageId: dev.page.pageId, slot: 6, list: null, source: 'fallback' });
  mark = h.calls.length;
  await dev.pressSlot(2, { hold: true }); await dev.releaseSlot(2);
  assert.equal(previews(h, mark).length, 1, 'frame on Preview Vol: the library');
});

test('labels and Insert / Delete follow the focus; Preview is grey for an instrument that cannot sound here', async () => {
  const removed = [];
  const { h, dev, E } = await inLoops({ reportsFocus: true, setup: h => { h.app.removeInstrument = () => { removed.push(h.state.instrument); }; } });
  await dev.selectList(0, 0); await h.settle();   // [..]
  assert.equal(dev.slot(0).top, 'Enter');
  await dev.focusList(1);
  assert.equal(dev.slot(0).top, 'Add'); assert.ok(dev.slot(0).flags & E.SlotFlags.INACTIVE, 'no folder browsing from the instrument list');
  await dev.key(E.Key.INSERT); assert.equal(dev.lists[0].title, 'Samples / Loops', 'Insert did not enter [..]');
  await dev.key(E.Key.DELETE);
  assert.match(dev.dialogs.at(-1).text, /instrument will be deleted/);
  await dev.send('DIALOG_REPLY', { id: dev.dialogs.at(-1).id, slot: 7 });
  assert.deepEqual(removed, [0]);
  await dev.focusList(0);
  const dialogs = dev.dialogs.length;
  await dev.key(E.Key.DELETE); assert.equal(dev.dialogs.length, dialogs, 'Delete on the library list deletes nothing');
  assert.equal(dev.slot(0).top, 'Enter');
  // A plug-in instrument no track plays, and an empty slot: nothing to audition.
  h.ST.mutate('plugin', p => { p.instruments[5].type = 'plugin'; p.tracks[5].instrument = 0; p.instruments[6].samplePath = ''; p.instruments[6].mode = 'forward'; });
  await dev.selectList(1, 5); await h.settle();
  await dev.focusList(1);
  assert.ok(dev.slot(2).flags & E.SlotFlags.INACTIVE);
  await dev.selectList(1, 6); await h.settle();
  assert.ok(dev.slot(2).flags & E.SlotFlags.INACTIVE);
  // A plug-in sounds on the track that plays it.
  h.ST.mutate('assign', p => { p.tracks[4].instrument = 5; });
  await dev.selectList(1, 5); await h.settle();
  assert.ok(!(dev.slot(2).flags & E.SlotFlags.INACTIVE));
  await dev.pressSlot(2, { hold: true }); await dev.releaseSlot(2);
  assert.deepEqual(plain(h.notes.at(-2)).slice(4, 6), [5, 4], 'instrument 5 on track 4');
  assert.equal(h.state.instrument, 5, 'the list selection is the app instrument (the pads play it)');
});

test('auto-preview: one preview after the selection rests, none while scrolling fast, a new selection stops it, PLAYING follows', async () => {
  const { h, dev, E } = await inLoops({ auto: true });
  assert.deepEqual(previews(h).map(p => p.path), ['/Lib/Loops/loose/hit1.wav'], 'the rest on hit1 played it once');
  assert.ok(dev.lists[0].items[1].flags & E.ItemFlags.PLAYING);
  let mark = h.calls.length;
  const fast = { gapMs: 30 };   // a spinning jog wheel: rows 30 ms apart, less than the 80 ms a selection has to rest
  await dev.selectList(0, 2, fast); await dev.selectList(0, 1, fast); await dev.selectList(0, 2, fast);
  assert.deepEqual(previews(h, mark), [], 'nothing while scrolling');
  assert.ok(commands(h, mark).includes('sample.stopPreview'), 'the new selection stopped the old preview');
  assert.ok(!(dev.lists[0].items[1].flags & E.ItemFlags.PLAYING));
  await h.settle(200);
  assert.deepEqual(previews(h, mark), [{ path: '/Lib/Loops/loose/hit2.wav', volume: .35 }]);
  assert.ok(dev.lists[0].items[2].flags & E.ItemFlags.PLAYING);
  await h.settle(1000);
  assert.equal(previews(h, mark).length, 1, 'once');
  h.emit('sample.previewEnded', { path: '/Lib/Loops/loose/hit2.wav' }); await h.settle();
  assert.ok(!(dev.lists[0].items[2].flags & E.ItemFlags.PLAYING), 'previewEnded clears PLAYING');
  // A timer held up (hidden window): the next device message starts the overdue preview.
  await dev.selectList(0, 1, { gapMs: 30 });
  mark = h.calls.length;
  h.clock.now += 300;
  h.emit('polyend.frames', { session: h.sessionId, frames: [h.proto.hex('KEY', { pageId: dev.page.pageId, key: E.Key.SHIFT, state: E.KeyState.PRESS, mods: 0 })] });
  await tick();
  assert.deepEqual(previews(h, mark).map(p => p.path), ['/Lib/Loops/loose/hit1.wav']);
  // The instrument list: a short audition of the instrument (step.preview), PLAYING while it sounds.
  mark = h.calls.length;
  await dev.selectList(1, 2); await h.settle(200);
  assert.deepEqual(stepPreviews(h, mark), [{ track: h.state.track, instrument: 2, step: { note: 60, instrument: 2, velocity: 100 }, duration: .4 }]);
  assert.ok(commands(h, mark).includes('sample.stopPreview'), 'the file preview stopped');
  assert.ok(dev.lists[1].items[2].flags & E.ItemFlags.PLAYING);
  await h.settle(500);
  assert.ok(!(dev.lists[1].items[2].flags & E.ItemFlags.PLAYING));
  // Folders: nothing.
  mark = h.calls.length;
  await dev.selectList(0, 0); await h.settle(400);
  assert.deepEqual(previews(h, mark), []); assert.deepEqual(stepPreviews(h, mark), []);
});

test('auto-preview: holding Preview takes precedence; the setting (Config > Controller > Auto preview) turns it off', async () => {
  const { h, dev, E } = await inLoops({ auto: true });
  let mark = h.calls.length;
  await dev.selectList(0, 2, { gapMs: 30 });
  await dev.pressSlot(2, { hold: true });
  await h.settle(600);
  assert.deepEqual(previews(h, mark).map(p => p.path), ['/Lib/Loops/loose/hit2.wav'], 'the hold only');
  await dev.releaseSlot(2);
  const item = h.PT.pages.config.groups().find(group => group.name === 'Controller').items.find(entry => entry.key === 'autoPreview');
  assert.equal(item.label, 'Auto preview'); assert.equal(item.read(), true);
  item.write(false);
  assert.equal(h.PT.prefs.autoPreview, false);
  mark = h.calls.length;
  await dev.selectList(0, 1); await h.settle(600);
  await dev.selectList(1, 3); await h.settle(600);
  assert.deepEqual(previews(h, mark), []); assert.deepEqual(stepPreviews(h, mark), []);
  assert.ok(!(dev.slot(2).flags & E.SlotFlags.INACTIVE), 'holding still works');
});

test('auto-preview of NKS presets (their preview clip, else silent), kits (group preview) and plug-ins (nothing)', async () => {
  const { h, dev } = await open(h => {
    h.replies['library.nks.browse'] = payload => payload.product
      ? { items: [{ path: '/NKS/Pads/a.nksf', name: 'Warm Pad', previewPath: '/NKS/Pads/.previews/a.nksf.ogg' }, { path: '/NKS/Pads/b.nksf', name: 'Found' }, { path: '/NKS/Pads/c.nksf', name: 'Silent' }], total: 3 }
      : { items: [], total: 0, products: [{ name: 'Analog Lab', count: 3 }] };
    h.replies['library.nks'] = payload => payload.path === '/NKS/Pads/b.nksf' ? { name: 'Found', previewPath: '/NKS/Pads/b.ogg' } : { name: 'Silent' };
    h.replies['library.kits.browse'] = payload => payload.product ? { items: [{ path: '/Kits/k1.stkit', name: 'With preview' }, { path: '/Kits/k2.stkit', name: 'Without' }, { path: '/Kits/k3.stkit', name: 'Listed', previewPath: '/Kits/k3.stkit/Preview.wav' }], total: 3 }
      : { items: [], total: 0, products: [{ name: 'Expansion A', count: 3 }] };
    h.replies['kit.detail'] = payload => payload.path === '/Kits/k1.stkit' ? { name: 'With preview', previewPath: '/Kits/k1.stkit/Preview.wav' } : { name: 'Without' };
    h.state.plugins = [{ id: 'au:pig', name: 'Pigments', manufacturer: 'Arturia', format: 'AU', type: 'instrument' }, { id: 'au:ana', name: 'Analog Lab V', manufacturer: 'Arturia', format: 'AU', type: 'instrument' }];
  });
  const rest = async index => { const mark = h.calls.length; await dev.selectList(0, index); await h.settle(400); return previews(h, mark).map(p => p.path); };
  await dev.pressSlot(7); await dev.pressSlot(7); await h.settle();   // NKS
  await dev.pressSlot(0); await h.settle();                           // Analog Lab
  assert.deepEqual(await rest(1), ['/NKS/Pads/.previews/a.nksf.ogg']);
  assert.deepEqual(await rest(2), ['/NKS/Pads/b.ogg'], 'found through library.nks');
  assert.deepEqual(await rest(3), [], 'no clip: silent');
  assert.deepEqual(dev.toasts.filter(t => /preview/i.test(t.text)), [], 'no toast for auto-preview');
  await dev.pressSlot(7); await h.settle();                           // Plug-ins
  assert.deepEqual(await rest(1), []);
  assert.ok(!commands(h).includes('step.preview'));
  await dev.pressSlot(7); await h.settle();                           // Kits
  await dev.pressSlot(0); await h.settle();
  assert.deepEqual(await rest(1), ['/Kits/k1.stkit/Preview.wav']);
  assert.deepEqual(await rest(2), []);
  assert.deepEqual(await rest(3), ['/Kits/k3.stkit/Preview.wav']);
});

test('Left on the library list at the left edge (firmware 0.1.1 KEY LEFT): the first entry, then up a level; nothing at the root', async () => {
  const { h, dev, E } = await open(h => { h.dev.reportsFocus = true; h.PT.prefs.autoPreview = false; });
  await dev.pressSlot(0); await h.settle();                           // Drums
  await dev.selectList(0, 1); await dev.pressSlot(0); await h.settle();   // 808 Pack
  await dev.focusList(0);
  await dev.selectList(0, 5); await h.settle(400);
  assert.deepEqual(plain(dev.focusOrder()[0]), { list: 0 }, 'the library list is the leftmost target');
  await dev.left();
  assert.equal(dev.lists[0].selected, 0); assert.equal(dev.lists[0].title, 'Samples / Drums / 808 Pack');
  assert.equal(dev.slot(0).top, 'Enter');
  await dev.left();
  assert.equal(dev.lists[0].title, 'Samples / Drums'); assert.equal(dev.lists[0].selected, 1, 'up, on the folder it came from');
  await h.settle(400);
  await dev.left(); assert.equal(dev.lists[0].selected, 0);
  await dev.left(); assert.equal(dev.lists[0].title, 'Samples'); assert.equal(dev.lists[0].selected, 0);
  await dev.left(); assert.equal(dev.lists[0].title, 'Samples'); assert.equal(dev.lists[0].selected, 0, 'the root: nothing');
  // Left right after a local move: the device ignores the host's selection for 300 ms; the host sends it again.
  await dev.selectList(0, 2); await dev.left();
  assert.equal(dev.guardedSelections, 1); assert.equal(dev.lists[0].selected, 2);
  await h.settle(300);
  assert.equal(dev.lists[0].selected, 0, 'sent again after the guard');
  assert.deepEqual(dev.errors, []);
});

test('firmware 0.1.0: Left at the edge sends nothing (the selection stays)', async () => {
  const { h, dev } = await open(h => { h.PT.prefs.autoPreview = false; });
  await dev.pressSlot(0); await h.settle();
  await dev.focusList(0); await dev.selectList(0, 2); await h.settle(400);
  const mark = dev.log.length;
  await dev.left();
  assert.equal(dev.lists[0].selected, 2); assert.equal(dev.sent('LIST_INFO', mark).length, 0);
  assert.equal(dev.listFocus, 0);
});

// ---- Filters (Shift: Category / Type / Key for samples, Type / Sub-type / Character for NKS, Type / Sub-type for kits) --
/* A library with facets, answered as st-library's search does: values of one facet are alternatives, facets narrow each
   other, and a facet's counts leave its own filter out (disjunctive). Native Access: 3 expansions x 120 samples in
   sub-folders; Other: one pack of 10. */
const CATS = ['Kick', 'Snare', 'Synth', 'Bass', 'Hi-hat'];
const NATIVE = '/Lib/Native', OTHER = '/Lib/Other';
const FACET_ROOTS = [{ path: NATIVE, name: 'Native Access', available: true }, { path: OTHER, name: 'Other', available: true }];
function sampleSet() {
  const files = [];
  const add = (root, pack, i) => {
    const category = CATS[i % 5], sampleType = i % 2 ? 'loop' : 'oneshot', key = ['Synth', 'Bass'].includes(category) ? (i % 3 ? 'A minor' : 'C major') : null;
    const name = `${pack} ${category} ${String(i).padStart(3, '0')}`;
    files.push({ path: `${root}/${pack}/sub${i % 4}/${name}.wav`, name, kind: 'sample', category, pack, root, sampleType, key });
  };
  for (const pack of ['Alpha Exp', 'Beta Exp', 'Gamma Exp']) for (let i = 0; i < 120; i++) add(NATIVE, pack, i);
  for (let i = 0; i < 10; i++) add(OTHER, 'Delta', i);
  return files.sort((a, b) => a.name.localeCompare(b.name));
}
const FIELDS = { categories: f => f.category, roots: f => f.root, packs: f => f.pack, keys: f => f.key || 'unknown', sampleTypes: f => f.sampleType };
function facetLibrary(h) {
  const files = sampleSet();
  h.replies['library.roots'] = () => FACET_ROOTS;
  h.replies['library.search'] = payload => {
    const filters = payload.filters || {};
    const match = (file, except) => Object.entries(FIELDS).every(([field, of]) => field === except || !(filters[field] || []).length || filters[field].includes(of(file)));
    const hits = files.filter(file => match(file));
    const facets = {};
    for (const [field, of] of Object.entries(FIELDS)) {
      const counts = new Map();
      for (const file of files) if (match(file, field)) counts.set(of(file), (counts.get(of(file)) || 0) + 1);
      facets[field] = [...counts].sort((a, b) => String(a[0]).localeCompare(String(b[0]))).map(([value, count]) => ({ value, name: value, label: value === 'unknown' ? 'Unknown' : value, count }));
    }
    return { items: hits.slice(payload.offset, payload.offset + payload.limit), total: hits.length, categories: facets.categories, packs: facets.packs, facets };
  };
}
const searches = (h, from = 0) => h.calls.slice(from).filter(call => call.command === 'library.search').map(call => plain(call.payload));
const SHIFT_KEY = async (dev, E, down) => dev.key(E.Key.SHIFT, { state: down ? E.KeyState.PRESS : E.KeyState.RELEASE, release: false });
/** Shift + a soft button: KEY SHIFT press, SLOT_PRESS with Shift in mods, KEY SHIFT release. */
async function shiftPress(h, dev, E, slot) {
  await SHIFT_KEY(dev, E, true); await dev.pressSlot(slot, { mods: E.Mods.SHIFT }); await SHIFT_KEY(dev, E, false); await h.settle();
}
/** The loader on the facet library, inside Samples / Native Access (the expansions), or one of them. */
async function inNative({ pack, auto = false, setup } = {}) {
  const env = await open((h, p) => { facetLibrary(h); h.PT.prefs.autoPreview = auto; if (setup) setup(h, p); });
  const { h, dev } = env;
  await dev.pressSlot(0); await h.settle();                                 // Native Access
  if (pack) { await dev.selectList(0, 1 + ['Alpha Exp', 'Beta Exp', 'Gamma Exp'].indexOf(pack)); await dev.pressSlot(0); await h.settle(); }
  return env;
}

test('Shift relabels buttons 0-5 as the filter row and back; Shift tapped alone changes nothing', async () => {
  const { h, dev, E } = await inNative({ pack: 'Alpha Exp' });
  const normal = dev.labels(), pageId = dev.page.pageId, pages = dev.sent('PAGE').length, mark = h.calls.length;
  assert.deepEqual(normal.slice(0, 6), ['Enter|', 'Add next|', 'Preview|', 'Rename|', 'Assign|', 'Delete|']);
  await SHIFT_KEY(dev, E, true); await h.settle();
  assert.deepEqual(dev.labels(), ['Category|All', 'Type|All', 'Key|All', '|', '|', 'Clear|filters', normal[6], normal[7]]);
  assert.equal(dev.page.title, 'Sample Loader - Filters');
  assert.ok(dev.slot(5).flags & E.SlotFlags.INACTIVE, 'nothing to clear'); assert.ok(dev.slot(3).flags & E.SlotFlags.INACTIVE);
  for (const i of [0, 1, 2]) assert.ok(!(dev.slot(i).flags & E.SlotFlags.INACTIVE), `facet ${i}`);
  assert.equal(dev.page.pageId, pageId); assert.equal(dev.sent('PAGE').length, pages, 'relabelled with SLOT_UPDATE, no new PAGE');
  await SHIFT_KEY(dev, E, false); await h.settle();
  assert.deepEqual(dev.labels(), normal); assert.equal(dev.page.title, 'Sample Loader');
  assert.equal(dev.lists[0].items[0].right, 'Shift: filter', 'the hint beside "[..]"');
  assert.deepEqual(searches(h, mark), [], 'no search'); assert.deepEqual(plain(h.PT.pages.loader.filters('samples')), {});
  assert.equal(dev.lists[0].title, 'Samples / Native Access / Alpha Exp'); assert.equal(dev.lists[0].total, 121);
  assert.deepEqual(dev.errors, []);
});

test('Shift + Category: the values with counts in the left list, Select filters the expansion (all its sub-folders), Cancel keeps the position', async () => {
  const { h, dev, E } = await inNative({ pack: 'Alpha Exp' });
  await dev.selectList(0, 7); await h.settle();
  let mark = h.calls.length;
  await shiftPress(h, dev, E, 0);
  assert.equal(dev.page.title, 'Sample Loader - Category');
  assert.equal(dev.lists[0].title, '.. / Alpha Exp / Category');
  assert.ok(dev.lists[0].flags & E.ListFlags.ACTIVE, 'the value list takes the focus (new page id, ACTIVE)');
  assert.deepEqual(rows(dev), ['All', 'Bass', 'Hi-hat', 'Kick', 'Snare', 'Synth']);
  assert.deepEqual(dev.lists[0].items.map(item => item.right), ['120', '24', '24', '24', '24', '24']);
  assert.ok(dev.lists[0].items[0].flags & E.ItemFlags.CHECKED, 'All is the current value');
  assert.deepEqual(dev.labels().slice(0, 6), ['Select|', '|', '|', '|', '|', 'Cancel|']);
  assert.deepEqual(dev.lists[1].items.map(item => `${item.text}=${item.right}`), ['Category=All', 'Type=All', 'Key=All']);
  const facetQuery = searches(h, mark).at(-1);
  assert.deepEqual(facetQuery.filters, { roots: [NATIVE], packs: ['Alpha Exp'] }); assert.equal(facetQuery.limit, 1);
  // Cancel: back to the file list where it was, nothing filtered.
  await dev.selectList(0, 3); await dev.pressSlot(5); await h.settle();
  assert.equal(dev.lists[0].title, 'Samples / Native Access / Alpha Exp'); assert.equal(dev.lists[0].selected, 7, 'the file list kept its position');
  // Again, Kick: the expansion's kicks, flat, with the count in the title.
  await shiftPress(h, dev, E, 0);
  await dev.selectList(0, 3); mark = h.calls.length; await dev.pressSlot(0); await h.settle();
  assert.equal(dev.lists[0].title, '.. / Alpha Exp [Kick]');
  assert.equal(dev.lists[0].items[0].right, '24 found', 'the count beside "[..]"');
  assert.equal(dev.lists[0].total, 25);
  assert.deepEqual(rows(dev).slice(0, 3), ['[..]', 'Alpha Exp Kick 000', 'Alpha Exp Kick 005']);
  assert.deepEqual(searches(h, mark)[0].filters, { roots: [NATIVE], packs: ['Alpha Exp'], categories: ['Kick'] });
  assert.ok(rows(dev).slice(1).every(text => / Kick /.test(text)));
  await SHIFT_KEY(dev, E, true); await h.settle();
  assert.deepEqual(dev.labels().slice(0, 6), ['Category|Kick', 'Type|All', 'Key|All', '|', '|', 'Clear|filters']);
  assert.ok(!(dev.slot(5).flags & E.SlotFlags.INACTIVE));
  await SHIFT_KEY(dev, E, false);
  assert.deepEqual(h.undoLabels(), [], 'filtering is no edit');
  assert.deepEqual(dev.errors, []);
});

test('Category + Type combine (counts follow the other filter), Key greys out where the scope has none, Clear goes back', async () => {
  const { h, dev, E } = await inNative({ pack: 'Beta Exp' });
  await shiftPress(h, dev, E, 0); await dev.selectList(0, 3); await dev.pressSlot(0); await h.settle();   // Kick
  await shiftPress(h, dev, E, 1);
  assert.equal(dev.lists[0].title, '.. / Beta Exp / Type');
  assert.deepEqual(dev.lists[0].items.map(item => `${item.text} ${item.right}`), ['All 24', 'Loop 12', 'One-shot 12']);
  assert.deepEqual(searches(h).at(-1).filters, { roots: [NATIVE], packs: ['Beta Exp'], categories: ['Kick'] }, 'the Type values with the Category applied');
  const mark = h.calls.length;
  await dev.selectList(0, 1); await dev.key(E.Key.INSERT); await h.settle();   // Insert = Select
  assert.equal(dev.lists[0].title, '.. / Beta Exp [Kick, Loop]'); assert.equal(dev.lists[0].items[0].right, '12 found');
  assert.deepEqual(searches(h, mark)[0].filters, { roots: [NATIVE], packs: ['Beta Exp'], categories: ['Kick'], sampleTypes: ['loop'] });
  assert.deepEqual(rows(dev).slice(1, 3), ['Beta Exp Kick 005', 'Beta Exp Kick 015']);
  // Kicks have no key: Key is grey; Synth has keys.
  await SHIFT_KEY(dev, E, true); await h.settle();
  assert.ok(dev.slot(2).flags & E.SlotFlags.INACTIVE, 'no key among these kicks');
  await dev.pressSlot(0, { mods: E.Mods.SHIFT }); await SHIFT_KEY(dev, E, false); await h.settle();
  await dev.selectList(0, 5); await dev.pressSlot(0); await h.settle();   // Synth
  assert.equal(dev.lists[0].title, '.. / Beta Exp [Synth, Loop]');
  await shiftPress(h, dev, E, 2);
  assert.deepEqual(dev.lists[0].items.map(item => `${item.text} ${item.right}`), ['All 12', 'A minor 8', 'C major 4']);
  await dev.selectList(0, 1); await dev.pressSlot(0); await h.settle();
  assert.deepEqual(plain(h.PT.pages.loader.filters('samples')), { categories: 'Synth', sampleTypes: 'loop', keys: 'A minor' });
  // Clear (Shift + button 5).
  await shiftPress(h, dev, E, 5);
  assert.deepEqual(plain(h.PT.pages.loader.filters('samples')), {});
  assert.equal(dev.lists[0].title, 'Samples / Native Access / Beta Exp'); assert.equal(dev.lists[0].total, 121);
  assert.deepEqual(dev.errors, []);
});

test('the filter stays across sibling expansions: [..] lists the expansions with matches and their counts, "All: Kick" first', async () => {
  const { h, dev, E } = await inNative({ pack: 'Alpha Exp' });
  await shiftPress(h, dev, E, 0); await dev.selectList(0, 3); await dev.pressSlot(0); await h.settle();   // Kick
  await dev.selectList(0, 0); await dev.pressSlot(0); await h.settle();                                    // [..]
  assert.equal(dev.lists[0].title, '.. / Native Access [Kick]');
  assert.deepEqual(rows(dev), ['[..]', 'All: Kick', 'Alpha Exp', 'Beta Exp', 'Gamma Exp']);
  assert.deepEqual(dev.lists[0].items.map(item => item.right), ['', '72', '24', '24', '24'], 'no count beside "[..]" on a folder level');
  assert.equal(dev.lists[0].selected, 2, 'on the expansion it came from');
  assert.ok(dev.lists[0].items[1].flags & E.ItemFlags.FOLDER);
  await dev.selectList(0, 3); await dev.pressSlot(0); await h.settle();                                    // Beta Exp
  assert.equal(dev.lists[0].title, '.. / Beta Exp [Kick]');
  assert.ok(rows(dev).slice(1).every(text => /^Beta Exp Kick/.test(text)));
  // A Source change clears it.
  dev.focus = 7; await dev.pressSlot(7); await h.settle();
  assert.equal(dev.slot(7).bottom, 'NKS');
  await dev.turn(-1); await h.settle();
  assert.equal(dev.slot(7).bottom, 'Samples');
  assert.deepEqual(plain(h.PT.pages.loader.filters('samples')), {});
  assert.equal(dev.lists[0].title, 'Samples / Native Access / Beta Exp'); assert.equal(dev.lists[0].total, 121);
  assert.deepEqual(dev.errors, []);
});

test('a filter chosen on the expansion list: every match of the root, flat and paged; [..] back to the expansions, filter kept', async () => {
  const { h, dev, E } = await inNative();
  await dev.selectList(0, 2); await h.settle();
  await shiftPress(h, dev, E, 0);
  assert.equal(dev.lists[0].title, 'Native Access / Category');
  assert.deepEqual(searches(h).at(-1).filters, { roots: [NATIVE] });
  assert.equal(dev.lists[0].items[0].right, '360');
  let mark = h.calls.length;
  await dev.selectList(0, 3); await dev.pressSlot(0); await h.settle();   // Kick
  assert.equal(dev.lists[0].title, 'Native Access (all) [Kick]'); assert.equal(dev.lists[0].items[0].right, '72 found');
  assert.equal(dev.lists[0].total, 73); assert.equal(rows(dev)[0], '[..]');
  assert.deepEqual(searches(h, mark)[0].filters, { roots: [NATIVE], categories: ['Kick'] }, 'the whole root, no pack');
  assert.equal(dev.lists[0].items[1].right, 'Alpha Exp', 'the expansion in the right column');
  // The device scrolls on: the second page of 48 comes with the same filters.
  mark = h.calls.length;
  await dev.requestWindow(0, 48, 25); await h.settle();
  const page = searches(h, mark)[0];
  assert.deepEqual([page.offset, page.limit, page.filters], [48, 48, { roots: [NATIVE], categories: ['Kick'] }]);
  assert.equal(dev.lists[0].items[72].text, 'Gamma Exp Kick 115');
  // [..]: the expansion list, on "All: Kick", the filter kept.
  await dev.selectList(0, 0); await dev.pressSlot(0); await h.settle();
  await dev.requestWindow(0, 0); await h.settle();   // another title: the firmware asks for its window again (the fake device does not)
  assert.deepEqual(rows(dev).slice(0, 3), ['[..]', 'All: Kick', 'Alpha Exp']); assert.equal(dev.lists[0].selected, 1);
  // Clear there: the plain expansion list.
  await shiftPress(h, dev, E, 5);
  assert.deepEqual(rows(dev), ['[..]', 'Alpha Exp', 'Beta Exp', 'Gamma Exp']);
  assert.deepEqual(dev.errors, []);
});

test('a filter on the library folders: the folders with matches and their counts, and every match of the library', async () => {
  const { h, dev, E } = await open(h => { facetLibrary(h); h.PT.prefs.autoPreview = false; });
  await shiftPress(h, dev, E, 0);
  assert.equal(dev.lists[0].title, 'Samples / Category');
  assert.deepEqual(searches(h).at(-1).filters, {}, 'no scope: the whole library');
  assert.equal(dev.lists[0].items[0].right, '370');
  await dev.selectList(0, 3); await dev.pressSlot(0); await h.settle();   // Kick
  assert.equal(dev.lists[0].title, 'Samples (all) [Kick]');
  await dev.selectList(0, 0); await dev.pressSlot(0); await h.settle();
  assert.deepEqual(rows(dev), ['All: Kick', 'Native Access', 'Other']);
  assert.deepEqual(dev.lists[0].items.map(item => item.right), ['74', '72', '2']);
  await dev.selectList(0, 2); await dev.pressSlot(0); await h.settle();   // Other: its pack
  assert.deepEqual(rows(dev), ['[..]', 'All: Kick', 'Delta']);
  assert.deepEqual(dev.errors, []);
});

test('filtered rows preview, auto-preview and load as before (Add, Add next)', async () => {
  const loads = [];
  const { h, dev, E } = await inNative({ pack: 'Gamma Exp', auto: true, setup: h => {
    h.ST.loadSample = async (path, index) => { loads.push(['slot', path, index]); };
    h.ST.loadSampleAsNew = async path => { loads.push(['new', path]); };
  } });
  await shiftPress(h, dev, E, 0); await dev.selectList(0, 5); await dev.pressSlot(0); await h.settle();   // Synth
  let mark = h.calls.length;
  await dev.selectList(0, 2); await h.settle(400);
  const path = `${NATIVE}/Gamma Exp/sub3/Gamma Exp Synth 007.wav`;
  assert.deepEqual(previews(h, mark), [{ path, volume: .35 }], 'auto-preview of the filtered row');
  assert.ok(dev.lists[0].items[2].flags & E.ItemFlags.PLAYING);
  mark = h.calls.length;
  await dev.pressSlot(2, { hold: true }); await dev.releaseSlot(2);
  assert.deepEqual(previews(h, mark), [{ path, volume: .35 }]);
  await dev.pressSlot(1);
  assert.deepEqual(loads.at(-1), ['new', path]);
  await dev.pressSlot(0); await dev.send('DIALOG_REPLY', { id: dev.dialogs.at(-1).id, slot: 7 });
  assert.deepEqual(loads.at(-1), ['slot', path, 0]);
  // Preview held while Shift goes down: the release on the relabelled button still stops it.
  await dev.pressSlot(2, { hold: true }); await SHIFT_KEY(dev, E, true); await h.settle();
  mark = h.calls.length;
  await dev.releaseSlot(2); await SHIFT_KEY(dev, E, false);
  assert.ok(commands(h, mark).includes('sample.stopPreview'));
});

test('the picker: Left at the edge cancels; a Shift press reported only in the mods opens it too; Plug-ins have no filters', async () => {
  const { h, dev, E } = await inNative({ pack: 'Alpha Exp', setup: h => {
    h.dev.reportsFocus = true;
    h.state.plugins = [{ id: 'au:pig', name: 'Pigments', manufacturer: 'Arturia', format: 'AU', type: 'instrument' }];
  } });
  await dev.selectList(0, 3); await h.settle();
  await dev.pressSlot(1, { mods: E.Mods.SHIFT }); await h.settle();   // no KEY SHIFT seen: Shift + 1 = Type all the same
  assert.equal(dev.page.title, 'Sample Loader - Type');
  await dev.focusList(0); await dev.selectList(0, 1); await dev.left(); await h.settle();
  assert.equal(dev.page.title, 'Sample Loader'); assert.deepEqual(plain(h.PT.pages.loader.filters('samples')), {});
  // Plug-ins: no filter row.
  dev.focus = 7; dev.listFocus = -1; await dev.pressSlot(7); await dev.pressSlot(7); await h.settle();
  assert.equal(dev.slot(7).bottom, 'Plug-ins'); assert.equal(dev.page.title, 'Sample Loader');
  const labels = dev.labels();
  await SHIFT_KEY(dev, E, true); await h.settle();
  assert.deepEqual(dev.labels(), labels);
  await SHIFT_KEY(dev, E, false);
  assert.deepEqual(dev.errors, []);
});

/* NKS: library.nks.browse as the NKS catalogue answers it (types and characters filter the products and banks; type
   counts leave the type filter out, sub-types those of the chosen types). */
const SEP = '\u001f';
const PRESETS = [
  ['Massive', 'Factory', ['Bass'], [`Bass${SEP}Sub`], ['Dark']], ['Massive', 'Factory', ['Bass'], [`Bass${SEP}Reese`], ['Bright']],
  ['Massive', 'Expansion', ['Synth Lead'], [`Synth Lead${SEP}Classic`], ['Bright']], ['Monark', 'Factory', ['Bass'], [`Bass${SEP}Sub`], ['Analog']],
  ['Monark', 'Factory', ['Synth Pad'], [`Synth Pad${SEP}Warm`], ['Analog']]
].map(([product, bank, types, subtypes, characters], i) => ({ path: `/NKS/${product}/${i}.nksf`, name: `${product} ${i}`, product, bank, types, subtypes, characters }));
function nksBrowse(payload) {
  const has = (list, values) => !(values || []).length || list.some(value => values.includes(value));
  const p = e => !payload.product || e.product === payload.product, b = e => !payload.bank || e.bank === payload.bank;
  const t = e => has(e.types, payload.types), s = e => has(e.subtypes, payload.subtypes), c = e => (payload.characters || []).every(v => e.characters.includes(v));
  const count = (list, of) => { const m = new Map(); for (const e of list) for (const v of of(e)) m.set(v, (m.get(v) || 0) + 1); return [...m].map(([name, n]) => ({ name, count: n })); };
  const hits = PRESETS.filter(e => p(e) && b(e) && t(e) && s(e) && c(e));
  return { items: hits.slice(payload.offset, payload.offset + payload.limit), total: hits.length,
    products: count(PRESETS.filter(e => t(e) && s(e) && c(e)), e => [e.product]),
    banks: payload.product ? count(PRESETS.filter(e => p(e) && t(e) && s(e) && c(e)), e => [e.bank]) : [],
    types: count(PRESETS.filter(e => p(e) && b(e) && c(e)), e => e.types),
    subtypes: count(PRESETS.filter(e => p(e) && b(e) && t(e) && c(e)), e => e.subtypes.filter(v => !(payload.types || []).length || payload.types.some(k => v.startsWith(k + SEP))))
      .map(item => ({ ...item, type: item.name.split(SEP)[0], label: item.name.split(SEP)[1] })),
    characters: count(PRESETS.filter(e => p(e) && b(e) && t(e) && s(e)), e => e.characters) };
}

test('NKS: Shift shows Type / Sub-type / Character; a Type narrows the products and opens every matching preset; a Sub-type brings its type', async () => {
  const { h, dev, E } = await open(h => { h.replies['library.nks.browse'] = nksBrowse; h.PT.prefs.autoPreview = false; });
  await dev.pressSlot(7); await dev.pressSlot(7); await h.settle();
  assert.equal(dev.slot(7).bottom, 'NKS'); assert.deepEqual(rows(dev), ['Massive', 'Monark']);
  await SHIFT_KEY(dev, E, true); await h.settle();
  assert.deepEqual(dev.labels().slice(0, 6), ['Type|All', 'Sub-type|All', 'Character|All', '|', '|', 'Clear|filters']);
  await dev.pressSlot(0, { mods: E.Mods.SHIFT }); await SHIFT_KEY(dev, E, false); await h.settle();
  assert.equal(dev.lists[0].title, 'NKS / Type');
  assert.deepEqual(dev.lists[0].items.map(item => `${item.text} ${item.right}`), ['All 5', 'Bass 3', 'Synth Lead 1', 'Synth Pad 1']);
  let mark = h.calls.length;
  await dev.selectList(0, 1); await dev.pressSlot(0); await h.settle();   // Bass
  const browse = h.calls.slice(mark).filter(call => call.command === 'library.nks.browse').map(call => plain(call.payload));
  assert.deepEqual(browse[0].types, ['Bass']); assert.equal(browse[0].product, undefined);
  assert.equal(dev.lists[0].title, 'NKS (all) [Bass]');
  assert.deepEqual(rows(dev), ['[..]', 'Massive 0', 'Massive 1', 'Monark 3']);
  assert.deepEqual(dev.lists[0].items.slice(1).map(item => item.right), ['Massive', 'Massive', 'Monark'], 'the product in the right column');
  await dev.selectList(0, 0); await dev.pressSlot(0); await h.settle();
  assert.deepEqual(rows(dev), ['All: Bass', 'Massive', 'Monark']); assert.deepEqual(dev.lists[0].items.map(item => item.right), ['3', '2', '1']);
  // Into Massive, then the sub-types of Bass.
  await dev.selectList(0, 1); await dev.pressSlot(0); await h.settle();
  assert.deepEqual(rows(dev), ['[..]', 'All: Bass', 'Factory']);
  await shiftPress(h, dev, E, 1);
  assert.deepEqual(dev.lists[0].items.map(item => `${item.text} ${item.right}`), ['All 2', 'Reese 1', 'Sub 1']);
  await dev.selectList(0, 2); await dev.pressSlot(0); await h.settle();
  assert.deepEqual(plain(h.PT.pages.loader.filters('nks')), { types: 'Bass', subtypes: `Bass${SEP}Sub` });
  assert.equal(dev.lists[0].title, 'Massive (all) [Bass, Sub]');
  // A new Type drops the sub-type.
  await shiftPress(h, dev, E, 0); await dev.selectList(0, 0); await dev.pressSlot(0); await h.settle();   // All types
  assert.deepEqual(plain(h.PT.pages.loader.filters('nks')), {});
  assert.deepEqual(rows(dev).sort(), ['Expansion', 'Factory', '[..]'], 'no filter left: the All view goes, the banks are back');
  assert.deepEqual(dev.errors, []);
});

test('Kits: Shift shows Type / Sub-type; a Type filters the expansions and lists every matching kit', async () => {
  const { h, dev, E } = await open(h => {
    const kits = [['Exp A', 'Drums'], ['Exp A', 'Instruments'], ['Exp B', 'Drums']].map(([product, type], i) => ({ path: `/Kits/k${i}.stkit`, name: `Kit ${i}`, product, types: [type] }));
    h.replies['library.kits.browse'] = payload => {
      const t = k => !(payload.types || []).length || k.types.some(v => payload.types.includes(v));
      const hits = kits.filter(k => (!payload.product || k.product === payload.product) && t(k));
      const count = (list, of) => { const m = new Map(); for (const k of list) for (const v of of(k)) m.set(v, (m.get(v) || 0) + 1); return [...m].map(([name, n]) => ({ name, count: n })); };
      return { items: hits.slice(payload.offset, payload.offset + payload.limit), total: hits.length, products: count(kits.filter(t), k => [k.product]),
        types: count(kits.filter(k => !payload.product || k.product === payload.product), k => k.types), subtypes: [] };
    };
    h.PT.prefs.autoPreview = false;
  });
  await dev.pressSlot(7); await dev.turn(3); await h.settle();
  assert.equal(dev.slot(7).bottom, 'Kits');
  await SHIFT_KEY(dev, E, true); await h.settle();
  assert.deepEqual(dev.labels().slice(0, 3), ['Type|All', 'Sub-type|All', '|']);
  assert.ok(dev.slot(1).flags & E.SlotFlags.INACTIVE, 'no sub-types in these kits');
  await dev.pressSlot(0, { mods: E.Mods.SHIFT }); await SHIFT_KEY(dev, E, false); await h.settle();
  assert.deepEqual(dev.lists[0].items.map(item => `${item.text} ${item.right}`), ['All 3', 'Drums 2', 'Instruments 1']);
  await dev.selectList(0, 1); await dev.pressSlot(0); await h.settle();
  assert.equal(dev.lists[0].title, 'Kits (all) [Drums]');
  assert.deepEqual(rows(dev), ['[..]', 'Kit 0', 'Kit 2']);
  assert.deepEqual(plain(h.calls.filter(call => call.command === 'library.kits.browse').at(-1).payload.types), ['Drums']);
  assert.deepEqual(dev.errors, []);
});

// ---- AI list (STAgent showSamples -> ST.state.sampleList) ------------------------------------------------------
const aiList = (id = 1, title = 'Guitar loops') => ({ id, title, items: [
  { path: '/Lib/Loops/loose/gtr3.wav', note: 'F minor · 146', row: { name: 'Gtr Loop 03', pack: 'Strings', kind: 'sample' } },
  { path: '/Elsewhere/riff.wav', note: '+1 st · 140', tune: 1, row: { name: 'riff', pack: 'Elsewhere', kind: 'sample' } },
  { path: '/Volumes/Old/gone.wav', note: '', row: { name: 'gone', pack: 'Old Pack', kind: 'sample', available: false } }] });

test('AI list: "AI: <title>" first on the Samples level, a flat file level of exactly its items, notes on the right; none without a list', async () => {
  const { h, dev, E } = await open(h => { h.state.sampleList = aiList(); });
  assert.deepEqual(rows(dev), ['AI: Guitar loops', 'Drums', 'Loops', 'Old disk']);
  assert.equal(dev.lists[0].items[0].right, '3'); assert.ok(dev.lists[0].items[0].flags & E.ItemFlags.FOLDER);
  const searches = h.calls.filter(call => call.command === 'library.search').length;
  await dev.pressSlot(0); await h.settle();
  assert.equal(dev.lists[0].title, 'Samples / AI: Guitar loops');
  assert.deepEqual(rows(dev), ['[..]', 'Gtr Loop 03', 'riff', 'gone']);
  assert.deepEqual(dev.lists[0].items.map(item => item.right), ['', 'F minor . 146', '+1 st . 140', 'Old Pack'], 'notes (in the device\'s ASCII), else the pack; "[..]" has no filter hint');
  assert.ok(dev.lists[0].items[3].flags & E.ItemFlags.DIM, 'an offline file is dim');
  assert.equal(h.calls.filter(call => call.command === 'library.search').length, searches, 'the list needs no search');
  // A file: Add / Add next / Preview active, auto-preview plays it.
  await dev.selectList(0, 2); await h.settle(200);
  assert.deepEqual(dev.labels().slice(0, 3), ['Add|', 'Add next|', 'Preview|']);
  assert.ok(!(dev.slot(2).flags & E.SlotFlags.INACTIVE));
  assert.equal(h.calls.filter(call => call.command === 'sample.preview').at(-1)?.payload.path, '/Elsewhere/riff.wav');
  // Shift shows no facets there.
  await dev.key(E.Key.SHIFT, E.KeyState.PRESS); await h.settle();
  assert.equal(dev.page.title, 'Sample Loader', 'no filter row inside the list');
  await dev.key(E.Key.SHIFT, E.KeyState.RELEASE); await h.settle();
  // Up: back on the entry.
  await dev.selectList(0, 0); await dev.pressSlot(0); await h.settle();
  assert.equal(dev.lists[0].title, 'Samples'); assert.equal(dev.lists[0].selected, 0);
  assert.deepEqual(dev.errors, []);
  const plainLoader = await open();
  assert.deepEqual(rows(plainLoader.dev), ['Drums', 'Loops', 'Old disk'], 'no list: the screen is unchanged');
});

test('AI list: Add and Add next load with the item\'s tune in the same undo step; items without one leave tune alone', async () => {
  const { h, dev } = await open(h => {
    h.state.sampleList = aiList();
    h.replies['sample.load'] = payload => ({ path: payload.path, name: payload.path.split('/').pop().replace(/\.wav$/, '') });
  });
  await dev.pressSlot(0); await h.settle(); await dev.selectList(0, 2); await h.settle();   // riff, tune +1
  const instruments = h.state.project.instruments.length, undo = h.state.undo.length;
  await dev.pressSlot(1); await h.settle();
  const added = h.state.project.instruments[instruments];
  assert.equal(added.samplePath, '/Elsewhere/riff.wav'); assert.equal(added.tune, 1);
  assert.equal(h.state.undo.length, undo + 1, 'one undo step'); assert.equal(h.undoLabels().at(-1), 'Tracker: add sample riff');
  // Add into the selected slot (after the replace question).
  h.state.instrument = 0; h.ST.mutate('tune', p => { p.instruments[0].tune = -3; }); await h.settle();
  const before = h.state.undo.length;
  await dev.pressSlot(0); await dev.send('DIALOG_REPLY', { id: dev.dialogs.at(-1).id, slot: 7 }); await h.settle();
  assert.equal(h.state.project.instruments[0].samplePath, '/Elsewhere/riff.wav'); assert.equal(h.state.project.instruments[0].tune, 1);
  assert.equal(h.state.undo.length, before + 1);
  await dev.selectList(0, 1); await h.settle(); h.ST.mutate('tune', p => { p.instruments[0].tune = -3; }); await h.settle();
  await dev.pressSlot(0); await dev.send('DIALOG_REPLY', { id: dev.dialogs.at(-1).id, slot: 7 }); await h.settle();
  assert.equal(h.state.project.instruments[0].samplePath, '/Lib/Loops/loose/gtr3.wav'); assert.equal(h.state.project.instruments[0].tune, -3, 'no tune: unchanged');
  // The loaders get tune only when the item has one.
  const calls = [];
  h.ST.loadSample = async (path, index, options) => { calls.push(['slot', path, index, plain(options)]); };
  await dev.pressSlot(0); await dev.send('DIALOG_REPLY', { id: dev.dialogs.at(-1).id, slot: 7 }); await h.settle();
  await dev.selectList(0, 2); await h.settle();
  await dev.pressSlot(0); await dev.send('DIALOG_REPLY', { id: dev.dialogs.at(-1).id, slot: 7 }); await h.settle();
  assert.deepEqual(calls, [['slot', '/Lib/Loops/loose/gtr3.wav', 0, { bind: false }], ['slot', '/Elsewhere/riff.wav', 0, { bind: false, tune: 1 }]]);
});

test('AI list: showSamples while the loader shows refreshes it and goes into the new list; replaced and cleared lists', async () => {
  const { h, dev } = await open();
  assert.deepEqual(rows(dev), ['Drums', 'Loops', 'Old disk']);
  // On another source, in a pack: open goes to Samples / the list, from its first file.
  await dev.pressSlot(0); await h.settle();
  h.state.sampleList = aiList(); h.PT.pages.loader.sampleListChanged({ open: true }); await h.settle();
  assert.equal(dev.lists[0].title, 'Samples / AI: Guitar loops'); assert.equal(dev.lists[0].selected, 0);
  assert.deepEqual(rows(dev), ['[..]', 'Gtr Loop 03', 'riff', 'gone']);
  await dev.selectList(0, 3); await h.settle();
  // Replaced while inside: the new list, from the top.
  h.state.sampleList = { id: 2, title: 'Pads', items: [{ path: '/Lib/pad.wav', note: '', row: { name: 'pad', kind: 'sample' } }] };
  h.PT.pages.loader.sampleListChanged({ open: false }); await h.settle();
  assert.equal(dev.lists[0].title, 'Samples / AI: Pads'); assert.deepEqual(rows(dev), ['[..]', 'pad']); assert.equal(dev.lists[0].selected, 0);
  // Cleared while inside: back to the Samples level, without the entry.
  h.state.sampleList = null; h.PT.pages.loader.sampleListChanged({}); await h.settle();
  assert.equal(dev.lists[0].title, 'Samples'); assert.deepEqual(rows(dev), ['Drums', 'Loops', 'Old disk']);
  // open: false on the Samples level only adds the entry.
  h.state.sampleList = aiList(3); h.PT.pages.loader.sampleListChanged({ open: false }); await h.settle();
  assert.equal(dev.lists[0].title, 'Samples'); assert.deepEqual(rows(dev), ['AI: Guitar loops', 'Drums', 'Loops', 'Old disk']);
  // From another source.
  await dev.turn(7, { slots: [7] }); await h.settle();
  assert.notEqual(dev.lists[0].title.split(' ')[0], 'Samples');
  h.PT.pages.loader.sampleListChanged({ open: true }); await h.settle();
  assert.equal(dev.lists[0].title, 'Samples / AI: Guitar loops');
  assert.deepEqual(dev.errors, []);
});

(async () => {
  let failed = 0;
  for (const { name, run } of tests) {
    try { await run(); console.log(`PASS ${name}`); } catch (error) { failed++; console.error(`FAIL ${name}\n${error.stack}`); }
  }
  if (failed) { console.error(`${failed} of ${tests.length} failed`); process.exit(1); }
  console.log(`All ${tests.length} Polyend Sample Loader page tests passed`);
})();
