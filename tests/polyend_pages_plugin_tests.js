'use strict';
// Polyend Tracker controller, the Plug-ins screen (the Perform key; ui/polyend-pages-plugin.js on ui/polyend-pages.js):
// the chain of the Track / Group / Master level as list 0 ("+ Add effect" last), the Perform key cycling the level, the
// selected module's parameters 5 per page with More and an Actions page (Editor, Bypass, Replace, Move, Remove; the
// plug-in instrument: Editor, Load), the effect picker on this screen (categories and effects over the buttons; Add,
// Replace, Cancel through the app's insert API), plug-in parameters through the plug-in pages console, the built-in
// sampler, Sends and Levels, the module keys (Insert, Shift + Insert = the Sample Loader request, Delete, Copy, Shift +
// Rec), step locks: FX1 / FX2 held + turn, and automation record (Rec; the app's recorder ui/automation-record.js).
const assert = require('node:assert/strict');
const { session, plain, proto } = require('./polyend_fake_device');
const tests = [], test = (name, run) => tests.push({ name, run });
const E = proto.enums, FX1 = E.Mods.FX1, FX2 = E.Mods.FX2, KS = E.KeyState;

const params = (count, prefix = 'P') => Array.from({ length: count }, (_, i) => ({ address: String(i), name: `${prefix}${i + 1}`, normalized: i / 100, display: `${i}%`, writable: true }));
/** The host's plug-in list: two built-in effects, a vendor with two formats of one effect, another vendor, an instrument. */
const CATALOGUE = [
  { id: 'stfx:compressor', name: 'Compressor', type: 'effect', category: 'Dynamics', format: 'Built-in' },
  { id: 'stfx:eq', name: 'EQ', type: 'effect', category: 'Filtering', format: 'Built-in' },
  { id: 'vst3:valhalla-room', name: 'ValhallaRoom', manufacturer: 'Valhalla DSP', format: 'VST3', type: 'effect', bundlePath: '/Library/VST3/ValhallaRoom.vst3' },
  { id: 'au:aufx:vroo:oDin', name: 'ValhallaRoom', manufacturer: 'Valhalla DSP', format: 'AU', type: 'effect', bundlePath: '/Library/Components/ValhallaRoom.component' },
  { id: 'au:aufx:FQ3p:FabF', name: 'Pro-Q 3', manufacturer: 'FabFilter', format: 'AU', type: 'effect', bundlePath: '/Library/Components/FabFilter Pro-Q 3.component' },
  { id: 'au:aumu:pigm:ARTU', name: 'Pigments', manufacturer: 'Arturia', format: 'AU', type: 'instrument' }
];
/** Track 0: the sampler, two inserts (the second bypassed), in group "Drums" (bus b1, one insert); master: one insert.
    STInserts: the app's insert API as studio.js has it (each edit one undo step), recording its calls. */
function setup(h, p) {
  h.state.track = 0; h.state.instrument = 0; p.tracks[0].instrument = 0;
  const owner = `track:${p.tracks[0].routingID}`;
  h.owner = owner;
  p.audioPlugins.push(
    { owner, kind: 'effect', slot: 0, instanceID: 'eq-1', name: 'EQ Eight', component: 'aufx:eq', parameters: params(12, 'Band ') },
    { owner, kind: 'effect', slot: 2, instanceID: 'comp-1', name: 'Comp', component: 'aufx:cmp', bypass: true, parameters: params(3, 'C') },
    { owner: 'bus:b1', kind: 'effect', slot: 0, instanceID: 'glue-1', name: 'Glue', component: 'aufx:glue', parameters: params(2, 'G') },
    { owner: 'master', kind: 'effect', slot: 0, instanceID: 'lim-1', name: 'Limiter', component: 'aufx:lim', parameters: params(4, 'L') });
  p.routing.buses.push({ id: 'b1', name: 'Drums', type: 'group', volume: 1, pan: 0, mute: false, solo: false });
  p.groups.push({ id: 'g1', name: 'Drums', busID: 'b1', color: '#fff', collapsed: false });
  p.tracks[0].groupID = 'g1';
  h.state.plugins = CATALOGUE.map(item => ({ ...item }));
  h.inserts = [];
  let serial = 0;
  const effects = o => h.state.project.audioPlugins.filter(x => x.owner === o && x.kind === 'effect');
  const freeSlot = o => { const used = new Set(effects(o).map(x => x.slot)); for (let s = 0; s < 16; s++) if (!used.has(s)) return s; return -1; };
  h.win.STInserts = { SLOTS: 16, busy: false, freeSlot,
    add: async (o, component, options = {}) => {
      h.inserts.push(['add', o, component, plain(options)]);
      if (component === 'au:broken') throw new Error('The plug-in failed to load');
      const slot = options.slot ?? freeSlot(o), entry = CATALOGUE.find(item => item.id === component);
      const descriptor = { owner: o, kind: 'effect', slot, instanceID: `new-${++serial}`, name: entry?.name || component, component, parameters: params(2, 'N') };
      h.ST.mutate('Add plug-in effect', q => { q.audioPlugins.push(descriptor); });
      return descriptor;
    },
    remove: async (o, slot) => { h.inserts.push(['remove', o, slot]); h.ST.mutate('Remove plug-in effect', q => { q.audioPlugins = q.audioPlugins.filter(x => !(x.owner === o && x.slot === slot && x.kind === 'effect')); }); return true; },
    toggleBypass: async (o, slot) => { h.inserts.push(['bypass', o, slot]); let on; h.ST.mutate('Bypass', q => { const x = q.audioPlugins.find(y => y.owner === o && y.slot === slot); on = x.bypass = !x.bypass; }); return on; },
    move: async (o, from, to) => {
      h.inserts.push(['move', o, from, to]);
      h.ST.mutate('Reorder insert effect', q => { const a = q.audioPlugins.find(x => x.owner === o && x.slot === from), b = q.audioPlugins.find(x => x.owner === o && x.slot === to); a.slot = to; b.slot = from; });
      return true;
    } };
}
async function open(extra) {
  const h = session();
  setup(h, h.state.project);
  if (extra) extra(h, h.state.project);
  const dev = await h.connect();
  await dev.showScreen(E.Screen.PLUGIN);
  return { h, dev, p: () => h.state.project };
}
const chainTexts = dev => dev.lists[0].items.map(item => `${item.text}|${item.right}`);
const listTexts = (dev, n) => dev.lists[n].items.map(item => `${item.text}|${item.right}`);
const names = dev => dev.labels().map(label => label.split('|')[0]);

