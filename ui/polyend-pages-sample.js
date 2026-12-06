/* Polyend Tracker controller: the three sample screens (docs/polyend/PAGES.md sections "Sample Playback", "Sample
   Editor", "Sample Recorder"), built on the page framework (ui/polyend-pages.js):

   - Sample Playback for the app's current instrument when it is a sampler: the waveform
     with its points and the stock button set of each play mode (1-Shot and the loops, Slice, Wavetable, Granular).
   - Sample Editor (B.5): Start / End of the region the app's sample edits work on, Zoom, Undo, Apply and the Effect
     list of the app's sample edits (Crop, Reverse, Normalize, Fade In, Fade Out, Amplifier, Remove DC, Silence).
   - Sample Recorder (B.7): source (Master or an audio input), metronome, level, monitor, Record; while recording
     Stop; then Preview, Start / End Point, Zoom, Crop, Undo, Cancel, Save (the take becomes a new sampler instrument).

   Waveforms come from where the app's sample editor gets them: sample.peaks for the view (min / max columns), the
   512-column overview of the sample info (state.samples[i].peaks) while the host has no answer. Zoom and the view are
   this page's (the view keeps the point being edited in sight, as stock). Positions are fractions of the sample;
   times are positions x the sample length in seconds. */
(() => {
  'use strict';
  const PT = window.STPolyendParts;
  const { enums, S, st, P, clamp, send, toast } = PT;
  const pages = PT.pages;
  const SC = enums.Screen, LAYOUT = enums.Layout, KIND = enums.SlotKind, PF = enums.PageFlags, MK = enums.MarkerKind, KS = enums.KeyState, KEY = enums.Key;
  const SHIFT = enums.Mods.SHIFT;
  const FLAGS = PF.HAS_WAVE | PF.INSTRUMENT_PICKER | PF.NOTE_PICKER;
  const COLUMNS = 600;

  // ---- Formats -------------------------------------------------------------------------------------------------
  const seconds = v => `${Number(v).toFixed(3)}s`;
  const ms = v => `${(v * 1000).toFixed(v < .01 ? 2 : 1)} ms`;
  const pct = v => String(Math.round(v * 100));
  const zoomText = v => v.toFixed(2);
  const db = v => `${v > 0 ? '+' : ''}${Number(v).toFixed(1)} dB`;
  const level = peak => peak > 0 ? `${Math.max(-96, 20 * Math.log10(peak)).toFixed(1)} dB` : '-inf dB';

  // ---- Samples ---------------------------------------------------------------------------------------------------
  const meta = index => st().samples?.[index] || null;
  function lengthOf(index) {
    const m = meta(index);
    return Number(m?.duration) || (m?.frames && m?.sampleRate ? m.frames / m.sampleRate : 0);
  }
  function framesOf(index) {
    const m = meta(index);
    return Math.max(0, Math.round(Number(m?.frames) || (m?.duration && m?.sampleRate ? m.duration * m.sampleRate : 0)));
  }
  const timeAt = (index, position) => { const s = lengthOf(index); return s ? seconds(position * s) : `${(position * 100).toFixed(2)}%`; };
  /** Min / max columns as the wave wants them: 2 x points values in -128..127. */
  const byte = v => clamp(Math.sign(v) * Math.round(Math.abs(v) * 127), -128, 127);
  function interleave(min, max, points) {
    const out = new Array(points * 2).fill(0);
    for (let i = 0; i < points; i++) {
      out[i * 2] = byte(Number(min[i]) || 0);
      out[i * 2 + 1] = byte(Number(max[i]) || 0);
    }
    return out;
  }
  /** The 512-column overview (numbers or [min, max] pairs) resampled to the view. */
  function overview(peaks, view) {
    const points = view.points || COLUMNS, list = Array.isArray(peaks) ? peaks : [], out = new Array(points * 2).fill(0);
    if (!list.length) return out;
    for (let i = 0; i < points; i++) {
      const position = view.start + (i + .5) / points * (view.end - view.start);
      const value = list[Math.min(list.length - 1, Math.max(0, Math.floor(position * list.length)))];
      const lo = Array.isArray(value) ? Math.min(value[0], value[1]) : -Math.abs(Number(value) || 0);
      const hi = Array.isArray(value) ? Math.max(value[0], value[1]) : Math.abs(Number(value) || 0);
      out[i * 2] = byte(lo); out[i * 2 + 1] = byte(hi);
    }
    return out;
  }
  /** wave.data for a sample of instrument slot `index` (or a take decoded for a slot that does not exist yet). */
  const peaksOf = (index, path, fallback) => async view => {
    const points = view.points || COLUMNS;
    try {
      const result = await S().request('sample.peaks', { instrument: index, path, start: view.start, end: view.end, bins: points });
      if (Array.isArray(result?.min) && Array.isArray(result?.max)) return interleave(result.min, result.max, points);
    } catch { /* still decoding: the overview */ }
    return overview(fallback(), view);
  };

  // ---- The view: zoom 1.. and a window that keeps the focused point in sight ------------------------------------
  function viewOf(store, key, frames) {
    const views = store.views ||= {};
    const view = views[key] ||= { zoom: 1, start: 0 };
    const max = Math.max(10, Math.min(10000, (frames || 0) / COLUMNS));
    view.zoom = clamp(Number(view.zoom) || 1, 1, max);
    view.max = max;
    const width = 1 / view.zoom;
    view.start = clamp(Number(view.start) || 0, 0, 1 - width);
    view.end = view.start + width;
    return view;
  }
  /** Move the window so that `position` is in its middle 90% (re-centre it when it is outside). */
  function reveal(view, position) {
    const width = view.end - view.start, margin = width * .05;
    if (position < view.start + margin || position > view.end - margin) view.start = clamp(position - width / 2, 0, 1 - width);
    view.end = view.start + width;
  }
  function zoomSlot(view, focus, extra = {}) {
    return { kind: KIND.VALUE, top: 'Zoom', bottom: zoomText(view.zoom),
      turn: (delta, mods) => {
        view.zoom = clamp(view.zoom * Math.pow(2, delta / ((mods & SHIFT) ? 40 : 8)), 1, view.max);
        const width = 1 / view.zoom;
        view.start = clamp(focus() - width / 2, 0, 1 - width);
        PT.soon();
      },
      reset: () => { view.zoom = 1; view.start = 0; PT.soon(); }, ...extra };
  }
  const round = v => Number(v.toFixed(7));

  // ---- Points of a sampler instrument (the sample editor's constraints, ui/sampler.js) ---------------------------
  const LOOP_MODES = new Set(['forward', 'reverse', 'pingpong']);
  const markerList = inst => Array.isArray(inst.slicePoints) && inst.slicePoints.length ? inst.slicePoints : Array.isArray(inst.slices) ? inst.slices : [];
  function slicePoints(inst) {
    const values = markerList(inst).filter(value => Number.isFinite(value) && value >= 0 && value < 1);
    if (values.length) return [...new Set([0, ...values])].sort((a, b) => a - b).slice(0, 128);
    const count = Math.max(1, Math.min(128, inst.sliceCount || 16));
    return Array.from({ length: count }, (_, i) => i / count);
  }
  function bounds(inst, key, frame) {
    if (key === 'start') return [0, inst.end - frame];
    if (key === 'end') return [inst.start + frame, 1];
    if (key === 'loopStart') return [Math.min(inst.start, inst.loopStart), inst.loopEnd - frame];
    if (key === 'loopEnd') return [inst.loopStart + frame, Math.max(inst.end, inst.loopEnd)];
    return [0, 1];
  }
  function place(inst, key, position, frames) {
    const frame = 1 / Math.max(1, frames || 100000), [lo, hi] = bounds(inst, key, frame);
    let value = clamp(position, lo, Math.max(lo, hi));
    if (frames) value = clamp(Math.round(value * frames) / frames, lo, Math.max(lo, hi));
    inst[key] = round(value);
    if ((key === 'start' || key === 'end') && LOOP_MODES.has(inst.mode)) {
      inst.loopStart = round(clamp(inst.loopStart, inst.start, inst.end - frame));
      inst.loopEnd = round(clamp(inst.loopEnd, inst.loopStart + frame, inst.end));
    }
  }
  function setSlices(inst, points) {
    const values = [...new Set([0, ...points.map(Number).filter(value => Number.isFinite(value) && value > 0 && value < 1)])].sort((a, b) => a - b).slice(0, 128);
    inst.slicePoints = values; inst.slices = [...values]; inst.sliceCount = values.length; inst.mode = 'slice';
  }
  /** A point of the instrument as a VALUE slot: a detent moves it 1/600 of the view (Shift: one frame). */
  function pointSlot(ctx, index, key, label, view, extra = {}) {
    const inst = ctx.p.instruments[index], frames = framesOf(index);
    return { kind: KIND.VALUE, top: label, bottom: timeAt(index, inst[key]),
      turn: (delta, mods, gesture) => {
        ctx.state.focus = key;
        const step = (mods & SHIFT) && frames ? 1 / frames : (view.end - view.start) / COLUMNS;
        const next = inst[key] + delta * step;
        if (PT.edit(`sample ${label.toLowerCase()}`, p => place(p.instruments[index], key, next, frames), { gesture, key: `sample:${index}:${key}` })) livePoint(index, key);
        reveal(view, P().instruments[index]?.[key] ?? next);
      },
      reset: () => {
        ctx.state.focus = key;
        const value = key === 'start' ? 0 : key === 'end' ? 1 : key === 'loopStart' ? inst.start : inst.end;
        if (PT.edit(`reset sample ${label.toLowerCase()}`, p => place(p.instruments[index], key, value, frames))) livePoint(index, key);
      }, ...extra };
  }
  /** Heard while turning: the point (engine.instrumentParameter), and the loop points a start / end move may push. */
  function livePoint(index, key) {
    const loops = (key === 'start' || key === 'end') && LOOP_MODES.has(P().instruments[index]?.mode);
    pages.live.instrument(index, loops ? [key, 'loopStart', 'loopEnd'] : [key]);
  }
  const PLAY_MODES = [['oneshot', '1-Shot'], ['forward', 'Forward Loop'], ['reverse', 'Backward Loop'], ['pingpong', 'Pingpong Loop'],
    ['slice', 'Slice'], ['wavetable', 'Wavetable'], ['granular', 'Granular']];
  function modeSlot(index) {
    const param = pages.param({ key: `inst:${index}:mode`, label: 'Play Mode', options: PLAY_MODES, undo: 'sample play mode',
      read: p => PLAY_MODES.some(([mode]) => mode === p.instruments[index]?.mode) ? p.instruments[index].mode : 'oneshot',
      write: (p, value) => { if (p.instruments[index]) p.instruments[index].mode = value; } });
    return pages.options(param, { span: 2, arrows: true });
  }
  /** Preview: note 60 of the instrument while the button is held. */
  function previewSlot(index, bottom = '-') {
    const key = 'polyend-sample-preview';
    return { kind: KIND.ACTION, top: 'Preview', bottom,
      press: state => { if (state === KS.PRESS) S().noteOn(60, key, false, index, st().track, false, 100); },
      release: () => S().noteOff(key) };
  }
  const loadPage = (id, title, text) => ({ id, layout: LAYOUT.WAVE, flags: PF.INSTRUMENT_PICKER | PF.NOTE_PICKER, title, text,
    rightTitle: P().instruments[st().instrument] ? `${st().instrument + 1}. ${P().instruments[st().instrument].name || ''}` : '',
    slots: [pages.action('Load', () => send('SCREEN_SET', { screen: SC.SAMPLE_LOADER }))] });
  function samplerOf(p) {
    const index = st().instrument, inst = p.instruments[index];
    if (!inst) return { index, inst: null, why: 'No instrument selected.' };
    if (inst.type !== 'sample') return { index, inst, why: 'The current instrument is not a sampler.\nLoad a sample in the Sample Loader.' };
    if (!inst.samplePath) return { index, inst, why: 'Empty instrument.\nLoad a sample in the Sample Loader.' };
    return { index, inst, why: '' };
  }

  // ---- Sample Playback -------------------------------------------------------------------------------------------
  const GRAIN_SHAPES = [['square', 'Square'], ['triangle', 'Triangle'], ['sine', 'Sine']];
  const GRAIN_LOOPS = [['cloud', 'Cloud'], ['forward', 'Forward'], ['backward', 'Backward'], ['pingpong', 'Ping-pong']];
  const FRAME_SIZES = [[0, 'Auto'], ...[256, 512, 1024, 2048, 4096, 8192].map(size => [size, String(size)])];
  function instParam(index, key, spec) {
    return pages.param({ key: `inst:${index}:${key}`, read: p => p.instruments[index]?.[key], undo: `sample ${spec.label.toLowerCase()}`,
      write: (p, value) => {
        const inst = p.instruments[index]; if (!inst) return;
        inst[key] = value;
        // A cloud grain is at most half a second (the app's sampler ranges).
        if (key === 'grainLoop' && value === 'cloud' && inst.grainSize > .5) inst.grainSize = .5;
      }, ...spec });
  }
  function playbackPage(ctx) {
    const p = ctx.p, { index, inst, why } = samplerOf(p);
    if (why) return loadPage(`playback:${index}:none`, 'Sample Playback', why);
    const mode = PLAY_MODES.some(([key]) => key === inst.mode) ? inst.mode : 'oneshot';
    const frames = framesOf(index), view = viewOf(ctx.state, `${index}:${inst.samplePath}`, frames);
    const right = `${index + 1}. ${inst.name || ''}`, seconds_ = lengthOf(index);
    const wave = markers => ({ key: `sample:${inst.samplePath}`, start: view.start, end: view.end, markers,
      data: peaksOf(index, inst.samplePath, () => meta(index)?.peaks) });
    const base = { layout: LAYOUT.WAVE, flags: FLAGS, title: 'Sample Playback', rightTitle: right };
    const region = [{ kind: MK.START, pos: inst.start }, { kind: MK.END, pos: inst.end }];
    if (mode === 'slice') {
      const page = ctx.page(2), points = slicePoints(inst), width = inst.end - inst.start;
      const at = point => inst.start + point * width;
      const sel = clamp(Math.floor(Number(ctx.state.slice) || 0), 0, points.length - 1);
      ctx.state.slice = sel;
      const focus = () => at(points[clamp(ctx.state.slice, 0, points.length - 1)] ?? 0);
      const writeSlices = (label, list, select) => {
        PT.edit(label, q => setSlices(q.instruments[index], list));
        if (select !== undefined) ctx.state.slice = select;
        reveal(view, focus());
      };
      const add = () => {
        const list = slicePoints(P().instruments[index]), i = clamp(ctx.state.slice, 0, list.length - 1);
        if (list.length >= 128) { toast('An instrument holds up to 128 slices.'); return; }
        const value = (list[i] + (list[i + 1] ?? 1)) / 2, next = [...list, value].sort((a, b) => a - b);
        writeSlices('sample add slice', next, next.indexOf(value));
      };
      const removeSlice = () => {
        const list = slicePoints(P().instruments[index]), i = clamp(ctx.state.slice, 0, list.length - 1);
        if (i < 1) return;
        list.splice(i, 1); writeSlices('sample remove slice', list, i - 1);
      };
      const rewrite = async (label, points_) => {
        if (markerList(P().instruments[index]).length > 1) {
          const slot = await PT.dialog({ title: '', text: 'The slices of this sample will be made again.\nContinue?', buttons: [[6, 'Cancel'], [7, 'Confirm']] });
          if (slot !== 7) return;
        }
        const list = await points_();
        if (!list || P().instruments[index] !== inst) return;
        writeSlices(label, list, 0);
      };
      const auto = () => rewrite('sample auto slice', async () => {
        const current = P().instruments[index];
        const result = await S().request('sample.analyzeSlices', { instrument: index, path: current.samplePath, start: current.start ?? 0, end: current.end ?? 1,
          sensitivity: .5, minimumGapSeconds: .04, maximumSlices: 128 });
        const list = result?.slicePoints ?? result?.slices;
        if (!Array.isArray(list) || !list.length || list[0] !== 0 || list.some((v, i) => !Number.isFinite(v) || v < 0 || v >= 1 || (i && v <= list[i - 1]))) {
          toast('The audio engine returned no usable slices. The slices were kept.', 'error'); return null;
        }
        return list;
      });
      const evenCount = clamp(Math.round(Number(ctx.state.equalSlices) || 16), 1, 48);
      const evenly = () => rewrite('sample slice evenly', async () => Array.from({ length: evenCount }, (_, i) => i / evenCount));
      const markers = [...region, ...points.slice(1).map(point => ({ kind: MK.SLICE, pos: at(point) })), { kind: MK.SLICE_SELECTED, pos: at(points[sel]) }];
      const modeSlot_ = modeSlot(index);
      let slots;
      if (page === 0) {
        const adjust = { kind: KIND.VALUE, top: 'Adjust', bottom: timeAt(index, at(points[sel])), inactive: sel === 0,
          turn: (delta, mods, gesture) => {
            const current = P().instruments[index], list = slicePoints(current), i = clamp(ctx.state.slice, 1, list.length - 1);
            const frame = 1 / Math.max(1, frames || 100000) / Math.max(1e-9, width);
            const step = ((mods & SHIFT) && frames ? 1 / frames : (view.end - view.start) / COLUMNS) / Math.max(1e-9, width);
            list[i] = round(clamp(list[i] + delta * step, list[i - 1] + frame, (list[i + 1] ?? 1) - frame));
            // Slice points have no live engine target: the project is published at once.
            if (PT.edit('sample move slice', q => setSlices(q.instruments[index], list), { gesture, key: `sample:${index}:slice:${i}` })) pages.live.publish();
            reveal(view, at(list[i]));
          },
          reset: removeSlice };
        slots = [{ kind: KIND.VALUE, top: 'Slice', bottom: `${sel + 1} of ${points.length}`,
          turn: delta => { ctx.state.slice = clamp(ctx.state.slice + delta, 0, slicePoints(P().instruments[index]).length - 1); reveal(view, focus()); PT.soon(); },
          reset: removeSlice },
        adjust, pages.action('Add', add, { inactive: points.length >= 128 }), pages.action('Remove', removeSlice, { inactive: sel === 0 }),
        zoomSlot(view, focus), ctx.more(2), modeSlot_, null];
      } else {
        slots = [pages.action('Slice', auto, { bottom: 'Auto' }), pages.action('Slice', evenly, { bottom: 'Evenly' }),
          { kind: KIND.VALUE, top: 'No of Slices', bottom: String(evenCount),
            turn: delta => { ctx.state.equalSlices = clamp(evenCount + delta, 1, 48); PT.soon(); }, reset: () => { ctx.state.equalSlices = 16; PT.soon(); } },
          null, null, ctx.more(2), modeSlot_, null];
      }
      return { ...base, id: `playback:${index}:${page}`, pageIndex: page, pageCount: 2, slots, wave: wave(markers),
        key: (key, keyState) => { if (keyState !== KS.PRESS) return; if (key === KEY.INSERT) return add(); if (key === KEY.DELETE) return removeSlice(); } };
    }
    if (mode === 'granular') {
      const page = ctx.page(2), cloud = (inst.grainLoop || 'cloud') === 'cloud';
      const position = { kind: KIND.VALUE, top: 'Position', bottom: timeAt(index, Number(inst.grainPosition ?? .5)),
        turn: (delta, mods, gesture) => {
          const step = (mods & SHIFT) && frames ? 1 / frames : (view.end - view.start) / COLUMNS;
          const next = round(clamp(Number(P().instruments[index].grainPosition ?? .5) + delta * step, 0, 1));
          if (PT.edit('sample grain position', q => { q.instruments[index].grainPosition = next; }, { gesture, key: `sample:${index}:grainPosition` })) pages.live.instrument(index, ['grainPosition']);
          reveal(view, next);
        },
        reset: () => { if (PT.edit('reset sample grain position', q => { q.instruments[index].grainPosition = .5; })) pages.live.instrument(index, ['grainPosition']); } };
      const P_ = (key, spec) => instParam(index, key, spec);
      const markers = [...region, { kind: MK.GRAIN, pos: Number(inst.grainPosition ?? .5) }];
      const slots = page === 0
        ? [previewSlot(index), position, pages.value(P_('grainSize', { label: 'Length', min: .002, max: cloud ? .5 : 1, curve: 'log', detents: 200, format: ms, default: .08 })),
          // Shape and Loop are values (as stock), not option lists: a list column would push the waveform out of the
          // stock 0-600 area (the WAVE layout draws it over the columns without lists).
          pages.value(P_('grainShape', { label: 'Shape', options: GRAIN_SHAPES, default: 'square' }), { inactive: cloud }),
          pages.value(P_('grainLoop', { label: 'Loop', options: GRAIN_LOOPS, default: 'cloud' })), ctx.more(2), modeSlot(index), null]
        : [pages.value(P_('grainDensity', { label: 'Density', min: 1, max: 8, integer: true, format: v => String(Math.round(v)), default: 2 })),
          pages.value(P_('grainSpray', { label: 'Spray', min: 0, max: 1, curve: 'log', detents: 200, format: ms, default: 0 })),
          pages.value(P_('grainPitchSpread', { label: 'Pitch rnd', min: 0, max: 24, step: .1, format: v => `${Number(v.toFixed(1))} st`, default: 0 })),
          pages.value(P_('grainScan', { label: 'Scan', min: -4, max: 4, step: .05, format: v => `${Number(v.toFixed(2))}x`, default: 0 })),
          pages.value(P_('grainReverse', { label: 'Reverse', min: 0, max: 1, step: .01, format: pct, default: 0 })),
          pages.value(P_('grainStereo', { label: 'Stereo', min: 0, max: 1, step: .01, format: pct, default: 0 })), modeSlot(index), null];
      return { ...base, id: `playback:${index}:${page}`, pageIndex: page, pageCount: 2, slots, wave: wave(markers) };
    }
    if (mode === 'wavetable') {
      const size = Number(inst.wavetableFrameSize) > 0 ? Number(inst.wavetableFrameSize) : Number(meta(index)?.wavetableFrameSize) || 2048;
      const windows = Math.max(1, Math.floor(frames * (inst.end - inst.start) / size));
      const positionParam = instParam(index, 'wavetablePosition', { label: 'Position', min: 0, max: 1, step: windows > 1 ? 1 / (windows - 1) : .01, default: 0,
        format: v => windows > 1 ? String(Math.round(v * (windows - 1))) : pct(v) });
      const slots = [previewSlot(index), pages.value(positionParam), pages.value(instParam(index, 'wavetableFrameSize', { label: 'Window', options: FRAME_SIZES, default: 0 })),
        null, null, null, modeSlot(index), null];
      return { ...base, id: `playback:${index}:0`, slots, wave: wave(region) };
    }
    // 1-Shot and the loops.
    const loop = LOOP_MODES.has(mode);
    const focusKey = ['start', 'end', ...(loop ? ['loopStart', 'loopEnd'] : [])].includes(ctx.state.focus) ? ctx.state.focus : 'start';
    const focus = () => P().instruments[index]?.[focusKey] ?? 0;
    const markers = [...region, ...(loop ? [{ kind: MK.LOOP_START, pos: inst.loopStart }, { kind: MK.LOOP_END, pos: inst.loopEnd }] : [])];
    const slots = [previewSlot(index, seconds_ ? seconds((inst.end - inst.start) * seconds_) : '-'), pointSlot(ctx, index, 'start', 'Start', view),
      loop ? pointSlot(ctx, index, 'loopStart', 'Loop Start', view) : null, loop ? pointSlot(ctx, index, 'loopEnd', 'Loop End', view) : null,
      pointSlot(ctx, index, 'end', 'End', view), zoomSlot(view, focus), modeSlot(index), null];
    return { ...base, id: `playback:${index}:0`, slots, wave: wave(markers) };
  }
  pages.define(SC.SAMPLE_PLAYBACK, playbackPage, { keep: ['page', 'equalSlices'] });

  // ---- Sample Editor -----------------------------------------------------------------------------------------------
  const EFFECTS = [['trim', 'Crop'], ['reverse', 'Reverse'], ['normalize', 'Normalize'], ['fadeIn', 'Fade In'], ['fadeOut', 'Fade Out'],
    ['gain', 'Amplifier'], ['removeDC', 'Remove DC'], ['silence', 'Silence']];
  const EDIT_LABEL = 'Tracker: sample edit';
  const lastWasSampleEdit = () => String(st().undo.at(-1)?.label || '').startsWith(EDIT_LABEL);
  function apply(op, name, extra) {
    if (op === 'gain') {
      if (!extra?.decibels) { toast('Choose a non-zero gain.', 'info'); return; }
      return PT.labelled(`sample edit ${name.toLowerCase()}`, () => S().editSample('gain', { decibels: extra.decibels }));
    }
    if (!window.STSampler?.command) return PT.labelled(`sample edit ${name.toLowerCase()}`, () => S().editSample(op, op === 'fadeIn' || op === 'fadeOut' ? { curve: 'linear' } : {}));
    return PT.labelled(`sample edit ${name.toLowerCase()}`, () => window.STSampler.command(op));
  }
  function editorPage(ctx) {
    const p = ctx.p, { index, inst, why } = samplerOf(p);
    if (why) return loadPage(`editor:${index}:none`, 'Sample Editor', why);
    const frames = framesOf(index), view = viewOf(ctx.state, `${index}:${inst.samplePath}`, frames);
    const effect = clamp(Math.floor(Number(ctx.state.effect) || 0), 0, EFFECTS.length - 1);
    ctx.state.effect = effect;
    const [op, name] = EFFECTS[effect];
    const gain = clamp(Number(ctx.state.gain ?? -3), -24, 24);
    const right = `${index + 1}. ${inst.name || ''}`;
    const wave = { key: `sample:${inst.samplePath}`, start: view.start, end: view.end,
      markers: [{ kind: MK.SEL_START, pos: inst.start }, { kind: MK.SEL_END, pos: inst.end }], data: peaksOf(index, inst.samplePath, () => meta(index)?.peaks) };
    const base = { layout: LAYOUT.WAVE, flags: FLAGS, rightTitle: right, wave };
    if (ctx.state.params && op === 'gain') {
      const amp = { kind: KIND.BAR, top: 'Amplifier', bottom: db(gain), norm: (gain + 24) / 48, bipolar: true,
        turn: (delta, mods) => { ctx.state.gain = Number(clamp(gain + delta * ((mods & SHIFT) ? .1 : .5), -24, 24).toFixed(2)); PT.soon(); },
        reset: () => { ctx.state.gain = -3; PT.soon(); } };
      return { ...base, id: `editor:${index}:params:${op}`, title: `Sample Editor ${name}`,
        slots: [amp, null, null, null, null, pages.action('Back', () => { ctx.state.params = false; pages.invalidate(); }), null,
          pages.action('Apply', () => apply(op, name, { decibels: gain }))] };
    }
    ctx.state.params = false;
    const focus = () => P().instruments[index]?.[ctx.state.focus === 'end' ? 'end' : 'start'] ?? 0;
    const effectSlot = { kind: KIND.OPTIONS, top: 'Effect', options: EFFECTS.map(([, label]) => label), selected: effect, bottom: name, span: 2, arrows: true,
      turn: (delta, mods) => {
        const count = EFFECTS.length;
        ctx.state.effect = mods & pages.WRAP ? ((effect + delta) % count + count) % count : clamp(effect + delta, 0, count - 1);
        PT.soon();
      } };
    const hasParams = op === 'gain';
    return { ...base, id: `editor:${index}:main`, title: hasParams ? 'Sample Editor 1/2' : 'Sample Editor',
      slots: [pointSlot(ctx, index, 'start', 'Start', view), pointSlot(ctx, index, 'end', 'End', view),
        zoomSlot(view, focus), pages.action('Undo', () => S().perform('undo'), { inactive: !lastWasSampleEdit() }), null,
        hasParams ? pages.action('Select', () => { ctx.state.params = true; pages.invalidate(); }, { bottom: 'effect' }) : pages.action('Apply', () => apply(op, name)),
        effectSlot, null] };
  }
  pages.define(SC.SAMPLE_EDITOR, editorPage, { keep: ['effect', 'gain'] });

  // ---- Sample Recorder ---------------------------------------------------------------------------------------------
  const rec = { phase: 'idle', source: null, monitor: false, take: null, startedAt: 0, saved: null, serial: 0, names: 0 };
  /** Master, then the audio interfaces with inputs (their current channels, as the app's recorder starts). */
  function sources() {
    const audio = st().audio || {};
    const inputs = (audio.inputs || []).filter(device => Number(device.inputChannels) > 0);
    return [{ key: 'master', label: 'Master' }, ...inputs.map(device => {
      const channels = Number(device.id) === Number(audio.inputDevice || audio.defaultInput) && Array.isArray(audio.inputChannels) && audio.inputChannels.length
        ? audio.inputChannels.slice(0, 2) : Number(device.inputChannels) === 1 ? [0] : [0, 1];
      return { key: `input:${device.id}`, label: device.name || 'Audio input', device, channels };
    })].slice(0, 32);
  }
  function sourceOf() {
    const list = sources();
    if (rec.source === null) {
      const audio = st().audio || {}, current = list.find(item => item.device && Number(item.device.id) === Number(audio.inputDevice || audio.defaultInput));
      rec.source = (current || list[0]).key;
    }
    return list.find(item => item.key === rec.source) || list[0];
  }
  // The input settings the recorder changes are put back when the screen is left.
  let restore = null;
  async function configure(extra = {}) {
    const source = sourceOf(); if (!source.device) return;
    const audio = st().audio || {};
    restore ||= { inputMeter: !!audio.inputMetering, monitor: !!audio.monitoring, monitorVolume: audio.monitorVolume ?? .7,
      ...(audio.inputDevice ? { inputDevice: audio.inputDevice, inputChannels: Array.isArray(audio.inputChannels) ? audio.inputChannels : [0, 1] } : {}) };
    try {
      const result = await S().request('audio.configure', { inputDevice: Number(source.device.id), inputChannels: source.channels, inputMeter: true, monitor: rec.monitor,
        monitorVolume: audio.monitorVolume ?? .7, ...extra });
      if (result && typeof result === 'object') st().audio = { ...st().audio, ...result };
    } catch (error) { toast(error?.message || String(error), 'error'); }
  }
  function restoreInput() {
    if (!restore || rec.phase === 'recording') return;
    const payload = restore; restore = null;
    S().request('audio.configure', payload).then(result => { if (result && typeof result === 'object') st().audio = { ...st().audio, ...result }; }, () => {});
  }
  const elapsed = () => {
    const status = st().status || {}, value = Number(status.recordingDuration);
    const total = Number.isFinite(value) && value > 0 ? value : (PT.now() - rec.startedAt) / 1000;
    const minutes = Math.floor(total / 60);
    return `${minutes}:${(total - minutes * 60).toFixed(1).padStart(4, '0')}`;
  };
  async function record() {
    if (rec.phase !== 'idle') return;
    const source = sourceOf(), name = 'Tracker take';
    rec.phase = 'starting'; pages.invalidate();
    try {
      if (source.device) await configure();
      const result = await S().request('audio.record', source.device
        ? { source: 'input', name, monitor: rec.monitor, monitorVolume: st().audio?.monitorVolume ?? .7 } : { source: 'master', name });
      if (!result?.recording) throw new Error('The audio host did not start recording.');
      rec.phase = 'recording'; rec.startedAt = PT.now();
    } catch (error) { rec.phase = 'idle'; toast(error?.message || String(error), 'error'); }
    pages.invalidate();
  }
  async function stop() {
    if (rec.phase !== 'recording') return;
    rec.phase = 'stopping'; pages.invalidate();
    let result;
    try { result = await S().request('audio.stopRecord', {}); } catch (error) { rec.phase = 'idle'; toast(error?.message || String(error), 'error'); pages.invalidate(); return; }
    if (!result?.path || Number(result.frames) === 0) {
      rec.phase = 'idle'; toast('No audio captured. Check the source and record again.', 'error'); pages.invalidate(); return;
    }
    const take = { path: result.path, duration: Number(result.duration) || 0, frames: Number(result.frames) || 0, start: 0, end: 1, index: P().instruments.length,
      peaks: null, history: [], view: { zoom: 1, start: 0 }, serial: ++rec.serial };
    rec.take = take; rec.phase = 'take'; pages.invalidate();
    // Decode it for the waveform (the app's recorder decodes a take into the next instrument slot the same way).
    try {
      const sample = await S().request('sample.load', { path: take.path, instrument: take.index });
      if (rec.take === take && sample) { take.peaks = sample.peaks || null; take.duration ||= Number(sample.duration) || 0; take.frames ||= Number(sample.frames) || 0; PT.soon(); }
    } catch { /* the waveform stays empty */ }
  }
  async function crop() {
    const take = rec.take; if (!take || (take.start <= 0 && take.end >= 1)) return;
    try {
      const result = await S().request('sample.edit', { instrument: take.index, path: take.path, operation: 'trim', start: take.start, end: take.end });
      if (!result?.path || rec.take !== take) return;
      take.history.push({ path: take.path, duration: take.duration, frames: take.frames, peaks: take.peaks, start: take.start, end: take.end });
      Object.assign(take, { path: result.path, duration: Number(result.duration) || take.duration * (take.end - take.start), frames: Number(result.frames) || Math.round(take.frames * (take.end - take.start)),
        peaks: result.peaks || null, start: 0, end: 1, view: { zoom: 1, start: 0 } });
      pages.invalidate();
    } catch (error) { toast(error?.message || String(error), 'error'); }
  }
  function undoCrop() {
    const take = rec.take, last = take?.history.pop(); if (!last) return;
    Object.assign(take, last, { view: { zoom: 1, start: 0 } }); pages.invalidate();
  }
  async function cancel() {
    const slot = await PT.dialog({ title: '', text: 'The edits of this take will be discarded.\nContinue?', buttons: [[6, 'Cancel'], [7, 'Yes']] });
    if (slot !== 7) return;
    stopTakePreview(); rec.take = null; rec.phase = 'idle'; pages.invalidate();
  }
  async function save() {
    const take = rec.take; if (!take) return;
    const project = P(), initial = `Rec ${String(++rec.names).padStart(2, '0')}`;
    const answer = await PT.textInput({ title: 'Sample name', initial, maxLen: 31, buttons: [[5, 'Cancel'], [6, 'Save & Load'], [7, 'Save']] });
    const name = String(answer?.text || '').trim();
    if (![6, 7].includes(answer?.slot) || !name || rec.take !== take || P() !== project) return;
    if (take.start > 0 || take.end < 1) await crop();
    stopTakePreview();
    const index = P().instruments.length;
    const loaded = await PT.labelled(`record sample ${name}`, () => S().loadSampleAsNew(take.path));
    if (loaded === false || !P().instruments[index]) return;
    PT.edit('name recorded sample', q => {
      q.instruments[index].name = name;
      const track = q.tracks.find(t => t.instrument === index); if (track) track.name = name;
    });
    rec.saved = { name, path: take.path, index };
    rec.take = null; rec.phase = 'idle'; pages.invalidate();
    if (answer.slot === 6) send('SCREEN_SET', { screen: SC.SAMPLE_PLAYBACK });
  }
  let takePreview = false;
  function stopTakePreview() { if (takePreview) { takePreview = false; S().request('sample.stopPreview', {}).catch(() => {}); } }
  function takePoint(take, key, label) {
    const view = take.view;
    return { kind: KIND.VALUE, top: label, bottom: take.duration ? seconds(take[key] * take.duration) : `${(take[key] * 100).toFixed(2)}%`,
      turn: (delta, mods) => {
        take.focus = key;
        const frame = 1 / Math.max(1, take.frames || 100000);
        const step = (mods & SHIFT) && take.frames ? frame : (view.end - view.start) / COLUMNS;
        take[key] = key === 'start' ? round(clamp(take.start + delta * step, 0, take.end - frame)) : round(clamp(take.end + delta * step, take.start + frame, 1));
        reveal(view, take[key]); PT.soon();
      },
      reset: () => { take[key] = key === 'start' ? 0 : 1; PT.soon(); } };
  }
  function recorderPage(ctx) {
    // HAS_WAVE only on the take page: the device asks for a wave (WAVE_REQ, again every 500 ms) on a HAS_WAVE page
    // that has none, as the config and recording pages would.
    const base = { layout: LAYOUT.WAVE, flags: 0, title: 'Sample Recorder' };
    const source = sourceOf();
    const key = (k, keyState) => { if (keyState === KS.PRESS && k === KEY.REC) return rec.phase === 'idle' ? record() : rec.phase === 'recording' ? stop() : undefined; };
    if (rec.phase === 'recording' || rec.phase === 'stopping') {
      return { ...base, id: 'recorder:recording', title: `Sample Recorder ${elapsed()}`, rightTitle: source.label, key,
        text: rec.phase === 'stopping' ? 'Finishing the take...' : 'Recording...',
        slots: [null, null, null, null, null, null, null, pages.action('Stop', stop, { accent: true, inactive: rec.phase === 'stopping' })] };
    }
    if (rec.phase === 'take' && rec.take) {
      const take = rec.take, view = viewOf({ views: { take: take.view } }, 'take', take.frames);
      const focus = () => take[take.focus === 'end' ? 'end' : 'start'];
      return { ...base, flags: PF.HAS_WAVE, id: `recorder:take:${take.serial}`, rightTitle: take.duration ? seconds(take.duration) : '', key,
        wave: { key: `take:${take.path}`, start: view.start, end: view.end, markers: [{ kind: MK.START, pos: take.start }, { kind: MK.END, pos: take.end }],
          data: peaksOf(take.index, take.path, () => take.peaks) },
        slots: [
          { kind: KIND.ACTION, top: 'Preview', bottom: take.duration ? seconds((take.end - take.start) * take.duration) : '-',
            press: state => { if (state !== KS.PRESS) return; takePreview = true; return S().request('sample.preview', { path: take.path }).catch(error => toast(error?.message || String(error), 'error')); },
            release: () => stopTakePreview() },
          takePoint(take, 'start', 'Start Point'), takePoint(take, 'end', 'End Point'), zoomSlot(view, focus),
          pages.action('Crop', crop, { inactive: take.start <= 0 && take.end >= 1 }), pages.action('Undo', undoCrop, { inactive: !take.history.length }),
          pages.action('Cancel', cancel), pages.action('Save', save)] };
    }
    const list = sources(), index = Math.max(0, list.findIndex(item => item.key === source.key)), input = !!source.device;
    const status = st().status || {};
    const peak = Math.max(0, Number(input ? Math.max(Number(status.inputPeakLeft) || 0, Number(status.inputPeakRight) || 0) : Math.max(Number(status.peakL) || 0, Number(status.peakR) || 0)) || 0);
    const metronome = pages.param({ key: 'metronome', label: 'Metronome', options: [[false, 'Off'], [true, 'On']], read: p => !!p.metronome, write: () => {} });
    return { ...base, id: 'recorder:config', rightTitle: '', key,
      text: rec.phase === 'starting' ? 'Starting...' : rec.saved ? `Saved "${rec.saved.name}" as instrument ${rec.saved.index + 1}.` : '',
      slots: [
        { kind: KIND.OPTIONS, top: 'Source', options: list.map(item => item.label), selected: index, bottom: list[index].label,
          turn: (delta, mods) => {
            const count = list.length;
            const next = mods & pages.WRAP ? ((index + delta) % count + count) % count : clamp(index + delta, 0, count - 1);
            if (next === index) return;
            rec.source = list[next].key; rec.saved = null;
            if (list[next].device) configure(); else { rec.monitor = false; restoreInput(); }
            PT.soon();
          } },
        null, null,
        { ...pages.options(metronome), turn: () => PT.labelled('metronome', () => S().perform('metronome')) },
        { kind: KIND.BAR, top: 'Level', bottom: level(peak), norm: clamp(peak, 0, 1), noFocus: true },
        { kind: KIND.BAR, top: 'Gain', bottom: '-', inactive: true },
        { kind: KIND.OPTIONS, top: 'Monitor', options: ['Off', 'On'], selected: rec.monitor ? 1 : 0, bottom: rec.monitor ? 'On' : 'Off', inactive: !input,
          turn: (delta, mods) => {
            const next = mods & pages.WRAP ? !rec.monitor : delta > 0;
            if (next === rec.monitor) return;
            rec.monitor = next; configure({ monitor: next }); PT.soon();
          } },
        pages.action('Record', record, { accent: true, inactive: rec.phase !== 'idle' })] };
  }
  pages.define(SC.SAMPLE_RECORDER, recorderPage, { keep: [] });
  let shown = null;
  PT.hook('screen', msg => {
    if (msg.screen === SC.SAMPLE_RECORDER && shown !== SC.SAMPLE_RECORDER && sourceOf().device && rec.phase === 'idle') configure();
    if (msg.screen !== SC.SAMPLE_RECORDER && shown === SC.SAMPLE_RECORDER) { stopTakePreview(); restoreInput(); }
    if (msg.screen !== SC.SAMPLE_PLAYBACK && msg.screen !== SC.SAMPLE_EDITOR) S()?.noteOff?.('polyend-sample-preview');
    shown = msg.screen;
  });
  PT.hook('loaded', () => { rec.take = null; if (rec.phase !== 'recording') rec.phase = 'idle'; rec.saved = null; });
  PT.hook('end', () => { shown = null; });

  Object.assign(pages, { sample: { PLAY_MODES, EFFECTS, slicePoints, recorder: rec, interleave, overview } });
})();
