'use strict';
// The three Trackers the controller firmware builds for (ui/polyend-core.js MODELS, crates/st-polyend/src/model.rs):
// the model polyend.status names is shown in the settings note, the status text and the Config screen; the firmware
// version's leading x.y.z is what version checks compare ("0.1.8-plus" is 0.1.8); the Tracker Mini's hints say
// Shift + Menu where the others say Shift + Config; and a device whose HELLO_ACK.caps has no PADS / LEDS (the Mini)
// gets no pad notes and no LED levels.
const assert = require('node:assert/strict');
const { session, proto, DEVICE, plain } = require('./polyend_fake_device');
const tests = [], test = (name, run) => tests.push({ name, run });
const E = proto.enums;

const CAPS_ALL = E.Caps.PADS | E.Caps.LEDS | E.Caps.JOG | E.Caps.DISPLAY | E.Caps.SD;
const CAPS_MINI = E.Caps.JOG | E.Caps.DISPLAY | E.Caps.SD;
// polyend.status as the host sends it (crates/st-polyend/src/service.rs Status) for each model.
const ORIGINAL = { device: { ...DEVICE, fwVersion: '0.1.8', protoMinor: 6, caps: CAPS_ALL }, model: 'original', modelName: 'Original Tracker', usbModel: 'original' };
const PLUS = { device: { ...DEVICE, fwVersion: '0.1.8-plus', protoMinor: 6, caps: CAPS_ALL }, model: 'plus', modelName: 'Tracker+', usbModel: 'plus' };
const MINI = { device: { ...DEVICE, fwVersion: '0.1.8-mini', protoMinor: 6, caps: CAPS_MINI }, model: 'mini', modelName: 'Tracker Mini', usbModel: 'mini' };
const items = list => list.items.map(item => `${item.text}=${item.right}`);
const toast = h => String(h.element('#toast-region').innerHTML || '').replace(/<[^>]+>/g, '');

test('the model of polyend.status is in the session, the status text, the connect toast and the settings note', async () => {
  for (const [status, key, name] of [[ORIGINAL, 'original', 'Original Tracker'], [PLUS, 'plus', 'Tracker+'], [MINI, 'mini', 'Tracker Mini']]) {
    const h = session();
    await h.connect(status);
    assert.equal(h.PT.session.model, key); assert.equal(h.PT.session.modelName, name); assert.equal(h.PT.session.usbModel, key);
    assert.equal(h.API.state.session.model, key, 'STPolyend.state.session carries it');
    assert.equal(h.API.describe(), `Polyend Tracker connected on /dev/cu.usbmodem-test · ${name} · firmware ${status.device.fwVersion} (test)`);
    assert.match(toast(h), new RegExp(`Polyend Tracker connected \\(${name.replace('+', '\\+')}, firmware ${status.device.fwVersion.replace(/\./g, '\\.')}\\)`));
    const note = h.API.settingsNote();
    assert.ok(note.includes(`Model: ${name}.`), note);
    assert.ok(note.includes(`Firmware ${status.device.fwVersion} (test), protocol 1.6.`), note);
    assert.equal(/tested in emulation only, not on real hardware/.test(note), key !== 'original', 'only the Tracker+ and the Mini carry the untested note');
    assert.equal(/Shift \+ Menu/.test(note), key === 'mini');
  }
  // Off and not connected: which Trackers, and what is tested.
  const h = session();
  h.emit('polyend.status', { enabled: false, connected: false, session: 0 }); await h.settle();
  assert.match(h.API.settingsNote(), /Original Tracker: used daily\. Tracker\+ and Tracker Mini: firmware tested in emulation only, untested on real hardware\./);
  assert.match(h.API.settingsNote(), /Use a Polyend Tracker as controller/);
  h.emit('polyend.status', { enabled: true, connected: false, session: 0, error: 'No Polyend Tracker found (USB 16d0:0e9f, 16d0:1119 or 16d0:1118). Connect it and start the controller firmware.' }); await h.settle();
  assert.match(h.API.settingsNote(), /16d0:1118\).*No Polyend Tracker connected\. Connect a Polyend Tracker .*untested on real hardware\./);
  assert.equal(h.PT.session.model, '', 'no device: no model');
});

