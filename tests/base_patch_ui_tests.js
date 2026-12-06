'use strict';
// Update base patch (ui/base-patch.js): shown for plug-ins that keep a base patch, one history edit that
// changes the plug-in's state and nothing else, refused while playing, stale replies dropped.
const assert = require('node:assert/strict'), vm = require('node:vm');
const web = require('./helpers/web');
const copy = x => JSON.parse(JSON.stringify(x));

function harness() {
  const plugin = { instanceID: 'instance-a', component: 'vst3:test', owner: 'track:t1', kind: 'instrument', slot: 0, state: 'original',
    basePatch: { version: 1, supported: true, captureReady: true, manualEdits: true } };
  const project = { audioPlugins: [plugin], instruments: [{ type: 'plugin' }],
    patterns: [{ automation: [{ target: 'plugin:instrument:0:12', points: [{ row: 0, value: .9 }] }] }] };
  const calls = [], edits = [], toasts = [], button = { dataset: { captureBase: 'instance-a' } };
  let handler = () => ({ ...plugin, state: 'captured', basePatch: { ...plugin.basePatch, manualEdits: false } });
  const ST = { state: { project, playing: false }, escapeHTML: String,
    captureNativeEdits: async () => { calls.push('flush'); return true; }, waitForGraphEdit: async () => {}, waitForEngineUpdate: async () => {},
    request: async (command, payload) => { calls.push({ command, payload }); return command === 'plugin.state' ? copy(plugin) : handler(); },
    mutate: (name, fn) => { edits.push(name); fn(ST.state.project); }, toast: message => toasts.push(message) };
  const context = vm.createContext({ window: { ST, STBusy: { any: () => false } }, document: { querySelectorAll: () => [button] } });
  web.load(context, 'base-patch.js');
  return { ST, ui: context.window.STBasePatch, project, plugin, calls, edits, toasts, button, reply: fn => { handler = fn; } };
}

(async () => {
  // Shown only for a plug-in that keeps a base patch; one edit that leaves the automation alone.
  let h = harness();
  assert.equal(h.ui.render({}), '');
  assert.match(h.ui.render(h.plugin), /Update base patch/);
  h.ui.bind();
  const lanes = copy(h.project.patterns);
  assert.equal(await h.button.onclick(), true);
  assert.equal(h.project.audioPlugins[0].state, 'captured');
  assert.deepEqual(h.project.patterns, lanes);
  assert.deepEqual(h.edits, ['Update base patch']);
  assert.equal(h.calls[2].command, 'plugin.captureBasePatch');
  assert.deepEqual(copy(h.calls[2].payload), { owner: 'track:t1', kind: 'instrument', slot: 0, instanceID: 'instance-a' });
  assert(!h.calls.some(call => /midi|reset|parameter/.test(call.command || '')));

  // Refused while playing, before anything is asked of the host.
  h = harness(); h.ST.state.playing = true;
  assert.equal(await h.ui.capture('instance-a'), false);
  assert.equal(h.calls.length, 0);

  // A refusal, a reply for another instance and a project replaced meanwhile change nothing.
  for (const kind of ['reject', 'wrongInstance', 'replacement']) {
    h = harness();
    let finish; const pending = new Promise(resolve => { finish = resolve; });
    h.reply(() => kind === 'reject' ? Promise.reject(Error('Capture refused')) : pending);
    const task = h.ui.capture('instance-a');
    for (let i = 0; i < 40; i++) await Promise.resolve();
    if (kind !== 'reject') { assert(h.ui.isBusy); assert.equal(await h.ui.capture('instance-a'), false); }
    if (kind === 'replacement') h.ST.state.project = { audioPlugins: [] };
    finish({ ...h.plugin, instanceID: kind === 'wrongInstance' ? 'different' : h.plugin.instanceID, state: 'bad' });
    assert.equal(await task, false);
    assert.equal(h.project.audioPlugins[0].state, 'original');
    assert.equal(h.edits.length, 0);
    assert(!h.ui.isBusy);
  }

  // Playback that starts while the capture runs drops its result.
  h = harness();
  let finish; h.reply(() => new Promise(resolve => { finish = resolve; }));
  const pending = h.ui.capture('instance-a');
  for (let i = 0; i < 40; i++) await Promise.resolve();
  h.ST.state.playing = true; finish({ ...h.plugin, state: 'new' });
  assert.equal(await pending, false);
  assert.equal(h.project.audioPlugins[0].state, 'original');

  // A failed state capture is reported and nothing is stored; a retry works.
  h = harness();
  const request = h.ST.request; let failState = true;
  h.ST.request = async (command, payload) => command === 'plugin.state' && failState
      ? { ...h.plugin, basePatch: undefined, stateError: 'Patch serialization failed' } : request(command, payload);
  h.ui.bind();
  assert.equal(await h.button.onclick(), false);
  assert.equal(h.toasts.at(-1), 'Patch serialization failed');
  assert.equal(h.edits.length, 0);
  failState = false;
  assert.equal(await h.button.onclick(), true);

  // A readiness check that fails is UI-only: the project (and so undo and the dirty flag) is untouched.
  h = harness(); h.plugin.basePatch.captureReady = false;
  const saved = copy(h.project);
  h.ST.request = async (command, payload) => { h.calls.push({ command, payload }); return command === 'plugin.state' ? copy(h.plugin) : {}; };
  h.ui.bind();
  assert.equal(h.button.disabled, false);
  assert.equal(h.button.textContent, 'Check & update base patch');
  assert.equal(await h.button.onclick(), false);
  assert.deepEqual(h.project, saved);
  assert.equal(h.edits.length, 0);
  assert.match(h.toasts.at(-1), /Get a patch/);
  // Once the editor has a patch, the same button captures it.
  h.ST.request = async (command, payload) => {
    h.calls.push({ command, payload });
    const ready = { ...h.plugin.basePatch, captureReady: true };
    return command === 'plugin.state' ? { ...copy(h.plugin), basePatch: ready } : { ...h.plugin, state: 'captured', basePatch: ready };
  };
  assert.equal(await h.button.onclick(), true);
  assert.equal(h.project.audioPlugins[0].state, 'captured');
  assert.equal(h.button.textContent, 'Update base patch');
  console.log('PASS base patch: visibility, guarded capture, one history edit, automation untouched, failures and stale replies');
})().catch(error => { console.error(error); process.exitCode = 1; });
