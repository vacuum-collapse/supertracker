'use strict';
// Polyend Tracker controller, the page framework (ui/polyend-pages.js, docs/polyend/PAGES.md): PAGE / SLOT_UPDATE
// diffing, option cycling, multi-slot and fine turns, reset, one undo step per jog gesture, list windows, wave
// chunking, stale page ids, the fallback page, screen switching and the per-screen state store. A test page is defined
// on the Config screen (nobody defines it in these tests' harness).
const assert = require('node:assert/strict');
const { session, plain } = require('./polyend_fake_device');
const tests = [], test = (name, run) => tests.push({ name, run });
const names = list => list.map(message => message.$name);

/** A session showing a test page on CONFIG: Tempo (BAR), Swing (VALUE), Mode (OPTIONS), Volume of track 0 and 1, an ACTION. */
async function withPage(build, options) {
  const h = session(), dev = await h.connect();
  const E = h.proto.enums, pages = h.PT.pages;
  h.pressed = [];
  const tempo = pages.param({ key: 'tempo', label: 'Tempo', min: 20, max: 400, step: 1, default: 120, format: v => v.toFixed(1),
    read: p => p.bpm, write: (p, v) => { p.bpm = v; } });
  const swing = pages.param({ key: 'swing', label: 'Swing', min: 0, max: .5, step: .01, default: 0, format: v => String(Math.round(v * 100)),
    read: p => Number(p.swing || 0), write: (p, v) => { p.swing = v; } });
  const mode = pages.param({ key: 'loop', label: 'Loop song', options: [[false, 'Off'], [true, 'On']], default: false,
    read: p => !!p.loopSong, write: (p, v) => { p.loopSong = v; } });
  const vol = track => pages.param({ key: `vol${track}`, label: `Vol ${track + 1}`, min: 0, max: 1.5, step: .01, default: .8,
    read: p => p.tracks[track].volume, write: (p, v) => { p.tracks[track].volume = v; } });
  h.params = { tempo, swing, mode, vol };
  h.state.project.swing = 0; h.state.project.loopSong = false;
  pages.define(E.Screen.CONFIG, build || (ctx => ({ id: 'test', title: 'Test 1/1', rightTitle: ctx.p.name,
    slots: [pages.bar(tempo), pages.value(swing), pages.options(mode), pages.bar(vol(0)), pages.bar(vol(1)), null,
      pages.action('Do', mods => h.pressed.push(mods)), pages.back(() => h.pressed.push('back'))] })), options);
  return { h, dev, E, pages };
}

test('a page goes out as one PAGE (+ SLOT_OPTIONS) when its screen shows; nothing more while nothing changes', async () => {
  const { h, dev, E } = await withPage();
  const mark = dev.log.length;
  await dev.showScreen(E.Screen.CONFIG);
  const sent = names(dev.log.slice(mark)).filter(name => name !== 'PROJECT');
  assert.deepEqual(sent, ['PAGE', 'SLOT_OPTIONS']);
  assert.equal(dev.page.title, 'Test 1/1'); assert.equal(dev.page.rightTitle, h.state.project.name);
  assert.equal(dev.page.screen, E.Screen.CONFIG); assert.equal(dev.page.layout, E.Layout.BARS);
  assert.deepEqual(dev.labels(), [`Tempo|${h.state.project.bpm.toFixed(1)}`, 'Swing|0', 'Loop song|Off', 'Vol 1|0.8', 'Vol 2|0.8', '|', 'Do|', 'Back|']);
  assert.equal(dev.slot(0).kind, E.SlotKind.BAR); assert.equal(dev.slot(1).kind, E.SlotKind.VALUE); assert.equal(dev.slot(6).kind, E.SlotKind.ACTION);
  assert.deepEqual(plain(dev.slot(2).options), ['Off', 'On']); assert.equal(dev.slot(2).selected, 0);
  assert.equal(dev.slot(0).norm, Math.round((h.state.project.bpm - 20) / 380 * 65535));
  const after = dev.log.length;
  h.emit('status', {}); await h.settle(); h.emit('status', {}); await h.settle();
  assert.equal(dev.log.length, after, 'unchanged page: nothing');
  assert.deepEqual(dev.errors, []);
});

test('a change on the Mac reaches the device as SLOT_UPDATE of that slot only; the title as TITLE', async () => {
  const { h, dev, E } = await withPage();
  await dev.showScreen(E.Screen.CONFIG);
  const mark = dev.log.length;
  h.ST.mutate('tempo', p => { p.bpm = 140; }); h.emit('status', {}); await h.settle();
  const updates = dev.sent('SLOT_UPDATE', mark);
  assert.deepEqual(names(dev.log.slice(mark)).filter(name => !['PROJECT', 'TOAST'].includes(name)), ['SLOT_UPDATE']);
  assert.equal(updates[0].slot, 0); assert.equal(dev.slot(0).bottom, '140.0');
  const mark2 = dev.log.length;
  h.ST.mutate('rename', p => { p.name = 'Renamed'; }); h.emit('status', {}); await h.settle();
  assert.deepEqual(names(dev.log.slice(mark2)).filter(name => !['PROJECT', 'TOAST'].includes(name)), ['TITLE']);
  assert.equal(dev.page.rightTitle, 'Renamed');
});

