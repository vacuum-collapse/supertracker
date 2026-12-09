/* The first minute: a welcome panel on a new profile, the list of recent projects, the notice after an
   unexpected quit and the hint for a sampler that has no sample yet.

   What is remembered here belongs to the profile (the support folder), so it is kept in the host's settings
   store (settings.get / settings.set), not in the web view's localStorage, which every profile of one
   machine shares. Keys: `welcome` ("pending" on a new profile, "done" once the panel was closed or used)
   and `recentProjects` (paths, newest first). */
(() => {
  'use strict';
  const app = () => window.ST, core = () => window.STApp;
  const get = id => document.getElementById(id);
  const esc = value => app().escapeHTML(String(value ?? ''));
  // The commands openRecent, startSynth, userGuide and reportProblem are defined with the other session
  // commands (app-commands-session.js).
  const MAX_RECENT = 10;
  let recent = [], hinted = new WeakSet();

  const setting = async key => {
    try { return (await app().request('settings.get', { key }))?.value ?? null; } catch { return null; }
  };
  const store = (key, value) => app().request('settings.set', { key, value }).catch(() => {});

  // ---- recent projects
  const fileName = path => window.STUtil.fileName(path).replace(/\.supertracker$/i, '');
  const folder = path => window.STUtil.folderOf(path).replace(/^\/Users\/[^/]+/, '~');
  /** Puts `path` first in the list of recent projects. */
  /* On Windows one file has many spellings (C:/x, c:\X): the list keeps one, written with backslashes, and compares
     without regard to case or slash direction. Elsewhere paths are kept and compared as they are. */
  const windows = () => window.STUtil.platform() === 'windows';
  const shown = path => { const plain = window.STUtil.plainPath(path); return windows() && /^[A-Za-z]:\//.test(plain) ? plain.replace(/\//g, '\\') : plain; };
  const sameFile = (a, b) => windows() ? shown(a).replace(/\//g, '\\').toLowerCase() === shown(b).replace(/\//g, '\\').toLowerCase() : a === b;
  const unique = paths => paths.filter((path, index) => paths.findIndex(other => sameFile(other, path)) === index);
  function rememberProject(path) {
    if (!window.STUtil.isAbsolutePath(path) || !app().state.native) return;
    path = shown(path);
    // A project opened or saved: the session is no longer the empty one the welcome panel is for.
    if (get('welcome-panel')) closeWelcome(true);
    const next = [path, ...recent.filter(item => !sameFile(item, path))].slice(0, MAX_RECENT);
    if (JSON.stringify(next) === JSON.stringify(recent)) return;
    recent = next;
    store('recentProjects', recent);
  }
  const recentRows = (limit = MAX_RECENT) => recent.slice(0, limit).map((path, index) =>
      `<button class="recent-project" data-recent="${index}" title="${esc(path)}"><strong>${esc(fileName(path))}</strong><span>${esc(folder(path))}</span></button>`).join('');
  // A file that is gone stays listed (the host says why it cannot be opened); Clear list empties the list.
  const openPath = path => core().projectAction('open', path);
  function showRecent() {
    if (!recent.length) { app().toast('No recent projects yet. Projects you open or save are listed here.'); return false; }
    core().openModal('Open recent project', `<div class="recent-projects" id="recent-projects">${recentRows()}</div>`,
        '<button id="recent-clear">Clear list</button><button id="recent-close" class="primary">Close</button>', { kind: 'recent-projects' });
    if (app().state.modal !== 'recent-projects') return false;
    for (const button of document.querySelectorAll('#recent-projects [data-recent]')) {
      button.onclick = () => { const path = recent[Number(button.dataset.recent)]; core().closeModal(); if (path) openPath(path); };
    }
    get('recent-close').onclick = () => core().closeModal();
    get('recent-clear').onclick = () => { recent = []; store('recentProjects', recent); core().closeModal(); };
    document.querySelector('#recent-projects [data-recent]')?.focus();
    return true;
  }

  // ---- a new project that sounds at once
  /** A new session whose first instrument is the built-in wavetable synth (a saw wave): notes sound without loading anything. */
  function startWithSynth() { return core().projectAction('synth'); }

  // ---- the welcome panel
  function closeWelcome(remember = true) {
    shownOver = null;
    get('welcome-panel')?.remove();
    if (remember) store('welcome', 'done');
  }
  /* The panel is for the empty session it was shown over: once that session is edited, replaced or opened from a
     file (app-shell.js refresh, rememberProject), it is used and goes. */
  let shownOver = null, shownEdits = 0;
  function sessionChanged(project) {
    const edited = (app().state.undo?.length || 0) > shownEdits;
    if (shownOver && project && (project !== shownOver || edited) && get('welcome-panel')) closeWelcome(true);
  }
  function showWelcome() {
    if (get('welcome-panel')) return;
    shownOver = app().state.project || null;
    shownEdits = app().state.undo?.length || 0;
    const panel = document.createElement('section');
    panel.id = 'welcome-panel'; panel.className = 'welcome-panel'; panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Welcome to SuperTracker');
    panel.innerHTML = `<header><h2>Welcome to SuperTracker</h2><button id="welcome-close" class="quiet" aria-label="Close" title="Close · not shown again">×</button></header>`
        + `<p>This session is empty: its one instrument is a sampler without a sample, so notes are silent until you load a sound. Two ways to start:</p>`
        + `<div class="welcome-actions"><button id="welcome-synth" class="primary">Start empty with a simple synth</button><button id="welcome-open">Open a project…</button></div>`
        + (recent.length ? `<div class="welcome-recent"><span class="eyebrow">Recent</span>${recentRows(3)}</div>` : '')
        + `<p class="welcome-keys"><kbd>⌘K</kbd> finds every command · <kbd>?</kbd> shows the keyboard shortcuts · Help › User Guide</p>`
        + `<p class="welcome-keys">Good to know: connected MIDI keyboards play the selected instrument; no MIDI clock is sent until you turn it on; `
        + `AI control for assistants on this Mac is on (a local socket only, nothing listens on the network). All three are in Settings (<kbd>⌘,</kbd>).</p>`;
    document.body.append(panel);
    const act = action => async () => { closeWelcome(); await action(); };
    get('welcome-close').onclick = () => closeWelcome();
    get('welcome-synth').onclick = act(startWithSynth);
    get('welcome-open').onclick = act(() => core().projectAction('open'));
    for (const button of panel.querySelectorAll('[data-recent]')) button.onclick = act(() => openPath(recent[Number(button.dataset.recent)]));
  }

  // ---- after an unexpected quit
  function showRecoveryNotice(path) {
    if (get('recovery-notice')) return;
    const notice = document.createElement('div');
    notice.id = 'recovery-notice'; notice.className = 'recovery-notice'; notice.setAttribute('role', 'status');
    notice.innerHTML = `<span><strong>Recovered from an unexpected quit.</strong> SuperTracker did not close normally last time. This is the session as it was last `
        + `saved automatically${path ? ` (${esc(fileName(path))})` : ''}; edits made in the last moments before it stopped may be missing. `
        + `${path ? 'Save to keep it, or reopen the file to go back to the saved version.' : 'Save it to keep it.'}</span><button id="recovery-notice-close" class="quiet">Dismiss</button>`;
    document.body.append(notice);
    get('recovery-notice-close').onclick = () => notice.remove();
  }

  // ---- a sampler without a sample
  /** A note was played or entered on `instrument`: an empty sampler says once why nothing sounds. */
  function noteEntered(index) {
    const instrument = app().state.project?.instruments?.[index];
    if (!instrument || hinted.has(instrument) || instrument.type !== 'sample') return;
    const empty = !instrument.samplePath && !(instrument.zones || []).some(zone => zone?.samplePath);
    if (!empty) return;
    hinted.add(instrument);
    app().toast(`${instrument.name || 'This instrument'} has no sample yet, so it is silent: load one in the Browser (⌘3) or with File › Load Sample…, `
        + `or press ⌘K and choose “Add wavetable synth” for a sound that needs no sample.`);
  }

  /** After the handshake: read the profile's settings, then show what applies to this launch. */
  async function start(data = {}) {
    if (!app().state.native) return;
    const [welcome, stored] = await Promise.all([setting('welcome'), setting('recentProjects')]);
    recent = Array.isArray(stored) ? unique(stored.filter(path => window.STUtil.isAbsolutePath(path)).map(shown)).slice(0, MAX_RECENT) : [];
    if (data.path) rememberProject(data.path);
    if (data.recoveredAfterUnexpectedQuit && !data.warning) showRecoveryNotice(data.path);
    // Only a profile that has never been used shows the panel, and only over the empty session it starts with.
    if (welcome === 'pending' && !data.path && !data.openPath && !data.recoveredAfterUnexpectedQuit) showWelcome();
  }

  window.STWelcome = { start, showWelcome, closeWelcome, showRecent, showRecoveryNotice, rememberProject, noteEntered, startWithSynth, sessionChanged,
    get recent() { return [...recent]; } };
})();