test('Track level: the chain as list 0 (instrument, inserts, Sends, + Add effect), BROWSER layout, rightTitle, sampler parameters 5 per page', async () => {
  const { h, dev, p } = await open();
  assert.equal(dev.page.layout, E.Layout.BROWSER); assert.equal(dev.page.rightTitle, `Track: ${p().tracks[0].name}`);
  assert.equal(dev.lists[0].slotStart, 0); assert.equal(dev.lists[0].slotSpan, 2); assert.equal(dev.lists[0].title, 'Track chain');
  assert.deepEqual(chainTexts(dev), [`${p().instruments[0].name}|Instrument`, 'EQ Eight|Insert 1', 'Comp|Insert 2 off', 'Volume, sends|Sends', '+ Add effect|']);
  assert.ok(dev.lists[0].items[2].flags & E.ItemFlags.DIM);
  assert.equal(dev.slot(0).kind, E.SlotKind.LIST); assert.equal(dev.slot(0).top, 'Instrument');
  assert.equal(dev.page.title, `${p().instruments[0].name} 1/3`);
  assert.deepEqual(names(dev).slice(2), ['Volume', 'Panning', 'Tune', 'Finetune', 'Filter Type', 'More']);
  assert.ok(dev.slot(7).flags & E.SlotFlags.DOTS);
  dev.focus = 2; await dev.turn(-10);
  assert.equal(h.undoLabels().at(-1), 'Tracker: instrument volume');
  await dev.pressSlot(7); assert.equal(dev.page.title, `${p().instruments[0].name} 2/3`);
  assert.deepEqual(names(dev).slice(2, 7), ['Cutoff', 'Resonance', 'Overdrive', 'Bit depth', 'Attack']);
  await dev.pressSlot(7); await dev.pressSlot(7); assert.equal(dev.page.title, `${p().instruments[0].name} 1/3`, 'More wraps; a sampler has no Actions page');
  assert.deepEqual(dev.errors, []);
});

test('an insert: its parameters through the plug-in pages console, 5 per page, then the Actions page; a turn adjusts it', async () => {
  const { h, dev } = await open();
  await dev.selectList(0, 1);
  assert.equal(dev.page.title, 'EQ Eight 1/3'); assert.equal(dev.slot(0).top, 'Insert 1');
  assert.equal(dev.page.pageCount, 4, 'three parameter pages and Actions');
  assert.deepEqual(dev.labels().slice(2, 7), ['Band 1|0%', 'Band 2|1%', 'Band 3|2%', 'Band 4|3%', 'Band 5|4%']);
  await dev.pressSlot(7); assert.deepEqual(dev.labels().slice(2, 4), ['Band 6|5%', 'Band 7|6%']);
  await dev.pressSlot(7); assert.deepEqual(dev.labels().slice(2, 5), ['Band 11|10%', 'Band 12|11%', '|']);
  await dev.pressSlot(7); assert.equal(dev.page.title, 'EQ Eight: Actions'); assert.equal(dev.page.pageIndex, 3);
  await dev.pressSlot(7); assert.equal(dev.page.title, 'EQ Eight 1/3', 'More wraps');
  // Band 9 is knob 0 of the console's second page (pages of 8): on device page 2, slot 5.
  await dev.pressSlot(7); dev.focus = 5; await dev.turn(10);
  const ctl = h.win.STPluginPages.controller.forOwner(h.owner, 'eq-1');
  assert.equal(ctl.view().page, 1, 'the console shows the page of the parameter');
  assert.ok(Math.abs(ctl.view().knobs[0].value - .18) < 1e-6, `Band 9 at ${ctl.view().knobs[0].value}`);
  assert.ok(Math.abs(dev.slot(5).norm / 65535 - .18) < 1e-4);
  // One parameter page: the title has no n/N; slot 7 is More (to Actions).
  await dev.selectList(0, 2);
  assert.equal(dev.page.title, 'Comp'); assert.equal(dev.slot(7).top, 'More'); assert.equal(dev.slot(0).top, 'Insert 2 (off)');
  assert.equal(dev.page.pageCount, 2);
  assert.deepEqual(dev.errors, []);
});

test('the Actions page of an effect: Editor, Bypass (state), Replace, Move (Shift: down; inactive at the ends), Remove', async () => {
  const { h, dev, p } = await open();
  await dev.selectList(0, 1);
  for (let i = 0; i < 3; i++) await dev.pressSlot(7);
  assert.equal(dev.page.title, 'EQ Eight: Actions');
  assert.deepEqual(dev.labels().slice(2), ['Editor|', 'Bypass|Off', 'Replace|', 'Move|Up', 'Remove|', 'More|']);
  for (const i of [2, 3, 4, 5, 6]) assert.equal(dev.slot(i).kind, E.SlotKind.ACTION);
  assert.ok(dev.slot(5).flags & E.SlotFlags.INACTIVE, 'the first insert cannot move up');
  // Editor: the plug-in window on the Mac.
  let from = h.calls.length;
  await dev.pressSlot(2);
  assert.deepEqual(plain(h.calls.slice(from).find(call => call.command === 'plugin.editor').payload), { owner: h.owner, kind: 'effect', slot: 0, instanceID: 'eq-1' });
  // Bypass: STInserts.toggleBypass, one undo step; the label shows the state.
  await dev.pressSlot(3); await h.settle();
  assert.deepEqual(h.inserts.at(-1), ['bypass', h.owner, 0]); assert.equal(h.undoLabels().at(-1), 'Tracker: bypass EQ Eight');
  assert.equal(dev.slot(3).bottom, 'On'); assert.equal(dev.lists[0].items[1].right, 'Insert 1 off');
  // Shift held: Move down (EQ Eight -> after Comp), the selection follows the module.
  await dev.key(E.Key.SHIFT, { release: false });
  assert.equal(dev.slot(5).bottom, 'Down'); assert.equal(dev.slot(5).flags & E.SlotFlags.INACTIVE, 0);
  await dev.pressSlot(5, { mods: E.Mods.SHIFT }); await h.settle();
  assert.deepEqual(h.inserts.at(-1), ['move', h.owner, 0, 2]); assert.equal(h.undoLabels().at(-1), 'Tracker: move EQ Eight down');
  assert.deepEqual(chainTexts(dev).slice(1, 3), ['Comp|Insert 1 off', 'EQ Eight|Insert 2 off']);
  assert.equal(dev.lists[0].selected, 2, 'EQ Eight stays selected'); assert.equal(dev.page.title, 'EQ Eight: Actions');
  assert.ok(dev.slot(5).flags & E.SlotFlags.INACTIVE, 'the last insert cannot move down');
  await dev.key(E.Key.SHIFT, { state: KS.RELEASE });
  assert.equal(dev.slot(5).bottom, 'Up'); assert.equal(dev.slot(5).flags & E.SlotFlags.INACTIVE, 0);
  await dev.pressSlot(5); await h.settle();
  assert.deepEqual(h.inserts.at(-1), ['move', h.owner, 2, 0]); assert.equal(dev.lists[0].selected, 1);
  // Remove: the device dialog, then STInserts.remove.
  await dev.pressSlot(6);
  const ask = dev.dialogs.at(-1);
  assert.equal(ask.title, 'Remove effect'); assert.match(ask.text, /EQ Eight/);
  await dev.send('DIALOG_REPLY', { id: ask.id, slot: 7 }); await h.settle();
  assert.deepEqual(h.inserts.at(-1), ['remove', h.owner, 0]); assert.equal(p().audioPlugins.some(x => x.instanceID === 'eq-1'), false);
  assert.deepEqual(dev.errors, []);
});

