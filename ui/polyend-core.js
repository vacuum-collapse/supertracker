/* Polyend Tracker controller (docs/polyend/PLAN.md, PROTOCOL.md), page side, split into polyend-*.js modules that
   share window.STPolyendParts (PT). The device runs its own stock-style screens and talks a binary protocol over USB
   serial; the native side (crates/st-polyend) frames it and hands this page `polyend.frames` events, and sends what
   this page queues with the `polyend.send` command (hex of msgId + payload). TRANSPORT and METERS are the native
   side's. The tracker is the model: every edit from the device is applied here, with its undo step.

   Liveness never depends on timers (a hidden window throttles them): work happens when device frames arrive, on the
   host's `status` events (about 20 per second), after project loads and undo (only what changed), and after this page's own edits.
   A slow timer is only a fallback.

   This module: session, receive and send, the resource publisher (diff per message), edits and gestures (one undo
   step per jog gesture), toasts, dialogs and text input, the global resources PROJECT, TRACKS, INSTRUMENTS,
   PATTERNS and PAD_MAP, and the handlers for NOTE, TRANSPORT_OP, INSTRUMENT_OP, COMMAND, SCREEN, DIALOG_REPLY,
   TEXT_RESULT, ERROR, RESYNC and LOG.

   For page scripts:
     PT.on(name, handler(msg))                     a device-to-host message; returns an unsubscribe function
     PT.send(name, object)                         queue a host-to-device message (one polyend.send per tick)
     PT.resource(key, build, { order, stamp, raw, active })
                                                   build() -> [[name, object, subKey?], ...]; each tick the messages
                                                   whose bytes differ from the last ones sent under the same subKey
                                                   in this session are sent (subKey default: name + ':' + start).
                                                   stamp() -> string: build only when it changed (every 20th tick and
                                                   new sessions build everything). raw: send all built messages.
     PT.invalidate(key?)                           resend a resource (all without key) on the next tick
     PT.tick(reason), PT.soon()                    publish now / in a microtask
     PT.edit(label, fn, { gesture, key })          one undo step "Tracker: …" (ST.mutate); writes with the same
                                                   non-zero gesture and key within 800 ms extend that step
     PT.gesture(key, gesture, label, write(p, v), v)  the same, as one burst
     PT.labelled(label, fn)                        run an app function that makes its own undo step; relabel it
     PT.toast(text, kind, ms), PT.dialog({...}), PT.textInput({...}), PT.hook(name, fn)  */
