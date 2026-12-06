'use strict';
// Polyend Tracker controller, the Instrument screen (ui/polyend-pages-instrument.js on ui/polyend-pages.js): the
// sampler's three pages, the plug-in instrument's parameter pages (plug-in pages console and NKS), the MIDI
// instrument page and the empty page; values and formats, edits with one undo step, Mac-side changes as SLOT_UPDATE,
// following the app's current instrument.
const assert = require('node:assert/strict');
const { session, plain } = require('./polyend_fake_device');
const tests = [], test = (name, run) => tests.push({ name, run });

async function open(setup) {
  const h = session();
  if (setup) setup(h, h.state.project);
  const dev = await h.connect();
  const E = h.proto.enums;
  await dev.showScreen(E.Screen.INSTRUMENT);
  return { h, dev, E };
}
const inst = (h, index = h.state.instrument) => h.state.project.instruments[index];

test('sampler page 1: stock labels, values formatted like stock, filter types as options, More with page dots', async () => {
  const { h, dev, E } = await open((h, p) => { Object.assign(p.instruments[0], { volume: .5, pan: -.5, tune: 3.25, cutoff: 1100, resonance: .19, filterType: 'highpass' }); });
  assert.equal(dev.page.title, 'Instrument Parameters 1/3');
  assert.equal(dev.page.rightTitle, `1. ${inst(h).name}`);
  assert.equal(dev.page.flags, E.PageFlags.INSTRUMENT_PICKER | E.PageFlags.NOTE_PICKER);
  assert.equal(dev.page.pageCount, 3); assert.equal(dev.page.pageIndex, 0);
  assert.deepEqual(dev.labels(), ['Volume|-6.02 dB', 'Panning|-25', 'Tune|+3', 'Finetune|+25', 'Filter Type|High-pass', 'Cutoff|1.10 kHz', 'Resonance|20', 'More|']);
  assert.deepEqual(plain(dev.slot(4).options), ['Low-pass', 'High-pass', 'Band-pass']); assert.equal(dev.slot(4).selected, 1);
  assert.ok(dev.slot(1).flags & E.SlotFlags.BIPOLAR); assert.equal(dev.slot(1).norm, Math.round(.25 * 65535));
  assert.ok(dev.slot(7).flags & E.SlotFlags.DOTS); assert.equal(dev.slot(7).kind, E.SlotKind.ACTION);
  for (const i of [0, 1, 2, 3, 5, 6]) assert.equal(dev.slot(i).kind, E.SlotKind.BAR);
  inst(h).volume = 0; h.emit('status', {}); await h.settle();
  assert.equal(dev.slot(0).bottom, '-inf dB');
  assert.deepEqual(dev.errors, []);
});

test('a turn changes the instrument in one undo step per gesture; Shift is fine; Delete resets; a Mac change is SLOT_UPDATE', async () => {
  const { h, dev } = await open((h, p) => { p.instruments[0].volume = .5; p.instruments[0].tune = 0; });
  dev.focus = 0;
  await dev.turn(5); await dev.turn(5);
  assert.equal(inst(h).volume, .6);
  assert.deepEqual(h.undoLabels(), ['Tracker: instrument volume']);
  assert.equal(dev.slot(0).bottom, `${(20 * Math.log10(.6)).toFixed(2)} dB`);
  await dev.turn(1, { shift: true });
  assert.equal(inst(h).volume, .601); assert.equal(h.undoLabels().length, 1);
  // Tune and Finetune write the one tune field.
  await dev.pressSlot(2); await dev.turn(7); await dev.pressSlot(3); await dev.turn(-30);
  assert.equal(inst(h).tune, 6.7); assert.equal(dev.slot(2).bottom, '+6'); assert.equal(dev.slot(3).bottom, '+70');
  assert.deepEqual(h.undoLabels(), ['Tracker: instrument volume', 'Tracker: instrument tune', 'Tracker: instrument finetune']);
  await dev.resetParam({ slots: [2, 3] });
  assert.equal(inst(h).tune, 0); assert.equal(h.undoLabels().at(-1), 'Tracker: reset instrument tune, instrument finetune');
  const mark = dev.log.length;
  h.ST.mutate('cutoff', p => { p.instruments[0].cutoff = 440; }); h.emit('status', {}); await h.settle();
  const updates = dev.sent('SLOT_UPDATE', mark);
  assert.deepEqual(updates.map(message => message.slot), [5]); assert.equal(dev.slot(5).bottom, '440 Hz');
  assert.equal(dev.sent('PAGE', mark).length, 0);
  // Undo on the Mac: the device follows.
  h.app.undo?.() ?? h.ST.perform('undo'); h.emit('status', {}); await h.settle();
  assert.notEqual(dev.slot(5).bottom, '440 Hz');
});

