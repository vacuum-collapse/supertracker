'use strict';
// Importing a project from a Polyend Tracker's card, page side (ui/polyend-import.js, docs/polyend/PROJECT_IMPORT.md):
// the converter from the Tracker's description to a SuperTracker project with its report (every rule, odd input),
// the dialog flow of ST.perform('importPolyendProject') against the fake native side, and "Import from card" on the
// Tracker's File page (ui/polyend-pages-file.js) with the fake device.
const assert = require('node:assert/strict');
const { session, plain, DEVICE } = require('./polyend_fake_device');
const tests = [], test = (name, run) => tests.push({ name, run });

// Controller firmware 0.2.0 on an Original Tracker: protocol 1.7 with Caps.PROJECT_IMPORT.
const DEVICE_0_2_0 = { ...DEVICE, fwVersion: '0.2.0', protoMinor: 7, caps: 127 };

// ---- A description, as polyend.importProject returns it ---------------------------------------------------------
// The step effect table: every name the converter knows, in the Tracker's units.
const FX = [
  // As the firmware sends them: nearly everything holds for the note.
  { id: 1, name: 'volume', label: 'Volume', letter: 'V', min: 0, max: 100, unit: 'gain', lo: 0, hi: 15.85, points: [[0, 0], [25, .5], [50, 1], [100, 15.85]], persist: 'note' },
  { id: 2, name: 'pan', label: 'Panning', letter: 'P', min: 0, max: 100, unit: 'pan', lo: -1, hi: 1, persist: 'note' },
  { id: 3, name: 'tune', label: 'Tune', letter: 'T', min: -24, max: 24, unit: 'semitones', lo: -24, hi: 24, persist: 'note' },
  { id: 4, name: 'lowpass', label: 'Low-pass', letter: 'L', min: 0, max: 100, unit: 'hz', lo: 20, hi: 20000, points: [[0, 20], [50, 1000], [100, 20000]], persist: 'note' },
  { id: 5, name: 'chance', label: 'Chance', letter: 'C', min: 0, max: 100, unit: 'probability', lo: 0, hi: 1, persist: 'note' },
  { id: 6, name: 'roll', label: 'Roll', letter: 'R', min: 1, max: 8, unit: 'hitsPerRow', lo: 1, hi: 8, persist: 'note' },
  { id: 7, name: 'reverse', label: 'Reverse', letter: 'r', min: 0, max: 1, unit: 'bool', lo: 0, hi: 1, persist: 'note' },
  { id: 8, name: 'position', label: 'Position', letter: 'p', min: 0, max: 100, unit: 'fraction', lo: 0, hi: 1, persist: 'note' },
  { id: 9, name: 'glide', label: 'Glide', letter: 'G', min: 0, max: 100, unit: 'seconds', lo: 0, hi: 1, persist: 'note' },
  { id: 10, name: 'microtiming', label: 'Micro-move', letter: 'm', min: 0, max: 100, unit: 'rows', lo: 0, hi: 1, persist: 'note' },
  { id: 11, name: 'slice', label: 'Slice', letter: 'S', min: 1, max: 48, unit: 'index', lo: 1, hi: 48, persist: 'note' },
  { id: 12, name: 'delaySend', label: 'Delay send', letter: 'D', min: 0, max: 100, unit: 'gain', lo: 0, hi: 1, persist: 'note' },
  { id: 13, name: 'lfoVolumeRate', label: 'Volume LFO', letter: 'g', min: 0, max: 20, unit: 'rows', lo: 0, hi: 20, persist: 'note' },
  { id: 14, name: 'gizmo', label: 'Gizmo', letter: 'z', min: 0, max: 255, unit: 'raw', persist: 'step' },
  { id: 15, name: 'breakPattern', label: 'Break pattern', letter: 'B', min: 0, max: 0, unit: 'none', persist: 'step' },
  { id: 16, name: 'off', label: 'Off', letter: 'O', min: 0, max: 0, unit: 'none', persist: 'step' },
  { id: 17, name: 'resonance', label: 'Resonance', letter: 'q', min: 0, max: 100, unit: 'fraction', lo: 0, hi: 1, persist: 'note' },
  { id: 18, name: 'highpass', label: 'High-pass', letter: 'H', min: 0, max: 100, unit: 'hz', lo: 20, hi: 20000, persist: 'note' },
  { id: 19, name: 'tempo', label: 'Tempo', letter: 't', min: 4, max: 200, unit: 'bpm', lo: 8, hi: 400, persist: 'track', reset: 'pattern', stop: 0 },
  { id: 20, name: 'finetune', label: 'Finetune', letter: 'f', min: -100, max: 100, unit: 'cents', lo: -100, hi: 100, persist: 'note' },
  { id: 21, name: 'overdrive', label: 'Overdrive', letter: 'o', min: 0, max: 100, unit: 'fraction', lo: 0, hi: 1, persist: 'note' },
  { id: 22, name: 'reverbSend', label: 'Reverb send', letter: 'v', min: 0, max: 100, unit: 'gain', lo: 0, hi: 1, persist: 'note' },
  { id: 23, name: 'bitDepth', label: 'Bit depth', letter: 'b', min: 4, max: 16, unit: 'bits', lo: 4, hi: 16, persist: 'note' },
  { id: 24, name: 'effectOff', label: 'Effect off', letter: '-', min: 0, max: 0, unit: 'none', persist: 'step' },
  { id: 25, name: 'gateLength', label: 'Gate length', letter: 'l', min: 0, max: 100, unit: 'rows', lo: 0, hi: 1, persist: 'note' },
  { id: 27, name: 'lfoPanRate', label: 'Pan LFO', letter: 'h', min: 0, max: 64, unit: 'rows', lo: 0, hi: 64, persist: 'note' },
  { id: 26, name: 'midiCC', label: 'MIDI CC A', letter: 'a', min: 0, max: 127, unit: 'midi', persist: 'note', cc: 0 },
  // Other tables the converter must read as they say (`tag` is this test's name for them; an unknown key).
  { id: 30, tag: 'volume@track', name: 'volume', label: 'Volume', min: 0, max: 100, unit: 'gain', lo: 0, hi: 1, persist: 'track', reset: 'never' },
  { id: 31, tag: 'pan@step', name: 'pan', label: 'Panning', min: 0, max: 100, unit: 'pan', lo: -1, hi: 1, persist: 'step' },
  { id: 32, tag: 'tune@step', name: 'tune', label: 'Tune', min: -24, max: 24, unit: 'semitones', lo: -24, hi: 24, persist: 'step' },
  { id: 33, tag: 'reverse@track', name: 'reverse', label: 'Reverse', min: 0, max: 1, unit: 'bool', lo: 0, hi: 1, persist: 'track', reset: 'never' },
  { id: 34, tag: 'roll@step', name: 'roll', label: 'Roll', min: 1, max: 8, unit: 'hitsPerRow', lo: 1, hi: 8, persist: 'step' },
  { id: 35, tag: 'pan@track', name: 'pan', label: 'Panning', min: 0, max: 100, unit: 'pan', lo: -1, hi: 1, persist: 'track', reset: 'pattern' },
  { id: 36, tag: 'roll@slow', name: 'roll', label: 'Roll', min: 0, max: 8, unit: 'hitsPerRow', lo: .5, hi: 8.5, persist: 'note' },
  { id: 37, tag: 'highpass@step', name: 'highpass', label: 'High-pass', min: 0, max: 100, unit: 'hz', lo: 20, hi: 20000, persist: 'step' },
  { id: 38, tag: 'bitDepth@track', name: 'bitDepth', label: 'Bit depth', min: 4, max: 16, unit: 'bits', lo: 4, hi: 16, persist: 'track', reset: 'instrument' },
  { id: 39, tag: 'delaySend@track', name: 'delaySend', label: 'Delay send', min: 0, max: 100, unit: 'gain', lo: 0, hi: 1, persist: 'track', reset: 'never' }
];
const F = Object.fromEntries(FX.map(entry => [entry.tag || entry.name, entry.id]));
const EMPTY = 255, OFF = 254, CUT = 253, FADE = 252;
/** A step: note, instrument, then up to two [effect name, value]. */
const s = (note, instrument = 255, a = null, b = null) => [note, instrument, a ? (typeof a[0] === 'number' ? a[0] : F[a[0]]) : 0, a ? a[1] : 0, b ? (typeof b[0] === 'number' ? b[0] : F[b[0]]) : 0, b ? b[1] : 0];
/** A track of `length` rows from { row: step }. */
const rows = (length, at) => Array.from({ length }, (_, r) => at[r] || null);
const kick = { index: 0, name: 'kick', kind: 'sample', sample: { frames: 100, rate: 44100, channels: 1, bytes: 244 }, play: 'oneshot', gainDb: 0, delaySend: .25, reverbSend: 0 };
const bass = { index: 3, name: 'bass', kind: 'sample', sample: { bytes: 300 }, play: 'forward', filter: { type: 'lowpass', cutoffHz: 2500, resonance: .2 }, delaySend: .25, reverbSend: .1 };
function describe({ patterns, instruments = [kick, bass], info = {}, files, ...rest }) {
  return { name: 'card song', info: { format: 1, device: 'Tracker', name: 'card song', bpm: 120, swing: 50, rowsPerBeat: 4, fx: FX,
      notes: { empty: EMPTY, off: OFF, cut: CUT, fade: FADE }, notices: [],
      tracks: Array.from({ length: Math.max(...patterns.map(pattern => pattern.tracks.length)) }, (_, t) => ({ name: `Track ${t + 1}`, gainDb: 0, mute: false })),
      song: patterns.map(pattern => pattern.index), patterns: patterns.map(pattern => ({ index: pattern.index, length: pattern.length })),
      instruments: instruments.map(({ index, name, kind }) => ({ index, name, kind })), ...info },
    patterns, instruments, folder: '/support/Polyend Imports/card song',
    files: files || instruments.filter(instrument => instrument.sample).map(instrument => ({ index: instrument.index, path: `/support/Polyend Imports/card song/${String(instrument.index).padStart(2, '0')} ${instrument.name}.wav`, bytes: 244 })),
    missing: [], problems: [], ...rest };
}
const rig = () => { const h = session(); h.I = h.win.STPolyendImport; h.convert = description => plain(h.I.convert(description)); return h; };
const fx = (type, value) => ({ type, value });
const effects = report => Object.fromEntries(report.effects.map(item => [`${item.how}: ${item.label}`, item.count]));