test('a turn edits the project; the jog gesture is one undo step; Shift turns a tenth; a new gesture is a new step', async () => {
  const { h, dev, E } = await withPage();
  await dev.showScreen(E.Screen.CONFIG);
  const bpm = h.state.project.bpm;
  dev.focus = 0;
  await dev.turn(2); await dev.turn(3);
  assert.equal(h.state.project.bpm, bpm + 5);
  assert.deepEqual(h.undoLabels(), ['Tracker: tempo']);
  assert.equal(dev.slot(0).bottom, (bpm + 5).toFixed(1));
  await dev.turn(1, { shift: true });
  assert.equal(Number(h.state.project.bpm.toFixed(6)), bpm + 5.1, 'Shift: a tenth of the step');
  assert.equal(h.undoLabels().length, 1, 'same gesture');
  await dev.turn(-1, { gesture: 99 });
  assert.equal(h.undoLabels().length, 2, 'new gesture number: new undo step');
  h.advance(900);
  await dev.turn(-1, { gesture: 99 });
  assert.equal(h.undoLabels().length, 3, 'more than 800 ms later: new step');
});

test('several held slots turn together in one undo step; the range clamps; integer/options step one per detent', async () => {
  const { h, dev, E } = await withPage();
  await dev.showScreen(E.Screen.CONFIG);
  h.state.project.tracks[0].volume = .5; h.state.project.tracks[1].volume = 1.45;
  await dev.turn(10, { slots: [3, 4], gesture: 7 });
  assert.equal(h.state.project.tracks[0].volume, .6); assert.equal(h.state.project.tracks[1].volume, 1.5, 'clamped at max');
  assert.deepEqual(h.undoLabels(), ['Tracker: vol 1, vol 2']);
  assert.equal(dev.slot(3).bottom, '0.6'); assert.equal(dev.slot(4).bottom, '1.5');
  // Options: one per detent, clamped without wrap.
  await dev.turn(5, { slots: [2], gesture: 8 });
  assert.equal(h.state.project.loopSong, true);
  await dev.turn(1, { slots: [2], gesture: 8 });
  assert.equal(h.state.project.loopSong, true, 'no wrap without mods bit 7');
  assert.equal(h.undoLabels().length, 2, 'an unchanged value makes no undo step');
});

test('an OPTIONS slot pressed again cycles with wrap; SLOT_OPTIONS goes out only when the selection changes', async () => {
  const { h, dev, E } = await withPage();
  await dev.showScreen(E.Screen.CONFIG);
  const mark = dev.log.length;
  await dev.pressSlot(2);
  assert.equal(dev.focus, 2); assert.equal(dev.log.length, mark, 'focus is local');
  await dev.pressSlot(2);
  assert.equal(h.state.project.loopSong, true); assert.equal(dev.slot(2).selected, 1); assert.equal(dev.slot(2).bottom, 'On');
  await dev.pressSlot(2);
  assert.equal(h.state.project.loopSong, false, 'wrapped'); assert.equal(dev.slot(2).selected, 0);
  assert.equal(dev.sent('SLOT_OPTIONS', mark).length, 2);
  assert.equal(dev.sent('PAGE', mark).length, 0);
});

test('reset (Delete) sets the defaults of the selected slots in one undo step; ACTION presses reach the page', async () => {
  const { h, dev, E } = await withPage();
  await dev.showScreen(E.Screen.CONFIG);
  h.ST.mutate('x', p => { p.bpm = 150; p.tracks[0].volume = .2; }); h.state.undo = [];
  await dev.resetParam({ slots: [0, 3] });
  assert.equal(h.state.project.bpm, 120); assert.equal(h.state.project.tracks[0].volume, .8);
  assert.deepEqual(h.undoLabels(), ['Tracker: reset tempo, vol 1']);
  await dev.resetParam({ slots: [0] });
  assert.equal(h.undoLabels().length, 1, 'already at the default: no step');
  await dev.pressSlot(6, { mods: E.Mods.SHIFT });
  await dev.pressSlot(7);
  assert.deepEqual(plain(h.pressed), [E.Mods.SHIFT, 'back']);
});