test('the filter type cycles when its button is pressed again; Cutoff turns on the log curve', async () => {
  const { h, dev } = await open((h, p) => { p.instruments[0].filterType = 'lowpass'; p.instruments[0].cutoff = 20; });
  await dev.pressSlot(4); await dev.pressSlot(4); await dev.pressSlot(4); await dev.pressSlot(4);
  assert.equal(inst(h).filterType, 'lowpass', 'Low-pass -> High-pass -> Band-pass -> Low-pass');
  assert.equal(h.undoLabels().length, 3);
  await dev.pressSlot(5); await dev.turn(50);
  assert.ok(Math.abs(inst(h).cutoff - 20 * Math.sqrt(1000)) < 1, `half way on the log scale: ${inst(h).cutoff}`);
});

test('page 2 (More / Params again): Overdrive, Bit depth, the sends and voice mode of the track that plays it', async () => {
  const { h, dev, E } = await open((h, p) => {
    h.state.track = 0; h.state.instrument = 2;
    p.tracks.forEach(track => { track.instrument = 0; }); p.tracks[3].instrument = 2; p.tracks[5].instrument = 2;
    Object.assign(p.tracks[3], { reverbSend: .25, delaySend: .5 }); p.instruments[2].drive = .3; p.instruments[2].bitDepth = 12;
  });
  await dev.pressSlot(7);
  assert.equal(dev.page.title, 'Instrument Effects 2/3'); assert.equal(dev.page.pageIndex, 1);
  assert.deepEqual(dev.labels(), ['Overdrive|30', 'Bit depth|12', 'Reverb send|25', 'Delay send|50', 'Voice mode|Poly', '|', '|', 'More|']);
  await dev.pressSlot(2); await dev.turn(10);
  assert.equal(h.state.project.tracks[3].reverbSend, .35, 'the first track that plays the instrument');
  assert.equal(h.undoLabels().at(-1), 'Tracker: track reverb send');
  await dev.pressSlot(4); await dev.pressSlot(4);
  assert.equal(h.state.project.tracks[3].voiceMode, 'mono');
  // The cursor track plays it: its sends.
  h.state.track = 5; h.emit('status', {}); await h.settle();
  assert.equal(dev.slot(2).bottom, '0');
  // No track plays it: inactive.
  h.state.project.tracks[3].instrument = 0; h.state.project.tracks[5].instrument = 0; h.emit('status', {}); await h.settle();
  assert.ok(dev.slot(2).flags & E.SlotFlags.INACTIVE); assert.ok(dev.slot(3).flags & E.SlotFlags.INACTIVE);
  await dev.turn(5, { slots: [2], gesture: 77 });
  assert.equal(h.state.project.tracks[3].reverbSend, .35, 'inactive slots do not turn');
  await dev.showScreen(E.Screen.INSTRUMENT);
  assert.equal(dev.page.title, 'Instrument Automation 3/3', 'the Params key again pages on');
});

