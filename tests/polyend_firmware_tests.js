'use strict';
// Firmware update over USB, page side (ui/polyend-api.js): polyend.firmware events become the app's progress toast and are
// not mirrored to the device (it shows its own progress), the "updating" status hides the disconnect toast, the palette
// command and the settings button ask for the file and call polyend.firmwareUpdate, STPolyend.updateFirmware resolves on
// the final state, and the agent methods polyendFirmwareUpdate / polyendStatus (ui/agent-api.js) drive it from outside.
const assert = require('node:assert/strict');
const { session, plain } = require('./polyend_fake_device');
const tests = [], test = (name, run) => tests.push({ name, run });

const NAME = 'PolyendTracker_STC_0.1.2.ptf';
const PATH = `/Users/me/Downloads/${NAME}`;
const event = (state, extra = {}) => ({ state, name: NAME, flash: true, sent: 0, total: 50000, percent: 0, ...extra });

function rig({ agent = false } = {}) {
  const h = session(agent ? { scripts: ['agent-api.js'] } : undefined);
  h.appToast = () => String(h.element('#toast-region').innerHTML || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');
  h.appToastKind = () => (/class="toast ([a-z]+)"/.exec(h.element('#toast-region').innerHTML) || [])[1];
  h.firmware = (state, extra) => { h.emit('polyend.firmware', event(state, extra)); };
  h.replies['polyend.firmwareUpdate'] = payload => ({ started: true, name: NAME, size: 50000, path: payload.path || PATH });
  return h;
}
const deviceToasts = h => h.dev.toasts.map(toast => toast.text);

test('polyend.firmware events are the app\'s progress toast and are not mirrored to the device', async () => {
  const h = rig();
  await h.connect();
  const before = deviceToasts(h).length;
  h.firmware('sending', { sent: 21000, percent: 42 }); await h.settle();
  assert.equal(h.appToast(), 'Sending firmware to the Tracker… 42%');
  h.firmware('verifying', { sent: 50000, percent: 100 }); await h.settle();
  assert.equal(h.appToast(), 'The Tracker is checking the firmware…');
  h.firmware('stored', { sent: 50000, percent: 100 }); await h.settle();
  assert.match(h.appToast(), /^Firmware stored\. The Tracker starts its update in 5 seconds/);
  h.firmware('flashing', { sent: 50000, percent: 100 }); await h.settle();
  assert.equal(h.appToast(), 'The Tracker is updating…');
  assert.deepEqual(deviceToasts(h).slice(before), [], 'nothing of the firmware progress went to the device');
  // The device goes away on purpose: "updating", no disconnect toast.
  h.link = h.status({ connected: false, device: { fwVersion: '0.1.1', buildId: 'old' }, state: 'updating' }); h.emit('polyend.status', h.link); await h.settle();
  assert.equal(h.appToast(), 'The Tracker is updating…', 'the disconnect toast is not shown during an update');
  assert.equal(h.API.describe(), 'The Polyend Tracker is updating its firmware');
  assert.match(h.API.settingsNote(), /updating its firmware; it reconnects/);
  // Back with the new firmware.
  h.sessionId++; h.link = h.status({ device: { fwVersion: '0.1.2', buildId: 'b77', protoMajor: 1, protoMinor: 1 } }); h.emit('polyend.status', h.link); await h.settle();
  h.firmware('done', { sent: 50000, percent: 100, device: { fwVersion: '0.1.2', buildId: 'b77' } }); await h.settle();
  assert.equal(h.appToast(), 'Tracker firmware updated to 0.1.2 (b77)');
  assert.equal(h.API.describe(), 'Polyend Tracker connected on /dev/cu.usbmodem-test · firmware 0.1.2 (b77)');
  assert.ok(!deviceToasts(h).includes('Tracker firmware updated to 0.1.2 (b77)'));
  // An error: an error toast; store only: "stored" names the file.
  h.firmware('error', { error: 'No SD card in the Tracker. Insert the card and try again.' }); await h.settle();
  assert.equal(h.appToast(), 'Tracker firmware update failed: No SD card in the Tracker. Insert the card and try again.');
  assert.equal(h.appToastKind(), 'error');
  h.firmware('done', { flash: false, sent: 50000, percent: 100 }); await h.settle();
  assert.equal(h.appToast(), `${NAME} is stored in /Firmware/ on the Tracker's card`);
  h.firmware('cancelled', { reason: 'The update was cancelled on the Tracker; the file stays on its card.' }); await h.settle();
  assert.equal(h.appToast(), 'The update was cancelled on the Tracker; the file stays on its card.');
  // An ordinary app toast is still mirrored.
  h.ST.toast('Saved'); await h.settle();
  assert.equal(h.dev.lastToast(), 'Saved');
});

test('the palette command asks for the file and calls polyend.firmwareUpdate', async () => {
  const h = rig();
  assert.ok(h.ST.commands.some(command => command[0] === 'polyendFirmwareUpdate' && command[1] === 'Polyend Tracker: update firmware…'), 'in the palette');
  assert.ok(h.app.hasCommand('polyendFirmwareUpdate'), 'with a handler');
  const asked = [];
  h.ST.askText = async (title, value, accept) => { asked.push({ title, value, accept }); return PATH; };
  // Not connected: refused before asking.
  h.link = h.status({ connected: false, device: null }); h.emit('polyend.status', h.link); await h.settle();
  await h.ST.perform('polyendFirmwareUpdate'); await h.settle();
  assert.equal(asked.length, 0);
  assert.match(h.appToast(), /Connect the Polyend Tracker with USB first/);
  await h.connect();
  await h.ST.perform('polyendFirmwareUpdate'); await h.settle();
  assert.deepEqual(plain(asked), [{ title: 'Firmware file (.ptf) or a folder with PolyendTracker_STC_*.ptf', value: '', accept: 'Update' }]);
  const call = h.calls.find(entry => entry.command === 'polyend.firmwareUpdate');
  assert.deepEqual(plain(call.payload), { path: PATH });
  assert.equal(h.appToast(), 'Sending firmware to the Tracker… 0%');
  assert.equal(h.API.firmware.state, 'sending');
  // While it runs: the settings button is disabled and the command refuses a second one.
  assert.match(h.API.settingsNote(), /id="polyend-firmware" disabled/);
  await h.ST.perform('polyendFirmwareUpdate'); await h.settle();
  assert.match(h.appToast(), /already running/);
  h.firmware('flashing', { percent: 100 }); await h.settle();
  h.firmware('done', { percent: 100, device: { fwVersion: '0.1.2', buildId: 'b77' } }); await h.settle();
  assert.equal(h.API.firmware, null);
  // The path is remembered for next time.
  assert.equal(h.PT.prefs.firmwarePath, PATH);
  await h.ST.perform('polyendFirmwareUpdate'); await h.settle();
  assert.equal(asked.at(-1).value, PATH);
  h.firmware('done', { percent: 100 }); await h.settle();
  // A refused start (the host's checks): its reason as an error toast.
  h.replies['polyend.firmwareUpdate'] = () => { throw new Error('firmware.ptf is not a Polyend Tracker firmware image (Intel HEX text ending with :00000001FF).'); };
  await h.ST.perform('polyendFirmwareUpdate'); await h.settle();
  assert.equal(h.appToast(), 'Polyend Tracker: firmware.ptf is not a Polyend Tracker firmware image (Intel HEX text ending with :00000001FF).');
  assert.equal(h.appToastKind(), 'error');
  // Cancelled prompt: nothing is sent.
  const sent = h.calls.filter(entry => entry.command === 'polyend.firmwareUpdate').length;
  h.ST.askText = async () => null;
  await h.ST.perform('polyendFirmwareUpdate'); await h.settle();
  assert.equal(h.calls.filter(entry => entry.command === 'polyend.firmwareUpdate').length, sent);
});

test('the settings section shows the firmware and an "Update firmware…" button', async () => {
  const h = rig();
  h.link = h.status({ connected: false, device: null }); h.emit('polyend.status', h.link); await h.settle();
  assert.match(h.API.settingsNote(), /<button type="button" id="polyend-firmware" disabled>Update firmware…<\/button>/);
  await h.connect({ device: { fwVersion: '0.1.1', buildId: 'a1b2', protoMajor: 1, protoMinor: 1, maxPayload: 2048 } });
  const note = h.API.settingsNote();
  assert.match(note, /Firmware 0\.1\.1 \(a1b2\), protocol 1\.1/);
  assert.match(note, /<button type="button" id="polyend-firmware" >Update firmware…<\/button>/);
  h.ST.askText = async () => PATH;
  h.API.bindSettings();
  h.element('polyend-firmware').onclick(); await h.settle();
  assert.ok(h.calls.some(entry => entry.command === 'polyend.firmwareUpdate' && entry.payload.path === PATH));
  assert.equal(h.element('polyend-firmware').disabled, true, 'disabled while it runs');
  h.firmware('error', { error: 'The Tracker\'s card is full or could not be written.' }); await h.settle();
  assert.equal(h.element('polyend-firmware').disabled, false);
});

test('STPolyend.updateFirmware resolves on the final state, also when events overtake the reply', async () => {
  const h = rig();
  await h.connect();
  // Flash: resolves at "flashing" (the Tracker then restarts).
  let result = null;
  const flash = h.API.updateFirmware({ path: PATH }).then(value => { result = value; });
  await h.settle();
  h.firmware('sending', { percent: 50 }); h.firmware('stored', { percent: 100 }); await h.settle();
  assert.equal(result, null, 'still waiting after stored');
  h.firmware('flashing', { sent: 50000, percent: 100 }); await h.settle(); await flash;
  assert.deepEqual(plain(result), { started: true, name: NAME, size: 50000, path: PATH, state: 'flashing', sent: 50000, total: 50000, percent: 100 });
  h.firmware('done', { device: { fwVersion: '0.1.2', buildId: 'b77' } }); await h.settle();
  // Store: resolves at "done"; flash false reaches the host.
  const store = h.API.updateFirmware({ path: PATH, flash: false });
  await h.settle();
  assert.deepEqual(plain(h.calls.filter(entry => entry.command === 'polyend.firmwareUpdate').at(-1).payload), { path: PATH, flash: false });
  h.firmware('stored', { flash: false, sent: 50000, percent: 100 }); h.firmware('done', { flash: false, sent: 50000, percent: 100 }); await h.settle();
  assert.equal((await store).state, 'done');
  // An error rejects with the reason.
  const failing = h.API.updateFirmware({ path: PATH });
  await h.settle();
  h.firmware('error', { error: 'The file arrived damaged (checksum). Try again.' }); await h.settle();
  await assert.rejects(failing, /The file arrived damaged \(checksum\)/);
  // The whole transfer before the reply (a small file, a fast device): still resolved.
  h.replies['polyend.firmwareUpdate'] = payload => {
    h.emit('polyend.firmware', event('stored', { flash: false, percent: 100 }));
    h.emit('polyend.firmware', event('done', { flash: false, percent: 100 }));
    return { started: true, name: NAME, size: 50000, path: payload.path };
  };
  const early = h.API.updateFirmware({ path: PATH, flash: false });
  await h.settle();
  assert.equal((await early).state, 'done');
  assert.equal(h.API.firmware, null);
});

test('agent methods polyendFirmwareUpdate and polyendStatus', async () => {
  const h = rig({ agent: true });
  const agent = h.win.STAgent;
  const call = async (method, params = {}) => JSON.parse(await agent.dispatch(method, JSON.stringify(params)));
  await h.connect({ device: { fwVersion: '0.1.1', buildId: 'a1b2', protoMajor: 1, protoMinor: 1, serial: 7, caps: 63, maxPayload: 2048 } });
  const status = await call('polyendStatus');
  assert.equal(status.ok, true, status.error);
  assert.deepEqual(plain(status.result.device), { fwVersion: '0.1.1', buildId: 'a1b2', protoMajor: 1, protoMinor: 1, serial: 7, caps: 63, maxPayload: 2048 });
  assert.equal(status.result.connected, true);
  const help = await call('help');
  for (const name of ['polyendFirmwareUpdate', 'polyendStatus']) assert.ok(help.result.methods.some(entry => entry.name === name), `${name} is listed`);
  assert.deepEqual(plain(help.result.methods.find(entry => entry.name === 'polyendFirmwareUpdate').params), ['path', 'flash']);
  // Validation.
  assert.match((await call('polyendFirmwareUpdate', { flash: 'yes' })).error, /flash must be true or false/);
  assert.match((await call('polyendFirmwareUpdate', { path: 7 })).error, /path must be the path of a \.ptf file or of a folder/);
  assert.match((await call('polyendFirmwareUpdate', { file: PATH })).error, /Unknown parameter "file"/);
  // A run: the host's events drive it to the final state.
  const pending = call('polyendFirmwareUpdate', { path: PATH });
  await h.settle();
  assert.deepEqual(plain(h.calls.filter(entry => entry.command === 'polyend.firmwareUpdate').at(-1).payload), { path: PATH });
  h.firmware('sending', { sent: 25000, percent: 50 }); h.firmware('verifying', { percent: 100 }); h.firmware('stored', { percent: 100 }); h.firmware('flashing', { sent: 50000, percent: 100 });
  await h.settle();
  const reply = await pending;
  assert.equal(reply.ok, true, reply.error);
  assert.equal(reply.result.state, 'flashing');
  assert.equal(reply.result.name, NAME);
  // No path: the host takes the folder setting; an error comes back as the call's error.
  const failing = call('polyendFirmwareUpdate', { flash: false });
  await h.settle();
  assert.deepEqual(plain(h.calls.filter(entry => entry.command === 'polyend.firmwareUpdate').at(-1).payload), { flash: false });
  h.firmware('error', { flash: false, error: 'No SD card in the Tracker. Insert the card and try again.' }); await h.settle();
  const failed = await failing;
  assert.equal(failed.ok, false);
  assert.equal(failed.error, 'The firmware update failed: No SD card in the Tracker. Insert the card and try again.');
  // A refused start.
  h.replies['polyend.firmwareUpdate'] = () => { throw new Error('No Polyend Tracker is connected. Connect it with USB and turn on its controller firmware first.'); };
  assert.equal((await call('polyendFirmwareUpdate', { path: PATH })).error, 'The firmware update failed: No Polyend Tracker is connected. Connect it with USB and turn on its controller firmware first.');
});

(async () => {
  let failed = 0;
  for (const { name, run } of tests) {
    try { await run(); console.log(`PASS ${name}`); } catch (error) { failed++; console.error(`FAIL ${name}\n${error.stack}`); }
  }
  if (failed) { console.error(`${failed} of ${tests.length} failed`); process.exit(1); }
  console.log(`All ${tests.length} Polyend firmware tests passed`);
})();
