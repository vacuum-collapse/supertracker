'use strict';
// 0.2.1, the first minute: the welcome panel of a new profile (shown until it is closed or used, remembered in
// the profile's settings store, never in localStorage), recent projects, the notice after an unexpected quit and
// the hint for a sampler without a sample.
const assert = require('node:assert/strict'), vm = require('node:vm');
const web = require('./helpers/web');

function harness({ settings = {}, native = true } = {}) {
  const nodes = new Map(), calls = [], toasts = [], actions = [], modals = [];
  const store = { ...settings };
  const element = () => {
    const node = { id: '', className: '', attributes: {}, dataset: {}, children: [], onclick: null, removed: false,
      setAttribute(name, value) { this.attributes[name] = value; }, focus() {},
      remove() { this.removed = true; for (const [id, item] of nodes) if (item === this || item.owner === this) nodes.delete(id); },
      querySelectorAll(selector) { return selector.includes('data-recent') ? this.children.filter(child => 'recent' in child.dataset) : []; },
      click() { return this.onclick?.(); } };
    Object.defineProperty(node, 'innerHTML', { get() { return this.html || ''; }, set(html) {
      this.html = html; this.children = [];
      for (const match of html.matchAll(/<([a-z0-9]+)\b([^>]*)>/gi)) {
        const attrs = {}; for (const item of match[2].matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attrs[item[1]] = item[2] ?? '';
        if (!attrs.id && !('data-recent' in attrs)) continue;
        const child = { id: attrs.id || '', dataset: 'data-recent' in attrs ? { recent: attrs['data-recent'] } : {}, owner: this, onclick: null, focus() {}, click() { return this.onclick?.(); } };
        this.children.push(child); if (child.id) nodes.set(child.id, child);
      }
    } });
    return node;
  };
  const document = { body: { append(node) { nodes.set(node.id, node); for (const child of node.children) if (child.id) nodes.set(child.id, child); } },
    createElement: element, getElementById: id => nodes.get(id) || null,
    querySelectorAll: selector => [...nodes.values()].flatMap(node => node.children || []).filter(child => selector.includes('data-recent') && 'recent' in child.dataset),
    querySelector: selector => document.querySelectorAll(selector)[0] || null };
  const state = { native, modal: null, project: { instruments: [{ name: 'Instrument 01', type: 'sample', samplePath: '' }, { name: 'Synth', type: 'sample', samplePath: 'builtin:wavetables/Basic/Saw.wav', mode: 'wavetable' },
    { name: 'Plug', type: 'plugin' }, { name: 'Kit', type: 'sample', samplePath: '', zones: [{ samplePath: '/kick.wav' }] }] } };
  const ST = { state, escapeHTML: value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'), toast: (message, kind) => toasts.push({ message, kind }),
    request(command, payload = {}) {
      calls.push({ command, payload: JSON.parse(JSON.stringify(payload)) });
      if (command === 'settings.get') return Promise.resolve({ value: store[payload.key] ?? null });
      if (command === 'settings.set') { store[payload.key] = payload.value; return Promise.resolve({}); }
      return Promise.resolve({});
    } };
  const STApp = { projectAction: async (action, path) => { actions.push(path ? [action, path] : [action]); return true; },
    openModal(title, body, footer, options) { state.modal = options.kind; const node = element(); node.id = 'modal'; node.innerHTML = body + footer; document.body.append(node); modals.push(title); },
    closeModal() { state.modal = null; nodes.get('modal')?.remove(); } };
  const context = vm.createContext({ window: { ST, STApp }, document, WeakSet, Set, JSON, Promise, String, Number, Array, Math });
  web.load(context, 'welcome.js');
  const ui = context.window.STWelcome;
  const get = id => { const node = nodes.get(id); assert(node, `Missing #${id}`); return node; };
  const sets = () => calls.filter(call => call.command === 'settings.set').map(call => call.payload);
  return { ui, store, calls, toasts, actions, modals, state, get, has: id => nodes.has(id), sets, util: context.window.STUtil };
}
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

(async () => {
  {
    // A new profile (the host wrote welcome: "pending"): the panel, with its two actions (the demo song is not offered here).
    const h = harness({ settings: { welcome: 'pending' } });
    await h.ui.start({});
    assert(h.has('welcome-panel'));
    for (const id of ['welcome-synth', 'welcome-open', 'welcome-close']) assert(h.has(id), id);
    assert(!h.has('welcome-demo'));
    assert.match(h.get('welcome-panel').innerHTML, /⌘K<\/kbd> finds every command/); assert.match(h.get('welcome-panel').innerHTML, /\?<\/kbd> shows the keyboard shortcuts/);
    assert.match(h.get('welcome-panel').innerHTML, /no MIDI clock is sent until you turn it on/); assert.match(h.get('welcome-panel').innerHTML, /a local socket only/);
    // Closing it is remembered in the settings store, and it is not shown again.
    h.get('welcome-close').click(); await settle();
    assert(!h.has('welcome-panel')); assert.deepEqual(h.sets(), [{ key: 'welcome', value: 'done' }]);
    const again = harness({ settings: h.store }); await again.ui.start({}); assert(!again.has('welcome-panel'));
    console.log('PASS a new profile gets the welcome panel once; closing it is remembered in the profile');
  }
  {
    // Each action closes the panel (remembered) and does its thing.
    for (const [button, action] of [['welcome-synth', ['synth']], ['welcome-open', ['open']]]) {
      const h = harness({ settings: { welcome: 'pending' } }); await h.ui.start({});
      await h.get(button).click(); await settle();
      assert.deepEqual(JSON.parse(JSON.stringify(h.actions)), [action]); assert(!h.has('welcome-panel')); assert.equal(h.store.welcome, 'done');
    }
    console.log('PASS Start empty with a simple synth and Open a project… act and dismiss');
  }
  {
    // Never for an existing profile (no key), a launch that opens a project, a recovered session, or the browser preview.
    for (const [settings, data, native] of [[{}, {}, true], [{ welcome: 'done' }, {}, true], [{ welcome: 'pending' }, { path: '/songs/a.supertracker' }, true],
        [{ welcome: 'pending' }, { openPath: '/songs/a.supertracker' }, true], [{ welcome: 'pending' }, { recoveredAfterUnexpectedQuit: true }, true], [{ welcome: 'pending' }, {}, false]]) {
      const h = harness({ settings, native }); await h.ui.start(data); assert(!h.has('welcome-panel'), JSON.stringify([settings, data, native]));
    }
    console.log('PASS the panel is for a new profile\'s empty session only');
  }
  {
    // Recent projects: newest first, no duplicates, ten at most, kept in the settings store.
    const h = harness(); await h.ui.start({ path: '/songs/first.supertracker' });
    h.ui.rememberProject('/songs/second.supertracker'); h.ui.rememberProject('/songs/first.supertracker'); h.ui.rememberProject('relative.supertracker');
    assert.deepEqual([...h.ui.recent], ['/songs/first.supertracker', '/songs/second.supertracker']);
    assert.deepEqual([...h.store.recentProjects], ['/songs/first.supertracker', '/songs/second.supertracker']);
    for (let i = 0; i < 12; i++) h.ui.rememberProject(`/songs/n${i}.supertracker`);
    assert.equal(h.ui.recent.length, 10); assert.equal(h.ui.recent[0], '/songs/n11.supertracker');
    // The list opens a project; an empty list says so.
    assert.equal(h.ui.showRecent(), true); assert.equal(h.state.modal, 'recent-projects');
    const rows = h.get('modal').children.filter(child => 'recent' in child.dataset); assert.equal(rows.length, 10);
    await rows[1].click(); await settle();
    assert.deepEqual(JSON.parse(JSON.stringify(h.actions)), [['open', '/songs/n10.supertracker']]); assert.equal(h.state.modal, null);
    const empty = harness(); await empty.ui.start({}); assert.equal(empty.ui.showRecent(), false); assert.match(empty.toasts[0].message, /No recent projects yet/);
    // The next launch reads them back.
    const next = harness({ settings: h.store }); await next.ui.start({}); assert.equal(next.ui.recent.length, 10);
    console.log('PASS recent projects are remembered per profile, newest first, and open from the list');
  }
  {
    // A Windows host: drive-letter and share paths are recent projects too, kept in their plain form.
    const h = harness();
    await h.ui.start({});
    const stutil = h.util;
    stutil.setPlatform('windows');
    h.ui.rememberProject('C:\\Music\\Song.supertracker'); h.ui.rememberProject('\\\\?\\D:\\Music\\Other.supertracker'); h.ui.rememberProject('Music\\x.supertracker');
    assert.deepEqual([...h.ui.recent], ['D:\\Music\\Other.supertracker', 'C:\\Music\\Song.supertracker']);
    const next = harness({ settings: h.store }); next.util.setPlatform('windows'); await next.ui.start({}); assert.equal(next.ui.recent.length, 2, 'read back on the next launch');
    // One file, many spellings: one entry, with backslashes.
    h.ui.rememberProject('c:/music/song.SUPERTRACKER'); h.ui.rememberProject('C:/Music/Song.supertracker');
    assert.deepEqual([...h.ui.recent], ['C:\\Music\\Song.supertracker', 'D:\\Music\\Other.supertracker']);
    const messy = harness({ settings: { recentProjects: ['C:/A/x.supertracker', 'c:\\a\\X.supertracker', '\\\\?\\C:\\A\\x.supertracker', 'D:/B/y.supertracker'] } });
    messy.util.setPlatform('windows'); await messy.ui.start({});
    assert.deepEqual([...messy.ui.recent], ['C:\\A\\x.supertracker', 'D:\\B\\y.supertracker'], 'a stored list is cleaned when it is read');
    stutil.setPlatform(null);
    console.log('PASS a Windows host remembers its drive-letter project paths, in their plain form');
  }
  {
    // The panel is for the empty session: an edit, a replaced session or a project opened from a file closes it.
    for (const change of ['edit', 'replace', 'open']) {
      const h = harness({ settings: { welcome: 'pending' } }); await h.ui.start({}); assert(h.has('welcome-panel'));
      h.state.undo = h.state.undo || [];
      h.ui.sessionChanged(h.state.project); assert(h.has('welcome-panel'), 'the same untouched session keeps it');
      if (change === 'edit') { h.state.undo.push({}); h.ui.sessionChanged(h.state.project); }
      if (change === 'replace') h.ui.sessionChanged({ instruments: [] });
      if (change === 'open') h.ui.rememberProject('/songs/opened.supertracker');
      assert(!h.has('welcome-panel'), change); assert.equal(h.store.welcome, 'done');
    }
    console.log('PASS the welcome panel goes once its empty session is edited, replaced or opened from a file');
  }
  {
    const h = harness(); await h.ui.start({ recoveredAfterUnexpectedQuit: true, path: '/songs/night.supertracker' });
    assert.match(h.get('recovery-notice').innerHTML, /Recovered from an unexpected quit/); assert.match(h.get('recovery-notice').innerHTML, /night/);
    h.get('recovery-notice-close').click(); assert(!h.has('recovery-notice'));
    const clean = harness(); await clean.ui.start({ path: '/songs/night.supertracker' }); assert(!clean.has('recovery-notice'));
    console.log('PASS a session restored after an unexpected quit says so until dismissed');
  }
  {
    const h = harness(); await h.ui.start({});
    h.ui.noteEntered(1); h.ui.noteEntered(2); h.ui.noteEntered(3); assert.equal(h.toasts.length, 0, 'a wavetable synth, a plug-in and a kit with samples say nothing');
    h.ui.noteEntered(0); assert.equal(h.toasts.length, 1);
    assert.match(h.toasts[0].message, /Instrument 01 has no sample yet, so it is silent/); assert.match(h.toasts[0].message, /Load Sample/); assert.match(h.toasts[0].message, /Add wavetable synth/);
    h.ui.noteEntered(0); assert.equal(h.toasts.length, 1, 'once per instrument');
    h.state.project.instruments[0].samplePath = '/kick.wav'; h.state.project.instruments.push({ name: 'Empty 2', type: 'sample', samplePath: '' });
    h.ui.noteEntered(4); assert.equal(h.toasts.length, 2);
    console.log('PASS a note on an empty sampler explains the silence once');
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
