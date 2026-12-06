'use strict';
// Polyend Tracker controller, the sample screens (ui/polyend-pages-sample.js on ui/polyend-pages.js): Sample Playback
// per play mode (points, loop points, slices, granular, wavetable) with the waveform and markers, a turn moving the
// right point with the view following it; the Sample Editor (region, Zoom, Undo, Apply through the app's sample
// edits, the Amplifier parameter page); the Sample Recorder state machine (config, recording, the take, save).
const assert = require('node:assert/strict');
const { session, plain } = require('./polyend_fake_device');
const tests = [], test = (name, run) => tests.push({ name, run });

const PATH = '/Samples/break.wav';
async function open(screen, setup) {
  const h = session();
  const p = h.state.project;
  Object.assign(p.instruments[0], { type: 'sample', samplePath: PATH, name: 'Break', mode: 'oneshot', start: .25, end: .75, loopStart: .25, loopEnd: .75, slicePoints: [], slices: [] });
  h.state.samples = { 0: { path: PATH, duration: 2, frames: 96000, sampleRate: 48000, peaks: Array.from({ length: 512 }, () => .25) } };
  h.peaks = [];
  h.replies['sample.peaks'] = payload => { h.peaks.push(plain(payload)); return { min: new Array(payload.bins).fill(-.5), max: new Array(payload.bins).fill(.5) }; };
  if (setup) setup(h, p);
  const dev = await h.connect();
  const E = h.proto.enums;
  await dev.showScreen(E.Screen[screen]);
  await h.settle();
  return { h, dev, E, inst: () => h.state.project.instruments[0] };
}
const kinds = (dev, E) => dev.markers.map(marker => [Object.keys(E.MarkerKind).find(name => E.MarkerKind[name] === marker.kind), Math.round(marker.pos / 16777216 * 1e4) / 1e4]);
const SCALE = 16777216;

test('Sample Playback, 1-Shot: stock buttons, times in seconds, Play Mode over 6-7 with arrows, the wave from sample.peaks with START / END', async () => {
  const { h, dev, E } = await open('SAMPLE_PLAYBACK');
  assert.equal(dev.page.layout, E.Layout.WAVE); assert.equal(dev.page.title, 'Sample Playback'); assert.equal(dev.page.rightTitle, '1. Break');
  assert.equal(dev.page.flags, E.PageFlags.HAS_WAVE | E.PageFlags.INSTRUMENT_PICKER | E.PageFlags.NOTE_PICKER);
  assert.deepEqual(dev.labels(), ['Preview|1.000s', 'Start|0.500s', '|', '|', 'End|1.500s', 'Zoom|1.00', 'Play Mode|1-Shot', '|']);
  assert.equal(dev.slot(0).kind, E.SlotKind.ACTION);
  for (const i of [1, 4, 5]) assert.equal(dev.slot(i).kind, E.SlotKind.VALUE);
  const mode = dev.slot(6);
  assert.equal(mode.kind, E.SlotKind.OPTIONS); assert.equal(mode.span, 2); assert.ok(mode.flags & E.SlotFlags.ARROWS); assert.ok(dev.slot(7).flags & E.SlotFlags.CONTINUED);
  assert.deepEqual(plain(mode.options), ['1-Shot', 'Forward Loop', 'Backward Loop', 'Pingpong Loop', 'Slice', 'Wavetable', 'Granular']);
  assert.deepEqual(kinds(dev, E), [['START', .25], ['END', .75]]);
  assert.equal(dev.wave.start, 0); assert.equal(dev.wave.end, SCALE); assert.equal(dev.wave.points, 600); assert.equal(dev.wave.received, 600);
  assert.equal(dev.wave.data[0], -64); assert.equal(dev.wave.data[1], 64);
  assert.deepEqual(h.peaks[0], { instrument: 0, path: PATH, start: 0, end: 1, bins: 600 });
  assert.deepEqual(dev.errors, []);
});

