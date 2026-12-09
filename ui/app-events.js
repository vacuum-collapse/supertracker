/* Host events: everything the host pushes to the page arrives in window.nativeEvent()
   (app-bridge.js hands it the events host-transport.js receives). */
(function () {
  'use strict';

  const app = window.STApp;
  const {
    $, state, receiveSampleMetadata, toast, refresh, receiveNoteRecordingStatus,
    updateTransport, receiveCountInStatus, updatePlayhead, pianoHighlight, projectAction,
    perform, receiveAcknowledgedMIDI, endRecordTake
  } = app;
  // Native menu items arrive here only when the web keyboard handler left the key alone (or from a mouse pick).
  const MODAL_MENU_COMMANDS = new Set(['undo', 'redo', 'selectAll', 'stop', 'save', 'saveAs']);

  /* Files the project refers to that could not be loaded. The host reports each one as its own event (an
     instrument's sample, a clip's file), in a burst after a project is opened; one notice names them all,
     because a toast per event shows only the last one (the clip files, never the instrument's sample). */
  const mediaProblems = { samples: [], clips: [], timer: null };
  function mediaProblem(kind, payload = {}) {
    const fileName = window.STUtil.fileName(payload.path);
    const instrument = state.project?.instruments?.[payload.instrument];
    const entry = kind === 'sample'
        ? { name: fileName || 'a sample', owner: instrument?.name || (Number.isInteger(payload.instrument) ? `Instrument ${payload.instrument + 1}` : ''), error: payload.error || payload.message }
        : { name: fileName || 'a clip file', error: payload.error };
    const list = kind === 'sample' ? mediaProblems.samples : mediaProblems.clips;
    if (!list.some(item => item.name === entry.name && item.owner === entry.owner)) list.push(entry);
    clearTimeout(mediaProblems.timer);
    mediaProblems.timer = setTimeout(() => {
      const { samples, clips } = mediaProblems;
      mediaProblems.samples = []; mediaProblems.clips = []; mediaProblems.timer = null;
      const total = samples.length + clips.length;
      if (!total) return;
      // One file: the host's own words say what is wrong with it.
      if (total === 1) {
        const only = samples[0] || clips[0];
        toast(only.error || (samples.length ? 'A referenced sample could not be loaded' : 'An audio clip could not be loaded.'), 'error');
        return;
      }
      const names = (items, label) => items.length
          ? `${items.length} ${label}${items.length === 1 ? '' : 's'} (${items.slice(0, 3).map(item => item.owner ? `${item.owner}: ${item.name}` : item.name).join(', ')}${items.length > 3 ? ', …' : ''})`
          : '';
      toast(`Missing media: ${[names(samples, 'instrument sample'), names(clips, 'audio clip file')].filter(Boolean).join(' and ')} could not be loaded. `
          + 'File › Relink Missing Media… finds moved files.', 'error');
    }, 250);
  }
  app.mediaProblem = mediaProblem;

  window.nativeEvent = function (event) {
    if (typeof event === 'string') {
      try {
        event = JSON.parse(event);
      } catch {
        return;
      }
    }
    const { type, payload = {} } = event;
    // An operation in flight (an instrument edit, a render) claims the events that belong to it.
    if (window.STNativeEvents.consume(type, payload)) return;
    window.STPadController?.event?.(type, payload);
    window.STPolyend?.event?.(type, payload);
    window.STRecording?.event(type, payload);
    window.STExport?.event?.(type, payload);
    window.STFreeze?.event?.(type, payload);
    window.STNKSControls?.event(type, payload);
    if (type === 'sampler.playheads') { window.STSamplerPlayheads?.receive(payload); return; }
    if (type === 'status') {
      state.status = payload;
      if (!payload.playing) endRecordTake();
      receiveNoteRecordingStatus(payload);
      app.trackRecordPass(payload);
      state.lastStatusAt = Date.now();
      state.playing = !!payload.playing;
      receiveCountInStatus(payload);
      updateTransport();
      if (state.view === 'pattern') updatePlayhead(payload);
      window.STStudio?.event(type, payload);
      window.STClips?.event?.(type, payload);
    } else if (type === 'project.openRequested') {
      if (payload.path) {
        if (app.acceptingOpenRequests) {
          projectAction('open', payload.path);
        } else {
          app.queuedOpenPath = payload.path;
        }
      }
    } else if (type === 'app.quitRequested') {
      app.hostQuitRequested?.();
    } else if (type === 'error') {
      toast(payload.message || payload.error || 'Native operation failed', 'error');
    } else if (type === 'midi.note') {
      // A key the host records comes twice: when it is pressed (recordingPending) and when the audio thread has
      // placed it (recordingOnly, with the acknowledgement). Any other note is only shown on the keyboard.
      if (payload.recordingPending === true || payload.recordingOnly === true) receiveAcknowledgedMIDI(payload);
      if (payload.recordingOnly !== true) pianoHighlight(payload.note, payload.on !== false);
    } else if (type === 'command') {
      const name = payload.name || payload.command || payload.action;
      if (state.modal && !MODAL_MENU_COMMANDS.has(name)) {
        toast('Close the open dialog first.');
        $('.modal')?.contains(document.activeElement) || $('.modal input,.modal select,.modal button')?.focus();
      } else {
        perform(name);
      }
    } else if (type === 'sample.loaded') {
      receiveSampleMetadata(payload.instrument, payload.sample);
    } else if (type === 'sample.error') {
      mediaProblem('sample', payload);
    } else if (type === 'plugin.changed' && payload?.what === 'edited') {
      // The host saw a plug-in changed in its window: the session shows as edited (app-session.js).
      app.pluginEdited?.(payload);
    } else if (type === 'plugin.error') {
      const text = payload.error || payload.message || 'Plug-in could not be restored';
      // The review is open already: it is where the plug-in is restored, not a command to choose.
      toast(state.modal === 'plugin-recovery' && window.STPluginRecovery?.inDialog
        ? window.STPluginRecovery.inDialog(text).replace(/\.?$/, '. Restore it with Retry in this dialog.') : text, 'error');
    } else if (type === 'plugins.recovery') {
      // A plug-in stopped working while the project was open: offer the review (and Retry) at once,
      // unless another dialog is open; "Review interrupted plug-ins" shows the same report later.
      if (!state.modal && payload?.suspects?.some(item => item.requiresReview)) window.STPluginRecovery?.show(payload);
    } else if (type === 'audio.devices') {
      // Device restores, hot-plugs and live input changes: the mixer and Recording page show the current state.
      state.audio = { ...state.audio, ...payload };
      if (state.view === 'mixer' || state.view === 'recording') refresh();
    } else if (type === 'midi.status') {
      if (payload.devices) state.midi = payload.devices;
      if (payload.type === 'midiError') toast(payload.message, 'error');
    } else {
      window.STBrowser?.event(type, payload);
      window.STStudio?.event(type, payload);
      window.STClips?.event?.(type, payload);
      window.STMedia?.event?.(type, payload);
    }
  };
})();