test('page 3 automation: Destination over two buttons with arrows, envelope and LFO parameters in stock order', async () => {
  const { h, dev, E } = await open((h, p) => { Object.assign(p.instruments[0], { attack: .5, lfoSync: false, lfoRate: 4, lfoDepth: .2, lfoShape: 'saw', lfoTarget: 'pitch', filterEnvAmount: 12 }); });
  await dev.showScreen(E.Screen.INSTRUMENT); await dev.showScreen(E.Screen.INSTRUMENT);
  assert.equal(dev.page.title, 'Instrument Automation 3/3');
  const d = dev.slot(0);
  assert.equal(d.kind, E.SlotKind.OPTIONS); assert.equal(d.span, 2); assert.ok(d.flags & E.SlotFlags.ARROWS);
  assert.ok(dev.slot(1).flags & E.SlotFlags.CONTINUED);
  assert.deepEqual(plain(d.options), ['Volume Env', 'Filter Env', 'LFO 1', 'LFO 2']);
  assert.deepEqual(dev.labels().slice(2), ['Type|Envelope', 'Attack|0.500s', `Decay|${inst(h).decay.toFixed(3)}s`, `Sustain|${Math.round(inst(h).sustain * 100)}`,
    `Release|${inst(h).release.toFixed(3)}s`, 'More|']);
  const id = dev.page.pageId;
  dev.focus = 0;
  await dev.pressSlot(1);
  assert.equal(dev.slot(0).bottom, 'Filter Env'); assert.equal(dev.page.pageId, id, 'same page id: the device keeps its focus');
  assert.deepEqual(dev.labels().slice(2), ['Type|Envelope', `Attack|${inst(h).filterAttack.toFixed(3)}s`, `Decay|${inst(h).filterDecay.toFixed(3)}s`,
    `Sustain|${Math.round(inst(h).filterSustain * 100)}`, `Release|${inst(h).filterRelease.toFixed(3)}s`, 'Amount|+12']);
  await dev.pressSlot(1);
  assert.deepEqual(dev.labels().slice(2), ['Retrig|On', 'Shape|Saw', 'Speed|4.00 Hz', 'Amount|20', 'Sync|Off', 'Target|Pitch']);
  assert.deepEqual(h.undoLabels(), [], 'choosing a destination is no edit');
  await dev.pressSlot(6); await dev.pressSlot(6);
  assert.equal(inst(h).lfoSync, true); assert.equal(dev.slot(4).bottom, `${inst(h).lfoBeats} b`);
  await dev.pressSlot(4); await dev.turn(-2);
  assert.equal(dev.slot(4).bottom, '1/4 b', 'synced speed steps by powers of two');
  await dev.pressSlot(0); await dev.pressSlot(1);
  assert.equal(dev.slot(0).bottom, 'LFO 2');
  await dev.pressSlot(1);
  assert.equal(dev.slot(0).bottom, 'LFO 2', 'the arrows stop at the ends');
  await dev.pressSlot(0); assert.equal(dev.slot(0).bottom, 'LFO 1');
  // Attack on the log curve, times as "0.123s"
  dev.focus = 0; await dev.pressSlot(0); await dev.pressSlot(0);
  await dev.pressSlot(3); await dev.turn(1);
  assert.ok(inst(h).attack > .5 && inst(h).attack < .6, String(inst(h).attack));
  assert.match(dev.slot(3).bottom, /^0\.5\d\ds$/);
});

test('the page follows the current instrument (INSTRUMENT_OP SELECT from the device popup, or the Mac)', async () => {
  const { h, dev, E } = await open();
  const first = dev.page.pageId;
  await dev.send('INSTRUMENT_OP', { op: E.InstrumentOp.SELECT, instrument: 3, arg: 0, text: '' });
  assert.equal(h.state.instrument, 3);
  assert.notEqual(dev.page.pageId, first); assert.equal(dev.page.rightTitle, `4. ${inst(h, 3).name}`);
  assert.equal(dev.slot(0).bottom, `${(20 * Math.log10(inst(h, 3).volume)).toFixed(2)} dB`);
  h.ST.selectInstrument(1); h.emit('status', {}); await h.settle();
  assert.equal(dev.page.rightTitle, `2. ${inst(h, 1).name}`);
  // InstrumentEntry.flags bit 0: some track uses the instrument.
  h.ST.mutate('add', p => { p.instruments.push({ ...h.ST.instrumentDefaults(99, 'Unused', 'sample') }); }); h.emit('status', {}); await h.settle();
  assert.equal(dev.instruments[0].flags & 1, 1); assert.equal(dev.instruments.at(-1).flags & 1, 0);
});

