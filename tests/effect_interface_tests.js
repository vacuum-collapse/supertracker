'use strict';
// The built-in effect pages (ui/effect-pages.js) for an effect that has no curated layout: its pages, its place in
// the add list and its values come from the catalogue alone, so an effect added to the engine needs nothing here.
const assert = require('node:assert/strict'), vm = require('node:vm');
const web = require('./helpers/web');

const fresh = () => { const context = vm.createContext({ window: {}, console, Map, Set, Math, JSON, Number, String, Object, Array, Promise, Date }); web.load(context, 'effect-pages.js'); return context.window.STEffectPages; };
const same = (actual, expected, message) => assert.equal(JSON.stringify(actual), JSON.stringify(expected), message);
const parameter = (id, name, unit, min, max, defaultValue, more = {}) => ({ id, name, unit, min, max, defaultValue, logarithmic: false, integer: false, toggle: false, labels: [], ...more });
// As `builtin.effects` lists them: the engine's example effect, and one with more than eight parameters.
const CATALOGUE = [
  { id: 'stfx:gain', name: 'Gain', category: 'Utility', sidechain: false, parameters: [parameter('gain', 'Gain', 'dB', -60, 24, 0), parameter('invert', 'Invert', '', 0, 1, 0, { toggle: true })] },
  { id: 'stfx:tenknobs', name: 'Ten Knobs', category: 'Test', sidechain: false, parameters: Array.from({ length: 10 }, (_, i) => parameter(`k${i}`, `Knob ${i}`, '%', 0, 100, 50)) }
];

let failed = 0;
const test = (name, fn) => { try { fn(); console.log(`PASS ${name}`); } catch (error) { failed++; console.error(`FAIL ${name}\n${error.stack}`); } };

test('before the catalogue is read an effect without a layout has no pages and no description', () => {
  const FX = fresh();
  assert.equal(FX.pages('stfx:gain'), null);
  assert.equal(FX.describe('stfx:gain'), null);
  same(FX.categories(), []);
  assert(FX.isBuiltin('stfx:gain') && !FX.isBuiltin('vst3:abc'));
});

test('an effect without a curated layout gets its parameters in catalogue order, eight to a page', () => {
  const FX = fresh();
  assert(FX.setMetadata(CATALOGUE));
  const pages = FX.pages('stfx:gain');
  same(pages.map(page => [page.name, page.kind, page.slots.map(slot => slot && [slot.id, slot.name, slot.address])]),
    [['Main', 'builtin', [['gain', 'Gain', '0'], ['invert', 'Invert', '1'], null, null, null, null, null, null]]]);
  assert.equal(pages[0].slots[1].stepCount, 1, 'a toggle has one step');
  const ten = FX.pages('stfx:tenknobs');
  same(ten.map(page => [page.name, page.slots.filter(Boolean).length]), [['Page 1', 8], ['Page 2', 2]]);
  assert.equal(ten[1].slots[0].address, '8');
  same([FX.describe('stfx:gain').name, FX.describe('stfx:gain').category, FX.describe('stfx:nope')], ['Gain', 'Utility', null]);
});

test('the add list groups such effects under their own categories; values show in the parameter\'s unit', () => {
  const FX = fresh();
  FX.setMetadata(CATALOGUE);
  const groups = FX.categories().filter(group => ['Utility', 'Test'].includes(group.name));
  same(groups.map(group => [group.name, group.effects.map(effect => effect.id)]), [['Utility', ['stfx:gain']], ['Test', ['stfx:tenknobs']]]);
  assert.equal(FX.categoryOf('stfx:gain'), 'Utility');
  const gain = FX.parameter('stfx:gain', 'gain');
  assert.equal(FX.display('stfx:gain', 'gain', FX.normalized(gain, -6)), '−6 dB');
  assert.equal(FX.display('stfx:gain', '1', 1), 'On');
  assert(FX.searchText({ id: 'stfx:gain', name: 'Gain', manufacturer: 'SuperTracker' }).includes('Gain'));
});

