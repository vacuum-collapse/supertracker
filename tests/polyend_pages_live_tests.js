'use strict';
// Polyend Tracker controller: a parameter turned from the device is heard while the jog turns (ui/polyend-pages.js
// "Live"). Every PARAM_TURN sends the live request the app itself uses while a control moves (plugin.parameter for
// plug-in and built-in effect parameters, engine.instrumentParameter for sampler parameters, an immediate
// engine.project for project values without a live command), coalesced to one request per parameter per LIVE_MS with
// the latest value; the device's slot follows every detent; the edit stays one undo step per gesture.
const assert = require('node:assert/strict');
const { session, plain, proto, tick } = require('./polyend_fake_device');
const tests = [], test = (name, run) => tests.push({ name, run });
const E = proto.enums;

async function open(screen, setup) {
  const h = session();
  h.state.native = true;
  if (setup) setup(h, h.state.project);
  const dev = await h.connect();
  await dev.showScreen(screen);
  return { h, dev, p: () => h.state.project };
}
/** One PARAM_TURN of the focused slot (dev.focus) in the current gesture, without letting time pass. */
async function turnNow(h, dev, delta = 1, { mods = 0, gesture } = {}) {
  if (!dev.gesture) dev.newGesture();
  h.emit('polyend.frames', { session: h.sessionId, frames: [proto.hex('PARAM_TURN', { pageId: dev.page.pageId, slotMask: 1 << dev.focus, delta, mods, gesture: gesture ?? dev.gesture })] });
  await tick(); dev.pump();
}
/** n turns `gap` ms apart (a fast continuous jog turn: one gesture). */
async function jog(h, dev, n, { delta = 1, gap = 5 } = {}) {
  for (let i = 0; i < n; i++) { await turnNow(h, dev, delta); h.advance(gap); await tick(); dev.pump(); }
}
async function wait(h, dev, ms) { for (let t = 0; t < ms; t += 50) { h.advance(50); await tick(); } await tick(); dev.pump(); }
const requests = (h, command, from = 0) => h.calls.slice(from).filter(call => call.command === command);
const params = (count, prefix = 'P') => Array.from({ length: count }, (_, i) => ({ address: String(i), name: `${prefix}${i + 1}`, normalized: .5, display: '50%', writable: true }));
const close = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;
/** The plug-in pages console commits with plugin.state: the host answers with the descriptor and a state. */
function stateReply(h) {
  h.replies['plugin.state'] = payload => ({ ...plain(h.state.project.audioPlugins.find(item => item.instanceID === payload.instanceID)), state: 'STATE' });
}

// ---- (a) insert effects: a third-party plug-in (the reported case: Raum) and a built-in effect -----------------
function insertSetup(h, p) {
  h.state.track = 0; h.state.instrument = 0; p.tracks[0].instrument = 0;
  h.owner = `track:${p.tracks[0].routingID}`;
  p.audioPlugins.push({ owner: h.owner, kind: 'effect', slot: 0, instanceID: 'raum-1', name: 'Raum', component: 'vst3:raum', parameters: params(4, 'Raum ') },
    { owner: 'master', kind: 'effect', slot: 0, instanceID: 'stfx-1', name: 'Compressor', component: 'stfx:compressor', parameters: params(3, 'Comp ') });
  stateReply(h);
}

test('insert (Raum on a track): one turn sends plugin.parameter at once and the slot follows', async () => {
  const { h, dev } = await open(E.Screen.PLUGIN, insertSetup);
  await dev.selectList(0, 1);
  assert.equal(dev.page.title, 'Raum');
  dev.focus = 2; dev.newGesture();
  const from = h.calls.length, log = dev.log.length;
  await turnNow(h, dev, -1);
  const sent = requests(h, 'plugin.parameter', from);
  assert.equal(sent.length, 1, 'sent before any time passed');
  assert.deepEqual(plain(sent[0].payload), { owner: h.owner, kind: 'effect', slot: 0, instanceID: 'raum-1', address: '0', value: .49, normalized: true });
  const update = dev.sent('SLOT_UPDATE', log).find(m => m.slot === 2);
  assert.ok(update && close(update.norm / 65535, .49, 1e-4), 'SLOT_UPDATE with the new bar');
  assert.deepEqual(dev.errors, []);
});