(() => {
  'use strict';
  const proto = window.STPolyendProtocol;
  const PT = window.STPolyendParts = {};
  const { enums } = proto;

  const S = () => window.ST;
  const st = () => window.ST.state;
  const P = () => window.ST?.state?.project;
  const A = () => window.STApp;
  const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
  const { clone } = window.STUtil;
  const now = () => (PT.clock ? PT.clock() : Date.now());
  const NONE16 = 0xffff, NONE8 = 0xff;
  const GESTURE_MS = 800;
  const FULL_EVERY = 20;
  const LABEL = 'Tracker: ';
  const label = text => String(text).startsWith(LABEL) ? String(text) : LABEL + text;

  // ---- Per-viewer preferences (not project data) ------------------------------------------------------
  // instrumentFollowsTrack: false = Polyend-style, the current instrument stays across sample tracks (ui/polyend-pattern.js CURSOR).
  // recArmsApp: the device's edit mode (Rec) arms the app's note recording ("Rec arms SuperTracker" below).
  // padOctave: the octave of the device's pads (Config > Notes > Octave), its own setting since 5 Dec 2026: the pads span
  // four octaves upward from it, so they start lower (2) than the app's computer keyboard (4), which keeps its own.
  const prefs = { followDevice: true, auditionEdits: true, playFrom: 'cursor', instrumentFollowsTrack: false, recArmsApp: true, padOctave: 2 };
  try { Object.assign(prefs, JSON.parse(window.localStorage?.getItem('supertracker.polyend') || '{}')); } catch { /* storage unavailable */ }
  const padOctave = () => { const value = Math.round(Number(prefs.padOctave)); return Number.isFinite(value) ? Math.max(0, Math.min(8, value)) : 2; };
  function savePrefs() { try { window.localStorage?.setItem('supertracker.polyend', JSON.stringify(prefs)); } catch { /* storage unavailable */ } }

  // ---- Session and device state --------------------------------------------------------------------------
  // state: 'updating' while the Tracker restarts into new firmware (polyend.status), else ''.
  // model: 'original' | 'plus' | 'mini' | '' (polyend.status model: the suffix of HELLO_ACK.fwVersion; '' = unknown);
  // modelName / usbModel / modelNote: as polyend.status gives them ('' when absent).
  const session = { enabled: false, connected: false, id: null, device: null, port: '', error: '', state: '', model: '', modelName: '', usbModel: '', modelNote: '' };
  /* The three Trackers the controller firmware builds for (crates/st-polyend/src/model.rs has the same table). The
     Original Tracker is the one in daily use; the Tracker+ and Tracker Mini firmware is tested in emulation only. */
  const MODELS = { original: { name: 'Original Tracker', short: 'Original', suffix: '', deviceKeys: 'Shift + Config' },
    plus: { name: 'Tracker+', short: 'Tracker+', suffix: '-plus', deviceKeys: 'Shift + Config' },
    mini: { name: 'Tracker Mini', short: 'Mini', suffix: '-mini', deviceKeys: 'Shift + Menu' } };
  /** The leading x.y.z of a firmware version text ("0.1.8", "0.1.8-plus", "0.1.10-mini") as numbers and what follows it; null: not a version. */
  function fwVersionParts(text) {
    const m = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(String(text ?? '').trim());
    return m ? { numbers: [Number(m[1]), Number(m[2]), Number(m[3])], suffix: m[4] } : null;
  }
  /** The model a HELLO_ACK.fwVersion names: no suffix = original, -plus, -mini; '' for anything else. */
  function modelOfVersion(text) {
    const parts = fwVersionParts(text);
    return parts ? Object.keys(MODELS).find(key => MODELS[key].suffix === parts.suffix) || '' : '';
  }
  /** The keys that open the firmware's Device screen: Shift + Config; the Mini has no Config key: Shift + Menu. */
  const deviceKeys = () => (MODELS[session.model] || MODELS.original).deviceKeys;
  /* HELLO_ACK.caps: the Tracker Mini has neither PADS nor LEDS. No device, or one without a caps number: as the
     Original Tracker (pads and LEDs). */
  const hasCap = bit => { const caps = session.device?.caps; return !Number.isInteger(caps) || (caps & bit) !== 0; };
  const deviceHasPads = () => hasCap(enums.Caps.PADS);
  const deviceHasLeds = () => hasCap(enums.Caps.LEDS);
  // The one empty PAD_MAP a device without pads gets went out since the device's caches were last empty.
  let padlessSent = false;
  const device = { screen: enums.Screen.STANDBY, screenFlags: 0, cursor: null, cursorAt: -Infinity, editMode: false };
  const hooks = { session: [], end: [], tick: [], loaded: [], undo: [], screen: [], status: [] };
  function hook(name, fn) {
    if (!hooks[name]) throw new Error(`Unknown Polyend hook ${name}`);
    hooks[name].push(fn);
    return () => { const list = hooks[name], at = list.indexOf(fn); if (at >= 0) list.splice(at, 1); };
  }
  function runHooks(name, ...args) {
    for (const fn of [...hooks[name]]) {
      try { fn(...args); } catch (error) { console.error?.(`Polyend ${name} hook failed`, error); }
    }
  }

  // Largest payload the device takes (HELLO_ACK maxPayload), never more than the protocol's.
  const payloadLimit = () => clamp(Number(session.device?.maxPayload) || proto.limits.maxPayload, 64, proto.limits.maxPayload);

  // ---- Receiving -----------------------------------------------------------------------------------------
  const handlers = new Map();
  function on(name, fn) {
    if (!proto.messages[name]) throw new Error(`Unknown Polyend message ${name}`);
    if (!handlers.has(name)) handlers.set(name, []);
    handlers.get(name).push(fn);
    return () => { const list = handlers.get(name), at = list.indexOf(fn); if (at >= 0) list.splice(at, 1); };
  }
  function dispatch(message) {
    const list = handlers.get(message.$name);
    if (!list?.length) return false;
    for (const fn of [...list]) {
      try {
        const result = fn(message);
        if (result && typeof result.then === 'function') {
          result.then(() => soon(), error => { console.error?.(`Polyend ${message.$name} failed`, error); reportError(error); soon(); });
        }
      } catch (error) {
        console.error?.(`Polyend ${message.$name} failed`, error);
        reportError(error);
      }
    }
    return true;
  }
  function reportError(error) {
    const text = error?.message || String(error);
    toast(text, enums.ToastKind.ERROR);
  }
  /** Device-to-host frames (hex of msgId + payload): decode, run the handlers, then publish once. */
  function receive(frames = []) {
    for (const frame of frames) {
      let message;
      try { message = proto.decode(frame); } catch (error) { console.warn?.('Polyend: dropped a message:', error.message); continue; }
      if (!message.$name) { console.warn?.(`Polyend: unknown message id ${message.$id}`); continue; }
      PT.stats.received++;
      receiving = true;
      try { dispatch(message); } finally { receiving = false; }
    }
    endBatch();
    tick('frames');
  }

  // ---- Sending and publishing ----------------------------------------------------------------------------
  const queue = [];
  const resources = new Map();
  const sentCache = new Map();
  const stats = PT.stats = { received: 0, sent: 0, batches: 0, ticks: 0 };
  let ticking = false, again = false, scheduled = false, tickCount = 0;
  function encodeHex(name, object) {
    const hex = proto.hex(name, object);
    if (hex.length / 2 - 1 > payloadLimit()) throw new RangeError(`${name}: payload of ${hex.length / 2 - 1} bytes exceeds ${payloadLimit()}`);
    return hex;
  }
  /** Queue a host-to-device message; it goes out with the next tick's polyend.send. */
  function send(name, object = {}) {
    let hex;
    try { hex = encodeHex(name, object); } catch (error) { console.error?.('Polyend: not sent:', error.message); return false; }
    if (!session.connected) return false;
    queue.push(hex);
    if (!ticking) soon();
    return true;
  }
  function resource(key, build, options = {}) {
    const entry = { key, build, order: options.order ?? 100, stamp: options.stamp || null, raw: !!options.raw, active: options.active || null,
      lastStamp: undefined, invalid: true };
    resources.set(key, entry);
    return { invalidate: () => invalidate(key), remove: () => { resources.delete(key); sentCache.delete(key); } };
  }
  /** Forget what was sent for a resource (every resource without a key): it is built and sent again. */
  function invalidate(key) {
    for (const entry of resources.values()) if (key === undefined || entry.key === key) { entry.invalid = true; entry.lastStamp = undefined; sentCache.delete(entry.key); }
    if (!ticking) soon();
  }
  const ordered = () => [...resources.values()].sort((a, b) => a.order - b.order);
  function publish(full) {
    const out = [];
    for (const entry of ordered()) {
      if (entry.active && !safe(() => entry.active(), false)) continue;
      const stamp = entry.stamp ? safe(() => String(entry.stamp()), null) : null;
      if (!full && !entry.invalid && stamp !== null && stamp === entry.lastStamp) continue;
      let list;
      try { list = entry.build() || []; } catch (error) { console.error?.(`Polyend resource ${entry.key} failed`, error); continue; }
      entry.lastStamp = stamp; entry.invalid = false;
      const cache = sentCache.get(entry.key) || new Map(), seen = new Set();
      list.forEach((item, index) => {
        if (!item) return;
        const [name, object, sub] = item;
        let hex;
        try { hex = encodeHex(name, object); } catch (error) { console.error?.(`Polyend resource ${entry.key}:`, error.message); return; }
        if (entry.raw) { out.push(hex); return; }
        const subKey = sub ?? `${name}:${object?.start ?? index}`;
        seen.add(subKey);
        if (cache.get(subKey) !== hex) { cache.set(subKey, hex); out.push(hex); }
      });
      if (!entry.raw) { for (const subKey of [...cache.keys()]) if (!seen.has(subKey)) cache.delete(subKey); sentCache.set(entry.key, cache); }
    }
    return out;
  }
  function safe(fn, fallback) { try { return fn(); } catch { return fallback; } }
  function flush(frames) {
    if (!frames.length) return;
    stats.sent += frames.length; stats.batches++;
    try {
      Promise.resolve(S().request('polyend.send', { frames })).catch(error => console.warn?.('Polyend: send failed:', error?.message || error));
    } catch (error) { console.warn?.('Polyend: send failed:', error?.message || error); }
  }
  /** Run deferred handler work and the publisher; everything produced goes out as one polyend.send. */
  function tick(reason = 'tick') {
    if (ticking) { again = true; return; }
    ticking = true;
    try {
      do {
        again = false;
        stats.ticks++;
        if (!session.connected || !P()) { queue.length = 0; break; }
        runHooks('tick', reason);
        const full = reason === 'session' || reason === 'fallback' || ++tickCount % FULL_EVERY === 0;
        const frames = publish(full);
        frames.push(...queue.splice(0));
        flush(frames);
        reason = 'again';
      } while (again);
    } finally { ticking = false; }
  }
  function soon() {
    if (scheduled) return;
    scheduled = true;
    Promise.resolve().then(() => { scheduled = false; tick('soon'); });
  }

  // ---- Session life cycle --------------------------------------------------------------------------------
  let fallbackTimer = null;
  function status(payload = {}) {
    const was = session.connected, oldId = session.id;
    if ('enabled' in payload) session.enabled = payload.enabled === true;
    session.connected = !!payload.connected;
    session.id = payload.session ?? null;
    session.port = payload.port ? String(payload.port) : '';
    session.error = payload.error ? String(payload.error) : '';
    session.device = payload.device && typeof payload.device === 'object' ? { ...payload.device } : null;
    session.state = payload.state ? String(payload.state) : '';
    // The host names the model; a status without it (an older host) is read from the firmware version's suffix.
    session.model = MODELS[payload.model] ? String(payload.model) : payload.model === undefined || payload.model === null ? modelOfVersion(session.device?.fwVersion) : '';
    if (!session.device) session.model = '';
    session.modelName = payload.modelName ? String(payload.modelName) : '';
    session.usbModel = MODELS[payload.usbModel] ? String(payload.usbModel) : '';
    session.modelNote = payload.modelNote ? String(payload.modelNote) : '';
    const fresh = session.connected && (!was || session.id !== oldId);
    if (fresh) startSession(was);
    if (!session.connected && was) endSession();
    runHooks('status', payload);
    if (fresh) tick('session');
  }
  // The device's caches are empty: everything is sent again, in PROTOCOL.md section 3 order (resource order).
  function resetCaches() {
    padlessSent = false;
    sentCache.clear();
    for (const entry of resources.values()) { entry.invalid = true; entry.lastStamp = undefined; }
    queue.length = 0;
  }
  function startSession(wasConnected) {
    resetCaches();
    Object.assign(device, { screen: enums.Screen.STANDBY, screenFlags: 0, cursor: null, cursorAt: -Infinity, editMode: false });
    settleDialogs();
    runHooks('session', true);
    if (!fallbackTimer && typeof setInterval === 'function') fallbackTimer = setInterval(() => tick('fallback'), 1000);
    if (!wasConnected) {
      const what = [session.modelName, session.device?.fwVersion ? `firmware ${session.device.fwVersion}` : ''].filter(Boolean).join(', ');
      S()?.toast?.(`Polyend Tracker connected${what ? ` (${what})` : ''}`);
    }
  }
  function endSession() {
    resetCaches();
    settleDialogs();
    releasePads();
    runHooks('end');
    if (fallbackTimer) { clearInterval(fallbackTimer); fallbackTimer = null; }
    // A firmware update ends the session on purpose; the firmware toast says what happens (polyend-api.js).
    if (session.state !== 'updating') S()?.toast?.(session.error ? `Polyend Tracker disconnected: ${session.error}` : 'Polyend Tracker disconnected');
  }
  // RESYNC that reaches the page (the native side normally starts a new session itself).
  function resync() { resetCaches(); runHooks('session', false); soon(); }
  /* A project load (another song): the device's view of the project is gone, so every resource is sent again and
     the page scripts drop what referred to the old project ('loaded'). Undo / redo ({ undo: true }) is not a load
     (PROTOCOL.md section 9): the diffing resources send only what changed, a PATTERN_BEGIN goes out only when the
     pattern window's identity changed, and page sub-state is kept ('undo' hooks may drop caches). */
  function projectLoaded(options = {}) {
    gestures.clear();
    if (options?.undo) { runHooks('undo'); soon(); return; }
    releasePads();
    runHooks('loaded');
    invalidate();
  }

  // ---- Edits and gestures --------------------------------------------------------------------------------
  /* Every edit is one ST.mutate, so it is one undo step, syncs the engine and is checked by the freeze guard. A run
     of writes with the same non-zero gesture (jog turns) that follow each other within 800 ms is one undo step: the
     first write makes the entry, later ones are applied and their own entry is dropped while the first one is still
     on top. Nothing is ever held back, so there is nothing pending for save or undo to wait for. */
  const gestures = new Map();
  let editGeneration = 0;
  let refreshTimer = null;
  function refreshApp() {
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => { refreshTimer = null; try { S().refresh(); } catch { /* the next refresh repaints */ } }, 40);
  }
  // ---- The engine gets device edits at once ------------------------------------------------------------------
  /* ST.mutate publishes the project to the engine 100 ms after the LAST edit (its timer restarts on every edit), so a
     continuous run of device edits (a jog, a burst of pad writes, a tempo turn) was not heard until the user paused.
     Every successful device edit (edit, gesture, labelled) therefore publishes the project at once with
     ST.syncEngineProject, coalesced: one publication in flight, at most one per PUBLISH_MS; edits that arrive
     meanwhile get one more publication with the latest project when it may go. A second request in the same turn for
     a project that was just published (a page's own live publish after its PT.edit) is dropped. Edits that audition
     publish first (the edit), then send the audition. PT.publishNow() is also PT.pages.live.publish. */
  const PUBLISH_MS = 16, PREVIEW_WAIT_MS = 40;
  const pub = { inFlight: false, again: false, timer: null, at: -Infinity, stamp: null, turn: false, count: 0, job: null };
  function firePublish() {
    const app = S(), owner = P();
    pub.again = false;
    if (!owner || typeof app?.syncEngineProject !== 'function') return;
    pub.inFlight = true; pub.at = now(); pub.stamp = projectStamp(); pub.count++;
    if (!pub.turn) { pub.turn = true; Promise.resolve().then(() => { pub.turn = false; }); }
    let job;
    try { job = app.syncEngineProject(() => (P() === owner ? clone(owner) : null)); } catch (error) { job = Promise.reject(error); }
    pub.job = Promise.resolve(job).catch(error => console.warn?.('Polyend: engine publish failed:', error?.message || error)).then(() => {
      pub.inFlight = false;
      if (pub.again) publishNow({ force: true });
    });
  }
  /** Publish the current project to the engine now (coalesced). force: even when this turn published the same state. */
  function publishNow({ force = false } = {}) {
    if (!P() || typeof S()?.syncEngineProject !== 'function') return false;
    if (!force && pub.turn && !pub.again && projectStamp() === pub.stamp) return false;
    if (pub.inFlight || pub.timer) { pub.again = true; return true; }
    const wait = pub.at + PUBLISH_MS - now();
    if (wait > 0) { pub.again = true; pub.timer = setTimeout(() => { pub.timer = null; firePublish(); }, wait); return true; }
    firePublish();
    return true;
  }
  function edit(text, fn, options = {}) {
    const state = st(), key = options.key || 'edit', gesture = Number(options.gesture) || 0, at = now(), full = label(text);
    const last = gestures.get(key);
    const merge = !!gesture && !!last && last.gesture === gesture && at - last.at <= GESTURE_MS && last.project === P() && state.undo.at(-1) === last.entry;
    const top = state.undo.at(-1);
    let ok;
    try {
      ok = S().mutate(full, fn, { render: false, ...(options.mutate || {}) });
    } catch (error) {
      S().toast(error.message, 'error');
      ok = false;
    }
    if (ok !== true) { soon(); return false; }
    const entry = state.undo.at(-1);
    if (merge && entry !== top && state.undo.at(-2) === last.entry) state.undo.pop();
    editGeneration++;
    if (gesture) gestures.set(key, { gesture, at, entry: state.undo.at(-1), project: P() });
    else gestures.delete(key);
    if (options.live !== false) publishNow();
    refreshApp();
    soon();
    return true;
  }
  /** The gesture signature: write(project, value) under a gesture key; same gesture within 800 ms = one undo step. */
  const gesture = (key, gestureNumber, text, write, value) => edit(text, p => write(p, value), { key, gesture: gestureNumber });
  /** Run an app function that makes its own undo step (and checks), and give that step a "Tracker: " label. */
  function labelled(text, fn) {
    const state = st(), top = state.undo.at(-1), full = label(text);
    const relabel = () => {
      const entry = st().undo.at(-1);
      if (entry && entry !== top) { entry.label = full; editGeneration++; }
      publishNow();
      soon();
    };
    let result;
    try { result = fn(); } catch (error) { S().toast(error.message, 'error'); soon(); return false; }
    if (result && typeof result.then === 'function') {
      return result.then(value => { relabel(); return value; }, error => { S().toast(error?.message || String(error), 'error'); soon(); return false; });
    }
    relabel();
    return result;
  }

  // ---- Toasts, dialogs, text input -----------------------------------------------------------------------
  // The codec cuts every string to its protocol limit (proto.STRING_LIMITS); only the toast echo check cuts here.
  let lastToast = { text: '', at: -Infinity };
  /** A short message on the device. kind: 'info' | 'error' | 'progress' | 'hide' or a ToastKind. ms 0 = until replaced. */
  function toast(text, kind = 'info', ms) {
    const K = enums.ToastKind;
    const code = typeof kind === 'number' ? kind : { info: K.INFO, error: K.ERROR, progress: K.PROGRESS, hide: K.HIDE }[kind] ?? K.INFO;
    const message = proto.sanitize(text, proto.limits.toastText, true);
    lastToast = { text: message, at: now() };
    return send('TOAST', { kind: code, durationMs: clamp(Math.round(ms ?? (code === K.ERROR ? 4000 : code === K.PROGRESS ? 0 : 2000)), 0, 0xffff), percent: 0, text: message });
  }
  const progress = (text, percent) => send('TOAST', { kind: enums.ToastKind.PROGRESS, durationMs: 0, percent: clamp(Math.round(Number(percent) || 0), 0, 100), text });
  const hideToast = () => send('TOAST', { kind: enums.ToastKind.HIDE, durationMs: 0, percent: 0, text: '' });
  // The app's own toasts appear on the device too (an identical device toast just sent is not repeated), except
  // the texts in `unmirrored` (the firmware update's progress: the device shows its own).
  const unmirrored = new Set();
  function mirrorToast(text, type) {
    if (!session.connected || !text || unmirrored.has(String(text))) return;
    const message = proto.sanitize(text, proto.limits.toastText, true);
    if (message === lastToast.text && now() - lastToast.at < 500) return;
    toast(message, type === 'error' ? 'error' : 'info');
  }
  function installToastMirror() {
    const region = typeof document !== 'undefined' && document.getElementById?.('toast-region');
    if (typeof MutationObserver === 'function' && region && region.nodeType === 1) {
      new MutationObserver(() => {
        const node = region.querySelector?.('.toast');
        if (node) mirrorToast(node.textContent, node.classList?.contains('error') ? 'error' : 'info');
      }).observe(region, { childList: true, subtree: true, characterData: true });
      return;
    }
    // Without a DOM to watch: the callers that reach the toast through window.ST.
    const app = S();
    if (!app || app.toast?.polyendMirror) return;
    const original = app.toast;
    const wrapped = function (message, type) { const result = original.apply(this, arguments); mirrorToast(message, type); return result; };
    wrapped.polyendMirror = true;
    app.toast = wrapped;
  }

  let dialogSerial = 0;
  const pendingDialogs = new Map();
  const nextDialogId = () => (dialogSerial = dialogSerial % 0xfffe + 1);
  function buttons(list) {
    if (!list) return [];
    if (Array.isArray(list)) return list.map(item => Array.isArray(item) ? { slot: item[0], label: item[1] } : { slot: item.slot, label: item.label });
    return Object.entries(list).map(([slot, text]) => ({ slot: Number(slot), label: text }));
  }
  /** A stock-style question on the device. Resolves with the pressed slot, or -1 when it was closed or the session ended. */
  function dialog({ title = '', text = '', buttons: list = [], kind = enums.DialogKind.CONFIRM } = {}) {
    if (!session.connected) return Promise.resolve(-1);
    const id = nextDialogId();
    send('DIALOG', { id, kind, title, text, buttons: buttons(list) });
    return new Promise(resolve => pendingDialogs.set(id, { kind: 'dialog', resolve }));
  }
  function closeDialog(id) {
    const pending = pendingDialogs.get(id);
    if (!pending) return;
    pendingDialogs.delete(id);
    send('DIALOG_CLOSE', { id });
    pending.resolve(pending.kind === 'text' ? { slot: -1, text: '' } : -1);
  }
  /** The stock keyboard. Slot 0 is the device's own Enter; buttons e.g. [{slot: 6, label: 'Cancel'}, {slot: 7, label: 'Save'}].
      Resolves with { slot, text } ({ slot: -1 } when the session ended). */
  function textInput({ title = '', initial = '', maxLen = 20, buttons: list = [[6, 'Cancel'], [7, 'Save']] } = {}) {
    if (!session.connected) return Promise.resolve({ slot: -1, text: '' });
    const id = nextDialogId();
    const max = clamp(Math.round(Number(maxLen) || 20), 1, proto.limits.textInputMax);
    send('TEXT_INPUT', { id, maxLen: max, title, initial: proto.sanitize(initial, max), buttons: buttons(list) });
    return new Promise(resolve => pendingDialogs.set(id, { kind: 'text', resolve }));
  }
  function settleDialogs() {
    for (const [id, pending] of [...pendingDialogs]) { pendingDialogs.delete(id); pending.resolve(pending.kind === 'text' ? { slot: -1, text: '' } : -1); }
  }

  // ---- Small app helpers ---------------------------------------------------------------------------------
  const activePattern = () => S().pattern();
  const patternById = id => id === NONE16 ? activePattern() : P()?.patterns.find(pat => pat.id === id) || null;
  const ids = new WeakMap();
  let idSerial = 0;
  const objectId = object => { if (!object || typeof object !== 'object') return 0; if (!ids.has(object)) ids.set(object, ++idSerial); return ids.get(object); };
  /** Changes when any edit landed (undo, redo, load, an edit from anywhere through ST.mutate). */
  const projectStamp = () => {
    const state = st();
    return `${objectId(P())}:${A()?.inputEditGeneration ?? 0}:${editGeneration}:${state.undo.length}:${objectId(state.undo.at(-1))}:${state.redo.length}`;
  };
  /** List messages in chunks that fit the payload limit: [[name, {start, total, [field]: slice, ...extra}]]. */
  function chunks(name, list, entryBytes, headerBytes, field = 'entries', extra = {}) {
    const per = clamp(Math.floor((payloadLimit() - headerBytes) / entryBytes), 1, 255), out = [];
    for (let start = 0; start < list.length || (start === 0 && !out.length); start += per) {
      out.push([name, { start, total: list.length, ...extra, [field]: list.slice(start, start + per) }]);
      if (!list.length) break;
    }
    return out;
  }

  // ---- Global resources ----------------------------------------------------------------------------------
  const F = enums.ProjectFlags;
  resource('PROJECT', () => {
    const state = st(), p = P();
    let flags = 0;
    if (state.dirty) flags |= F.DIRTY;
    if (p.metronome) flags |= F.METRONOME;
    if (p.loopSong) flags |= F.LOOP_SONG;
    if (state.follow) flags |= F.FOLLOW;
    if (state.undo.length) flags |= F.CAN_UNDO;
    if (state.redo.length) flags |= F.CAN_REDO;
    if (state.playbackMode === 'song') flags |= F.SONG_MODE;
    if (state.recording) flags |= F.RECORD_ARMED;
    if (state.clipboard) flags |= F.CLIPBOARD;
    return [['PROJECT', {
      flags, bpm100: clamp(Math.round((Number(p.bpm) || 120) * 100), 0, 0xffffffff), swing100: clamp(Math.round((Number(p.swing) || 0) * 100), 0, 255),
      linesPerBeat: clamp(Number(p.linesPerBeat) || 4, 1, 255), tsNum: clamp(Number(p.timeSignature?.numerator) || 4, 1, 255),
      tsDen: clamp(Number(p.timeSignature?.denominator) || 4, 1, 255), trackCount: p.tracks.length, instrumentCount: p.instruments.length,
      patternCount: p.patterns.length, activePattern: activePattern()?.id ?? 0, currentInstrument: clamp(state.instrument, 0, NONE16),
      octave: padOctave(), editStep: clamp(Number(state.editStep) || 0, 0, 255), name: p.name || ''
    }, 'project']];
  }, { order: 20 });

  const TF = enums.TrackFlags;
  function trackFlags(p, track, index) {
    const inst = p.instruments[track.instrument];
    let flags = 0;
    if (track.mute) flags |= TF.MUTE;
    if (track.solo) flags |= TF.SOLO;
    if (st().recording && st().track === index) flags |= TF.ARMED;
    if (inst?.type === 'midi') flags |= TF.MIDI;
    if (track.frozen) flags |= TF.FROZEN;
    if (track.audioInput?.enabled) flags |= TF.AUDIO_INPUT;
    if (inst?.type === 'plugin') flags |= TF.PLUGIN;
    if (track.groupID) flags |= TF.GROUPED;
    return flags;
  }
  resource('TRACKS', () => {
    const p = P();
    const entries = p.tracks.map((track, index) => ({ flags: trackFlags(p, track, index), instrument: clamp(Number(track.instrument) || 0, 0, NONE16),
      noteColumns: clamp(Math.round(Number(track.noteColumns) || 1), 1, 8), name: track.name || '' }));
    return chunks('TRACKS', entries, 17, 5);
  }, { order: 30 });

  const IK = enums.InstrumentKind;
  function instrumentKind(inst) {
    if (!inst) return IK.EMPTY;
    if (inst.type === 'plugin') return IK.PLUGIN;
    if (inst.type === 'midi') return IK.MIDI;
    if (inst.type === 'drum') return IK.DRUM;
    if (inst.mode === 'wavetable') return IK.WAVETABLE;
    if (inst.mode === 'slice') return IK.SLICED;
    return inst.samplePath ? IK.SAMPLE : IK.EMPTY;
  }
  // flags bit 0: some track uses the instrument (PROTOCOL.md section 9).
  resource('INSTRUMENTS', () => {
    const p = P(), used = new Set(p.tracks.map(track => Number(track.instrument)));
    const entries = p.instruments.map((inst, index) => ({ kind: instrumentKind(inst), flags: used.has(index) ? 1 : 0, name: inst?.name || '' }));
    return chunks('INSTRUMENTS', entries, 25, 5);
  }, { order: 40 });

  // usedMask bit n: track n (of the first 32) has a step in the pattern.
  function patternEntry(p, pat) {
    let used = 0, notes = false;
    pat.steps.forEach((steps, track) => {
      if (!steps?.some(Boolean)) return;
      if (track < 32) used = (used | (1 << track)) >>> 0;
      if (!notes) notes = steps.some(step => step && (step.note >= 0 || step.columns?.some(cell => cell?.note >= 0)));
    });
    const PF = enums.PatternFlags;
    return { id: pat.id, length: clamp(pat.length, 0, NONE16), flags: (notes ? PF.HAS_NOTES : 0) | (p.sequence.includes(pat.id) ? PF.IN_SONG : 0),
      usedMask: used >>> 0, name: pat.name || '' };
  }
  resource('PATTERNS', () => {
    const p = P();
    return chunks('PATTERNS', p.patterns.map(pat => patternEntry(p, pat)), 30, 5);
  }, { order: 50, stamp: projectStamp });

  // ---- Pads ----------------------------------------------------------------------------------------------
  /* 48 pads, pad 0 top left. Notes: the stock pad board: pad -> scale degree
     {36…47, 24…35, 12…23, 0…11}, so the bottom row is the lowest; the degree plays like keyboard pads:
     the pads' own octave (prefs.padOctave) and the app's root, consecutive notes of its scale. A sliced current instrument: pad n = slice n.
     A device without pads (the Tracker Mini: HELLO_ACK.caps has no PADS) gets no notes, one without pad LEDs (no LEDS)
     no LED levels. PAD_MAP itself still goes out, once per session (and again after a RESYNC), with that empty content:
     the firmware leaves Standby only after every message of the first burst arrived, PAD_MAP among them. After that
     one a device without pads gets no PAD_MAP, whatever changes the pads (scale, octave, a sliced instrument). */
  function padNotes() {
    const map = padNotesFor();
    if (!deviceHasPads()) return { mode: enums.PadMode.NOTES, notes: new Array(48).fill(NONE8), leds: new Array(48).fill(0) };
    if (!deviceHasLeds()) map.leds.fill(0);
    return map;
  }
  function padNotesFor() {
    const state = st(), p = P(), inst = p?.instruments[state.instrument];
    const notes = new Array(48).fill(NONE8), leds = new Array(48).fill(0);
    if (inst?.type === 'sample' && inst.mode === 'slice') {
      const count = clamp(inst.slicePoints?.length || inst.sliceCount || 16, 1, 128), root = clamp(Math.round(Number(inst.rootNote) || 60), 0, 127);
      for (let pad = 0; pad < Math.min(48, count); pad++) {
        let note = root + pad;
        while (note > 127) note -= count;
        notes[pad] = clamp(note, 0, 127);
        leds[pad] = pad === 0 ? 20 : 8;
      }
      return { mode: enums.PadMode.SLICES, notes, leds };
    }
    const scales = S().scales || {}, scale = scales[state.scale] ? state.scale : 'chromatic', intervals = scales[scale] || [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    const root = ((Number(state.root) || 0) % 12 + 12) % 12, base = (padOctave() + 1) * 12 + root;
    for (let pad = 0; pad < 48; pad++) {
      const degree = (3 - Math.floor(pad / 12)) * 12 + pad % 12;
      const note = scale === 'chromatic' ? base + degree : base + intervals[degree % intervals.length] + 12 * Math.floor(degree / intervals.length);
      if (note < 0 || note > 127) continue;
      notes[pad] = note;
      const pc = ((note - root) % 12 + 12) % 12;
      leds[pad] = pc === 0 ? 20 : intervals.includes(pc) ? 6 : 0;
    }
    return { mode: enums.PadMode.NOTES, notes, leds };
  }
  let padRev = 0, padData = '';
  resource('PAD_MAP', () => {
    if (!deviceHasPads()) {
      if (padlessSent) return [];
      padlessSent = true;
    }
    const map = padNotes(), data = [...map.notes, ...map.leds], key = map.mode + ':' + data.join(',');
    if (key !== padData) { padData = key; padRev = (padRev + 1) & 0xff; }
    return [['PAD_MAP', { mode: map.mode, rev: padRev, data }, 'pads']];
  }, { order: 70 });

  // ---- Auditioning edits -----------------------------------------------------------------------------------
  /* After an edit from the device the page plays the edited step with all its settings (note, instrument,
     velocity, both effects), as the app does when a step is edited from the Mac keyboard (app-pattern-edit.js
     auditionStep: step.preview, 0.35 s; the app auditions whether or not the transport plays, and so does this).
     Config "Audition edits" (prefs.auditionEdits) turns it off.
     - Jog-style edits: a short audition, at most one request per AUDITION_MS; the end of a burst always plays the
       latest step (trailing call). step.preview on the same track retriggers, so a new audition replaces the last.
     - Pad note entry in edit mode: the device sends a NOTE for the pad and a STEP_WRITE with the note, in either
       order, usually in one batch. Both are collected until the end of the batch (and paired across batches within
       PAIR_MS): one sound plays, the step audition, held while the pad is held (HELD_S, stopped on the pad's
       NOTE off with the app's stop request). A plain pad note that already sounds is stopped first.
     - Chord entry (PROTOCOL.md section 9, "Chord entry from pads"): each further pad pairs with its EXTRA write to the
       same cell; the held audition restarts with the whole chord and belongs to the step, not to one pad: it stops
       when the last of the pads paired with writes to that cell is released (aud.heldKeys).
     - A step that cannot be auditioned (no note, empty instrument, a plug-in that is not the track's) is skipped
       silently; OFF / CUT stops what plays. */
  const AUDITION_MS = 40, PAIR_MS = 120, SHORT_S = .35, HELD_S = 4;
  const heldPads = new Map();
  // heldKeys: the pads that hold the running held audition (several for a chord entered on one cell, heldCell).
  const aud = { pending: null, timer: null, lastAt: -Infinity, until: -Infinity, track: 0, heldKey: null, heldKeys: new Set(), heldCell: null, recentPad: null, recentWrite: null };
  const dropHeld = () => { aud.heldKey = null; aud.heldKeys = new Set(); aud.heldCell = null; };
  const holding = () => [...aud.heldKeys].some(key => heldPads.get(key)?.held);
  let receiving = false, batch = { pads: [], write: null }, batchSoon = false;
  const auditionOn = () => prefs.auditionEdits !== false;
  /** { step, track, instrument } when the step sounds (note 0..127 on an instrument that can play here), else null. */
  function playable(step, track) {
    const p = P();
    if (!p || !step || !Number.isInteger(step.note) || step.note < 0 || step.note > 127 || !p.tracks[track]) return null;
    const instrument = Number.isInteger(step.instrument) ? step.instrument : p.tracks[track].instrument ?? st().instrument;
    const inst = p.instruments[instrument];
    if (instrumentKind(inst) === IK.EMPTY) return null;
    // As the app: a plug-in sounds only on the track it is assigned to (the app toasts; here it is skipped).
    if (inst.type === 'plugin' && p.tracks[track].instrument !== instrument) return null;
    return { step: clone(step), track, instrument };
  }
  function sendPreview(item, duration) {
    clearTimeout(aud.timer); aud.timer = null; aud.pending = null;
    try { window.STSampler?.stopAudition?.(); } catch { /* no sampler */ }
    aud.lastAt = now(); aud.until = aud.lastAt + duration * 1000; aud.track = item.track;
    const payload = { track: item.track, instrument: item.instrument, step: clone(item.step), duration };
    const go = () => Promise.resolve(S().request('step.preview', payload)).catch(error => console.warn?.('Polyend: audition failed:', error?.message || error));
    // The edit that this audition plays was published in this turn (publishNow): the engine gets that project first
    // (at most PREVIEW_WAIT_MS later than it would have played).
    if (pub.inFlight && pub.turn && pub.job) {
      let sent = false;
      const once = () => { if (!sent) { sent = true; go(); } };
      pub.job.then(once);
      setTimeout(once, PREVIEW_WAIT_MS);
      return;
    }
    go();
  }
  function firePending() {
    aud.timer = null;
    const item = aud.pending;
    if (!item) return;
    dropHeld();
    sendPreview(item, SHORT_S);
  }
  /** A short audition, rate-limited: the first of a burst at once, then at most one per AUDITION_MS, the last always. */
  function shortAudition(item) {
    aud.pending = item;
    if (aud.timer) return;
    const wait = aud.lastAt + AUDITION_MS - now();
    if (wait <= 0) { firePending(); return; }
    aud.timer = setTimeout(firePending, wait);
  }
  /** The app's stop request (app-pattern-edit.js stopStepPreview), when an audition may still sound. */
  function stopAudition() {
    clearTimeout(aud.timer); aud.timer = null; aud.pending = null;
    dropHeld();
    if (now() >= aud.until) return;
    aud.until = -Infinity;
    Promise.resolve(S().request('step.preview', { track: aud.track, step: { note: -1 }, duration: .03 })).catch(() => {});
  }
  function startHeld(item, pad, { send = true } = {}) {
    // A further pad of a chord on the cell whose audition its first pad still holds: one audition, held by both.
    const chord = !!item.cell && item.cell === aud.heldCell && holding();
    heldPads.set(pad.key, { note: pad.note, track: item.track, held: true });
    if (!chord) aud.heldKeys = new Set();
    aud.heldKeys.add(pad.key); aud.heldKey = pad.key; aud.heldCell = item.cell || null;
    if (send) sendPreview(item, HELD_S);
  }
  const fresh = entry => entry && !entry.paired && now() - entry.at <= PAIR_MS;
  /** An edited step from the device (ui/polyend-pattern.js). noteWrite: the edit wrote the note or a chord note (it may
      pair with a pad's NOTE); atCursor: the step is the one under the device cursor; cell: "pattern:track:row". */
  function auditionEdit(step, track, { noteWrite = false, atCursor = true, cell = null } = {}) {
    if (!auditionOn()) return;
    // A held pad audition is not replaced by the other cells of a chunked pad write into a selection.
    if (!atCursor && holding()) return;
    const item = playable(step, track);
    if (!item) return;
    item.cell = cell;
    if (!noteWrite) { shortAudition(item); return; }
    if (!batch.write || atCursor || !batch.write.atCursor) batch.write = { ...item, atCursor };
    stageSoon();
  }
  function stageSoon() {
    if (receiving || batchSoon) return;
    batchSoon = true;
    Promise.resolve().then(() => { batchSoon = false; endBatch(); });
  }
  /** The end of a batch of device messages: pair the pad notes and note writes it brought (or recent ones). */
  function endBatch() {
    const { pads, write } = batch;
    batch = { pads: [], write: null };
    if (write) {
      const recent = aud.recentPad;
      if (pads.length) {
        startHeld(write, pads.pop());
        aud.recentPad = aud.recentWrite = null;
      } else if (fresh(recent)) {
        recent.paired = true;
        const entry = heldPads.get(recent.key);
        if (entry && !entry.held) {
          // The pad's plain note started first: it gives way to the step audition.
          try { S().noteOff(recent.key); } catch { /* nothing sounding */ }
          startHeld(write, { key: recent.key, note: entry.note });
        } else shortAudition(write);
      } else if (write.cell && write.cell === aud.heldCell && holding()) {
        // A chord note whose pad's NOTE comes later: the step's held audition restarts with the chord now; the pad
        // joins it when it comes (no second restart).
        sendPreview(write, HELD_S);
        aud.recentWrite = { ...write, at: now(), paired: false, sounding: true };
      } else {
        shortAudition(write);
        aud.recentWrite = { ...write, at: now(), paired: false };
      }
    }
    for (const pad of pads) {
      const recent = aud.recentWrite;
      if (fresh(recent)) { recent.paired = true; startHeld(recent, pad, { send: !(recent.sounding && recent.cell === aud.heldCell && holding()) }); continue; }
      pad.play();
      aud.recentPad = { key: pad.key, at: now(), paired: false };
    }
  }
  function padOff(key) {
    if (batch.pads.some(pad => pad.key === key)) endBatch();
    const entry = heldPads.get(key);
    heldPads.delete(key);
    // A held audition stops when the last pad holding it is released (a chord: all of its pads).
    if (entry?.held) { if (aud.heldKeys.delete(key) && !aud.heldKeys.size) stopAudition(); return; }
    S().noteOff(key);
  }
  function releasePads() {
    batch = { pads: [], write: null };
    let held = false;
    for (const [key, entry] of [...heldPads]) {
      heldPads.delete(key);
      if (entry.held) { held = true; continue; }
      try { S().noteOff(key); } catch { /* nothing sounding */ }
    }
    if (held) stopAudition();
  }
  hook('tick', () => { if (aud.pending && now() >= aud.lastAt + AUDITION_MS) { clearTimeout(aud.timer); firePending(); } });

  // ---- Handlers: notes --------------------------------------------------------------------------------------
  on('NOTE', msg => {
    const p = P(), state = st(); if (!p) return;
    const key = 'polyend-pad-' + (msg.pad === NONE8 ? 'note-' + msg.note : msg.pad);
    if (!msg.on) { PT.handoverPadOff?.(key); padOff(key); return; }
    const track = msg.track === NONE16 ? state.track : msg.track;
    if (!p.tracks[track]) return;
    const instrument = msg.instrument === NONE16 ? (track === state.track ? state.instrument : p.tracks[track].instrument) : msg.instrument;
    if (!p.instruments[instrument]) return;
    const map = msg.note === NONE8 ? padNotes() : null;
    const note = map ? map.notes[msg.pad] : msg.note;
    if (!Number.isInteger(note) || note < 0 || note > 127) return;
    // Pads have no velocity (the device sends 100 or 0): a pad plays at the app's pad / keyboard velocity setting
    // (Config page "Pad velocity"); only a NOTE without a pad (pad 0xFF) brings its own velocity.
    const velocity = clamp(msg.pad !== NONE8 ? Number(state.keyVelocity) || msg.velocity || 100 : msg.velocity || Number(state.keyVelocity) || 100, 1, 127);
    // Scale and chord voicing apply to the note pads as to the app's keyboard; a chord set reads key positions, not pads.
    const performance = !!map && map.mode === enums.PadMode.NOTES;
    // In edit mode the device writes the step itself (STEP_WRITE): the pad only sounds. While the app's note recording is
    // armed firmware 0.1.0 / 0.1.1 leaves that write to the host (ui/polyend-pattern.js "Pads handed to the host"), which
    // makes it here; 0.1.2 writes it itself.
    const record = !device.editMode;
    if (device.editMode && msg.pad !== NONE8) PT.handoverPad?.(msg, note, key);
    const play = () => {
      const saved = state.chordSet;
      if (performance) state.chordSet = '';
      try { S().noteOn(note, key, record, instrument, track, performance, velocity, performance); } finally { if (performance) state.chordSet = saved; }
      heldPads.set(key, { note, track });
    };
    // In edit mode the pad's note entry is heard as the step audition (Auditioning edits above), not as a plain note.
    if (device.editMode && auditionOn()) {
      if (heldPads.has(key)) padOff(key);
      batch.pads.push({ key, note, play });
      stageSoon();
      return;
    }
    play();
  });

  // ---- Handlers: transport ---------------------------------------------------------------------------------
  const TO = enums.TransportOp;
  const taps = [];
  let preview = null;
  function setTempo(bpm, text) {
    const value = Number(clamp(Number(bpm), 20, 400).toFixed(2));
    if (value === Number(P().bpm)) return true;
    return edit(text, p => { p.bpm = value; }, { key: 'tempo', gesture: 1 });
  }
  async function stopFirst() {
    if (!st().playing && !A().pendingPlayback && !A().stoppingPlayback) return true;
    await S().perform('stop');
    return !st().playing;
  }
  async function playPattern(row, loop = null) {
    if (!(await stopFirst())) return false;
    const pat = activePattern();
    if (st().playbackMode !== 'pattern') A().setPlaybackMode('pattern');
    if (loop) st().patternLoop = { pattern: pat.id, start: loop[0], end: loop[1] };
    const selection = { mode: 'pattern', sequence: clamp(Math.floor(st().sequence) || 0, 0, Math.max(0, P().sequence.length - 1)), pattern: pat,
      row: clamp(Math.round(row) || 0, 0, pat.length - 1) };
    return A().togglePlay(undefined, selection);
  }
  /* PLAY_PATTERN arg -1 (firmware 0.1.1: Play on other screens): from the cursor row, the device's last pattern cursor
     when it is on the active pattern, else the app's; Config "Play from" = Pattern start: row 0. */
  function playFromRow() {
    if (prefs.playFrom === 'start') return 0;
    const c = device.cursor, pat = activePattern();
    return c && (c.patternId === pat.id || c.patternId === NONE16) ? c.row : Number(st().row) || 0;
  }
  /* STOP pauses where playback is: the app's Stop (panic) puts its cursor on row 0, so the row is put back on the row
     playback stopped on (the device's CURSOR that follows its STOP, firmware 0.1.1, else the last playhead row).
     In edit (Rec) mode the cursor stays on the cell it is on (asked for by the owner, 5 Dec 2026).
     PT.holdCursor keeps the CURSOR_SET publisher (polyend-pattern.js) from sending the transient row 0. */
  async function deviceStop() {
    const state = st(), pat = activePattern(), status = state.status || {}, started = now();
    const playhead = state.playing && status.pattern === pat.id && Number.isInteger(status.row) && status.row >= 0 ? status.row : Number(state.row) || 0;
    PT.holdCursor = true;
    try { return await S().perform('stop'); } finally {
      const c = device.cursor;
      // In edit (Rec) mode the device's cursor is the cell being worked on, not the playhead (it does not ride it): Stop
      // leaves it there, whether or not the device reports it again.
      const mine = c && (c.patternId === pat.id || c.patternId === NONE16);
      const row = mine && (device.editMode || device.cursorAt >= started) ? c.row : playhead;
      if (st() === state && activePattern() === pat) state.row = clamp(row, 0, pat.length - 1);
      PT.holdCursor = false;
      refreshApp();
      soon();
    }
  }
  async function playSong(slot) {
    if (!(await stopFirst())) return false;
    const p = P(), sequence = clamp(slot < 0 ? Math.floor(st().sequence) || 0 : slot, 0, Math.max(0, p.sequence.length - 1));
    if (st().playbackMode !== 'song') A().setPlaybackMode('song');
    st().sequence = sequence;
    const pat = p.patterns.find(item => item.id === p.sequence[sequence]);
    if (!pat) { S().toast('That song slot has no pattern.', 'error'); return false; }
    return A().togglePlay(undefined, { mode: 'song', sequence, pattern: pat, row: 0 });
  }
  async function liveRecord(countIn) {
    if (st().playing) return S().setNoteRecording(true);
    if (countIn > 0) return S().recordWithCountIn(clamp(countIn, 1, 4));
    const armed = await S().setNoteRecording(true);
    if (!armed) return false;
    return S().perform('play');
  }
  function tapTempo() {
    const t = now();
    while (taps.length && t - taps[0] > 2000) taps.shift();
    taps.push(t);
    if (taps.length < 2) { toast('Tap tempo...', 'info', 900); return; }
    const intervals = taps.slice(1).map((at, i) => at - taps[i]).slice(-4), average = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    const bpm = clamp(Math.round(60000 / average * 10) / 10, 20, 400);
    setTempo(bpm, 'tap tempo');
  }
  // PREVIEW_SELECTION plays the rows once: playback stops when the playhead leaves them.
  hook('tick', () => {
    if (!preview) return;
    const status = st().status || {};
    if (now() - preview.at < 300) return;
    if (!st().playing) { preview = null; return; }
    if (status.pattern !== preview.pattern || status.row > preview.last || status.row < preview.first) { preview = null; S().perform('stop'); }
  });
  on('TRANSPORT_OP', msg => {
    switch (msg.op) {
      case TO.PLAY_PATTERN: return playPattern(msg.arg < 0 ? playFromRow() : msg.arg);
      case TO.PLAY_SONG: return playSong(msg.arg);
      case TO.STOP: preview = null; return deviceStop();
      case TO.LIVE_RECORD: deviceTake(); return liveRecord(msg.arg);
      case TO.PUNCH_IN: deviceTake(); return S().setNoteRecording(true);
      case TO.SET_BPM100: return setTempo(msg.arg / 100, 'tempo');
      case TO.BPM_DELTA10: return setTempo(Number(P().bpm || 120) + msg.arg / 10, 'tempo');
      case TO.TAP_TEMPO: return tapTempo();
      case TO.PLAY_SELECTION: {
        const pat = activePattern(), first = clamp(Math.min(msg.arg, msg.arg2), 0, pat.length - 1), last = clamp(Math.max(msg.arg, msg.arg2), 0, pat.length - 1);
        if (st().playing && st().playbackMode === 'pattern') {
          st().patternLoop = { pattern: pat.id, start: first, end: last };
          return S().request('transport.loop', { loop: S().patternLoopFor() }).catch(error => S().toast(error.message, 'error'));
        }
        return playPattern(first, [first, last]);
      }
      case TO.PREVIEW_SELECTION: {
        const pat = activePattern(), first = clamp(Math.min(msg.arg, msg.arg2), 0, pat.length - 1), last = clamp(Math.max(msg.arg, msg.arg2), 0, pat.length - 1);
        if (st().patternLoop?.pattern === pat.id) A().clearPatternLoop();
        return playPattern(first).then(started => { if (started !== false) preview = { pattern: pat.id, first, last, at: now() }; return started; });
      }
      case TO.METRONOME_TOGGLE: return labelled('metronome', () => S().perform('metronome'));
      case TO.PANIC:
        releasePads();
        S().stopHeld();
        return S().request('engine.panic').catch(error => S().toast(error.message, 'error'));
      default: console.warn?.(`Polyend: unknown transport op ${msg.op}`);
    }
  });

  // ---- Rec arms SuperTracker (Config "Rec arms SuperTracker", prefs.recArmsApp) ---------------------------------------
  /* The device's edit mode (Rec, CURSOR flags bit 0) switches the app's note recording with the app's own arm
     (setNoteRecording, as ⌘R): edit mode on arms it, so a MIDI keyboard (or the Mac keyboard) enters notes into the
     cursor step, chords as one step, and the cursor moves on by the edit step, as when armed on the Mac. Edit mode off
     disarms it again when the Tracker armed it. Only a change of the reported edit mode acts: a disarm on the Mac while
     edit mode is on stays until Rec is pressed again.
     While the Tracker holds the arm the record placement is the selected step, also while playing (editing in edit mode
     never live-records): state.recordPlacement is 'selected' in memory only (the stored preference, st.recordPlacement,
     is not written) and goes back when the Tracker's arm ends; a placement the user picks on the Mac meanwhile stays.
     Rec + Play (LIVE_RECORD, PUNCH_IN) hands the arm to the app at once, with the real placement: the edit-mode-off
     report that follows does not disarm, and what happens when playback stops is the app's (a Live playhead take
     disarms after its pass). A project load disarms in the app (a new arm session); while the Tracker holds the arm
     it is armed again. Session end, a new session and the setting switched off end the Tracker's arm.
     The other direction (protocol 1.2, firmware 0.1.2 and later: EDIT_MODE_SET; nothing is sent to older firmware):
     the Tracker's edit mode shows "armed for step input". An arm made on the Mac (not by the Tracker's Rec, not by a
     Rec + Play take on the Tracker) is step input while the transport is stopped, or while it plays with the record
     placement "selected step"; then the Tracker is put into edit mode (EDIT_MODE_SET 1) and, once it reports it, the
     arm is the Tracker's as if Rec had been pressed (placement override, Rec on the Tracker disarms). A Mac arm that
     plays with another placement is a live take: the Tracker leaves edit mode (EDIT_MODE_SET 0), the arm and its
     placement are the app's, and it enters edit mode again when the transport stops while still armed. A disarm on
     the Mac takes the Tracker out of edit mode (EDIT_MODE_SET 0), whoever armed. A change the Tracker's own CURSOR
     caused is never sent back, and a Rec + Play take started on the Tracker gets no EDIT_MODE_SET. */
  const recArm = { edit: false, owned: false, placement: null, session: 0,
    mac: false, armed: false, sent: null, deviceTake: false, takePlayed: false, takeAt: 0 };
  const recArmOn = () => prefs.recArmsApp !== false;
  function placementShown() {
    try { A().updateTransport?.(); } catch { /* no transport UI */ }
    refreshApp();
  }
  function restorePlacement() {
    if (recArm.owned || recArm.placement === null) return;
    const before = recArm.placement;
    recArm.placement = null;
    if (st().recordPlacement === 'selected' && before !== 'selected') { st().recordPlacement = before; placementShown(); }
  }
  function trackerArm() {
    if (recArm.placement === null) {
      recArm.placement = st().recordPlacement;
      if (recArm.placement !== 'selected') { st().recordPlacement = 'selected'; placementShown(); }
    }
    recArm.owned = true;
    recArm.session = A().recordArmSession;
    // PROJECT / TRACKS show the arm once the host confirmed it.
    return Promise.resolve(S().setNoteRecording(true)).finally(soon);
  }
  function trackerRelease() {
    if (!recArm.owned) { restorePlacement(); return; }
    recArm.owned = false;
    // The placement goes back once the disarm is through (no note between them lands at the playhead).
    Promise.resolve(S().setNoteRecording(false)).catch(() => {}).then(() => { restorePlacement(); soon(); });
  }
  /** Rec + Play: the app records with its own placement from here on. */
  function handRecordToApp() { recArm.owned = false; restorePlacement(); }
  /** Rec + Play on the Tracker (LIVE_RECORD, PUNCH_IN): the arm that follows is the Tracker's take, not the Mac's. */
  function deviceTake() {
    handRecordToApp();
    Object.assign(recArm, { deviceTake: true, takePlayed: false, takeAt: now(), mac: false });
  }
  /** From the CURSOR handler (ui/polyend-pattern.js): the device's edit mode. */
  function followEditMode(on) {
    if (on === recArm.edit) return;
    recArm.edit = on;
    if (!recArmOn() || !session.connected || !P()) return;
    // An edit-mode-on report while the Mac's live take has asked for edit mode off: the old request's answer.
    if (on && recArm.mac && recArm.sent === false) return;
    if (on) { trackerArm(); return; }
    // After the messages of this batch: a LIVE_RECORD just before (Rec + Play) has taken the arm over.
    Promise.resolve().then(() => { if (!recArm.edit) trackerRelease(); });
  }
  /** The Config setting changed: off ends the Tracker's arm; on follows the edit mode the device reports now. */
  function recArmSetting() {
    if (!recArmOn()) { trackerRelease(); return; }
    if (recArm.edit && session.connected && P() && !recArm.owned) trackerArm();
  }
  function endTrackerArm() {
    recArm.edit = false;
    // The next tick sees an arm that is already there as made on the Mac (the Tracker shows it once connected).
    Object.assign(recArm, { mac: false, armed: false, sent: null, deviceTake: false });
    trackerRelease();
  }
  hook('end', endTrackerArm);
  hook('session', fresh => { if (fresh) endTrackerArm(); });
  /** Firmware that keeps writing edit-mode pads while the app is armed (0.1.2, protocol 1.2): no host write. */
  function fwAtLeast(major, minor, patch) {
    // The leading x.y.z only: "0.1.8-plus" and "0.1.8-mini" are 0.1.8.
    const parts = fwVersionParts(session.device?.fwVersion);
    if (!parts) return false;
    const v = parts.numbers, want = [major, minor, patch];
    for (let i = 0; i < 3; i++) if (v[i] !== want[i]) return v[i] > want[i];
    return true;
  }
  const protoMinor = () => Number(session.device?.protoMinor) || 0;
  const devicePadsWrite = () => protoMinor() >= 2 || fwAtLeast(0, 1, 2);
  /** Firmware 0.1.2 keeps a CURSOR_SET that came while another screen showed (ui/polyend-pattern.js "Back on the Pattern screen"). */
  const deviceKeepsCursorSet = devicePadsWrite;
  const deviceEditModeSet = () => protoMinor() >= 2;
  /** The Pattern screen's overview (firmware 0.1.6, protocol 1.5): VIEW_OVERVIEW -> PATTERN_HITS (ui/polyend-pattern.js). */
  const deviceOverview = () => protoMinor() >= 5;
  /** Firmware 0.1.7 (protocol 1.6) shows the notes in the overview: VIEW_OVERVIEW -> PATTERN_NOTES instead. */
  const deviceOverviewNotes = () => protoMinor() >= 6;
  const appArmed = () => !!(st().recording || A().recordArmDesired);
  const userPlacement = () => (recArm.placement !== null ? recArm.placement : st().recordPlacement);
  /** Armed for step input: stopped, or playing with the "selected step" placement. */
  const stepInput = () => !st().playing || userPlacement() === 'selected';
  function sendEditMode(on) { recArm.sent = on; send('EDIT_MODE_SET', { on: on ? 1 : 0 }); }
  // Registered before the Tracker-arm tick below: a project load's disarm is still recognisable here.
  hook('tick', () => {
    if (!P()) return;
    const armed = appArmed(), was = recArm.armed;
    recArm.armed = armed;
    if (recArm.deviceTake) {
      if (st().playing) recArm.takePlayed = true;
      else if (recArm.takePlayed || now() - recArm.takeAt > 3000) recArm.deviceTake = false;
    }
    if (!recArmOn() || !session.connected || !deviceEditModeSet()) { recArm.mac = false; return; }
    if (!armed) {
      if (!was) return;
      const reload = recArm.owned && recArm.edit && A().recordArmSession !== recArm.session;
      if (reload) return;                                       // the Tracker-arm tick arms the new song again
      recArm.mac = false;
      // Disarmed on the Mac while the Tracker is in edit mode (a disarm its Rec caused comes after edit mode off).
      if (recArm.edit && recArm.sent !== false) sendEditMode(false);
      else recArm.sent = null;
      return;
    }
    // Armed, and not by the Tracker: not by its edit mode (reported on, unless that is the answer to our "off" still
    // on its way), not by its Rec + Play take.
    if (!was && !recArm.owned && !recArm.deviceTake && !(recArm.edit && recArm.sent !== false)) { recArm.mac = true; recArm.sent = null; }
    if (!recArm.mac) return;
    const want = stepInput();
    if (want === recArm.sent || (recArm.sent === null && want === recArm.edit)) return;
    // A live take on the Mac: the arm and its placement are the app's from here on.
    if (!want) handRecordToApp();
    sendEditMode(want);
  });
  hook('tick', () => {
    if (!recArm.owned) return;
    const app = A();
    if (st().recording || app.recordArmDesired) return;
    if (app.recordArmSession !== recArm.session && recArm.edit && recArmOn()) {
      // Another song (the app disarms on a load): the device is still in edit mode.
      recArm.session = app.recordArmSession;
      S().setNoteRecording(true);
      return;
    }
    // Disarmed on the Mac (or the arm was refused): not armed again until Rec toggles edit mode.
    recArm.owned = false;
    restorePlacement();
  });

  // ---- Handlers: instruments, commands, screens --------------------------------------------------------------
  const IO = enums.InstrumentOp;
  on('INSTRUMENT_OP', msg => {
    const p = P(), count = p.instruments.length;
    const index = msg.instrument === NONE16 ? st().instrument : msg.instrument;
    switch (msg.op) {
      case IO.SELECT: if (p.instruments[index]) S().selectInstrument(index); return;
      case IO.SELECT_DELTA: S().selectInstrument(clamp(st().instrument + msg.arg, 0, count - 1)); return;
      case IO.RENAME: {
        const name = String(msg.text || '').trim();
        if (!p.instruments[index] || !name) return;
        edit('rename instrument', q => { q.instruments[index].name = name; });
        return;
      }
      case IO.DELETE:
        if (!p.instruments[index]) return;
        st().instrument = index;
        return labelled('remove instrument', () => A().removeInstrument());
      case IO.CREATE: return labelled('add instrument', () => A().addInstrument());
      case IO.ASSIGN_TO_TRACK:
        if (!p.instruments[index]) return;
        st().instrument = index;
        return labelled('assign instrument', () => S().perform('assignInstrument'));
      default: console.warn?.(`Polyend: unknown instrument op ${msg.op}`);
    }
  });
  on('COMMAND', msg => {
    const id = String(msg.id || '');
    if (!(S().commands || []).some(command => command[0] === id) && !A().hasCommand?.(id)) { toast(`Unknown command: ${id}`, 'error'); return; }
    return S().perform(id);
  });
  const SC = enums.Screen;
  const SCREEN_VIEWS = {
    [SC.PATTERN]: 'pattern', [SC.SONG]: 'song', [SC.INSTRUMENT]: 'instrument', [SC.SAMPLE_PLAYBACK]: 'instrument', [SC.SAMPLE_EDITOR]: 'instrument',
    [SC.SAMPLE_RECORDER]: 'instrument', [SC.SAMPLE_LOADER]: 'browser', [SC.MASTER]: 'mixer'
  };
  on('SCREEN', msg => {
    device.screen = msg.screen; device.screenFlags = msg.flags;
    const view = SCREEN_VIEWS[msg.screen];
    if (prefs.followDevice && view && st().view !== view && !st().modal) S().setView(view);
    runHooks('screen', msg);
  });
  on('DIALOG_REPLY', msg => {
    const pending = pendingDialogs.get(msg.id);
    if (!pending) return;
    pendingDialogs.delete(msg.id);
    pending.resolve(pending.kind === 'text' ? { slot: msg.slot, text: '' } : msg.slot);
  });
  on('TEXT_RESULT', msg => {
    const pending = pendingDialogs.get(msg.id);
    if (!pending) return;
    pendingDialogs.delete(msg.id);
    pending.resolve(pending.kind === 'text' ? { slot: msg.slot, text: msg.text } : msg.slot);
  });
  const errorName = code => Object.keys(enums.ErrorCode).find(name => enums.ErrorCode[name] === code) || code;
  on('ERROR', msg => console.warn?.(`Polyend device error ${errorName(msg.code)} (message ${msg.msgId}, detail ${msg.detail})`));
  on('RESYNC', () => { console.warn?.('Polyend device asked for a resync'); resync(); });
  on('LOG', msg => console.info?.(`Polyend device log [${msg.level}]: ${msg.text}`));
  on('BYE', msg => console.info?.(`Polyend device said bye (${msg.reason})`));

  installToastMirror();

  Object.assign(PT, {
    proto, enums, S, st, P, A, clamp, clone, now, NONE16, NONE8, LABEL, label, prefs, savePrefs, padOctave, session, device,
    on, send, resource, invalidate, tick, soon, receive, status, projectLoaded, resync, hook, payloadLimit, chunks,
    edit, gesture, labelled, gestures, publishNow, publishStats: pub, refreshApp, toast, progress, hideToast, mirrorToast, unmirrored, dialog, closeDialog, textInput,
    activePattern, patternById, projectStamp, padNotes, instrumentKind, releasePads, auditionEdit, stopAudition, auditionOn,
    followEditMode, recArmSetting, recArm, devicePadsWrite, deviceEditModeSet, deviceKeepsCursorSet, deviceOverview, deviceOverviewNotes, fwAtLeast, fwVersionParts, modelOfVersion, MODELS, deviceKeys, deviceHasPads, deviceHasLeds, get editGeneration() { return editGeneration; }, GESTURE_MS
  });
})();