test('a turn moves the focused point (1/600 of the view per detent, one undo step), zoom keeps it in view and the wave follows', async () => {
  const { h, dev, E, inst } = await open('SAMPLE_PLAYBACK');
  dev.focus = 1; await dev.turn(6); await dev.turn(6);
  assert.equal(inst().start, .27); assert.equal(dev.slot(1).bottom, '0.540s');
  assert.deepEqual(h.undoLabels(), ['Tracker: sample start']);
  assert.deepEqual(kinds(dev, E)[0], ['START', .27]);
  // Shift: one frame.
  await dev.turn(1, { shift: true }); assert.equal(inst().start, Number((.27 + 1 / 96000).toFixed(7)));
  // Zoom 4x around the point being edited.
  await dev.pressSlot(5); await dev.turn(16);
  assert.equal(dev.slot(5).bottom, '4.00');
  const width = .25, start = Number(inst().start) - width / 2;
  assert.ok(Math.abs(dev.wave.start / SCALE - start) < 1e-6, `view starts at ${dev.wave.start / SCALE}`);
  assert.ok(Math.abs((dev.wave.end - dev.wave.start) / SCALE - width) < 1e-6);
  assert.deepEqual(h.peaks.at(-1).bins, 600); assert.ok(Math.abs(h.peaks.at(-1).start - start) < 1e-6, 'sample.peaks for the new view');
  // A detent is now 1/600 of the narrower view; moving the point out of view moves the view.
  await dev.pressSlot(1); await dev.turn(-300);
  const s = inst().start;
  assert.ok(Math.abs(s - (.27 + 1 / 96000 - 300 * width / 600)) < 2e-5, String(s));
  assert.ok(dev.wave.start / SCALE <= s && dev.wave.end / SCALE >= s, 'the edited point stays in view');
  // End is bounded by Start; Delete resets.
  await dev.pressSlot(4); await dev.turn(1000); assert.equal(inst().end, 1);
  await dev.resetParam(); assert.equal(inst().end, 1);
  await dev.pressSlot(1); await dev.resetParam(); assert.equal(inst().start, 0);
  // Preview held plays note 60 of the instrument.
  const notes = [];
  h.ST.noteOn = (note, key, record, instrument) => notes.push(['on', note, key, instrument]); h.ST.noteOff = key => notes.push(['off', key]);
  await dev.pressSlot(0, { hold: true }); await dev.releaseSlot(0);
  assert.deepEqual(notes, [['on', 60, 'polyend-sample-preview', 0], ['off', 'polyend-sample-preview']]);
});

test('Play Mode arrows: the loops add Loop Start / Loop End and their markers; the mode change is one undo step, the focus stays', async () => {
  const { h, dev, E, inst } = await open('SAMPLE_PLAYBACK');
  const id = dev.page.pageId;
  await dev.pressSlot(7); await dev.pressSlot(7);
  assert.equal(inst().mode, 'forward'); assert.equal(dev.page.pageId, id);
  assert.equal(dev.focus, 6, 'the device keeps the focus on Play Mode');
  assert.deepEqual(dev.labels().slice(0, 6), ['Preview|1.000s', 'Start|0.500s', 'Loop Start|0.500s', 'Loop End|1.500s', 'End|1.500s', 'Zoom|1.00']);
  assert.deepEqual(kinds(dev, E), [['START', .25], ['END', .75], ['LOOP_START', .25], ['LOOP_END', .75]]);
  assert.deepEqual(h.undoLabels(), ['Tracker: sample play mode']);
  await dev.pressSlot(3); await dev.turn(-30);
  assert.equal(inst().loopEnd, .7);
  await dev.pressSlot(2); await dev.turn(100); assert.ok(inst().loopStart < inst().loopEnd, 'loop start stays before loop end');
  // Moving the region keeps the loop inside it.
  await dev.pressSlot(4); await dev.turn(-60); assert.equal(inst().end, .65); assert.ok(inst().loopEnd <= .65);
  await dev.pressSlot(6); await dev.pressSlot(6); assert.equal(inst().mode, 'oneshot', 'left arrow');
});