test('empty and unknown instruments: a text and Load, which opens the Sample Loader', async () => {
  const { h, dev, E } = await open((h, p) => { p.instruments[0].samplePath = ''; });
  assert.equal(dev.page.title, 'Instrument Parameters');
  assert.match(dev.text, /Empty instrument\.\nLoad a sample or a plug-in\./);
  assert.equal(dev.slot(0).top, 'Load'); assert.equal(dev.slot(0).kind, E.SlotKind.ACTION);
  await dev.pressSlot(0);
  assert.equal(dev.screenSet?.screen, E.Screen.SAMPLE_LOADER);
  inst(h).type = 'drum'; h.emit('status', {}); await h.settle();
  assert.match(dev.text, /no page on the Tracker yet/);
});

test('MIDI instrument: output and input channel, output and input port as options', async () => {
  const { h, dev, E } = await open((h, p) => {
    Object.assign(p.instruments[0], { type: 'midi', midiChannel: 3, midiInputChannel: 0, midiOutput: 0, midiInput: 0 });
    h.state.midi = { outputs: [{ id: 11, name: 'Summit' }, { id: 12, name: 'Minilogue XD' }], inputs: [{ id: 21, name: 'Keystep' }] };
  });
  assert.equal(dev.page.title, 'MIDI Instrument Parameters');
  assert.deepEqual(dev.labels().slice(0, 4), ['Out Channel|3', 'In Channel|Omni', 'Output|Default', 'Input|All']);
  assert.deepEqual(plain(dev.slot(2).options), ['Default', 'Summit', 'Minilogue XD']);
  dev.focus = 0; await dev.turn(20);
  assert.equal(inst(h).midiChannel, 16, 'integer steps, clamped');
  await dev.pressSlot(2); await dev.pressSlot(2);
  assert.equal(inst(h).midiOutput, 11); assert.equal(dev.slot(2).bottom, 'Summit');
  assert.deepEqual(h.undoLabels(), ['Tracker: instrument out channel', 'Tracker: instrument MIDI output']);
  assert.equal(dev.page.pageCount, 1); assert.equal(dev.slot(7).kind, E.SlotKind.EMPTY);
});

/** A plug-in instrument on track 0 with `count` parameters (plug-in pages console: generated pages of 8). */
function pluginSetup(count) {
  return (h, p) => {
    Object.assign(p.instruments[0], { type: 'plugin', name: 'Pigments' });
    h.state.track = 0; p.tracks[0].instrument = 0;
    const owner = `track:${p.tracks[0].routingID}`;
    p.audioPlugins.push({ owner, kind: 'instrument', slot: 0, instanceID: 'pig-1', name: 'Pigments', component: 'aufx:pigm', format: 'AU',
      parameters: Array.from({ length: count }, (_, i) => ({ address: String(i), name: `Param ${i + 1}`, normalized: i / 100, display: `${i}%`, writable: true })) });
    h.owner = owner;
  };
}