test('messages for another pageId are ignored; a new page for a new object gets a new pageId', async () => {
  const { h, dev, E, pages } = await withPage(ctx => ({ id: `test:${ctx.app.track}`, title: `Track ${ctx.app.track}`,
    slots: [pages.bar(h.params.vol(ctx.app.track))] }));
  await dev.showScreen(E.Screen.CONFIG);
  const first = dev.page.pageId, volume = h.state.project.tracks[0].volume;
  await dev.sendStale('PARAM_TURN', { slotMask: 1, delta: 5, mods: 0, gesture: 3 });
  await dev.sendStale('PARAM_RESET', { slotMask: 1 });
  assert.equal(h.state.project.tracks[0].volume, volume); assert.deepEqual(h.undoLabels(), []);
  h.state.track = 1; h.emit('status', {}); await h.settle();
  assert.notEqual(dev.page.pageId, first); assert.equal(dev.page.title, 'Track 1');
  // A turn the device sent for the old page before it saw the new one is dropped.
  await dev.send('PARAM_TURN', { pageId: first, slotMask: 1, delta: 5, mods: 0, gesture: 3 });
  assert.equal(h.state.project.tracks[1].volume, .8); assert.equal(h.state.project.tracks[0].volume, volume);
  assert.equal(pages.pageIdOf('test:0'), first, 'the same id string keeps its number');
});

test('a screen without a page definition shows the fallback page; local screens get no page; switching resends', async () => {
  const { h, dev, E, pages } = await withPage();
  // The real Master and File pages are loaded too: a builder that returns nothing gets the fallback page.
  pages.define(E.Screen.MASTER, () => null); pages.define(E.Screen.FILE, () => null);
  await dev.showScreen(E.Screen.MASTER);
  assert.equal(dev.page.title, 'Master'); assert.equal(dev.text, 'Not available yet');
  assert.ok(dev.slots.every(slot => slot.kind === E.SlotKind.EMPTY));
  await dev.showScreen(E.Screen.FILE); assert.equal(dev.page.title, 'File');
  const mark = dev.log.length;
  await dev.showScreen(E.Screen.PATTERN);
  h.ST.mutate('tempo', p => { p.bpm = 99; }); h.emit('status', {}); await h.settle();
  assert.deepEqual(names(dev.log.slice(mark)).filter(name => ['PAGE', 'SLOT_UPDATE', 'PAGE_TEXT', 'TITLE'].includes(name)), [], 'a local screen costs nothing');
  await dev.showScreen(E.Screen.CONFIG);
  assert.equal(dev.sent('PAGE', mark).length, 1); assert.equal(dev.slot(0).bottom, '99.0');
  await dev.showScreen(E.Screen.MASTER); await dev.showScreen(E.Screen.CONFIG);
  assert.equal(dev.sent('PAGE', mark).length, 3, 'coming back sends the page again');
  assert.deepEqual(dev.errors, []);
});

test('sub-pages: More and the screen key pressed again page through; the state store keeps the page; DOTS and indexes', async () => {
  const { h, dev, E, pages } = await withPage(ctx => {
    const page = ctx.page(3);
    return { id: `sub:${page}`, title: `Sub ${page + 1}/3`, pageIndex: page, pageCount: 3, slots: [pages.bar(h.params.tempo), null, null, null, null, null, null, ctx.more(3)] };
  });
  await dev.showScreen(E.Screen.CONFIG);
  assert.equal(dev.page.title, 'Sub 1/3'); assert.ok(dev.slot(7).flags & E.SlotFlags.DOTS);
  assert.equal(dev.page.pageIndex, 0); assert.equal(dev.page.pageCount, 3);
  await dev.pressSlot(7);
  assert.equal(dev.page.title, 'Sub 2/3'); assert.equal(dev.page.pageIndex, 1);
  await dev.showScreen(E.Screen.CONFIG);
  assert.equal(dev.page.title, 'Sub 3/3', 'the Config key again: next page');
  await dev.showScreen(E.Screen.CONFIG);
  assert.equal(dev.page.title, 'Sub 1/3', 'wraps');
  await dev.pressSlot(7); await dev.showScreen(E.Screen.MASTER); await dev.showScreen(E.Screen.CONFIG);
  assert.equal(dev.page.title, 'Sub 2/3', 'kept while away');
  assert.equal(pages.stateOf(E.Screen.CONFIG).page, 1);
  // A project load resets the state the page keeps about project objects, but not the sub-page (keep: ['page']).
  pages.stateOf(E.Screen.CONFIG).selectedThing = 5;
  h.emit('project.loaded', {}); await h.settle();
  assert.equal(pages.stateOf(E.Screen.CONFIG).selectedThing, undefined); assert.equal(pages.stateOf(E.Screen.CONFIG).page, 1);
});