test('Slice mode: Slice n of N, Adjust, Add, Remove (and Insert / Delete), page 2 Auto and Evenly with the stock rewrite question', async () => {
  const { h, dev, E, inst } = await open('SAMPLE_PLAYBACK', (h, p) => { Object.assign(p.instruments[0], { mode: 'slice', start: 0, end: 1, slicePoints: [0, .5], slices: [0, .5], sliceCount: 2 }); });
  assert.deepEqual(dev.labels(), ['Slice|1 of 2', 'Adjust|0.000s', 'Add|', 'Remove|', 'Zoom|1.00', 'More|', 'Play Mode|Slice', '|']);
  assert.ok(dev.slot(1).flags & E.SlotFlags.INACTIVE, 'the first slice starts at the region start');
  assert.ok(dev.slot(5).flags & E.SlotFlags.DOTS); assert.equal(dev.page.pageCount, 2);
  assert.deepEqual(kinds(dev, E), [['START', 0], ['END', 1], ['SLICE', .5], ['SLICE_SELECTED', 0]]);
  dev.focus = 0; await dev.turn(1);
  assert.equal(dev.slot(0).bottom, '2 of 2'); assert.equal(dev.slot(1).bottom, '1.000s'); assert.deepEqual(h.undoLabels(), [], 'choosing a slice is no edit');
  await dev.pressSlot(1); await dev.turn(6);
  assert.deepEqual(plain(inst().slicePoints), [0, .51]); assert.equal(h.undoLabels().at(-1), 'Tracker: sample move slice');
  await dev.pressSlot(2);
  assert.deepEqual(plain(inst().slicePoints), [0, .51, .755]); assert.equal(dev.slot(0).bottom, '3 of 3');
  await dev.key(E.Key.INSERT); assert.equal(inst().slicePoints.length, 4);
  await dev.pressSlot(3); assert.equal(inst().slicePoints.length, 3); assert.equal(dev.slot(0).bottom, '3 of 3');
  await dev.key(E.Key.DELETE); assert.deepEqual(plain(inst().slicePoints), [0, .51]);
  await dev.pressSlot(0); await dev.resetParam(); assert.deepEqual(plain(inst().slicePoints), [0], 'Delete on Slice removes it');
  // Page 2.
  await dev.pressSlot(5);
  assert.deepEqual(dev.labels().slice(0, 3), ['Slice|Auto', 'Slice|Evenly', 'No of Slices|16']);
  await dev.pressSlot(2); await dev.turn(-12); assert.equal(dev.slot(2).bottom, '4');
  await dev.pressSlot(1);
  assert.deepEqual(plain(inst().slicePoints), [0, .25, .5, .75], 'no question while there are no slices');
  h.replies['sample.analyzeSlices'] = () => ({ slicePoints: [0, .1, .6] });
  await dev.pressSlot(0);
  const ask = dev.dialogs.at(-1);
  assert.equal(ask.text, 'The slices of this sample will be made again.\nContinue?');
  assert.deepEqual(plain(ask.buttons), [{ slot: 6, label: 'Cancel' }, { slot: 7, label: 'Confirm' }]);
  await dev.send('DIALOG_REPLY', { id: ask.id, slot: 7 }); await h.settle();
  assert.deepEqual(plain(inst().slicePoints), [0, .1, .6]); assert.equal(h.undoLabels().at(-1), 'Tracker: sample auto slice');
  const analyze = h.calls.find(call => call.command === 'sample.analyzeSlices');
  assert.equal(analyze.payload.instrument, 0); assert.equal(analyze.payload.path, PATH);
});