test('"+ Add effect" at each level: a text naming the chain and Add; Insert opens the same picker', async () => {
  const { h, dev, p } = await open();
  await dev.selectList(0, 4);
  assert.equal(dev.page.title, 'Add effect'); assert.equal(dev.slot(0).top, 'Add effect');
  assert.equal(dev.text, `Add an insert effect\nto ${p().tracks[0].name}`);
  assert.equal(dev.slot(2).top, 'Add'); assert.equal(dev.slot(2).kind, E.SlotKind.ACTION);
  assert.equal(dev.slot(7).kind, E.SlotKind.EMPTY);
  await dev.pressSlot(2);
  assert.equal(dev.page.title, 'Add effect'); assert.ok(dev.lists[1], 'the picker');
  await dev.pressSlot(6);                                // Cancel
  // Group level.
  await dev.showScreen(E.Screen.PLUGIN);
  assert.deepEqual(chainTexts(dev), ['Glue|Insert 1', 'Volume, pan|Levels', '+ Add effect|']);
  await dev.selectList(0, 2); assert.equal(dev.text, 'Add an insert effect\nto Drums');
  await dev.key(E.Key.INSERT);
  assert.ok(dev.lists[1], 'Insert opens the picker'); assert.equal(h.PT.pages.stateOf(E.Screen.PLUGIN).picker.owner, 'bus:b1');
  await dev.pressSlot(6);
  // Master level.
  await dev.showScreen(E.Screen.PLUGIN);
  assert.deepEqual(chainTexts(dev), ['Limiter|Insert 1', 'Master volume|Levels', '+ Add effect|']);
  await dev.selectList(0, 2); assert.equal(dev.text, 'Add an insert effect\nto the master');
  await dev.pressSlot(2); assert.equal(h.PT.pages.stateOf(E.Screen.PLUGIN).picker.owner, 'master');
  assert.equal(dev.screenSet, null, 'the screen never leaves for the Sample Loader');
  assert.deepEqual(dev.errors, []);
});

test('the picker: categories (Built-in, vendors, All) and their effects as two lists over the buttons; Cancel, Back with Perform', async () => {
  const { h, dev } = await open();
  await dev.selectList(0, 4); await dev.pressSlot(2);
  assert.equal(dev.page.layout, E.Layout.BROWSER); assert.equal(dev.page.title, 'Add effect');
  const [cats, fx] = dev.lists;
  assert.ok(cats.flags & E.ListFlags.OVER_SLOTS); assert.ok(fx.flags & E.ListFlags.OVER_SLOTS);
  assert.deepEqual([cats.slotStart, cats.slotSpan, fx.slotStart, fx.slotSpan], [0, 2, 2, 4]);
  assert.equal(cats.title, 'Category'); assert.equal(fx.title, 'Built-in');
  assert.deepEqual(listTexts(dev, 0), ['Built-in|2', 'FabFilter|1', 'Valhalla DSP|1', 'All|4']);
  assert.deepEqual(listTexts(dev, 1), ['Compressor|Dynamics', 'EQ|Filtering']);
  assert.deepEqual(names(dev), ['', '', '', '', '', '', 'Cancel', 'Add']);
  for (let i = 0; i < 6; i++) assert.equal(dev.slot(i).kind, E.SlotKind.EMPTY, 'no LIST slot: the buttons under the lists are the page\'s');
  await dev.focusList(0); await dev.turn(2);
  assert.equal(dev.lists[1].title, 'Valhalla DSP'); assert.deepEqual(listTexts(dev, 1), ['ValhallaRoom|AU'], 'one entry per plug-in, AU first');
  await dev.turn(1);
  assert.deepEqual(listTexts(dev, 1), ['Compressor|Built-in', 'EQ|Built-in', 'Pro-Q 3|FabFilter', 'ValhallaRoom|Valhalla DSP']);
  // Cancel: back on the chain, nothing added.
  await dev.pressSlot(6);
  assert.equal(dev.page.title, 'Add effect'); assert.equal(dev.lists[1], undefined); assert.equal(h.inserts.length, 0);
  // The Perform key on the picker closes it too (and does not change the level).
  await dev.pressSlot(2); await dev.showScreen(E.Screen.PLUGIN);
  assert.equal(dev.lists[1], undefined); assert.equal(dev.page.rightTitle, `Track: ${h.state.project.tracks[0].name}`);
  assert.deepEqual(dev.errors, []);
});

test('Add: a built-in effect into the next free slot, one undo step, back on the chain with it selected; a third-party one with its bundle', async () => {
  const { h, dev, p } = await open();
  const undo = h.undoLabels().length;
  await dev.selectList(0, 4); await dev.pressSlot(2);
  await dev.selectList(1, 1);                            // EQ
  await dev.pressSlot(7); await h.settle();
  assert.deepEqual(h.inserts.at(-1), ['add', h.owner, 'stfx:eq', { bundlePath: '' }]);
  const added = p().audioPlugins.find(x => x.component === 'stfx:eq');
  assert.equal(added.slot, 1, 'the next free slot (0 and 2 are taken)');
  assert.deepEqual(h.undoLabels().slice(undo), ['Tracker: add EQ']);
  assert.equal(dev.lists[1], undefined, 'back on the chain page');
  assert.deepEqual(chainTexts(dev).slice(1, 4), ['EQ Eight|Insert 1', 'EQ|Insert 2', 'Comp|Insert 3 off']);
  assert.equal(dev.lists[0].selected, 2); assert.equal(dev.page.title, 'EQ', 'its parameter page');
  assert.deepEqual(dev.labels().slice(2, 4), ['N1|0%', 'N2|1%']);
  assert.equal(dev.lastToast(), 'EQ added');
  // Insert (the chain list focused) opens the picker; a third-party effect: its id and bundle path.
  await dev.key(E.Key.INSERT);
  await dev.selectList(0, 2); await dev.selectList(1, 0);
  await dev.key(E.Key.INSERT); await h.settle();     // Insert on the picker = Add
  assert.deepEqual(h.inserts.at(-1), ['add', h.owner, 'au:aufx:vroo:oDin', { bundlePath: '/Library/Components/ValhallaRoom.component' }]);
  assert.equal(h.undoLabels().at(-1), 'Tracker: add ValhallaRoom');
  assert.equal(dev.page.title, 'ValhallaRoom');
  // A progress toast while it loads.
  assert.ok(dev.toasts.some(t => t.kind === E.ToastKind.PROGRESS && /Loading ValhallaRoom/.test(t.text)));
  assert.deepEqual(dev.errors, []);
});