test('plug-in instrument: its parameters 7 per page plus More, values as the plug-in shows them, a Plug-in page with Editor', async () => {
  const { h, dev, E } = await open(pluginSetup(16));
  assert.equal(dev.page.title, 'Pigments 1/4');
  assert.deepEqual(dev.labels().slice(0, 3), ['Param 1|0%', 'Param 2|1%', 'Param 3|2%']);
  assert.equal(dev.slot(1).norm, Math.round(.01 * 65535));
  assert.equal(dev.slot(7).top, 'More'); assert.ok(dev.slot(7).flags & E.SlotFlags.DOTS);
  await dev.pressSlot(7);
  assert.equal(dev.page.title, 'Pigments 2/4'); assert.equal(dev.slot(0).top, 'Param 8', 'the 8th parameter of the first plug-in page');
  await dev.pressSlot(7);
  assert.deepEqual(dev.labels().slice(0, 3), ['Param 15|14%', 'Param 16|15%', '|']);
  await dev.showScreen(E.Screen.INSTRUMENT);
  assert.equal(dev.page.title, 'Plug-in 4/4');
  assert.deepEqual(dev.labels().slice(0, 2), ['Editor|', 'Load|']);
  const before = h.calls.length;
  await dev.pressSlot(0);
  const editor = h.calls.slice(before).find(call => call.command === 'plugin.editor');
  assert.deepEqual(plain(editor.payload), { owner: h.owner, kind: 'instrument', slot: 0 });
  await dev.pressSlot(7); assert.equal(dev.page.title, 'Pigments 1/4', 'More wraps');
  // A turn adjusts the parameter through the plug-in pages console (its preview and one undo step per gesture).
  await dev.pressSlot(7); dev.focus = 1; await dev.turn(10);
  // Device page 2, slot 1 = the 9th parameter = knob 0 of the console's second page.
  const value = knob => h.win.STPluginPages.controller.view().knobs[knob].value;
  assert.ok(Math.abs(value(0) - .18) < 1e-6, `Param 9 at ${value(0)}`); assert.equal(value(1), .09, 'Param 10 untouched');
  assert.equal(h.win.STPluginPages.controller.view().page, 1, 'the console shows the page of the parameter');
  assert.ok(Math.abs(dev.slot(1).norm / 65535 - .18) < 1e-4);
  assert.deepEqual(dev.errors, []);
});

test('plug-in instrument with NKS pages: the NKS console is the source; pages flattened without unassigned slots', async () => {
  const calls = [];
  const { h, dev } = await open((h, p) => {
    pluginSetup(0)(h, p);
    const knob = (name, value) => ({ name, address: name, value, display: `${Math.round(value * 100)}`, writable: true });
    const pages = [{ name: 'Main', knobs: [knob('Cut', .5), knob('Res', .1), { name: 'Unassigned', address: null, unassigned: true }, knob('Env', .3), knob('A', .1), knob('B', .2), knob('C', .3), knob('D', .4)] },
      { name: 'Osc', knobs: [knob('Wave', .6), knob('Fine', .5)] }];
    let page = 0;
    h.win.STNKSControls.controller = {
      layout: () => ({ name: 'Analog Lab', instanceID: 'nks-1', loaded: true, error: '', page, pages }),
      view: () => ({ page, knobs: pages[page].knobs }),
      setPage: index => { calls.push(['page', index]); page = index; return true; },
      adjust: (index, delta) => { calls.push(['adjust', page, index, delta]); pages[page].knobs[index].value += delta; return pages[page].knobs[index].value; }
    };
  });
  assert.equal(dev.page.title, 'Analog Lab 1/3');
  assert.deepEqual(dev.labels().map(label => label.split('|')[0]), ['Cut', 'Res', 'Env', 'A', 'B', 'C', 'D', 'More']);
  await dev.pressSlot(7);
  assert.deepEqual(dev.labels().slice(0, 3).map(label => label.split('|')[0]), ['Wave', 'Fine', '']);
  dev.focus = 1; await dev.turn(2, { shift: true });
  assert.deepEqual(calls, [['page', 1], ['adjust', 1, 1, .002]]);
  assert.equal(dev.slot(1).bottom, '50');
  assert.equal(h.undoLabels().length, 0, 'the console makes its own undo step when its gesture ends');
});

test('plug-in instrument not on the cursor track: a text saying so', async () => {
  const { dev } = await open((h, p) => { pluginSetup(4)(h, p); h.state.track = 1; p.tracks[1].instrument = 1; });
  assert.match(dev.text, /No track selected that plays this instrument/);
  assert.equal(dev.page.title, 'Plug-in Instrument');
});