test('Granular: Preview, Position, Length, Shape, Loop, More; page 2 the engine\'s other grain parameters', async () => {
  const { h, dev, E, inst } = await open('SAMPLE_PLAYBACK', (h, p) => { Object.assign(p.instruments[0], { mode: 'granular', grainPosition: .5, grainSize: .08, grainLoop: 'cloud', grainShape: 'square', grainDensity: 2 }); });
  assert.deepEqual(dev.labels(), ['Preview|-', 'Position|1.000s', 'Length|80.0 ms', 'Shape|Square', 'Loop|Cloud', 'More|', 'Play Mode|Granular', '|']);
  assert.ok(dev.slot(3).flags & E.SlotFlags.INACTIVE, 'a cloud has no window shape');
  assert.deepEqual(kinds(dev, E), [['START', .25], ['END', .75], ['GRAIN', .5]]);
  await dev.pressSlot(1); await dev.turn(60); assert.equal(inst().grainPosition, .6);
  // Shape, Loop (and the wavetable Window) are VALUE slots, as stock: an option list would narrow the waveform.
  assert.deepEqual([dev.slot(2).kind, dev.slot(3).kind, dev.slot(4).kind], [E.SlotKind.VALUE, E.SlotKind.VALUE, E.SlotKind.VALUE]);
  await dev.pressSlot(4); await dev.turn(1); assert.equal(inst().grainLoop, 'forward');
  assert.ok(!(dev.slot(3).flags & E.SlotFlags.INACTIVE));
  await dev.showScreen(E.Screen.SAMPLE_PLAYBACK);
  assert.deepEqual(dev.labels().slice(0, 6).map(label => label.split('|')[0]), ['Density', 'Spray', 'Pitch rnd', 'Scan', 'Reverse', 'Stereo']);
  dev.focus = 0; await dev.turn(3); assert.equal(inst().grainDensity, 5);
  assert.deepEqual(h.undoLabels(), ['Tracker: sample grain position', 'Tracker: sample loop', 'Tracker: sample density']);
});

test('Wavetable: Preview, Position (window index), Window (frame size); a non-sampler or empty instrument: text and Load', async () => {
  const { h, dev, E, inst } = await open('SAMPLE_PLAYBACK', (h, p) => { Object.assign(p.instruments[0], { mode: 'wavetable', start: 0, end: 1, wavetablePosition: 0, wavetableFrameSize: 2048 }); });
  assert.deepEqual(dev.labels().slice(0, 3), ['Preview|-', 'Position|0', 'Window|2048']);
  assert.equal(dev.slot(2).kind, E.SlotKind.VALUE);
  await dev.pressSlot(2); await dev.turn(-1); assert.equal(inst().wavetableFrameSize, 1024); await dev.turn(1);
  await dev.pressSlot(1); await dev.turn(5); assert.equal(dev.slot(1).bottom, '5');
  assert.ok(Math.abs(inst().wavetablePosition - 5 / 45) < 1e-6, '96000 / 2048 = 46 windows');
  inst().type = 'plugin'; h.emit('status', {}); await h.settle();
  assert.match(dev.text, /not a sampler/); assert.equal(dev.slot(0).top, 'Load');
  await dev.pressSlot(0); assert.equal(dev.screenSet.screen, E.Screen.SAMPLE_LOADER);
});