test('More with Shift goes back a page; more pages than dots fit show "n/N" under More instead of dots', async () => {
  const { h, dev, E, pages } = await withPage(ctx => {
    const count = ctx.state.count || 3, page = ctx.page(count);
    return { id: `sub:${count}:${page}`, title: `Sub ${page + 1}/${count}`, pageIndex: page, pageCount: count,
      slots: [pages.bar(h.params.tempo), null, null, null, null, null, null, ctx.more(count)] };
  });
  await dev.showScreen(E.Screen.CONFIG);
  await dev.pressSlot(7, { mods: E.Mods.SHIFT });
  assert.equal(dev.page.title, 'Sub 3/3', 'Shift + More from the first page wraps to the last');
  await dev.pressSlot(7, { mods: E.Mods.SHIFT });
  assert.equal(dev.page.title, 'Sub 2/3', 'Shift + More: the previous page');
  await dev.pressSlot(7);
  assert.equal(dev.page.title, 'Sub 3/3', 'More: the next page');
  assert.ok(dev.slot(7).flags & E.SlotFlags.DOTS, 'three pages: dots');
  assert.equal(dev.slot(7).bottom, '');
  // Six pages still fit as dots; seven do not.
  pages.stateOf(E.Screen.CONFIG).count = 6; pages.stateOf(E.Screen.CONFIG).page = 0; pages.invalidate(); await h.settle();
  assert.ok(dev.slot(7).flags & E.SlotFlags.DOTS, 'six pages: dots');
  pages.stateOf(E.Screen.CONFIG).count = 20; pages.stateOf(E.Screen.CONFIG).page = 0; pages.invalidate(); await h.settle();
  assert.equal(dev.page.pageCount, 20);
  assert.equal(dev.slot(7).flags & E.SlotFlags.DOTS, 0, 'twenty pages: no dots');
  assert.equal(dev.slot(7).bottom, '1/20', 'the page number under More');
  await dev.pressSlot(7);
  assert.equal(dev.slot(7).bottom, '2/20');
  await dev.pressSlot(7, { mods: E.Mods.SHIFT }); await dev.pressSlot(7, { mods: E.Mods.SHIFT });
  assert.equal(dev.slot(7).bottom, '20/20', 'back past the first page wraps');
});

test('undo / redo is not a project load: the page state is kept and only the changed slot goes out (no PAGE)', async () => {
  const { h, dev, E, pages } = await withPage();
  await dev.showScreen(E.Screen.CONFIG);
  pages.stateOf(E.Screen.CONFIG).selectedThing = 5;
  await dev.turn(3, { slots: [0], gesture: 3 });
  const bpm = h.state.project.bpm, mark = dev.log.length;
  h.app.applyUndo(); await h.settle();
  assert.equal(h.state.project.bpm, bpm - 3);
  assert.equal(pages.stateOf(E.Screen.CONFIG).selectedThing, 5, 'kept');
  assert.equal(dev.sent('PAGE', mark).length, 0, 'no new PAGE');
  assert.deepEqual(dev.sent('SLOT_UPDATE', mark).map(message => message.slot), [0]);
  assert.equal(dev.slot(0).bottom, (bpm - 3).toFixed(1));
  h.app.applyUndo(true); await h.settle();
  assert.equal(dev.slot(0).bottom, bpm.toFixed(1)); assert.equal(dev.sent('PAGE', mark).length, 0);
  assert.deepEqual(dev.errors, []);
});

test('options: at most 32 per slot and 128 per page; later slots are cut around their selection, warned once per page', async () => {
  const many = (key, count, at) => ({ key, label: key, options: Array.from({ length: count }, (_, i) => [i, `${key} ${i}`]), default: 0, read: () => at, write() {} });
  const warnings = [];
  const { h, dev, E, pages } = await withPage(() => ({ id: 'options', title: 'Options',
    slots: [pages.options(many('a', 40, 35)), pages.options(many('b', 32, 0)), pages.options(many('c', 32, 1)), pages.options(many('d', 32, 30)), pages.options(many('e', 32, 20))] }));
  const original = console.warn; console.warn = (...args) => { warnings.push(args.join(' ')); };
  try {
    await dev.showScreen(E.Screen.CONFIG);
    // a: 40 options, 32 kept around the selection (35).
    assert.equal(dev.slot(0).options.length, 32); assert.equal(dev.slot(0).options[dev.slot(0).selected], 'a 35');
    assert.equal(dev.slot(1).options.length, 32); assert.equal(dev.slot(2).options.length, 32);
    // 96 used; d gets the 32 left but one (kept for e's selection); e gets its selection only.
    assert.equal(dev.slot(3).options.length, 31); assert.equal(dev.slot(3).options[dev.slot(3).selected], 'd 30');
    assert.deepEqual(plain(dev.slot(4).options), ['e 20']); assert.equal(dev.slot(4).selected, 0);
    const total = [0, 1, 2, 3, 4].reduce((sum, i) => sum + dev.slot(i).options.length, 0);
    assert.equal(total, h.proto.limits.maxOptionsPerPage);
    h.emit('status', {}); await h.settle(); pages.invalidate(); await h.settle();
    assert.equal(warnings.filter(text => /more than 128 options/.test(text)).length, 1, 'warned once');
  } finally { console.warn = original; }
  assert.deepEqual(dev.errors, []);
});

