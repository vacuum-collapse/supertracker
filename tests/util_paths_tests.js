'use strict';
// Paths as the host gives them: "/" on macOS and Linux; on Windows "\" as well (drive letters, \\server shares).
const assert = require('node:assert/strict');
const { pathParts, fileName, folderOf, setPlatform, isAbsolutePath, plainPath, hostWording } = require('../ui/util.js');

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

setPlatform('windows');
assert.ok(isAbsolutePath('C:\\Music\\a.wav') && isAbsolutePath('c:/Music/a.wav') && isAbsolutePath('\\\\nas\\share\\a.wav') && isAbsolutePath('/a.wav'));
assert.ok(!isAbsolutePath('Music\\a.wav') && !isAbsolutePath('C:a.wav') && !isAbsolutePath(7));
assert.equal(plainPath('\\\\?\\C:\\Music\\a.wav'), 'C:\\Music\\a.wav');
assert.equal(plainPath('\\\\?\\UNC\\nas\\share\\a.wav'), '\\\\nas\\share\\a.wav');
assert.equal(plainPath('//?/C:/Music/a.wav'), 'C:/Music/a.wav');
assert.equal(hostWording('Show sample in Finder · saved on this Mac'), 'Show sample in Explorer · saved on this computer');
setPlatform('linux');
assert.equal(hostWording('Show in Finder'), 'Show in File Manager');
assert.ok(!isAbsolutePath('C:\\Music\\a.wav'), 'a drive letter is a name on Linux');
setPlatform('macos');
assert.equal(hostWording('Show in Finder'), 'Show in Finder');
console.log('PASS absolute paths, the long form and the words of each host system');