test('Sample Editor: Start / End (SEL markers), Zoom, Undo after a sample edit, Apply through the app\'s sample edits, Amplifier page', async () => {
  const commands = [];
  const { h, dev, E, inst } = await open('SAMPLE_EDITOR', h => {
    h.win.STSampler.command = name => { commands.push(name); h.ST.mutate(`${name} sample`, p => { p.instruments[0].samplePath = `/Edits/${name}.wav`; }); return Promise.resolve(true); };
    h.ST.editSample = (operation, extra) => { commands.push([operation, plain(extra)]); h.ST.mutate(`${operation} sample`, () => {}); return Promise.resolve(true); };
  });
  assert.equal(dev.page.title, 'Sample Editor');
  assert.deepEqual(dev.labels(), ['Start|0.500s', 'End|1.500s', 'Zoom|1.00', 'Undo|', '|', 'Apply|', 'Effect|Crop', '|']);
  assert.ok(dev.slot(3).flags & E.SlotFlags.INACTIVE, 'no sample edit to undo yet');
  assert.deepEqual(plain(dev.slot(6).options), ['Crop', 'Reverse', 'Normalize', 'Fade In', 'Fade Out', 'Amplifier', 'Remove DC', 'Silence']);
  assert.ok(dev.slot(6).flags & E.SlotFlags.ARROWS); assert.equal(dev.slot(6).span, 2);
  assert.deepEqual(kinds(dev, E), [['SEL_START', .25], ['SEL_END', .75]]);
  dev.focus = 0; await dev.turn(-150); assert.equal(inst().start, 0);
  await dev.pressSlot(5); await h.settle();
  assert.deepEqual(commands, ['trim']); assert.equal(h.undoLabels().at(-1), 'Tracker: sample edit crop');
  assert.ok(!(dev.slot(3).flags & E.SlotFlags.INACTIVE), 'Undo after a sample edit');
  const performed = [];
  h.ST.perform = name => performed.push(name);
  await dev.pressSlot(3); assert.deepEqual(performed, ['undo']);
  // Effect list: right arrow to Reverse, Normalize, ... Amplifier.
  await dev.pressSlot(7); for (let i = 0; i < 5; i++) await dev.pressSlot(7);
  assert.equal(dev.slot(6).bottom, 'Amplifier'); assert.equal(dev.page.title, 'Sample Editor 1/2');
  assert.deepEqual(dev.labels()[5], 'Select|effect');
  await dev.pressSlot(4 + 1);
  assert.equal(dev.page.title, 'Sample Editor Amplifier');
  assert.deepEqual(dev.labels(), ['Amplifier|-3.0 dB', '|', '|', '|', '|', 'Back|', '|', 'Apply|']);
  dev.focus = 0; await dev.turn(12); assert.equal(dev.slot(0).bottom, '+3.0 dB');
  await dev.pressSlot(7); await h.settle();
  assert.deepEqual(commands.at(-1), ['gain', { decibels: 3 }]); assert.equal(h.undoLabels().at(-1), 'Tracker: sample edit amplifier');
  await dev.pressSlot(5); assert.equal(dev.page.title, 'Sample Editor 1/2');
  // Every other effect applies directly.
  await dev.pressSlot(6); await dev.pressSlot(6); assert.equal(dev.slot(6).bottom, 'Fade Out');
  await dev.pressSlot(5); await h.settle(); assert.equal(commands.at(-1), 'fadeOut');
});

