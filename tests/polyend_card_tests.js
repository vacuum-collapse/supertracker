'use strict';
// Polyend Tracker controller, the Sample Loader's Card source (ui/polyend-pages-browser.js, docs/polyend/CARD_FILES.md):
// the Tracker's own SD card as a fifth Source for a device with Caps.CARD_FILES, folders and audio files with their
// sizes, Preview and Add through a copy to the computer (polyend.cardFetch) with progress on the device, auto-preview
// that waits, cancels and skips large files, and nothing changed for a device without the capability.
const assert = require('node:assert/strict');
const { session, plain, DEVICE } = require('./polyend_fake_device');
const tests = [], test = (name, run) => tests.push({ name, run });

const DEVICE_CARD = { ...DEVICE, fwVersion: '0.2.0', protoMinor: 7, caps: 255 };
const CARD = {
  '/': [{ name: 'Projects', dir: true, size: 0 }, { name: 'Samples', dir: true, size: 0 }, { name: 'readme.txt', dir: false, size: 12 }],
  '/Samples': [{ name: 'Drums', dir: true, size: 0 }, { name: 'bass.WAV', dir: false, size: 90000 }, { name: 'instrument_01.pti', dir: false, size: 4000 }, { name: 'long take.aif', dir: false, size: 8 * 1024 * 1024 },
    { name: 'pad.flac', dir: false, size: 2500000 }, { name: 'project.mt', dir: false, size: 800 }],
  '/Samples/Drums': [{ name: 'hat.mp3', dir: false, size: 700 }, { name: 'kick.wav', dir: false, size: 44144 }]
};
const local = path => `/support/Polyend Card${path}`;

async function open({ device = DEVICE_CARD, setup } = {}) {
  const h = session();
  h.replies['library.roots'] = () => [{ path: '/Lib/Drums', name: 'Drums', available: true }];
  h.replies['library.search'] = () => ({ items: [{ path: '/Lib/Drums/hit.wav', name: 'hit', kind: 'sample' }], total: 1, packs: [] });
  h.replies['polyend.cardList'] = payload => { const entries = CARD[payload.path]; if (!entries) throw new Error(`The Tracker's card has no folder ${payload.path}.`); return { path: payload.path, entries }; };
  h.replies['polyend.cardFetch'] = payload => ({ path: local(payload.path), bytes: 1, cached: false });
  h.replies['polyend.cardCancel'] = () => ({ cancelled: true });
  h.replies['sample.preview'] = () => ({ duration: 2 });
  h.count = command => h.calls.filter(call => call.command === command).length;
  h.payloads = command => plain(h.calls.filter(call => call.command === command).map(call => call.payload));
  h.loads = [];
  h.ST.loadSample = async (path, slot, options) => { h.loads.push(['loadSample', path, slot, plain(options)]); return true; };
  h.ST.loadSampleAsNew = async (path, options) => { h.loads.push(['loadSampleAsNew', path, plain(options)]); return true; };
  if (setup) setup(h);
  const dev = await h.connect({ device });
  const E = h.proto.enums;
  await dev.showScreen(E.Screen.SAMPLE_LOADER);
  await h.settle();
  return { h, dev, E };
}
const rows = dev => dev.lists[0].items.map(item => [item.text, item.right]);
/** Turn the Source option (slot 7) to Card. */
async function toCard(h, dev) {
  await dev.pressSlot(7);
  const at = plain(dev.slot(7).options).indexOf('Card') - dev.slot(7).selected;
  await dev.turn(at); await h.settle();
}

