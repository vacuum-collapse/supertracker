'use strict';
// The AI sample list in the app's browser (ui/browser.js; set by STAgent showSamples as ST.state.sampleList): the chip,
// the results restricted to the list in its order with notes, back to browsing and again, and tune applied on load.
// Real app, browser and loaders on a synthetic bridge (as tests/browser_destinations_tests.js).
const assert = require('node:assert/strict');
const web = require('./helpers/web');
const { harness: appHarness } = require('./helpers/studio-session');
const copy = x => JSON.parse(JSON.stringify(x)), tests = [], test = (name, fn) => tests.push({ name, fn });
const sample = name => ({ path: `/${name}.wav`, name, kind: 'sample', available: true });
const LIST = { id: 1, title: 'Guitar loops', items: [
  { path: '/Else/riff.wav', note: '+1 st · 140', tune: 1, row: { id: '/Else/riff.wav', path: '/Else/riff.wav', name: 'riff', kind: 'sample', pack: 'Else', tags: [] } },
  { path: '/Lib/Gtr.wav', note: 'F minor · 146', row: { id: '/Lib/Gtr.wav', path: '/Lib/Gtr.wav', name: 'Gtr 03', kind: 'sample', pack: 'Strings', bpm: 146, key: 'F minor', tags: ['Guitar'] } }] };
async function browser() {
  const h = appHarness(); h.S.state.view = 'browser'; h.S.state.library = { items: [], query: '', selected: 0 };
  h.handlers.set('library.search', () => ({ items: [sample('Kick'), sample('Snare')], total: 2 }));
  web.load(h.context, 'browser.js'); h.B = h.window.STBrowser; await h.B.search();
  h.searches = () => h.calls.filter(call => call.command === 'library.search').length;
  h.paths = () => copy(h.S.state.library.items.map(item => item.path));
  return h;
}

test('a list shown with open: the browser view, exactly its files in order with notes, a removable chip; no search', async () => {
  const h = await browser(); h.S.state.view = 'pattern';
  const searches = h.searches();
  h.S.state.sampleList = copy(LIST); h.B.sampleListChanged({ open: true });
  assert.equal(h.S.state.view, 'browser');
  assert.deepEqual(h.paths(), ['/Else/riff.wav', '/Lib/Gtr.wav']);
  assert.equal(h.searches(), searches, 'the list needs no library search');
  const html = h.B.render();
  assert.match(html, /id="browser-ai-list-remove"[^>]*><span>AI list: Guitar loops · 2 sounds<\/span>/);
  assert.match(html, /<strong>riff<\/strong><small><span class="browser-ai-note">\+1 st · 140<\/span><\/small>/);
  assert.match(html, /<strong>Gtr 03<\/strong><small><span class="browser-ai-note">F minor · 146<\/span>/);
  assert.match(html, /2 sounds?.*· AI list|1–2 of 2 · AI list/);
  // The query and filters are not applied, so their chips are not shown.
  h.S.state.library.query = 'kick'; assert.doesNotMatch(h.B.render(), /Text: kick/);
});

test('removing the chip browses again (the list stays, ↺ shows it); typing a search leaves it too; clearing removes the chip', async () => {
  const h = await browser();
  h.S.state.sampleList = copy(LIST); h.B.sampleListChanged({ open: true });
  h.B.render(); h.B.bind();
  h.element('browser-ai-list-remove').listeners.click(); await h.B.search();
  assert.deepEqual(h.paths(), ['/Kick.wav', '/Snare.wav']);
  assert.match(h.B.render(), /id="browser-ai-list-show"[^>]*><span>↺ AI list: Guitar loops · 2 sounds<\/span>/);
  h.B.bind(); h.element('browser-ai-list-show').listeners.click();
  assert.deepEqual(h.paths(), ['/Else/riff.wav', '/Lib/Gtr.wav']);
  h.B.bind(); h.element('browser-search').listeners.input({ target: { value: 'snare' } }); await h.B.search();
  assert.equal(h.S.state.library.query, 'snare'); assert.deepEqual(h.paths(), ['/Kick.wav', '/Snare.wav']);
  assert.match(h.B.render(), /browser-ai-list-show/);
  // A new list with open: false while browsing is offered, not shown.
  h.S.state.sampleList = { ...copy(LIST), id: 2, title: 'Pads' }; h.B.sampleListChanged({ open: false });
  assert.deepEqual(h.paths(), ['/Kick.wav', '/Snare.wav']); assert.match(h.B.render(), /↺ AI list: Pads/);
  // Shown, then cleared: back to the search.
  h.B.sampleListChanged({ open: true }); assert.deepEqual(h.paths(), ['/Else/riff.wav', '/Lib/Gtr.wav']);
  h.S.state.sampleList = null; h.B.sampleListChanged({}); await h.B.search();
  assert.deepEqual(h.paths(), ['/Kick.wav', '/Snare.wav']); assert.doesNotMatch(h.B.render(), /AI list/);
});

test('loading a list item sets its tune in the same undo step (new instrument and replace); items without tune leave it', async () => {
  const h = await browser();
  h.S.state.sampleList = copy(LIST); h.B.sampleListChanged({ open: true });
  const count = h.S.state.project.instruments.length, undo = h.S.state.undo.length;
  assert((await h.B.controller.load(true)).path);
  assert.equal(h.S.state.project.instruments.length, count + 1);
  const added = h.S.state.project.instruments[count];
  assert.equal(added.samplePath, '/Else/riff.wav'); assert.equal(added.tune, 1); assert.equal(h.S.state.undo.length, undo + 1, 'one undo step');
  await h.S.perform('undo'); assert.equal(h.S.state.project.instruments.length, count);
  // Replace the selected instrument: the riff (tune 1), then Gtr (no tune: the instrument keeps its own).
  h.S.state.instrument = 0; h.S.state.project.instruments[0].tune = -3;
  const before = h.S.state.undo.length;
  assert((await h.B.controller.load(false)).path);
  assert.equal(h.S.state.project.instruments[0].samplePath, '/Else/riff.wav'); assert.equal(h.S.state.project.instruments[0].tune, 1);
  assert.equal(h.S.state.undo.length, before + 1);
  h.S.state.project.instruments[0].tune = -3; h.S.state.instrument = 0; h.S.state.library.selected = 1;
  assert((await h.B.controller.load(false)).path);
  assert.equal(h.S.state.project.instruments[0].samplePath, '/Lib/Gtr.wav'); assert.equal(h.S.state.project.instruments[0].tune, -3);
  // Ordinary results never carry a tune.
  h.S.state.sampleList = null; h.B.sampleListChanged({}); await h.B.search();
  h.S.state.project.instruments[0].tune = -3; h.S.state.instrument = 0; h.S.state.library.selected = 0;
  assert((await h.B.controller.load(false)).path);
  assert.equal(h.S.state.project.instruments[0].samplePath, '/Kick.wav'); assert.equal(h.S.state.project.instruments[0].tune, -3);
});

(async () => { for (const t of tests) { await t.fn(); console.log('PASS ' + t.name); } console.log(`${tests.length} browser AI list groups passed`); })()
  .catch(error => { console.error(error); process.exitCode = 1; });