test('Sample Recorder: config (Source, Metronome, Level, Gain, Monitor, Record), recording (Stop, elapsed), the take, Crop, Undo, Save', async () => {
  const { h, dev, E } = await open('SAMPLE_RECORDER', h => {
    h.state.audio = { inputs: [{ id: 3, uid: 'usb', name: 'Audio 4c', inputChannels: 4 }], inputDevice: 3, inputChannels: [2, 3], inputMetering: false, monitoring: false };
    h.replies['audio.configure'] = payload => ({ inputMetering: !!payload.inputMeter, monitoring: !!payload.monitor });
    h.replies['audio.record'] = () => ({ recording: true, path: '/Rec/take.wav' });
    h.replies['audio.stopRecord'] = () => ({ recording: false, path: '/Rec/take.wav', duration: 4, frames: 192000 });
    h.replies['sample.load'] = () => ({ path: '/Rec/take.wav', duration: 4, frames: 192000, peaks: [.5, .5] });
    h.replies['sample.edit'] = payload => ({ path: '/Edits/take-trim.wav', duration: 4 * (payload.end - payload.start) });
  });
  assert.equal(dev.page.title, 'Sample Recorder');
  assert.deepEqual(dev.labels(), ['Source|Audio 4c', '|', '|', 'Metronome|Off', 'Level|-inf dB', 'Gain|-', 'Monitor|Off', 'Record|']);
  assert.deepEqual(plain(dev.slot(0).options), ['Master', 'Audio 4c']);
  assert.equal(dev.page.flags & E.PageFlags.HAS_WAVE, 0, 'no wave on the config page (the device would keep asking for one)');
  assert.ok(dev.slot(7).flags & E.SlotFlags.ACCENT); assert.ok(dev.slot(5).flags & E.SlotFlags.INACTIVE);
  const configured = h.calls.filter(call => call.command === 'audio.configure').map(call => plain(call.payload));
  assert.deepEqual(configured[0], { inputDevice: 3, inputChannels: [2, 3], inputMeter: true, monitor: false, monitorVolume: .7 }, 'the meter runs while the screen shows');
  h.emit('status', { inputPeakLeft: .5, inputPeakRight: .25 }); await h.settle();
  assert.equal(dev.slot(4).bottom, '-6.0 dB'); assert.equal(dev.slot(4).norm, Math.round(.5 * 65535));
  await dev.pressSlot(6); await dev.pressSlot(6); assert.equal(dev.slot(6).bottom, 'On');
  assert.equal(h.calls.filter(call => call.command === 'audio.configure').at(-1).payload.monitor, true);
  // Record (the Rec key does the same).
  await dev.key(E.Key.REC); await h.settle();
  const started = h.calls.find(call => call.command === 'audio.record');
  assert.deepEqual(plain(started.payload), { source: 'input', name: 'Tracker take', monitor: true, monitorVolume: .7 });
  assert.deepEqual(dev.labels(), ['|', '|', '|', '|', '|', '|', '|', 'Stop|']);
  h.emit('status', { recordingDuration: 3.25 }); await h.settle();
  assert.equal(dev.page.title, 'Sample Recorder 0:03.3');
  await dev.pressSlot(7); await h.settle();
  // The take.
  assert.deepEqual(dev.labels(), ['Preview|4.000s', 'Start Point|0.000s', 'End Point|4.000s', 'Zoom|1.00', 'Crop|', 'Undo|', 'Cancel|', 'Save|']);
  assert.ok(dev.page.flags & E.PageFlags.HAS_WAVE, 'the take has its wave');
  assert.ok(dev.slot(4).flags & E.SlotFlags.INACTIVE); assert.ok(dev.slot(5).flags & E.SlotFlags.INACTIVE);
  assert.equal(h.calls.find(call => call.command === 'sample.load').payload.instrument, h.state.project.instruments.length, 'decoded for the next slot');
  assert.deepEqual(kinds(dev, E), [['START', 0], ['END', 1]]);
  dev.focus = 1; await dev.turn(150); assert.equal(dev.slot(1).bottom, '1.000s');
  assert.deepEqual(h.undoLabels(), [], 'the take is not the project');
  const mark = h.calls.length;
  await dev.pressSlot(0, { hold: true }); await dev.releaseSlot(0);
  assert.deepEqual(h.calls.slice(mark).map(call => call.command).filter(name => name.startsWith('sample.')), ['sample.preview', 'sample.stopPreview']);
  await dev.pressSlot(4); await h.settle();
  assert.deepEqual(plain(h.calls.find(call => call.command === 'sample.edit').payload), { instrument: h.state.project.instruments.length, path: '/Rec/take.wav', operation: 'trim', start: .25, end: 1 });
  assert.deepEqual(dev.labels().slice(0, 3), ['Preview|3.000s', 'Start Point|0.000s', 'End Point|3.000s']);
  await dev.pressSlot(5); assert.equal(dev.slot(1).bottom, '1.000s', 'Undo restores the take before the crop');
  await dev.pressSlot(4); await h.settle();
  // Save: the take becomes a new sampler instrument named on the keyboard.
  const loads = [];
  h.ST.loadSampleAsNew = async path => { loads.push(path); h.ST.mutate('add sample instrument', p => { p.instruments.push({ ...h.ST.instrumentDefaults(p.instruments.length, 'take-trim', 'sample'), samplePath: path }); }); return {}; };
  const index = h.state.project.instruments.length;
  await dev.pressSlot(7);
  const keyboard = dev.textInputs.at(-1);
  assert.deepEqual(plain(keyboard.buttons), [{ slot: 5, label: 'Cancel' }, { slot: 6, label: 'Save & Load' }, { slot: 7, label: 'Save' }]);
  assert.equal(keyboard.initial, 'Rec 01');
  await dev.send('TEXT_RESULT', { id: keyboard.id, slot: 6, text: 'Bass Hit' }); await h.settle();
  assert.deepEqual(loads, ['/Edits/take-trim.wav']);
  assert.equal(h.state.project.instruments[index].name, 'Bass Hit');
  assert.deepEqual(h.undoLabels().slice(-2), ['Tracker: record sample Bass Hit', 'Tracker: name recorded sample']);
  assert.equal(dev.screenSet.screen, E.Screen.SAMPLE_PLAYBACK, 'Save & Load opens the new sample');
  await dev.showScreen(E.Screen.SAMPLE_RECORDER);
  assert.equal(dev.slot(7).top, 'Record'); assert.match(dev.text, /Saved "Bass Hit"/);
  // Leaving the screen puts the input settings back.
  await dev.showScreen(E.Screen.PATTERN); await h.settle();
  assert.deepEqual(plain(h.calls.filter(call => call.command === 'audio.configure').at(-1).payload), { inputMeter: false, monitor: false, monitorVolume: .7, inputDevice: 3, inputChannels: [2, 3] });
});