test('Source gets "Card" for a device that can list its card; folders first, audio files with their sizes, nothing else', async () => {
  const { h, dev, E } = await open();
  assert.deepEqual(plain(dev.slot(7).options), ['Samples', 'NKS', 'Plug-ins', 'Kits', 'Card']);
  assert.deepEqual(dev.labels().slice(0, 6), ['Enter|', 'Add next|', 'Preview|', 'Rename|', 'Assign|', 'Delete|'], 'the buttons are the same');
  assert.equal(dev.lists[0].title, 'Samples'); assert.equal(h.count('polyend.cardList'), 0, 'the card is not read until it is chosen');
  await toCard(h, dev);
  assert.equal(dev.slot(7).bottom, 'Card');
  assert.equal(dev.lists[0].title, 'Card');
  // The root: its folders; a text file is not a sample.
  assert.deepEqual(rows(dev), [['Projects', ''], ['Samples', '']]);
  assert.ok(dev.lists[0].items.every(item => item.flags & E.ItemFlags.FOLDER));
  assert.deepEqual(h.payloads('polyend.cardList'), [{ path: '/' }]);
  await dev.selectList(0, 1); await dev.pressSlot(0); await h.settle();
  assert.equal(dev.lists[0].title, 'Card / Samples');
  // Audio files by their endings, whatever the case; the stock instrument and project files are left out.
  assert.deepEqual(rows(dev), [['[..]', ''], ['Drums', ''], ['bass.WAV', '88 KB'], ['long take.aif', '8.0 MB'], ['pad.flac', '2.4 MB']]);
  assert.deepEqual(dev.labels().slice(0, 3), ['Enter|', 'Add next|', 'Preview|']);
  await dev.selectList(0, 1); await dev.pressSlot(0); await h.settle();
  assert.equal(dev.lists[0].title, 'Card / Samples / Drums');
  assert.deepEqual(rows(dev), [['[..]', ''], ['hat.mp3', '1 KB'], ['kick.wav', '43 KB']]);
  // [..] goes back onto the folder it came from; Shift shows no filters here.
  await dev.selectList(0, 0); await dev.pressSlot(0); await h.settle();
  assert.equal(dev.lists[0].title, 'Card / Samples'); assert.equal(dev.lists[0].selected, 1);
  await dev.key(E.Key.SHIFT, { release: false }); await h.settle();
  assert.equal(dev.page.title, 'Sample Loader', 'no filter row for the card');
  await dev.key(E.Key.SHIFT, { state: E.KeyState.RELEASE }); await h.settle();
  // The other sources are as they were.
  await dev.pressSlot(7); await dev.turn(-4); await h.settle();
  assert.equal(dev.lists[0].title, 'Samples'); assert.deepEqual(rows(dev), [['Drums', '']]);
  assert.deepEqual(dev.errors, []);
});

test('a device without the capability has no Card source, and nothing else changes', async () => {
  const { h, dev } = await open({ device: DEVICE });
  assert.deepEqual(plain(dev.slot(7).options), ['Samples', 'NKS', 'Plug-ins', 'Kits']);
  await dev.pressSlot(7); await dev.turn(9); await h.settle();
  assert.equal(dev.slot(7).bottom, 'Kits');
  assert.equal(h.count('polyend.cardList'), 0);
  // A source remembered from a device that had the card falls back to Samples.
  const again = await open({ device: DEVICE, setup: h2 => { h2.PT.pages.stateOf(h2.proto.enums.Screen.SAMPLE_LOADER).source = 'card'; } });
  assert.equal(again.dev.lists[0].title, 'Samples');
});

async function inDrums() {
  const opened = await open();
  const { h, dev } = opened;
  await toCard(h, dev);
  await dev.selectList(0, 1); await dev.pressSlot(0); await h.settle();
  await dev.selectList(0, 1); await dev.pressSlot(0); await h.settle();
  h.PT.prefs.autoPreview = false;
  return opened;
}