test('the project: tempo, swing, rows per beat, tracks, master, send effects, patterns and song order', async () => {
  const h = rig();
  const description = describe({
    patterns: [{ index: 1, length: 8, tracks: [rows(8, { 0: s(36, 0) }), rows(8, {}), rows(8, { 4: s(48, 3) })] }, { index: 2, length: 6, tracks: [rows(6, {}), rows(6, { 0: s(40, 3) }), rows(6, {})] },
      { index: 5, length: 4, tracks: [rows(4, {}), rows(4, {}), rows(4, {})] }],
    info: { name: 'Night drive', bpm: 131.5, swing: 62, rowsPerBeat: 8, master: { gainDb: -6 }, song: [1, 1, 2, 9, 1],
      tracks: [{ name: 'Drums', gainDb: 0, mute: false }, { name: 'Bass', gainDb: -6, mute: true }, { gainDb: 6, kind: 'midi' }],
      delay: { timeSeconds: .3, syncBeats: .75, feedback: .5, pingPong: true, returnDb: -6, filterHz: 2000 }, reverb: { size: .6, damping: .3, predelaySeconds: .02, diffusion: .5, returnDb: -96 } }
  });
  const { project: p, report } = h.convert(description);
  assert.equal(p.name, 'Night drive');
  assert.deepEqual([p.bpm, p.linesPerBeat, p.swing, p.version], [131.5, 8, .24, h.app.PROJECT_VERSION]);
  // A fader at 0 dB on the Tracker is a fader at 0 dB here (1.0), so the song comes out at the Tracker's level.
  assert.deepEqual(p.tracks.map(track => [track.name, track.volume, !!track.mute]), [['Drums', 1, false], ['Bass', .5012, true], ['Track 03', 1.9953, false]]);
  assert.equal(p.masterVolume, .5012);
  assert.ok(p.tracks.every(track => track.routingID), 'normalize() completed the project');
  // The delay follows the tempo at 3/16 (0.75 quarter notes); what the project has no setting for keeps its default.
  // A return at 0 dB is SuperTracker's default return level; the delay's filter is its tone (200 Hz to open).
  assert.deepEqual(p.delay, { time: .375, feedback: .5, mix: .1504, pingPong: true, sync: '1/8.', beats: .75, tone: .5 });
  assert.deepEqual(p.reverb, { size: .6, damping: .3, mix: 0, predelay: .02 });
  // Patterns keep their numbers in their names; the song refers to them by position; a slot without a pattern is said.
  assert.deepEqual(p.patterns.map(pattern => [pattern.id, pattern.name, pattern.length, pattern.steps.length, pattern.steps[0].length]), [[0, 'Pattern 01', 8, 3, 8], [1, 'Pattern 02', 6, 3, 6], [2, 'Pattern 05', 4, 3, 4]]);
  assert.deepEqual(p.sequence, [0, 0, 1, 0]);
  assert.equal(p.activePattern, 0);
  assert.deepEqual(report.lines, ['1 song slot names a pattern the Tracker did not send; it was left out.']);
  // A track plays the instrument it uses most, and has that instrument's sends.
  assert.deepEqual(p.tracks.map(track => [track.instrument, track.delaySend, track.reverbSend]), [[0, .25, 0], [1, .25, .1], [1, .25, .1]]);
  // A free delay time; a tempo-synced time that is no division becomes seconds.
  const free = h.convert(describe({ patterns: description.patterns, info: { delay: { timeSeconds: .21, syncBeats: 0, feedback: .2 } } })).project;
  assert.deepEqual(free.delay, { time: .21, feedback: .2, mix: .3 });
  const odd = h.convert(describe({ patterns: description.patterns, info: { bpm: 120, delay: { syncBeats: .9 } } })).project;
  assert.equal(odd.delay.time, .45);
  const none = h.convert(describe({ patterns: description.patterns })).project;
  assert.deepEqual([none.delay, none.reverb, none.swing, none.masterVolume], [{ time: .375, feedback: .35, mix: .3 }, { size: .7, damping: .4, mix: .25 }, 0, 1]);
});