test('a changed slot structure resends PAGE with the same pageId; spans mark covered slots CONTINUED', async () => {
  const { h, dev, E, pages } = await withPage(ctx => ({ id: 'span', title: 'Span',
    slots: ctx.state.wide ? [{ ...pages.options(h.params.mode), span: 2, arrows: true }, null, pages.bar(h.params.tempo)] : [pages.bar(h.params.tempo)] }));
  await dev.showScreen(E.Screen.CONFIG);
  const id = dev.page.pageId, mark = dev.log.length;
  pages.stateOf(E.Screen.CONFIG).wide = true; pages.invalidate(); await h.settle();
  assert.equal(dev.sent('PAGE', mark).length, 1); assert.equal(dev.page.pageId, id);
  assert.equal(dev.slot(0).span, 2); assert.ok(dev.slot(0).flags & E.SlotFlags.ARROWS); assert.ok(dev.slot(1).flags & E.SlotFlags.CONTINUED);
  assert.deepEqual(plain(dev.slot(0).options), ['Off', 'On']);
  // ARROWS: the right button of a focused span-2 slot is +1, the left one -1.
  dev.focus = 0;
  await dev.pressSlot(1); assert.equal(h.state.project.loopSong, true);
  await dev.pressSlot(0); assert.equal(h.state.project.loopSong, false);
  // A turn for the covered slot goes to the slot that covers it.
  await dev.turn(1, { slots: [1], gesture: 40 }); assert.equal(h.state.project.loopSong, true);
});

test('lists: LIST_INFO, the window around the selection pushed in chunks of 24, LIST_WINDOW answered, changes pushed, select', async () => {
  let items = Array.from({ length: 200 }, (_, i) => `Item ${i}`);
  const { h, dev, E, pages } = await withPage(ctx => ({ id: 'list', layout: 3, title: 'List',
    lists: [{ list: 0, slotStart: 0, slotSpan: 3, flags: 1, title: 'Things', total: items.length, selected: ctx.state.lists?.[0] ?? 100,
      items: (start, count) => items.slice(start, start + count).map(text => ({ text, right: 'r' })) }],
    slots: [null, null, null, pages.bar(h.params.tempo)] }));
  await dev.showScreen(E.Screen.CONFIG);
  const list = dev.lists[0];
  assert.equal(list.total, 200); assert.equal(list.selected, 100); assert.equal(list.title, 'Things'); assert.equal(list.slotSpan, 3);
  assert.equal(dev.slot(0).kind, E.SlotKind.LIST); assert.equal(dev.slot(0).span, 3); assert.ok(dev.slot(1).flags & E.SlotFlags.CONTINUED);
  const pushed = dev.sent('LIST_ITEMS');
  assert.ok(pushed.every(message => message.items.length <= 24));
  assert.equal(pushed.reduce((n, message) => n + message.items.length, 0), 48, 'a 48-item window');
  assert.ok(pushed[0].start <= 100 && pushed.at(-1).start + pushed.at(-1).items.length > 100, 'around the selection');
  assert.equal(list.items[100].text, 'Item 100');
  let mark = dev.log.length;
  await dev.requestWindow(0, 152, 48);
  const answer = dev.sent('LIST_ITEMS', mark);
  assert.deepEqual(answer.map(message => message.start), [152, 176]);
  assert.equal(list.items[199].text, 'Item 199'); assert.ok(answer.every(message => message.items.length <= 24));
  mark = dev.log.length;
  h.emit('status', {}); await h.settle();
  assert.equal(dev.sent('LIST_ITEMS', mark).length, 0, 'unchanged: nothing');
  items = items.map((text, i) => i === 160 ? 'Changed' : text);
  pages.invalidate(); await h.settle();
  const changed = dev.sent('LIST_ITEMS', mark);
  assert.deepEqual(changed.map(message => message.start), [152, 176], 'PAGE resent (invalidate) and the window again');
  assert.equal(list.items[160].text, 'Changed');
  mark = dev.log.length;
  items = items.map((text, i) => i === 180 ? 'Again' : text);
  h.emit('status', {}); await h.settle();
  assert.deepEqual(dev.sent('LIST_ITEMS', mark).map(message => message.start), [176], 'only the changed chunk');
  await dev.selectList(0, 42);
  assert.equal(pages.stateOf(E.Screen.CONFIG).lists[0], 42);
  assert.equal(dev.lists[0].selected, 42);
  assert.deepEqual(dev.errors, []);
});

