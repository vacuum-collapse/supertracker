/* Commands: views, session files, dialogs and app-level panels. */
(function () {
  'use strict';

  const app = window.STApp;
  const {
    state, mutate, setView, textPrompt, projectAction, midiFileAction, showHelp, openPalette, showSettings, showExport,
    browseNKS, CONTROL_COMMANDS, clickControl, defineCommand, defineCommands, definePrefixCommand
  } = app;

  // The guide of the installed release (its tag, v<x.y.z>); an unknown or unreleased version (0.3.0-dev,
  // "browser preview") gets the guide on main.
  const REPO = 'https://github.com/vacuum-collapse/supertracker';
  const userGuideURL = version => `${REPO}/blob/${/^\d+\.\d+\.\d+$/.test(String(version ?? '')) ? 'v' + version : 'main'}/docs/USER_GUIDE.md`;
  const ISSUES = `${REPO}/issues`;

  definePrefixCommand('view:', command => setView(command.slice(5)));

  // Commands that focus or click a control of a view (the catalogue lists view and selector).
  for (const [name, control] of Object.entries(CONTROL_COMMANDS)) defineCommand(name, command => clickControl(command, ...control));

  const renameProject = () => textPrompt('Session name', state.project.name, name => mutate('rename project', p => p.name = name));

  /* A song made before project format 3 keeps the step effect rules it was written under (project.stepEffects is
     'row'). This switches it to the one rule of every other song; Undo brings the old rules back. */
  async function stepEffectsHold() {
    if (state.project.stepEffects !== 'row') {
      app.toast('Step effects hold until the next note: on. This song already plays by that rule.');
      return true;
    }
    const go = await app.confirmChoice('Step effects hold until the next note: off for this song',
        'This song was made with an earlier SuperTracker and plays as it was saved: a Volume effect holds until the next Volume effect, '
        + 'pan, pitch, cutoff, resonance, the sends and plug-in parameters last one row. Switch it to the rule of new songs? '
        + 'A step effect then holds from its step until the next note of its track. The song may sound different; Undo switches back.', 'Switch this song');
    if (!go) return false;
    mutate('step effects hold until the next note', p => { delete p.stepEffects; });
    app.toast('Step effects hold until the next note: on');
    return true;
  }

  defineCommands({
    new: projectAction,
    open: projectAction,
    save: projectAction,
    saveAs: projectAction,
    demo: () => projectAction('demo'),
    // A new session whose first instrument sounds at once (the wavetable synth on a saw wave).
    startSynth: () => projectAction('synth'),
    openRecent: () => window.STWelcome?.showRecent?.() ?? false,
    // The web pages open in the default browser (app.external takes web links only).
    userGuide: () => app.request('app.external', { url: userGuideURL(state.version) }).catch(error => app.toast(error.message, 'error')),
    reportProblem: () => app.request('app.external', { url: ISSUES }).catch(error => app.toast(error.message, 'error')),
    renameProject,
    stepEffectsHold,
    importMIDI: () => midiFileAction(true),
    exportMIDI: () => midiFileAction(false),
    export: () => showExport(),

    palette: () => openPalette(),
    settings: () => showSettings(),
    help: () => showHelp(),
    browseNKS: command => browseNKS(command === 'browseNKS' ? 'instrument' : 'effect'),
    browseNKSEffects: command => browseNKS(command === 'browseNKS' ? 'instrument' : 'effect')
  });

  Object.assign(app, { userGuideURL });
})();