test('insert: a burst of 30 turns is heard during the burst (bounded, the last value last) and is one console undo step', async () => {
  const { h, dev, p } = await open(E.Screen.PLUGIN, insertSetup);
  await dev.selectList(0, 1);
  dev.focus = 2; dev.newGesture();
  const from = h.calls.length;
  await jog(h, dev, 30, { delta: -1, gap: 5 });           // 150 ms of continuous turning
  const during = requests(h, 'plugin.parameter', from);
  assert.ok(during.length >= 5, `heard during the burst (${during.length} requests)`);
  assert.ok(during.length <= Math.ceil(150 / h.PT.pages.live.LIVE_MS) + 2, `coalesced (${during.length} requests for 30 turns)`);
  await wait(h, dev, 20);
  const all = requests(h, 'plugin.parameter', from);
  assert.ok(close(all.at(-1).payload.value, .2), `the last request carries the final value (${all.at(-1).payload.value})`);
  assert.equal(h.undoLabels().length, 0, 'no undo step while the gesture is open');
  await wait(h, dev, 1000);
  assert.deepEqual(h.undoLabels(), ['Adjust Raum 1'], 'the console\'s single step for the gesture');
  assert.equal(p().audioPlugins.find(x => x.instanceID === 'raum-1').state, 'STATE');
  // A second gesture is a second step.
  dev.newGesture(); await jog(h, dev, 5, { delta: 1 }); await wait(h, dev, 1000);
  assert.deepEqual(h.undoLabels(), ['Adjust Raum 1', 'Adjust Raum 1']);
  assert.ok(dev.slot(2).bottom.length > 0);
  assert.deepEqual(dev.errors, []);
});

test('insert: a built-in effect on the master chain is live the same way', async () => {
  const { h, dev } = await open(E.Screen.PLUGIN, insertSetup);
  await dev.showScreen(E.Screen.PLUGIN);                     // Perform again: Master (track 0 is in no group)
  assert.equal(dev.page.rightTitle, 'Master');
  dev.focus = 2; dev.newGesture();
  const from = h.calls.length;
  await turnNow(h, dev, 1);
  const sent = requests(h, 'plugin.parameter', from);
  assert.equal(sent.length, 1);
  assert.deepEqual(plain(sent[0].payload), { owner: 'master', kind: 'effect', slot: 0, instanceID: 'stfx-1', address: '0', value: .51, normalized: true });
  assert.deepEqual(dev.errors, []);
});

test('insert: undo during an open gesture commits it first, undoes it, and no older value reaches the engine after', async () => {
  const { h, dev, p } = await open(E.Screen.PLUGIN, insertSetup);
  await dev.selectList(0, 1);
  dev.focus = 2; dev.newGesture();
  await turnNow(h, dev, -1); h.advance(5); await turnNow(h, dev, -1);   // the second one waits for LIVE_MS
  assert.equal(h.PT.pages.live.pending().length, 1);
  const undone = h.app.undo();
  for (let i = 0; i < 20; i++) await tick();
  await undone;
  const from = h.calls.length;
  await wait(h, dev, 1000);
  assert.equal(requests(h, 'plugin.parameter', from).length, 0, 'the queued live value was dropped by the undo');
  assert.deepEqual(h.undoLabels(), [], 'the gesture was committed and then undone');
  assert.ok(close(p().audioPlugins.find(x => x.instanceID === 'raum-1').parameters[0].normalized, .5));
  assert.deepEqual(dev.errors, []);
});

test('insert: a project load drops queued live values; nothing is written into the new project', async () => {
  const { h, dev } = await open(E.Screen.PLUGIN, insertSetup);
  await dev.selectList(0, 1);
  dev.focus = 2; dev.newGesture();
  await turnNow(h, dev, -1); h.advance(5); await turnNow(h, dev, -1);
  const fresh = h.ST.demoProject(); h.ST.normalize(fresh);
  h.state.project = fresh; h.win.STPolyend.event('project.loaded', {});
  const from = h.calls.length;
  await wait(h, dev, 50);
  assert.equal(requests(h, 'plugin.parameter', from).filter(call => call.payload.instanceID === 'raum-1').length, 0);
  assert.deepEqual(plain(h.PT.pages.live.pending()), []);
  assert.equal(fresh.audioPlugins.some(x => x.instanceID === 'raum-1'), false);
  assert.deepEqual(dev.errors, []);
});

