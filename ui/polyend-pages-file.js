/* Polyend Tracker controller: the File screen (File key; docs/polyend/PAGES.md section
   "File"), built on the page framework (ui/polyend-pages.js).

   - "File": New / Project, Open, Import / MIDI, Save, Save As, Export; the right title is the project name and the
     text box shows the project's facts.
   - "File - Open Project": a Recent list (projects opened or saved from the Tracker) and the project templates
     (opening one starts a new project from it), Browse (the Mac's Open window), Cancel, Open.
   - "File - Export": Song, Song Stems, Pattern, Patt Stems, MIDI, Back; while an export runs only Cancel.
   - "File - Import from card" (a device with Caps.PROJECT_IMPORT: firmware 0.2.0 on the Original Tracker; the main page
     then has Import / from card): the projects on the Tracker's SD card, Cancel, Import. Choosing one imports it as a
     new session (ui/polyend-import.js); the page shows the progress with Cancel, and a toast says at the end that
     the conversion is not exact.

   Everything goes through the app's session functions (ST.projectAction, ST.perform('importMIDI'), STExport.exportTo,
   project.exportMIDI), so the app's busy checks, plug-in state capture and undo history apply. Unsaved changes are
   asked about on the device with the stock dialog (Cancel, Don't Save, Save) before the app's own question would come
   up on the Mac. The page cannot list folders and the app does not tell it the project's file, so the Tracker knows
   the file only after opening or saving it with a path from here; without one, Save As and Export open the Mac's
   save window (the page says so). */