test('USB ids and firmware suffix that disagree, and an unknown suffix: the note is shown', async () => {
  const h = session();
  const modelNote = 'The USB ids (16d0:1119) say Tracker+, the firmware version "0.1.8-mini" says Tracker Mini. The firmware\'s answer is used.';
  await h.connect({ ...MINI, usbModel: 'plus', modelNote });
  assert.equal(h.PT.session.model, 'mini'); assert.equal(h.PT.session.usbModel, 'plus'); assert.equal(h.PT.session.modelNote, modelNote);
  assert.ok(h.API.settingsNote().includes('The USB ids (16d0:1119) say Tracker+, the firmware version &quot;0.1.8-mini&quot; says Tracker Mini.') || h.API.settingsNote().includes(modelNote), h.API.settingsNote());
  assert.ok(h.API.describe().endsWith(modelNote));
  assert.equal(h.PT.deviceKeys(), 'Shift + Menu', 'the firmware\'s model decides the hints');
  // A suffix nobody knows: the host sends no model; the page does not guess one.
  const unknown = 'The connected Tracker reports firmware version "0.1.8-pro", which this SuperTracker cannot tell the model from (expected x.y.z, x.y.z-plus or x.y.z-mini), so no firmware is sent to it over USB.';
  const h2 = session();
  await h2.connect({ device: { ...DEVICE, fwVersion: '0.1.8-pro', protoMinor: 6 }, usbModel: 'plus', modelNote: unknown });
  assert.equal(h2.PT.session.model, ''); assert.equal(h2.PT.session.modelName, '');
  assert.ok(h2.API.describe().includes('cannot tell the model from'));
  assert.doesNotMatch(h2.API.settingsNote(), /Model:/);
  assert.equal(h2.PT.fwAtLeast(0, 1, 8), true, 'the version itself is still read');
});

test('a status without a model (an older host) is read from the firmware version; versions compare by their leading x.y.z', async () => {
  const PT = session().PT;
  assert.deepEqual([PT.modelOfVersion('0.1.8'), PT.modelOfVersion('0.1.8-plus'), PT.modelOfVersion('0.1.8-mini'), PT.modelOfVersion('0.1.10-plus')], ['original', 'plus', 'mini', 'plus']);
  assert.deepEqual([PT.modelOfVersion('0.1.8-pro'), PT.modelOfVersion('0.1.8-Plus'), PT.modelOfVersion('0.1'), PT.modelOfVersion(''), PT.modelOfVersion(undefined)], ['', '', '', '', '']);
  assert.deepEqual(plain(PT.fwVersionParts('0.1.8')), { numbers: [0, 1, 8], suffix: '' });
  assert.deepEqual(plain(PT.fwVersionParts('0.1.8-plus')), { numbers: [0, 1, 8], suffix: '-plus' });
  assert.deepEqual(plain(PT.fwVersionParts('0.1.8-mini')), { numbers: [0, 1, 8], suffix: '-mini' });
  assert.deepEqual(plain(PT.fwVersionParts('0.1.10-plus')), { numbers: [0, 1, 10], suffix: '-plus' });
  assert.equal(PT.fwVersionParts('fake'), null);
  for (const [fwVersion, model] of [['0.1.8', 'original'], ['0.1.8-plus', 'plus'], ['0.1.8-mini', 'mini']]) {
    const h = session();
    await h.connect({ device: { ...DEVICE, fwVersion, protoMinor: 0 } });
    assert.equal(h.PT.session.model, model);
    assert.equal(h.PT.session.modelName, '', 'the name is the host\'s to give');
    // 0.1.8 with any suffix: at least 0.1.2 and 0.1.8, not 0.1.9 or 0.1.10 (numbers, not text).
    assert.deepEqual([h.PT.fwAtLeast(0, 1, 2), h.PT.fwAtLeast(0, 1, 8), h.PT.fwAtLeast(0, 1, 9), h.PT.fwAtLeast(0, 1, 10), h.PT.fwAtLeast(0, 2, 0)], [true, true, false, false, false], fwVersion);
    assert.equal(h.PT.devicePadsWrite(), true, 'the 0.1.2 behaviour is recognised by the version alone (protoMinor 0 here)');
  }
  const h = session();
  await h.connect({ device: { ...DEVICE, fwVersion: '0.1.10-plus', protoMinor: 0 } });
  assert.deepEqual([h.PT.fwAtLeast(0, 1, 9), h.PT.fwAtLeast(0, 1, 10), h.PT.fwAtLeast(0, 1, 11)], [true, true, false], '0.1.10 is later than 0.1.9');
});