// ---- (b) instrument plug-ins and NKS pages ------------------------------------------------------------------
function pluginInstrument(h, p) {
  Object.assign(p.instruments[0], { type: 'plugin', name: 'Pigments' });
  h.state.track = 0; p.tracks[0].instrument = 0;
  h.owner = `track:${p.tracks[0].routingID}`;
  p.audioPlugins.push({ owner: h.owner, kind: 'instrument', slot: 0, instanceID: 'pig-1', name: 'Pigments', component: 'aumu:pigm', parameters: params(8, 'Macro ') });
  stateReply(h);
}

test('instrument plug-in: plugin.parameter per turn at once, coalesced in a burst, one console step per gesture', async () => {
  const { h, dev } = await open(E.Screen.INSTRUMENT, pluginInstrument);
  assert.equal(dev.page.title, 'Pigments 1/3');
  dev.focus = 1; dev.newGesture();
  let from = h.calls.length;
  await turnNow(h, dev, 1);
  let sent = requests(h, 'plugin.parameter', from);
  assert.equal(sent.length, 1);
  assert.deepEqual(plain(sent[0].payload), { owner: h.owner, kind: 'instrument', slot: 0, instanceID: 'pig-1', address: '1', value: .51, normalized: true });
  await wait(h, dev, 1000);
  assert.deepEqual(h.undoLabels(), ['Adjust Macro 2']);
  dev.newGesture(); from = h.calls.length;
  await jog(h, dev, 30, { delta: 1 });
  sent = requests(h, 'plugin.parameter', from);
  assert.ok(sent.length >= 5 && sent.length <= 12, `${sent.length} requests during 30 turns`);
  await wait(h, dev, 1000);
  assert.ok(close(requests(h, 'plugin.parameter', from).at(-1).payload.value, .81));
  assert.deepEqual(h.undoLabels(), ['Adjust Macro 2', 'Adjust Macro 2']);
  assert.deepEqual(dev.errors, []);
});

test('NKS pages: the NKS console adjusts; plugin.parameter goes to the instrument plug-in at once', async () => {
  const calls = [];
  const { h, dev } = await open(E.Screen.INSTRUMENT, (h, p) => {
    pluginInstrument(h, p);
    const knob = (name, address, value) => ({ name, address, value, display: `${Math.round(value * 100)}`, writable: true });
    const pages = [{ name: 'Main', knobs: [knob('Cut', '17', .5), knob('Res', '18', .1)] }];
    h.win.STNKSControls.controller = {
      layout: () => ({ name: 'Analog Lab', instanceID: 'pig-1', loaded: true, error: '', page: 0, pages }),
      view: () => ({ page: 0, knobs: pages[0].knobs }),
      setPage: () => true,
      adjust: (index, delta) => { calls.push(['adjust', index, delta]); pages[0].knobs[index].value = Number((pages[0].knobs[index].value + delta).toFixed(6)); return pages[0].knobs[index].value; }
    };
  });
  assert.equal(dev.page.title, 'Analog Lab 1/2');
  dev.focus = 0; dev.newGesture();
  const from = h.calls.length;
  await jog(h, dev, 10, { delta: -1, gap: 4 });
  const sent = requests(h, 'plugin.parameter', from);
  assert.equal(calls.length, 10, 'every turn reaches the console');
  assert.ok(sent.length >= 2 && sent.length <= 5, `${sent.length} requests`);
  assert.deepEqual(plain(sent[0].payload), { owner: h.owner, kind: 'instrument', slot: 0, instanceID: 'pig-1', address: '17', value: .49, normalized: true });
  await wait(h, dev, 30);
  assert.ok(close(requests(h, 'plugin.parameter', from).at(-1).payload.value, .4));
  assert.deepEqual(dev.errors, []);
});