test('Add: an error comes back as a toast and the picker stays; a full chain cannot add', async () => {
  const { h, dev, p } = await open(h => { h.state.plugins.push({ id: 'au:broken', name: 'Broken', manufacturer: 'Acme', format: 'AU', type: 'effect' }); });
  await dev.selectList(0, 4); await dev.pressSlot(2);
  await dev.selectList(0, 0); await dev.selectList(0, 1);   // Acme
  assert.deepEqual(listTexts(dev, 1), ['Broken|AU']);
  const undo = h.undoLabels().length;
  await dev.pressSlot(7); await h.settle();
  assert.match(dev.lastToast(), /failed to load/); assert.equal(dev.toasts.at(-1).kind, E.ToastKind.ERROR);
  assert.ok(dev.lists[1], 'the picker stays'); assert.equal(h.undoLabels().length, undo);
  await dev.pressSlot(6);
  // 16 inserts: Add is inactive and the text says so.
  h.ST.mutate('fill', q => { for (let s = 0; s < 16; s++) if (!q.audioPlugins.some(x => x.owner === h.owner && x.slot === s)) q.audioPlugins.push({ owner: h.owner, kind: 'effect', slot: s, instanceID: `f${s}`, name: `F${s}`, component: 'aufx:f' }); });
  h.emit('status', {}); await h.settle();
  await dev.selectList(0, dev.lists[0].total - 1);
  assert.ok(dev.slot(2).flags & E.SlotFlags.INACTIVE); assert.match(dev.text, /holds\nevery insert/);
  await dev.key(E.Key.INSERT); assert.equal(dev.lists[1], undefined); assert.match(dev.lastToast(), /no free insert slot/);
  void p;
  assert.deepEqual(dev.errors, []);
});

test('Replace: the picker for that module; remove + add into the same slot as one undo step; the new module selected', async () => {
  const { h, dev, p } = await open();
  await dev.selectList(0, 1);
  for (let i = 0; i < 3; i++) await dev.pressSlot(7);
  const undo = h.undoLabels().length;
  await dev.pressSlot(4);                               // Replace
  assert.equal(dev.page.title, 'Replace EQ Eight'); assert.equal(dev.slot(7).top, 'Replace');
  await dev.selectList(1, 0);                           // Compressor
  await dev.pressSlot(7); await h.settle();
  assert.deepEqual(h.inserts.slice(-2), [['remove', h.owner, 0], ['add', h.owner, 'stfx:compressor', { bundlePath: '', slot: 0 }]]);
  assert.deepEqual(h.undoLabels().slice(undo), ['Tracker: replace EQ Eight with Compressor'], 'one undo step');
  assert.deepEqual(chainTexts(dev).slice(1, 3), ['Compressor|Insert 1', 'Comp|Insert 2 off']);
  assert.equal(dev.lists[0].selected, 1); assert.equal(dev.page.title, 'Compressor');
  assert.equal(p().audioPlugins.find(x => x.component === 'stfx:compressor').slot, 0);
  assert.deepEqual(dev.errors, []);
});

test('the plug-in instrument: parameter pages, then Actions with Editor and Load (the Sample Loader)', async () => {
  const { h, dev } = await open((h, p) => {
    Object.assign(p.instruments[0], { type: 'plugin', name: 'Pigments' });
    p.audioPlugins.push({ owner: h.owner, kind: 'instrument', slot: 0, instanceID: 'pig-1', name: 'Pigments', component: 'aumu:pigm', parameters: params(6, 'Macro ') });
  });
  assert.equal(dev.page.title, 'Pigments 1/2'); assert.equal(dev.page.pageCount, 3);
  await dev.pressSlot(7); await dev.pressSlot(7);
  assert.equal(dev.page.title, 'Pigments: Actions');
  assert.deepEqual(dev.labels().slice(2), ['Editor|', 'Load|', '|', '|', '|', 'More|']);
  await dev.pressSlot(2);
  assert.deepEqual(plain(h.calls.filter(call => call.command === 'plugin.editor').at(-1).payload), { owner: h.owner, kind: 'instrument', slot: 0, instanceID: 'pig-1' });
  await dev.pressSlot(3);
  assert.equal(dev.screenSet.screen, E.Screen.SAMPLE_LOADER);
  assert.deepEqual(dev.errors, []);
});

test('Sends: track volume, pan, delay send, reverb send; one undo step per gesture', async () => {
  const { h, dev, p } = await open((h, p) => { Object.assign(p.tracks[0], { volume: .5, pan: 0, delaySend: .2, reverbSend: 0 }); });
  await dev.selectList(0, 3);
  assert.equal(dev.page.title, 'Volume, sends');
  assert.deepEqual(dev.labels().slice(2, 8), ['Volume|-6.02 dB', 'Panning|0', 'Delay send|20', 'Reverb send|0', '|', '|']);
  dev.focus = 4; await dev.turn(10); await dev.turn(5); assert.equal(p().tracks[0].delaySend, .35);
  dev.focus = 3; await dev.turn(-5); assert.equal(p().tracks[0].pan, -.1);
  assert.deepEqual(h.undoLabels(), ['Tracker: track delay send', 'Tracker: track panning']);
  await dev.resetParam({ slots: [4] }); assert.equal(p().tracks[0].delaySend, 0);
  assert.deepEqual(dev.errors, []);
});

test('the Perform key cycles Track -> Group -> Master -> Track; Group and Master chains with Levels', async () => {
  const { h, dev, p } = await open();
  await dev.showScreen(E.Screen.PLUGIN);
  assert.equal(dev.page.rightTitle, 'Group: Drums'); assert.equal(dev.lists[0].title, 'Group chain');
  assert.deepEqual(chainTexts(dev), ['Glue|Insert 1', 'Volume, pan|Levels', '+ Add effect|']);
  await dev.selectList(0, 1);
  assert.deepEqual(dev.labels().slice(2, 4), ['Volume|0.00 dB', 'Panning|0']);
  dev.focus = 2; await dev.turn(-10); assert.equal(p().routing.buses[0].volume, .9);
  await dev.showScreen(E.Screen.PLUGIN);
  assert.equal(dev.page.rightTitle, 'Master'); assert.deepEqual(chainTexts(dev), ['Limiter|Insert 1', 'Master volume|Levels', '+ Add effect|']);
  assert.deepEqual(dev.labels().slice(2, 6), ['L1|0%', 'L2|1%', 'L3|2%', 'L4|3%']);
  await dev.showScreen(E.Screen.PLUGIN); assert.equal(dev.page.rightTitle, `Track: ${p().tracks[0].name}`);
  // A track outside a group: Track -> Master.
  h.state.track = 1; h.emit('status', {}); await h.settle();
  await dev.showScreen(E.Screen.PLUGIN); assert.equal(dev.page.rightTitle, 'Master');
  await dev.showScreen(E.Screen.PLUGIN); assert.equal(dev.page.rightTitle, `Track: ${p().tracks[1].name}`);
  // The module selection is kept per level.
  h.state.track = 0; h.emit('status', {}); await h.settle();
  await dev.showScreen(E.Screen.PLUGIN); assert.equal(dev.lists[0].selected, 1, 'Group: Levels still selected');
  assert.deepEqual(dev.errors, []);
});

