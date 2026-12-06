/* Polyend Tracker controller: the Plug-ins screen (the Perform key; docs/polyend/PAGES.md section "The Plug-ins
   screen") on the page framework (ui/polyend-pages.js). Stock Performance FX has no place in SuperTracker, so the key
   shows the signal chain of a level, as the app's other controller pages do:

   - Track (the cursor track): Instrument (sampler, plug-in or MIDI instrument), the instrument's own effects, the
     track's inserts, Sends (volume, pan, delay send, reverb send), "+ Add effect".
   - Group (the cursor track's group bus, when it is in a group): its inserts, Levels (volume, pan), "+ Add effect".
   - Master: the master inserts, Levels (master volume), "+ Add effect".
   The Perform key again cycles Track -> Group -> Master.

   Layout BROWSER: list 0 over buttons 0-1 = the chain; buttons 2-6 = the selected module's parameters, 5 per page;
   button 7 = More (pages them, "<module> n/N"). Plug-in and effect modules end with an "Actions" page (Editor, Bypass,
   Replace, Move, Remove; the plug-in instrument: Editor, Load). "+ Add effect" (and Insert) opens the effect picker on
   this screen: categories and effects as two lists over the buttons, as the Sample Loader draws them; Add loads the
   effect with the app's insert API (STInserts.add, the Mac's insert chain path: one undo step), Replace swaps the
   module for it. Keys: Insert = add an effect (Shift + Insert: the Sample Loader's effect request), Delete (list
   focused) = remove the selected effect after a confirmation, Copy = bypass, Rec = automation record on / off (below,
   "Automation record"), Shift + Rec = editor; FX1 / FX2 held + turn = step lock of the parameter
   (ui/polyend-pages-instrument.js "Step locks from the pages").
   Plug-in parameters come from the consoles the app's other controller pages use (STPluginPages.controller.forOwner, STNKSControls for an
   NKS instrument); built-in effects through the same console (their curated pages). */
