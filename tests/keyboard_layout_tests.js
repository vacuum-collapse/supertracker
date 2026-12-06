'use strict';
// Keyboard layouts: the piano rows, the digit-row shortcuts (1 = OFF, ⌘1…⌘7 views, ⌘0) and the bracket keys
// ([ ] octave, { } edit step) act by the key's place on the keyboard (event.code), so a German QWERTZ and a French
// AZERTY keyboard play and edit like a US one. Typed values and character shortcuts (?, ⌘S …) still read the
// character. Events without a code behave as they always did. The help labels follow the layout where the
// browser can tell it. Run: node tests/keyboard_layout_tests.js
const assert = require('node:assert/strict');
const { hostStub, noteRecordingHost } = require('./helpers/host');
const web = require('./helpers/web');
const { physicalKey } = require('../ui/util.js');
const platformKeys = require('../ui/platform-keys.js');

// What a keyboard sends for the key at a US position: [unshifted, shifted] event.key per event.code.
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const us = {};
for (const l of LETTERS) us['Key' + l] = [l.toLowerCase(), l];
')!@#$%^&*('.split('').forEach((shifted, digit) => { us['Digit' + digit] = [String(digit), shifted]; });
Object.assign(us, { BracketLeft: ['[', '{'], BracketRight: [']', '}'], Semicolon: [';', ':'], Comma: [',', '<'], Period: ['.', '>'],
  Slash: ['/', '?'], Minus: ['-', '_'], Equal: ['=', '+'], Quote: ["'", '"'], Backquote: ['`', '~'], Backslash: ['\\', '|'] });
// German QWERTZ: Y and Z swapped, umlauts and + right of P, ß on Minus, shifted digits differ.
const qwertz = { ...us, KeyY: ['z', 'Z'], KeyZ: ['y', 'Y'], BracketLeft: ['ü', 'Ü'], BracketRight: ['+', '*'], Semicolon: ['ö', 'Ö'],
  Quote: ['ä', 'Ä'], Comma: [',', ';'], Period: ['.', ':'], Slash: ['-', '_'], Minus: ['ß', '?'], Equal: ['Dead', 'Dead'],
  Digit1: ['1', '!'], Digit2: ['2', '"'], Digit3: ['3', '§'], Digit6: ['6', '&'], Digit7: ['7', '/'], Digit8: ['8', '('], Digit9: ['9', ')'], Digit0: ['0', '='] };
// French AZERTY: A/Q and Z/W swapped, M on Semicolon, digits on Shift, ^ (dead) and $ right of P.
const azerty = { ...us, KeyQ: ['a', 'A'], KeyA: ['q', 'Q'], KeyW: ['z', 'Z'], KeyZ: ['w', 'W'], KeyM: [',', '?'], Semicolon: ['m', 'M'],
  Comma: [';', '.'], Period: [':', '/'], Slash: ['!', '§'], BracketLeft: ['Dead', 'Dead'], BracketRight: ['$', '£'], Minus: [')', '°'],
  Digit1: ['&', '1'], Digit2: ['é', '2'], Digit3: ['"', '3'], Digit4: ["'", '4'], Digit5: ['(', '5'], Digit6: ['§', '6'], Digit7: ['è', '7'],
  Digit8: ['!', '8'], Digit9: ['ç', '9'], Digit0: ['à', '0'] };
const LAYOUTS = { 'US': us, 'German QWERTZ': qwertz, 'French AZERTY': azerty };

function harness() {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, { id, tagName: 'DIV', innerHTML: '', value: '', textContent: '', dataset: {}, style: {},
      classList: { toggle() {}, remove() {}, add() {} }, focus() {}, blur() {}, select() {}, addEventListener() {}, setAttribute() {},
      removeAttribute() {}, scrollIntoView() {}, querySelector: () => null, querySelectorAll: () => [], closest: () => null });
    return elements.get(id);
  };
  const document = { body: element('body'), activeElement: null, querySelector: q => element(q), querySelectorAll: () => [], getElementById: element,
    addEventListener() {}, createElement: tag => element(tag) };
  const calls = [];
  const window = { addEventListener() {}, STHostTransport: hostStub({ post(message) { calls.push(message); const result = recording(message); if (result) window.STHostTransport.deliver({ id: message.id, ok: true, result }); } }) };
  let recording = () => undefined;
  const { ST, app, window: page, context } = web.app({ document, window, requestAnimationFrame: fn => fn(), setTimeout: () => 1, clearTimeout() {}, innerWidth: 1280, innerHeight: 800 });
  web.load(context, 'pattern-tools.js');
  recording = noteRecordingHost(page);
  const state = ST.state;
  state.project = ST.demoProject();
  Object.assign(state, { view: 'pattern', track: 0, row: 0, column: 0, selection: null, editStep: 1, keyboardPlay: true, recording: false, engineReady: true, octave: 4 });
  const grid = { id: 'tracker', tagName: 'TABLE', dataset: {}, closest: selector => selector === '.tracker' ? grid : null };
  const send = event => {
    const full = { target: grid, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false, repeat: false, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...event };
    ST.keyboard(full);
    return full;
  };
  // The key at a US position, as `layout` sends it.
  const press = (layout, code, mods = {}) => send({ key: layout[code][mods.shiftKey ? 1 : 0], code, ...mods });
  const notes = () => calls.filter(c => c.command === 'note.on');
  return { ST, app, state, calls, send, press, notes, step: (t = 0, r = 0) => ST.pattern().steps[t][r] };
}
const pitches = h => h.notes().map(c => c.payload.note);
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