// ---- (c) sampler instrument parameters ----------------------------------------------------------------------
test('sampler: engine.instrumentParameter at once per turn; a burst is coalesced; one "Tracker:" step per gesture', async () => {
  const { h, dev, p } = await open(E.Screen.INSTRUMENT, (h, p) => { Object.assign(p.instruments[0], { volume: .5, cutoff: 1000, tune: 0 }); });
  assert.equal(dev.page.title, 'Instrument Parameters 1/3');
  dev.focus = 0; dev.newGesture();
  let from = h.calls.length, log = dev.log.length;
  await turnNow(h, dev, 1);
  let sent = requests(h, 'engine.instrumentParameter', from);
  assert.equal(sent.length, 1);
  assert.deepEqual(plain(sent[0].payload), { instrument: 0, target: 'instrumentVolume', value: .51 });
  assert.equal(requests(h, 'engine.project', from).length, 0, 'a live target needs no project publication');
  assert.ok(dev.sent('SLOT_UPDATE', log).some(m => m.slot === 0 && m.bottom === '-5.85 dB'));
  from = h.calls.length;
  await jog(h, dev, 29, { delta: 1 });
  sent = requests(h, 'engine.instrumentParameter', from);
  assert.ok(sent.length >= 5 && sent.length <= 12, `${sent.length} requests during the burst`);
  await wait(h, dev, 1000);
  assert.equal(p().instruments[0].volume, .8);
  assert.equal(requests(h, 'engine.instrumentParameter', from).at(-1).payload.value, .8, 'the last request carries the final value');
  assert.deepEqual(h.undoLabels(), ['Tracker: instrument volume']);
  // Tune (semitones) and cutoff: their engine targets.
  dev.focus = 2; dev.newGesture(); from = h.calls.length;
  await turnNow(h, dev, 3);
  assert.deepEqual(plain(requests(h, 'engine.instrumentParameter', from)[0].payload), { instrument: 0, target: 'tune', value: 3 });
  dev.focus = 5; dev.newGesture(); from = h.calls.length;
  await turnNow(h, dev, 1);
  const cutoff = requests(h, 'engine.instrumentParameter', from)[0].payload;
  assert.equal(cutoff.target, 'cutoff'); assert.equal(cutoff.value, p().instruments[0].cutoff);
  assert.deepEqual(h.undoLabels(), ['Tracker: instrument volume', 'Tracker: instrument tune', 'Tracker: instrument cutoff']);
  // Filter Type has no live target: the project is published at once.
  dev.focus = 4; dev.newGesture(); from = h.calls.length;
  await turnNow(h, dev, 1); await tick(); await tick();
  const published = requests(h, 'engine.project', from);
  assert.equal(published.length, 1); assert.equal(published[0].payload.project.instruments[0].filterType, p().instruments[0].filterType);
  assert.deepEqual(dev.errors, []);
});

test('sampler: the envelope and LFO parameters of page 3 are live too', async () => {
  const { h, dev, p } = await open(E.Screen.INSTRUMENT, (h, p) => { Object.assign(p.instruments[0], { attack: .01, lfoDepth: .2 }); });
  await dev.pressSlot(7); await dev.pressSlot(7);
  assert.equal(dev.page.title, 'Instrument Automation 3/3');
  dev.focus = 3; dev.newGesture();
  let from = h.calls.length;
  await turnNow(h, dev, 5);
  assert.deepEqual(plain(requests(h, 'engine.instrumentParameter', from)[0].payload), { instrument: 0, target: 'attack', value: p().instruments[0].attack });
  await dev.pressSlot(1); await dev.pressSlot(1); await dev.pressSlot(1); // Destination: LFO 1
  assert.equal(dev.slot(0).bottom, 'LFO 1');
  dev.focus = 5; dev.newGesture(); from = h.calls.length;
  await turnNow(h, dev, 1);
  assert.deepEqual(plain(requests(h, 'engine.instrumentParameter', from)[0].payload), { instrument: 0, target: 'lfoDepth', value: .21 });
  assert.deepEqual(dev.errors, []);
});

test('sampler: start / loop points on Sample Playback are live (engine.instrumentParameter)', async () => {
  const { h, dev, p } = await open(E.Screen.SAMPLE_PLAYBACK, (h, p) => {
    Object.assign(p.instruments[0], { mode: 'forward', start: 0, end: 1, loopStart: .2, loopEnd: .8 });
  });
  assert.equal(dev.page.title, 'Sample Playback');
  dev.focus = 2; dev.newGesture();                         // Loop Start
  const from = h.calls.length;
  await jog(h, dev, 10, { delta: 1 });
  await wait(h, dev, 30);
  const sent = requests(h, 'engine.instrumentParameter', from).filter(call => call.payload.target === 'loopStart');
  assert.ok(sent.length >= 2 && sent.length <= 6, `${sent.length} requests`);
  assert.equal(sent.at(-1).payload.value, p().instruments[0].loopStart);
  assert.ok(p().instruments[0].loopStart > .2);
  await wait(h, dev, 1000);
  assert.deepEqual(h.undoLabels(), ['Tracker: sample loop start']);
  assert.deepEqual(dev.errors, []);
});