test('instruments: sampler modes, points, level, tune, envelopes, filter, LFOs, slices, wavetable, granular, MIDI, unsupported', async () => {
  const h = rig();
  const instruments = [
    { index: 0, name: 'loop', kind: 'sample', sample: { bytes: 244 }, play: 'pingpong', start: .1, end: .9, loopStart: .2, loopEnd: .8, gainDb: -6, pan: -.5, tuneSemitones: 7, fineCents: -25,
      glideSeconds: .2, amp: { mode: 'envelope', amount: .5, delay: 0, hold: .1, attack: .01, decay: .3, sustain: .6, release: 1.5 }, filter: { type: 'bandpass', cutoffHz: 800, resonance: .4 },
      modulation: [{ target: 'cutoff', mode: 'envelope', amount: .5, delay: 0, attack: .02, decay: .25, sustain: .1, release: .3 }, { target: 'pan', mode: 'lfo', shape: 'triangle', amount: .3, cycleRows: 16 },
        { target: 'finetune', mode: 'lfo', shape: 'reverseSaw', amount: .2, cycleRows: 2 }, { target: 'position', mode: 'lfo', shape: 'sine', amount: 1, cycleRows: 8 },
        { target: 'pan', mode: 'envelope', amount: 1, attack: 0, decay: 1, sustain: 0, release: 0 }, { target: 'volume', mode: 'off' }],
      overdrive: .3, bitDepth: 12, delaySend: .4, reverbSend: .2 },
    { index: 2, name: 'back', kind: 'sample', sample: { bytes: 244 }, play: 'backward', amp: { mode: 'lfo', shape: 'square', amount: .7, cycleRows: 4 } },
    { index: 5, name: 'chop', kind: 'slice', sample: { bytes: 244 }, slices: [.5, 0, .25, 2, 'x'], selectedSlice: 2 },
    { index: 6, name: 'keys', kind: 'beatslice', sample: { bytes: 244 }, slices: [], firstSliceNote: 36 },
    { index: 7, name: 'table', kind: 'wavetable', sample: { bytes: 244 }, wavetable: { windowFrames: 2048, position: .25 } },
    { index: 8, name: 'cloud', kind: 'granular', sample: { bytes: 244 }, granular: { lengthSeconds: .05, position: .6, shape: 'gauss', loop: 'backward' }, amp: { mode: 'envelope', amount: 1, delay: .2, attack: 0, decay: 0, sustain: 1, release: 0 } },
    { index: 9, name: 'no audio', kind: 'sample', sample: { bytes: 100 } },
    { index: 10, name: 'empty slot', kind: 'sample' },
    { index: 48, name: 'Summit', kind: 'midi', midi: { channel: 3 } },
    { index: 49, name: 'ACD', kind: 'unsupported', reason: 'a synth of the Tracker+' },
    { index: 50, name: 'future', kind: 'hologram' }
  ];
  const files = [0, 2, 5, 6, 7, 8].map(index => ({ index, path: `/imports/${index}.wav`, bytes: 244 }));
  const { project: p, report } = h.convert(describe({ patterns: [{ index: 1, length: 4, tracks: [rows(4, {})] }], instruments, files }));
  const [loop, back, chop, keys, table, cloud, silent, slot, midi, synth, future] = p.instruments;
  assert.deepEqual(p.instruments.map(inst => [inst.id, inst.name, inst.type]), [[0, 'loop', 'sample'], [1, 'back', 'sample'], [2, 'chop', 'sample'], [3, 'keys', 'sample'], [4, 'table', 'sample'], [5, 'cloud', 'sample'],
    [6, 'no audio', 'sample'], [7, 'empty slot', 'sample'], [8, 'Summit', 'midi'], [9, 'ACD', 'sample'], [10, 'future', 'sample']]);
  const pick = (inst, keys) => Object.fromEntries(keys.map(key => [key, inst[key]]));
  assert.deepEqual(pick(loop, ['samplePath', 'mode', 'start', 'end', 'loopStart', 'loopEnd', 'volume', 'pan', 'tune', 'rootNote']),
    { samplePath: '/imports/0.wav', mode: 'pingpong', start: .1, end: .9, loopStart: .2, loopEnd: .8, volume: .2506, pan: -.5, tune: 6.75, rootNote: 60 });
  assert.deepEqual(pick(loop, ['attack', 'decay', 'sustain', 'release']), { attack: .01, decay: .3, sustain: .6, release: 1.5 });
  assert.deepEqual(pick(loop, ['filterType', 'cutoff', 'resonance', 'drive', 'bitDepth']), { filterType: 'bandpass', cutoff: 800, resonance: .4, drive: .3, bitDepth: 12 });
  assert.deepEqual(pick(loop, ['filterAttack', 'filterDecay', 'filterSustain', 'filterRelease', 'filterEnvAmount']), { filterAttack: .02, filterDecay: .25, filterSustain: .1, filterRelease: .3, filterEnvAmount: .5 });
  // Two LFO slots, tempo-synced: 16 rows at 4 rows a beat are 4 beats. The third LFO and the pan envelope are said.
  assert.deepEqual(pick(loop, ['lfoTarget', 'lfoShape', 'lfoDepth', 'lfoSync', 'lfoBeats', 'lfo2Target', 'lfo2Shape', 'lfo2Depth', 'lfo2Sync', 'lfo2Beats']),
    { lfoTarget: 'pan', lfoShape: 'triangle', lfoDepth: .3, lfoSync: true, lfoBeats: 4, lfo2Target: 'pitch', lfo2Shape: 'saw', lfo2Depth: .2, lfo2Sync: true, lfo2Beats: .5 });
  // A backward loop has no counterpart; a volume LFO takes the place of the envelope; no filter is an open low-pass.
  assert.deepEqual(pick(back, ['mode', 'volume', 'attack', 'decay', 'sustain', 'filterType', 'cutoff', 'resonance', 'lfoTarget', 'lfoShape', 'lfoDepth', 'lfoBeats']),
    { mode: 'pingpong', volume: 1, attack: 0, decay: 0, sustain: 1, filterType: 'lowpass', cutoff: 20000, resonance: 0, lfoTarget: 'volume', lfoShape: 'square', lfoDepth: .7, lfoBeats: 1 });
  assert.deepEqual(pick(chop, ['mode', 'slicePoints', 'slices', 'sliceCount']), { mode: 'slice', slicePoints: [0, .25, .5], slices: [0, .25, .5], sliceCount: 3 });
  assert.deepEqual([keys.mode, keys.sliceCount, keys.slicePoints, keys.rootNote], ['slice', 16, undefined, 36], 'no slice markers: the sampler\'s equal slices; the note of slice 1 is the root note');
  assert.deepEqual(pick(table, ['mode', 'wavetablePosition', 'wavetableFrameSize']), { mode: 'wavetable', wavetablePosition: .25, wavetableFrameSize: 2048 });
  assert.deepEqual(pick(cloud, ['mode', 'grainSize', 'grainPosition', 'grainShape', 'grainLoop']), { mode: 'granular', grainSize: .05, grainPosition: .6, grainShape: 'sine', grainLoop: 'backward' });
  assert.deepEqual([silent.samplePath, slot.samplePath], ['', '']);
  assert.deepEqual(pick(midi, ['type', 'midiChannel', 'midiOutput', 'samplePath']), { type: 'midi', midiChannel: 3, midiOutput: 0, samplePath: '' });
  assert.deepEqual([synth.samplePath, synth.mode, future.samplePath], ['', 'oneshot', ''], 'an empty sampler under the instrument\'s name');
  assert.deepEqual(report.instruments, [{ name: 'ACD', reason: 'a synth of the Tracker+' }, { name: 'future', reason: 'kind "hologram"' }]);
  assert.deepEqual(report.missingSamples, ['no audio'], 'a slot that never had audio is not missing one');
  assert.deepEqual(report.lines, [
    'Instrument "ACD" is not supported (a synth of the Tracker+): an empty instrument takes its place',
    'Instrument "future" is not supported (kind "hologram"): an empty instrument takes its place',
    'Instrument "no audio": its sample is missing',
    "An instrument's glide time is left out (1 instrument)",
    'The hold stage of an envelope is left out (1 instrument)',
    'A reverse saw LFO plays as a saw (1 instrument)',
    'More than two LFOs: the others are left out (1 instrument)',
    'An envelope on pan is left out (1 instrument)',
    'A backward loop plays as a ping-pong loop (1 instrument)',
    'The delay stage of an envelope is left out (1 instrument)'
  ]);
});

