/* Polyend Tracker controller: the Config screen (Config key; docs/polyend/PAGES.md section
   "The Config screen") on the page framework (ui/polyend-pages.js): the stock two-column menu in the MENU layout.

   - List 0 over buttons 0-1: the groups. List 1 over buttons 2-5: the selected group's items with their values
     (ItemFlags.VALUE, value in `right`). PAGE_TEXT: what the selected item does. Button 6 Back, 7 Enter.
   - Enter on a choice item: list 1 becomes the item's options (the current one CHECKED); the jog picks, Apply (7)
     sets it, Cancel (6) leaves it. Enter on a number item: a VALUE slot over buttons 2-5 that the jog turns live
     (one undo step per gesture, Shift fine); Apply (7) keeps it, Cancel (6) puts the old value back.
   - Only real settings of the app: project fields (undo steps "Tracker: ...") and the app's keyboard performance /
     view settings (not undo steps in the app either), the controller's own preferences, and read-only info. */
(() => {
  'use strict';
  const PT = window.STPolyendParts;
  const { enums, S, st, P, clamp, edit } = PT;
  const pages = PT.pages;
  const SC = enums.Screen, LAYOUT = enums.Layout, LF = enums.ListFlags, IF = enums.ItemFlags;
  const OFF_ON = [[false, 'Off'], [true, 'On']];
  const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const pct = v => String(Math.round(v * 100));

  // ---- Items --------------------------------------------------------------------------------------------------
  /* A choice item: { key, label, desc, options() -> [[value, label]], read(), write(value) } (write makes the edit).
     A number item: { key, label, desc, param } (a framework param over the project). Info: { key, label, desc, info() }. */
  const project = (undo, fn) => edit(undo, fn);
  function choice(key, label, desc, options, read, write) { return { key, label, desc, kind: 'choice', options, read, write }; }
  /** A project field as a choice: undoable, "Tracker: <undo>". */
  function field(key, label, desc, options, read, assign, undo) {
    return choice(key, label, desc, options, () => read(P()), value => project(undo, p => assign(p, value)));
  }
  function number(key, label, desc, spec) { return { key, label, desc, kind: 'number', param: pages.param({ key: `config:${key}`, label, ...spec }) }; }
  const info = (key, label, desc, value) => ({ key, label, desc, kind: 'info', info: value });
  /** The app's performance settings: as its own keyboard does (setPerformance: saved with the song, no undo step). */
  const perform = changes => { S().setPerformance(changes, false); PT.invalidate('PAD_MAP'); };
  const appState = (key, value) => { st()[key] = value; PT.refreshApp(); PT.invalidate('PROJECT'); PT.invalidate('PAD_MAP'); };

  function groups() {
    const app = S(), scales = Object.keys(app.scales || {}), names = app.scaleNames || {}, chords = app.chords || {}, sets = app.chordSets || [];
    const device = PT.session.device;
    // The keys of the firmware's Device screen: Shift + Config; on the Tracker Mini, which has no Config key, Shift + Menu.
    const keys = PT.deviceKeys();
    return [
      { name: 'Project', items: [
        number('tempo', 'Tempo', 'Song tempo in BPM.\nShift + jog: 0.1 BPM.', { min: 20, max: 400, step: 1, default: 120, format: v => `${v.toFixed(1)} BPM`, undo: 'tempo',
          read: p => Number(p.bpm) || 120, write: (p, v) => { p.bpm = v; } }),
        number('swing', 'Swing', 'Delays every second line by this share\n(0-75).', { min: 0, max: .75, step: .01, default: 0, format: pct, undo: 'swing',
          read: p => Number(p.swing || 0), write: (p, v) => { p.swing = v; } }),
        field('lpb', 'Lines per beat', 'Pattern lines in one beat:\nthe grid of tempo, swing and the metronome.',
          () => [1, 2, 3, 4, 6, 8, 12, 16].map(n => [n, String(n)]), p => Number(p.linesPerBeat) || 4, (p, v) => { p.linesPerBeat = v; }, 'lines per beat'),
        field('tsNum', 'Beats per bar', 'Time signature numerator.', () => Array.from({ length: 16 }, (_, i) => [i + 1, String(i + 1)]),
          p => Number(p.timeSignature?.numerator) || 4, (p, v) => { p.timeSignature = { ...(p.timeSignature || { denominator: 4 }), numerator: v }; }, 'time signature'),
        field('tsDen', 'Beat unit', 'Time signature denominator.', () => [2, 4, 8, 16].map(n => [n, String(n)]),
          p => Number(p.timeSignature?.denominator) || 4, (p, v) => { p.timeSignature = { ...(p.timeSignature || { numerator: 4 }), denominator: v }; }, 'time signature'),
        field('loopSong', 'Song loop', 'At the end of the song, play it again\nfrom the start.', () => OFF_ON, p => !!p.loopSong, (p, v) => { p.loopSong = v; }, 'loop song')
      ] },
      { name: 'Notes', items: [
        choice('scale', 'Scale', 'Scale of the pads and the keyboard.', () => scales.map(id => [id, names[id] || id]), () => st().scale, v => perform({ scale: v })),
        choice('root', 'Root note', 'Root of the scale.', () => NOTES.map((name, i) => [i, name]), () => Number(st().root) || 0, v => perform({ root: v })),
        choice('octave', 'Octave', 'Octave of the bottom row of pads.', () => Array.from({ length: 9 }, (_, i) => [i, String(i)]), () => PT.padOctave(),
          v => { PT.prefs.padOctave = v; PT.savePrefs(); PT.soon(); }),
        choice('chord', 'Chord', 'Each pad plays this chord\n(Single note = off). Clears the chord set.', () => Object.entries(chords).map(([id, c]) => [id, c.name || id]),
          () => st().chord, v => perform({ chord: v, chordSet: '' })),
        choice('chordSet', 'Chord set', 'A set of chords over the keys\n(Off = the chord above).', () => [['', 'Off'], ...sets.map(set => [set.id, set.name || set.id])],
          () => st().chordSet || '', v => perform({ chordSet: v })),
        choice('editStep', 'Edit step', 'Lines the cursor moves after a note\nis entered.', () => [0, 1, 2, 3, 4, 8, 16].map(n => [n, String(n)]), () => Number(st().editStep) || 0,
          v => appState('editStep', v)),
        choice('velocity', 'Pad velocity', 'Velocity of pad and keyboard notes\n(the pads have none of their own).', () => (app.keyVelocities || [127, 110, 100, 80, 60, 40]).map(n => [n, String(n)]),
          () => Number(st().keyVelocity) || 100, v => appState('keyVelocity', v))
      ] },
      { name: 'Metronome', items: [
        field('metronome', 'State', 'Metronome on or off.', () => OFF_ON, p => !!p.metronome, (p, v) => { p.metronome = v; }, 'metronome'),
        number('metronomeVolume', 'Volume', 'Metronome level (0-100).', { min: 0, max: 1, step: .01, default: .4, format: pct, undo: 'metronome volume',
          read: p => Number(p.metronomeVolume ?? .4), write: (p, v) => { p.metronomeVolume = v; } })
      ] },
      { name: 'Controller', items: [
        choice('followDevice', 'Follow device', 'The app shows the view of the screen\nthe Tracker shows.', () => OFF_ON, () => PT.prefs.followDevice !== false,
          v => { PT.prefs.followDevice = v; PT.savePrefs(); }),
        choice('auditionEdits', 'Audition edits', 'Play the step with its settings\nwhile you edit it (Off: pads only).', () => OFF_ON, () => PT.prefs.auditionEdits !== false,
          v => { PT.prefs.auditionEdits = v; PT.savePrefs(); }),
        choice('playFrom', 'Play from', 'Where Play starts on the other\nscreens (Pattern: the cursor row).', () => [['cursor', 'Cursor'], ['start', 'Pattern start']],
          () => PT.prefs.playFrom === 'start' ? 'start' : 'cursor', v => { PT.prefs.playFrom = v; PT.savePrefs(); }),
        choice('follow', 'Follow playhead', 'The pattern follows the playhead\nwhile playing.', () => OFF_ON, () => !!st().follow, v => appState('follow', v)),
        choice('instrumentFollowsTrack', 'Instrument follows track', 'On: a track change selects its instrument.\nOff: kept on sample tracks (Polyend).', () => OFF_ON,
          () => PT.prefs.instrumentFollowsTrack === true, v => { PT.prefs.instrumentFollowsTrack = v; PT.savePrefs(); }),
        choice('autoPreview', 'Auto preview', 'Sample Loader: play the selected item\nonce the selection rests.', () => OFF_ON, () => PT.prefs.autoPreview !== false,
          v => { PT.prefs.autoPreview = v; PT.savePrefs(); }),
        choice('recArmsApp', 'Rec arms SuperTracker', 'Rec (edit mode) arms the app\'s note\nrecording too (MIDI keyboard entry).', () => OFF_ON,
          () => PT.prefs.recArmsApp !== false, v => { PT.prefs.recArmsApp = v; PT.savePrefs(); PT.recArmSetting(); })
      ] },
      { name: 'Info', items: [
        ...(S().version || st().version ? [info('app', 'SuperTracker', 'SuperTracker version.', () => String(S().version || st().version))] : []),
        ...(PT.session.modelName ? [info('model', 'Model', 'Which Tracker this is.\n' + keys + ': device settings', () => PT.MODELS[PT.session.model]?.short || PT.session.modelName)] : []),
        info('fw', 'Firmware', 'Controller firmware on this Tracker.\n' + keys + ': device settings', () => device?.fwVersion || '-'),
        info('build', 'Build', 'Firmware build.\n' + keys + ': device settings', () => device?.buildId || '-'),
        info('protocol', 'Protocol', 'Link protocol version.\n' + keys + ': device settings', () => device ? `${device.protoMajor}.${device.protoMinor}` : '-'),
        info('port', 'Port', 'The serial port of this Tracker.\n' + keys + ': device settings', () => PT.session.port || '-')
      ] }
    ];
  }

  const optionsOf = item => { try { return item.options() || []; } catch { return []; } };
  const indexOf = (list, value) => Math.max(0, list.findIndex(([v]) => v === value || (typeof v === 'number' && Number(value) === v)));
  function valueText(item) {
    if (item.kind === 'number') return pages.format(item.param, pages.readParam(item.param));
    if (item.kind === 'info') { try { return item.info(); } catch { return '-'; } }
    const list = optionsOf(item);
    let value; try { value = item.read(); } catch { value = undefined; }
    return list[indexOf(list, value)]?.[1] ?? '';
  }

  pages.define(SC.CONFIG, ctx => {
    const state = ctx.state, all = groups();
    const g = clamp(Math.floor(Number(state.group) || 0), 0, all.length - 1), group = all[g];
    const i = clamp(Math.floor(Number(state.item) || 0), 0, group.items.length - 1), item = group.items[i];
    state.group = g; state.item = i;
    if (state.mode && state.editing !== item.key) state.mode = null;
    const groupList = { list: 0, slotStart: 0, slotSpan: 2, flags: 0, title: group.name, label: group.name, total: all.length, selected: g,
      items: (start, count) => all.slice(start, start + count).map(entry => ({ text: entry.name })),
      select: index => { if (state.mode) return; if (index !== state.group) { state.group = index; state.item = 0; } } };
    const toMenu = focus => { state.mode = null; state.editing = null; state.menuFocus = focus; state.serial = (Number(state.serial) || 0) + 1; pages.invalidate(); };
    const base = { layout: LAYOUT.MENU, title: 'Config', rightTitle: ctx.p.name || '' };

    if (state.mode === 'choose') {
      const list = optionsOf(item), current = indexOf(list, item.read());
      const chosen = clamp(Number.isInteger(state.choice) ? state.choice : current, 0, Math.max(0, list.length - 1));
      return { ...base, id: `config:choose:${item.key}`, focusSlot: 2,
        lists: [groupList, { list: 1, slotStart: 2, slotSpan: 4, flags: LF.ACTIVE, title: item.label, label: item.label, total: list.length, selected: chosen,
          items: (start, count) => list.slice(start, start + count).map(([, text], n) => ({ text, flags: start + n === current ? IF.CHECKED : 0 })),
          select: index => { state.choice = index; } }],
        slots: [null, null, null, null, null, null, pages.action('Cancel', () => toMenu(2)),
          pages.action('Apply', () => { const pick = list[chosen]; if (pick && chosen !== current) item.write(pick[0]); toMenu(2); })],
        text: `${item.desc}` };
    }
    if (state.mode === 'value') {
      return { ...base, id: `config:value:${item.key}`, focusSlot: 2, lists: [groupList],
        slots: [null, null, pages.value(item.param, { span: 4 }), null, null, null,
          pages.action('Cancel', () => {
            const old = state.original;
            if (old !== undefined && pages.readParam(item.param) !== old) edit(item.param.undo, p => item.param.write(p, old));
            toMenu(2);
          }),
          pages.action('Apply', () => toMenu(2))],
        text: item.desc };
    }
    const enter = () => {
      if (item.kind === 'choice') { state.mode = 'choose'; state.editing = item.key; state.choice = undefined; pages.invalidate(); }
      else if (item.kind === 'number') { state.mode = 'value'; state.editing = item.key; state.original = pages.readParam(item.param); pages.invalidate(); }
    };
    return { ...base, id: `config:menu:${Number(state.serial) || 0}`, focusSlot: state.menuFocus ?? 0,
      lists: [groupList, { list: 1, slotStart: 2, slotSpan: 4, flags: 0, title: group.name, label: item.label, total: group.items.length, selected: i,
        items: (start, count) => group.items.slice(start, start + count).map(entry => ({ text: entry.label, right: valueText(entry), flags: IF.VALUE | (entry.kind === 'info' ? IF.DIM : 0) })),
        select: index => { state.item = index; } }],
      slots: [null, null, null, null, null, null, pages.action('Back', () => toMenu(0)),
        pages.action('Enter', enter, { inactive: item.kind === 'info' })],
      text: item.desc };
  }, { keep: ['page', 'group', 'item'] });

  Object.assign(pages, { config: { groups, valueText } });
})();