test('the Master screen\'s Inserts opens this screen at the Master level', async () => {
  const { h, dev } = await open();
  await dev.showScreen(E.Screen.MASTER);
  await dev.pressSlot(3);
  assert.equal(dev.screenSet.screen, E.Screen.PLUGIN);
  await dev.showScreen(E.Screen.PLUGIN);
  assert.equal(dev.page.rightTitle, 'Master');
  void h;
});

test('keys: Copy = bypass, Delete = remove after the dialog, Insert = the picker, Shift + Insert = the Sample Loader request, Shift + Rec = editor', async () => {
  const { h, dev, p } = await open();
  await dev.selectList(0, 1);
  await dev.key(E.Key.COPY);
  assert.deepEqual(h.inserts.at(-1), ['bypass', h.owner, 0]); assert.equal(h.undoLabels().at(-1), 'Tracker: bypass EQ Eight');
  assert.equal(dev.lists[0].items[1].right, 'Insert 1 off');
  // Shift + Rec: the plug-in's editor window on the Mac (Rec alone is automation record, below).
  const before = h.calls.length;
  await dev.key(E.Key.REC, { mods: E.Mods.SHIFT });
  const editor = h.calls.slice(before).find(call => call.command === 'plugin.editor');
  assert.deepEqual(plain(editor.payload), { owner: h.owner, kind: 'effect', slot: 0, instanceID: 'eq-1' });
  // Delete: a dialog; Cancel keeps it, Remove removes it in one undo step.
  await dev.key(E.Key.DELETE);
  let ask = dev.dialogs.at(-1);
  assert.equal(ask.title, 'Remove effect'); assert.match(ask.text, /EQ Eight/);
  assert.deepEqual(plain(ask.buttons), [{ slot: 6, label: 'Cancel' }, { slot: 7, label: 'Remove' }]);
  await dev.send('DIALOG_REPLY', { id: ask.id, slot: 6 });
  assert.equal(p().audioPlugins.filter(x => x.instanceID === 'eq-1').length, 1);
  await dev.key(E.Key.DELETE); ask = dev.dialogs.at(-1);
  await dev.send('DIALOG_REPLY', { id: ask.id, slot: 7 }); await h.settle();
  assert.equal(p().audioPlugins.filter(x => x.instanceID === 'eq-1').length, 0); assert.equal(h.undoLabels().at(-1), 'Tracker: remove EQ Eight');
  assert.deepEqual(chainTexts(dev).map(text => text.split('|')[0]), [p().instruments[0].name, 'Comp', 'Volume, sends', '+ Add effect']);
  // Delete / Copy on something that is not an effect: nothing.
  await dev.selectList(0, 0); const count = h.inserts.length;
  await dev.key(E.Key.DELETE); await dev.key(E.Key.COPY); assert.equal(h.inserts.length, count);
  // Insert: the picker on this screen.
  await dev.key(E.Key.INSERT);
  assert.equal(dev.screenSet, null); assert.equal(dev.page.title, 'Add effect'); assert.ok(dev.lists[1]);
  await dev.pressSlot(6);
  // Shift + Insert: the Sample Loader with a request for an effect in this chain's next free slot (the loader's path).
  await dev.key(E.Key.INSERT, { mods: E.Mods.SHIFT });
  assert.equal(dev.screenSet.screen, E.Screen.SAMPLE_LOADER);
  assert.deepEqual(plain(h.PT.pages.stateOf(E.Screen.SAMPLE_LOADER).request), { kind: 'effect', owner: h.owner, slot: 0 });
  // At the Master level the request names the master chain.
  await dev.showScreen(E.Screen.PLUGIN); await dev.showScreen(E.Screen.PLUGIN);
  assert.equal(dev.page.rightTitle, 'Master');
  await dev.key(E.Key.INSERT, { mods: E.Mods.SHIFT });
  assert.deepEqual(plain(h.PT.pages.stateOf(E.Screen.SAMPLE_LOADER).request), { kind: 'effect', owner: 'master', slot: 1 });
  assert.deepEqual(dev.errors, []);
});

test('plug-in instrument and MIDI instrument modules; an effect without parameters says so', async () => {
  const { h, dev, p } = await open((h, p) => {
    Object.assign(p.instruments[0], { type: 'plugin', name: 'Pigments' });
    p.audioPlugins.push({ owner: h.owner, kind: 'instrument', slot: 0, instanceID: 'pig-1', name: 'Pigments', component: 'aumu:pigm', parameters: params(6, 'Macro ') },
      { owner: h.owner, kind: 'effect', slot: 3, instanceID: 'empty-1', name: 'Mystery', component: 'aufx:mys', parameters: [] });
    h.replies['plugin.parameters'] = payload => ({ parameters: payload.instanceID === 'empty-1' ? [] : h.state.project.audioPlugins.find(x => x.instanceID === payload.instanceID)?.parameters || [] });
  });
  assert.equal(dev.lists[0].items[0].text, 'Pigments'); assert.equal(dev.page.title, 'Pigments 1/2');
  assert.deepEqual(dev.labels().slice(2, 4), ['Macro 1|0%', 'Macro 2|1%']);
  await dev.key(E.Key.REC, { mods: E.Mods.SHIFT });
  assert.deepEqual(plain(h.calls.filter(call => call.command === 'plugin.editor').at(-1).payload), { owner: h.owner, kind: 'instrument', slot: 0, instanceID: 'pig-1' });
  await dev.selectList(0, 3); h.emit('status', {}); await h.settle(); // the parameter read answered: the next tick shows it
  assert.equal(dev.page.title, 'Mystery'); assert.match(dev.text, /No parameters exposed/);
  await dev.pressSlot(7); assert.equal(dev.page.title, 'Mystery: Actions'); assert.equal(dev.text, '');
  // MIDI instrument.
  Object.assign(p().instruments[0], { type: 'midi', name: 'Juno', midiChannel: 3, midiInputChannel: 0 });
  p().audioPlugins = p().audioPlugins.filter(x => x.kind !== 'instrument');
  h.emit('status', {}); await h.settle();
  await dev.selectList(0, 0);
  assert.deepEqual(dev.labels().slice(2, 4), ['Out Channel|3', 'In Channel|Omni']);
  assert.equal(dev.slot(7).kind, E.SlotKind.EMPTY, 'no Actions page for a MIDI instrument');
  assert.deepEqual(dev.errors, []);
});

