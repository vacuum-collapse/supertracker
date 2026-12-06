/* Polyend Tracker controller: the Master screen (Master key; docs/polyend/PAGES.md section
   "The Master screen") on the page framework (ui/polyend-pages.js). The Master key cycles, as stock:

   - "Master 1/3" (BARS): master volume, Reverb and Delay sub-pages (the app's send effects, send-effects.js), the
     master inserts (opens the Plug-ins screen at the Master level), metronome, metronome volume, tempo and swing.
     "Master Reverb" / "Master Delay" end with Back.
   - "Track Mixer 2/3" (MIXER): 8 strips of the current bank of tracks: dB on top, Mute / Unmute (Shift: Solo /
     Unsolo) under it, the names in the name row (PAGE_TEXT text2), meters from SLOT_METERS. Tap = mute, Shift + tap
     = solo, hold + jog = volume, Left / Right (KEYS_RAW) = the focused strip, across banks (Shift: a bank), Rec =
     rename mode (tap a strip: keyboard).
   - "Global Mixer 3/3" (MIXER): the delay and reverb returns, the group and return buses, and the master L / R when
     there is room, in banks of 8, with the same behaviour.

   Fields and ranges are the app's (agent-api.js TRACK_VALUES / SONG_VALUES / editChannel, send-effects.js RETURNS). */