test('steps: notes, the special notes, instruments by their Tracker number; volume takes the place of the instrument\'s level', async () => {
  const h = rig();
  const quiet = { index: 4, name: 'quiet', kind: 'sample', sample: { bytes: 244 }, gainDb: -24, delaySend: .25 };
  const synth = { index: 48, name: 'MIDI 1', kind: 'midi', midi: { channel: 1, velocity: 90, cc: [1, 7, 10, 128, 129, 130] } };
  const { project: p, report } = h.convert(describe({ instruments: [kick, { ...bass, gainDb: -6, reverbSend: 0 }, quiet, synth], patterns: [
    { index: 1, length: 10, tracks: [
      rows(10, { 0: s(60, 0), 1: s(127, 3, ['volume', 50]), 2: s(OFF), 3: s(0, 3), 4: s(CUT), 5: s(FADE), 6: s(62, 255), 7: s(64, 9, ['volume', 25]), 8: s(EMPTY, 255, null, ['volume', 0]), 9: s(65, 0, ['volume', 25]) }),
      rows(10, { 0: s(60, 48), 1: s(61, 48, ['volume', 50]), 2: s(60, 4, ['volume', 100]), 3: s(60, 4, ['volume', 50]), 4: s(60, 4) })
    ] },
    { index: 2, length: 4, tracks: [rows(4, { 0: s(48, 0), 2: s(EMPTY, 255, ['off', 0]), 3: s(50, 0, ['off', 0]) }), rows(4, {})] }
  ] }));
  const [a, m] = p.patterns[0].steps, b = p.patterns[1].steps[0];
  const cell = step => step && [step.note, step.instrument, step.velocity, step.gate, step.fx1 || null, step.fx2 || null];
  assert.deepEqual(a.map(cell), [
    [60, 0, 100, 0, null, null],
    // The bass is at -6 dB: a volume of 0 dB is twice its level. The volume effect goes up to 200%.
    [127, 1, 100, 0, fx('volume', 1.995), null],
    [-1, 1, 100, 0, null, null],
    [0, 1, 100, 0, null, null],
    [-2, 1, 100, 0, null, null],
    // A fade note: the Fade out effect on a step without a note.
    [-3, 1, 100, 0, fx('fade', 1), null],
    [62, 1, 100, 0, null, null],
    // -6 dB on the bass is its own level: a factor of (nearly) 1, in the column the Tracker has it in.
    [64, 1, 100, 0, fx('volume', .998), null],
    // Without a note, in the second column: the sounding note goes to silence from this row.
    [-3, 1, 100, 0, null, fx('volume', 0)],
    // -6 dB on the kick (0 dB): half.
    [65, 0, 100, 0, fx('volume', .5), null]
  ]);
  // A MIDI channel: its velocity, or the volume as velocity. The quiet sample (-24 dB) far above twice its level:
  // it plays at twice, and that is said.
  assert.deepEqual(m.slice(0, 5).map(step => [step.note, step.instrument, step.velocity, step.fx1 || null]), [[60, 3, 90, null], [61, 3, 100, null], [60, 2, 100, fx('volume', 2)], [60, 2, 100, fx('volume', 2)], [60, 2, 100, null]]);
  assert.deepEqual(b.map(step => step && [step.note, step.instrument, step.velocity]), [[48, 0, 100], null, [-1, 0, 100], [50, 0, 100]]);
  assert.deepEqual(effects(report), { "approximated: Volume (more than twice the instrument's level: it plays at twice)": 2 });
  assert.ok(report.lines.includes('1 note names an instrument the Tracker did not describe; it plays the instrument before it on the track.'));
  assert.ok(p.patterns.every(pattern => pattern.automation.length === 0), 'no automation lanes');
  assert.ok(!('stepEffects' in p), 'an import plays by the one rule: step effects hold until the next note');

  // A fade note on a step that already has two effects is a note off.
  const full = h.convert(describe({ patterns: [{ index: 1, length: 2, tracks: [rows(2, { 0: s(60, 0), 1: s(FADE, 255, ['pan', 75], ['delaySend', 50]) })] }] }));
  assert.deepEqual([full.project.patterns[0].steps[0][1].note, effects(full.report)], [-1, { 'approximated: Fade (plays as a note off: the step has two effects)': 1 }]);
  // Steps may also come as objects; another value for "no note".
  const objects = h.convert(describe({ patterns: [{ index: 1, length: 3, tracks: [[{ note: 60, instrument: 3, fx1: F.chance, fx1Value: 50, fx2: 0, fx2Value: 0 }, { note: 200 }, { note: 61, instrument: 0 }]] }],
    info: { notes: { empty: 200, off: 254, cut: 253, fade: 252 } } })).project.patterns[0].steps[0];
  assert.deepEqual(objects.map(step => step && [step.note, step.instrument, step.fx1 || null]), [[60, 1, fx('probability', .5)], null, [61, 0, null]]);
});

test('note effects: chance, roll, micro-move, reverse, position, slice, glide as a time, gate length; Effect off ends a roll', async () => {
  const h = rig();
  const chop = { index: 5, name: 'chop', kind: 'slice', sample: { bytes: 244 }, slices: [0, .5], selectedSlice: 2, delaySend: .25 };
  const { project: p, report } = h.convert(describe({ instruments: [kick, bass, chop], patterns: [{ index: 1, length: 12, tracks: [
    rows(12, { 0: s(60, 0, ['chance', 75], ['microtiming', 50]), 1: s(60, 0, ['roll', 4]), 3: s(EMPTY, 255, ['effectOff', 0]), 4: s(62, 0, ['roll', 2]), 5: s(EMPTY, 255, null, ['gizmo', 1]),
      6: s(EMPTY, 255, null, ['pan', 75]), 7: s(64, 0, ['glide', 30]), 8: s(52, 0, ['glide', 30], ['position', 25]), 9: s(53, 0, ['gateLength', 50]), 10: s(EMPTY, 255, ['chance', 50]), 11: s(60, 0, ['roll@slow', 0]) }),
    rows(12, { 0: s(60, 0, ['reverse', 1]), 1: s(61, 0), 2: s(EMPTY, 255, ['reverse', 1]), 3: s(EMPTY, 255, ['reverse', 0]), 4: s(EMPTY, 255, ['position', 50]), 5: s(EMPTY, 255, ['slice', 2]),
      6: s(60, 0, ['roll', 3]), 7: s(61, 0), 8: s(60, 0, ['roll', 1]) }),
    rows(12, { 0: s(60, 5), 1: s(61, 5, ['slice', 1]), 2: s(62, 5, ['slice', 99]), 3: s(63, 5, ['chance', 10], ['microtiming', 10]) })
  ] }] }));
  const [a, b, c] = p.patterns[0].steps;
  const f = step => step && [step.note, step.fx1 || null, step.fx2 || null, step.gate];
  assert.deepEqual(a.map(f), [
    [60, fx('probability', .75), fx('microtiming', .5), 0],
    // A roll holds until the next note, as SuperTracker's ratchet does over the empty rows after it...
    [60, fx('ratchet', 4), null, 0],
    null,
    // ...and Effect off in its column ends it: an effect that sets nothing, which stops the ratchet.
    [-3, fx('microtiming', 0), null, 0],
    [62, fx('ratchet', 2), null, 0],
    null,                                                    // an effect without a counterpart in the other column: the roll goes on
    // An effect in the other column leaves the Tracker's roll alone, but would stop SuperTracker's ratchet: the
    // ratchet is written again beside it.
    [-3, fx('ratchet', 2), fx('pan', .5), 0],
    // Glide is a time: 0.3 s are 2.4 rows at 120 BPM and 4 rows a beat.
    [64, fx('portamento', 2.4), null, 0],
    [52, fx('portamento', 2.4), fx('offset', .25), 0],
    [53, null, null, .5],
    null,
    [60, null, null, 0]
  ]);
  // Reverse, position and slice on a step without a note act on the note that sounds.
  assert.deepEqual(b.map(f), [[60, fx('reverse', 1), null, 0], [61, null, null, 0], [-3, fx('reverse', 1), null, 0], [-3, fx('reverse', 0), null, 0], [-3, fx('offset', .5), null, 0], [-3, fx('slice', 2), null, 0],
    [60, fx('ratchet', 3), null, 0], [61, null, null, 0], [60, fx('ratchet', 1), null, 0], null, null, null]);
  // A "slice" instrument plays its selected slice unless the step names one; a step with two effects has no room for it.
  assert.deepEqual(c.slice(0, 4).map(f), [[60, fx('slice', 2), null, 0], [61, fx('slice', 1), null, 0], [62, fx('slice', 99), null, 0], [63, fx('probability', .1), fx('microtiming', .1), 0]]);
  assert.deepEqual(effects(report), { 'not converted: Gizmo': 1, 'not converted: Roll (slower than one hit a row)': 1, 'not converted: Chance (on a step without a note)': 1, 'dropped: Selected slice': 1 });
  assert.deepEqual(p.patterns[0].automation, []);
});