test('scrolling the chain keeps the page id (the device keeps its list position and focus); a new level is a new page', async () => {
  const { h, dev } = await open();
  const first = dev.page.pageId;
  await dev.selectList(0, 1); assert.equal(dev.page.title, 'EQ Eight 1/3');
  await dev.selectList(0, 3); assert.equal(dev.page.title, 'Volume, sends');
  await dev.selectList(0, 4); assert.equal(dev.page.title, 'Add effect');
  assert.equal(dev.page.pageId, first, 'one pageId for the whole chain');
  const pages = h.sends().flatMap(call => call.payload.frames.map(hex => proto.decode(hex))).filter(m => m.$name === 'PAGE');
  assert.ok(pages.slice(1).every(m => m.focusSlot === 255), 'module changes do not move the device focus');
  await dev.showScreen(E.Screen.PLUGIN);                 // Perform again: Group level
  assert.notEqual(dev.page.pageId, first);
  assert.deepEqual(dev.errors, []);
});

// ---- Step locks: FX1 / FX2 held + turn ------------------------------------------------------------------------
function pigments(h, p) {
  Object.assign(p.instruments[0], { type: 'plugin', name: 'Pigments' });
  p.audioPlugins.push({ owner: h.owner, kind: 'instrument', slot: 0, instanceID: 'pig-1', name: 'Pigments', component: 'aumu:pigm', parameters: params(6, 'Macro ') });
  h.state.row = 4;
}
const stepAt = (h, row = 4) => h.state.project.patterns.find(x => x.id === h.PT.activePattern().id).steps[0][row];

test('locks: FX1 held + turn writes a lock of the instrument plug-in parameter at the cursor step, the base value stays; one undo step per gesture', async () => {
  const { h, dev } = await open(pigments);
  const ctl = () => h.win.STPluginPages.controller.forOwner(h.owner, 'pig-1');
  await dev.key(E.Key.FX1, { release: false });
  assert.equal(dev.page.title, 'Lock FX1: row 4');
  assert.deepEqual(dev.labels().slice(2, 4), ['Macro 1|-', 'Macro 2|-']);
  dev.focus = 3; const from = h.calls.length;
  await dev.turn(10, { mods: FX1 });
  const fx = plain(stepAt(h).fx1);
  assert.equal(fx.type, 'plugin'); assert.equal(fx.instanceID, 'pig-1'); assert.equal(fx.address, '1');
  assert.ok(Math.abs(fx.value - .11) < 1e-9, `starts from the parameter's value: ${fx.value}`);
  assert.equal(h.calls.slice(from).filter(call => call.command === 'plugin.parameter').length, 0, 'the base parameter is not turned');
  assert.ok(Math.abs(ctl().view().knobs[1].value - .01) < 1e-9);
  assert.equal(dev.slot(3).bottom, '11'); assert.ok(Math.abs(dev.slot(3).norm / 65535 - .11) < 1e-4);
  await dev.turn(5, { mods: FX1 });
  assert.ok(Math.abs(stepAt(h).fx1.value - .16) < 1e-9);
  assert.deepEqual(h.undoLabels(), ['Tracker: step lock'], 'one undo step for the gesture');
  // Release: the normal values again.
  await dev.key(E.Key.FX1, { state: KS.RELEASE });
  assert.equal(dev.page.title, 'Pigments 1/2'); assert.equal(dev.slot(3).bottom, '1%');
  assert.deepEqual(dev.errors, []);
});

test('locks: FX2 goes to the other column; both columns busy -> a toast; Delete with the key held removes the lock', async () => {
  const { h, dev } = await open(pigments);
  dev.focus = 2;
  await dev.turn(3, { mods: FX1 });
  dev.focus = 3;
  await dev.turn(3, { mods: FX2 });
  assert.equal(stepAt(h).fx1.address, '0'); assert.equal(stepAt(h).fx2.address, '1');
  dev.focus = 4;
  await dev.turn(3, { mods: FX1 });
  assert.equal(dev.lastToast(), 'Both FX columns of this step are in use');
  assert.equal(stepAt(h).fx1.address, '0');
  // The lock view of FX2; Delete removes Macro 2's lock.
  await dev.key(E.Key.FX2, { release: false });
  assert.equal(dev.page.title, 'Lock FX2: row 4');
  assert.equal(dev.slot(3).bottom, '4'); assert.equal(dev.slot(4).bottom, '-');
  await dev.resetParam({ slots: [3] });
  assert.equal(stepAt(h).fx2, undefined); assert.equal(stepAt(h).fx1.address, '0');
  assert.equal(h.undoLabels().at(-1), 'Tracker: remove step lock');
  await dev.key(E.Key.FX2, { state: KS.RELEASE });
  assert.deepEqual(dev.errors, []);
});

test('locks: a track insert is locked like the instrument (the engine resolves locks on the track strip); group and master refuse', async () => {
  const { h, dev } = await open(h => { h.state.row = 2; });
  await dev.selectList(0, 1);                           // EQ Eight
  dev.focus = 2;
  await dev.turn(20, { mods: FX1 }); await dev.turn(5, { mods: FX1 });
  assert.deepEqual(plain(stepAt(h, 2).fx1), { type: 'plugin', instanceID: 'eq-1', address: '0', name: 'Band 1', value: .25 });
  assert.deepEqual(h.undoLabels(), ['Tracker: step lock']);
  assert.equal(stepAt(h, 2).note, -3, 'a lock-only step');
  // The sampler: its standard step FX.
  await dev.selectList(0, 0); dev.focus = 2;
  const volume = h.state.project.instruments[0].volume;
  await dev.turn(-10, { mods: FX2 });
  assert.equal(stepAt(h, 2).fx2.type, 'volume'); assert.ok(Math.abs(stepAt(h, 2).fx2.value - Math.max(0, volume - .1)) < 1e-6);
  assert.equal(h.state.project.instruments[0].volume, volume);
  // Group level: no locks.
  await dev.showScreen(E.Screen.PLUGIN); dev.focus = 2;
  await dev.turn(5, { mods: FX1 });
  assert.match(dev.lastToast(), /own chain only/);
  assert.equal(h.state.project.audioPlugins.find(x => x.instanceID === 'glue-1').parameters[0].normalized, 0);
  assert.deepEqual(dev.errors, []);
});

// ---- Automation record (Rec) ---------------------------------------------------------------------------------------
/* The real recorder (ui/automation-record.js) is loaded; studio.js is not, so its lane-target lookup (STStudio.target)
   is a stub with the app's ranges, and STStudio.event forwards native events to the recorder as studio.js does.
   Not automatable here: any plug-in parameter at address 11 (EQ Eight's "Band 12"). */