// ---- (d) mixers and the master volume; (e) Master Reverb / Delay; tempo and swing ------------------------------
test('master volume: engine.project at once per turn, a burst bounded with the final value, one step per gesture', async () => {
  const { h, dev, p } = await open(E.Screen.MASTER, (h, p) => { p.masterVolume = .5; });
  dev.focus = 0; dev.newGesture();
  let from = h.calls.length;
  const log = dev.log.length;
  await turnNow(h, dev, 1); await tick(); await tick();
  let sent = requests(h, 'engine.project', from);
  assert.equal(sent.length, 1, 'published without waiting for the 100 ms engine sync');
  assert.equal(sent[0].payload.project.masterVolume, .51);
  assert.ok(dev.sent('SLOT_UPDATE', log).some(m => m.slot === 0));
  from = h.calls.length;
  await jog(h, dev, 29, { delta: 1 });
  sent = requests(h, 'engine.project', from);
  assert.ok(sent.length >= 5 && sent.length <= 12, `${sent.length} publications during the burst`);
  await wait(h, dev, 1000);
  assert.equal(requests(h, 'engine.project', from).at(-1).payload.project.masterVolume, .8);
  assert.deepEqual(h.undoLabels(), ['Tracker: master volume']);
  dev.newGesture(); await jog(h, dev, 3, { delta: -1 }); await wait(h, dev, 1000);
  assert.deepEqual(h.undoLabels(), ['Tracker: master volume', 'Tracker: master volume']);
  assert.equal(p().masterVolume, .77);
  assert.deepEqual(dev.errors, []);
});

test('Track Mixer (hold + jog) and Global Mixer volumes are published while turning', async () => {
  const { h, dev, p } = await open(E.Screen.MASTER, (h, p) => { p.tracks[0].volume = .5; });
  await dev.showScreen(E.Screen.MASTER);
  assert.equal(dev.page.title, 'Track Mixer 2/3');
  await dev.pressSlot(0, { hold: true });
  dev.focus = 0; dev.newGesture();
  let from = h.calls.length;
  await turnNow(h, dev, -1); await tick(); await tick();
  assert.equal(requests(h, 'engine.project', from)[0].payload.project.tracks[0].volume, .49);
  await dev.releaseSlot(0);
  assert.equal(p().tracks[0].mute, false, 'hold + jog does not mute');
  await dev.showScreen(E.Screen.MASTER);
  assert.equal(dev.page.title, 'Global Mixer 3/3');
  dev.focus = 1; dev.newGesture(); from = h.calls.length;  // the Reverb return
  await turnNow(h, dev, 1); await tick(); await tick();
  assert.equal(requests(h, 'engine.project', from)[0].payload.project.reverb.mix, p().reverb.mix);
  assert.deepEqual(dev.errors, []);
});

test('Master Reverb / Delay, tempo and swing are published while turning', async () => {
  const { h, dev, p } = await open(E.Screen.MASTER, (h, p) => { p.reverb = { size: .7, damping: .4, mix: .25, predelay: 0 }; p.bpm = 120; p.swing = 0; });
  dev.focus = 6; dev.newGesture();
  let from = h.calls.length;
  await turnNow(h, dev, 1); await tick(); await tick();
  assert.equal(requests(h, 'engine.project', from)[0].payload.project.bpm, 121);
  dev.focus = 7; dev.newGesture(); h.advance(20); from = h.calls.length;
  await turnNow(h, dev, 5); await tick(); await tick();
  assert.equal(requests(h, 'engine.project', from)[0].payload.project.swing, .05);
  await dev.pressSlot(1);
  assert.equal(dev.page.title, 'Master Reverb');
  dev.focus = 5; dev.newGesture(); h.advance(20); from = h.calls.length;
  await jog(h, dev, 10, { delta: -1 });
  await wait(h, dev, 30);
  const sent = requests(h, 'engine.project', from);
  assert.ok(sent.length >= 2 && sent.length <= 6, `${sent.length} publications`);
  assert.equal(sent.at(-1).payload.project.reverb.mix, .15);
  await dev.pressSlot(7); await dev.pressSlot(2);
  assert.equal(dev.page.title, 'Master Delay');
  dev.focus = 4; dev.newGesture(); h.advance(20); from = h.calls.length;
  await turnNow(h, dev, 1); await tick(); await tick();
  assert.equal(requests(h, 'engine.project', from)[0].payload.project.delay.feedback, p().delay.feedback);
  assert.deepEqual(dev.errors, []);
});

