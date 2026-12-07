/* Polyend Tracker controller: native events, palette commands, the settings section and the public window.STPolyend.
   Off by default: one checkbox, Settings → "Polyend Tracker controller", turns it on
   (polyend.configure); the host then opens the device's USB serial port and reports polyend.status. */
(() => {
  'use strict';
  const PT = window.STPolyendParts;
  const { S, st, P, session, device, prefs, savePrefs } = PT;

  // ---- Native events --------------------------------------------------------------------------------------
  function event(type, payload = {}) {
    switch (type) {
      case 'polyend.status': PT.status(payload || {}); paintSettings(); return;
      case 'polyend.firmware': firmwareEvent(payload || {}); return;
      case 'polyend.importProgress': window.STPolyendImport?.progress(payload || {}); return;
      case 'polyend.frames':
        // Frames of an earlier link session describe a device cache that no longer exists.
        if (payload?.session !== undefined && session.id !== null && payload.session !== session.id) return;
        if (!session.connected) return;
        PT.receive(Array.isArray(payload?.frames) ? payload.frames : []);
        return;
      case 'status': if (session.connected) PT.soon(); return;
      case 'project.loaded': if (P()) PT.projectLoaded(payload || {}); return;
      default:
    }
  }
  async function request(command, payload = {}) {
    const status = await S().request(command, payload);
    if (status && typeof status === 'object') event('polyend.status', status);
    return status;
  }
  function describe() {
    if (!session.enabled) return 'Polyend Tracker support is off';
    if (session.state === 'updating') return 'The Polyend Tracker is updating its firmware';
    if (!session.connected) return session.error ? `Polyend Tracker not connected: ${session.error}` : 'No Polyend Tracker connected';
    const fw = session.device?.fwVersion ? ` · firmware ${session.device.fwVersion}${session.device.buildId ? ` (${session.device.buildId})` : ''}` : '';
    return `Polyend Tracker connected${session.port ? ` on ${session.port}` : ''}${session.modelName ? ` · ${session.modelName}` : ''}${fw}${session.modelNote ? ` · ${session.modelNote}` : ''}`;
  }
  function command(name) {
    const fail = error => { S().toast(`Polyend Tracker: ${error?.message || error}`, 'error'); return false; };
    switch (name) {
      case 'polyendConnect':
        if (!session.enabled) { S().toast('Polyend Tracker support is off. Turn it on in Settings first.', 'error'); return true; }
        return request('polyend.connect').then(status => { S().toast(status?.connected ? describe() : status?.error || 'No Polyend Tracker found. Connect it with USB and try again.', status?.connected ? 'info' : 'error'); return true; }, fail);
      case 'polyendDisconnect':
        return request('polyend.disconnect').then(() => { S().toast('Polyend Tracker disconnected'); return true; }, fail);
      case 'polyendStatus':
        return request('polyend.status').then(() => { S().toast(describe()); return true; }, fail);
      case 'polyendFirmwareUpdate': return askFirmware().then(() => true, fail);
      default: return false;
    }
  }

  // ---- Firmware update over USB (polyend.firmwareUpdate, firmware 0.1.1 and later) ----------------------------
  // The host sends the .ptf to the Tracker's card and starts its stock update; polyend.firmware reports the progress
  // as a toast in the app. Nothing is mirrored to the device: it shows its own progress screen.
  // recent: the last events with their number (an event can arrive before the reply to polyend.firmwareUpdate).
  const firmware = { active: null, waiters: [], seq: 0, recent: [] };
  const FINAL = { store: ['done', 'error', 'cancelled'], flash: ['flashing', 'done', 'error', 'cancelled'] };
  const IDLE_MS = 120000;
  function firmwareToast(text, type = 'info') {
    PT.unmirrored.add(text);
    if (PT.unmirrored.size > 64) PT.unmirrored.delete(PT.unmirrored.values().next().value);
    S().toast(text, type);
  }
  function firmwareText(event) {
    const name = event.name || 'the firmware';
    switch (event.state) {
      case 'sending': return `Sending firmware to the Tracker… ${Math.max(0, Math.min(100, Math.round(Number(event.percent) || 0)))}%`;
      case 'verifying': return 'The Tracker is checking the firmware…';
      case 'stored': return event.flash === false ? `${name} is on the Tracker's card` : 'Firmware stored. The Tracker starts its update in 5 seconds (any key on the Tracker cancels)…';
      case 'flashing': return 'The Tracker is updating…';
      case 'cancelled': return event.reason || 'Firmware update cancelled';
      case 'done': {
        if (event.flash === false || !event.device) return `${name} is stored in /Firmware/ on the Tracker's card`;
        const version = event.device.fwVersion || '?', build = event.device.buildId ? ` (${event.device.buildId})` : '';
        return `Tracker firmware updated to ${version}${build}`;
      }
      case 'error': return `Tracker firmware update failed: ${event.error || 'unknown error'}`;
      default: return '';
    }
  }
  function firmwareEvent(event) {
    firmware.recent.push({ seq: ++firmware.seq, event });
    if (firmware.recent.length > 32) firmware.recent.shift();
    const text = firmwareText(event);
    if (text) firmwareToast(text, event.state === 'error' ? 'error' : 'info');
    firmware.active = ['done', 'error', 'cancelled'].includes(event.state) ? null : { ...event };
    for (const waiter of [...firmware.waiters]) {
      if (waiter.name && event.name && waiter.name !== event.name) continue;
      waiter.touch();
      if (!FINAL[waiter.flash ? 'flash' : 'store'].includes(event.state)) continue;
      firmware.waiters.splice(firmware.waiters.indexOf(waiter), 1);
      waiter.settle(event);
    }
    paintSettings();
  }
  /** Sends a firmware file (or the newest controller firmware for the connected model in a folder: PolyendTracker_STC_*.ptf,
      TrackerPlus_STC_*.ptf or TrackerMini_STC_*.ptf; no path: the polyend.firmwareDir setting) to the Tracker. The host
      refuses a file named for another Tracker than the connected one. Resolves when the file is stored (flash false) or the Tracker reported that it starts its update,
      or the update was cancelled: { started, name, size, path, state, sent, total, percent, reason?, device? }; rejects
      with the reason when it fails. */
  async function updateFirmware({ path, flash } = {}) {
    const payload = {};
    if (path !== undefined && path !== null && String(path).trim()) payload.path = String(path).trim();
    if (flash !== undefined) payload.flash = flash !== false;
    const mark = firmware.seq;
    const started = await S().request('polyend.firmwareUpdate', payload);
    const wantsFlash = payload.flash !== false;
    const early = firmware.recent.filter(entry => entry.seq > mark && entry.event.name === started?.name).map(entry => entry.event);
    if (!early.length) {
      firmware.active = { state: 'sending', name: started?.name, flash: wantsFlash, sent: 0, total: started?.size || 0, percent: 0 };
      firmwareToast(firmwareText(firmware.active));
      paintSettings();
    }
    return new Promise((resolve, reject) => {
      let timer = null;
      const waiter = {
        name: started?.name, flash: wantsFlash,
        touch() { if (timer !== null) clearTimeout(timer); timer = setTimeout(() => { remove(); reject(new Error('The host reported no progress of the firmware transfer for two minutes.')); }, IDLE_MS); },
        settle(event) {
          if (timer !== null) clearTimeout(timer);
          const { state, sent, total, percent, reason, device, error } = event;
          // The event's toast already told the user.
          if (state === 'error') reject(Object.assign(new Error(error || 'The firmware update failed.'), { reported: true }));
          else resolve({ ...started, state, sent, total, percent, ...(reason ? { reason } : {}), ...(device ? { device } : {}) });
        }
      };
      const remove = () => { const index = firmware.waiters.indexOf(waiter); if (index >= 0) firmware.waiters.splice(index, 1); };
      const final = early.find(event => FINAL[wantsFlash ? 'flash' : 'store'].includes(event.state));
      if (final) { waiter.settle(final); return; }
      firmware.waiters.push(waiter);
      waiter.touch();
    });
  }
  /** The palette command and the settings button: ask for the file (or folder), then start the update. */
  async function askFirmware() {
    if (!session.enabled) { S().toast('Polyend Tracker support is off. Turn it on in Settings first.', 'error'); return; }
    if (!session.connected) { S().toast('Connect the Polyend Tracker with USB first (it needs controller firmware 0.1.1 or later).', 'error'); return; }
    if (firmware.active) { S().toast('A firmware update is already running.', 'error'); return; }
    // The host has no open panel for .ptf files (only dialog.openSample for audio), so the path is typed.
    const image = { plus: 'TrackerPlus_STC_', mini: 'TrackerMini_STC_' }[session.model] || 'PolyendTracker_STC_';
    const path = await S().askText(`Firmware file (.ptf) or a folder with ${image}*.ptf`, prefs.firmwarePath || '', 'Update');
    if (!path) return;
    prefs.firmwarePath = path; savePrefs();
    updateFirmware({ path }).catch(error => { if (!error?.reported) S().toast(`Polyend Tracker: ${error?.message || error}`, 'error'); });
  }

  // ---- Settings -------------------------------------------------------------------------------------------
  // Where the controller firmware is published (a fork of polyend/tracker-ce): the .ptf is under Releases.
  const FIRMWARE_URL = 'github.com/vacuum-collapse/supertracker-polyend-firmware';
  // Which Trackers: the Original is the one in daily use; the other two builds never ran on real hardware.
  const TESTED = 'Original Tracker: used daily. Tracker+ and Tracker Mini: firmware tested in emulation only, untested on real hardware.';
  function noteText() {
    if (!session.enabled) return `Off. Needs a Polyend Tracker that runs the SuperTracker controller firmware, connected with USB. ${TESTED} `
        + `The firmware and how to install it: <code>${FIRMWARE_URL}</code>. Flash it from the SD card once; later updates go over USB from here.`;
    const d = session.device;
    if (session.state === 'updating') return 'The Tracker is updating its firmware; it reconnects when it has restarted.';
    if (!session.connected) return `${session.error ? S().escapeHTML(session.error) + ' · ' : ''}No Polyend Tracker connected. Connect a Polyend Tracker that runs the SuperTracker controller firmware with USB; it is found by itself. ${TESTED} Firmware: <code>${FIRMWARE_URL}</code>.`;
    const mini = session.model === 'mini', untested = session.model === 'plus' || mini;
    return `Connected${session.port ? ` on <code>${S().escapeHTML(session.port)}</code>` : ''}.`
        + (session.modelName ? ` Model: ${S().escapeHTML(session.modelName)}.` : '')
        + (session.modelNote ? ` ${S().escapeHTML(session.modelNote)}` : '')
        + (untested ? ` The ${S().escapeHTML(session.modelName || PT.MODELS[session.model].name)} firmware is tested in emulation only, not on real hardware.` : '')
        + (mini ? ' The Mini has no pads; its Device screen is on Shift + Menu.' : '')
        + (d ? ` Firmware ${S().escapeHTML(String(d.fwVersion || '?'))}${d.buildId ? ` (${S().escapeHTML(String(d.buildId))})` : ''}, protocol ${d.protoMajor ?? '?'}.${d.protoMinor ?? '?'}.` : '');
  }
  function settingsNote() {
    return `<div id="polyend-settings"><div class="eyebrow">Polyend Tracker controller</div>`
        + `<label class="row"><input type="checkbox" id="polyend-enabled" ${session.enabled ? 'checked' : ''}> Use a Polyend Tracker as controller</label>`
        + `<label class="row"><input type="checkbox" id="polyend-follow" ${prefs.followDevice ? 'checked' : ''}> Show the screen the device shows (Pattern, Song, Instrument, Mixer)</label>`
        + `<div class="notice info" id="polyend-settings-note">${noteText()}</div>`
        + `<div class="row"><button type="button" id="polyend-firmware" ${session.connected && !firmware.active ? '' : 'disabled'}>Update firmware…</button>`
        + ` <span class="muted">Sends a .ptf to the Tracker's SD card over USB and starts its update (controller firmware 0.1.1 and later).</span></div></div>`;
  }
  function paintSettings() {
    const box = typeof document !== 'undefined' && document.getElementById?.('polyend-enabled');
    const note = typeof document !== 'undefined' && document.getElementById?.('polyend-settings-note');
    if (box && !box.disabled) box.checked = !!session.enabled;
    if (note) note.innerHTML = noteText();
    const button = typeof document !== 'undefined' && document.getElementById?.('polyend-firmware');
    if (button) button.disabled = !session.connected || !!firmware.active;
  }
  function bindSettings() {
    const box = document.getElementById?.('polyend-enabled'), follow = document.getElementById?.('polyend-follow');
    if (follow) follow.onchange = () => { prefs.followDevice = !!follow.checked; savePrefs(); };
    const update = document.getElementById?.('polyend-firmware');
    if (update) update.onclick = () => { askFirmware().catch(error => S().toast(`Polyend Tracker: ${error?.message || error}`, 'error')); };
    if (!box) return;
    box.onchange = async () => {
      const enabled = box.checked; box.disabled = true;
      try {
        await request('polyend.configure', { enabled });
        S().toast(enabled ? 'Polyend Tracker support turned on' : 'Polyend Tracker support turned off');
      } catch (error) { box.checked = !enabled; S().toast(`Could not change Polyend Tracker support: ${error.message}`, 'error'); }
      finally { box.disabled = false; paintSettings(); }
    };
    if (st()?.native) request('polyend.status').catch(() => {});
  }

  window.STPolyend = {
    event, command, settingsNote, bindSettings, describe, updateFirmware,
    get firmware() { return firmware.active ? { ...firmware.active } : null; },
    get state() { return { session, device, prefs, view: PT.patternView }; },
    // Edits are applied at once (nothing is held back), so save and undo never wait for the controller.
    hasPendingEdits: false,
    get editGeneration() { return PT.editGeneration; },
    parts: PT
  };
  window.STPendingEdits?.register('polyend', { order: 55, hasPending: () => false, generation: () => PT.editGeneration });
  // The host's current state at start-up (it also sends polyend.status when it changes).
  if (st()?.native) setTimeout(() => { request('polyend.status').catch(() => {}); }, 0);
})();
