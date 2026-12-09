/* Session: save, open, new and replace the project (with unsaved-change prompts), accept a
   project from native, autosave and MIDI file import/export. */
(function () {
  'use strict';

  const app = window.STApp;
  const {
    $, $$, clone, esc, state, reconcileSampleMetadata, blankProject, demoProject, normalize, toast, request,
    waitForEffectMove, syncEngine, drainEngineSync, resetMIDIRoutePublication,
    adoptSavedMIDIRoute, refresh, setNoteRecording, updateTransport, readPerformance, stopHeld, openModal,
    closeModal, stableJSON
  } = app;
  let autosaveTimer;

  /* Takes recorded into the support folder's Recordings that nothing holds any more (undone, cancelled or
     never loaded) are removed by the host. It is told what the interface still holds: the project, the
     undo and redo history, and a take that waits to be loaded. Called after a save and when the session
     is replaced; the host does it once more when it quits. */
  function cleanRecordings() {
    if (!state.native || !state.project) return;
    try {
      const keep = new Set();
      for (const project of [state.project, ...state.undo.map(entry => entry.project), ...state.redo.map(entry => entry.project)]) {
        if (!project) continue;
        const text = JSON.stringify([project.instruments, project.audioClips]) || '';
        for (const match of text.matchAll(/"((?:[^"\\]|\\.)*\/Recordings\/(?:[^"\\]|\\.)*)"/g)) {
          try { keep.add(JSON.parse('"' + match[1] + '"')); } catch {}
        }
      }
      const waiting = window.STRecording?.lastRecording?.path;
      if (waiting) keep.add(waiting);
      request('audio.cleanRecordings', { keep: [...keep] }).catch(() => {});
    } catch {}
  }

  function acceptProject(p) {
    resetMIDIRoutePublication();
    app.pendingPlayback = null;
    app.stoppingPlayback = null;
    app.queuedPlayback = null;
    state.countIn = null;
    state.playbackMode = 'pattern';
    state.sequence = 0;
    stopHeld();
    app.liveRecordGroups.clear();
    request('transport.stop').catch(() => {});
    state.playing = false;
    setNoteRecording(false, { newSession: true });
    state.status = {};
    state.project = normalize(p);
    app.startupPending = false;
    readPerformance(state.project);
    state.track = 0;
    state.instrument = state.project.tracks[0].instrument;
    state.row = 0;
    state.column = 0;
    state.noteColumn = 0;
    // The selection anchor and the pattern loop belong to the session that was replaced.
    state.selection = null;
    state.patternLoop = null;
    state.undo = [];
    state.redo = [];
    state.dirty = false;
    reconcileSampleMetadata();
    window.STRecording?.sessionReplaced?.();
    window.STStudio?.event('project.loaded', {});
    window.STNKSControls?.event('project.loaded', {});
    window.STPadController?.event?.('project.loaded', {});
    window.STPolyend?.event?.('project.loaded', {});
    refresh();
    syncEngine();
    cleanRecordings();
  }

  function scheduleAutosave(delay = 1000) { // one second after the last edit (1.8 s until 0.2.0: what a crash could lose)
    clearTimeout(autosaveTimer);
    autosaveTimer = setTimeout(async () => {
      // The boot placeholder is not the session: the recovery copy keeps the host's startup project.
      if (app.startupPending) return;
      const busy = () => window.STBusy.any(['lineInputs', 'saving', 'sessionDialog', 'export', 'instrumentEdits', 'kits']);
      if (busy()) {
        scheduleAutosave(1000);
        return;
      }
      const owner = state.project;
      await waitForEffectMove();
      if (state.project !== owner) return;
      if (busy()) {
        scheduleAutosave(1000);
        return;
      }
      try {
        const result = await request('project.autosave', { project: owner, dirty: !!state.dirty });
        if (result?.deferred && state.project === owner) scheduleAutosave(1000);
      } catch {}
    }, delay);
  }

  app.sessionTransition = false;
  app.savingProject = false;
  window.STBusy.register('saving', { active: () => app.savingProject, reason: 'Wait for the current save to finish.' });
  window.STBusy.register('sessionDialog', { active: () => app.sessionTransition, reason: 'Finish the current session dialog first.' });
  app.queuedOpenPath = null;
  app.acceptingOpenRequests = false;

  function settleRecordedAutomation(options = {}) {
    return window.STAutomationRecord?.finishPass?.(options) !== false;
  }

  /* Whether the plug-in states the host gives (`engine.snapshot`) hold an edit of the song's. Only a plug-in's state
     counts, never what the host measures of it (latency, tail time): and only a plug-in the host saw changed since
     its state was loaded or saved (`pluginsEdited`: a parameter set here or in its window, a preset, its word that
     its state changed while its window was open), as many plug-ins give a different state every time they are asked. */
  function pluginStateEdited(held, snapshot) {
    const edited = new Set(Array.isArray(snapshot?.pluginsEdited) ? snapshot.pluginsEdited : []);
    if (!edited.size) return false;
    return (snapshot.audioPlugins || []).some((plugin, index) => {
      if (!edited.has(plugin?.instanceID)) return false;
      const before = (held || []).find(item => item?.instanceID === plugin.instanceID) || held?.[index];
      return (before?.state ?? null) !== (plugin.state ?? null);
    });
  }

  /* A plug-in the host saw changed (`plugin.changed` {what: "edited"}: a knob turned in its window, a patch chosen
     there) shows the session as edited at once, when its state is no longer the song's. Checked a moment after the
     last report, one plug-in at a time. */
  const editChecks = new Map();
  function pluginEdited(payload) {
    const id = payload?.instanceID;
    if (!id) return;
    clearTimeout(editChecks.get(id));
    editChecks.set(id, setTimeout(() => {
      editChecks.delete(id);
      checkPluginEdit(payload).catch(() => {});
    }, 300));
  }
  async function checkPluginEdit(payload) {
    if (!state.native || !state.engineReady || app.startupPending) return;
    const owner = state.project,
      item = (owner.audioPlugins || []).find(plugin => plugin?.instanceID === payload.instanceID);
    if (!item) return;
    const read = await request('plugin.state', { owner: item.owner ?? payload.owner, kind: item.kind ?? payload.kind, slot: item.slot ?? payload.slot });
    if (state.project !== owner || typeof read?.state !== 'string' || read.state === item.state) return;
    item.state = read.state;
    state.dirty = true;
    updateTransport();
    scheduleAutosave();
  }

  async function captureNativeEdits(options = {}) {
    try {
      if (!options.kitEdit) await window.STKitGroups?.waitForIdle?.();
      if (!options.instrumentEdit) await window.STInstrumentEdits?.waitForIdle?.();
      if ((await window.STPadController?.flushEdits?.({
        nativeCapture: true,
        render: false,
        controllerEdit: options.controllerEdit
      })) === false) return false;
      if (!settleRecordedAutomation({ nativeCapture: true, render: false })) return false;
      if ((await window.STPendingEdits.flush()) === false) return false;
      const syncFailures = await drainEngineSync();
      if (!state.native || !state.engineReady) {
        if (syncFailures.length) throw syncFailures[0];
        return true;
      }
      if (syncFailures.length) throw syncFailures[0];
      if (!state.project.audioPlugins.length) return true;
      const owner = state.project,
        pluginsBefore = stableJSON(owner.audioPlugins),
        nativeEditGeneration = window.STPendingEdits.generation();
      const snapshot = await request('engine.snapshot');
      if (state.project !== owner) return false;
      if (window.STPendingEdits.generation() !== nativeEditGeneration
          || window.STPendingEdits.hasPending(options)) throw new Error('Recording input or plug-in controls changed during capture. Save again after the current edit finishes.');
      if (stableJSON(owner.audioPlugins) !== pluginsBefore) throw new Error('The plug-ins changed during capture. Retry after the current edit finishes.');
      if (!Array.isArray(snapshot?.audioPlugins)) throw new Error('The host returned no plug-in state.');
      const failed = snapshot.audioPlugins.find(plugin => plugin?.stateError);
      if (failed) throw new Error((failed.name || 'A plug-in') + ': ' + failed.stateError);
      if (stableJSON(owner.audioPlugins) !== stableJSON(snapshot.audioPlugins)) {
        if (pluginStateEdited(owner.audioPlugins, snapshot)) state.dirty = true;
        window.STNKSControls?.adoptPlugins?.(snapshot.audioPlugins);
        owner.audioPlugins = snapshot.audioPlugins;
        updateTransport();
      }
      return true;
    } catch (error) {
      toast('Could not capture current project edits: ' + error.message, 'error');
      state.dirty = true;
      return false;
    }
  }

  async function saveProject(action = 'save', path) {
    if (window.STBusy.refuse('save', ['lineInputs'])) return false;
    if (window.STBusy.refuse('save', ['export', 'saving'])) return false;
    const editOwner = state.project;
    if ((await window.STPadController?.flushEdits?.({ nativeCapture: true, render: false })) === false) return false;
    if (state.project !== editOwner || window.STBusy.refuse('save', ['saving'])) return false;
    app.savingProject = true;
    const owner = state.project;
    try {
      if ((await captureNativeEdits()) === false) return false;
      if (state.project !== owner) return false;
      const before = stableJSON(owner),
        nativeEditGeneration = window.STPendingEdits.generation(),
        result = await request('project.' + action, { project: clone(owner), ...(path ? { path } : {}) });
      if (result?.cancelled) return false;
      if (state.project !== owner) return false;
      if (stableJSON(owner) !== before
          || window.STPendingEdits.generation() !== nativeEditGeneration
          || window.STPendingEdits.hasPending()
          || window.STAutomationRecord?.hasPendingEdits
          || window.STBusy.isBusy('instrumentEdits')) {
        state.dirty = true;
        toast('Project saved. Newer edits remain unsaved.');
        updateTransport();
        return false;
      }
      app.startupPending = false;
      if (result?.project) {
        const saved = normalize(result.project);
        adoptSavedMIDIRoute(owner, saved);
        app.rebindSavedPluginParameterDialog(owner, saved);
        app.rebindSavedInputCaptures(owner, saved);
        if (result.saved === true) window.STNKSControls?.adoptSavedView?.(owner, saved);
        const samplePathsChanged = stableJSON(owner.instruments.map(inst => inst.samplePath)) !== stableJSON(saved.instruments.map(inst => inst.samplePath));
        const renamed = saved.name !== owner.name;
        state.project = saved;
        reconcileSampleMetadata();
        if (samplePathsChanged) syncEngine();
        // An unnamed session takes its file's name when it is first saved: show it.
        if (state.view === 'instrument' || renamed) refresh();
      }
      state.dirty = false;
      updateTransport();
      cleanRecordings();
      window.STWelcome?.rememberProject?.(result?.path);
      const savedMessage = 'Project saved' + (result?.path ? ' · ' + window.STUtil.fileName(result.path) : '');
      // The song is saved either way; a plug-in that could not give its state kept its last one.
      const pluginWarnings = Array.isArray(result?.pluginWarnings) ? result.pluginWarnings : [];
      const warnings = pluginWarnings.concat(result?.recoveryWarning ? ['Recovery copy could not be updated: ' + result.recoveryWarning] : []);
      toast(warnings.length ? savedMessage + '. ' + warnings.join(' ') : savedMessage, warnings.length ? 'error' : undefined);
      return true;
    } catch (error) {
      toast(error.message, 'error');
      return false;
    } finally {
      app.savingProject = false;
    }
  }

  async function confirmSessionReplacement(actionLabel) {
    if ((await captureNativeEdits()) === false) return false;
    if (!state.dirty) return true;
    return new Promise(resolve => {
      let settled = false;
      const finish = proceed => {
        if (settled) return;
        settled = true;
        app.modalDismiss = null;
        closeModal();
        resolve(proceed);
      };
      openModal(`Save changes to “${state.project.name}”?`, `<p class="muted" style="line-height:1.7">Save your current session before ${esc(actionLabel)}. Discard continues `
          + `without saving these changes.</p>`, '<button id="unsaved-cancel">Cancel</button><button id="unsaved-discard">Discard</button>'
          + '<button id="unsaved-save" class="primary">Save</button>', {
        kind: 'unsaved'
      });
      app.modalDismiss = () => {
        if (!settled) {
          settled = true;
          resolve(false);
        }
      };
      $('#unsaved-cancel').onclick = () => finish(false);
      // Truthy like Save, and distinguishable: quitting must also drop the recovery copy's edits.
      $('#unsaved-discard').onclick = () => finish('discard');
      $('#unsaved-save').onclick = async () => {
        for (const button of $$('.modal button')) button.disabled = true;
        const saved = await saveProject();
        finish(saved);
      };
      setTimeout(() => $('#unsaved-save')?.focus(), 0);
    });
  }

  async function replaceSession(label, operation) {
    if (window.STBusy.refuse('replace', ['templates', 'lineInputs', 'settings'])) return false;
    if (window.STBusy.refuse('replace', ['export', 'recording', 'sessionDialog'])) return false;
    app.sessionTransition = true;
    try {
      if (!(await confirmSessionReplacement(label))) return false;
      if (window.STBusy.refuse('replace', ['export', 'recording'])) return false;
      await operation();
      return true;
    } catch (error) {
      toast(error.message, 'error');
      return false;
    } finally {
      app.sessionTransition = false;
      if (app.queuedOpenPath) {
        const path = app.queuedOpenPath;
        app.queuedOpenPath = null;
        projectAction('open', path);
      }
    }
  }

  async function projectAction(action, path) {
    if (action === 'save' || action === 'saveAs') return saveProject(action, path);
    if (action === 'open' && window.STBusy.isBusy('sessionDialog')) {
      if (path) {
        app.queuedOpenPath = path;
      } else {
        window.STBusy.refuse('open', ['sessionDialog']);
      }
      return false;
    }
    if (action === 'new') return replaceSession('starting a new session', async () => {
      const result = await request('project.new', path ? { templateID: path } : {});
      acceptProject(result?.project || blankProject());
    });
    // A new session whose first instrument sounds at once: the built-in wavetable synth on a saw wave.
    if (action === 'synth') return replaceSession('starting a new session', async () => {
      await request('project.new', { blank: true });
      const project = blankProject();
      project.instruments[0] = app.wavetableInstrument(0, 'Synth 01', 'Saw');
      project.tracks[0].name = 'Synth 01';
      acceptProject(project);
      toast('A new session with a simple synth: play it with the computer keys (Keys on), or enter notes in the pattern.');
    });
    if (action === 'demo') return replaceSession('loading the demo', async () => {
      await request('project.new', { blank: true });
      acceptProject(demoProject());
    });
    if (action === 'open') return replaceSession('opening another project', async () => {
      const result = await request('project.open', { project: state.project, ...(path ? { path } : {}) });
      if (result?.cancelled) return;
      acceptProject(result.project || result);
      window.STWelcome?.rememberProject?.(result.path || path);
    });
    return false;
  }

  /** Why the host cannot quit right now: an operation that must finish or be cancelled first. */
  function quitBlocker() {
    if (app.savingProject || app.sessionTransition) return 'Wait for the current save or project change to finish before quitting.';
    if (window.STKits?.isBusy) return 'Wait for the kit change to finish before quitting.';
    if (window.STInstrumentEdits?.isBusy) return 'Wait for the instrument or sample change to finish before quitting.';
    if (window.STStudio?.isMovingEffect) return 'Wait for the effect move to finish before quitting.';
    if (window.STRouting?.isApplying) return 'Wait for the routing change to finish before quitting.';
    if (window.STTrackDuplicate?.isApplying) return 'Wait for the track duplication to finish before quitting.';
    if (window.STPadController?.hasPendingEdits) return 'Finish or retry the pending controller edit before quitting.';
    if (window.STAutomationRecord?.hasPendingEdits) return 'Finish or retry the pending automation take before quitting.';
    if (window.STInputCapture?.hasPendingEdits) return 'Wait for the pending input recording edge before quitting.';
    if (window.STNKSControls?.hasPendingEdits
        || window.STPluginParameters?.hasPendingEdits
        || window.STAgent?.hasPendingEdits) return 'Finish or retry the pending plug-in control edit before quitting.';
    if (window.STExport?.isBusy) return 'Finish or cancel the audio export before quitting.';
    if (window.STRecording?.isBusy || window.STRecording?.isRecording) return 'Finish the audio recording before quitting.';
    return null;
  }

  /** Commits controller and knob gestures that are still in flight, giving up after three seconds so a
      stale edit cannot keep the application from quitting. */
  async function flushEditsForQuit() {
    const work = (async () => {
      await window.STInstrumentEdits?.waitForIdle?.();
      await window.STKits?.waitForIdle?.();
      window.STPadController?.commitBursts?.({ nativeCapture: true, render: false });
      await window.STPadController?.flushEdits?.({ nativeCapture: true, render: false });
      window.STNKSControls?.controller?.finish?.();
      window.STAutomationRecord?.finishPass?.({ nativeCapture: true, render: false });
      await window.STNKSControls?.flushEdits?.();
      await window.STPluginParameters?.flushEdits?.();
      await window.STAgent?.flushEdits?.();
    })().catch(() => {});
    await Promise.race([work, new Promise(resolve => setTimeout(resolve, 3000))]);
  }

  /** The host asks whether it may quit (the window is closing): the `app.quitRequested` event. The page
      answers with `app.quitAnswer`: 'deciding' at once (it is alive), then 'stay' (an operation must
      finish, or the person cancelled) or 'proceed' with the final project, which the host secures in
      its recovery copy before it quits. AI control is suspended meanwhile (agent-api.js). */
  async function hostQuitRequested() {
    if (app.quitDecision) return;
    const answer = payload => request('app.quitAnswer', payload);
    // Staying reopens AI control, which is fenced while quitting is being decided (the host refuses new
    // requests from its side until it hears 'stay').
    const stay = (payload = {}) => {
      window.STAgent?.resumeAfterTermination?.();
      return answer({ state: 'stay', ...payload });
    };
    app.quitDecision = (async () => {
      await answer({ state: 'deciding' });
      // No further AI command starts; the one that is running gets three seconds to finish.
      const agentSettled = await (window.STAgent?.suspendForTermination?.(3000) ?? true);
      await flushEditsForQuit();
      const blocked = agentSettled ? quitBlocker()
        : 'An AI command is still running. Keep working and finish or cancel it before quitting.';
      if (blocked) {
        toast(blocked, 'error');
        await stay({ reason: blocked });
        return;
      }
      // Unsaved changes: Save, Discard or Cancel, exactly as before New and Open.
      app.sessionTransition = true;
      let proceed;
      try {
        proceed = await confirmSessionReplacement('quitting');
      } finally {
        app.sessionTransition = false;
      }
      if (!proceed) {
        await stay();
        return;
      }
      // Discard: the host drops the unsaved changes from its recovery copy too, so they are not back
      // at the next launch. Otherwise the final project goes along with whether it has unsaved changes:
      // this side knows (without it, a saved project could come back as edited).
      const project = proceed === 'discard' ? { discard: true }
        : app.startupPending ? {} : { project: clone(state.project), dirty: !!state.dirty };
      try {
        await answer({ state: 'proceed', ...project });
      } catch (error) {
        const quitAnyway = await app.confirmChoice('Your latest changes could not be secured',
            error.message + ' The last automatic recovery copy is kept either way.', 'Quit Anyway');
        await (quitAnyway ? answer({ state: 'proceed', force: true }) : stay());
      }
    })().catch(error => {
      window.STAgent?.resumeAfterTermination?.();
      toast(error.message, 'error');
    }).finally(() => {
      app.quitDecision = null;
    });
  }

  async function midiFileAction(importing) {
    const operation = async () => {
      const result = await request(importing ? 'project.importMIDI' : 'project.exportMIDI', importing ? {} : {
        project: state.project
      });
      if (result?.cancelled) return;
      if (importing && result?.project) acceptProject(result.project);
      if (result?.warnings?.length) {
        openModal(importing
            ? 'MIDI imported'
            : 'MIDI exported', `<div class="stack"><p>${esc((result.path && window.STUtil.fileName(result.path)) || 'MIDI file')}</p>`
            + `<div class="notice">${result.warnings.map(esc).join('<br>')}</div></div>`);
      } else {
        toast(importing ? 'MIDI file imported' : 'MIDI file exported');
      }
    };
    if (importing) return replaceSession('importing MIDI as a new session', operation);
    try {
      await operation();
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  Object.assign(app, {
    pluginEdited,
    acceptProject, scheduleAutosave, settleRecordedAutomation, captureNativeEdits, projectAction, replaceSession,
    midiFileAction, quitBlocker, flushEditsForQuit, hostQuitRequested
  });
})();