test('OVER_SLOTS lists: no LIST slot, the page keeps its ACTIONs under them, the device focuses the list and the jog moves it', async () => {
  const items = Array.from({ length: 30 }, (_, i) => `File ${i}`);
  const { h, dev, E, pages } = await withPage(ctx => ({ id: 'over', layout: E.Layout.BROWSER, title: 'Browser',
    lists: [{ list: 0, slotStart: 0, slotSpan: 3, overSlots: true, title: 'Files', total: items.length, selected: ctx.state.lists?.[0] ?? 2,
      items: (start, count) => items.slice(start, start + count).map(text => ({ text })) },
    { list: 1, slotStart: 4, slotSpan: 2, flags: E.ListFlags.OVER_SLOTS, title: 'Other', total: 3, selected: 0, items: () => [{ text: 'a' }, { text: 'b' }, { text: 'c' }] }],
    slots: [pages.action('Enter', () => h.pressed.push('enter')), pages.action('Add next'), pages.action('Preview'), pages.bar(h.params.tempo)] }));
  await dev.showScreen(E.Screen.CONFIG);
  assert.ok(dev.lists[0].flags & E.ListFlags.OVER_SLOTS); assert.ok(dev.lists[1].flags & E.ListFlags.OVER_SLOTS);
  assert.deepEqual(dev.labels().slice(0, 3), ['Enter|', 'Add next|', 'Preview|'], 'the page\'s own slots stay');
  assert.ok(dev.slots.every(slot => slot.kind !== E.SlotKind.LIST && !(slot.flags & E.SlotFlags.CONTINUED)), 'no LIST slot, nothing covered');
  await dev.pressSlot(0); assert.deepEqual(h.pressed, ['enter']);
  // Left / Right: list 0 (column 0), Tempo (column 3), list 1 (column 4).
  assert.deepEqual(plain(dev.focusOrder()), [{ list: 0 }, { slot: 3 }, { list: 1 }]);
  await dev.focusList(0); await dev.turn(3);
  assert.equal(pages.stateOf(E.Screen.CONFIG).lists[0], 5); assert.equal(dev.lists[0].selected, 5);
  await dev.right(); assert.equal(dev.focus, 3);
  const bpm = h.state.project.bpm; await dev.turn(1); assert.equal(h.state.project.bpm, bpm + 1);
  await dev.right(); assert.equal(dev.listFocus, 1); await dev.turn(1); assert.equal(pages.stateOf(E.Screen.CONFIG).lists[1], 1);
  assert.deepEqual(dev.errors, []);
});

test('SLOT_METERS: after PAGE for METER_BAR slots (slot meter or page meters), again when the mapping changes, never for other pages', async () => {
  const MS = require('./polyend_fake_device').proto.enums.MeterSource;
  const { h, dev, E, pages } = await withPage(ctx => ({ id: 'mixer', layout: E.Layout.MIXER, title: 'Mixer',
    slots: [0, 1, 2].map(i => pages.meter(h.params.vol(i), { meter: (ctx.state.bank || 0) * 3 + i })).concat([null, null, null,
      { kind: 'meter_bar', top: 'L', meter: 'masterLeft' }, { kind: 'meter_bar', top: 'R' }]),
    meters: [null, null, null, null, null, null, null, 'masterRight'] }));
  await dev.showScreen(E.Screen.CONFIG);
  const names = dev.log.map(message => message.$name);
  assert.ok(names.indexOf('SLOT_METERS') > names.lastIndexOf('PAGE'), 'after the PAGE');
  assert.deepEqual(dev.meters, [0, 1, 2, MS.NONE, MS.NONE, MS.NONE, MS.MASTER_LEFT, MS.MASTER_RIGHT]);
  let mark = dev.log.length;
  h.emit('status', {}); await h.settle();
  assert.equal(dev.sent('SLOT_METERS', mark).length, 0, 'unchanged: nothing');
  pages.stateOf(E.Screen.CONFIG).bank = 1; h.emit('status', {}); await h.settle();
  assert.equal(dev.sent('SLOT_METERS', mark).length, 1); assert.deepEqual(dev.meters.slice(0, 3), [3, 4, 5]);
  mark = dev.log.length;
  pages.invalidate(); await h.settle();
  assert.deepEqual(dev.sent('SLOT_METERS', mark).length, 1, 'again after every PAGE');
  // A page without METER_BAR slots sends none.
  pages.define(E.Screen.CONFIG, () => ({ id: 'plain', slots: [pages.bar(h.params.tempo)] }));
  mark = dev.log.length; await h.settle();
  assert.equal(dev.sent('SLOT_METERS', mark).length, 0); assert.equal(dev.meters, null);
  assert.deepEqual(dev.errors, []);
});

test('turned(): a slot hears about every turn that reaches it; stepper: a param\'s own stepping', async () => {
  const heard = [];
  const ms = pages => pages.param({ key: 'ms', label: 'Time', min: 1, max: 3500, read: p => p.delayMs ?? 90, write: (p, v) => { p.delayMs = v; },
    stepper: (v, d) => v + d * (v < 100 ? 1 : v < 500 ? 10 : 30) });
  const { h, dev, E } = await withPage((ctx, pages = ctx.pages) => ({ id: 'turned', slots: [pages.bar(ms(pages), { turned: (delta, mods, gesture) => heard.push([delta, gesture]) })] }));
  await dev.showScreen(E.Screen.CONFIG);
  await dev.turn(5, { gesture: 9 }); await dev.turn(10, { gesture: 9 });
  assert.equal(h.state.project.delayMs, 105);
  assert.deepEqual(plain(heard), [[5, 9], [10, 9]]);
  assert.equal(h.undoLabels().length, 1, 'one gesture, one step');
});