const LANES = { volume: [0, 1.5, .8], pan: [-1, 1, 0], delay: [0, 1, 0], reverb: [0, 1, 0], instrumentVolume: [0, 1, .7], instrumentPan: [-1, 1, 0],
  tune: [-48, 48, 0], cutoff: [20, 20000, 18000], resonance: [0, .95, 0], drive: [0, 1, 0], bitDepth: [2, 16, 16], attack: [0, 60, .005], decay: [0, 60, .2],
  sustain: [0, 1, .7], release: [.0001, 60, .2] };
async function openRec(extra) {
  const h = session({ scripts: ['automation-record.js'] });
  setup(h, h.state.project);
  h.AR = h.win.STAutomationRecord;
  h.win.STStudio = {
    target: (owner, target) => {
      if (/^plugin:/.test(target)) return /:11$/.test(target) ? undefined : { target, name: target, min: 0, max: 1, step: .001, value: 0, available: true };
      const lane = LANES[target]; return lane ? { target, name: target, min: lane[0], max: lane[1], step: .001, value: lane[2], available: true } : undefined;
    },
    event: (type, payload) => h.AR.event(type, payload)
  };
  if (extra) extra(h, h.state.project);
  const dev = await h.connect();
  await dev.showScreen(E.Screen.PLUGIN);
  /** The transport as the host reports it: playing at `row` of the shown pattern (or stopped). */
  h.play = async (row, playing = true) => {
    h.emit('status', { playing, pattern: h.ST.pattern().id, row: Math.floor(row), position: row, bpm: 120 });
    await h.settle(10);
  };
  h.stop = () => h.play(0, false);
  h.lane = target => { const lane = h.ST.pattern().automation.find(item => item.target === target); return lane ? plain(lane) : null; };
  return { h, dev, p: () => h.state.project };
}
const sentSince = (h, from, command) => h.calls.slice(from).filter(call => call.command === command);

test('automation record: Rec toggles it on this screen only, keeps the app\'s modes, never touches note-record arming or edit mode', async () => {
  const { h, dev } = await openRec();
  const { AR } = h;
  assert.equal(AR.mode, 'read'); const lastWrite = AR.lastWriteMode;
  const recording = !!h.state.recording, arm = plain(h.PT.recArm), from = h.calls.length;
  await dev.key(E.Key.REC);
  assert.equal(AR.mode, 'latch', 'record = the app\'s recorder in Latch');
  assert.equal(AR.lastWriteMode, lastWrite, 'the app\'s last write mode (⌥W) is not changed');
  assert.equal(dev.page.title, 'REC armed: press Play'); assert.match(dev.lastToast(), /press Play/);
  assert.equal(!!h.state.recording, recording, 'the note recording arm is untouched'); assert.deepEqual(plain(h.PT.recArm), arm);
  assert.equal(sentSince(h, from, 'plugin.editor').length, 0, 'Rec no longer opens the editor');
  assert.ok(!dev.log.some(m => m.$name === 'EDIT_MODE_SET'), 'no edit mode change sent');
  await dev.key(E.Key.REC);
  assert.equal(AR.mode, 'read', 'Rec again: the previous mode is back'); assert.equal(AR.lastWriteMode, lastWrite);
  assert.equal(dev.page.title, `${h.state.project.instruments[0].name} 1/3`);
  assert.equal(h.PT.pages.plugin.autoRec.on, false);
  // Another screen: Rec is not automation record there.
  await dev.showScreen(E.Screen.INSTRUMENT);
  await dev.key(E.Key.REC);
  assert.equal(AR.mode, 'read'); assert.equal(!!h.state.recording, recording);
  assert.deepEqual(dev.errors, []);
});

test('automation record: stopped = armed; playing, a moved plug-in parameter writes its lane at the playhead and latches; Rec commits one undo step; Undo removes it', async () => {
  const { h, dev, p } = await openRec();
  const { AR } = h;
  await dev.selectList(0, 1); dev.focus = 2;
  await dev.key(E.Key.REC);
  assert.equal(dev.page.title, 'REC armed: press Play'); assert.equal(AR.isRecording, false);
  const undoBefore = h.state.undo.length, from = h.calls.length;
  await h.play(4);
  assert.equal(dev.page.title, 'REC EQ Eight 1/3');
  await dev.turn(20);
  assert.equal(AR.isRecording, true, 'the turn opened a pass');
  assert.equal(dev.slot(2).top, 'REC *Band 1', 'the selected parameter: REC, written in this pass: *');
  assert.ok(dev.slot(2).flags & E.SlotFlags.ACCENT); assert.equal(dev.slot(2).bottom, '20%');
  assert.ok(Math.abs(dev.slot(2).norm / 65535 - .2) < 1e-3);
  assert.equal(dev.slot(3).top, 'Band 2', 'other parameters unmarked'); assert.equal(dev.slot(3).flags & E.SlotFlags.ACCENT, 0);
  assert.equal(p().audioPlugins.find(x => x.instanceID === 'eq-1').parameters[0].normalized, 0, 'the base value is not changed');
  assert.equal(sentSince(h, from, 'plugin.parameter').length, 0, 'no base-value write to the plug-in');
  await h.play(8); await dev.turn(10);
  assert.equal(dev.slot(2).bottom, '30%');
  await h.play(12); await h.play(14);   // no turn: Latch keeps writing the last value
  assert.equal(h.state.undo.length, undoBefore, 'nothing committed during the pass');
  await dev.key(E.Key.REC);
  assert.equal(AR.mode, 'read'); assert.equal(AR.isRecording, false);
  assert.equal(h.state.undo.length, undoBefore + 1, 'the pass is one undo step');
  assert.equal(h.undoLabels().at(-1), 'Record automation · EQ Eight · Band 1');
  const lane = h.lane('plugin:effect:0:0');
  assert.equal(lane.owner, h.owner);
  // Points at the playhead (the status position plus the recorder's extrapolation, here 10 ms = .08 rows), the
  // recorder's anchor just before the first one, the value held to the end of the pass, then its return ramp (1/4 row).
  const near = (row, value) => lane.points.some(point => point.row >= row - 1e-6 && point.row < row + .2 && Math.abs(point.value - value) < 1e-6);
  assert.ok(near(4, .2) && near(8, .3), JSON.stringify(lane.points));
  const held = lane.points.filter(point => Math.abs(point.value - .3) < 1e-6).at(-1);
  assert.ok(held.row >= 14, `latched to the end of the pass: ${JSON.stringify(lane.points)}`);
  assert.equal(dev.slot(2).top, 'Band 1'); assert.equal(dev.page.title, 'EQ Eight 1/3');
  h.ST.perform('undo'); await h.settle();
  const after = h.lane('plugin:effect:0:0');
  assert.ok(!after || !after.points.length, 'Undo removes the recorded lane');
  assert.deepEqual(dev.errors, []);
});