test('physicalKey names a key by its US position; without a usable code it is the event\'s own key', () => {
  assert.equal(physicalKey({ key: 'y', code: 'KeyZ' }), 'z', 'QWERTZ: the key left of X');
  assert.equal(physicalKey({ key: 'a', code: 'KeyQ' }), 'q', 'AZERTY: the key left of W');
  assert.equal(physicalKey({ key: 'A', code: 'KeyQ', shiftKey: true }), 'q', 'letters stay lower case with Shift');
  assert.equal(physicalKey({ key: '&', code: 'Digit1' }), '1'); assert.equal(physicalKey({ key: '1', code: 'Digit1', shiftKey: true }), '!');
  assert.equal(physicalKey({ key: 'ü', code: 'BracketLeft' }), '['); assert.equal(physicalKey({ key: 'Ü', code: 'BracketLeft', shiftKey: true }), '{');
  assert.equal(physicalKey({ key: '*', code: 'BracketRight', shiftKey: true }), '}'); assert.equal(physicalKey({ key: 'm', code: 'Semicolon' }), ';');
  // No code, or one that is no US key position: the character, lower case, exactly as before.
  for (const [key, expected] of [['Z', 'z'], ['{', '{'], ['!', '!'], ['1', '1'], ['[', '['], ['Enter', 'enter']]) {
    assert.equal(physicalKey({ key }), expected); assert.equal(physicalKey({ key, code: '' }), expected); assert.equal(physicalKey({ key, code: key }), expected);
  }
  assert.equal(physicalKey({ key: '1', code: 'Numpad1' }), '1', 'the numeric keypad keeps its character');
  assert.equal(physicalKey({ key: 'End', code: 'Numpad1' }), 'end');
  // Option changes the character on a Mac; such shortcuts match event.code themselves, so the key is left alone.
  assert.equal(physicalKey({ key: '“', code: 'BracketLeft', altKey: true }), '“'); assert.equal(physicalKey({ key: '¡', code: 'Digit1', altKey: true }), '¡');
  assert.equal(physicalKey({}), ''); assert.equal(physicalKey(null), '');
  // On a US keyboard the position and the character agree for every key and Shift state the shortcuts use.
  for (const [code, [plain, shifted]] of Object.entries(us)) {
    assert.equal(physicalKey({ key: plain, code }), plain.toLowerCase(), code);
    assert.equal(physicalKey({ key: shifted, code, shiftKey: true }), shifted.toLowerCase(), '⇧' + code);
  }
});

test('the piano rows play the same pitches from the same places on US, QWERTZ and AZERTY', () => {
  const lower = ['KeyZ', 'KeyS', 'KeyX', 'KeyD', 'KeyC', 'KeyV', 'KeyG', 'KeyB', 'KeyH', 'KeyN', 'KeyJ', 'KeyM', 'Comma', 'KeyL', 'Period', 'Semicolon', 'Slash'];
  const upper = ['KeyQ', 'Digit2', 'KeyW', 'Digit3', 'KeyE', 'KeyR', 'Digit5', 'KeyT', 'Digit6', 'KeyY', 'Digit7', 'KeyU', 'KeyI'];
  const expected = [...lower.map((_, i) => 60 + i), ...upper.map((_, i) => 72 + i)];
  let reference = null;
  for (const [name, layout] of Object.entries(LAYOUTS)) {
    const h = harness();
    for (const code of [...lower, ...upper]) { const event = h.press(layout, code); assert(event.defaultPrevented, `${name} ${code}`); h.ST.noteOff(code); }
    const played = pitches(h);
    assert.deepEqual(played, expected, `${name}: chromatic from C-4 on the lower row and from C-5 on the upper row`);
    reference ??= played; assert.deepEqual(played, reference, name);
  }
});