test('wave: 600 points split to fit the payload limit, markers, WAVE_REQ resends, a Promise is sent when it resolves', async () => {
  let calls = 0, view = { start: 0, end: 1 }, later = null;
  const data = () => { calls++; return Int8Array.from({ length: 1200 }, (_, i) => (i % 2 ? 1 : -1) * (i % 100)); };
  const { h, dev, E } = await withPage(ctx => ({ id: 'wave', layout: 2, flags: 8, title: 'Wave',
    wave: { key: 'sample-a', start: view.start, end: view.end, data: later ? () => later : data, markers: [{ kind: 1, pos: .25 }, { kind: 2, pos: 1 }] } }));
  await h.connect({ device: { ...require('./polyend_fake_device').DEVICE, maxPayload: 512 } });
  await dev.showScreen(E.Screen.CONFIG);
  const waves = dev.sent('WAVE_DATA');
  assert.equal(waves.length, Math.ceil(600 / Math.floor((512 - 14) / 2)));
  assert.ok(waves.every(message => message.data.length + 14 <= 512));
  assert.equal(dev.wave.received, 600); assert.equal(dev.wave.data[3], 3); assert.equal(dev.wave.data[2], -2);
  assert.equal(dev.wave.end, 16777216);
  assert.deepEqual(plain(dev.markers), [{ kind: 1, pos: 4194304 }, { kind: 2, pos: 16777216 }]);
  let mark = dev.log.length;
  h.emit('status', {}); await h.settle();
  assert.equal(dev.sent('WAVE_DATA', mark).length, 0); assert.equal(calls, 1, 'no new view: no data');
  await dev.requestWave();
  assert.equal(dev.sent('WAVE_DATA', mark).length, waves.length); assert.equal(dev.sent('WAVE_MARKERS', mark).length, 1);
  mark = dev.log.length;
  view = { start: .5, end: .75 }; h.emit('status', {}); await h.settle();
  assert.equal(dev.wave.start, 8388608); assert.equal(dev.wave.end, 12582912);
  let resolve; later = new Promise(r => { resolve = r; });
  view = { start: 0, end: .5 }; h.emit('status', {}); await h.settle();
  mark = dev.log.length;
  resolve(new Array(1200).fill(5)); await h.settle(); h.emit('status', {}); await h.settle();
  assert.equal(dev.sent('WAVE_DATA', mark).length, waves.length); assert.equal(dev.wave.data[0], 5); assert.equal(dev.wave.end, 8388608);
  assert.deepEqual(dev.errors, []);
});

test('PAGE_TEXT keeps line breaks; KEY and PAD reach the page; a failing builder shows an error page', async () => {
  const keys = [];
  const { h, dev, E, pages } = await withPage(ctx => {
    if (ctx.state.fail) throw new Error('boom');
    return { id: 'text', layout: 6, title: 'Text', text: 'Line one\r\nLine two', text2: 'x', key: (key, state, mods) => keys.push([key, state, mods]), pad: pad => keys.push(['pad', pad]) };
  });
  await dev.showScreen(E.Screen.CONFIG);
  assert.equal(dev.text, 'Line one\nLine two'); assert.equal(dev.text2, 'x');
  await dev.key(E.Key.INSERT, { mods: E.Mods.SHIFT });
  await dev.pad(12);
  assert.deepEqual(plain(keys), [[E.Key.INSERT, 1, 1], [E.Key.INSERT, 0, 1], ['pad', 12]]);
  pages.stateOf(E.Screen.CONFIG).fail = true; pages.invalidate(); await h.settle();
  assert.match(dev.text, /This page failed: boom/);
});

/** A BROWSER test page on CONFIG: an OVER_SLOTS list over 0-2 and one over 3-5, a BAR at 6, a METER_BAR at 7; slot 0
    shows ctx.focus; `id` from h.pageId. */
async function focusPage({ reportsFocus }) {
  const h = session(); h.dev.reportsFocus = reportsFocus;
  const dev = await h.connect();
  const E = h.proto.enums, pages = h.PT.pages, LF = E.ListFlags;
  h.pageId = 'focus-a'; h.seen = []; h.focusCalls = [];
  const tempo = pages.param({ key: 'tempo', label: 'Tempo', min: 20, max: 400, step: 1, default: 120, read: p => p.bpm, write: (p, v) => { p.bpm = v; } });
  const swing = pages.param({ key: 'swing', label: 'Swing', min: 0, max: .5, step: .01, default: 0, read: p => Number(p.swing || 0), write: (p, v) => { p.swing = v; } });
  pages.define(E.Screen.CONFIG, ctx => {
    h.seen.push(ctx.focus);
    const f = ctx.focus, where = !f ? 'none' : f.list !== null ? `list ${f.list}` : `slot ${f.slot}`;
    return { id: h.pageId, layout: E.Layout.BROWSER, title: 'Focus',
      slots: [pages.action('Act', () => {}, { bottom: `${where}${f ? ' ' + f.source : ''}` }), null, null, null, null, null, pages.bar(tempo), pages.meter(swing)],
      lists: [0, 1].map(list => ({ list, slotStart: list * 3, slotSpan: 3, flags: LF.OVER_SLOTS, title: `L${list}`, total: 4, selected: 0, items: (s, c) => Array.from({ length: c }, (_, i) => ({ text: `i${s + i}` })), select: () => {} })),
      focus: focus => h.focusCalls.push(focus) };
  });
  await dev.showScreen(E.Screen.CONFIG); await h.settle();
  return { h, dev, E, pages };
}