test('automation record: page params (sampler cutoff, Sends) record their lanes, base values stay; several parameters are one step; Stop commits and stays armed', async () => {
  const { h, dev, p } = await openRec();
  const { AR } = h;
  const cutoff = p().instruments[0].cutoff, volume = p().tracks[0].volume;
  await dev.key(E.Key.REC);
  await h.play(2);
  await dev.pressSlot(7); dev.focus = 2;        // page 2: Cutoff first
  assert.equal(dev.slot(2).top.replace(/^REC /, ''), 'Cutoff');
  await dev.turn(-10);
  assert.equal(p().instruments[0].cutoff, cutoff, 'cutoff base value unchanged');
  assert.equal(dev.slot(2).top, 'REC *Cutoff');
  await dev.selectList(0, 3); dev.focus = 2;   // Sends: Volume
  await h.play(6); await dev.turn(-10);
  assert.equal(p().tracks[0].volume, volume, 'track volume unchanged');
  assert.equal(dev.slot(2).bottom, h.PT.pages.format({ format: h.PT.pages.instrument.fmt.db }, Math.max(0, (volume ?? .8) - .1)));
  const undoBefore = h.state.undo.length;
  await h.play(10);
  await h.stop();
  assert.equal(AR.isRecording, false, 'Stop ended the pass'); assert.equal(h.state.undo.length, undoBefore + 1);
  assert.equal(h.undoLabels().at(-1), 'Record automation · 2 parameters');
  assert.ok(h.lane('cutoff').points.length >= 2); assert.ok(h.lane('volume').points.length >= 2);
  assert.ok(h.lane('cutoff').points.some(point => point.value < cutoff));
  assert.equal(AR.mode, 'latch', 'record stays armed after Stop'); assert.equal(dev.page.title, 'REC armed: press Play');
  assert.equal(dev.slot(2).top, 'REC Volume', 'the new pass has written nothing yet');
  await dev.key(E.Key.REC); assert.equal(AR.mode, 'read'); assert.equal(h.state.undo.length, undoBefore + 1, 'nothing more to commit');
  assert.deepEqual(dev.errors, []);
});

test('automation record: leaving the screen or changing track mid-pass commits and puts the app\'s previous mode back', async () => {
  const { h, dev } = await openRec();
  const { AR } = h;
  AR.setMode('touch', true);
  await dev.selectList(0, 1); dev.focus = 2;
  await dev.key(E.Key.REC); assert.equal(AR.mode, 'latch');
  await h.play(4); await dev.turn(15); await h.play(6);
  const undoBefore = h.state.undo.length;
  await dev.showScreen(E.Screen.INSTRUMENT);
  assert.equal(AR.mode, 'touch', 'the previous write mode is back'); assert.equal(AR.lastWriteMode, 'touch');
  assert.equal(AR.isRecording, false); assert.equal(h.state.undo.length, undoBefore + 1);
  assert.match(h.undoLabels().at(-1), /^Record automation/);
  // Back on the screen: record is off.
  await dev.showScreen(E.Screen.PLUGIN); assert.equal(h.PT.pages.plugin.autoRec.on, false); assert.doesNotMatch(dev.page.title, /^REC/);
  // A track change ends it the same way.
  AR.setMode('read', true);
  await dev.key(E.Key.REC); await dev.selectList(0, 1); dev.focus = 2; await dev.turn(5);
  h.state.track = 1; h.emit('status', { playing: true, pattern: h.ST.pattern().id, row: 8, position: 8, bpm: 120 }); await h.settle();
  assert.equal(AR.mode, 'read'); assert.equal(AR.isRecording, false); assert.equal(h.PT.pages.plugin.autoRec.on, false);
  assert.match(h.undoLabels().at(-1), /^Record automation/);
  // The mode changed on the Mac while recording: record here ends, the Mac's choice stays.
  h.state.track = 0; await h.settle();
  await dev.key(E.Key.REC); AR.setMode('write', true); await h.settle();
  assert.equal(h.PT.pages.plugin.autoRec.on, false); assert.equal(AR.mode, 'write');
  AR.setMode('read', true); await h.stop();
  assert.deepEqual(dev.errors, []);
});

test('automation record: a parameter without a lane says so and is not changed; record off leaves every turn exactly as before', async () => {
  const { h, dev, p } = await openRec();
  const { AR } = h;
  // Record off, playing: a turn is the usual base-value edit, heard at once.
  await h.play(2);
  dev.focus = 2; await dev.turn(-10);
  assert.equal(h.undoLabels().at(-1), 'Tracker: instrument volume'); assert.equal(AR.isRecording, false);
  await dev.selectList(0, 1); dev.focus = 2; let from = h.calls.length;
  await dev.turn(10);
  assert.ok(sentSince(h, from, 'plugin.parameter').length > 0, 'record off: the plug-in hears the base value');
  assert.equal(dev.slot(2).top, 'Band 1'); assert.equal(h.lane('plugin:effect:0:0'), null);
  h.advance(1000); await h.settle();
  // Record on: "Band 12" (no lane target) - focused it says No auto; a turn is refused with a toast.
  await dev.key(E.Key.REC);
  await dev.pressSlot(7); await dev.pressSlot(7); dev.reportsFocus = true; dev.focus = 3; await dev.reportFocus();
  assert.equal(dev.slot(3).top, 'Band 12'); assert.equal(dev.slot(3).bottom, 'No auto');
  const value = dev.slot(3).norm; from = h.calls.length;
  await dev.turn(10);
  assert.match(dev.lastToast(), /^Band 12: .*not recorded$/);
  assert.equal(dev.slot(3).norm, value); assert.equal(sentSince(h, from, 'plugin.parameter').length, 0);
  assert.equal(AR.isRecording, false);
  // The sampler's Filter Type has no lane either.
  await dev.selectList(0, 0); await dev.pressSlot(7); await dev.pressSlot(7); await dev.pressSlot(7); // page 1
  dev.focus = 6; await dev.reportFocus();
  assert.equal(dev.slot(6).top, 'Filter Type'); assert.equal(dev.slot(6).bottom, 'No auto');
  const type = p().instruments[0].filterType;
  await dev.turn(1); assert.equal(p().instruments[0].filterType, type); assert.match(dev.lastToast(), /^Filter Type: no automation lane - not recorded$/);
  await dev.key(E.Key.REC); assert.equal(AR.mode, 'read');
  assert.deepEqual(dev.errors, []);
});

(async () => {
  let failed = 0;
  for (const { name, run } of tests) {
    try { await run(); console.log(`PASS ${name}`); } catch (error) { failed++; console.error(`FAIL ${name}\n${error.stack}`); }
  }
  if (failed) { console.error(`${failed} of ${tests.length} failed`); process.exit(1); }
  console.log(`All ${tests.length} Polyend Plug-ins screen tests passed`);
})();
