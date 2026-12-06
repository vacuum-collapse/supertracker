'use strict';
// 0.2.1: the track header's badge names the sound source. A plug-in instrument (type "plugin") showed the
// sampler's badge SMP: only the type name of early versions ("au") was known.
const assert = require('node:assert/strict');
const web = require('./helpers/web');
const { app } = web.app();
const project = app.demoProject();
app.state.project = project;
const track = type => { const t = { ...project.tracks[0] }; project.instruments[t.instrument] = { ...project.instruments[t.instrument], ...type }; return app.trackSource(t); };
assert.deepEqual([track({ type: 'plugin' }).badge, track({ type: 'plugin' }).kind], ['PLG', 'Plug-in']);
assert.equal(track({ type: 'au' }).badge, 'PLG');
assert.equal(track({ type: 'midi' }).badge, 'MIDI');
assert.equal(track({ type: 'sample', mode: 'wavetable' }).badge, 'WTB');
assert.equal(track({ type: 'sample', mode: 'oneshot' }).badge, 'SMP');
console.log('PASS the track header badge follows the instrument type (PLG for plug-ins)');