test('FOCUS (firmware 0.1.1): kept per page, passed to the builder as ctx.focus, labels follow without a new PAGE; stale ones dropped; cleared on a new page id', async () => {
  const { h, dev, E, pages } = await focusPage({ reportsFocus: true });
  assert.deepEqual(plain(dev.focusSent()[0]), { pageId: dev.page.pageId, slot: 6, list: 255 }, 'the new page reported its focus');
  assert.equal(dev.slot(0).bottom, 'slot 6 device'); assert.equal(pages.focusReported, true);
  const pagesBefore = dev.sent('PAGE').length;
  await dev.focusList(1);
  assert.deepEqual(plain(pages.focus), { pageId: dev.page.pageId, slot: null, list: 1, source: 'device' });
  assert.equal(dev.slot(0).bottom, 'list 1 device'); assert.equal(dev.sent('PAGE').length, pagesBefore, 'SLOT_UPDATE, no PAGE');
  assert.equal(plain(h.focusCalls.at(-1)).list, 1, 'the page heard focus()');
  // The device's FOCUS wins over later input on the same page (it reports every move).
  await dev.selectList(0, 2);
  assert.equal(pages.focus.list, 1);
  await dev.sendStale('FOCUS', { slot: 6, list: 255 });
  assert.equal(pages.focus.list, 1, 'a FOCUS for another pageId is dropped');
  // A new page id: nothing known until the device reports.
  h.pageId = 'focus-b'; pages.invalidate();
  await h.settle();
  assert.equal(dev.page.pageId, h.PT.pages.pageIdOf('focus-b'));
  assert.equal(h.seen.some(f => f === null), true, 'built with ctx.focus null for the new page before its FOCUS');
  assert.deepEqual(plain(pages.focus), { pageId: dev.page.pageId, slot: 6, list: null, source: 'device' }, 'then its own FOCUS');
  await dev.right();
  assert.deepEqual(plain(pages.focus), { pageId: dev.page.pageId, slot: 7, list: null, source: 'device' });
  assert.deepEqual(dev.errors, []);
});

test('no FOCUS (firmware 0.1.0): ctx.focus falls back to the last LIST_SELECT list or PARAM_TURN / METER_BAR slot; an ACTION press does not count', async () => {
  const { h, dev, E, pages } = await focusPage({ reportsFocus: false });
  assert.equal(pages.focus, null); assert.equal(dev.slot(0).bottom, 'none'); assert.equal(pages.focusReported, false);
  await dev.focusList(1);
  assert.equal(pages.focus, null, '0.1.0 tells nothing about a focus move');
  await dev.selectList(1, 2);
  assert.deepEqual(plain(pages.focus), { pageId: dev.page.pageId, slot: null, list: 1, source: 'fallback' });
  assert.equal(dev.slot(0).bottom, 'list 1 fallback');
  await dev.pressSlot(0);
  assert.equal(pages.focus.list, 1, 'an ACTION press keeps it');
  dev.focus = 6; dev.listFocus = -1; await dev.turn(1);
  assert.deepEqual(plain(pages.focus), { pageId: dev.page.pageId, slot: 6, list: null, source: 'fallback' });
  await dev.pressSlot(7);
  assert.equal(pages.focus.slot, 7, 'a METER_BAR press moves the frame there');
  await dev.selectList(0, 1);
  assert.equal(pages.focus.list, 0, 'whichever came last');
  await dev.sendStale('LIST_SELECT', { list: 1, index: 0, mods: 0 });
  assert.equal(pages.focus.list, 0, 'stale input does not move it');
  h.pageId = 'focus-c'; pages.invalidate(); await h.settle();
  assert.equal(pages.focus, null, 'a new page id starts with nothing');
  assert.equal(dev.slot(0).bottom, 'none');
});

(async () => {
  let failed = 0;
  for (const { name, run } of tests) {
    try { await run(); console.log(`PASS ${name}`); } catch (error) { failed++; console.error(`FAIL ${name}\n${error.stack}`); }
  }
  if (failed) { console.error(`${failed} of ${tests.length} failed`); process.exit(1); }
  console.log(`All ${tests.length} Polyend page framework tests passed`);
})();