test('Config › Info: the model, and Shift + Menu on the Mini where the others say Shift + Config', async () => {
  for (const [status, name, keys, other] of [[ORIGINAL, 'Original', 'Shift \\+ Config', 'Shift \\+ Menu'], [PLUS, 'Tracker+', 'Shift \\+ Config', 'Shift \\+ Menu'], [MINI, 'Mini', 'Shift \\+ Menu', 'Shift \\+ Config']]) {
    const h = session();
    const dev = await h.connect(status);
    await dev.showScreen(E.Screen.CONFIG);
    await dev.selectList(0, 4);
    assert.deepEqual(items(dev.lists[1]).slice(0, 3), [`Model=${name}`, `Firmware=${status.device.fwVersion}`, 'Build=test']);
    for (let item = 0; item < dev.lists[1].items.length; item++) {
      await dev.selectList(1, item);
      assert.match(dev.text, new RegExp(`${keys}: device settings`), `${name} item ${item}`);
      assert.doesNotMatch(dev.text, new RegExp(other), `${name} item ${item}`);
    }
    assert.equal(h.PT.deviceKeys(), keys.replace('\\', ''));
    assert.deepEqual(dev.errors, []);
  }
});

test('a device without PADS / LEDS (the Mini) gets no pad notes and no LED levels; the others do', async () => {
  const sliced = (h, p) => { Object.assign(p.instruments[h.state.instrument], { type: 'sample', mode: 'slice', sliceCount: 8, rootNote: 60 }); };
  for (const [status, pads, leds] of [[ORIGINAL, true, true], [PLUS, true, true], [MINI, false, false], [{ ...ORIGINAL, device: { ...ORIGINAL.device, caps: CAPS_ALL & ~E.Caps.LEDS } }, true, false]]) {
    const h = session();
    const dev = await h.connect(status);
    assert.equal(h.PT.deviceHasPads(), pads); assert.equal(h.PT.deviceHasLeds(), leds);
    // PAD_MAP still goes out once: the firmware waits for every message of the first burst before it leaves Standby.
    assert.equal(dev.sent('PAD_MAP').length, 1);
    assert.equal(dev.pads.notes.length, 48); assert.equal(dev.pads.leds.length, 48);
    assert.equal(dev.pads.notes.some(note => note !== 0xFF), pads, 'pad notes');
    assert.equal(dev.pads.leds.some(level => level !== 0), leds, 'LED levels');
    // Things that change the pads (the scale, the octave, a sliced instrument) send nothing new to a device without pads.
    const before = dev.sent('PAD_MAP').length;
    h.state.scale = 'minor'; h.PT.prefs.padOctave = 5; h.PT.invalidate('PAD_MAP'); await h.settle();
    sliced(h, h.state.project); h.PT.invalidate('PAD_MAP'); await h.settle();
    if (!pads) {
      assert.equal(dev.sent('PAD_MAP').length, before, 'no pad traffic after the first, empty PAD_MAP');
      assert.ok(dev.pads.notes.every(note => note === 0xFF) && dev.pads.leds.every(level => level === 0));
    } else {
      assert.ok(dev.sent('PAD_MAP').length > before);
      assert.equal(dev.pads.mode, E.PadMode.SLICES);
      assert.equal(dev.pads.leds.some(level => level !== 0), leds, 'LED levels in slice mode');
    }
    assert.deepEqual(dev.errors, []);
  }
  // No caps number at all (a status from before caps were read): as the Original Tracker.
  const h = session();
  const device = { ...DEVICE }; delete device.caps;
  const dev = await h.connect({ device });
  assert.equal(h.PT.deviceHasPads(), true); assert.ok(dev.pads.notes.some(note => note !== 0xFF) && dev.pads.leds.some(level => level !== 0));
});

(async () => {
  let failed = 0;
  for (const { name, run } of tests) {
    try { await run(); console.log(`PASS ${name}`); } catch (error) { failed++; console.error(`FAIL ${name}\n${error.stack}`); }
  }
  if (failed) { console.error(`${failed} of ${tests.length} failed`); process.exit(1); }
  console.log(`All ${tests.length} Polyend model tests passed`);
})();