(() => {
  'use strict';
  const PT = window.STPolyendParts;
  const { enums, S, st, clamp, send, edit, textInput, toast } = PT;
  const pages = PT.pages;
  const SC = enums.Screen, LAYOUT = enums.Layout, PF = enums.PageFlags, KIND = enums.SlotKind, KS = enums.KeyState, KEY = enums.Key;
  const SHIFT = enums.Mods.SHIFT;
  const BANK = 8;
  const TITLES = ['Master', 'Track Mixer', 'Global Mixer'];

  // ---- Formats -----------------------------------------------------------------------------------------------
  const db = v => { if (!(v > 0.00001)) return '-inf dB'; const r = Math.round(20 * Math.log10(v) * 100) / 100; return `${(Object.is(r, -0) ? 0 : r).toFixed(2)} dB`; };
  const pct = v => String(Math.round(v * 100));
  const ms = v => `${Math.round(v * 1000)} ms`;
  const Sends = () => window.STSends;
  const OFF_ON = [[false, 'Off'], [true, 'On']];

  // ---- Master 1/3 --------------------------------------------------------------------------------------------
  const masterVolume = pages.param({ key: 'masterVolume', label: 'Volume', min: 0, max: 1.5, step: .01, format: db, default: 1, undo: 'master volume',
    read: p => Number(p.masterVolume ?? 1), write: (p, v) => { p.masterVolume = v; } });
  const metronome = pages.param({ key: 'metronome', label: 'Metronome', options: OFF_ON, default: false, undo: 'metronome',
    read: p => !!p.metronome, write: (p, v) => { p.metronome = v; } });
  const metronomeVolume = pages.param({ key: 'metronomeVolume', label: 'Metro vol', min: 0, max: 1, step: .01, format: pct, default: .4, undo: 'metronome volume',
    read: p => Number(p.metronomeVolume ?? .4), write: (p, v) => { p.metronomeVolume = v; } });
  const tempo = pages.param({ key: 'bpm', label: 'Tempo', min: 20, max: 400, step: 1, format: v => `${v.toFixed(1)} BPM`, default: 120, undo: 'tempo',
    read: p => Number(p.bpm) || 120, write: (p, v) => { p.bpm = v; } });
  const swing = pages.param({ key: 'swing', label: 'Swing', min: 0, max: .75, step: .01, format: pct, default: 0, undo: 'swing',
    read: p => Number(p.swing || 0), write: (p, v) => { p.swing = v; } });

  /** The Plug-ins screen at the Master level (its state says which level; PLUGIN reads it). */
  function openMasterInserts() {
    pages.stateOf(SC.PLUGIN).level = 'master';
    send('SCREEN_SET', { screen: SC.PLUGIN });
  }
  function masterPage(ctx) {
    const sub = (to) => () => { ctx.state.sub = to; pages.invalidate(); };
    return { id: 'master:main', layout: LAYOUT.BARS, pageIndex: 0, pageCount: 3, title: 'Master 1/3', rightTitle: ctx.p.name || '',
      slots: [pages.bar(masterVolume), pages.action('Reverb', sub('reverb')), pages.action('Delay', sub('delay')), pages.action('Inserts', openMasterInserts),
        pages.options(metronome), pages.bar(metronomeVolume), pages.value(tempo), pages.bar(swing)] };
  }

  // ---- Master Reverb / Delay (send-effects.js RETURNS: the same fields, ranges and writes as the app's dialog) --
  const spec = (group, key) => Sends()?.RETURNS?.[group]?.find(item => item.key === key);
  function returnParam(group, key, label, extra = {}) {
    const s = spec(group, key);
    return pages.param({ key: `${group}:${key}`, label, min: s.min, max: s.max, step: s.step, format: pct, default: s.defaultValue ?? defaultOf(group, key),
      undo: `${group} ${label.toLowerCase()}`, read: p => Number(s.get(p)), write: (p, v) => s.set(p, v), ...extra });
  }
  const DEFAULTS = { delay: { time: .375, feedback: .35, mix: .3, tone: 1 }, reverb: { size: .7, damping: .4, mix: .25, predelay: 0 } };
  const defaultOf = (group, key) => DEFAULTS[group]?.[key];
  const isPlate = p => p.reverb?.type === 'plate';
  const isSynced = p => !!p.delay?.sync;
  function reverbPage(ctx) {
    const p = ctx.p;
    const type = pages.param({ key: 'reverb:type', label: 'Type', options: [['room', 'Room'], ['plate', 'Plate']], default: 'room', undo: 'reverb type',
      read: q => isPlate(q) ? 'plate' : 'room', write: (q, v) => { q.reverb = { ...DEFAULTS.reverb, ...(q.reverb || {}), type: v }; } });
    return { id: 'master:reverb', layout: LAYOUT.BARS, title: 'Master Reverb', rightTitle: p.name || '',
      slots: [pages.bar(returnParam('reverb', 'size', 'Size')), pages.bar(returnParam('reverb', 'damping', 'Damping')),
        pages.bar(returnParam('reverb', 'predelay', 'Predelay', { format: ms })),
        pages.bar(returnParam('reverb', 'diffusion', 'Diffusion'), { inactive: !isPlate(p) }),
        pages.options(type), pages.bar(returnParam('reverb', 'mix', 'Mix')), null,
        pages.back(() => { ctx.state.sub = null; })] };
  }
  /* Stock delay time steps: 1 ms below 100 ms, 10 ms below 500 ms, else 30 ms (Shift: always 1 ms). */
  const timeStep = (seconds, delta, mods) => {
    let msValue = Math.round(seconds * 1000);
    const dir = Math.sign(delta);
    for (let n = 0; n < Math.abs(delta); n++) msValue += dir * ((mods & SHIFT) ? 1 : (dir > 0 ? msValue : msValue - 1) < 100 ? 1 : (dir > 0 ? msValue : msValue - 1) < 500 ? 10 : 30);
    return msValue / 1000;
  };
  function delayPage(ctx) {
    const p = ctx.p, model = Sends(), synced = isSynced(p);
    const pingPong = pages.param({ key: 'delay:pingPong', label: 'PingPong', options: OFF_ON, default: false, undo: 'delay ping-pong',
      read: q => q.delay?.pingPong === true, write: (q, v) => { q.delay = { ...DEFAULTS.delay, ...(q.delay || {}), pingPong: v }; } });
    const sync = pages.param({ key: 'delay:sync', label: 'Sync', options: OFF_ON, default: false, undo: 'delay sync', read: isSynced,
      write: (q, v) => { if (v === isSynced(q)) return; if (v) model.setDivision(q, model.nearestDivision(q)); else model.setFreeTime(q, model.delaySeconds(q)); } });
    const rate = pages.param({ key: 'delay:rate', label: 'Rate', options: model.DIVISIONS.map(([name]) => [name, name]), default: '1/8.', undo: 'delay rate',
      read: q => q.delay?.sync || model.nearestDivision(q), write: (q, v) => model.setDivision(q, v) });
    const time = pages.param({ key: 'delay:time', label: 'Time', min: .001, max: 3.99, format: ms, default: .375, undo: 'delay time',
      read: q => model.delaySeconds(q), write: (q, v) => model.setFreeTime(q, v), stepper: timeStep });
    const tone = returnParam('delay', 'tone', 'Filter', { format: v => model.toneHz(v) });
    return { id: 'master:delay', layout: LAYOUT.BARS, title: 'Master Delay', rightTitle: p.name || '',
      slots: [pages.options(pingPong), pages.options(sync), pages.options(rate, { inactive: !synced }), pages.bar(time, { inactive: synced }),
        pages.bar(returnParam('delay', 'feedback', 'Feedback')), pages.bar(tone), pages.bar(returnParam('delay', 'mix', 'Mix')),
        pages.back(() => { ctx.state.sub = null; })] };
  }

  // ---- Mixer strips ------------------------------------------------------------------------------------------
  /* A strip: { key, name, param, meter, mute(p) / solo(p) / setMute / setSolo (absent: no mute), rename(name) }. */
  function trackStrip(p, t) {
    const track = p.tracks[t];
    return { key: `track:${track.routingID ?? t}`, name: track.name || `Track ${t + 1}`, meter: t,
      param: pages.param({ key: `track:${t}:volume`, label: 'Volume', min: 0, max: 1.5, step: .01, format: db, default: .8, undo: 'track volume',
        read: q => Number(q.tracks[t]?.volume ?? .8), write: (q, v) => { if (q.tracks[t]) q.tracks[t].volume = v; } }),
      muted: !!track.mute, soloed: !!track.solo,
      toggle: what => { const next = !p.tracks[t][what]; return edit(`${next ? '' : 'un'}${what} track`, q => { if (q.tracks[t]) q.tracks[t][what] = next; }); },
      rename: name => edit('rename track', q => { if (q.tracks[t]) q.tracks[t].name = name; }) };
  }
  function busStrip(p, index) {
    const bus = p.routing.buses[index], id = bus.id;
    const find = q => q.routing.buses.find(item => item.id === id);
    return { key: `bus:${id}`, name: bus.name || 'Bus', meter: null,
      param: pages.param({ key: `bus:${id}:volume`, label: 'Volume', min: 0, max: 2, step: .01, format: db, default: 1, undo: 'bus volume',
        read: q => Number(find(q)?.volume ?? 1), write: (q, v) => { const b = find(q); if (b) b.volume = v; } }),
      muted: !!bus.mute, soloed: !!bus.solo,
      toggle: what => { const next = !bus[what]; return edit(`${next ? '' : 'un'}${what} bus`, q => { const b = find(q); if (b) b[what] = next; }); },
      rename: name => edit('rename bus', q => {
        const group = q.groups.find(item => item.busID === id);
        if (group && window.STGroups?.rename) window.STGroups.rename(q, group.id, name); else { const b = find(q); if (b) b.name = name; }
      }) };
  }
  function returnStrip(group, name) {
    return { key: `return:${group}`, name, meter: null, param: pages.param({ key: `${group}:mix`, label: 'Volume', min: 0, max: 1, step: .01, format: db,
      default: DEFAULTS[group].mix, undo: `${group} return level`, read: q => Number(q[group]?.mix ?? DEFAULTS[group].mix),
      write: (q, v) => { q[group] = { ...DEFAULTS[group], ...(q[group] || {}), mix: v }; } }) };
  }
  const masterStrip = (side) => ({ key: `master:${side}`, name: side === 'masterLeft' ? 'Master L' : 'Master R', meter: side, param: masterVolume });

  /** Shift as the device last reported it (KEY SHIFT, or the mods of the last KEY / SLOT_PRESS). */
  const shiftHeld = ctx => !!ctx.state.shift;
  /* The focused strip (opts.stripKey, 0..7 in the bank) is part of the page id and the page's focusSlot: the only way
     the host moves the device's frame is a new page id (PROTOCOL.md section 7). A strip's button focuses it on the
     device at once; the host follows on the release, so the id stays the same while the button is held (the release
     and the hold + jog turns carry the id the device pressed on, and the framework drops messages for another id). */
  function stripSlot(ctx, opts, strip, index) {
    const value = pages.readParam(strip.param), held = (ctx.state.held ||= {});
    const label = !strip.toggle ? '' : ctx.state.rename && strip.rename ? 'Edit'
      : shiftHeld(ctx) ? (strip.soloed ? 'Unsolo' : 'Solo') : (strip.muted ? 'Unmute' : 'Mute');
    return pages.meter(strip.param, { top: pages.format(strip.param, value), bottom: label, meter: strip.meter,
      press: (state, mods) => { ctx.state.shift = !!(mods & SHIFT); if (state === KS.PRESS) held[index] = { key: strip.key, turned: false }; },
      turned: () => { if (held[index]) held[index].turned = true; },
      release: mods => {
        const hold = held[index]; delete held[index];
        if (!hold || hold.key !== strip.key) return;
        if (ctx.state[opts.stripKey] !== index) { ctx.state[opts.stripKey] = index; pages.invalidate(); }
        followFrame(ctx, opts);
        if (hold.turned) return;
        if (ctx.state.rename) { if (strip.rename) return rename(strip); return; }
        if (!strip.toggle) return;
        return strip.toggle((mods & SHIFT) || shiftHeld(ctx) ? 'solo' : 'mute');
      } });
  }
  async function rename(strip) {
    const result = await textInput({ title: 'Rename', initial: strip.name, maxLen: 20, buttons: [[6, 'Cancel'], [7, 'Save']] });
    const name = String(result?.text || '').trim();
    if (result?.slot !== 7 || !name || name === strip.name) return false;
    return strip.rename(name);
  }
  /* Left / Right (KEYS_RAW: the device sends them as KEY and does not move its frame; holding one repeats PRESS) move
     the focused strip by one over the whole list: past the bank's last strip to the next bank's first, before the
     first to the previous bank's last, clamped at both ends. Shift + Left / Right: a whole bank, the same strip (or
     the bank's last). A strip held at that moment is where the device's frame is, so the move starts there. */
  function moveStrip(ctx, opts, total, dir, bankJump) {
    const state = ctx.state, bank = state[opts.bankKey], strip = state[opts.stripKey];
    const heldAt = Object.keys(state.held || {}).map(Number).filter(i => i >= 0 && bank * BANK + i < total);
    const from = bank * BANK + (heldAt.length ? heldAt[0] : strip);
    let to = from;
    if (bankJump) {
      const banks = Math.max(1, Math.ceil(total / BANK)), next = clamp(bank + dir, 0, banks - 1);
      if (next !== bank) to = Math.min(next * BANK + (from - bank * BANK), total - 1);
    } else to = clamp(from + dir, 0, Math.max(0, total - 1));
    const nextBank = Math.floor(to / BANK), nextStrip = to - nextBank * BANK;
    if (nextBank === bank && nextStrip === strip) return;
    state[opts.bankKey] = nextBank; state[opts.stripKey] = nextStrip; state.held = {};
    pages.invalidate();
    followFrame(ctx, opts);
  }
  /* The Track Mixer's frame is the app's track selection: a strip the user moves the frame to (Left / Right, its
     button) becomes the cursor track as TRACK_OP SELECT makes it (ui/polyend-pattern.js selectTrack: the track and its
     instrument, no undo step), so the Plug-ins screen (the cursor track's chain) and the Pattern screen (CURSOR_SET,
     applied when Pattern shows again) follow. Opening the Track Mixer starts on the cursor track's bank and strip
     (trackMixer) without moving the cursor. The Global Mixer has no tracks: nothing follows there.
     A FOCUS from firmware 0.1.1 needs nothing of its own here: on this KEYS_RAW page the device moves its frame only
     with a strip's button, whose release moves the strip. */
  function followFrame(ctx, opts) {
    if (!opts.tracks) return;
    const index = ctx.state[opts.bankKey] * BANK + ctx.state[opts.stripKey];
    if (index !== st().track) PT.selectTrack(index);
  }
  function mixerKey(ctx, opts, total) {
    return (key, state, mods) => {
      if (key === KEY.SHIFT) { ctx.state.shift = state !== KS.RELEASE; pages.invalidate(); return; }
      ctx.state.shift = !!(mods & SHIFT);
      if (state !== KS.PRESS) return;
      if (key === KEY.LEFT || key === KEY.RIGHT) return moveStrip(ctx, opts, total, key === KEY.RIGHT ? 1 : -1, !!(mods & SHIFT));
      if (key === KEY.REC) { ctx.state.rename = !ctx.state.rename; pages.invalidate(); toast(ctx.state.rename ? 'Tap a strip to rename it' : 'Rename off', 'info', 1200); }
    };
  }
  /** The device's right label holds 30 characters (it cuts longer ones with ".."): the bank, then the focused strip's name. */
  const RIGHT_CHARS = 30;
  function mixerRightTitle(what, first, last, total, banks, name) {
    if (!total) return '';
    const bank = `${what} ${first}-${last}${banks > 1 ? ` of ${total}` : ''}`;
    const room = RIGHT_CHARS - bank.length - 2;
    if (!name || room < 3) return bank;
    return `${bank}: ${name.length > room ? `${name.slice(0, room - 2).trimEnd()}..` : name}`;
  }
  function mixerPage(ctx, opts) {
    const { id, index, strips, bankKey, stripKey, what } = opts;
    const banks = Math.max(1, Math.ceil(strips.length / BANK)), bank = clamp(Math.floor(Number(ctx.state[bankKey]) || 0), 0, banks - 1);
    ctx.state[bankKey] = bank;
    const shown = strips.slice(bank * BANK, bank * BANK + BANK);
    const strip = clamp(Math.floor(Number(ctx.state[stripKey]) || 0), 0, Math.max(0, shown.length - 1));
    ctx.state[stripKey] = strip;
    const first = bank * BANK + 1, last = bank * BANK + shown.length;
    const names = shown.map(item => item.name.replace(/\n/g, ' '));
    return { id: `${id}:${bank}:${strip}`, layout: LAYOUT.MIXER, flags: PF.KEYS_RAW, pageIndex: index, pageCount: 3, focusSlot: strip,
      title: `${TITLES[index]} ${index + 1}/3`, rightTitle: mixerRightTitle(what, first, last, strips.length, banks, names[strip]),
      slots: shown.map((item, i) => stripSlot(ctx, opts, item, i)),
      text: strips.length ? '' : `No ${what.toLowerCase()}`,
      text2: names.join('\n'),
      key: mixerKey(ctx, opts, strips.length) };
  }
  function trackMixer(ctx) {
    const p = ctx.p, state = ctx.state;
    // Opened (another screen or sub-page before; not every rebuild): the frame starts on the app's cursor track.
    if (!state.tracksOpen && p.tracks.length) {
      const t = clamp(Math.floor(Number(st().track) || 0), 0, p.tracks.length - 1);
      state.tracksOpen = true; state.bank = Math.floor(t / BANK); state.strip = t % BANK; state.held = {};
    }
    return mixerPage(ctx, { id: 'master:tracks', index: 1, strips: p.tracks.map((_, t) => trackStrip(p, t)), bankKey: 'bank', stripKey: 'strip', what: 'Tracks', tracks: true });
  }
  function globalMixer(ctx) {
    const p = ctx.p, strips = [returnStrip('delay', 'Delay'), returnStrip('reverb', 'Reverb'), ...p.routing.buses.map((_, i) => busStrip(p, i))];
    // The master L / R meters on the last bank when two strips are free there.
    if (strips.length % BANK === 0 || strips.length % BANK <= BANK - 2) strips.push(masterStrip('masterLeft'), masterStrip('masterRight'));
    return mixerPage(ctx, { id: 'master:global', index: 2, strips, bankKey: 'globalBank', stripKey: 'globalStrip', what: 'Mix' });
  }

  pages.define(SC.MASTER, ctx => {
    const page = ctx.page(3);
    let out;
    if (page === 0) out = ctx.state.sub === 'reverb' && Sends() ? reverbPage(ctx) : ctx.state.sub === 'delay' && Sends() ? delayPage(ctx) : masterPage(ctx);
    else out = page === 1 ? trackMixer(ctx) : globalMixer(ctx);
    // The Master key again: Master 1/3 (or its sub-page) -> Track Mixer -> Global Mixer -> back.
    out.again = () => { ctx.state.page = (page + 1) % 3; ctx.state.held = {}; ctx.state.rename = false; ctx.state.tracksOpen = false; };
    return out;
  }, { keep: ['page', 'sub', 'bank', 'globalBank'] });

  // Another screen, or a new session: the Track Mixer is opened again next time (trackMixer).
  PT.hook('screen', msg => { if (msg.screen !== SC.MASTER) pages.stateOf(SC.MASTER).tracksOpen = false; });
  PT.hook('session', () => { pages.stateOf(SC.MASTER).tracksOpen = false; });

  Object.assign(pages, { mixer: { db, BANK, timeStep, rightTitle: mixerRightTitle } });
})();
