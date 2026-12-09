'use strict';
// 0.2.1: files a project refers to that cannot be loaded are named in ONE notice. The host reports each as its
// own event; a toast per event showed only the last one, so a missing instrument sample was never mentioned
// when clip files were missing too.
const assert = require('node:assert/strict'), vm = require('node:vm');
const web = require('./helpers/web');

function boot() {
  const toasts = [], timers = [];
  const state = { modal: null, audio: {}, project: { instruments: [{ name: 'Kick' }, { name: 'Pad' }] } };
  const noop = () => {};
  const STApp = { $: () => null, state, toast: (message, kind) => toasts.push({ message, kind }), receiveSampleMetadata: noop, acceptProject: noop, refresh: noop,
    receiveNoteRecordingStatus: noop, updateTransport: noop, receiveCountInStatus: noop, updatePlayhead: noop, pianoHighlight: noop, projectAction: noop, perform: noop,
    latencyNote: () => '', receiveAcknowledgedMIDI: noop, endRecordTake: noop };
  // util.js is one of the page's foundation scripts (file names of paths).
  const window = { STApp, STNativeEvents: { consume: () => false }, STUtil: require('../ui/util.js') };
  const context = vm.createContext({ window, document: { querySelector: () => null },
    setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout: id => { timers[id - 1] = null; } });
  vm.runInContext(web.source('app-events.js'), context, { filename: 'app-events.js' });
  // The Song view's module reports clip errors through the same collector.
  const clips = { event: (type, payload) => { if (type === 'audio.clipError') STApp.mediaProblem('clip', payload); } };
  return { toasts, event: (type, payload) => { window.nativeEvent({ type, payload }); clips.event(type, payload); },
    settle: () => { for (const fn of timers.splice(0)) fn?.(); } };
}

{
  const page = boot();
  page.event('sample.error', { instrument: 1, path: '/gone/pad c3.wav', error: 'pad c3.wav could not be found.' });
  page.event('audio.clipError', { path: '/gone/take 1.wav', error: 'take 1.wav could not be found.' });
  page.event('audio.clipError', { path: '/gone/take 2.wav', error: 'take 2.wav could not be found.' });
  assert.equal(page.toasts.length, 0, 'nothing is shown until the burst is over');
  page.settle();
  assert.equal(page.toasts.length, 1);
  const { message, kind } = page.toasts[0];
  assert.equal(kind, 'error');
  assert.match(message, /1 instrument sample \(Pad: pad c3\.wav\)/, 'the instrument sample is named, with its instrument');
  assert.match(message, /2 audio clip files \(take 1\.wav, take 2\.wav\)/);
  assert.match(message, /Relink Missing Media/);
  console.log('PASS a missing instrument sample and missing clip files are named in one notice');
}
{
  const page = boot();
  page.event('sample.error', { instrument: 0, path: '/gone/kick.wav', error: 'kick.wav could not be decoded: not a WAV file.' });
  page.settle();
  assert.deepEqual(page.toasts, [{ message: 'kick.wav could not be decoded: not a WAV file.', kind: 'error' }]);
  page.event('audio.clipError', { path: '/gone/a.wav' });
  page.settle();
  assert.equal(page.toasts[1].message, 'An audio clip could not be loaded.');
  // The same file reported twice is counted once; more than three are abbreviated.
  for (const name of ['a', 'a', 'b', 'c', 'd']) page.event('audio.clipError', { path: `/gone/${name}.wav`, error: 'gone' });
  page.settle();
  assert.match(page.toasts[2].message, /4 audio clip files \(a\.wav, b\.wav, c\.wav, …\)/);
  console.log('PASS one missing file keeps the host\'s own message; repeats are counted once');
}

{
  // A Windows path names its file after the last backslash.
  const page = boot();
  page.event('sample.error', { instrument: 0, path: 'C:\\Samples\\kick 01.wav', error: 'kick 01.wav could not be found.' });
  page.settle();
  assert.match(page.toasts.at(-1).message, /kick 01\.wav/);
  assert.doesNotMatch(page.toasts.at(-1).message, /Samples\\/);
  console.log('PASS a Windows path is named by its file');
}