(() => {
  'use strict';
  const PT = window.STPolyendParts;
  const { enums, S, st, P, clamp, send, toast, progress, hideToast, labelled, dialog } = PT;
  const pages = PT.pages;
  const SC = enums.Screen, LAYOUT = enums.Layout, KIND = enums.SlotKind, KS = enums.KeyState, KEY = enums.Key, IF = enums.ItemFlags, LF = enums.ListFlags;
  const SHIFT = enums.Mods.SHIFT;
  const PER_PAGE = 5;
  const LEVELS = ['track', 'group', 'master'];
  const fmt = () => pages.instrument.fmt;
  const locks = () => pages.instrument.locks;
  const ADD = 'add';

  // ---- Levels ------------------------------------------------------------------------------------------------
  function groupOf(p, track) {
    const id = p.tracks[track]?.groupID; if (!id) return null;
    const group = p.groups.find(item => item.id === id);
    return group?.busID ? group : null;
  }
  function levelOf(ctx) {
    const p = ctx.p, track = st().track;
    let level = LEVELS.includes(ctx.state.level) ? ctx.state.level : 'track';
    if (level === 'group' && !groupOf(p, track)) level = 'track';
    return level;
  }
  function nextLevel(p, level) {
    const track = st().track, list = LEVELS.filter(item => item !== 'group' || groupOf(p, track));
    return list[(list.indexOf(level) + 1) % list.length];
  }

  // ---- Modules -----------------------------------------------------------------------------------------------
  /* A module: { key, label, name, kind: 'sampler' | 'midi' | 'empty' | 'plugin' | 'effect' | 'sends' | 'levels' | 'add',
     owner, plugin }. */
  const effectsOf = (p, owner) => p.audioPlugins.filter(item => item.owner === owner && (item.kind || 'effect') === 'effect').sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0));
  const pluginName = plugin => plugin?.nks?.name || plugin?.name || plugin?.component || 'Plug-in';
  const addModule = owner => ({ key: ADD, label: 'Add effect', name: '+ Add effect', kind: 'add', owner });
  function chainOf(p, level) {
    const track = st().track, t = p.tracks[track];
    if (level === 'master') return { owner: 'master', name: 'Master', target: 'the master', modules: [...effectsOf(p, 'master').map((plugin, i) => effect(plugin, i)),
      { key: 'levels', label: 'Levels', name: 'Master volume', kind: 'levels' }, addModule('master')] };
    if (level === 'group') {
      const group = groupOf(p, track), owner = `bus:${group.busID}`, bus = p.routing.buses.find(item => item.id === group.busID);
      const name = group.name || bus?.name || 'Group';
      return { owner, name, target: name, bus: group.busID, modules: [...effectsOf(p, owner).map((plugin, i) => effect(plugin, i)),
        { key: 'levels', label: 'Levels', name: 'Volume, pan', kind: 'levels' }, addModule(owner)] };
    }
    if (!t) return { owner: null, name: '', modules: [] };
    const owner = `track:${t.routingID}`, index = Number(t.instrument), inst = p.instruments[index], modules = [];
    if (inst?.type === 'plugin') {
      const plugin = p.audioPlugins.find(item => item.owner === owner && item.kind === 'instrument');
      modules.push({ key: `instrument:${plugin?.instanceID ?? index}`, label: 'Instrument', name: plugin ? pluginName(plugin) : inst.name || 'Plug-in', kind: 'plugin', owner, plugin, instrument: index });
    } else if (inst?.type === 'midi') modules.push({ key: `instrument:${index}`, label: 'Instrument', name: inst.name || 'MIDI', kind: 'midi', instrument: index });
    else if (inst) modules.push({ key: `instrument:${index}`, label: 'Instrument', name: inst.name || 'Sampler', kind: inst.samplePath ? 'sampler' : 'empty', instrument: index });
    const ifx = window.STInstrumentEffects?.chain?.(p, index) || [];
    ifx.forEach((plugin, i) => modules.push({ ...effect(plugin, i), label: `Instr. FX ${i + 1}` }));
    effectsOf(p, owner).forEach((plugin, i) => modules.push(effect(plugin, i)));
    modules.push({ key: 'sends', label: 'Sends', name: 'Volume, sends', kind: 'sends' });
    const name = t.name || `Track ${track + 1}`;
    modules.push(addModule(owner));
    return { owner, name, target: name, track, modules };
  }
  function effect(plugin, i) {
    return { key: `fx:${plugin.instanceID}`, label: `Insert ${i + 1}`, name: pluginName(plugin), kind: 'effect', owner: plugin.owner, plugin, bypass: !!plugin.bypass };
  }

  // ---- Parameter sources ---------------------------------------------------------------------------------------
  /* For plug-in modules: { layout, adjust(entry, delta), reset(entry), editor() }. NKS instrument: the NKS console
     (cursor track); everything else: the plug-in pages console for the owner and instance. */
  const targetOf = plugin => ({ instanceID: plugin.instanceID, owner: plugin.owner, kind: plugin.kind, slot: plugin.slot ?? 0 });
  function pluginSource(module) {
    const plugin = module.plugin; if (!plugin) return null;
    const pp = window.STPluginPages?.controller;
    if (module.kind === 'plugin' && plugin.nks?.pages?.length) {
      const nks = window.STNKSControls?.controller, layout = nks?.layout?.();
      if (layout) return { layout, ctl: () => nks, target: targetOf(plugin) };
    }
    const ctl = () => pp?.forOwner?.(plugin.owner, plugin.instanceID);
    const layout = ctl()?.layout?.(`${plugin.kind}:${plugin.slot ?? 0}`);
    return layout ? { layout, ctl, target: targetOf(plugin) } : null;
  }
  function knobSlot(source, entry, module) {
    const { knob } = entry, count = Number(knob.stepCount), discrete = Number.isInteger(count) && count > 0, usable = !!knob.address && knob.writable;
    const onPage = () => { const ctl = source.ctl(); if (!ctl) return null; if (ctl.view?.()?.page !== entry.page) ctl.setPage(entry.page); return ctl; };
    const t = source.target;
    // Automation record (Rec): the parameter's lane target, as the app's plug-in pages name it (normalized 0..1).
    const auto = usable ? { owner: t.owner, target: `plugin:${t.kind}:${t.slot}:${knob.address}`, name: `${module?.name || 'Plug-in'} · ${knob.name}`,
      base: () => clamp(Number(knob.value) || 0, 0, 1),
      next: (current, delta, mods) => discrete ? Math.round(clamp(current + delta / count, 0, 1) * count) / count : clamp(current + delta / ((mods & SHIFT) ? 1000 : 100), 0, 1),
      show: value => ({ bottom: `${Math.round(value * 100)}%`, norm: value }) } : null;
    return { kind: KIND.BAR, top: knob.name, bottom: knob.display || '', norm: Number(knob.value) || 0, inactive: !usable, auto,
      // The console previews the value, sends it after a 35 ms pause and commits one undo step 700 ms after the last
      // turn; plugin.parameter goes out at once as well so the turn is heard while the jog moves (pages.live).
      turn: (delta, mods) => {
        if (!usable) return;
        const next = onPage()?.adjust(entry.index, discrete ? delta / count : delta / ((mods & SHIFT) ? 1000 : 100));
        if (Number.isFinite(next)) pages.live.plugin(source.target, knob.address, next);
      },
      reset: () => {
        if (!usable) return;
        const next = onPage()?.reset?.(entry.index);
        if (Number.isFinite(next)) pages.live.plugin(source.target, knob.address, next);
      } };
  }
  const SAMPLER_KEYS = ['volume', 'pan', 'tuneSemi', 'tuneFine', 'filterType', 'cutoff', 'resonance', 'drive', 'bitDepth', 'attack', 'decay', 'sustain', 'release'];
  const paramSlot = param => param.options ? pages.options(param) : pages.bar(param);
  function trackParam(track, key, label, spec) {
    return pages.param({ key: `track:${track}:${key}`, label, undo: `track ${label.toLowerCase()}`, read: p => Number(p.tracks[track]?.[key] ?? spec.default),
      write: (p, v) => { if (p.tracks[track]) p.tracks[track][key] = v; }, ...spec });
  }
  function levelParams(ctx, chain, level) {
    if (level === 'master') return [pages.param({ key: 'masterVolume', label: 'Volume', min: 0, max: 1.5, step: .01, format: fmt().db, default: 1, undo: 'master volume',
      read: p => Number(p.masterVolume ?? 1), write: (p, v) => { p.masterVolume = v; } })];
    const find = p => p.routing.buses.find(item => item.id === chain.bus);
    return [pages.param({ key: `bus:${chain.bus}:volume`, label: 'Volume', min: 0, max: 2, step: .01, format: fmt().db, default: 1, undo: 'bus volume',
      read: p => Number(find(p)?.volume ?? 1), write: (p, v) => { const b = find(p); if (b) b.volume = v; } }),
    pages.param({ key: `bus:${chain.bus}:pan`, label: 'Panning', min: -1, max: 1, step: .02, format: fmt().pan, default: 0, bipolar: true, undo: 'bus panning',
      read: p => Number(find(p)?.pan ?? 0), write: (p, v) => { const b = find(p); if (b) b.pan = v; } })];
  }
  const NO_LOCKS = "Step locks reach the cursor track's own chain only";
  /* Automation record lanes of the page params (the app's lane targets, ui/studio.js builtInTargets): the sampler's
     fields on the track's lane (Tune and Finetune are one lane, "tune", in semitones), the Sends, the bus and master
     Levels. Filter Type and the MIDI channels have no lane. */
  const SAMPLER_LANES = { volume: 'instrumentVolume', pan: 'instrumentPan', tuneSemi: 'tune', tuneFine: 'tune', cutoff: 'cutoff', resonance: 'resonance',
    drive: 'drive', bitDepth: 'bitDepth', attack: 'attack', decay: 'decay', sustain: 'sustain', release: 'release' };
  const SEND_LANES = { volume: 'volume', pan: 'pan', delaySend: 'delay', reverbSend: 'reverb' };
  function tuneSplit(value) {
    const tune = clamp(Number(value) || 0, -48, 48);
    let semis = Math.trunc(tune), cents = Math.round((tune - semis) * 100);
    if (Math.abs(cents) >= 100) { semis += Math.sign(cents); cents = 0; }
    return { semis, cents };
  }
  /** A param slot with its lane: { owner, target, name, base(), next(current, delta, mods), show(value) } in lane units. */
  function withLane(slot, owner, target, name, base = null) {
    if (!slot?.param || !owner || !target) return { ...slot, auto: null };
    const param = slot.param, field = String(param.key || '').split(':').pop();
    const semi = field === 'tuneSemi', fine = field === 'tuneFine';
    const toParam = value => (semi ? tuneSplit(value).semis : fine ? tuneSplit(value).cents : value);
    const toLane = (value, lane) => (semi ? clamp(Math.round(value) + tuneSplit(lane).cents / 100, -48, 48)
      : fine ? clamp(tuneSplit(lane).semis + Math.round(value) / 100, -48, 48) : value);
    return { ...slot, auto: { owner, target, name: `${name} · ${param.label}`,
      base: base || (() => pages.readParam(param)),
      next: (current, delta, mods) => toLane(pages.stepParam(param, toParam(current), delta, mods), current),
      show: value => ({ bottom: pages.format(param, toParam(value)), norm: pages.toNorm(param, toParam(value)) }) } };
  }
  /** The module's parameter slots (all pages), each with its step lock target, and a status text when there are none. */
  function moduleSlots(ctx, chain, module, level) {
    const I = pages.instrument, L = locks(), track = st().track;
    // Locks address the step's track: its instrument plug-in, its instrument's effects and its own inserts (and the
    // standard step FX of the sampler and the track); not a group bus or the master.
    const std = slot => ({ ...slot, lockTarget: level === 'track' ? L.stdTarget(slot.param, track) : { refuse: NO_LOCKS } });
    if (module.kind === 'sampler') {
      const tune = () => Number(P().instruments[module.instrument]?.tune) || 0;
      return { slots: SAMPLER_KEYS.map(key => std(withLane(paramSlot(I.instParam(module.instrument, key)), chain.owner, SAMPLER_LANES[key], chain.name,
        key === 'tuneSemi' || key === 'tuneFine' ? tune : null))) };
    }
    if (module.kind === 'midi') return { slots: ['midiChannel', 'midiInputChannel'].map(key => std({ ...pages.bar(I.instParam(module.instrument, key)), auto: null })) };
    if (module.kind === 'empty') return { slots: [], text: 'Empty instrument.\nLoad a sample or a plug-in.' };
    if (module.kind === 'add') return { slots: [], text: freeSlot(ctx.p, chain.owner) < 0 ? `${chain.target || 'This chain'} holds\nevery insert it can.` : `Add an insert effect\nto ${chain.target}` };
    if (module.kind === 'sends') {
      const t = chain.track;
      return { slots: [pages.bar(trackParam(t, 'volume', 'Volume', { min: 0, max: 1.5, step: .01, format: fmt().db, default: .8 })),
        pages.bar(trackParam(t, 'pan', 'Panning', { min: -1, max: 1, step: .02, format: fmt().pan, default: 0, bipolar: true })),
        pages.bar(trackParam(t, 'delaySend', 'Delay send', { min: 0, max: 1, step: .01, format: fmt().pct, default: 0 })),
        pages.bar(trackParam(t, 'reverbSend', 'Reverb send', { min: 0, max: 1, step: .01, format: fmt().pct, default: 0 }))]
        .map(slot => withLane(slot, chain.owner, SEND_LANES[String(slot.param.key).split(':').pop()], chain.name)).map(std) };
    }
    if (module.kind === 'levels') {
      const owner = level === 'master' ? 'master' : `bus:${chain.bus}`;
      return { slots: levelParams(ctx, chain, level).map(param => ({ ...withLane(pages.bar(param), owner, String(param.key).split(':').pop() === 'pan' ? 'pan' : 'volume', chain.name),
        lockTarget: { refuse: NO_LOCKS } })) };
    }
    const source = pluginSource(module);
    const knobs = source ? pages.instrument.flatKnobs(source.layout) : [];
    const text = knobs.length ? '' : !source ? 'Reading parameters...' : source.layout.error ? String(source.layout.error)
      : !source.layout.loaded ? 'Reading parameters...' : 'No parameters exposed.\nShift+Rec opens its editor on the Mac.';
    const lockOf = knob => level !== 'track' ? { refuse: NO_LOCKS } : L.pluginTarget(module.plugin, knob, track, { instrument: module.kind === 'plugin' });
    return { slots: knobs.map(entry => ({ ...knobSlot(source, entry, module), lockTarget: lockOf(entry.knob) })), text };
  }

  // ---- Actions -------------------------------------------------------------------------------------------------
  const fail = error => toast(error?.message || String(error), 'error');
  function editor(module) {
    const plugin = module.plugin; if (!plugin) { toast('This module has no editor window', 'info', 1500); return; }
    return S().request('plugin.editor', { owner: plugin.owner, kind: plugin.kind, slot: plugin.slot ?? 0, instanceID: plugin.instanceID }).catch(fail);
  }
  function freeSlot(p, owner) {
    if (!owner) return -1;
    const api = window.STInserts, free = api?.freeSlot?.(owner);
    if (Number.isInteger(free)) return free;
    const used = new Set(effectsOf(p, owner).map(item => item.slot ?? 0));
    for (let slot = 0; slot < (api?.SLOTS || 16); slot++) if (!used.has(slot)) return slot;
    return -1;
  }
  /* The Sample Loader's effect request (Shift + Insert; the path the loader keeps for it): the loader opens with its
     browser on effects for this chain and returns here with SCREEN_SET PLUGIN. */
  function requestLoader(p, chain) {
    if (!chain.owner) return;
    const slot = freeSlot(p, chain.owner);
    if (slot < 0) { toast('This chain has no free insert slot', 'error'); return; }
    pages.stateOf(SC.SAMPLE_LOADER).request = { kind: 'effect', owner: chain.owner, slot };
    send('SCREEN_SET', { screen: SC.SAMPLE_LOADER });
  }
  async function removeEffect(module) {
    const api = window.STInserts;
    if (module.kind !== 'effect' || !api) return false;
    const answer = await dialog({ title: 'Remove effect', text: `Remove ${module.name}?\nUndo brings it back.`, buttons: [[6, 'Cancel'], [7, 'Remove']] });
    if (answer !== 7) return false;
    return labelled(`remove ${module.name}`, () => api.remove(module.owner, module.plugin.slot ?? 0));
  }
  function toggleBypass(module) {
    const api = window.STInserts;
    if (module.kind !== 'effect' || !api) { toast('Only effects can be bypassed', 'info', 1500); return; }
    return labelled(`${module.bypass ? 'enable' : 'bypass'} ${module.name}`, () => api.toggleBypass(module.owner, module.plugin.slot ?? 0));
  }
  /** The effects of the module's own chain (its owner) around it: { before, after } descriptors (null at the ends). */
  function neighbours(p, module) {
    const list = effectsOf(p, module.owner), at = list.findIndex(item => item.instanceID === module.plugin?.instanceID);
    return { before: at > 0 ? list[at - 1] : null, after: at >= 0 && at < list.length - 1 ? list[at + 1] : null };
  }
  /** Move up / down in its chain (STInserts.move: the mixer's reorder, one undo step); the selection follows it. */
  function moveEffect(ctx, levelKey, module, direction) {
    const api = window.STInserts, other = neighbours(P(), module)[direction < 0 ? 'before' : 'after'];
    if (!api?.move || !other) return;
    follow(ctx, levelKey, module.key);
    return labelled(`move ${module.name} ${direction < 0 ? 'up' : 'down'}`, () => api.move(module.owner, module.plugin.slot ?? 0, other.slot ?? 0));
  }
  /** The chain page selects this module on its next build (after an add, a replace or a move). */
  function follow(ctx, levelKey, key, page = null) { ctx.state.follow = { levelKey, key, page }; }

  // ---- The effect picker ----------------------------------------------------------------------------------------
  /* Categories: Built-in (the app's effects, catalogue order), the third-party vendors (effect plug-ins, one entry per
     plug-in: AU, else VST3, else CLAP, as the Mac's plug-in browser lists them), All. Items: { id, name, bundlePath,
     vendor, format, builtin, category }. */
  const FORMAT_RANK = { AU: 0, VST3: 1, CLAP: 2 };
  const isBuiltin = id => String(id || '').startsWith('stfx:');
  const pluginKey = item => `${String(item.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '')}|${String(item.manufacturer || '').toLowerCase().replace(/[^a-z0-9 ]+/g, '').trim().split(/\s+/)[0] || ''}`;
  let catalogueCache = { plugins: null, ready: null, value: null };
  function catalogue() {
    const plugins = Array.isArray(st().plugins) ? st().plugins : [], FX = window.STEffectPages, ready = !!FX?.ready;
    if (catalogueCache.plugins === plugins && catalogueCache.ready === ready && catalogueCache.length === plugins.length) return catalogueCache.value;
    let builtins = [];
    if (FX?.categories) builtins = FX.categories(plugins).flatMap(group => group.effects.map(item => ({ id: item.id, name: item.name, category: group.name })));
    if (!builtins.length) builtins = plugins.filter(item => isBuiltin(item.id)).map(item => ({ id: item.id, name: item.name || item.id.slice(5), category: item.category || '' }));
    builtins = builtins.map(item => ({ ...item, builtin: true, vendor: 'Built-in', format: '' }));
    const best = new Map();
    for (const plugin of plugins) {
      if (!plugin || (plugin.type || plugin.kind) !== 'effect' || isBuiltin(plugin.id)) continue;
      const key = pluginKey(plugin), current = best.get(key), format = String(plugin.format || '').toUpperCase();
      if (!current || (FORMAT_RANK[format] ?? 9) < (FORMAT_RANK[current.format] ?? 9)) {
        best.set(key, { id: plugin.id, name: plugin.name || plugin.id, bundlePath: plugin.bundlePath || '', vendor: plugin.manufacturer || 'Other', format, builtin: false });
      }
    }
    const others = [...best.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const vendors = [...new Set(others.map(item => item.vendor))].sort((a, b) => a.localeCompare(b));
    const value = [{ key: 'builtin', name: 'Built-in', items: builtins },
      ...vendors.map(vendor => ({ key: `vendor:${vendor}`, name: vendor, items: others.filter(item => item.vendor === vendor) })),
      { key: 'all', name: 'All', items: [...builtins, ...others] }];
    catalogueCache = { plugins, ready, length: plugins.length, value };
    return value;
  }
  const itemRight = (category, item) => category.key === 'builtin' ? item.category || '' : category.key === 'all' ? item.vendor : item.format;
  /** Open the picker for `owner` (add into the next free slot, or replace `replace` = an effect module). */
  function openPicker(ctx, chain, levelKey, replace = null) {
    if (!chain.owner && !replace) return;
    const owner = replace ? replace.owner : chain.owner;
    if (!replace && freeSlot(P(), owner) < 0) { toast('This chain has no free insert slot', 'error'); return; }
    const before = ctx.state.pickerCategory || {};
    ctx.state.picker = { owner, levelKey, target: replace ? replace.name : chain.target || chain.name, cat: Number(before.cat) || 0, sel: { ...(before.sel || {}) },
      replace: replace ? { slot: replace.plugin.slot ?? 0, instanceID: replace.plugin.instanceID, name: replace.name } : null, busy: null, loading: false };
    readCatalogue(ctx.state.picker);
    pages.invalidate();
  }
  /** The host's plug-in list when the app has none yet (as the Sample Loader reads it); the built-in metadata too. */
  function readCatalogue(picker) {
    const app = S();
    try { window.STEffectPages?.load?.(app.request?.bind(app)); } catch { /* the plug-in list still lists them */ }
    if ((st().plugins || []).length) return;
    picker.loading = true;
    Promise.resolve().then(() => app.request('plugins.list', {})).then(result => {
      const list = Array.isArray(result) ? result : result?.plugins;
      if (Array.isArray(list) && !(st().plugins || []).length) st().plugins = list;
    }).catch(error => toast(`Plug-ins could not be read: ${error?.message || error}`, 'error')).finally(() => { picker.loading = false; PT.soon(); });
  }
  function closePicker(ctx) {
    const picker = ctx.state.picker;
    if (picker) ctx.state.pickerCategory = { cat: picker.cat, sel: picker.sel };
    delete ctx.state.picker;
    pages.invalidate();
  }
  /* Replace = remove the module (STInserts.remove) and add the new effect into the same slot (STInserts.add), as one
     undo step. If the new effect does not load, the removal stays as a step of its own (Undo restores the module) and
     the picker goes on as an add into that slot. */
  async function replaceEffect(api, picker, item) {
    const { slot, name } = picker.replace, owner = picker.owner, undo = st().undo;
    const top = undo.at(-1);
    const removed = await api.remove(owner, slot);
    if (!removed) throw new Error(`${name} could not be removed`);
    const removal = undo.at(-1) !== top ? undo.at(-1) : null;
    picker.replace = null; picker.slot = slot;
    let added;
    try { added = await api.add(owner, item.id, { bundlePath: item.bundlePath || '', slot }); } catch (error) { added = error; }
    if (!added || added instanceof Error) {
      if (removal) removal.label = PT.label(`remove ${name}`);
      throw new Error(`${item.name} did not load${added instanceof Error ? `: ${added.message}` : ''}. ${name} was removed; Undo restores it.`);
    }
    const addition = undo.at(-1);
    if (removal && addition !== removal && undo.at(-2) === removal) undo.pop();
    return added;
  }
  async function pick(ctx, picker, item) {
    const api = window.STInserts;
    if (!item || picker.busy) return;
    if (!api?.add) { toast('The insert chain is not available', 'error'); return; }
    if (api.busy) { toast('Wait for the current plug-in change to finish', 'error'); return; }
    picker.busy = item.name;
    progress(`Loading ${item.name}...`, 0);
    PT.soon();
    try {
      const replacing = !!picker.replace, from = picker.replace?.name;
      const added = replacing
        ? await labelled(`replace ${from} with ${item.name}`, () => replaceEffect(api, picker, item))
        : await labelled(`add ${item.name}`, () => api.add(picker.owner, item.id, { bundlePath: item.bundlePath || '', ...(Number.isInteger(picker.slot) ? { slot: picker.slot } : {}) }));
      if (!added) {
        // labelled() toasted the error already; a refusal without one (the channel changed) gets a toast here.
        if (added === null || added === undefined) toast(`${item.name} was not added`, 'error');
        return;
      }
      if (ctx.state.picker === picker) closePicker(ctx);
      if (added.instanceID) follow(ctx, picker.levelKey, `fx:${added.instanceID}`, 0);
      toast(replacing ? `${from} replaced by ${item.name}` : `${item.name} added`, 'info', 1500);
    } catch (error) { fail(error); } finally { picker.busy = null; pages.invalidate(); }
  }
  function pickerPage(ctx, base, picker) {
    const cats = catalogue(), cat = clamp(Math.floor(Number(picker.cat) || 0), 0, cats.length - 1), category = cats[cat];
    picker.cat = cat;
    const items = category.items, at = clamp(Math.floor(Number(picker.sel[category.key]) || 0), 0, Math.max(0, items.length - 1));
    picker.sel[category.key] = at;
    const item = items[at] || null, verb = picker.replace ? 'Replace' : 'Add';
    const text = picker.busy ? `Loading ${picker.busy}...` : items.length ? ''
      : picker.loading ? 'Reading plug-ins...' : category.key === 'builtin' ? 'No built-in effects listed yet.' : 'No effects in this category.';
    const add = () => pick(ctx, picker, item);
    return { ...base, id: `plugin:picker:${picker.owner}:${picker.replace ? picker.replace.instanceID : Number.isInteger(picker.slot) ? `slot${picker.slot}` : 'add'}`,
      title: picker.replace ? `Replace ${picker.replace.name}` : 'Add effect', text,
      again: () => closePicker(ctx),
      lists: [
        { list: 0, slotStart: 0, slotSpan: 2, flags: LF.OVER_SLOTS, title: 'Category', total: cats.length, selected: cat,
          items: (start, count) => cats.slice(start, start + count).map(entry => ({ text: entry.name, right: String(entry.items.length), flags: entry.items.length ? IF.FOLDER : IF.FOLDER | IF.DIM })),
          select: index => { if (index !== picker.cat) { picker.cat = index; PT.soon(); } } },
        { list: 1, slotStart: 2, slotSpan: 4, flags: LF.OVER_SLOTS | LF.ACTIVE, title: category.name, total: items.length, selected: at,
          items: (start, count) => items.slice(start, start + count).map(entry => ({ text: entry.name, right: itemRight(category, entry) })),
          select: index => { if (index !== picker.sel[category.key]) { picker.sel[category.key] = index; PT.soon(); } } }
      ],
      slots: [null, null, null, null, null, null, pages.action('Cancel', () => closePicker(ctx)),
        pages.action(verb, add, { inactive: !item || !!picker.busy, accent: true })],
      key: (key, state) => {
        if (state !== KS.PRESS) return;
        if (key === KEY.INSERT) return add();
      } };
  }

  // ---- The Actions page of a plug-in / effect module -----------------------------------------------------------------
  function actionSlots(ctx, chain, module, levelKey) {
    if (module.kind === 'plugin') return [pages.action('Editor', () => editor(module)), pages.action('Load', () => send('SCREEN_SET', { screen: SC.SAMPLE_LOADER })), null, null, null];
    const { before, after } = neighbours(ctx.p, module), down = !!ctx.state.shift;
    return [
      pages.action('Editor', () => editor(module)),
      { ...pages.action('Bypass', () => toggleBypass(module)), bottom: module.bypass ? 'On' : 'Off' },
      pages.action('Replace', () => openPicker(ctx, chain, levelKey, module)),
      // Move: up in the chain; with Shift held (relabelled, as the Track Mixer's Mute / Solo), down.
      { ...pages.action('Move', mods => moveEffect(ctx, levelKey, module, down || (mods & SHIFT) ? 1 : -1)), bottom: down ? 'Down' : 'Up', inactive: down ? !after : !before },
      pages.action('Remove', () => removeEffect(module))
    ];
  }

  // ---- Automation record (Rec) -------------------------------------------------------------------------------------
  /* Rec on this screen switches automation record (docs/polyend/PAGES.md "Automation record"). It is the app's own
     live recorder (ui/automation-record.js, STAutomationRecord) in Latch: Rec on remembers the app's write mode and sets
     Latch (temporarily: the app's last write mode and stored choice stay); while the transport plays, a parameter moved
     here goes through STAutomationRecord.value() into its lane at the playhead (not into its base value) and, once
     moved, keeps writing its last value until the pass ends. Stopped: armed, "press Play"; a turn then edits the base
     value as usual (the recorder's Latch does the same). Stop commits the pass (the recorder's own pass model: one undo
     step) and record stays armed for the next Play. Rec again commits the pass (STAutomationRecord.finishPass: one undo
     step "Record automation · <parameter | n parameters>") and puts the app's previous mode back. Leaving the screen,
     another cursor track, another project (a load or an undo), the link ending: the same, at once. The mode changed on
     the Mac meanwhile: record here simply ends (the Mac's choice stays). A parameter without a lane (or one the app
     cannot record: an instrument's own effects, a parameter not armed while the app has arms) says so and is not
     changed while recording. Record off: nothing here is involved; turns are exactly the base-value edits they were. */
  const AR = () => window.STAutomationRecord;
  const REC_END_MS = 700;   // a parameter's gesture ends this long after its last turn (as the app's other controller knobs)
  const autoRec = { on: false, mode: null, track: -1, project: null, values: new Map(), written: new Set(), warned: new Set(), timers: new Map() };
  const transportPlaying = () => !!(st().playing && st().status?.playing);
  const refKey = ref => `${ref.owner}|${ref.target}`;
  function clearRecTimers() {
    for (const { timer, ref } of autoRec.timers.values()) { clearTimeout(timer); try { AR()?.end?.(ref); } catch { /* recorder gone */ } }
    autoRec.timers.clear();
  }
  function resetAutoRec() {
    clearRecTimers();
    Object.assign(autoRec, { on: false, mode: null, track: -1, project: null });
    autoRec.values.clear(); autoRec.written.clear(); autoRec.warned.clear();
    pages.invalidate();
  }
  function startAutoRec() {
    const ar = AR();
    if (!ar?.setMode || !ar.value) { toast('Automation recording is not available', 'error'); return false; }
    resetAutoRec();
    Object.assign(autoRec, { on: true, mode: ar.mode, track: st().track, project: P() });
    if (ar.mode !== 'latch') ar.setMode('latch', true, { remember: false });
    toast(transportPlaying() ? 'Automation record: move a parameter' : 'Automation record armed: press Play', 'info', 2000);
    return true;
  }
  /** End record here: commit the pass (unless the project it belongs to is gone) and put the app's mode back.
      user: Rec pressed (a refused commit keeps record on); otherwise forced (leaving): the mode goes back anyway and
      the recorder keeps the pending take (the app shows "Automation take pending"). */
  function stopAutoRec(user = false) {
    if (!autoRec.on) return true;
    const ar = AR();
    clearRecTimers();
    if (ar?.isRecording && P() === autoRec.project) {
      const ok = ar.finishPass();
      if (ok === false && user) { toast('The automation take could not be committed yet; Rec again to retry', 'error'); return false; }
    }
    if (ar && ar.mode === 'latch' && autoRec.mode && autoRec.mode !== 'latch') ar.setMode(autoRec.mode, true, { remember: false });
    resetAutoRec();
    if (user) toast('Automation record off', 'info', 1500);
    return true;
  }
  /** Ends record when its conditions went away (tick, screen, track, project, mode changed on the Mac). */
  function syncAutoRec() {
    if (!autoRec.on) return;
    const ar = AR();
    if (!ar || ar.mode !== 'latch') { resetAutoRec(); toast('Automation record ended: the write mode changed on the Mac', 'info', 2000); return; }
    if (!PT.session.connected || PT.device.screen !== SC.PLUGIN || P() !== autoRec.project || st().track !== autoRec.track) { stopAutoRec(false); return; }
    // A pass that ended (Stop) took its values with it: the slots show the project again.
    if (!ar.isRecording && autoRec.values.size) { autoRec.values.clear(); autoRec.written.clear(); clearRecTimers(); pages.invalidate(); }
  }
  PT.hook('tick', syncAutoRec);
  PT.hook('screen', syncAutoRec);
  PT.hook('end', () => stopAutoRec(false));
  PT.hook('loaded', () => stopAutoRec(false));
  /** The lane value under the playhead in the playing pattern (null: no lane there). */
  function laneNow(ref) {
    const status = st().status || {}, p = P(), pattern = PT.patternById?.(status.pattern);
    const lane = pattern?.automation?.find(item => item.target === ref.target
      && String(item.owner ?? (Number.isInteger(Number(item.track)) ? `track:${p.tracks[Number(item.track)]?.routingID ?? item.track}` : '')) === ref.owner);
    const points = (lane?.points || []).filter(point => Number.isFinite(Number(point.row)) && Number.isFinite(Number(point.value)))
      .map(point => ({ row: Number(point.row), value: Number(point.value) })).sort((a, b) => a.row - b.row);
    if (!points.length) return null;
    const row = Number.isFinite(status.position) ? status.position : Number(status.row) || 0;
    if (row <= points[0].row) return points[0].value;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      if (row < b.row) return lane.interpolation === 'step' || b.row === a.row ? a.value : a.value + (b.value - a.value) * (row - a.row) / (b.row - a.row);
    }
    return points.at(-1).value;
  }
  /** Why this slot's parameter does not record here ('' = it does). */
  function whyNotRecorded(slot) {
    const ar = AR(), spec = slot.auto;
    if (!spec) return 'no automation lane';
    if (String(spec.owner).startsWith('instrument:')) return 'instrument effects have no live lane';
    const ref = ar?.makeRef?.(spec.owner, spec.target, spec.name);
    if (!ref) return 'no automation lane';
    const why = ar.whyNot?.(ref);
    if (why) return why.replace(/\.$/, '');
    if (ar.armed?.length && !ar.isArmed?.(ref) && !ar.isArmed?.(ref, true)) return 'not armed for automation in the app';
    return '';
  }
  /** A turn while record is on and the transport plays: into the lane (true = handled; false = the usual edit). */
  function recordTurn(slot, delta, mods) {
    const ar = AR();
    if (!autoRec.on || !ar || !transportPlaying()) return false;
    const why = whyNotRecorded(slot), label = String(slot.top || 'This parameter');
    if (why) {
      const key = slot.auto ? `${slot.auto.owner}|${slot.auto.target}` : `label:${label}`;
      if (!autoRec.warned.has(key)) { autoRec.warned.add(key); toast(`${label}: ${why} - not recorded`, 'error', 2500); }
      return true;
    }
    const spec = slot.auto, ref = ar.makeRef(spec.owner, spec.target, spec.name), key = refKey(ref);
    let current = autoRec.values.get(key);
    if (!Number.isFinite(current)) { const lane = laneNow(ref); current = Number.isFinite(lane) ? lane : Number(spec.base()); }
    const next = spec.next(current, delta, mods);
    if (!Number.isFinite(next)) return true;
    if (!ar.wouldRecord(ref) && !ar.claimed(ref)) { if (!autoRec.warned.has(key)) { autoRec.warned.add(key); toast(`${label} is not recording`, 'error', 2000); } return true; }
    ar.value(ref, next, 'polyend');
    autoRec.values.set(key, next); autoRec.written.add(key);
    const old = autoRec.timers.get(key); if (old) clearTimeout(old.timer);
    autoRec.timers.set(key, { ref, timer: setTimeout(() => { autoRec.timers.delete(key); try { ar.end(ref); } catch { /* recorder gone */ } }, REC_END_MS) });
    PT.soon();
    return true;
  }
  /** A parameter slot while record is on: turns record (after the lock wrapper: FX1 / FX2 + turn still locks), the
      slot shows the recorded value, "*" before the name of one written in this pass, and the selected one (the
      device's focus) "REC <name>" in the accent colour, or why it does not record. */
  function recordSlot(ctx, slot, index) {
    if (!slot || !('auto' in slot)) return slot;
    const out = { ...slot }, ar = AR(), LOCK = locks().LOCK_MODS;
    if (typeof slot.turn === 'function') {
      const base = slot.turn;
      out.turn = (delta, mods, gesture) => ((mods & LOCK) || !recordTurn(slot, delta, mods) ? base(delta, mods, gesture) : undefined);
    } else if (slot.param) {
      const turned = slot.turned;
      out.turned = (delta, mods, gesture) => {
        turned?.(delta, mods, gesture);
        if (mods & LOCK) return;
        if (recordTurn(slot, delta, mods)) out.param.readOnly = true; // the framework skips its base-value edit
      };
    }
    if (locks().heldColumn(ctx) >= 0) return out;   // the lock view shows the step's locks
    const ref = slot.auto && ar?.makeRef?.(slot.auto.owner, slot.auto.target, slot.auto.name), key = ref ? refKey(ref) : null;
    const value = key ? autoRec.values.get(key) : undefined;
    if (Number.isFinite(value)) Object.assign(out, slot.auto.show(value));
    const name = String(slot.top || '');
    if (key && autoRec.written.has(key)) out.top = `*${name}`;
    if (ctx.focus?.slot === index) {
      const why = whyNotRecorded(slot);
      if (why) out.bottom = 'No auto';
      else { out.top = `REC ${out.top}`; out.accent = true; }
    }
    return out;
  }
  function toggleAutoRec() {
    if (autoRec.on) stopAutoRec(true); else startAutoRec();
    pages.invalidate();
  }

  // ---- The page ----------------------------------------------------------------------------------------------
  pages.define(SC.PLUGIN, ctx => {
    const p = ctx.p, level = levelOf(ctx), chain = chainOf(p, level), sel = (ctx.state.sel ||= {}), pageOf = (ctx.state.paramPage ||= {});
    const levelKey = `${level}:${chain.owner}`;
    const followed = ctx.state.follow;
    if (followed && followed.levelKey === levelKey) {
      const at = chain.modules.findIndex(item => item.key === followed.key);
      if (at >= 0) { sel[levelKey] = at; if (followed.page !== null) pageOf[followed.key] = followed.page; delete ctx.state.follow; }
    }
    const index = clamp(Math.floor(Number(sel[levelKey]) || 0), 0, Math.max(0, chain.modules.length - 1));
    sel[levelKey] = index;
    const module = chain.modules[index];
    const right = level === 'master' ? 'Master' : `${level === 'group' ? 'Group' : 'Track'}: ${chain.name}`;
    const again = () => { ctx.state.level = nextLevel(p, level); };
    const base = { layout: LAYOUT.BROWSER, rightTitle: right, again };
    if (ctx.state.picker) return pickerPage(ctx, base, ctx.state.picker);
    if (!module) return { ...base, id: `plugin:${level}:none`, title: 'Plug-ins', text: 'No track' };
    const { slots: all, text } = moduleSlots(ctx, chain, module, level);
    const actions = module.kind === 'effect' || module.kind === 'plugin';
    const paramPages = Math.max(1, Math.ceil(all.length / PER_PAGE)), count = paramPages + (actions ? 1 : 0);
    const page = clamp(Math.floor(Number(pageOf[module.key]) || 0), 0, count - 1);
    pageOf[module.key] = page;
    const onActions = actions && page === paramPages;
    const shown = onActions ? actionSlots(ctx, chain, module, levelKey) : all.slice(page * PER_PAGE, (page + 1) * PER_PAGE);
    if (module.kind === 'add') shown.unshift(pages.action('Add', () => openPicker(ctx, chain, levelKey), { inactive: freeSlot(p, chain.owner) < 0 }));
    while (shown.length < PER_PAGE) shown.push(null);
    const last = count > 1 ? pages.pager(count, () => page, next => { pageOf[module.key] = next; }) : null;
    const items = (start, n) => chain.modules.slice(start, start + n).map(item => ({ text: item.name, right: item.kind === 'add' ? '' : item.label + (item.bypass ? ' off' : ''), flags: item.bypass ? IF.DIM : 0 }));
    const L = locks();
    const locked = [null, null, ...shown.map(slot => (slot?.lockTarget ? L.lockSlot(ctx, slot, slot.lockTarget) : slot)), last];
    const slots = autoRec.on ? locked.map((slot, i) => recordSlot(ctx, slot, i)) : locked;
    const name = onActions ? `${module.name}: Actions` : module.kind === 'add' ? 'Add effect' : `${module.name}${paramPages > 1 ? ` ${page + 1}/${paramPages}` : ''}`;
    // Automation record: "REC <title>" while the transport plays, "REC armed: press Play" while it is stopped.
    const title = !autoRec.on ? name : transportPlaying() ? `REC ${name}` : 'REC armed: press Play';
    // One page id per level and chain, not per module: the user scrolls the chain with the jog, and a new id per module
    // would reset the device's list (position, window, local selection) on every step and lose detents. The device
    // keeps its focus on the list; the parameter slots follow by PAGE (same id) / SLOT_UPDATE.
    return { ...base, id: `plugin:${level}:${chain.owner}`, pageIndex: page, pageCount: count, focusSlot: 0,
      title: shown.some(slot => slot?.lockTarget) ? L.lockTitle(ctx, title) : title,
      lists: [{ list: 0, slotStart: 0, slotSpan: 2, flags: 0, title: level === 'master' ? 'Master chain' : level === 'group' ? 'Group chain' : 'Track chain',
        label: module.label + (module.bypass ? ' (off)' : ''), total: chain.modules.length, selected: index, items,
        select: i => { if (i !== sel[levelKey]) { sel[levelKey] = i; pages.invalidate(); } } }],
      slots,
      text: onActions ? '' : text || '',
      key: (key, state, mods) => {
        if (L.lockKey(ctx, key, state)) return;
        if (key === KEY.SHIFT) { if (state === KS.PRESS) ctx.state.shift = true; else if (state === KS.RELEASE) delete ctx.state.shift; PT.soon(); return; }
        if (state !== KS.PRESS) return;
        if (key === KEY.INSERT) return mods & SHIFT ? requestLoader(p, chain) : openPicker(ctx, chain, levelKey);
        if (key === KEY.DELETE) return removeEffect(module);
        if (key === KEY.COPY && !(mods & SHIFT)) return toggleBypass(module);
        // Rec: automation record on / off (above); Shift + Rec: the module's editor window on the Mac.
        if (key === KEY.REC) return mods & SHIFT ? editor(module) : toggleAutoRec();
      } };
  }, { keep: ['page', 'level'] });

  Object.assign(pages, { plugin: { chainOf, PER_PAGE, catalogue, requestLoader, autoRec: { get on() { return autoRec.on; }, get previousMode() { return autoRec.mode; }, get written() { return [...autoRec.written]; }, toggle: toggleAutoRec } } });
})();
