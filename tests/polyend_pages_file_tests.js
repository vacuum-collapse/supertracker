'use strict';
// Polyend Tracker controller, the File screen (ui/polyend-pages-file.js on ui/polyend-pages.js): the stock main page
// with the project's facts, New / Open / Import with the stock unsaved-changes dialog, the Open page (Recent,
// templates), Save, Save As on the stock keyboard with the overwrite dialog, and the Export page with progress.
const assert = require('node:assert/strict');
const { session, plain } = require('./polyend_fake_device');
const tests = [], test = (name, run) => tests.push({ name, run });

async function open(setup) {
  const h = session();
  h.actions = [];
  h.ST.projectAction = async (action, path) => {
    h.actions.push(path === undefined ? [action] : [action, path]);
    if (action === 'open' || action === 'new') { h.state.project = h.ST.demoProject(); h.ST.normalize(h.state.project); h.state.dirty = false; h.win.STPolyend.event('project.loaded', {}); }
    if (action === 'save' || action === 'saveAs') h.state.dirty = false;
    return true;
  };
  h.ST.perform = async name => { h.actions.push(['perform', name]); return true; };
  if (setup) setup(h, h.state.project);
  const dev = await h.connect();
  const E = h.proto.enums;
  await dev.showScreen(E.Screen.FILE);
  return { h, dev, E };
}
const reply = (dev, slot) => dev.send('DIALOG_REPLY', { id: dev.dialogs.at(-1).id, slot });

test('main page: stock buttons, project name on the right, the project facts in the text box', async () => {
  const { h, dev, E } = await open(h => { h.state.project.name = 'Night Drive'; h.state.dirty = true; });
  assert.equal(dev.page.layout, E.Layout.FILE); assert.equal(dev.page.title, 'File'); assert.equal(dev.page.rightTitle, 'Night Drive');
  assert.deepEqual(dev.labels(), ['New|Project', 'Open|', 'Import|MIDI', 'Save|', 'Save As|', 'Export|', '|', '|']);
  for (const i of [0, 1, 2, 3, 4, 5]) assert.equal(dev.slot(i).kind, E.SlotKind.ACTION);
  const p = h.state.project;
  assert.equal(dev.text, `Name: Night Drive\nFile: not known on the Tracker\nUnsaved changes\nTempo: ${Number(p.bpm).toFixed(1)} BPM\n`
    + `Patterns: ${p.patterns.length}  Tracks: ${p.tracks.length}  Instruments: ${p.instruments.length}`);
  await dev.pressSlot(3);
  assert.deepEqual(h.actions, [['save']]);
  assert.match(dev.text, /No unsaved changes/);
  assert.deepEqual(dev.errors, []);
});

test('New with unsaved changes: the stock dialog (5 Cancel, 6 Don\'t Save, 7 Save)', async () => {
  const { h, dev } = await open(h => { h.state.dirty = true; });
  await dev.pressSlot(0);
  assert.deepEqual(plain(dev.dialogs.at(-1).buttons), [{ slot: 5, label: 'Cancel' }, { slot: 6, label: "Don't Save" }, { slot: 7, label: 'Save' }]);
  assert.match(dev.dialogs.at(-1).text, /^Save changes to ".*"\?$/);
  await reply(dev, 5);
  assert.deepEqual(h.actions, [], 'Cancel: nothing');
  await dev.pressSlot(0); await reply(dev, 7);
  assert.deepEqual(h.actions, [['save'], ['new']], 'Save, then the new project');
  h.state.dirty = true;
  await dev.pressSlot(0); await reply(dev, 6);
  assert.deepEqual(h.actions.slice(2), [['new']], 'Don\'t Save: no save');
  // Clean project: no question.
  const count = dev.dialogs.length;
  await dev.pressSlot(0);
  assert.equal(dev.dialogs.length, count); assert.deepEqual(h.actions.at(-1), ['new']);
  // Import MIDI asks the same way, then the app's import (its file chooser is on the Mac).
  await dev.pressSlot(2);
  assert.deepEqual(h.actions.at(-1), ['perform', 'importMIDI']);
});