test('effects that set a value become the step effect of their kind, on the same step and in the same column, in place of the instrument\'s own', async () => {
  const h = rig();
  const tuned = { ...bass, tuneSemitones: 12, fineCents: 20, pan: .5, reverbSend: 0, modulation: [{ target: 'pan', mode: 'lfo', shape: 'triangle', amount: .3, cycleRows: 16 }] };
  const table = { index: 7, name: 'table', kind: 'wavetable', sample: { bytes: 244 }, play: 'forward', wavetable: { windowFrames: 2048, windows: 16, position: .25 }, delaySend: .25 };
  const { project: p, report } = h.convert(describe({ instruments: [kick, tuned, table], patterns: [
    { index: 1, length: 8, tracks: [
      rows(8, { 0: s(48, 3), 1: s(50, 3, ['tune', 7], ['pan', 50]), 2: s(EMPTY, 255, ['finetune', -50]), 3: s(EMPTY, 255, null, ['effectOff', 0]), 4: s(52, 3, ['lowpass', 50], ['resonance', 50]),
        5: s(EMPTY, 255, ['lowpass', 0]), 6: s(53, 3), 7: s(54, 0, ['highpass', 50]) }),
      rows(8, { 0: s(60, 0), 2: s(60, 0, ['delaySend', 80], ['overdrive', 40]), 3: s(61, 0), 4: s(60, 7, ['position', 40]), 5: s(60, 0, ['bitDepth', 8], ['reverbSend', 30]), 6: s(60, 0) }),
      rows(8, { 0: s(60, 3, ['highpass', 10], ['lfoPanRate', 8]), 1: s(EMPTY, 255, ['effectOff', 0]), 2: s(60, 0, ['lfoPanRate', 8]) })
    ] }
  ] }));
  const f = step => step && [step.note, step.fx1 || null, step.fx2 || null];
  assert.deepEqual([p.instruments[1].tune, p.instruments[1].pan, p.instruments[1].lfoTarget], [12.2, .5, 'pan']);
  assert.deepEqual(p.patterns[0].steps[0].map(f), [
    [48, null, null],
    // The bass is tuned +12 and pans 0.5. Tune 7 and pan centre take the place of those: SuperTracker's pitch and
    // pan effects are offsets, so the differences -5 and -0.5.
    [50, fx('pitch', -5), fx('pan', -.5)],
    // Finetune -50 in place of the bass's +20 cents: -70. It takes the column of the tune, as on the Tracker.
    [-3, fx('finetune', -70), null],
    // Effect off in the pan's column: an effect that sets nothing there.
    [-3, null, fx('microtiming', 0)],
    // The filter effects carry their type; the resonance effect beside it.
    [52, fx('lowpass', 1000), fx('resonance', .5)],
    [-3, fx('lowpass', 20), null],
    [53, null, null],
    [54, fx('highpass', 10010), null]
  ]);
  assert.deepEqual(p.patterns[0].steps[1].map(f), [[60, null, null], null, [60, fx('delay', .8), fx('drive', .4)], [61, null, null], [60, fx('position', .4), null], [60, fx('bitDepth', 8), fx('reverb', .3)], [60, null, null], null]);
  // A high-pass on an instrument whose own filter is a low-pass is a high-pass. The pan LFO of the bass at a cycle
  // of 8 rows: 1 Hz at 120 BPM. Effect off where nothing of SuperTracker's holds... the high-pass holds: ended.
  // The kick has no pan LFO: its rate effect has no counterpart.
  assert.deepEqual(p.patterns[0].steps[2].slice(0, 3).map(f), [[60, fx('highpass', 2018), fx('lfoRate', 1)], [-3, fx('microtiming', 0), null], [60, null, null]]);
  assert.deepEqual([p.instruments[0].filterType, p.instruments[0].cutoff], ['lowpass', 20000], 'an instrument without a filter stays an open low-pass');
  assert.deepEqual(effects(report), { 'not converted: Pan LFO': 1 });
  assert.ok(p.patterns.every(pattern => pattern.automation.length === 0), 'no automation lanes');
  // Instruments with different sends on one track: the track has the send of the instrument it plays most; a note
  // of another one carries its own.
  const sends = h.convert(describe({ patterns: [{ index: 1, length: 5, tracks: [rows(5, { 0: s(60, 0), 1: s(60, 0), 2: s(60, 3), 3: s(60, 0), 4: s(61, 3, ['pan', 0], ['tune', 0]) })] }] }));
  assert.deepEqual([sends.project.tracks[0].reverbSend, sends.project.tracks[0].delaySend], [0, .25]);
  assert.deepEqual(sends.project.patterns[0].steps[0].map(step => step.fx1 || null), [null, null, fx('reverb', .1), null, fx('pan', -1)]);
  assert.deepEqual(effects(sends.report), { 'dropped: Reverb send of the instrument': 1 });
});

test('a table that says "of the step" or "on the track": ended on the next row, written again on later notes, carried along the song', async () => {
  const h = rig();
  const tuned = { ...bass, gainDb: -6, tuneSemitones: 12, pan: .5, reverbSend: 0 };
  const { project: p, report } = h.convert(describe({ instruments: [kick, tuned], patterns: [
    { index: 1, length: 12, tracks: [
      rows(12, { 0: s(60, 3, ['pan@step', 75], ['tune@step', 7]), 1: s(60, 0, ['volume@track', 50]), 2: s(61, 0), 3: s(62, 3), 4: s(63, 0, ['volume@track', 100]), 5: s(60, 0, ['reverse@track', 1]), 6: s(61, 0),
        7: s(62, 0, ['chance', 50], ['microtiming', 50]), 8: s(60, 0, ['reverse@track', 0]), 9: s(60, 0), 10: s(60, 0, ['roll@step', 3]) }),
      rows(12, { 0: s(60, 0, ['pan@track', 75], ['delaySend@track', 80]) }),
      rows(12, { 0: s(60, 0, ['bitDepth@track', 8]), 1: s(61, 0), 2: s(62, 3), 3: s(63, 0, ['highpass@step', 50]) })
    ] },
    { index: 2, length: 2, tracks: [rows(2, { 0: s(60, 0) }), rows(2, { 0: s(60, 0) }), rows(2, {})] },
    { index: 3, length: 2, tracks: [rows(2, { 0: s(60, 0) }), rows(2, { 0: s(60, 0) }), rows(2, {})] }
  ], info: { song: [1, 2] } }));
  const f = step => step && [step.fx1 || null, step.fx2 || null];
  assert.deepEqual(p.patterns[0].steps[0].map(f), [
    [fx('pan', 0), fx('pitch', -5)],
    // Volume on the track: on every later note, relative to the instrument that plays it, until it is back at 0 dB.
    [fx('volume', .5), null], [fx('volume', .5), null], [fx('volume', .998), null], [fx('volume', 1), null],
    // Reverse on the track is written again; where the step is full it is left out and counted.
    [fx('reverse', 1), null], [fx('reverse', 1), null], [fx('probability', .5), fx('microtiming', .5)], [null, null], [null, null],
    // A roll of the step only: SuperTracker's ratchet would go on over the next row.
    [fx('ratchet', 3), null], [fx('microtiming', 0), null]
  ]);
  assert.deepEqual(p.patterns[0].steps[1][0], { note: 60, instrument: 0, velocity: 100, gate: 0, fx1: fx('pan', .5), fx2: fx('delay', .8) });
  // Bit depth on the track until a note of another instrument; a high-pass of the step only ends on the next row.
  assert.deepEqual(p.patterns[0].steps[2].slice(0, 5).map(f), [[fx('bitDepth', 8), null], [fx('bitDepth', 8), null], [null, null], [fx('highpass', 10010), null], [fx('microtiming', 0), null]]);
  // Along the song: pan is forgotten at the pattern change, the delay send is not. Pattern 3 is not in the song.
  assert.deepEqual(f(p.patterns[1].steps[1][0]), [fx('delay', .8), null]);
  assert.deepEqual(f(p.patterns[2].steps[1][0]), [null, null]);
  assert.deepEqual(effects(report), { 'dropped: Reverse': 1 });
  assert.ok(report.lines.includes('Effect Reverse: left out where a step was full (once)'));
});