test('Sample Recorder: Master needs no input; an empty take goes back; Cancel asks first', async () => {
  const { h, dev, E } = await open('SAMPLE_RECORDER', h => {
    h.replies['audio.record'] = () => ({ recording: true, path: '/Rec/m.wav' });
    h.replies['audio.stopRecord'] = () => ({ recording: false, path: '/Rec/m.wav', duration: 0, frames: 0 });
  });
  assert.equal(dev.slot(0).bottom, 'Master'); assert.ok(dev.slot(6).flags & E.SlotFlags.INACTIVE, 'no monitor for Master');
  await dev.pressSlot(7); await h.settle();
  assert.deepEqual(plain(h.calls.find(call => call.command === 'audio.record').payload), { source: 'master', name: 'Tracker take' });
  assert.ok(!h.calls.some(call => call.command === 'audio.configure'));
  await dev.key(E.Key.REC); await h.settle();
  assert.equal(dev.slot(7).top, 'Record'); assert.match(dev.lastToast(), /No audio captured/);
  h.replies['audio.stopRecord'] = () => ({ recording: false, path: '/Rec/m.wav', duration: 1, frames: 48000 });
  await dev.pressSlot(7); await h.settle(); await dev.pressSlot(7); await h.settle();
  assert.equal(dev.slot(6).top, 'Cancel');
  await dev.pressSlot(6);
  assert.equal(dev.dialogs.at(-1).text, 'The edits of this take will be discarded.\nContinue?');
  await dev.send('DIALOG_REPLY', { id: dev.dialogs.at(-1).id, slot: 6 }); assert.equal(dev.slot(6).top, 'Cancel');
  await dev.pressSlot(6); await dev.send('DIALOG_REPLY', { id: dev.dialogs.at(-1).id, slot: 7 });
  assert.equal(dev.slot(7).top, 'Record');
});

(async () => {
  let failed = 0;
  for (const { name, run } of tests) {
    try { await run(); console.log(`PASS ${name}`); } catch (error) { failed++; console.error(`FAIL ${name}\n${error.stack}`); }
  }
  if (failed) { console.error(`${failed} of ${tests.length} failed`); process.exit(1); }
  console.log(`All ${tests.length} Polyend sample page tests passed`);
})();