test('Open page: Recent and Templates over the buttons, Browse on the Mac, Cancel, Open; the opened file becomes known', async () => {
  const { h, dev, E } = await open(h => {
    h.PT.prefs.recentProjects = ['/Music/Night Drive.supertracker', '/Music/Old/Demo.supertracker'];
    h.replies['project.templates.list'] = () => ({ templates: [{ id: 't1', name: 'Techno', path: '/T/t1' }], defaultID: null });
  });
  await dev.pressSlot(1); await h.settle();
  assert.equal(dev.page.title, 'File - Open Project');
  assert.deepEqual(dev.labels(), ['Browse|on Mac', '|', '|', '|', '|', '|', 'Cancel|', 'Open|']);
  const [recent, templates] = dev.lists;
  assert.equal(recent.title, 'Recent'); assert.ok(recent.flags & E.ListFlags.OVER_SLOTS);
  assert.deepEqual(recent.items.map(item => [item.text, item.right]), [['Night Drive', 'Music'], ['Demo', 'Old']]);
  assert.equal(templates.title, 'Templates'); assert.deepEqual(templates.items.map(item => item.text), ['Techno']);
  // The path in the narrow text box: a few folders per line, the file last (the device wraps at spaces only, so a
  // long path without them was clipped on the emulated firmware).
  assert.equal(dev.text, '/Music/\nNight Drive.supertracker');
  h.PT.prefs.recentProjects = ['/Users/me/Music/Tracker projects with a long folder name/Live set 2026/song one.supertracker', ...h.PT.prefs.recentProjects];
  h.PT.pages.invalidate(); await h.settle();
  assert.equal(dev.text, '/Users/me/Music/\nTracker projects with a long folder name/\nLive set 2026/\nsong one.supertracker');
  h.PT.prefs.recentProjects = h.PT.prefs.recentProjects.slice(1); h.PT.pages.invalidate(); await h.settle();
  await dev.selectList(0, 1); await dev.pressSlot(7);
  assert.deepEqual(h.actions, [['open', '/Music/Old/Demo.supertracker']]);
  assert.equal(dev.page.title, 'File');
  assert.match(dev.text, /File: \/Music\/Old\/Demo\.supertracker/);
  assert.deepEqual(plain(h.PT.prefs.recentProjects), ['/Music/Old/Demo.supertracker', '/Music/Night Drive.supertracker'], 'most recent first');
  // A template: a new project from it.
  await dev.pressSlot(1); await h.settle(); await dev.selectList(1, 0); await dev.pressSlot(7);
  assert.deepEqual(h.actions.at(-1), ['new', 't1']);
  assert.match(dev.text, /File: not known/, 'a new project has no file');
  await dev.pressSlot(1); await h.settle(); await dev.pressSlot(6);
  assert.equal(dev.page.title, 'File', 'Cancel');
  // Opening on the Mac: the path stays unknown.
  await dev.pressSlot(1); await h.settle(); await dev.pressSlot(0);
  assert.deepEqual(h.actions.at(-1), ['open']); assert.match(dev.text, /File: not known/);
});

test('Save As: the stock keyboard (6 Cancel, 7 Save), next to the known file, the overwrite dialog; else the Mac asks', async () => {
  const { h, dev } = await open(h => { h.PT.prefs.recentProjects = ['/Music/Take Two.supertracker', '/Music/A.supertracker']; });
  // Unknown folder: the project gets the name, the Mac's save window chooses the place.
  await dev.pressSlot(4);
  let keyboard = dev.textInputs.at(-1);
  assert.deepEqual(plain(keyboard.buttons), [{ slot: 6, label: 'Cancel' }, { slot: 7, label: 'Save' }]);
  assert.equal(keyboard.initial, h.state.project.name);
  await dev.send('TEXT_RESULT', { id: keyboard.id, slot: 7, text: 'Take One' });
  assert.deepEqual(h.actions, [['saveAs']]); assert.equal(h.state.project.name, 'Take One');
  assert.equal(h.undoLabels().at(-1), 'Tracker: rename project');
  assert.match(dev.lastToast(), /Choose where to save on the Mac/);
  // Known file (opened from the Tracker): saved next to it.
  await dev.pressSlot(1); await h.settle(); await dev.selectList(0, 1); await dev.pressSlot(7);
  await dev.pressSlot(4); keyboard = dev.textInputs.at(-1);
  await dev.send('TEXT_RESULT', { id: keyboard.id, slot: 7, text: 'Take Two' });
  const ask = dev.dialogs.at(-1);
  assert.equal(ask.text, '"Take Two.supertracker" is already there.\nOverwrite it?');
  assert.deepEqual(plain(ask.buttons), [{ slot: 6, label: 'Cancel' }, { slot: 7, label: 'Overwrite' }]);
  await reply(dev, 7);
  assert.deepEqual(h.actions.at(-1), ['saveAs', '/Music/Take Two.supertracker']);
  assert.match(dev.text, /File: \/Music\/Take Two\.supertracker/);
  // Cancel on the keyboard: nothing.
  const count = h.actions.length;
  await dev.pressSlot(4); await dev.send('TEXT_RESULT', { id: dev.textInputs.at(-1).id, slot: 6, text: 'X' });
  assert.equal(h.actions.length, count);
});