test('a key that is a piano letter by character but not by place plays nothing (and the reverse plays)', () => {
  const h = harness();
  // AZERTY: the key right of N types "," (a piano key by character) but sits where M is: B-4, not C-5.
  h.press(azerty, 'KeyM'); assert.deepEqual(pitches(h), [71]);
  // QWERTZ: ß sits on Minus, which is no piano key; ü ([ position) changes the octave instead of playing.
  h.press(qwertz, 'Minus'); assert.equal(h.notes().length, 1);
  // Shifted digits and punctuation never played notes on a US keyboard: still so, whatever they type.
  for (const layout of [us, qwertz, azerty]) for (const code of ['Digit2', 'Digit3', 'Comma', 'Period']) h.press(layout, code, { shiftKey: true });
  assert.equal(h.notes().length, 1);
});

test('1 is OFF and ⇧1 is CUT in the note column by position; AZERTY types & and 1 there', () => {
  for (const [name, layout] of Object.entries(LAYOUTS)) for (const cut of [false, true]) for (const keys of [false, true]) {
    const h = harness(); h.state.keyboardPlay = keys;
    const event = h.press(layout, 'Digit1', { shiftKey: cut });
    assert(event.defaultPrevented, name); assert.equal(h.step().note, cut ? -2 : -1, `${name} ${cut ? 'CUT' : 'OFF'} keys ${keys}`);
    assert.equal(h.notes().length, 0);
  }
});

test('⌘1…⌘7 choose the views and ⌘0 returns to the grid by position', () => {
  for (const [name, layout] of Object.entries(LAYOUTS)) {
    const h = harness(), names = h.ST.views.map(v => v[0]);
    assert.equal(names.length, 7);
    for (let n = 7; n >= 1; n--) {
      const event = h.press(layout, 'Digit' + n, { metaKey: true });
      assert(event.defaultPrevented); assert.equal(h.state.view, names[n - 1], `${name} ⌘${n}`);
    }
    assert(h.press(layout, 'Digit0', { metaKey: true }).defaultPrevented, `${name} ⌘0`);
  }
  // AZERTY also reaches a digit with Shift: that character still chooses the view.
  const h = harness(); h.press(azerty, 'Digit3', { metaKey: true, shiftKey: true }); assert.equal(h.state.view, h.ST.views[2][0]);
  // US: ⌘⇧1 types "!" and ⌥⌘1 types "¡": neither ever chose a view.
  const u = harness(); u.state.view = 'song';
  u.press(us, 'Digit1', { metaKey: true, shiftKey: true }); u.send({ key: '¡', code: 'Digit1', metaKey: true, altKey: true });
  assert.equal(u.state.view, 'song');
});

test('[ ] change the octave and { } the edit step by position', () => {
  for (const [name, layout] of Object.entries(LAYOUTS)) {
    const h = harness();
    assert(h.press(layout, 'BracketLeft').defaultPrevented, name); assert.equal(h.state.octave, 3, `${name} octave down`);
    h.press(layout, 'BracketRight'); h.press(layout, 'BracketRight'); assert.equal(h.state.octave, 5, `${name} octave up`);
    const before = h.state.editStep;
    assert(h.press(layout, 'BracketRight', { shiftKey: true }).defaultPrevented, name); assert.notEqual(h.state.editStep, before, `${name} edit step up`);
    h.press(layout, 'BracketLeft', { shiftKey: true }); assert.equal(h.state.editStep, before, `${name} edit step down`);
    assert.equal(h.state.octave, 5, 'the shifted brackets leave the octave alone'); assert.equal(h.notes().length, 0);
  }
  // Option with a bracket (“ ‘ on a US Mac) was never an octave key.
  const h = harness(); h.send({ key: '“', code: 'BracketLeft', altKey: true }); assert.equal(h.state.octave, 4);
});

test('events that carry only a key behave as before', () => {
  const h = harness();
  h.send({ key: 'z' }); h.send({ key: 'Q' }); h.send({ key: ',' });
  assert.deepEqual(pitches(h), [60, 72, 72]);
  h.send({ key: '[' }); assert.equal(h.state.octave, 3); h.send({ key: ']' }); assert.equal(h.state.octave, 4);
  const step = h.state.editStep; h.send({ key: '}' }); assert.notEqual(h.state.editStep, step); h.send({ key: '{' }); assert.equal(h.state.editStep, step);
  h.send({ key: '3', metaKey: true }); assert.equal(h.state.view, h.ST.views[2][0]);
  h.state.view = 'pattern'; h.state.keyboardPlay = false;
  h.send({ key: '1' }); assert.equal(h.step().note, -1); h.state.row = 0; h.send({ key: '!', shiftKey: true }); assert.equal(h.step().note, -2);
});