test('Add and Add next copy the file to the computer first, then load the local copy like a library sample', async () => {
  const { h, dev } = await inDrums();
  await dev.selectList(0, 2); await h.settle();
  assert.deepEqual(dev.labels().slice(0, 3), ['Add|', 'Add next|', 'Preview|']);
  await dev.pressSlot(1); await h.settle();
  assert.deepEqual(h.payloads('polyend.cardFetch'), [{ path: '/Samples/Drums/kick.wav' }]);
  assert.equal(h.loads.length, 1);
  assert.equal(h.loads[0][1], local('/Samples/Drums/kick.wav'), 'the instrument refers to the copy on the computer');
  // Add into the selected slot: the stock question when it is in use, as for a library sample. The copy is there already.
  await dev.pressSlot(0); await h.settle();
  assert.match(dev.dialogs.at(-1).text, /will be replaced/);
  await dev.send('DIALOG_REPLY', { id: dev.dialogs.at(-1).id, slot: 7 }); await h.settle();
  assert.deepEqual(h.loads.at(-1).slice(0, 3), ['loadSample', local('/Samples/Drums/kick.wav'), h.state.instrument]);
  assert.equal(h.count('polyend.cardFetch'), 1, 'not copied twice');
  // A copy that fails: the reason, and nothing is loaded.
  h.replies['polyend.cardFetch'] = () => { throw new Error('The Tracker could not read /Samples/Drums/hat.mp3 from its card.'); };
  const loads = h.loads.length;
  await dev.selectList(0, 1); await dev.pressSlot(1); await h.settle();
  assert.equal(h.loads.length, loads);
  assert.equal(dev.lastToast(), 'The Tracker could not read /Samples/Drums/hat.mp3 from its card.');
  assert.deepEqual(dev.errors, []);
});

test('Preview copies, then plays the local copy; the progress of a large copy is on the device; release stops', async () => {
  const { h, dev, E } = await inDrums();
  // Back to /Samples for the large files.
  await dev.selectList(0, 0); await dev.pressSlot(0); await h.settle();
  await dev.selectList(0, 4); await h.settle();   // pad.flac, 2.4 MB
  const toasts = dev.toasts.length;
  h.replies['polyend.cardFetch'] = payload => {
    h.emit('polyend.cardProgress', { path: payload.path, state: 'reading', done: 0, total: 0 });
    h.emit('polyend.cardProgress', { path: payload.path, state: 'reading', done: 1250000, total: 2500000 });
    h.emit('polyend.cardProgress', { path: '/other.wav', state: 'reading', done: 1, total: 900000 });
    return { path: local(payload.path), bytes: 2500000, cached: false };
  };
  await dev.pressSlot(2, { hold: true }); await h.settle();
  assert.deepEqual(h.payloads('polyend.cardFetch'), [{ path: '/Samples/pad.flac' }]);
  assert.deepEqual(h.payloads('sample.preview').map(payload => payload.path), [local('/Samples/pad.flac')]);
  const shown = dev.toasts.slice(toasts);
  assert.deepEqual(shown.filter(toast => toast.kind === E.ToastKind.PROGRESS).map(toast => [toast.text, toast.percent]), [['Copying pad.flac', 50]]);
  assert.equal(shown.at(-1).kind, E.ToastKind.HIDE, 'the progress goes when the copy is done');
  assert.ok(dev.lists[0].items[4].flags & E.ItemFlags.PLAYING);
  await dev.releaseSlot(2); await h.settle();
  assert.equal(h.count('sample.stopPreview'), 1);
  // Again: the copy is known, nothing is fetched.
  await dev.pressSlot(2, { hold: true }); await h.settle(); await dev.releaseSlot(2); await h.settle();
  assert.equal(h.count('polyend.cardFetch'), 1); assert.equal(h.count('sample.preview'), 2);
  assert.deepEqual(dev.errors, []);
});

