'use strict';
// How long a step effect lasts is a property of the project (docs/USER_GUIDE.md, "How long a step effect lasts"):
// a project of format 3 has no `stepEffects` key (an effect that sets a value holds until the next note); a song made
// before it carries `stepEffects: "row"` (the host adds it when it reads the file) and keeps it through the page
// until the palette command "Step effects hold until the next note" switches the song over.
const assert = require('node:assert/strict');
const { session } = require('./polyend_fake_device');
const tests = [], test = (name, run) => tests.push({ name, run });
const toastText = h => String(h.element('#toast-region').innerHTML || '').replace(/<[^>]+>/g, '');

test('the page writes format 3 and keeps the marker of an older song, and only that value', async () => {
  const h = session();
  assert.equal(h.app.PROJECT_VERSION, 3);
  const fresh = h.app.blankProject();
  assert.equal(fresh.version, 3); assert.ok(!('stepEffects' in fresh), 'a new session has the one rule');
  assert.ok(!('stepEffects' in h.ST.demoProject()));
  const older = h.ST.normalize({ ...h.app.blankProject(), stepEffects: 'row' });
  assert.equal(older.stepEffects, 'row');
  for (const odd of ['note', '', null, 1]) assert.ok(!('stepEffects' in h.ST.normalize({ ...h.app.blankProject(), stepEffects: odd })));
});

test('the palette command says which rule a song plays by and switches an older song over; Undo switches back', async () => {
  const h = session();
  assert.ok(h.ST.commands.some(command => command[0] === 'stepEffectsHold' && command[1] === 'Step effects hold until the next note'));
  // A song of this version: nothing to switch.
  h.ST.perform('stepEffectsHold'); await h.settle();
  assert.match(toastText(h), /Step effects hold until the next note: on\./);
  assert.equal(h.state.undo.length, 0);
  // An older song: the dialog says so; Cancel changes nothing.
  h.state.project.stepEffects = 'row';
  h.ST.perform('stepEffectsHold'); await h.settle();
  const dialog = String(h.element('#overlay').innerHTML);
  assert.match(dialog, /Step effects hold until the next note: off for this song/);
  assert.match(dialog, /Switch this song/);
  h.app.closeModal(); await h.settle();
  assert.equal(h.state.project.stepEffects, 'row'); assert.equal(h.state.undo.length, 0);
  // Switch: one undo step.
  h.ST.perform('stepEffectsHold'); await h.settle();
  const accept = [...String(h.element('#overlay').innerHTML).matchAll(/<button id="([^"]+)"[^>]*>([^<]*)<\/button>/g)].find(match => match[2] === 'Switch this song');
  assert.ok(accept, 'the button that switches');
  h.element('#' + accept[1]).onclick(); await h.settle();
  assert.ok(!('stepEffects' in h.state.project));
  assert.deepEqual(h.state.undo.map(entry => entry.label), ['step effects hold until the next note']);
  h.ST.perform('undo'); await h.settle();
  assert.equal(h.state.project.stepEffects, 'row');
});

test('the effects added in 0.2.4 are in the effect table with their ranges, codes and device entries', async () => {
  const h = session();
  const ranges = Object.fromEntries(['lowpass', 'highpass', 'bandpass', 'finetune', 'drive', 'bitDepth', 'slide', 'fade', 'portamento', 'lfoRate', 'lfo2Rate'].map(type => [type, [...h.ST.FX[type]].slice(0, 2)]));
  assert.deepEqual(ranges, { lowpass: [20, 20000], highpass: [20, 20000], bandpass: [20, 20000], finetune: [-100, 100], drive: [0, 1], bitDepth: [2, 16], slide: [-24, 24], fade: [.1, 16],
    portamento: [0, 16], lfoRate: [.01, 100], lfo2Rate: [.01, 100] });
  const text = (type, value) => h.app.fxCodeText({ type, value });
  assert.deepEqual([text('lowpass', 800), text('finetune', -25), text('slide', 3), text('fade', 2), text('portamento', 1.5), text('drive', .4), text('bitDepth', 8)], ['F800', 'J-25', 'U03', 'Z200', 'M150', 'K40', 'V08']);
  // The device's FX list: one entry each, below the plug-in macros' ids, and every device value in the app's range.
  for (const type of Object.keys(ranges)) {
    const entry = h.PT.FX_BY_KEY.get(type);
    assert.ok(entry && entry.type > 17 && entry.type < 32, type); // plug-in macros start at 32
    for (const d of [entry.min, entry.max]) { const host = h.PT.fxToHost(type, d); assert.ok(host >= h.ST.FX[type][0] - 1e-9 && host <= h.ST.FX[type][1] + 1e-9, `${type} ${d}`); }
  }
});

(async () => {
  let failed = 0;
  for (const { name, run } of tests) {
    try { await run(); console.log(`PASS ${name}`); } catch (error) { failed++; console.log(`FAIL ${name}`); console.log(error && error.stack || error); }
  }
  if (failed) { console.log(`${failed} of ${tests.length} failed`); process.exit(1); }
  console.log(`All ${tests.length} step effect rule tests passed`);
})();