// ---- Step locks: hold FX1 / FX2 and turn ------------------------------------------------------------------------
const stepAt = (h, track, row) => h.state.project.patterns.find(x => x.id === h.PT.activePattern().id).steps[track][row];

test('sampler locks: FX1 + turn writes the standard step FX at the cursor step (base value untouched, one undo step per gesture), FX2 the other column', async () => {
  const { h, dev, E } = await open((h, p) => { Object.assign(p.instruments[0], { volume: .5, cutoff: 1000 }); h.state.row = 6; p.tracks[0].instrument = 0; });
  const FX1 = E.Mods.FX1, FX2 = E.Mods.FX2;
  dev.focus = 0;
  await dev.turn(-10, { mods: FX1 }); await dev.turn(-5, { mods: FX1 });
  assert.deepEqual(plain(stepAt(h, 0, 6).fx1), { type: 'volume', value: .35 });
  assert.equal(inst(h).volume, .5, 'the instrument keeps its volume');
  assert.deepEqual(h.undoLabels(), ['Tracker: step lock']);
  // Cutoff with FX2: the second column; Tune: pitch (starts at 0, whole semitones).
  await dev.pressSlot(5); await dev.turn(-20, { mods: FX2 });
  assert.equal(stepAt(h, 0, 6).fx2.type, 'cutoff'); assert.ok(stepAt(h, 0, 6).fx2.value < 1000); assert.equal(inst(h).cutoff, 1000);
  // Both columns hold other locks: refused with a toast.
  await dev.pressSlot(2); await dev.turn(3, { mods: FX1 });
  assert.equal(dev.lastToast(), 'Both FX columns of this step are in use');
  // A parameter without a step FX: refused, and the parameter does not move.
  const fine = inst(h).tune;
  await dev.pressSlot(3); await dev.turn(5, { mods: FX1 });
  assert.equal(dev.lastToast(), 'Finetune has no step FX'); assert.equal(inst(h).tune, fine);
  assert.equal(h.undoLabels().length, 2);
  // Tune -> pitch on an empty row.
  h.state.row = 7; h.emit('status', {}); await h.settle();
  await dev.pressSlot(2); await dev.turn(3, { mods: FX1 });
  assert.deepEqual(plain(stepAt(h, 0, 7).fx1), { type: 'pitch', value: 3 });
  assert.deepEqual(dev.errors, []);
});

test('sampler locks: the lock view while FX1 / FX2 is held, Delete removes the lock, release shows the values again; a step with a note is auditioned', async () => {
  const { h, dev, E } = await open((h, p) => {
    Object.assign(p.instruments[0], { volume: .5, pan: 0 }); h.state.row = 3; p.tracks[0].instrument = 0;
    h.ST.pattern().steps[0][3] = { note: 60, instrument: 0, velocity: 100, gate: 0, fx1: { type: 'volume', value: .25 } };
  });
  const auditions = [];
  const real = h.PT.auditionEdit;
  h.PT.auditionEdit = (step, track, options) => { auditions.push([step.note, track]); return real?.(step, track, options); };
  await dev.key(E.Key.FX1, { release: false });
  assert.equal(dev.page.title, 'Lock FX1: row 3');
  assert.deepEqual(dev.labels().slice(0, 7), ['Volume|-12.04 dB', 'Panning|-', 'Tune|-', 'Finetune|No FX', 'Filter Type|No FX', 'Cutoff|-', 'Resonance|-']);
  assert.equal(dev.slot(0).norm, Math.round(.25 * 65535));
  // A turn while held adjusts the lock; the step has a note: it is auditioned.
  dev.focus = 1; await dev.turn(10, { mods: E.Mods.FX1 });
  assert.deepEqual(plain(stepAt(h, 0, 3).fx2), { type: 'pan', value: .2 }, 'FX1 holds the volume lock: the free column');
  assert.equal(dev.slot(1).bottom, '+10');
  assert.deepEqual(auditions, [[60, 0]]);
  // Delete with FX1 held: the volume lock goes; the note stays.
  await dev.resetParam({ slots: [0] });
  assert.equal(stepAt(h, 0, 3).fx1, undefined); assert.equal(stepAt(h, 0, 3).note, 60); assert.equal(inst(h).volume, .5);
  assert.equal(dev.slot(0).bottom, '-');
  await dev.key(E.Key.FX1, { state: E.KeyState.RELEASE });
  assert.equal(dev.page.title, 'Instrument Parameters 1/3'); assert.equal(dev.slot(0).bottom, '-6.02 dB');
  // Without the key Delete resets the parameter as before.
  dev.focus = 0; await dev.turn(5); await dev.resetParam({ slots: [0] });
  assert.equal(h.undoLabels().at(-1), 'Tracker: reset instrument volume');
  assert.deepEqual(dev.errors, []);
});