test('auto-preview waits longer for a card file, starts no copy while scrolling, cancels when the selection moves on, and leaves large files to Preview', async () => {
  const { h, dev } = await inDrums();
  h.PT.prefs.autoPreview = true;
  const L = h.PT.pages.loader;
  assert.ok(L.CARD_AUTO_MS > L.AUTO_MS * 3);
  // Scrolling over rows: no copy starts.
  await dev.selectList(0, 1, { gapMs: 100 }); await dev.selectList(0, 2, { gapMs: 100 }); await dev.selectList(0, 1, { gapMs: 100 });
  assert.equal(h.count('polyend.cardFetch'), 0);
  // The selection rests: one copy, then the preview of the local file.
  await h.settle(L.CARD_AUTO_MS + 50);
  assert.deepEqual(h.payloads('polyend.cardFetch'), [{ path: '/Samples/Drums/hat.mp3' }]);
  assert.deepEqual(h.payloads('sample.preview').map(payload => payload.path), [local('/Samples/Drums/hat.mp3')]);
  // A copy that is still running when the selection moves on is cancelled, and its file is not played.
  // (While the host copies, the device reports that the selection moved; the host then ends the copy.)
  h.replies['polyend.cardFetch'] = () => {
    h.emit('polyend.frames', { session: h.sessionId, frames: [h.proto.hex('LIST_SELECT', { pageId: dev.page.pageId, list: 0, index: 0, mods: 0 })] });
    throw new Error("The copy from the Tracker's card was cancelled.");
  };
  const previews = h.count('sample.preview'), cancels = h.count('polyend.cardCancel');
  await dev.selectList(0, 2); await h.settle(L.CARD_AUTO_MS + 50);
  assert.equal(h.count('polyend.cardFetch'), 2);
  assert.equal(h.count('sample.preview'), previews, 'a cancelled copy plays nothing');
  assert.notEqual(dev.lastToast(), "The copy from the Tracker's card was cancelled.", 'and says nothing');
  assert.equal(h.count('polyend.cardCancel'), cancels + 1, 'moving on gives the copy up');
  await dev.selectList(0, 1); await h.settle();
  // A row whose copy is known sounds after the library's short wait.
  const known = h.count('sample.preview');
  await dev.selectList(0, 2, { gapMs: 20 }); await dev.selectList(0, 1, { gapMs: 20 }); await h.settle(L.AUTO_MS + 30);
  assert.equal(h.count('sample.preview'), known + 1); assert.equal(h.count('polyend.cardFetch'), 2);
  // Large files (over 3 MB): resting on one copies nothing; Preview does.
  h.replies['polyend.cardFetch'] = payload => ({ path: local(payload.path), bytes: 1, cached: false });
  await dev.selectList(0, 0); await dev.pressSlot(0); await h.settle();
  const fetches = h.count('polyend.cardFetch');
  await dev.selectList(0, 3); await h.settle(L.CARD_AUTO_MS + 200);   // long take.aif, 8 MB
  assert.equal(h.count('polyend.cardFetch'), fetches);
  await dev.pressSlot(2, { hold: true }); await h.settle(); await dev.releaseSlot(2); await h.settle();
  assert.deepEqual(h.payloads('polyend.cardFetch').at(-1), { path: '/Samples/long take.aif' });
  assert.deepEqual(dev.errors, []);
});

test('a card that cannot be read says so in the page; the list is read again when the screen is entered', async () => {
  const { h, dev, E } = await open({ setup: h => { h.failCard = true; } });
  h.replies['polyend.cardList'] = () => { throw new Error('No SD card in the Tracker. Insert the card and try again.'); };
  await toCard(h, dev);
  assert.equal(dev.text, 'The card could not be read:\nNo SD card in the Tracker. Insert the card and try again.');
  assert.equal(dev.lists[0].total, 0);
  h.replies['polyend.cardList'] = payload => ({ path: payload.path, entries: CARD[payload.path] });
  await dev.showScreen(E.Screen.PATTERN); await dev.showScreen(E.Screen.SAMPLE_LOADER); await h.settle();
  assert.equal(dev.lists[0].title, 'Card'); assert.deepEqual(rows(dev), [['Projects', ''], ['Samples', '']]);
});

(async () => {
  let failed = 0;
  for (const { name, run } of tests) {
    try { await run(); console.log(`PASS ${name}`); } catch (error) { failed++; console.log(`FAIL ${name}`); console.log(error && error.stack || error); }
  }
  if (failed) { console.log(`${failed} of ${tests.length} failed`); process.exit(1); }
  console.log(`All ${tests.length} Polyend card tests passed`);
})();