// The six basic effects as the engine lists them (ids, units, ranges and labels of crates/tracker-engine/src/effects/basic_*.rs).
const log = { logarithmic: true }, choice = labels => ({ integer: true, labels });
const DIVISIONS = ['1/32T', '1/32', '1/32D', '1/16T', '1/16', '1/16D', '1/8T', '1/8', '1/8D', '1/4T', '1/4', '1/4D', '1/2T', '1/2', '1/2D', '1 bar'];
const BASIC = [
  { id: 'stfx:basiceq', name: 'Basic EQ', parameters: [parameter('low_freq', 'Low Freq', 'Hz', 20, 500, 100, log), parameter('low_gain', 'Low Gain', 'dB', -18, 18, 0),
    parameter('mid1_freq', 'Mid 1 Freq', 'Hz', 80, 12000, 400, log), parameter('mid1_gain', 'Mid 1 Gain', 'dB', -18, 18, 0), parameter('mid1_q', 'Mid 1 Q', '', .3, 8, 1, log),
    parameter('mid2_freq', 'Mid 2 Freq', 'Hz', 80, 12000, 2500, log), parameter('mid2_gain', 'Mid 2 Gain', 'dB', -18, 18, 0), parameter('mid2_q', 'Mid 2 Q', '', .3, 8, 1, log),
    parameter('high_freq', 'High Freq', 'Hz', 1000, 18000, 8000, log), parameter('high_gain', 'High Gain', 'dB', -18, 18, 0), parameter('output', 'Output', 'dB', -18, 18, 0)] },
  { id: 'stfx:basiccomp', name: 'Basic Compressor', parameters: [parameter('threshold', 'Threshold', 'dB', -60, 0, -18), parameter('ratio', 'Ratio', ':1', 1, 20, 3, log),
    parameter('attack', 'Attack', 'ms', .1, 200, 10, log), parameter('release', 'Release', 'ms', 10, 2000, 150, log), parameter('knee', 'Knee', 'dB', 0, 24, 6),
    parameter('makeup', 'Make-Up', 'dB', 0, 24, 0), parameter('mix', 'Mix', '%', 0, 100, 100)] },
  { id: 'stfx:basiclimiter', name: 'Basic Limiter', parameters: [parameter('input', 'Input Gain', 'dB', 0, 24, 0), parameter('ceiling', 'Ceiling', 'dB', -24, 0, -.3), parameter('release', 'Release', 'ms', 10, 1000, 100, log)] },
  { id: 'stfx:basicdelay', name: 'Basic Delay', parameters: [parameter('time', 'Time', 'ms', 1, 2000, 250, log), parameter('sync', 'Sync', '', 0, 1, 0, { toggle: true }),
    parameter('division', 'Division', '', 0, 15, 7, choice(DIVISIONS)), parameter('feedback', 'Feedback', '%', 0, 95, 30), parameter('damping', 'Damping', 'Hz', 500, 20000, 8000, log),
    parameter('mode', 'Mode', '', 0, 1, 0, choice(['Stereo', 'Ping-Pong'])), parameter('mix', 'Mix', '%', 0, 100, 25)] },
  { id: 'stfx:basicreverb', name: 'Basic Reverb', parameters: [parameter('size', 'Size', '%', 0, 100, 50), parameter('decay', 'Decay', 's', .2, 20, 1.8, log), parameter('damping', 'Damping', '%', 0, 100, 40),
    parameter('predelay', 'Pre-Delay', 'ms', 0, 200, 10), parameter('lowcut', 'Low Cut', 'Hz', 20, 500, 80, log), parameter('mix', 'Mix', '%', 0, 100, 25)] },
  { id: 'stfx:basicdrive', name: 'Basic Drive', parameters: [parameter('drive', 'Drive', 'dB', 0, 36, 0), parameter('shape', 'Shape', '', 0, 2, 0, choice(['Soft', 'Hard', 'Asymmetric'])),
    parameter('tone', 'Tone', 'Hz', 500, 20000, 20000, log), parameter('output', 'Output', 'dB', -24, 12, 0), parameter('mix', 'Mix', '%', 0, 100, 100),
    parameter('tube', 'Tube', '', 0, 1, 0, { toggle: true }), parameter('sag', 'Sag', '%', 0, 100, 0)] }
].map(effect => ({ category: 'Basic', sidechain: false, ...effect }));