test('Export page: Song / Song Stems / Pattern / Patt Stems / MIDI next to the project, progress, only Cancel while it runs', async () => {
  const exports = [];
  let finish;
  const { h, dev, E } = await open(h => {
    h.PT.prefs.recentProjects = ['/Music/Song.supertracker'];
    h.win.STExport = { progress: null, exportTo: options => { exports.push(plain(options)); return new Promise(resolve => { finish = resolve; }); }, cancel: () => { exports.push('cancel'); } };
    h.replies['project.exportMIDI'] = payload => ({ path: payload.path });
  });
  await dev.pressSlot(1); await h.settle(); await dev.pressSlot(7);   // the file becomes known
  h.state.project.name = 'Song';
  await dev.pressSlot(5);
  assert.equal(dev.page.title, 'File - Export');
  assert.deepEqual(dev.labels(), ['Export|Song', 'Export|Song Stems', 'Export|Pattern', 'Export|Patt Stems', 'Export|MIDI', '|', '|', 'Back|']);
  assert.equal(dev.text, 'Files are written next to the project:\n/Music');
  await dev.pressSlot(0);
  assert.deepEqual(exports.at(-1), { mode: 'song', path: '/Music/Song.wav' });
  assert.deepEqual(dev.labels(), ['|', '|', '|', '|', '|', '|', '|', 'Cancel|']);
  h.win.STExport.progress = .5; h.emit('status', {}); await h.settle();
  assert.equal(dev.toasts.at(-1).kind, E.ToastKind.PROGRESS); assert.equal(dev.toasts.at(-1).percent, 50);
  await dev.pressSlot(7); assert.equal(exports.at(-1), 'cancel');
  finish({ path: '/Music/Song.wav', paths: ['/Music/Song.wav'] }); await h.settle();
  assert.equal(dev.lastToast(), 'Exported song: Song.wav');
  assert.equal(dev.slot(1).bottom, 'Song Stems');
  await dev.pressSlot(3); const pat = h.ST.pattern();
  assert.deepEqual(exports.at(-1), { mode: 'stems', path: `/Music/Song - ${pat.name} stems`, pattern: pat.id, patternOnly: true });
  finish({ paths: [] }); await h.settle();
  const mark = h.calls.length;
  await dev.pressSlot(4); await h.settle();
  assert.equal(h.calls.slice(mark).find(call => call.command === 'project.exportMIDI').payload.path, '/Music/Song.mid');
  assert.equal(dev.lastToast(), 'MIDI file exported: Song.mid');
  await dev.pressSlot(7); assert.equal(dev.page.title, 'File');
});

test('Export without a known project folder: the Mac\'s export window chooses the place first', async () => {
  const exports = [];
  const { h, dev } = await open(h => {
    h.win.STExport = { exportTo: async options => { exports.push(plain(options)); return { path: options.path }; } };
    h.replies['dialog.export'] = payload => payload.mode === 'stems' ? { path: '/Chosen/X stems', mode: 'stems' } : { path: '/Chosen/X.wav' };
  });
  await dev.pressSlot(5);
  assert.match(dev.text, /the Mac asks where/);
  await dev.pressSlot(1); await h.settle();
  assert.deepEqual(exports, [{ mode: 'stems', path: '/Chosen/X stems' }]);
  const asked = h.calls.find(call => call.command === 'dialog.export');
  assert.equal(asked.payload.mode, 'stems');
});

(async () => {
  let failed = 0;
  for (const { name, run } of tests) {
    try { await run(); console.log(`PASS ${name}`); } catch (error) { failed++; console.error(`FAIL ${name}\n${error.stack}`); }
  }
  if (failed) { console.error(`${failed} of ${tests.length} failed`); process.exit(1); }
  console.log(`All ${tests.length} Polyend File page tests passed`);
})();