test('break pattern, the off effect, and everything that has no counterpart is counted by its label', async () => {
  const h = rig();
  const { project: p, report } = h.convert(describe({ patterns: [
    { index: 1, length: 16, tracks: [rows(16, { 0: s(60, 0, ['lfoVolumeRate', 4]), 1: s(61, 0, ['lfoVolumeRate', 8], ['gizmo', 1]), 2: s(EMPTY, 255, ['tempo', 140]), 3: s(62, 0, [99, 1]), 9: s(63, 0) }),
      rows(16, { 5: s(60, 0, ['breakPattern', 0]), 6: s(61, 0) })] }
  ], info: { notices: ['Performance mode settings are not part of the description.', '', 7] }, problems: ['Pattern 9 has step data of version 3; this SuperTracker reads version 1; it was left out.'] }));
  assert.equal(p.patterns[0].length, 6, 'the pattern ends after the break row');
  assert.deepEqual(p.patterns[0].steps.map(track => track.length), [6, 6]);
  assert.equal(p.patterns[0].steps[1][5].note, 60);
  assert.deepEqual(effects(report), { 'not converted: Volume LFO': 2, 'not converted: Gizmo': 1, 'not converted: Tempo': 1, 'not converted: Effect 99': 1 });
  assert.deepEqual(report.notices, ['Performance mode settings are not part of the description.', '7']);
  assert.deepEqual(report.lines, ['Effect Volume LFO: not converted (2 times)', 'Effect Gizmo: not converted (once)', 'Effect Tempo: not converted (once)', 'Effect Effect 99: not converted (once)',
    'Pattern 9 has step data of version 3; this SuperTracker reads version 1; it was left out.', 'Performance mode settings are not part of the description.', '7']);
  assert.equal(report.notice, "Imported from a Polyend Tracker project. The conversion is not exact: SuperTracker's audio engine is not the Tracker's, so levels, filters, envelopes, delay and reverb will sound close "
    + 'but not the same. Synth instruments of the Tracker+ and the Tracker Mini are not supported.');
});

test('the effect table: linear ranges, points, missing keys', async () => {
  const h = rig(), I = h.I;
  const linear = I.fxEntry({ id: 2, name: 'pan', min: 0, max: 100, lo: -1, hi: 1 });
  assert.deepEqual([I.plainValue(linear, 0), I.plainValue(linear, 50), I.plainValue(linear, 100), I.plainValue(linear, 150)], [-1, 0, 1, 2]);
  assert.deepEqual([linear.persist, linear.reset, linear.label, linear.key], ['step', 'never', 'pan', 'pan']);
  const curve = I.fxEntry({ id: 4, name: 'lowpass', points: [[100, 20000], [0, 20], [50, 1000]], lo: 0, hi: 1, min: 0, max: 100, persist: 'NOTE', reset: 'pattern' });
  assert.deepEqual([-5, 0, 25, 50, 75, 100, 300].map(value => I.plainValue(curve, value)), [20, 20, 510, 1000, 10500, 20000, 20000]);
  assert.deepEqual([curve.persist, curve.reset], ['note', 'pattern']);
  const raw = I.fxEntry({ id: 9, name: 'Gizmo', unit: 'raw' });
  assert.deepEqual([I.plainValue(raw, 7), raw.key, raw.label], [7, 'gizmo', 'Gizmo']);
  const flat = I.fxEntry({ id: 1, name: 'x', min: 5, max: 5, lo: 3, hi: 9 });
  assert.equal(I.plainValue(flat, 5), 3);
  assert.deepEqual(plain(I.fxEntry(null)), { id: 0, name: 'effect', key: 'effect', label: 'effect', unit: '', min: 0, max: 0, lo: null, hi: null, points: null, persist: 'step', reset: 'never' });
});

test('odd input never throws and always gives a complete project', async () => {
  const h = rig();
  const complete = project => {
    assert.ok(project.tracks.length >= 1 && project.instruments.length >= 1 && project.patterns.length >= 1 && project.sequence.length >= 1);
    for (const pattern of project.patterns) {
      assert.ok(pattern.length >= 1 && pattern.length <= 256); assert.equal(pattern.steps.length, project.tracks.length);
      for (const track of pattern.steps) assert.equal(track.length, pattern.length);
      assert.equal(pattern.automation.length, 0);
      for (const step of pattern.steps.flat()) for (const effect of [step?.fx1, step?.fx2]) assert.ok(!effect || (Number.isFinite(effect.value) && effect.value >= h.ST.FX[effect.type][0] - 1e-9 && effect.value <= h.ST.FX[effect.type][1] + 1e-9), JSON.stringify(effect));
    }
    assert.ok(project.sequence.every(id => project.patterns.some(pattern => pattern.id === id)));
    assert.ok(project.tracks.every(track => project.instruments[track.instrument]));
    assert.ok(Number.isFinite(project.bpm) && project.bpm >= 20 && project.bpm <= 400);
    JSON.stringify(project);
  };
  for (const odd of [null, undefined, {}, 7, 'x', [], { info: 5, patterns: 'x', instruments: [null, 3, {}], files: [null, {}, { index: 'a', path: 5 }], problems: [null, 4] },
    { info: { name: 99, bpm: 'fast', swing: 400, rowsPerBeat: 1000, tracks: 'no', master: 3, delay: 'x', reverb: [], song: [null, 'x', 1e9], patterns: 4, notes: 9, fx: [null, 3, { id: 'a' }, { id: 1 }, { id: 1, name: {} }], notices: 'no' },
      patterns: [{ index: 1, length: -5, tracks: [[1, 'x', null, [NaN, 'q'], { note: 60 }, [60, 1e9, 1, 1e9, 1, -1e9]], 5, null] }, null, 'x', { index: 1 }, { index: 'b', length: 1e9, tracks: [[]] }] },
    { info: { bpm: 9999, tracks: Array.from({ length: 300 }, () => ({ name: 'x'.repeat(900), gainDb: 900, mute: 'yes' })), fx: FX, song: Array.from({ length: 5000 }, () => 1) },
      patterns: [{ index: 1, length: 300, tracks: Array.from({ length: 300 }, () => rows(300, { 0: s(60, 0, ['lowpass', 1e9], ['pan', -1e9]), 299: s(61, 0, ['volume', -5], ['roll', 1e9]) })) }],
      instruments: [{ index: 0, name: '', kind: 'sample', sample: 7, play: 9, start: 5, end: -5, loopStart: 'a', gainDb: 1e9, pan: -9, tuneSemitones: 1e9, amp: 4, filter: { type: 'notch', cutoffHz: -1, resonance: 9 },
        modulation: [null, 4, { mode: 'lfo' }, { mode: 'lfo', target: 'cutoff', cycleRows: 0, amount: 9 }], slices: 'x', wavetable: 3, granular: null, bitDepth: 900, overdrive: -3 }] }]) {
    const result = h.convert(odd);
    complete(result.project);
    assert.ok(Array.isArray(result.report.lines) && result.report.notice.startsWith('Imported from a Polyend Tracker project.'));
  }
  const wide = h.convert({ info: { tracks: Array.from({ length: 300 }, () => ({})) }, patterns: [] }).project;
  assert.equal(wide.tracks.length, 64, 'at most 64 tracks');
  const extreme = h.convert({ info: { fx: FX }, patterns: [{ index: 1, length: 2, tracks: [[s(60, 0, ['lowpass', 1e9], ['pan', -1e9]), s(61, 0, ['volume', -5], ['roll', 1e9])]] }], instruments: [kick] }).project.patterns[0];
  assert.deepEqual(extreme.steps[0].map(step => [step.velocity, step.fx1, step.fx2]), [[100, fx('lowpass', 20000), fx('pan', -1)], [100, fx('volume', 0), fx('ratchet', 8)]], 'values are held to their ranges');
});

