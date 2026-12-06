/* Polyend Tracker controller: the Song screen (PROTOCOL.md section 6). SuperTracker's song
   is a flat list of pattern ids (project.sequence), like the stock playlist: the device shows one slot per entry and
   equal neighbours are a repeated block on the host. SONG publishes it; SONG_OP edits it by slot. The selected slot
   is the app's song position (state.sequence). */
(() => {
  'use strict';
  const PT = window.STPolyendParts;
  const { enums, S, st, P, A, clamp, clone, NONE16, edit, toast, on, resource } = PT;
  const model = () => window.STSongModel;

  resource('SONG', () => {
    const p = P(), loop = model()?.loopRange(p) || null;
    const selected = clamp(Math.floor(st().sequence) || 0, 0, Math.max(0, p.sequence.length - 1));
    return PT.chunks('SONG', p.sequence.map(id => clamp(id, 0, NONE16)), 2, 11, 'slots',
        { loopStart: loop ? loop.start : NONE16, loopEnd: loop ? loop.end : NONE16, selected });
  }, { order: 60 });

  /* Slot edits on the flat sequence. The section loop keeps covering the same music (indices shift with inserts and
     removals) and is then widened to whole blocks, as the arranger keeps it; nothing of it left clears it. */
  function splice(p, at, remove, ...ids) {
    const loop = model().loopRange(p), next = p.sequence.slice();
    next.splice(at, remove, ...ids);
    if (!next.length) throw new Error('The song needs at least one pattern.');
    if (next.length > 1024) throw new Error('The song supports up to 1024 sequence slots.');
    p.sequence = next;
    if (!loop) return;
    const map = index => index < at ? index : index < at + remove ? null : index - remove + ids.length;
    const kept = [];
    for (let index = loop.start; index <= loop.end; index++) { const moved = map(index); if (moved !== null) kept.push(moved); }
    // Inserted inside the loop: the new slots belong to it.
    if (ids.length && at > loop.start && at <= loop.end) for (let k = 0; k < ids.length; k++) kept.push(at + k);
    if (!kept.length) { model().clearLoop(p); return; }
    const restore = p.songLoop.restoreLoopSong;
    p.songLoop = { start: Math.min(...kept), end: Math.max(...kept), restoreLoopSong: restore };
    wholeBlocks(p);
  }
  function wholeBlocks(p) {
    const loop = model().loopRange(p);
    if (!loop) return;
    model().setLoop(p, model().blockAt(p.sequence, loop.start), model().blockAt(p.sequence, loop.end));
  }
  function select(slot) {
    const p = P(), next = clamp(slot, 0, p.sequence.length - 1);
    st().sequence = next;
    S().updateTransport?.();
    PT.refreshApp(); PT.soon();
    return true;
  }
  const slotName = slot => `slot ${slot + 1}`;

  /* "Scroll past the last pattern = a new empty one" (PROTOCOL.md section 9, "Song slot pattern past the end"). An empty
     pattern: no step on any track and no automation point. The last pattern is reused (no new one) while it is empty
     and no other slot plays it, so holding Pattern + never piles up empty patterns. */
  const blank = pat => !!pat && pat.steps.every(steps => !steps?.some(Boolean)) && !(pat.automation || []).some(lane => lane.points?.length);
  function pastEnd(p, slot) {
    const last = p.patterns[p.patterns.length - 1], current = p.sequence[slot];
    const reuse = blank(last) && p.sequence.every((id, index) => id !== last.id || index === slot);
    if (reuse || p.patterns.length >= 256) {
      if (!reuse) toast('This session supports up to 256 patterns', 'error');
      if (current === last.id) return false;
      return edit(`song ${slotName(slot)} pattern`, q => { splice(q, slot, 1, last.id); });
    }
    const length = p.patterns.find(pat => pat.id === current)?.length || 64;
    return edit(`song ${slotName(slot)} new pattern`, q => {
      const created = model().blankPattern(q, length);
      q.patterns.push(created);
      splice(q, slot, 1, created.id);
    });
  }

  const SO = enums.SongOp;
  on('SONG_OP', msg => {
    const p = P(), length = p.sequence.length, slot = msg.slot === NONE16 ? clamp(Math.floor(st().sequence) || 0, 0, length - 1) : msg.slot;
    if (msg.op !== SO.CLEAR_LOOP && (slot < 0 || slot >= length)) { PT.invalidate('SONG'); return; }
    const done = ok => { PT.invalidate('SONG'); return ok; };
    try {
      switch (msg.op) {
        case SO.SELECT: return select(slot);
        case SO.SET_PATTERN: {
          if (!p.patterns.some(pat => pat.id === msg.arg)) {
            // An id above every pattern's (the next number after the last one): past the end.
            if (msg.arg > Math.max(...p.patterns.map(pat => pat.id)) && msg.arg <= 255) return done(pastEnd(p, slot));
            toast('That pattern does not exist', 'error'); return done(false);
          }
          if (p.sequence[slot] === msg.arg) return done(false);
          return done(edit(`song ${slotName(slot)} pattern`, q => { splice(q, slot, 1, msg.arg); }, { key: 'song', gesture: 0 }));
        }
        case SO.PATTERN_DELTA: {
          // Pattern list order; below the first stops at the first, past the last makes a new empty one (no wrap).
          const list = p.patterns, at = Math.max(0, list.findIndex(pat => pat.id === p.sequence[slot])), to = at + (Math.trunc(msg.arg) || 0);
          if (to > list.length - 1) return done(pastEnd(p, slot));
          const next = list[clamp(to, 0, list.length - 1)].id;
          if (next === p.sequence[slot]) return done(false);
          return done(edit(`song ${slotName(slot)} pattern`, q => { splice(q, slot, 1, next); }));
        }
        case SO.INSERT_COPY:
          if (edit(`song insert copy of ${slotName(slot)}`, q => { splice(q, slot + 1, 0, q.sequence[slot]); })) select(slot + 1);
          return done(true);
        case SO.INSERT_NEW: {
          if (p.patterns.length >= 256) { toast('This session supports up to 256 patterns', 'error'); return done(false); }
          const length = p.patterns.find(pat => pat.id === p.sequence[slot])?.length || 64;
          if (edit('song insert new pattern', q => {
            const created = model().blankPattern(q, length);
            q.patterns.push(created);
            splice(q, slot + 1, 0, created.id);
          })) select(slot + 1);
          return done(true);
        }
        case SO.REMOVE:
          if (length === 1) { toast('The song needs at least one pattern', 'error'); return done(false); }
          if (edit(`song remove ${slotName(slot)}`, q => { splice(q, slot, 1); })) select(Math.min(slot, P().sequence.length - 1));
          return done(true);
        case SO.MOVE: {
          const to = clamp(slot + (msg.arg || 0), 0, length - 1);
          if (to === slot) return done(false);
          if (edit(`song move ${slotName(slot)}`, q => {
            const id = q.sequence[slot], loop = model().loopRange(q);
            const next = q.sequence.slice();
            next.splice(slot, 1); next.splice(to, 0, id);
            q.sequence = next;
            if (loop) wholeBlocks(q);
          })) select(to);
          return done(true);
        }
        case SO.SET_LOOP: {
          const end = msg.arg >= 0 && msg.arg < length ? msg.arg : slot;
          return done(edit('song loop', q => {
            model().setLoop(q, model().blockAt(q.sequence, Math.min(slot, end)), model().blockAt(q.sequence, Math.max(slot, end)));
          }));
        }
        case SO.CLEAR_LOOP:
          if (!p.songLoop) return done(false);
          return done(edit('song clear loop', q => { model().clearLoop(q); }));
        case SO.QUEUE:
          if (!st().playing) return select(slot);
          return S().request('transport.queue', { sequence: slot }).catch(error => S().toast(error.message, 'error'));
        default: console.warn?.(`Polyend: unknown song op ${msg.op}`);
      }
    } catch (error) {
      toast(error.message, 'error');
      return done(false);
    }
  });

  /* ---- Song blocks: SONG_RANGE_OP COPY / PASTE / CLEAR (PROTOCOL.md section 9, firmware 0.1.3) ------------------------
     A cell (slot, track) is everything the track holds in the pattern of that slot: its steps (whole step objects: note
     columns, chords, FX, locks) and its automation lanes there. Lanes belong to a track as the app addresses them
     (ui/automation-song.js laneTemplate, ui/track-duplicate-project.js): by `track` index (the engine's own track and
     instrument parameters: volume, pan, cutoff, delay / reverb sends ...) or by `owner` "track:<routingID>" (sends
     `send:<id>` and plug-in parameters `plugin:...`). Lanes of an instrument's insert chain (`instrument:<n>`) and of
     buses belong to no track and are left alone.
     - Same track (same routing id): every lane is copied as it is (new lane ids).
     - Another track: native lanes are re-addressed to it (`track` index, or `owner` for a native lane that names its
       channel); send and plug-in lanes (`send:` / `plugin:` targets) belong to the source track's routing and plug-ins
       and are dropped, with one toast.
     - The destination cell is replaced: its steps and every lane that belongs to the destination track. Rows past the
       destination pattern's length are dropped (points past its length too); a shorter source leaves the rest empty.
     - Step locks of a plug-in (`fx.type 'plugin'`) that is not the destination track's instrument plug-in are dropped
       per step (the step paste's rule, ui/polyend-pattern.js pastePlan), with one toast; locks of a plug-in that no
       longer exists are kept as they are. A group member keeps playing its own instrument (the step paste's rule).
     - Several destination slots that play the same pattern: each (pattern, track) is written once, from the LAST
       source row that lands on it (what the stock Tracker's slot-by-slot copy leaves).
     The clipboard is the host's song-block clipboard (not the step clipboard): deep copies, so later edits to the
     source do not change it. */
  const SR = enums.SongRangeOp;
  let blockClipboard = null; // { slots, tracks, cells: [slot][track] { length, steps, lanes, owner, instrument } }
  const trackOwner = (p, t) => `track:${p.tracks[t]?.routingID ?? t}`;
  const hasOwner = lane => lane.owner !== undefined && lane.owner !== null && lane.owner !== '';
  const routed = lane => /^(send|plugin):/.test(String(lane.target ?? 'volume'));
  const laneOf = (p, t) => lane => hasOwner(lane) ? String(lane.owner) === trackOwner(p, t) : Number(lane.track ?? 0) === t;
  const patternOfSlot = (p, slot) => p.patterns.find(pat => pat.id === p.sequence[slot]) || null;
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  function rectangle(p, msg) {
    const slots = p.sequence.length, tracks = p.tracks.length;
    const s0 = Math.min(msg.slot0, msg.slot1), s1 = Math.max(msg.slot0, msg.slot1), t0 = Math.min(msg.track0, msg.track1), t1 = Math.max(msg.track0, msg.track1);
    if (!slots || !tracks || s0 >= slots || t0 >= tracks) return null;
    return { s0, s1: Math.min(s1, slots - 1), t0, t1: Math.min(t1, tracks - 1) };
  }
  function copyBlocks(p, r) {
    const cells = [];
    for (let s = r.s0; s <= r.s1; s++) {
      const pat = patternOfSlot(p, s), row = [];
      for (let t = r.t0; t <= r.t1; t++) row.push(pat ? { length: pat.length, steps: clone(pat.steps[t] || []), lanes: clone((pat.automation || []).filter(laneOf(p, t))),
        owner: trackOwner(p, t), instrument: p.tracks[t].instrument } : null);
      cells.push(row);
    }
    blockClipboard = { slots: r.s1 - r.s0 + 1, tracks: r.t1 - r.t0 + 1, cells };
    toast(`Copied ${blockClipboard.slots} x ${blockClipboard.tracks} song blocks`);
    return true;
  }
  /** The writes of a paste at (slot0, track0): one per destination (pattern, track), the last source row winning. */
  function pastePlan(p, slot0, track0) {
    const clip = blockClipboard, writes = new Map(), counts = { lanes: 0, locks: 0 };
    const slots = Math.min(clip.slots, p.sequence.length - slot0), tracks = Math.min(clip.tracks, p.tracks.length - track0);
    const ownPlugin = t => PT.locks?.trackPlugin?.(t)?.instanceID;
    for (let i = 0; i < slots; i++) {
      const pat = patternOfSlot(p, slot0 + i);
      if (!pat) continue;
      for (let j = 0; j < tracks; j++) {
        const cell = clip.cells[i][j];
        if (cell) writes.set(`${pat.id}:${track0 + j}`, { id: pat.id, length: pat.length, t: track0 + j, cell });
      }
    }
    const plan = [...writes.values()].map(({ id, length, t, cell }) => {
      const same = cell.owner === trackOwner(p, t), owner = trackOwner(p, t), own = ownPlugin(t), group = !same && !!window.STGroups?.ofTrack?.(p, t);
      const steps = Array.from({ length }, (_, row) => {
        const source = cell.steps[row];
        if (!source) return null;
        const step = clone(source);
        if (group && step.instrument !== undefined && step.instrument === cell.instrument) step.instrument = p.tracks[t].instrument;
        let dropped = false;
        if (!same) for (const key of ['fx1', 'fx2']) {
          const fx = step[key];
          if (fx?.type !== 'plugin' || fx.instanceID === own || !p.audioPlugins?.some(item => item.instanceID === fx.instanceID)) continue;
          delete step[key]; counts.locks++; dropped = true;
        }
        return dropped && A().tidyStep ? A().tidyStep(step) : step;
      });
      const lanes = [];
      for (const source of cell.lanes) {
        if (!same && routed(source)) { counts.lanes++; continue; }
        const lane = clone(source);
        lane.id = S().uid();
        if (!same) { if (hasOwner(lane)) lane.owner = owner; else lane.track = t; }
        lane.points = (lane.points || []).filter(point => point.row <= length);
        lanes.push(lane);
      }
      return { id, t, steps, lanes };
    });
    return { plan, counts, slots, tracks };
  }
  function pasteBlocks(p, slot0, track0) {
    if (!blockClipboard) { toast('Copy song blocks first', 'error'); return false; }
    const { plan, counts, slots, tracks } = pastePlan(p, slot0, track0);
    if (!plan.length) return false;
    const ok = edit('song paste blocks', q => {
      for (const write of plan) {
        const pat = q.patterns.find(item => item.id === write.id);
        pat.steps[write.t] = write.steps;
        pat.automation = [...(pat.automation || []).filter(lane => !laneOf(q, write.t)(lane)), ...write.lanes];
      }
    });
    if (!ok) return false;
    const notes = [];
    if (counts.lanes) notes.push(`${plural(counts.lanes, 'plug-in automation lane')} ${counts.lanes === 1 ? 'was' : 'were'} not copied to another track`);
    if (counts.locks) notes.push(`${plural(counts.locks, 'plug-in lock')} dropped`);
    toast(notes.length ? `Pasted; ${notes.join('; ')}` : `Pasted ${slots} x ${tracks} song blocks`, notes.length ? 'error' : 'info');
    return true;
  }
  function clearBlocks(p, r) {
    const targets = new Map();
    for (let s = r.s0; s <= r.s1; s++) { const pat = patternOfSlot(p, s); if (pat) targets.set(pat.id, pat); }
    const filled = [...targets.values()].some(pat => {
      for (let t = r.t0; t <= r.t1; t++) if (pat.steps[t]?.some(Boolean) || (pat.automation || []).some(laneOf(p, t))) return true;
      return false;
    });
    if (!filled) { toast('Nothing to clear'); return false; }
    const ok = edit('song clear blocks', q => {
      for (const id of targets.keys()) {
        const pat = q.patterns.find(item => item.id === id);
        for (let t = r.t0; t <= r.t1; t++) pat.steps[t] = Array(pat.length).fill(null);
        pat.automation = (pat.automation || []).filter(lane => { for (let t = r.t0; t <= r.t1; t++) if (laneOf(q, t)(lane)) return false; return true; });
      }
    });
    if (ok) toast(`Cleared ${r.s1 - r.s0 + 1} x ${r.t1 - r.t0 + 1} song blocks`);
    return ok;
  }
  on('SONG_RANGE_OP', msg => {
    const p = P(), r = rectangle(p, msg);
    try {
      if (!r) return false;
      switch (msg.op) {
        case SR.COPY: return copyBlocks(p, r);
        case SR.PASTE: return pasteBlocks(p, r.s0, r.t0);
        case SR.CLEAR: return clearBlocks(p, r);
        default: console.warn?.(`Polyend: unknown song range op ${msg.op}`); return false;
      }
    } catch (error) {
      toast(error.message, 'error');
      return false;
    } finally { PT.invalidate('PATTERNS'); PT.invalidate('SONG'); }
  });

  PT.songSplice = splice;
  Object.defineProperty(PT, 'songBlockClipboard', { get: () => blockClipboard, configurable: true });
})();
