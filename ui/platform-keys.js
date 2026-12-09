/* Shortcut labels for the platform the page runs on. The interface writes shortcuts with the Mac's
   symbols (⌘ ⌥ ⇧ ⌃) and names (Cmd, Option). The keys themselves already work everywhere: the
   keyboard handler treats Ctrl like Cmd. Away from a Mac this module shows them as Ctrl / Alt / Shift:
   it rewrites text and tooltips as they enter the page, so no template has to know the platform. */
(function (root) {
  'use strict';

  const isMac = platform => /mac|iphone|ipad/i.test(String(platform || ''));
  const SYMBOLS = { '⌘': 'Ctrl', '⌃': 'Ctrl', '⌥': 'Alt', '⇧': 'Shift' };
  const NAMES = { Cmd: 'Ctrl', Command: 'Ctrl', Option: 'Alt', Opt: 'Alt' };
  const SYMBOL_RUN = /[⌘⌃⌥⇧](?:\s?[⌘⌃⌥⇧])*\s?(?:\+\s?)?/g, NAMED = /\b(Cmd|Command|Option|Opt)(?=\s?[+-]\s?\S)/g;

  // "⌘⇧Z" -> "Ctrl+Shift+Z", "⌥ ↑" -> "Alt+↑", "Cmd+K" -> "Ctrl+K". Text without shortcuts is returned as is.
  function translate(text) {
    if (typeof text !== 'string' || !/[⌘⌃⌥⇧]|Cmd|Command|Opt/.test(text)) return text;
    return text
      .replace(SYMBOL_RUN, run => {
        const names = [];
        for (const symbol of run) if (SYMBOLS[symbol] && !names.includes(SYMBOLS[symbol])) names.push(SYMBOLS[symbol]);
        return names.join('+') + '+';
      })
      .replace(NAMED, name => NAMES[name]);
  }

  const ATTRIBUTES = ['title', 'aria-label', 'aria-keyshortcuts', 'placeholder', 'data-shortcut'];
  // The host's own words too (Finder, "this Mac": util.js hostWording), on every client.
  let keys = true;
  const wording = text => root?.STUtil?.hostWording ? root.STUtil.hostWording(text) : text;
  const convert = text => wording(keys ? translate(text) : text);
  function translateNode(node) {
    if (node.nodeType === 3) {
      const next = convert(node.nodeValue);
      if (next !== node.nodeValue) node.nodeValue = next;
      return;
    }
    if (node.nodeType !== 1) return;
    for (const name of ATTRIBUTES) {
      const value = node.getAttribute(name);
      if (value) { const next = convert(value); if (next !== value) node.setAttribute(name, next); }
    }
  }
  function translateTree(rootNode) {
    translateNode(rootNode);
    if (rootNode.nodeType !== 1) return;
    const walker = rootNode.ownerDocument.createTreeWalker(rootNode, 5 /* elements and text */);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) translateNode(node);
  }

  function install(document, platform) {
    // A Mac shows the Mac's keys and words (a Mac browser on another host's page included).
    if (isMac(platform) || typeof root?.MutationObserver !== 'function') return false;
    keys = true;
    const observer = new root.MutationObserver(records => {
      for (const record of records) {
        if (record.type === 'childList') record.addedNodes.forEach(translateTree);
        else translateNode(record.target);
      }
    });
    observer.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES });
    translateTree(document.documentElement);
    return true;
  }

  /* Keys that act by position (the piano rows, the digit row, the brackets: physicalKey in util.js) are written
     as a US keyboard labels them. Where the browser can tell the layout (navigator.keyboard.getLayoutMap; the
     app's own web view cannot), positionLabel shows what the user's keyboard prints on those keys instead:
     "Z" -> "Y" and "{" -> "⇧Ü" on a German keyboard. Without a layout the US label stays and POSITION_NOTE says so. */
  const POSITION_CODES = { '-': 'Minus', '=': 'Equal', '[': 'BracketLeft', ']': 'BracketRight', '\\': 'Backslash', ';': 'Semicolon', "'": 'Quote',
    '`': 'Backquote', ',': 'Comma', '.': 'Period', '/': 'Slash' };
  const POSITION_SHIFTED = { '_': '-', '+': '=', '{': '[', '}': ']', '|': '\\', ':': ';', '"': "'", '~': '`', '<': ',', '>': '.', '?': '/',
    ')': '0', '!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9' };
  const POSITION_NOTE = 'Note keys, digit keys (1, ⌘1…⌘7) and [ ] { } work by position: on another layout, use the position of these keys on a US keyboard.';
  let layout = null;

  // Every US key label in `text` (keys and spaces only, e.g. "Z S X", "[", "{") as the layout `map` labels that key.
  function positionLabel(text, map = layout) {
    if (typeof text !== 'string' || !map || typeof map.get !== 'function') return text;
    return text.replace(/\S/g, ch => {
      const base = POSITION_SHIFTED[ch] || ch, lower = base.toLowerCase();
      const code = /^[a-z]$/.test(lower) ? 'Key' + lower.toUpperCase() : /^[0-9]$/.test(base) ? 'Digit' + base : POSITION_CODES[base];
      const label = code && map.get(code);
      if (!label || label.toLowerCase() === lower) return ch;
      const upper = label.toUpperCase();
      return (base !== ch ? '⇧' : '') + (upper.length === label.length ? upper : label);
    });
  }
  // The note for the help sheet: empty once the layout is known (the labels are then the user's own).
  const positionNote = (map = layout) => map ? '' : POSITION_NOTE;
  // Ask the browser for the layout, once at load; resolves to the map or null where there is no such API.
  function loadLayout(navigator) {
    let pending;
    try { pending = navigator?.keyboard?.getLayoutMap?.(); } catch { pending = null; }
    return Promise.resolve(pending).then(map => { layout = map && typeof map.get === 'function' ? map : null; return layout; }, () => null);
  }

  const api = { translate, isMac, install, positionLabel, positionNote, loadLayout, convert };
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && root.document && root.navigator) {
    root.STPlatformKeys = api;
    loadLayout(root.navigator);
    install(root.document, root.navigator.userAgentData?.platform || root.navigator.platform);
  }
})(typeof window === 'object' ? window : null);
