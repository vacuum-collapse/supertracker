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

  const STUtil = { clone, clamp, escapeHTML, DEFAULT_GATE, physicalKey };
  if (typeof module === 'object' && module.exports) module.exports = STUtil;
  if (root) root.STUtil = STUtil;
})(typeof window !== 'undefined' ? window : null);