// ---- The flow -------------------------------------------------------------------------------------------------------
const imported = () => describe({ patterns: [{ index: 1, length: 4, tracks: [rows(4, { 0: s(60, 0, ['gizmo', 1]) })] }], info: { name: 'Card song', notices: ['A notice from the Tracker.'] } });
const bodyText = h => String(h.element('#overlay').innerHTML || '').replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
function flowRig() {
  const h = rig();
  h.appToast = () => String(h.element('#toast-region').innerHTML || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');
  h.count = command => h.calls.filter(call => call.command === command).length;
  h.replies['polyend.projects'] = () => ({ supported: true, card: true, workspace: true, projects: ['alpha', 'beta <b>', 'gamma'] });
  h.replies['polyend.importProject'] = () => imported();
  h.replies['polyend.importCancel'] = () => ({ cancelled: true });
  h.click = async id => { h.element(id).onclick(); await h.settle(); };
  return h;
}

test('the palette command: the card\'s projects in a dialog, the import replaces the session, the notice follows', async () => {
  const h = flowRig();
  assert.ok(h.ST.commands.some(command => command[0] === 'importPolyendProject' && command[1] === 'Import Project from Polyend Tracker…'), 'in the palette');
  assert.ok(h.app.hasCommand('importPolyendProject'), 'with a handler');
  await h.connect({ device: DEVICE_0_2_0 });
  h.ST.perform('importPolyendProject'); await h.settle();
  assert.equal(h.state.modal, 'polyend-import');
  const html = h.element('#overlay').innerHTML;
  assert.match(html, /<option value="w">Last open project \(working copy\)<\/option><option value="0">alpha<\/option><option value="1">beta &lt;b&gt;<\/option><option value="2">gamma<\/option>/);
  assert.match(html, /aria-label="Import Project from Polyend Tracker"/);
  assert.equal(h.element('#polyend-import-list').value, 'w', 'the working copy is chosen first');
  // Cancel: nothing happens.
  const before = h.state.project;
  await h.click('#polyend-import-cancel');
  assert.equal(h.state.modal, null); assert.equal(h.count('polyend.importProject'), 0); assert.equal(h.state.project, before);

  h.ST.perform('importPolyendProject'); await h.settle();
  h.element('#polyend-import-list').value = '1';
  await h.click('#polyend-import-go');
  assert.deepEqual(plain(h.calls.filter(call => call.command === 'polyend.importProject').map(call => call.payload)), [{ name: 'beta <b>' }]);
  // The session is the imported project, new and unsaved.
  assert.notEqual(h.state.project, before);
  assert.equal(h.state.project.name, 'Card song');
  assert.equal(h.state.project.instruments[0].samplePath, '/support/Polyend Imports/card song/00 kick.wav');
  assert.equal(h.state.dirty, true, 'never saved: Save asks where');
  assert.deepEqual([h.state.undo.length, h.state.redo.length], [0, 0]);
  assert.ok(h.count('project.new') >= 1, 'the host starts an untitled session');
  // The notice, always, with the list.
  assert.equal(h.state.modal, 'polyend-import-notice');
  assert.equal(bodyText(h), "Imported from a Polyend Tracker project × Imported from a Polyend Tracker project. The conversion is not exact: SuperTracker's audio engine is not the Tracker's, so levels, filters, "
    + 'envelopes, delay and reverb will sound close but not the same. Synth instruments of the Tracker+ and the Tracker Mini are not supported. Not converted, or only approximated, in this project: '
    + 'Effect Gizmo: not converted (once) A notice from the Tracker. OK');
  await h.click('#polyend-import-ok');
  assert.equal(h.state.modal, null);
  assert.equal(h.I.busy, false);

  // The working copy is an empty name; a project without anything to report still gets the notice.
  h.replies['polyend.importProject'] = () => describe({ patterns: [{ index: 1, length: 4, tracks: [rows(4, { 0: s(60, 0) })] }] });
  h.state.dirty = false;
  h.ST.perform('importPolyendProject'); await h.settle();
  await h.click('#polyend-import-go');
  assert.deepEqual(plain(h.calls.filter(call => call.command === 'polyend.importProject').at(-1).payload), { name: '' });
  assert.match(bodyText(h), /Synth instruments of the Tracker\+ and the Tracker Mini are not supported\. Everything in this project had a counterpart\. OK$/);
});

test('unsaved changes are asked about first, as before any session replacement', async () => {
  const h = flowRig();
  await h.connect({ device: DEVICE_0_2_0 });
  const before = h.state.project;
  h.state.dirty = true;
  h.ST.perform('importPolyendProject'); await h.settle();
  await h.click('#polyend-import-go');
  assert.equal(h.state.modal, 'unsaved');
  assert.equal(h.count('polyend.importProject'), 0, 'nothing is read from the card before the answer');
  await h.click('#unsaved-cancel');
  assert.equal(h.state.project, before); assert.equal(h.state.dirty, true); assert.equal(h.count('polyend.importProject'), 0);
  h.ST.perform('importPolyendProject'); await h.settle();
  await h.click('#polyend-import-go');
  await h.click('#unsaved-discard');
  assert.equal(h.state.project.name, 'Card song');
  assert.equal(h.state.modal, 'polyend-import-notice');
});

test('progress with Cancel; a failure is a toast and the session stays', async () => {
  const h = flowRig();
  await h.connect({ device: DEVICE_0_2_0 });
  const before = h.state.project;
  let seen = null;
  h.replies['polyend.importProject'] = () => {
    // While the host reads the card: the progress dialog follows the events, and Cancel asks the host to stop.
    assert.equal(h.state.modal, 'polyend-import-progress');
    assert.match(bodyText(h), /^Importing from the Tracker × alpha The Tracker opens the project… Cancel$/);
    h.emit('polyend.importProgress', { phase: 'samples', done: 500, total: 1000, name: 'alpha' });
    seen = [h.element('#polyend-import-phase').textContent, h.element('#polyend-import-bar').value, plain(h.I.current)];
    h.element('#polyend-import-stop').onclick();
    throw new Error('The import was cancelled.');
  };
  h.ST.perform('importPolyendProject'); await h.settle();
  h.element('#polyend-import-list').value = '0';
  await h.click('#polyend-import-go');
  assert.deepEqual(seen, ['Reading the samples…', 58, { phase: 'samples', text: 'Reading the samples…', percent: 58 }]);
  assert.equal(h.count('polyend.importCancel'), 1);
  assert.equal(h.appToast(), 'Import cancelled');
  assert.equal(h.state.project, before); assert.equal(h.state.modal, null); assert.equal(h.I.busy, false);
  // A failure: the host's sentence.
  h.replies['polyend.importProject'] = () => { throw new Error('The Tracker did not find that project on its card.'); };
  h.ST.perform('importPolyendProject'); await h.settle();
  await h.click('#polyend-import-go');
  assert.equal(h.appToast(), 'The Tracker did not find that project on its card.');
  assert.equal(h.state.project, before); assert.equal(h.state.modal, null); assert.equal(h.I.busy, false);
  assert.equal(h.count('polyend.importCancel'), 1);
});

test('a Tracker that cannot: older firmware, a Tracker+ or Mini, no card, an empty card, not connected', async () => {
  const h = flowRig();
  const tryIt = async () => { h.ST.perform('importPolyendProject'); await h.settle(); return h.appToast(); };
  assert.equal(await tryIt(), 'Polyend Tracker support is off. Turn it on in Settings first.');
  h.link = h.status({ connected: false, device: null }); h.emit('polyend.status', h.link); await h.settle();
  assert.equal(await tryIt(), 'Connect the Polyend Tracker with USB first.');
  // Protocol 1.6 and below: no capability bit, so the card is not even asked.
  await h.connect();
  assert.equal(await tryIt(), "Importing a project from the Tracker's card needs controller firmware 0.2.0 or later on an Original Tracker.");
  await h.connect({ device: { ...DEVICE_0_2_0, fwVersion: '0.2.0-mini', caps: 60 } });
  assert.equal(await tryIt(), "Importing a project from the Tracker's card needs controller firmware 0.2.0 or later on an Original Tracker.");
  assert.equal(h.count('polyend.projects'), 0); assert.equal(h.state.modal, null);
  await h.connect({ device: DEVICE_0_2_0 });
  h.replies['polyend.projects'] = () => ({ supported: true, card: false, workspace: false, projects: [] });
  assert.equal(await tryIt(), 'No SD card in the Tracker. Insert the card and try again.');
  h.replies['polyend.projects'] = () => ({ supported: true, card: true, workspace: false, projects: [] });
  assert.equal(await tryIt(), "The Tracker's card has no projects.");
  h.replies['polyend.projects'] = () => ({ supported: false, card: false, workspace: false, projects: [], message: 'The host says no.' });
  assert.equal(await tryIt(), 'The host says no.');
  h.replies['polyend.projects'] = () => { throw new Error('The Tracker did not answer with the projects on its card.'); };
  assert.equal(await tryIt(), 'The Tracker did not answer with the projects on its card.');
  assert.equal(h.state.modal, null); assert.equal(h.count('polyend.importProject'), 0);
  // Only a working copy: the dialog has that one line.
  h.replies['polyend.projects'] = () => ({ supported: true, card: true, workspace: true, projects: [] });
  h.ST.perform('importPolyendProject'); await h.settle();
  assert.match(h.element('#overlay').innerHTML, /<select[^>]*>(<option value="w">[^<]*<\/option>)<\/select>/);
});

// ---- The Tracker's File page ------------------------------------------------------------------------------------------
async function filePage(device = DEVICE_0_2_0) {
  const h = flowRig();
  const dev = await h.connect({ device });
  const E = h.proto.enums;
  await dev.showScreen(E.Screen.FILE);
  return { h, dev, E };
}

test('File page: "Import from card" lists the card\'s projects; choosing one imports it and says the conversion is not exact', async () => {
  const { h, dev, E } = await filePage();
  assert.deepEqual(dev.labels(), ['New|Project', 'Open|', 'Import|MIDI', 'Save|', 'Save As|', 'Export|', 'Import|from card', '|']);
  await dev.pressSlot(6); await h.settle();
  assert.equal(dev.page.title, 'File - Import from card'); assert.equal(dev.page.layout, E.Layout.FILE);
  assert.deepEqual(dev.labels(), ['|', '|', '|', '|', '|', '|', 'Cancel|', 'Import|']);
  const [list] = dev.lists;
  assert.equal(list.title, 'Projects on the card'); assert.ok(list.flags & E.ListFlags.OVER_SLOTS);
  assert.deepEqual(list.items.map(item => item.text), ['Last open project', 'alpha', 'beta <b>', 'gamma']);
  assert.equal(dev.text, '4 projects on the card.\nImport makes a new session.\nThe conversion is not exact.');
  // Cancel goes back; nothing was imported.
  await dev.pressSlot(6);
  assert.equal(dev.page.title, 'File'); assert.equal(h.count('polyend.importProject'), 0);

  await dev.pressSlot(6); await h.settle();
  await dev.selectList(0, 3);
  let during = null;
  h.replies['polyend.importProject'] = payload => {
    h.emit('polyend.importProgress', { phase: 'patterns', done: 1, total: 2, name: payload.name });
    h.emit('polyend.importProgress', { phase: 'samples', done: 250, total: 1000, name: payload.name });
    during = h.I.busy;
    return imported();
  };
  const toasts = dev.toasts.length;
  await dev.pressSlot(7); await h.settle();
  assert.deepEqual(plain(h.calls.filter(call => call.command === 'polyend.importProject').map(call => call.payload)), [{ name: 'gamma' }]);
  assert.equal(during, true);
  assert.equal(h.state.project.name, 'Card song'); assert.equal(h.state.dirty, true);
  // On the device: progress while it ran, then the short toast; the page is the File page of the new project.
  const shown = dev.toasts.slice(toasts);
  assert.deepEqual(shown.filter(toast => toast.kind === E.ToastKind.PROGRESS).map(toast => [toast.text, toast.percent]), [['Importing gamma', 8], ['Importing gamma', 38]]);
  assert.equal(dev.lastToast(), 'Imported. Conversion is not exact.');
  assert.equal(dev.page.title, 'File'); assert.equal(dev.page.rightTitle, 'Card song');
  // The app shows the full notice.
  assert.equal(h.state.modal, 'polyend-import-notice');
  assert.deepEqual(dev.errors, []);
});

test('File page: the working copy, the unsaved question on the device, Cancel during the import, a card that cannot be read', async () => {
  const { h, dev } = await filePage();
  const reply = slot => dev.send('DIALOG_REPLY', { id: dev.dialogs.at(-1).id, slot });
  h.state.dirty = true;
  await dev.pressSlot(6); await h.settle();
  await dev.pressSlot(7); await h.settle();
  assert.match(dev.dialogs.at(-1).text, /^Save changes to ".*"\?$/, 'the stock question, on the device');
  await reply(5);
  assert.equal(h.count('polyend.importProject'), 0, 'Cancel: nothing');
  assert.equal(dev.page.title, 'File - Import from card');
  // Don't Save, then the import; Cancel on the busy page stops it.
  let busyPage = null;
  h.replies['polyend.importProject'] = () => {
    h.emit('polyend.importProgress', { phase: 'samples', done: 1, total: 4, name: '' });
    busyPage = () => [dev.page.title, dev.labels(), dev.text];
    throw new Error('The import was cancelled.');
  };
  const before = h.state.project;
  await dev.pressSlot(7); await h.settle();
  await reply(6); await h.settle();
  assert.deepEqual(plain(h.calls.filter(call => call.command === 'polyend.importProject').at(-1).payload), { name: '' }, 'the first line is the working copy');
  assert.ok(busyPage);
  assert.equal(h.state.project, before, 'the session stays');
  assert.equal(dev.page.title, 'File - Import from card', 'back on the list');
  assert.notEqual(dev.lastToast(), 'Imported. Conversion is not exact.');
  // A card that cannot be read: the reason is the page's text, Import is inactive.
  h.replies['polyend.projects'] = () => ({ supported: true, card: false, workspace: false, projects: [] });
  await dev.pressSlot(6); await dev.pressSlot(6); await h.settle();
  assert.equal(dev.page.title, 'File - Import from card');
  assert.equal(dev.text, 'No SD card in the Tracker. Insert the card and try again.');
  assert.equal(dev.lists[0].total, 0);
  const calls = h.count('polyend.importProject');
  await dev.pressSlot(7); await h.settle();
  assert.equal(h.count('polyend.importProject'), calls);
});

test('File page: a Tracker without the capability has no "Import from card"', async () => {
  const { h, dev } = await filePage(DEVICE);
  assert.deepEqual(dev.labels(), ['New|Project', 'Open|', 'Import|MIDI', 'Save|', 'Save As|', 'Export|', '|', '|']);
  await dev.pressSlot(6); await h.settle();
  assert.equal(dev.page.title, 'File'); assert.equal(h.count('polyend.projects'), 0);
});

(async () => {
  let failed = 0;
  for (const { name, run } of tests) {
    try { await run(); console.log(`PASS ${name}`); } catch (error) { failed++; console.log(`FAIL ${name}`); console.log(error && error.stack || error); }
  }
  if (failed) { console.log(`${failed} of ${tests.length} failed`); process.exit(1); }
  console.log(`All ${tests.length} Polyend import tests passed`);
})();