test('typed values read the character: AZERTY enters digits with Shift, and its unshifted digit keys enter nothing', () => {
  const h = harness();
  h.ST.pattern().steps[0][0] = { note: 60, instrument: 0, velocity: 100, gate: 0 };
  h.state.column = 2;
  // & é " on the digit keys: no digit is typed (é sits on a piano key, which a value column silences).
  for (const code of ['Digit1', 'Digit2', 'Digit3']) h.press(azerty, code);
  assert.equal(h.step().velocity, 100); assert.equal(h.notes().length, 0);
  // ⇧ digit row types 6 then 4.
  h.press(azerty, 'Digit6', { shiftKey: true }); h.press(azerty, 'Digit4', { shiftKey: true }); h.send({ key: 'Enter', code: 'Enter' });
  assert.equal(h.step().velocity, 64, 'the digits the user sees'); assert.equal(h.notes().length, 0);
  // QWERTZ and US type digits unshifted.
  h.state.row = 0; h.press(qwertz, 'Digit9'); h.press(qwertz, 'Digit0'); assert.equal(h.step().velocity, 90);
  // A US ⇧1 in a value column is "!", not a digit and not a CUT.
  h.state.row = 0; h.press(us, 'Digit1', { shiftKey: true }); assert.equal(h.step().velocity, 90); assert.equal(h.step().note, 60);
});

test('FX codes and hex values read the character: AZERTY A is the key at the US Q position', () => {
  const h = harness();
  h.ST.pattern().steps[0][0] = { note: 60, instrument: 0, velocity: 100, gate: 0 };
  h.state.column = 3;
  // R (same place on all three), then 0 4 with Shift on AZERTY: ratchet 4.
  h.press(azerty, 'KeyR'); h.press(azerty, 'Digit0', { shiftKey: true }); h.press(azerty, 'Digit4', { shiftKey: true });
  assert.equal(h.step().fx1?.type, 'ratchet'); assert.equal(h.step().fx1?.value, 4);
  // QWERTZ: the key at the US Z position types Y, the probability code: the code is the character typed.
  const q = harness(); q.ST.pattern().steps[0][0] = { note: 60, instrument: 0, velocity: 100, gate: 0 }; q.state.column = 3;
  q.press(qwertz, 'KeyZ'); q.press(qwertz, 'Digit5'); q.press(qwertz, 'Digit0'); q.send({ key: 'Enter', code: 'Enter' });
  const u = harness(); u.ST.pattern().steps[0][0] = { note: 60, instrument: 0, velocity: 100, gate: 0 }; u.state.column = 3;
  u.press(us, 'KeyY'); u.press(us, 'Digit5'); u.press(us, 'Digit0'); u.send({ key: 'Enter', code: 'Enter' });
  assert.equal(JSON.stringify(u.step().fx1), '{"type":"probability","value":0.5}', 'Y50 is probability 50%');
  assert.equal(JSON.stringify(q.step().fx1), JSON.stringify(u.step().fx1), 'typing Y50 gives the same effect on QWERTZ');
  assert.equal(q.notes().length + h.notes().length, 0, 'value columns never play');
});

test('character shortcuts stay on the character: ? opens help wherever the layout puts it', () => {
  const h = harness(); let shown = 0;
  const count = () => h.state.modal === 'help' ? 1 : 0;
  // QWERTZ: ? is ⇧ß (Minus position). AZERTY: ? is ⇧ on the key right of N (the US M position, a piano key).
  h.press(qwertz, 'Minus', { shiftKey: true }); shown += count(); h.state.modal = null;
  h.press(azerty, 'KeyM', { shiftKey: true }); shown += count(); h.state.modal = null;
  h.press(us, 'Slash', { shiftKey: true }); shown += count(); h.state.modal = null;
  assert.equal(h.notes().length, 1, 'AZERTY ⇧, is at the M position: with the piano on it plays, as ⇧M does on a US keyboard');
  assert.equal(shown, 2, 'QWERTZ and US reach help with ?');
  // With the piano off the AZERTY ? opens help too.
  h.state.keyboardPlay = false; h.press(azerty, 'KeyM', { shiftKey: true }); assert.equal(count(), 1);
});