(() => {
  'use strict';
  const PT = window.STPolyendParts;
  const { enums, S, st, P, clamp, toast } = PT;
  const pages = PT.pages;
  const SC = enums.Screen, LAYOUT = enums.Layout, LF = enums.ListFlags, KS = enums.KeyState, KEY = enums.Key;
  const RECENT = 16;
  const state = () => pages.stateOf(SC.FILE);
  const baseName = path => String(path || '').split('/').pop() || '';
  const stem = path => baseName(path).replace(/\.[^.]+$/, '');
  const folderOf = path => { const text = String(path || ''); const at = text.lastIndexOf('/'); return at > 0 ? text.slice(0, at) : at === 0 ? '/' : ''; };
  const join = (folder, name) => `${folder.replace(/\/$/, '')}/${name}`;
  /** A file name from a project or pattern name (no slashes or control characters). */
  const safe = name => String(name || '').replace(/[/\\:\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'Untitled';

  // ---- The project file as the Tracker knows it ----------------------------------------------------------------
  /* The file of the open project, when it was opened or saved with a path from the Tracker (the app keeps the path
     on the native side only). A project opened on the Mac makes it unknown again (project.loaded). */
  const known = { path: null };
  let pending;            // undefined: no load from here running; null or a path: the load the Tracker started
  PT.hook('loaded', () => { known.path = pending === undefined ? null : pending; pending = undefined; });
  const recent = () => (Array.isArray(PT.prefs.recentProjects) ? PT.prefs.recentProjects : []).filter(path => typeof path === 'string' && path.startsWith('/'));
  function remember(path) {
    if (!path) return;
    PT.prefs.recentProjects = [path, ...recent().filter(item => item !== path)].slice(0, RECENT);
    PT.savePrefs();
  }

  // ---- Unsaved changes -------------------------------------------------------------------------------------------
  /** The stock question: 5 Cancel, 6 Don't Save, 7 Save. Resolves 'clean', 'saved', 'discard' or false. */
  async function settleChanges() {
    if (!st().dirty) return 'clean';
    const slot = await PT.dialog({ title: '', text: `Save changes to "${P().name || 'Untitled'}"?`, buttons: [[5, 'Cancel'], [6, "Don't Save"], [7, 'Save']] });
    if (slot === 7) return (await S().projectAction('save')) ? 'saved' : false;
    if (slot === 6) return 'discard';
    return false;
  }
  /* Don't Save on the Tracker: the app's own question (the "unsaved" dialog on the Mac, which can still come up when
     the plug-in state capture finds changes) is answered with Discard, as AI control's openProject does. */
  function answerDiscard() {
    let done = false;
    const look = () => {
      if (done) return;
      if (st().modal === 'unsaved') { const button = document.getElementById?.('unsaved-discard'); if (button && !button.disabled) { button.click(); return; } }
      setTimeout(look, 25);
    };
    look();
    return () => { done = true; };
  }
  /** Replace the session (open, new, import) after the device's own unsaved-changes question. */
  async function replace(run, path = null) {
    if (S().isChangingSession) { toast('Wait for the current save or project change to finish.', 'error'); return false; }
    const answer = await settleChanges();
    if (!answer) return false;
    let stop = null;
    if (answer === 'discard') { st().dirty = false; stop = answerDiscard(); }
    pending = path;
    try {
      const ok = await run();
      if (ok && path) remember(path);
      return ok;
    } finally {
      // The load (if any) has taken the path in the 'loaded' hook; nothing loaded: forget it.
      stop?.(); pending = undefined;
    }
  }
  const openPath = path => replace(() => S().projectAction('open', path), path);
  const newProject = templateID => replace(() => S().projectAction('new', templateID || undefined));
  const importMidi = () => replace(() => S().perform('importMIDI'));

  // ---- Save, Save As ---------------------------------------------------------------------------------------------
  async function save() {
    const ok = await S().projectAction('save');
    if (ok && known.path) remember(known.path);
    return ok;
  }
  async function saveAs() {
    const project = P();
    const result = await PT.textInput({ title: 'Save project as', initial: project.name || 'Untitled', maxLen: 33, buttons: [[6, 'Cancel'], [7, 'Save']] });
    const name = String(result?.text || '').trim();
    if (result?.slot !== 7 || !name || P() !== project) return false;
    const folder = known.path ? folderOf(known.path) : '';
    const path = folder ? join(folder, `${safe(name)}.supertracker`) : null;
    if (path && path !== known.path && recent().includes(path)) {
      const slot = await PT.dialog({ title: '', text: `"${safe(name)}.supertracker" is already there.\nOverwrite it?`, buttons: [[6, 'Cancel'], [7, 'Overwrite']] });
      if (slot !== 7 || P() !== project) return false;
    }
    if (name !== project.name) PT.edit('rename project', p => { p.name = name; });
    if (!path) toast('Choose where to save on the Mac.', 'info', 4000);
    const ok = await S().projectAction('saveAs', path || undefined);
    if (ok && path) { known.path = path; remember(path); }
    return ok;
  }

  // ---- Export ------------------------------------------------------------------------------------------------------
  let exporting = null, lastPercent = -1;
  const EXPORTS = [
    { key: 'song', top: 'Export', bottom: 'Song', label: 'song', mode: 'song', file: base => `${base}.wav` },
    { key: 'songStems', top: 'Export', bottom: 'Song Stems', label: 'song stems', mode: 'stems', stems: true, file: base => `${base} stems` },
    { key: 'pattern', top: 'Export', bottom: 'Pattern', label: 'pattern', mode: 'pattern', pattern: true, file: (base, pat) => `${base} - ${pat}.wav` },
    { key: 'patternStems', top: 'Export', bottom: 'Patt Stems', label: 'pattern stems', mode: 'stems', stems: true, pattern: true, patternOnly: true, file: (base, pat) => `${base} - ${pat} stems` },
    { key: 'midi', top: 'Export', bottom: 'MIDI', label: 'MIDI file', midi: true, file: base => `${base}.mid` }
  ];
  async function runExport(kind) {
    if (exporting) return;
    const p = P(), pat = PT.activePattern(), base = safe(p.name), folder = known.path ? folderOf(known.path) : '';
    const name = kind.file(base, safe(pat?.name || `Pattern ${String((pat?.id ?? 0) + 1).padStart(2, '0')}`));
    exporting = { kind, label: kind.label }; lastPercent = -1; pages.invalidate();
    try {
      if (kind.midi) {
        const result = await S().request('project.exportMIDI', { project: p, ...(folder ? { path: join(folder, name) } : {}) });
        if (result?.cancelled) return;
        toast(`MIDI file exported${result?.path ? `: ${baseName(result.path)}` : ''}`);
        return;
      }
      if (!window.STExport?.exportTo) throw new Error('Audio export is unavailable in this build.');
      let path = folder ? join(folder, name) : null;
      if (!path) {
        toast('Choose where to export on the Mac.', 'info', 4000);
        const chosen = await S().request('dialog.export', { name: kind.pattern ? stem(name) : base, ...(kind.stems ? { mode: 'stems' } : {}) });
        if (!chosen?.path || chosen.cancelled) return;
        path = chosen.path;
      }
      const result = await window.STExport.exportTo({ mode: kind.mode, path, ...(kind.pattern ? { pattern: pat.id } : {}), ...(kind.patternOnly ? { patternOnly: true } : {}) });
      PT.hideToast();
      toast(`Exported ${kind.label}: ${baseName(result?.path || result?.paths?.[0] || path)}`);
    } catch (error) {
      PT.hideToast();
      toast(error?.message || String(error), 'error');
    } finally {
      exporting = null; pages.invalidate();
    }
  }
  PT.hook('tick', () => {
    if (!exporting || exporting.kind.midi) return;
    const progress = Number(window.STExport?.progress);
    if (!Number.isFinite(progress)) return;
    const percent = clamp(Math.round(progress * 100), 0, 100);
    if (percent === lastPercent) return;
    lastPercent = percent;
    PT.progress(`Exporting ${exporting.label}...`, percent);
  });

  // ---- Import from the Tracker's card (docs/polyend/PROJECT_IMPORT.md) ------------------------------------------------
  const importer = () => window.STPolyendImport;
  const canImport = () => { const caps = PT.session.device?.caps; return !!importer() && Number.isInteger(caps) && (caps & enums.Caps.PROJECT_IMPORT) !== 0; };
  let card = null, cardSerial = 0;   // null, { loading }, { error } or { items: [{ name, text }] }
  let importing = null;              // { name, text, percent } while an import runs
  function loadCard() {
    const serial = ++cardSerial;
    card = { loading: true };
    importer().projects().then(found => {
      if (serial !== cardSerial) return;
      card = { items: [...(found.workspace ? [{ name: '', text: 'Last open project' }] : []), ...found.projects.map(name => ({ name, text: name }))] };
      pages.invalidate();
    }, error => { if (serial === cardSerial) { card = { error: error?.message || String(error) }; pages.invalidate(); } });
  }
  async function importFromCard(item) {
    if (importing || !item) return false;
    const shown = item.name || 'the last open project';
    // The unsaved-changes question first: `importing` is set once the import itself runs.
    const ok = await replace(async () => {
      importing = { name: shown, text: 'The Tracker opens the project...', percent: 0 }; pages.invalidate();
      try {
        const result = await importer().importProject(item.name, { onProgress: now => {
          if (!importing) return;
          const text = String(now.text || '').replace('…', '...');
          const changed = text !== importing.text;
          importing.text = text; importing.percent = now.percent;
          PT.progress(`Importing ${shown}`, now.percent);
          if (changed) pages.invalidate();
        } });
        return result.imported;
      } finally { importing = null; PT.hideToast(); pages.invalidate(); }
    });
    if (ok) toast(importer().DEVICE_TOAST, 'info', 4000);
    return ok;
  }

  // ---- Pages -------------------------------------------------------------------------------------------------------
  function facts(p) {
    const s = st();
    return [`Name: ${p.name || 'Untitled'}`, `File: ${known.path || 'not known on the Tracker'}`, s.dirty ? 'Unsaved changes' : 'No unsaved changes',
      `Tempo: ${Number(p.bpm || 120).toFixed(1)} BPM`, `Patterns: ${p.patterns.length}  Tracks: ${p.tracks.length}  Instruments: ${p.instruments.length}`].join('\n');
  }
  function mainPage(ctx) {
    const busy = !!S().isChangingSession;
    const act = (top, bottom, fn) => pages.action(top, fn, { bottom, inactive: busy });
    return { id: 'file:main', layout: LAYOUT.FILE, title: 'File', rightTitle: ctx.p.name || '', text: facts(ctx.p),
      slots: [act('New', 'Project', () => newProject()), act('Open', '', () => { ctx.state.page = 'open'; ctx.state.templates = null; loadTemplates(); pages.invalidate(); }),
        act('Import', 'MIDI', importMidi), act('Save', '', save), act('Save As', '', saveAs),
        act('Export', '', () => { ctx.state.page = 'export'; pages.invalidate(); }),
        ...(canImport() ? [act('Import', 'from card', () => { ctx.state.page = 'import'; ctx.state.cardSel = 0; loadCard(); pages.invalidate(); })] : [])] };
  }
  function importPage(ctx) {
    const title = 'File - Import from card';
    if (importing) {
      return { id: 'file:import:busy', layout: LAYOUT.FILE, title, rightTitle: ctx.p.name || '', text: `Importing ${importing.name}\n${importing.text}`,
        slots: [null, null, null, null, null, null, null, pages.action('Cancel', () => importer().cancel())] };
    }
    const items = card?.items || [];
    const sel = ctx.state.cardSel = clamp(Number(ctx.state.cardSel) || 0, 0, Math.max(0, items.length - 1));
    const chosen = items[sel];
    const close = () => { ctx.state.page = 'main'; cardSerial++; card = null; pages.invalidate(); };
    const run = async () => { if (chosen && await importFromCard(chosen)) close(); };
    return { id: 'file:import', layout: LAYOUT.FILE, title, rightTitle: ctx.p.name || '',
      text: !card || card.loading ? 'Reading the card...' : card.error ? card.error
        : `${items.length === 1 ? '1 project' : `${items.length} projects`} on the card.\nImport makes a new session.\nThe conversion is not exact.`,
      lists: [{ list: 0, slotStart: 0, slotSpan: 3, flags: LF.OVER_SLOTS | LF.ACTIVE, title: card?.loading ? 'Projects (reading)' : 'Projects on the card', total: items.length, selected: sel,
        items: (start, count) => items.slice(start, start + count).map(item => ({ text: item.text, right: '' })),
        select: index => { ctx.state.cardSel = index; PT.soon(); } }],
      slots: [null, null, null, null, null, null, pages.action('Cancel', close), pages.action('Import', run, { inactive: !chosen })],
      key: (key, keyState) => { if (keyState === KS.PRESS && key === KEY.INSERT) return run(); } };
  }
  let templates = null, templateSerial = 0;
  function loadTemplates() {
    const serial = ++templateSerial;
    templates = null;
    S().request('project.templates.list', {}).then(result => {
      if (serial !== templateSerial) return;
      templates = Array.isArray(result?.templates) ? result.templates : []; PT.soon();
    }, () => { if (serial === templateSerial) { templates = []; PT.soon(); } });
  }
  /** A path for the narrow text box of the Open page (two columns, about 17 characters): the device wraps at spaces
      only, so "/Users/me/Music/Tracker..." would be clipped. One line per few folders, the file name last. */
  function pathLines(path, width = 17) {
    const parts = String(path || '').split('/').filter(Boolean), lines = [];
    let line = '';
    parts.forEach((part, i) => {
      const piece = i === parts.length - 1 ? part : `${part}/`;
      if (line && (line + piece).length > width) { lines.push(line); line = ''; }
      line += (!lines.length && !line && String(path).startsWith('/') ? '/' : '') + piece;
    });
    if (line) lines.push(line);
    return lines.join('\n');
  }
  function openPage(ctx) {
    const list = recent(), tpl = templates || [];
    const sel = ctx.state.sel ||= { 0: 0, 1: 0 };
    sel[0] = clamp(sel[0], 0, Math.max(0, list.length - 1)); sel[1] = clamp(sel[1], 0, Math.max(0, tpl.length - 1));
    const focus = ctx.state.focusList === 1 && tpl.length ? 1 : list.length ? 0 : tpl.length ? 1 : 0;
    const chosen = focus === 0 ? list[sel[0]] : tpl[sel[1]];
    const close = () => { ctx.state.page = 'main'; pages.invalidate(); };
    const open = async () => {
      const ok = focus === 0 ? (chosen ? await openPath(chosen) : false) : (chosen ? await newProject(chosen.id) : false);
      if (ok) close();
    };
    return { id: 'file:open', layout: LAYOUT.FILE, title: 'File - Open Project', rightTitle: ctx.p.name || '',
      text: focus === 0 ? (chosen ? pathLines(chosen) : 'No recent projects yet.\nBrowse opens the Mac\'s Open window.') : chosen ? `New project from the template\n"${chosen.name}"` : '',
      lists: [
        { list: 0, slotStart: 0, slotSpan: 3, flags: LF.OVER_SLOTS | LF.ACTIVE, title: 'Recent', total: list.length, selected: sel[0],
          items: (start, count) => list.slice(start, start + count).map(path => ({ text: stem(path), right: baseName(folderOf(path)) })),
          select: index => { sel[0] = index; ctx.state.focusList = 0; PT.soon(); } },
        { list: 1, slotStart: 3, slotSpan: 3, flags: LF.OVER_SLOTS, title: templates ? 'Templates' : 'Templates (reading)', total: tpl.length, selected: sel[1],
          items: (start, count) => tpl.slice(start, start + count).map(item => ({ text: item.name || item.id, right: '' })),
          select: index => { sel[1] = index; ctx.state.focusList = 1; PT.soon(); } }
      ],
      slots: [pages.action('Browse', async () => { if (await replace(() => S().projectAction('open'))) close(); }, { bottom: 'on Mac' }), null, null, null, null, null,
        pages.action('Cancel', close), pages.action('Open', open, { inactive: !chosen })],
      key: (key, keyState) => { if (keyState === KS.PRESS && key === KEY.INSERT) return open(); } };
  }
  function exportPage(ctx) {
    const folder = known.path ? folderOf(known.path) : '';
    if (exporting) {
      return { id: 'file:export:busy', layout: LAYOUT.FILE, title: 'File - Export', rightTitle: ctx.p.name || '', text: `Exporting ${exporting.label}...`,
        slots: [null, null, null, null, null, null, null, exporting.kind.midi ? null : pages.action('Cancel', () => window.STExport?.cancel?.())] };
    }
    return { id: 'file:export', layout: LAYOUT.FILE, title: 'File - Export', rightTitle: ctx.p.name || '',
      text: folder ? `Files are written next to the project:\n${folder}` : 'The project folder is not known on the Tracker:\nthe Mac asks where to write each export.',
      slots: [...EXPORTS.map(kind => pages.action(kind.top, () => runExport(kind), { bottom: kind.bottom })), null, null,
        pages.back(() => { ctx.state.page = 'main'; })] };
  }
  pages.define(SC.FILE, ctx => {
    if (ctx.state.page === 'open') return openPage(ctx);
    if (ctx.state.page === 'export' || exporting) return exportPage(ctx);
    if (importing || (ctx.state.page === 'import' && canImport())) return importPage(ctx);
    ctx.state.page = 'main';
    return mainPage(ctx);
  }, { keep: [] });
  // The File key always starts at the main page, as stock.
  PT.hook('screen', msg => { if (msg.screen === SC.FILE && !(msg.flags & 1) && !exporting && !importing) state().page = 'main'; });

  Object.assign(pages, { file: { known, recent, remember, EXPORTS } });
})();