test('sampler locks: the cursor track must play the instrument (a toast); the sends lock as delay / reverb send', async () => {
  const { h, dev, E } = await open((h, p) => { h.state.track = 1; p.tracks[1].instrument = 2; p.tracks[0].instrument = 0; h.state.row = 0; });
  dev.focus = 0;
  const before = JSON.stringify(stepAt(h, 1, 0) ?? null);
  await dev.turn(5, { mods: E.Mods.FX1 });
  assert.equal(dev.lastToast(), 'The cursor track does not play this instrument');
  assert.equal(JSON.stringify(stepAt(h, 1, 0) ?? null), before); assert.equal(h.undoLabels().length, 0);
  // The cursor track plays it: page 2's Reverb send locks as the reverb send FX of that track.
  h.state.track = 0; h.emit('status', {}); await h.settle();
  await dev.pressSlot(7);
  assert.equal(dev.page.title, 'Instrument Effects 2/3');
  dev.focus = 2; await dev.turn(30, { mods: E.Mods.FX2 });
  assert.equal(stepAt(h, 0, 0).fx2.type, 'reverb');
  dev.focus = 0; await dev.turn(5, { mods: E.Mods.FX1 });
  assert.equal(dev.lastToast(), 'Overdrive has no step FX');
  assert.deepEqual(dev.errors, []);
});

test('plug-in instrument locks: FX1 + turn locks the macro (PT.locks), the plug-in keeps its value; the lock view', async () => {
  const { h, dev, E } = await open((h, p) => { pluginSetup(10)(h, p); h.state.row = 1; });
  dev.focus = 2;
  const from = h.calls.length;
  await dev.turn(10, { mods: E.Mods.FX1 });
  const fx = plain(stepAt(h, 0, 1).fx1);
  assert.equal(fx.type, 'plugin'); assert.equal(fx.instanceID, 'pig-1'); assert.equal(fx.address, '2'); assert.ok(Math.abs(fx.value - .12) < 1e-9);
  assert.equal(h.calls.slice(from).filter(call => call.command === 'plugin.parameter').length, 0);
  assert.equal(h.win.STPluginPages.controller.view().knobs[2].value, .02);
  assert.deepEqual(h.undoLabels(), ['Tracker: step lock']);
  await dev.key(E.Key.FX1, { release: false });
  assert.equal(dev.page.title, 'Lock FX1: row 1'); assert.equal(dev.slot(2).bottom, '12'); assert.equal(dev.slot(0).bottom, '-');
  await dev.key(E.Key.FX1, { state: E.KeyState.RELEASE });
  assert.equal(dev.page.title, 'Pigments 1/3'); assert.equal(dev.slot(2).bottom, '2%');
  assert.deepEqual(dev.errors, []);
});

(async () => {
  let failed = 0;
  for (const { name, run } of tests) {
    try { await run(); console.log(`PASS ${name}`); } catch (error) { failed++; console.error(`FAIL ${name}\n${error.stack}`); }
  }
  if (failed) { console.error(`${failed} of ${tests.length} failed`); process.exit(1); }
  console.log(`All ${tests.length} Polyend instrument page tests passed`);
})();