// ---- Consistency: undo, save, load and a session drop during an open gesture -------------------------------------
test('undo during an open mixer gesture: the engine gets the restored project; turning on is a new step', async () => {
  const { h, dev, p } = await open(E.Screen.MASTER, (h, p) => { p.masterVolume = .5; });
  dev.focus = 0; dev.newGesture();
  await turnNow(h, dev, 1); h.advance(5); await turnNow(h, dev, 1); // the second publication waits for LIVE_MS
  await h.app.undo();
  assert.equal(p().masterVolume, .5);
  const from = h.calls.length;
  await wait(h, dev, 300);
  const sent = requests(h, 'engine.project', from);
  assert.ok(sent.length >= 1 && sent.every(call => call.payload.project.masterVolume === .5), 'only the restored value reaches the engine');
  await turnNow(h, dev, 1); await wait(h, dev, 1000);
  assert.equal(p().masterVolume, .51);
  assert.deepEqual(h.undoLabels(), ['Tracker: master volume']);
  assert.deepEqual(dev.errors, []);
});

test('save during an open gesture saves the value turned so far; the gesture goes on and nothing is lost', async () => {
  const { h, dev, p } = await open(E.Screen.MASTER, (h, p) => { p.masterVolume = .5; });
  h.replies['project.save'] = payload => ({ project: payload.project, path: '/tmp/x.stproj', saved: true });
  dev.focus = 0; dev.newGesture();
  await jog(h, dev, 5, { delta: 1 });
  const saved = h.app.projectAction('save');
  for (let i = 0; i < 30; i++) await tick();
  await saved;
  const save = requests(h, 'project.save').at(-1);
  assert.equal(save.payload.project.masterVolume, .55, 'the save holds every turn so far');
  await jog(h, dev, 5, { delta: 1 }); await wait(h, dev, 1000);
  assert.equal(p().masterVolume, .6);
  const last = requests(h, 'engine.project').at(-1).payload.project;
  assert.equal(last.masterVolume, .6, 'the engine has the final value');
  assert.ok(h.undoLabels().every(label => label === 'Tracker: master volume') && h.undoLabels().length <= 2);
  assert.deepEqual(dev.errors, []);
});

test('a project load during an open gesture: queued sends are dropped; the new project is not written', async () => {
  const { h, dev } = await open(E.Screen.MASTER, (h, p) => { p.masterVolume = .5; });
  dev.focus = 0; dev.newGesture();
  await turnNow(h, dev, 1); h.advance(5); await turnNow(h, dev, 1);
  const fresh = h.ST.demoProject(); h.ST.normalize(fresh); fresh.masterVolume = 1.2;
  h.state.project = fresh; h.state.undo = []; h.win.STPolyend.event('project.loaded', {});
  assert.deepEqual(plain(h.PT.pages.live.pending()), []);
  const from = h.calls.length;
  await wait(h, dev, 1000);
  assert.equal(fresh.masterVolume, 1.2, 'nothing of the old gesture is written into the new project');
  assert.equal(requests(h, 'engine.project', from).filter(call => call.payload.project.masterVolume === .52).length, 0, 'nor published');
  // The next turn edits the new project (the same page shows it), as its own undo step.
  await turnNow(h, dev, 1); await wait(h, dev, 1000);
  assert.equal(fresh.masterVolume, 1.21);
  assert.deepEqual(h.undoLabels(), ['Tracker: master volume']);
  assert.deepEqual(dev.errors, []);
});

test('a session drop during an open gesture: the turned value stays in the project and reaches the engine', async () => {
  const { h, dev, p } = await open(E.Screen.INSTRUMENT, (h, p) => { Object.assign(p.instruments[0], { volume: .5 }); });
  dev.focus = 0; dev.newGesture();
  await turnNow(h, dev, 1); h.advance(5); await turnNow(h, dev, 1);
  const from = h.calls.length;
  await h.disconnect();
  await wait(h, dev, 1000);
  assert.equal(p().instruments[0].volume, .52);
  assert.equal(requests(h, 'engine.instrumentParameter', from).at(-1).payload.value, .52, 'the last turn is heard');
  assert.deepEqual(h.undoLabels(), ['Tracker: instrument volume']);
});

(async () => {
  let failed = 0;
  for (const { name, run } of tests) {
    try { await run(); console.log(`PASS ${name}`); } catch (error) { failed++; console.error(`FAIL ${name}\n${error.stack}`); }
  }
  if (failed) { console.error(`${failed} of ${tests.length} failed`); process.exit(1); }
  console.log(`All ${tests.length} Polyend live parameter tests passed`);
})();
