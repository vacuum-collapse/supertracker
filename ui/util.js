/* Shared helpers for every web module (window.STUtil; also require()-able for node tests).
   clone() is the one deep copy for project data: plain JSON values only, as the bridge sends them. */
(function (root) {
  'use strict';

  const clone = value => JSON.parse(JSON.stringify(value));
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  /* The length in pattern rows of a step that has no gate key (app-project-model.js says what a gate is;
     DEFAULT_GATE in crates/st-project/src/model/pattern.rs is the same number). It is defined here because the
     controllers' screens show a gate without the app's modules. */
  const DEFAULT_GATE = .8;

  /* The key of a keydown event by its place on the keyboard, named by what a US keyboard types there: 'z' for the
     bottom-left letter key on QWERTY, QWERTZ and AZERTY alike; '1' / '!' for the first digit key without / with
     Shift; '[' / '{' for the key right of P. The piano rows, the digit-row shortcuts and the bracket keys match on
     this, so they sit in the same place on every layout; shortcuts whose character matters (⌘S, ?) keep event.key.
     The event's own key (lower case) is the answer when there is no usable code (some synthetic events, the
     numeric keypad, keys a US keyboard lacks) and while Option is held, where shortcuts match event.code themselves. */
  const US_PUNCTUATION = { Minus: '-_', Equal: '=+', BracketLeft: '[{', BracketRight: ']}', Backslash: '\\|', Semicolon: ';:', Quote: '\'"',
    Backquote: '`~', Comma: ',<', Period: '.>', Slash: '/?' };
  const US_SHIFTED_DIGITS = ')!@#$%^&*(';
  function physicalKey(event) {
    const code = String(event?.code || ''), shift = event?.shiftKey ? 1 : 0;
    if (!event?.altKey) {
      const letter = /^Key([A-Z])$/.exec(code), digit = /^Digit([0-9])$/.exec(code);
      if (letter) return letter[1].toLowerCase();
      if (digit) return shift ? US_SHIFTED_DIGITS[digit[1]] : digit[1];
      if (Object.hasOwn(US_PUNCTUATION, code)) return US_PUNCTUATION[code][shift];
    }
    return String(event?.key ?? '').toLowerCase();
  }

  /* Paths as the host gives them: "/" separates folders, and in a Windows path (one that starts with a drive letter
     or "\\") so does "\". pathParts splits a path into them; fileName is the last non-empty one
     ("C:\Music\Kick.wav" -> "Kick.wav"), folderOf the path without it ("/" for a file at the root). */
  const isWindowsPath = path => /^[A-Za-z]:[\\/]|^\\\\/.test(path);
  const pathParts = path => { const text = String(path ?? ''); return text.split(isWindowsPath(text) ? /[\\/]/ : '/'); };
  const fileName = path => pathParts(path).filter(Boolean).pop() || '';
  function folderOf(path) {
    const text = String(path ?? ''), at = isWindowsPath(text) ? Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\')) : text.lastIndexOf('/');
    return at > 0 ? text.slice(0, at) : at === 0 ? text[0] : '';
  }

  /* The host's system ('macos', 'linux' or 'windows'), from its ready answer (app-boot.js); null before it. */
  let hostPlatform = null;
  const setPlatform = platform => { hostPlatform = ['macos', 'linux', 'windows'].includes(platform) ? platform : null; };
  const platform = () => hostPlatform;
  /* A path without the "\\?\" (or "//?/") prefix of Windows' long form: "\\?\C:\x" -> "C:\x",
     "\\?\UNC\server\share" -> "\\server\share". Other paths are returned as they are. */
  function plainPath(path) {
    const text = String(path ?? ''), verbatim = /^[\\/]{2}\?[\\/](UNC[\\/])?/i.exec(text);
    if (!verbatim) return text;
    const rest = text.slice(verbatim[0].length);
    return verbatim[1] ? '\\\\' + rest : rest;
  }
  /* Whether a path names a file from the root: "/..." everywhere, and with a Windows host also "C:\...",
     "C:/..." and "\\server\share\..." (also in the long "\\?\" form). */
  function isAbsolutePath(path) {
    if (typeof path !== 'string') return false;
    const text = plainPath(path);
    if (text.startsWith('/')) return true;
    return hostPlatform === 'windows' && (/^[A-Za-z]:[\\/]/.test(text) || /^\\\\[^\\/?]+[\\/][^\\/]/.test(text));
  }
  /* What the system's file manager is called: Finder, Explorer, or the file manager. */
  const fileManagerName = () => hostPlatform === 'windows' ? 'Explorer' : hostPlatform === 'linux' ? 'File Manager' : 'Finder';
  /* Text written for a Mac in the host's words: Finder becomes Explorer or File Manager, "this Mac" "this
     computer" (macOS, and before the host has said, keep the text as it is). */
  // Sentences about what exists on macOS only (Audio Units, its screen capture and its permission), in the words of
  // the other systems; matched in full, so nothing else changes.
  const ELSEWHERE = [
    [/one per plug-in: AU, else VST3, else CLAP/g, 'one per plug-in: VST3, else CLAP'],
    [/\(AU\/VST3\/CLAP\/built-in\)/g, '(VST3/CLAP/built-in)'],
    [/, so no Screen Recording permission is needed\./g, '.'],
    [/;\s*\\?"system\\?" is macOS's screen capture, which does need the permission\./g, '.'],
    [/use the Apple delay\/reverb returns/g, "use the mixer's delay/reverb returns"]
  ];
  function hostWording(text) {
    if (typeof text !== 'string' || hostPlatform === 'macos' || hostPlatform === null) return text;
    let result = text.replace(/\bFinder\b/g, fileManagerName()).replace(/\bthis Mac\b/g, 'this computer');
    for (const [pattern, replacement] of ELSEWHERE) result = result.replace(pattern, replacement);
    return result;
  }

  const STUtil = { clone, clamp, escapeHTML, DEFAULT_GATE, physicalKey, pathParts, fileName, folderOf, setPlatform, platform, plainPath, isAbsolutePath,
    fileManagerName, hostWording };
  if (typeof module === 'object' && module.exports) module.exports = STUtil;
  if (root) root.STUtil = STUtil;
})(typeof window !== 'undefined' ? window : null);
