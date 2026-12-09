'use strict';
// Paths as the host gives them: "/" on macOS and Linux; on Windows "\" as well (drive letters, \\server shares).
const assert = require('node:assert/strict');
const { pathParts, fileName, folderOf } = require('../ui/util.js');

assert.equal(fileName('/Users/me/Music/Kick 01.wav'), 'Kick 01.wav');
assert.equal(fileName('C:\\Users\\me\\Music\\Kick 01.wav'), 'Kick 01.wav');
assert.equal(fileName('C:/Users/me/Music/Kick 01.wav'), 'Kick 01.wav');
assert.equal(fileName('\\\\server\\share\\Kick.wav'), 'Kick.wav');
assert.equal(fileName('/Volumes/Drive/Samples/'), 'Samples', 'a folder named with a trailing separator');
assert.equal(fileName('/music/back\\slash.wav'), 'back\\slash.wav', 'a backslash is part of a name on macOS and Linux');
assert.equal(fileName(''), '');
assert.equal(fileName(undefined), '');
console.log('PASS the file name of a path, on every system');

assert.equal(folderOf('/Users/me/Song.supertracker'), '/Users/me');
assert.equal(folderOf('/Song.supertracker'), '/');
assert.equal(folderOf('C:\\Music\\Song.supertracker'), 'C:\\Music');
assert.equal(folderOf('Song.supertracker'), '');
assert.deepEqual(pathParts('C:\\Music\\Drums/Kick.wav'), ['C:', 'Music', 'Drums', 'Kick.wav']);
assert.deepEqual(pathParts('/a/b'), ['', 'a', 'b']);
console.log('PASS the folder and the parts of a path');