test('help labels: the user\'s key labels where the browser knows the layout, else US labels and a note', async () => {
  const { positionLabel, positionNote, loadLayout } = platformKeys;
  // The app's web view has no navigator.keyboard: US labels, and the note says they are positions.
  assert.equal(await loadLayout({}), null); assert.equal(await loadLayout(undefined), null);
  assert.equal(positionLabel('Z S X D C V G B H N J M'), 'Z S X D C V G B H N J M'); assert.equal(positionLabel('{'), '{');
  assert.match(positionNote(), /position of these keys on a US keyboard/);
  assert.equal(await loadLayout({ keyboard: { getLayoutMap: () => Promise.reject(new Error('blocked')) } }), null);
  assert.equal(await loadLayout({ keyboard: { getLayoutMap() { throw new Error('no'); } } }), null);
  assert.match(positionNote(), /by position/);
  const mapOf = layout => new Map(Object.entries(layout).map(([code, keys]) => [code, keys[0]]));
  // A fake navigator.keyboard.getLayoutMap, as Chromium has it.
  const german = await loadLayout({ keyboard: { getLayoutMap: async () => mapOf(qwertz) } });
  assert.equal(german.get('KeyZ'), 'y');
  assert.equal(positionLabel('Z S X D C V G B H N J M'), 'Y S X D C V G B H N J M'); assert.equal(positionLabel('Q 2 W 3 E R 5 T 6 Y 7 U'), 'Q 2 W 3 E R 5 T 6 Z 7 U');
  assert.equal(positionLabel('['), 'Ü'); assert.equal(positionLabel(']'), '+'); assert.equal(positionLabel('{'), '⇧Ü'); assert.equal(positionLabel('}'), '⇧+');
  assert.equal(positionLabel('1'), '1'); assert.equal(positionNote(), '', 'no note once the labels are the user\'s own');
  const french = mapOf(azerty);
  assert.equal(positionLabel('Z S X', french), 'W S X'); assert.equal(positionLabel('Q 2 W 3', french), 'A É Z "'); assert.equal(positionLabel('1', french), '&');
  assert.equal(positionLabel('M', french), ','); assert.equal(positionLabel(']', french), '$');
  // A US layout map changes nothing, shifted keys included; other text is left alone.
  const american = mapOf(us);
  for (const text of ['Z S X D C V G B H N J M', 'Q 2 W 3 E R 5 T 6 Y 7 U', '[', ']', '{', '}', '1', '⌘7']) assert.equal(positionLabel(text, american), text);
  assert.equal(positionLabel('⌘↑', german), '⌘↑'); assert.equal(positionLabel('ß', german), 'ß'); assert.equal(positionLabel(undefined, german), undefined);
  await loadLayout({});
});

test('the help sheet names the position keys through positionLabel and is unchanged without a layout', () => {
  const rows = () => Object.fromEntries(JSON.parse(JSON.stringify(harness().app.helpSections())).flatMap(([, list]) => list));
  const plain = rows();
  assert.equal(plain['Lower octave notes'], 'Z S X D C V G B H N J M'); assert.equal(plain['Upper octave notes'], 'Q 2 W 3 E R 5 T 6 Y 7 U');
  assert.equal(plain['Octave down / up'], '[ / ]'); assert.equal(plain['Edit step down / up'], '{ / }');
  assert.equal(plain['Note off / cut step · also OFF / CUT below the grid'], '1 / ⇧1 (note column)');
  assert.equal(plain['Pattern / Instrument / Browser'], '⌘1 / ⌘2 / ⌘3'); assert.equal(plain['Recording'], '⌘7');
  // With a German layout known to the page.
  const map = new Map(Object.entries(qwertz).map(([code, keys]) => [code, keys[0]]));
  const h = (() => {
    const window = { addEventListener() {}, STPlatformKeys: { positionLabel: text => platformKeys.positionLabel(text, map), positionNote: () => '' } };
    return web.app({ window });
  })();
  const german = Object.fromEntries(JSON.parse(JSON.stringify(h.app.helpSections())).flatMap(([, list]) => list));
  assert.equal(german['Lower octave notes'], 'Y S X D C V G B H N J M'); assert.equal(german['Octave down / up'], 'Ü / +');
  assert.equal(german['Edit step down / up'], '⇧Ü / ⇧+'); assert.equal(german['Pattern / Instrument / Browser'], '⌘1 / ⌘2 / ⌘3');
  // Character shortcuts are not relabelled.
  assert.equal(german['Command palette'], '⌘K'); assert.equal(plain['Command palette'], '⌘K');
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log('PASS ' + name); } catch (error) { failed++; console.log('FAIL ' + name + '\n' + (error.stack || error)); }
  }
  if (failed) { console.log(`${failed} of ${tests.length} failed`); process.exit(1); }
  console.log(`${tests.length} keyboard layout tests passed`);
})();