test('the six basic effects get generated pages, one group in the add list and readable values', () => {
  const FX = fresh();
  FX.setMetadata([...CATALOGUE, ...BASIC]);
  const names = id => FX.pages(id).map(page => [page.name, page.slots.filter(Boolean).map(slot => slot.name)]);
  same(names('stfx:basiceq'), [['Page 1', ['Low Freq', 'Low Gain', 'Mid 1 Freq', 'Mid 1 Gain', 'Mid 1 Q', 'Mid 2 Freq', 'Mid 2 Gain', 'Mid 2 Q']], ['Page 2', ['High Freq', 'High Gain', 'Output']]]);
  same(names('stfx:basiccomp'), [['Main', ['Threshold', 'Ratio', 'Attack', 'Release', 'Knee', 'Make-Up', 'Mix']]]);
  same(names('stfx:basiclimiter'), [['Main', ['Input Gain', 'Ceiling', 'Release']]]);
  same(names('stfx:basicdelay'), [['Main', ['Time', 'Sync', 'Division', 'Feedback', 'Damping', 'Mode', 'Mix']]]);
  same(names('stfx:basicreverb'), [['Main', ['Size', 'Decay', 'Damping', 'Pre-Delay', 'Low Cut', 'Mix']]]);
  same(names('stfx:basicdrive'), [['Main', ['Drive', 'Shape', 'Tone', 'Output', 'Mix', 'Tube', 'Sag']]]);
  for (const effect of BASIC) for (const page of FX.pages(effect.id)) for (const slot of page.slots.filter(Boolean)) assert(slot.name.length <= 12 && /^\d+$/.test(slot.address), `${effect.id} ${slot.name}`);
  const group = FX.categories().find(item => item.name === 'Basic');
  same(group.effects.map(effect => effect.name), ['Basic EQ', 'Basic Compressor', 'Basic Limiter', 'Basic Delay', 'Basic Reverb', 'Basic Drive']);
  assert.equal(FX.categoryOf('stfx:basicdelay'), 'Basic');
  // Each parameter at its default, and a few set values, in the text the pages show.
  const shown = (id, key, value) => { const p = FX.parameter(id, key); return FX.display(id, key, FX.normalized(p, value === undefined ? p.defaultValue : value)); };
  same(BASIC.map(effect => effect.parameters.map(p => shown(effect.id, p.id))), [
    ['100 Hz', '0 dB', '400 Hz', '0 dB', '1', '2.5 kHz', '0 dB', '1', '8 kHz', '0 dB', '0 dB'],
    ['−18 dB', '3:1', '10 ms', '150 ms', '6 dB', '0 dB', '100%'],
    ['0 dB', '−0.3 dB', '100 ms'],
    ['250 ms', 'Off', '1/8', '30%', '8 kHz', 'Stereo', '25%'],
    ['50%', '1.8 s', '40%', '10 ms', '80 Hz', '25%'],
    ['0 dB', 'Soft', '20 kHz', '0 dB', '100%', 'Off', '0%']
  ]);
  same([shown('stfx:basiceq', 'low_gain', 6), shown('stfx:basiceq', 'mid1_q', .3), shown('stfx:basiccomp', 'ratio', 20), shown('stfx:basiccomp', 'attack', .1), shown('stfx:basicdelay', 'time', 2000),
    shown('stfx:basicdelay', 'division', 15), shown('stfx:basicdelay', 'division', 0), shown('stfx:basicdelay', 'mode', 1), shown('stfx:basicdelay', 'sync', 1), shown('stfx:basicreverb', 'decay', .2),
    shown('stfx:basicreverb', 'decay', 20), shown('stfx:basicdrive', 'shape', 2), shown('stfx:basicdrive', 'output', -24)],
  ['+6 dB', '0.3', '20:1', '0.1 ms', '2 s', '1 bar', '1/32T', 'Ping-Pong', 'On', '200 ms', '20 s', 'Asymmetric', '−24 dB']);
  const page = FX.pages('stfx:basicdelay')[0];
  same([page.slots[1].stepCount, page.slots[2].stepCount, page.slots[5].stepCount, page.slots[0].stepCount], [1, 15, 1, 0]);
});

if (failed) { console.error(`${failed} effect interface tests failed`); process.exit(1); }
