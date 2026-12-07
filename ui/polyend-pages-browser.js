/* Polyend Tracker controller: the Sample Loader screen (Sample Load key; docs/polyend/PAGES.md
   section "Sample Loader"), built on the page framework (ui/polyend-pages.js).

   Layout BROWSER. List 0 (the library, stock "SD Card") is drawn over columns 0-2 and list 1 ("Instruments") over
   columns 3-5, both with ListFlags.OVER_SLOTS: the buttons under them stay actions as stock (Enter / Add, Add next,
   Preview, Rename, Assign, Delete). Column 6 is Preview Vol, column 7 the source (Samples, NKS, Plug-ins, Kits).

   The library has no folder listing (the index is searched), so the hierarchy is built from what the index offers:
     Samples:  library roots -> packs of the root -> files        (library.roots, library.search filters roots / packs)
     NKS:      products -> banks -> presets                         (library.nks.browse product / bank)
     Plug-ins: the installed instrument plug-ins (plugins.list), one per plug-in (AU, else VST3, else CLAP)
     Kits:     expansions -> kits                                    (library.kits.browse product)
   "[..]" goes up. Loading goes through the app's tested functions: ST.loadSample / ST.loadSampleAsNew, STNKS.load,
   STNKS.loadInstrument('plugin.load'), STKitGroups.loadKit; the effect insert the plug-in chain screen asks for
   (stateOf(SAMPLE_LOADER).request = { kind: 'effect', owner, slot }) loads like the app's browser loads an effect
   (plugin.load + plugin.state), then the device returns to the Plug-ins screen.

   Focus: Preview, the Enter / Add label, Insert and Delete act on what the device's frame is on (ctx.focus: FOCUS from
   firmware 0.1.1; with 0.1.0 the list moved last). Auto-preview: see "Preview" below. Left on the library list at the
   left edge (firmware 0.1.1 sends KEY LEFT there): the first entry, then up a level.

   The AI sample list (STAgent showSamples, ST.state.sampleList for the session): while one is set, the Samples level
   starts with "AI: <title>" (its count on the right), a flat file level of exactly its items in their order, each
   item's note in the right column; Shift filters do not apply there. Add / Add next load an item with its tune
   (semitones) in the same undo step. showSamples while this screen shows refreshes it and, unless open: false, goes
   into the new list (sampleListChanged below).

   The Tracker's own SD card (docs/polyend/CARD_FILES.md): with a device whose firmware sets Caps.CARD_FILES the
   Source option has a fifth value, "Card". It is one more source like the others, so every button, both lists and
   the other sources stay as they are. The Card view lists the card's folders and its audio files (polyend.cardList,
   the size on the right) and has no filters. Preview and Add first copy the file to the computer
   (polyend.cardFetch, progress on the device), then go on as for a library sample with the local copy. Auto-preview
   waits CARD_AUTO_MS (a fetch for every row passed would keep the card busy), cancels the copy when the selection
   moves on, and leaves files over CARD_AUTO_MAX to the Preview button. */
(() => {
  'use strict';
  const PT = window.STPolyendParts;
  const { enums, S, st, P, A, clamp, send, toast } = PT;
  const pages = PT.pages;
  const SC = enums.Screen, LAYOUT = enums.Layout, KIND = enums.SlotKind, LF = enums.ListFlags, IF = enums.ItemFlags, KS = enums.KeyState, KEY = enums.Key;
  const SHIFT = enums.Mods.SHIFT;
  const SOURCES = [['samples', 'Samples'], ['nks', 'NKS'], ['plugins', 'Plug-ins'], ['kits', 'Kits']];
  // The Tracker's own card: offered when the device can list it (Caps.CARD_FILES).
  const CARD = ['card', 'Card'];
  const hasCard = () => { const caps = PT.session.device?.caps; return Number.isInteger(caps) && (caps & (enums.Caps.CARD_FILES || 0)) !== 0; };
  const sources = () => hasCard() ? [...SOURCES, CARD] : SOURCES;
  const CARD_AUDIO = /\.(wav|aiff?|flac|mp3|ogg|m4a)$/i;
  const CARD_AUTO_MS = 450, CARD_AUTO_MAX = 3 * 1024 * 1024, CARD_PROGRESS_MIN = 200000;
  const long = (command, payload = {}) => (S().longRequest || S().request)(command, payload);
  const sizeText = bytes => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(bytes > 0 ? 1 : 0, Math.round(bytes / 1024))} KB`;
  const PAGE = 48;
  const DEFAULT_PREVIEW_VOLUME = .35;
  const state = () => pages.stateOf(SC.SAMPLE_LOADER);
  const db = v => { if (!(v > 0.00001)) return '-inf dB'; const r = Math.round(20 * Math.log10(v) * 100) / 100; return `${(Object.is(r, -0) ? 0 : r).toFixed(2)} dB`; };
  const baseName = path => String(path || '').split('/').filter(Boolean).pop() || String(path || '');
  const request = (command, payload = {}) => S().request(command, payload);

  // ---- The library as folders --------------------------------------------------------------------------------
  /* A node is one folder level: { status: 'loading' | 'ready' | 'error', folders: [{ label, value, right }], all (the
     count of the "All: <filter>" entry, filtered folder levels only), total (files), files: sparse [{ label, right, path,
     previewPath, ... }], facets (what the level's search offered), pages: Set of requested file pages }. The key holds
     the source, the path and the filters, so a filtered level is a node of its own. */
  const cache = new Map();
  const cardLocal = new Map();   // card path -> the copy on the computer (polyend.cardFetch), while this screen shows
  const backTo = new Map();   // node key -> the step "[..]" left, selected once that level has loaded
  let generation = 0;
  const nodeKey = (source, path, stamp = '') => `${source}|${JSON.stringify(path.map(step => step.value))}|${stamp}`;
  function effectMode() { return state().request?.kind === 'effect'; }
  function sourceOf() {
    if (effectMode()) return 'plugins';
    const source = state().source;
    return sources().some(([key]) => key === source) ? source : 'samples';
  }
  function pathOf(source) {
    const paths = state().paths ||= {};
    return paths[effectMode() ? 'effects' : source] ||= [];
  }

  // ---- Filters -----------------------------------------------------------------------------------------------
  /* The facets the host's searches offer per source (as the app's browser and the controller browser columns use them):
       Samples: library.search filters / facets categories, sampleTypes, keys (Product-like levels are the folders)
       NKS:     library.nks.browse types, subtypes, characters (products and banks are the folder levels)
       Kits:    library.kits.browse types, subtypes
     One value per facet. state().filters[source][field] = { value, label, parent? }; kept while the loader browses
     the source (any level, sibling packs, other roots), cleared by Clear and by a Source change; not saved. */
  const FACETS = {
    samples: [{ key: 'categories', label: 'Category' }, { key: 'sampleTypes', label: 'Type' }, { key: 'keys', label: 'Key' }],
    nks: [{ key: 'types', label: 'Type' }, { key: 'subtypes', label: 'Sub-type' }, { key: 'characters', label: 'Character' }],
    kits: [{ key: 'types', label: 'Type' }, { key: 'subtypes', label: 'Sub-type' }]
  };
  const SUBTYPE_SEPARATOR = '\u001f';
  const ALL = '\u0000all';
  const isAll = step => !!step && step.all === true;
  const AI = '\u0000ai';
  const sampleList = () => { const list = st().sampleList; return list && Array.isArray(list.items) && list.items.length ? list : null; };
  const inList = path => path[0]?.value === AI;
  const listStep = list => ({ label: `AI: ${list.title}`, value: AI });
  const allStep = () => ({ label: 'All', value: ALL, all: true });
  const facetsOf = source => effectMode() || (source === 'samples' && inList(pathOf(source))) ? [] : FACETS[source] || [];
  function filtersOf(source) {
    if (effectMode() || !FACETS[source]) return {};
    const all = state().filters ||= {};
    return all[source] ||= {};
  }
  const hasFilters = source => Object.keys(filtersOf(source)).length > 0;
  /** A plain copy of the source's filters, { field: value }, in facet order (the node key and the requests). */
  function filterValues(source) {
    const set = filtersOf(source), out = {};
    for (const { key } of facetsOf(source)) if (set[key]) out[key] = set[key].value;
    return out;
  }
  const filterStamp = source => { const values = filterValues(source); return Object.keys(values).length ? JSON.stringify(values) : ''; };
  const filterSummary = source => facetsOf(source).map(({ key }) => filtersOf(source)[key]?.label).filter(Boolean).join(', ');
  const asLists = values => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, [value]]));
  const SAMPLE_TYPES = { oneshot: 'One-shot', loop: 'Loop', unknown: 'Unknown' };
  /** The label a facet value shows on the device. */
  function valueLabel(source, field, item, others) {
    const value = String(item.value ?? item.name ?? '');
    if (source === 'samples' && field === 'sampleTypes') return SAMPLE_TYPES[value] || value;
    if (value === 'unknown') return 'Unknown';
    if (field === 'subtypes') {
      const label = item.label || value.split(SUBTYPE_SEPARATOR).pop();
      const parent = item.type || value.split(SUBTYPE_SEPARATOR)[0];
      return others.types ? label : `${parent} / ${label}`;   // no type chosen: the sub-types of every type
    }
    return String(item.label || value);
  }
  /** The scope of a path: the folder steps without the "All" view. */
  const scopeOf = path => isAll(path.at(-1)) ? path.slice(0, -1) : path;
  // Searches run one at a time on the host and a newer one cancels an older one: the page's own go one after another.
  let searchChain = Promise.resolve();
  function searchSamples(filters, offset, limit) {
    const run = async () => {
      let result;
      for (let attempt = 0; attempt < 3; attempt++) {
        result = await request('library.search', { query: '', kind: 'sample', filters, favorites: false, offset, limit });
        if (!result?.cancelled) break;
      }
      if (!result || result.cancelled) throw new Error('The library search was interrupted.');
      return result;
    };
    const next = searchChain.then(run, run);
    searchChain = next.catch(() => {});
    return next;
  }
  const facet = list => (Array.isArray(list) ? list : []).map(item => typeof item === 'string' ? { value: item, label: item }
    : { value: String(item.value ?? item.name ?? ''), label: String(item.label || item.name || item.value || ''), count: item.count })
    .filter(item => item.value !== '');
  /** The facet lists of a library.nks.browse / library.kits.browse reply. */
  const browseFacets = result => ({ types: result?.types || [], subtypes: result?.subtypes || [], characters: result?.characters || [] });
  /** The values of `field` for the scope of `path`, with the other filters applied: { all (count), values }. The
      facet counts are disjunctive (the search counts a value as if only its own facet were not set), so the request
      leaves the field out and its total is the count of "All". */
  async function facetChoices(source, path, field, filters) {
    const others = { ...filters }; delete others[field];
    if (source !== 'samples' && field === 'types') delete others.subtypes;   // a type change drops the sub-type
    const steps = scopeOf(path);
    let result, list;
    if (source === 'samples') {
      result = await searchSamples({ ...(steps[0] ? { roots: [steps[0].value] } : {}), ...(steps[1] ? { packs: [steps[1].value] } : {}), ...asLists(others) }, 0, 1);
      list = result?.facets?.[field] || (field === 'categories' ? result?.categories : null) || [];
    } else if (source === 'nks') {
      result = await request('library.nks.browse', { kind: 'instrument', query: '', offset: 0, limit: 1, ...(steps[0] ? { product: steps[0].value } : {}),
        ...(steps[1] ? { bank: steps[1].value } : {}), ...asLists(others) });
      list = result?.[field] || [];
    } else {
      result = await request('library.kits.browse', { query: '', offset: 0, limit: 1, ...(steps[0] ? { product: steps[0].value } : {}), ...asLists(others) });
      list = result?.[field] || [];
    }
    const values = (Array.isArray(list) ? list : []).map(item => typeof item === 'string' ? { value: item } : item)
      .map(item => ({ value: String(item.value ?? item.name ?? ''), label: valueLabel(source, field, item, others), count: Number(item.count) || 0,
        ...(field === 'subtypes' ? { parent: String(item.type || String(item.value ?? item.name ?? '').split(SUBTYPE_SEPARATOR)[0]) } : {}) }))
      .filter(item => item.value !== '')
      .sort((a, b) => (a.value === 'unknown') - (b.value === 'unknown') || a.label.localeCompare(b.label));
    return { all: Number(result?.total) || 0, values };
  }

  const sampleFile = (item, flat) => ({ label: item.name || baseName(item.path), right: (flat ? item.pack || item.category : item.category || item.pack) || '', path: item.path, kind: 'sample', previewPath: item.path, available: item.available });
  const nksFile = (item, flat) => ({ label: item.name || baseName(item.path), right: (flat ? item.product : item.bank || item.product) || '', path: item.path, kind: 'nks', previewPath: item.previewPath || '', available: item.available });
  /** An AI list item: the library row's name (or the file name), the item's note on the right (else the pack). */
  const listFile = item => ({ label: item.row?.name || baseName(item.path), right: item.note || item.row?.pack || item.row?.category || '', path: item.path, kind: 'sample',
    previewPath: item.path, available: item.row?.available, ...(Number.isFinite(item.tune) ? { tune: item.tune } : {}) });
  const kitFile = (item, flat) => ({ label: item.name || baseName(item.path), right: (flat ? item.product || item.bank : item.bank) || '', path: item.path, kind: 'kit', previewPath: item.previewPath || '', available: item.available });
  /** Plug-ins of a type, one per plug-in (AU, else VST3, else CLAP), by name (agent-api listPlugins' catalogue). */
  function pluginList(type) {
    const rank = { AU: 0, VST3: 1, CLAP: 2 }, best = new Map();
    for (const plugin of Array.isArray(st().plugins) ? st().plugins : []) {
      if (!plugin || (type && plugin.type !== type)) continue;
      const key = `${String(plugin.manufacturer || '').toLowerCase()}|${String(plugin.name || '').toLowerCase()}|${plugin.type}`, current = best.get(key);
      if (!current || (rank[plugin.format] ?? 9) < (rank[current.format] ?? 9)) best.set(key, plugin);
    }
    return [...best.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)));
  }
  /* fetch(source, path, offset, filters) -> { folders?, all?, total, items, facets? } for one page of the level.
     With filters a folder level lists the folders that hold matches (with their filtered counts) and `all` = every
     match of the scope (the "All: <filter>" entry); the "All" step (path ends with it) lists those matches flat. */
  async function fetchLevel(source, path, offset, filters = {}) {
    const flat = isAll(path.at(-1)), steps = scopeOf(path), depth = steps.length, filtered = Object.keys(filters).length > 0;
    const counted = count => count != null ? String(count) : '';
    const withAll = (folders, total, facets) => ({ folders, total: 0, items: [], facets, ...(filtered && folders.length ? { all: Number(total) || 0 } : {}) });
    if (source === 'samples') {
      const list = sampleList(), listFolders = list ? [{ label: listStep(list).label, value: AI, right: String(list.items.length) }] : [];
      if (inList(steps)) return list ? { total: list.items.length, items: list.items.map(listFile) } : { total: 0, items: [] };
      const scope = { ...(depth ? { roots: [steps[0].value] } : {}), ...(depth > 1 ? { packs: [steps[1].value] } : {}), ...asLists(filters) };
      if (!depth && !flat) {
        const result = await request('library.roots', {});
        const roots = Array.isArray(result) ? result : result?.roots || [];
        if (Array.isArray(roots)) st().library && (st().library.roots = roots);
        const folders = roots.map(root => ({ label: root.name || baseName(root.path), value: root.path, right: root.available === false ? 'offline' : '', ...(root.available === false ? { available: false } : {}) }));
        if (!filtered) return { folders: [...listFolders, ...folders], total: 0, items: [] };
        // Filtered: the roots with matches, their counts (facet roots), and every match of the library.
        const search = await searchSamples(scope, 0, 1);
        const counts = new Map(facet(search.facets?.roots).map(item => [item.value, item.count]));
        const level = withAll(folders.filter(folder => counts.get(folder.value) > 0).map(folder => ({ ...folder, right: folder.available === false ? 'offline' : counted(counts.get(folder.value)) })),
          search.total, search.facets);
        return { ...level, folders: [...listFolders, ...level.folders] };
      }
      const result = await searchSamples(scope, offset, PAGE);
      const packs = depth === 1 && !flat ? facet(result.packs?.length ? result.packs : result.facets?.packs) : [];
      if (packs.length) return withAll(packs.map(pack => ({ label: pack.label, value: pack.value, right: counted(pack.count) })), result.total, result.facets);
      return { total: Number(result.total) || 0, items: (result.items || []).map(item => sampleFile(item, flat)), facets: result.facets };
    }
    if (source === 'card') {
      // One folder of the card, whole (the host asks the device page by page): folders, then the audio files.
      const folder = '/' + steps.map(step => step.value).join('/');
      const result = await long('polyend.cardList', { path: folder });
      const entries = Array.isArray(result?.entries) ? result.entries : [];
      const join = name => (folder === '/' ? '' : folder) + '/' + name;
      return { folders: entries.filter(item => item?.dir).map(item => ({ label: item.name, value: item.name, right: '' })), total: 0,
        items: entries.filter(item => item && !item.dir && CARD_AUDIO.test(String(item.name))).map(item => ({ label: item.name, right: sizeText(Number(item.size) || 0), kind: 'card',
          path: join(item.name), cardPath: join(item.name), size: Number(item.size) || 0, previewPath: '' })) };
    }
    if (source === 'nks') {
      const payload = { kind: 'instrument', query: '', offset, limit: PAGE, ...(depth ? { product: steps[0].value } : {}), ...(depth > 1 ? { bank: steps[1].value } : {}), ...asLists(filters) };
      const result = await request('library.nks.browse', payload);
      if (!depth && !flat) {
        const products = (result?.products || []).filter(product => product?.name);
        if (products.length) return withAll(products.map(product => ({ label: product.name, value: product.name, right: counted(product.count) })), result?.total, browseFacets(result));
      }
      if (depth === 1 && !flat) {
        const banks = (result?.banks || []).filter(bank => bank && bank.name);
        if (banks.length) return withAll(banks.map(bank => ({ label: bank.name, value: bank.name, right: counted(bank.count) })), result?.total, browseFacets(result));
      }
      return { total: Number(result?.total) || 0, items: (result?.items || []).map(item => nksFile(item, flat && !depth)), facets: browseFacets(result) };
    }
    if (source === 'kits') {
      const result = await request('library.kits.browse', { query: '', offset, limit: PAGE, ...(depth ? { product: steps[0].value } : {}), ...asLists(filters) });
      if (!depth && !flat) {
        const products = (result?.products || []).filter(product => product?.name);
        if (products.length) return withAll(products.map(product => ({ label: product.name, value: product.name, right: counted(product.count) })), result?.total, browseFacets(result));
      }
      return { total: Number(result?.total) || 0, items: (result?.items || []).filter(item => item?.path).map(item => kitFile(item, flat && !depth)), facets: browseFacets(result) };
    }
    // Plug-ins: the scan cache (plugins.list) when the app has none yet.
    if (!(st().plugins || []).length) {
      const result = await request('plugins.list', {});
      st().plugins = Array.isArray(result) ? result : result?.plugins || [];
    }
    const list = pluginList(effectMode() ? 'effect' : 'instrument');
    return { total: list.length, items: list.map(plugin => ({ label: plugin.name, right: plugin.format || '', kind: 'plugin', plugin })) };
  }
  function node(source, path) {
    const key = nodeKey(source, path, filterStamp(source));
    let entry = cache.get(key);
    if (!entry) {
      entry = { key, status: 'loading', folders: [], all: null, total: 0, files: [], pages: new Set([0]), error: '', filters: filterValues(source), facets: null };
      cache.set(key, entry);
      const serial = generation, up = path.length ? 1 : 0;
      fetchLevel(source, path, 0, entry.filters).then(result => {
        if (serial !== generation || cache.get(key) !== entry) return;
        entry.folders = result.folders || []; entry.total = result.total || (source === 'card' ? (result.items || []).length : 0); entry.all = result.all ?? null; entry.facets = result.facets || null;
        (result.items || []).forEach((item, i) => { entry.files[i] = item; });
        entry.status = 'ready';
        const left = backTo.get(key); backTo.delete(key);
        const map = state().selected ||= {};
        if (left && !(Number(map[key]) > 0)) {
          const at = isAll(left) ? (entry.all != null ? up : -1) : entry.folders.findIndex(folder => folder.value === left.value);
          if (at >= 0) map[key] = isAll(left) ? at : at + up + (entry.all != null ? 1 : 0);
        }
        PT.soon();
      }, error => {
        if (serial !== generation || cache.get(key) !== entry) return;
        entry.status = 'error'; entry.error = error?.message || String(error); PT.soon();
      });
    }
    return entry;
  }
  /** Ask for the page of files that holds file `index` (once). */
  function wantFile(source, path, entry, index) {
    const page = Math.floor(index / PAGE);
    if (entry.pages.has(page)) return;
    entry.pages.add(page);
    const serial = generation;
    fetchLevel(source, [...path], page * PAGE, entry.filters).then(result => {
      if (serial !== generation || cache.get(entry.key) !== entry) return;
      (result.items || []).forEach((item, i) => { entry.files[page * PAGE + i] = item; });
      if (Number.isFinite(result.total)) entry.total = result.total;
      PT.soon();
    }, () => { entry.pages.delete(page); });
  }
  /** The right column of "[..]": how many a filtered file list holds, else the hint that Shift filters. */
  function upRight(source, entry) {
    if (!facetsOf(source).length) return '';
    if (!hasFilters(source)) return 'Shift: filter';
    return entry.status === 'ready' && !entry.folders.length && entry.all == null ? `${entry.total} found` : '';
  }
  /** The rows of a level: "[..]", "All: <filter>" (a filtered folder level), the folders, then the files. */
  function rows(source, path, entry) {
    const up = path.length ? 1 : 0, all = entry.all != null ? 1 : 0, first = up + all;
    const total = first + entry.folders.length + entry.total;
    const at = index => {
      if (index < up) return { type: 'up', label: '[..]', right: upRight(source, entry) };
      if (index < first) return { type: 'folder', all: true, label: `All: ${filterSummary(source)}`, value: ALL, right: String(entry.all) };
      if (index < first + entry.folders.length) return { type: 'folder', ...entry.folders[index - first] };
      let file = entry.files[index - first - entry.folders.length];
      // A card file that was copied already: its copy on the computer.
      if (file?.kind === 'card' && cardLocal.has(file.cardPath)) file = { ...file, localPath: cardLocal.get(file.cardPath), previewPath: cardLocal.get(file.cardPath) };
      return file ? { type: 'file', ...file } : { type: 'loading', label: 'Loading...', index: index - first - entry.folders.length };
    };
    return { total, at, up, first };
  }
  const VISIBLE = 28;   // what the firmware draws of a list title over three columns (centred, clipped at both ends)
  /** "Samples / Drums / 808 Pack". With a filter "[Kick]" (or, in the picker, " / Category") is added and the title is
      shortened to what the device shows: middle steps give way to "..", then the leading ones (the place matters
      most, and the filter). */
  function location(source, path, tail = '') {
    const name = sources().find(([key]) => key === source)?.[1] || (source === 'card' ? 'Card' : source);
    const parts = [effectMode() ? 'Effects' : name, ...path.map(step => step.label)];
    // The "All" view reads as its folder: "Native Access (all)".
    if (isAll(path.at(-1))) { parts.pop(); parts.push(`${parts.pop()} (all)`); }
    const summary = tail ? '' : filterSummary(source);
    let suffix = tail ? ` / ${tail}` : summary ? ` [${summary}]` : '';
    if (!suffix) return parts.join(' / ');
    if (suffix.length > VISIBLE / 2 + 2) suffix = `${suffix.slice(0, VISIBLE / 2 - 1)}..${summary ? ']' : ''}`;
    const join = list => list.join(' / ') + suffix;
    const n = parts.length, tries = [parts];
    for (let keep = n - 1; keep >= 1; keep--) {
      if (keep <= n - 2) tries.push([parts[0], '..', ...parts.slice(n - keep)]);
      tries.push(['..', ...parts.slice(n - keep)]);
    }
    tries.push(parts.slice(-1));
    const fit = tries.find(list => join(list).length <= VISIBLE);
    if (fit) return join(fit);
    const room = VISIBLE - suffix.length;
    return parts.at(-1).slice(0, Math.max(3, room - 2)) + '..' + suffix;
  }
  const selKey = (source, path) => nodeKey(effectMode() ? 'effects' : source, path, filterStamp(source));
  function selectedIndex(source, path, total) {
    const map = state().selected ||= {};
    const index = clamp(Math.floor(Number(map[selKey(source, path)]) || 0), 0, Math.max(0, total - 1));
    return index;
  }
  function setSelected(source, path, index) { (state().selected ||= {})[selKey(source, path)] = index; }

  // ---- Preview -----------------------------------------------------------------------------------------------
  /* What sounds is what the frame is on (ctx.focus; firmware 0.1.0: the list moved last):
     - library rows: the app's preview player (sample.preview { path, volume } / sample.stopPreview, as ui/browser.js).
       Samples play their file; NKS presets their preview clip (the previewPath library.nks.browse gives, which the
       NKS catalogue finds as .previews/<preset file>.ogg and its variants; else library.nks asked once, as the Mac
       browser's inspect does); kits their group preview (previewPath, else kit.detail, as ui/kit-browser.js);
       plug-ins and folders nothing.
     - instruments: the instrument plays note 60 (a sampler: its root note) on the cursor track (a plug-in only on the
       track that plays it; an empty slot nothing): held = the app's note path (ST.noteOn / noteOff, as the Sample
       Playback page's Preview), auto-preview = a short step.preview (AUDITION_S) as the app's step audition.
     Preview Vol is the sample.preview volume, and the velocity of instrument auditions (the default level = 100).
     Auto-preview (PT.prefs.autoPreview, default On): a selection that rests AUTO_MS starts its preview once (80 ms:
     long enough to skip rows while the jog wheel spins, short enough that a row one stops on sounds at once; it was
     250 ms, which the owner found slow); the rows ahead in the direction of travel are decoded meanwhile; every
     LIST_SELECT restarts the wait; the wait is a timer and is also checked on every tick (device messages), so a
     throttled timer of a hidden window does not hold it up. Holding Preview takes precedence. */
  const AUTO_MS = 80, AUDITION_S = .4, GUARD_MS = 300, HELD_KEY = 'polyend-loader-preview';
  const now = () => PT.now();
  let previewing = null, previewSerial = 0, previewTimer = null;
  let auditioning = null;    // { index, track, held, until, timer }
  let holding = false;       // the Preview button is held
  const auto = { target: null, due: 0, timer: null, lastIndex: -1 };
  const previewVolume = () => clamp(Number(PT.prefs.previewVolume ?? DEFAULT_PREVIEW_VOLUME), 0, 1);
  const autoOn = () => PT.prefs.autoPreview !== false;
  const canPreview = row => row?.type === 'file' && row.available !== false && !row.noPreview && (row.kind === 'sample' || row.kind === 'nks' || row.kind === 'kit' || row.kind === 'card' || !!row.previewPath);
  // ---- Files of the Tracker's card ----
  /* The copy that runs: { path (on the card), purpose: 'preview' | 'load', label, promise, shown (progress is on the
     device) }. The host copies one file at a time, and a new copy or listing takes the place of the one that runs. */
  let cardFetch = null;
  const wasCancelled = error => /cancelled/i.test(error?.message || String(error || ''));
  /** The local copy of a card row (a promise of its path): from the cache of this page, a copy that runs, or a new one. */
  function fetchCard(row, purpose) {
    if (cardLocal.has(row.cardPath)) return Promise.resolve(cardLocal.get(row.cardPath));
    if (cardFetch && cardFetch.path === row.cardPath && cardFetch.purpose !== 'cancelled') { if (purpose === 'load') cardFetch.purpose = 'load'; return cardFetch.promise; }
    const mine = { path: row.cardPath, purpose, label: row.label, shown: false };
    mine.promise = long('polyend.cardFetch', { path: row.cardPath }).then(result => {
      if (!result?.path) throw new Error('The copy from the card gave no file.');
      cardLocal.set(row.cardPath, result.path);
      return result.path;
    }).finally(() => { if (cardFetch === mine) cardFetch = null; if (mine.shown) PT.hideToast(); });
    cardFetch = mine;
    return mine.promise;
  }
  /** The selection moved on, or the screen was left: a copy made for a preview is given up. */
  function cancelCardPreview() {
    if (!cardFetch || cardFetch.purpose !== 'preview') return;
    cardFetch.purpose = 'cancelled';
    request('polyend.cardCancel', {}).catch(() => {});
  }
  /** polyend.cardProgress: a copy of some size shows its progress on the device. */
  function cardProgress(payload) {
    const fetch = cardFetch;
    if (!fetch || payload?.path !== fetch.path || payload.state !== 'reading' || !(Number(payload.total) >= CARD_PROGRESS_MIN)) return;
    fetch.shown = true;
    PT.progress(`Copying ${fetch.label}`, Math.round(100 * Number(payload.done) / Number(payload.total)));
  }

  /** The audio file that previews a library row ('' when it has none). */
  async function previewPathOf(row) {
    if (row.kind === 'card') return fetchCard(row, 'preview');
    if (row.kind === 'sample') return row.previewPath || row.path;
    if (row.previewPath) return row.previewPath;
    if (row.previewChecked) return '';
    row.previewChecked = true;
    let path = '';
    if (row.kind === 'nks') { try { path = (await request('library.nks', { path: row.path }))?.previewPath || ''; } catch { path = ''; } }
    if (row.kind === 'kit') { try { path = (await request('kit.detail', { path: row.path }))?.previewPath || ''; } catch { path = ''; } }
    if (path) row.previewPath = path; else row.noPreview = true;
    return path;
  }
  async function startPreview(row, { quiet = false } = {}) {
    if (!canPreview(row)) return false;
    const serial = ++previewSerial;
    stopAudition();
    let path;
    try { path = await previewPathOf(row); } catch (error) {
      // A card file that could not be copied (a copy given up because the selection moved on says nothing).
      if (serial === previewSerial && !quiet && !wasCancelled(error)) toast(error?.message || String(error), 'error');
      PT.soon(); return false;
    }
    if (serial !== previewSerial) return false;
    if (!path) {
      if (!quiet) toast(row.kind === 'kit' ? 'This kit has no group audio preview.' : 'This preset has no audio preview.', 'info');
      PT.soon(); return false;
    }
    clearTimeout(previewTimer); previewTimer = null;
    previewing = path; PT.soon();
    try {
      const result = await request('sample.preview', { path, volume: previewVolume() });
      const ms = Number(result?.duration) * 1000;
      // sample.previewEnded clears the PLAYING mark; this is the fallback when that event is missed.
      if (serial === previewSerial && ms > 0) previewTimer = setTimeout(() => { if (serial === previewSerial && previewing === path) { previewing = null; PT.soon(); } }, ms + 80);
    } catch (error) {
      if (serial === previewSerial) { previewing = null; PT.soon(); if (!quiet) toast(error?.message || String(error), 'error'); }
    }
    return true;
  }
  function stopPreview() {
    previewSerial++;
    clearTimeout(previewTimer); previewTimer = null;
    if (!previewing) return;
    previewing = null; PT.soon();
    request('sample.stopPreview', {}).catch(() => {});
  }
  function previewEnded(payload) {
    if (!previewing || (payload?.path && payload.path !== previewing)) return;
    previewing = null; clearTimeout(previewTimer); previewTimer = null; PT.soon();
  }
  /** Where instrument `index` can sound now: { index, track, note }, or null (empty slot; a plug-in no track plays). */
  function auditionTarget(index) {
    const p = P(), inst = p?.instruments?.[index];
    if (!inst || PT.instrumentKind(inst) === enums.InstrumentKind.EMPTY) return null;
    let track = st().track;
    if (inst.type === 'plugin' && p.tracks[track]?.instrument !== index) track = p.tracks.findIndex(t => t.instrument === index);
    if (!p.tracks[track]) return null;
    const root = Number(inst.rootNote);
    const note = inst.type === 'sample' && Number.isInteger(root) && root >= 0 && root <= 127 ? root : 60;
    return { index, track, note };
  }
  const auditionVelocity = () => clamp(Math.round(100 * previewVolume() / DEFAULT_PREVIEW_VOLUME), 0, 127);
  /** Play instrument `index`: held (until stopAudition) or a short audition. */
  function audition(index, held) {
    const target = auditionTarget(index), velocity = auditionVelocity();
    if (!target || velocity < 1) return false;
    stopPreview(); stopAudition();
    try { window.STSampler?.stopAudition?.(); } catch { /* no sampler */ }
    if (held) {
      try { S().noteOn(target.note, HELD_KEY, false, index, target.track, false, velocity); } catch (error) { toast(error?.message || String(error), 'error'); return false; }
      auditioning = { ...target, held: true, until: Infinity };
    } else {
      auditioning = { ...target, held: false, until: now() + AUDITION_S * 1000 };
      const mine = auditioning;
      mine.timer = setTimeout(() => { if (auditioning === mine) { auditioning = null; PT.soon(); } }, AUDITION_S * 1000);
      Promise.resolve(request('step.preview', { track: target.track, instrument: index, step: { note: target.note, instrument: index, velocity }, duration: AUDITION_S }))
        .catch(error => console.warn?.('Polyend: instrument audition failed:', error?.message || error));
    }
    PT.soon();
    return true;
  }
  function stopAudition() {
    const a = auditioning; if (!a) return;
    auditioning = null; clearTimeout(a.timer);
    if (a.held) { try { S().noteOff(HELD_KEY); } catch { /* nothing sounding */ } }
    else if (now() < a.until) request('step.preview', { track: a.track, step: { note: -1 }, duration: .03 }).catch(() => {});
    PT.soon();
  }
  function stopAll() { cancelAuto(); stopPreview(); stopAudition(); cancelCardPreview(); }
  function cancelAuto() { clearTimeout(auto.timer); auto.timer = null; auto.target = null; }
  /** A selection moved: its preview starts once it rests AUTO_MS (target: { list: 0, key, index } or { list: 1, index }). */
  function scheduleAuto(target, wait = AUTO_MS) {
    cancelAuto();
    if (!autoOn() || holding) return;
    auto.target = target; auto.due = now() + wait;
    auto.timer = setTimeout(fireAuto, wait);
  }
  function fireAuto() {
    const target = auto.target;
    cancelAuto();
    if (!target || holding || !autoOn() || PT.device.screen !== SC.SAMPLE_LOADER) return;
    if (target.list === 1) { if (!effectMode() && st().instrument === target.index) audition(target.index, false); return; }
    const source = sourceOf(), path = pathOf(source);
    if (selKey(source, path) !== target.key) return;
    const list = rows(source, path, node(source, path));
    if (selectedIndex(source, path, list.total) !== target.index) return;
    const row = list.at(target.index);
    // A large file of the card is not copied just because the selection rests on it: Preview does that.
    if (row?.kind === 'card' && !row.localPath && row.size > CARD_AUTO_MAX) return;
    if (row?.type === 'file' && row.kind !== 'plugin') startPreview(row, { quiet: true });
  }
  /** Warm the previews around the library selection (ui/preview-prefetch.js, as the Mac browsers do). */
  function prefetch(list, at) {
    if (!autoOn() || !window.STPreviewPrefetch?.schedule) return;
    // Mostly ahead of the selection, in the direction of travel: those are the rows heard next. Sent at once
    // (delay 0): by the time the selection rests, its own preview is already being decoded.
    const direction = at < auto.lastIndex ? -1 : 1; auto.lastIndex = at;
    const start = Math.max(0, at - (direction < 0 ? 6 : 1)), end = Math.min(list.total, at + (direction < 0 ? 2 : 7)), items = [];
    for (let i = start; i < end; i++) { const r = list.at(i); items.push(r?.type === 'file' ? r : null); }
    try {
      window.STPreviewPrefetch.schedule('polyend-loader', { items, selected: at - start, direction, radius: 6, delay: 0,
        entry: r => r.kind === 'card' ? (r.localPath ? { path: r.localPath } : null) : r.kind === 'sample' ? { path: r.path } : r.previewPath ? { path: r.previewPath } : r.kind === 'kit' && !r.noPreview ? { kit: r.path } : null });
    } catch { /* prefetch is only an optimisation */ }
  }
  // The device ignores a host list selection for GUARD_MS after a local move (firmware kLocalMoveGuardMs) unless the
  // list's title changes: a selection the host sets within that time (Left = first entry) is sent again after it.
  let lastLocalMove = -Infinity, resendAt = 0, resendTimer = null;
  function resendAfterGuard() {
    const wait = lastLocalMove + GUARD_MS - now();
    if (wait <= 0) return;
    clearTimeout(resendTimer);
    resendAt = lastLocalMove + GUARD_MS + 20;
    resendTimer = setTimeout(resendNow, wait + 20);
  }
  function resendNow() { clearTimeout(resendTimer); resendTimer = null; resendAt = 0; pages.refreshList?.(0); }
  PT.hook('tick', () => {
    if (auto.target && now() >= auto.due) fireAuto();
    if (auditioning && !auditioning.held && now() >= auditioning.until) { clearTimeout(auditioning.timer); auditioning = null; PT.soon(); }
    if (resendAt && now() >= resendAt) resendNow();
  });

  // ---- Loading -----------------------------------------------------------------------------------------------
  const inUse = inst => !!inst && (inst.type !== 'sample' || !!inst.samplePath);
  /** The first empty sampler slot (no sample and no track playing it), or -1. */
  function nextFreeSlot(p) {
    const used = new Set(p.tracks.map(track => Number(track.instrument)));
    return p.instruments.findIndex((inst, i) => inst?.type === 'sample' && !inst.samplePath && !used.has(i));
  }
  const ask = text => PT.dialog({ title: '', text: `${text}\nContinue?`, buttons: [[6, 'Cancel'], [7, 'Yes']] }).then(slot => slot === 7);
  /** Plug-in instruments belong to a track: the cursor moves to a track that plays the slot (if any). */
  function cursorToSlot(p, index) {
    const s = st();
    s.instrument = index;
    if (p.tracks[s.track]?.instrument === index) return true;
    const track = p.tracks.findIndex(t => t.instrument === index);
    if (track >= 0) { s.track = track; return true; }
    return false;
  }
  async function loadEffect(plugin, req) {
    const project = P();
    const target = { owner: req.owner, kind: 'effect', slot: Math.max(0, Math.floor(Number(req.slot) || 0)), component: plugin.id, ...(plugin.bundlePath ? { bundlePath: plugin.bundlePath } : {}) };
    const loaded = await request('plugin.load', target);
    if (!loaded) return false;
    const stale = async () => { await S().syncEngineProject?.(() => window.STUtil.clone(P())); toast('The project changed while the plug-in loaded; it was not added.', 'info'); return false; };
    if (P() !== project) return stale();
    const snapshot = await request('plugin.state', {});
    if (P() !== project) return stale();
    if (!Array.isArray(snapshot)) throw new Error(`${plugin.name}: the host returned no plug-in state.`);
    return PT.edit(`load ${plugin.name}`, p => { p.audioPlugins = snapshot; });
  }
  /* Back to the Plug-ins screen after an effect was added or the request cancelled. The request is dropped when the
     device has left this screen (hook below), not here: until its SCREEN arrives this screen is still showing and
     would otherwise get the ordinary loader page for a moment. */
  function backToPlugins() {
    const req = state().request;
    if (req) req.done = true;
    stopAll();
    send('SCREEN_SET', { screen: SC.PLUGIN });
  }
  async function add(row, next) {
    if (row?.type !== 'file') return;
    if (row.available === false) { toast(`${row.label} is offline. Reconnect its drive.`, 'error'); return; }
    // A copy of this file that runs for its preview goes on for the load.
    if (row.kind === 'card' && cardFetch?.path === row.cardPath) cardFetch.purpose = 'load';
    stopAll();
    if (row.kind === 'card') {
      // A file of the Tracker's card: copied to the computer first, then loaded like a library sample.
      const project = P(), slot = st().instrument;
      let local;
      try { local = await fetchCard(row, 'load'); } catch (error) { toast(wasCancelled(error) ? `${row.label} was not copied from the card.` : error?.message || String(error), wasCancelled(error) ? 'info' : 'error'); return; }
      if (P() !== project || st().instrument !== slot) return;
      row = { ...row, kind: 'sample', path: local };
    }
    const p = P(), selected = st().instrument, inst = p.instruments[selected];
    if (row.kind === 'plugin' && effectMode()) {
      const req = state().request;
      const ok = await loadEffect(row.plugin, req);
      if (ok) backToPlugins();
      return;
    }
    /* Samples never add or rebind a track: Add next fills the first free slot or appends an instrument without a
       track (the loaded slot becomes the current instrument, the cursor stays); Add loads into the selected slot and
       changes only the tracks that already play it (bind: false). */
    if (row.kind === 'sample') {
      // An AI list item's tune goes into the same load (one undo step).
      const tuned = Number.isFinite(row.tune) ? { tune: row.tune } : {};
      if (next) {
        const free = nextFreeSlot(p);
        if (free < 0) return PT.labelled(`add sample ${row.label}`, () => S().loadSampleAsNew(row.path, { track: false, ...tuned }));
        return PT.labelled(`load sample ${row.label}`, () => S().loadSample(row.path, free, { bind: false, ...tuned }));
      }
      if (inUse(inst) && !(await ask('The instrument in this slot will be replaced.'))) return;
      if (P() !== p || st().instrument !== selected) return;
      return PT.labelled(`load sample ${row.label}`, () => S().loadSample(row.path, selected, { bind: false, ...tuned }));
    }
    if (row.kind === 'nks') {
      if (!window.STNKS?.load) { toast('NKS loading is unavailable in this build.', 'error'); return; }
      if (!next && inst?.type === 'plugin' && !(await ask('The instrument in this slot will be replaced.'))) return;
      if (!next) cursorToSlot(P(), selected);
      return PT.labelled(`load ${row.label}`, () => window.STNKS.load(row.path, { newInstrument: !!next, stay: true }));
    }
    if (row.kind === 'plugin') {
      if (!window.STNKS?.loadInstrument) { toast('Plug-in loading is unavailable in this build.', 'error'); return; }
      const plugin = row.plugin, replace = !next && cursorToSlot(p, selected);
      if (replace && inUse(inst) && !(await ask('The instrument in this slot will be replaced.'))) return;
      const target = { component: plugin.id, ...(plugin.bundlePath ? { bundlePath: plugin.bundlePath } : {}) };
      return PT.labelled(`load ${plugin.name}`, () => window.STNKS.loadInstrument('plugin.load', target,
        { name: plugin.name, stay: true, newInstrument: !replace, replaceInstrument: replace }).catch(error => { toast(error?.message || String(error), 'error'); return false; }));
    }
    if (row.kind === 'kit') {
      if (!window.STKitGroups?.loadKit) { toast('Kit loading is unavailable in this build.', 'error'); return; }
      return PT.labelled(`add kit ${row.label}`, () => window.STKitGroups.loadKit(row.path, { stay: true }));
    }
  }
  function enter(source, path, row, at) {
    if (row.type === 'up') {
      const left = path.pop();
      const parent = node(source, path), list = rows(source, path, parent);
      // Back on the folder (or the "All" entry) it came from.
      const back = isAll(left) ? (parent.all != null ? list.up : -1) : parent.folders.findIndex(folder => folder.value === left?.value);
      setSelected(source, path, back < 0 ? 0 : isAll(left) ? back : back + list.first);
      if (parent.status === 'loading' && left) backTo.set(parent.key, left);   // a level read again: once it is there
    } else if (row.type === 'folder') {
      setSelected(source, path, at);
      path.push(row.all ? allStep() : { label: row.label, value: row.value });
      setSelected(source, path, 0);
    }
    stopAll();
    pages.invalidate();
  }

  // ---- Instruments -------------------------------------------------------------------------------------------
  const kindName = inst => !inst ? '' : inst.type === 'plugin' ? 'Plug-in' : inst.type === 'midi' ? 'MIDI' : inst.type === 'drum' ? 'Drum'
    : inst.samplePath ? (inst.mode === 'wavetable' ? 'Wavetable' : 'Sample') : '';
  async function rename(index) {
    const inst = P().instruments[index]; if (!inst) return;
    const project = P();
    const result = await PT.textInput({ title: 'Rename instrument', initial: inst.name || '', maxLen: 31, buttons: [[6, 'Cancel'], [7, 'Rename']] });
    const name = String(result?.text || '').trim();
    if (result?.slot !== 7 || !name || P() !== project || project.instruments[index] !== inst) return;
    PT.edit('rename instrument', p => { p.instruments[index].name = name; });
  }
  async function remove(index) {
    const project = P(), inst = project.instruments[index]; if (!inst) return;
    if (!(await ask('The selected instrument will be deleted.'))) return;
    if (P() !== project || project.instruments[index] !== inst) return;
    st().instrument = index;
    return PT.labelled('remove instrument', () => A().removeInstrument());
  }
  function assign(index) {
    if (!P().instruments[index]) return;
    st().instrument = index;
    return PT.labelled('assign instrument', () => S().perform('assignInstrument'));
  }

  // ---- Filter actions ----------------------------------------------------------------------------------------
  /* Shift + a facet button opens the value picker: state().picking = { source, field, label, status, all, values,
     selected, moved }. The picker is a page of its own (id loader:filter:<source>:<field>): a new page id, so the
     device focuses its value list (ListFlags.ACTIVE); coming back is a new id again and the file list gets its
     position from the host (the selection is kept per level and filter). */
  function openPicker(source, path, def) {
    stopAll();
    const current = filtersOf(source)[def.key]?.value;
    const pick = { source, field: def.key, label: def.label, status: 'loading', all: 0, values: [], selected: 0, moved: false, error: '' };
    state().picking = pick;
    // The Shift release may still carry the loader's page id and be dropped; the picker tracks Shift from here on.
    state().shift = false;
    facetChoices(source, [...path], def.key, filterValues(source)).then(result => {
      if (state().picking !== pick) return;
      pick.all = result.all; pick.values = result.values; pick.status = 'ready';
      const index = current != null ? result.values.findIndex(value => value.value === current) : -1;
      if (!pick.moved) pick.selected = index >= 0 ? index + 1 : 0;
      PT.soon();
    }, error => {
      if (state().picking !== pick) return;
      pick.status = 'error'; pick.error = error?.message || String(error); PT.soon();
    });
    pages.invalidate();
  }
  function closePicker() { if (!state().picking) return; delete state().picking; pages.invalidate(); }
  /** The "All" view needs a filter: without one it goes (back to the folder level, on its first folder). */
  function leaveEmptyAll(source, path) {
    if (hasFilters(source) || !isAll(path.at(-1))) return;
    path.pop();
    setSelected(source, path, path.length ? 1 : 0);
  }
  /** Apply the picker's highlighted value: one value per facet ("All" removes it). A filter chosen on a folder level
      opens the "All" view: every match of the scope, flat. */
  function applyPick() {
    const pick = state().picking; if (!pick || pick.status !== 'ready') return;
    const source = pick.source, path = pathOf(source), set = filtersOf(source);
    const before = node(source, path), folderLevel = !isAll(path.at(-1)) && (before.status === 'ready' ? before.folders.length > 0 || before.all != null
      : path.length < (source === 'kits' ? 1 : 2));
    const choice = pick.selected > 0 ? pick.values[pick.selected - 1] : null;
    const was = set[pick.field]?.value ?? null;
    if (choice) set[pick.field] = { value: choice.value, label: choice.label }; else delete set[pick.field];
    if (source !== 'samples') {
      // NKS / kits, as their Mac browsers: a new type drops the sub-type; a sub-type brings its type.
      if (pick.field === 'types' && (choice?.value ?? null) !== was) delete set.subtypes;
      if (pick.field === 'subtypes' && choice?.parent) set.types = { value: choice.parent, label: choice.parent };
      if (pick.field === 'subtypes' && choice && set.subtypes) set.subtypes.label = choice.label.split(' / ').pop();
    }
    delete state().picking;
    stopAll();
    if (hasFilters(source) && folderLevel) { path.push(allStep()); setSelected(source, path, 0); }
    leaveEmptyAll(source, path);
    pages.invalidate();
  }
  function clearFilters(source) {
    const path = pathOf(source);
    if (state().filters) delete state().filters[source];
    stopAll();
    leaveEmptyAll(source, path);
    pages.invalidate();
  }

  // ---- The page ----------------------------------------------------------------------------------------------
  function volumeSlot() {
    const v = previewVolume();
    return { kind: KIND.BAR, top: 'Preview Vol', bottom: db(v), norm: v,
      turn: (delta, mods) => { PT.prefs.previewVolume = Number(clamp(v + delta * ((mods & SHIFT) ? .001 : .01), 0, 1).toFixed(4)); PT.savePrefs(); PT.soon(); },
      reset: () => { PT.prefs.previewVolume = DEFAULT_PREVIEW_VOLUME; PT.savePrefs(); PT.soon(); } };
  }
  function sourceSlot() {
    if (effectMode()) return { kind: KIND.OPTIONS, top: 'Source', options: ['Effects'], selected: 0, bottom: 'Effects', turn: () => {} };
    const all = sources();
    const index = Math.max(0, all.findIndex(([key]) => key === sourceOf()));
    return { kind: KIND.OPTIONS, top: 'Source', options: all.map(([, name]) => name), selected: index, bottom: all[index][1],
      turn: (delta, mods) => {
        const count = all.length;
        const next = mods & pages.WRAP ? ((index + delta) % count + count) % count : clamp(index + delta, 0, count - 1);
        if (next === index) return;
        // A Source change clears the filters of the source left (they are per source and only mean something there).
        const left = sourceOf();
        if (state().filters) delete state().filters[left];
        leaveEmptyAll(left, pathOf(left));
        delete state().picking;
        stopAll(); state().source = all[next][0]; pages.invalidate();
      } };
  }

  /** Shift as the device last reported it (KEY SHIFT press .. release, or the mods of the last KEY). */
  const shiftHeld = () => !!state().shift;
  const blank = () => ({ kind: KIND.ACTION, top: '', bottom: '', inactive: true });
  /** A facet's values for the scope are known and there are none (unknown-only counts as none). */
  function noValues(entry, field) {
    const list = entry.facets?.[field];
    if (!Array.isArray(list)) return false;
    return !list.some(item => String(item?.value ?? item?.name ?? item) !== 'unknown');
  }
  /** The filter row Shift shows: one button per facet ("Category / Kick", "All" when not set), Clear on button 5. */
  function filterSlots(source, path, entry) {
    const defs = facetsOf(source), set = filtersOf(source);
    // A release reaching a relabelled button (Preview was held when Shift went down) still stops the preview.
    const release = () => { if (holding) { holding = false; stopPreview(); stopAudition(); } };
    const slots = [0, 1, 2].map(i => {
      const def = defs[i]; if (!def) return blank();
      return { kind: KIND.ACTION, top: def.label, bottom: set[def.key]?.label || 'All', inactive: !set[def.key] && noValues(entry, def.key),
        press: keyState => { if (keyState === KS.PRESS) openPicker(source, path, def); }, release };
    });
    return [...slots, blank(), blank(),
      { kind: KIND.ACTION, top: 'Clear', bottom: 'filters', inactive: !hasFilters(source), press: keyState => { if (keyState === KS.PRESS) clearFilters(source); }, release }];
  }

  /** The value picker (Shift + a facet button): list 0 = "All" then the values with their counts. */
  function pickerPage(ctx, source, path, pick) {
    const p = ctx.p, selected = clamp(st().instrument, 0, Math.max(0, p.instruments.length - 1)), inst = p.instruments[selected];
    const ready = pick.status === 'ready', total = ready ? 1 + pick.values.length : 1;
    const at = clamp(pick.selected, 0, total - 1), current = filtersOf(source)[pick.field]?.value ?? null;
    const defs = facetsOf(source), set = filtersOf(source);
    return {
      id: `loader:filter:${source}:${pick.field}`, layout: LAYOUT.BROWSER, title: `Sample Loader - ${pick.label}`, rightTitle: `${selected + 1}. ${inst?.name || ''}`,
      text: pick.status === 'error' ? `The library could not be read:\n${pick.error}` : '',
      slots: [pages.action('Select', applyPick, { inactive: !ready }), null, null, null, null, pages.action('Cancel', closePicker), null, null],
      lists: [
        { list: 0, slotStart: 0, slotSpan: 3, flags: LF.OVER_SLOTS | LF.ACTIVE, title: location(source, path, pick.label), total, selected: at,
          items: (start, count) => Array.from({ length: Math.max(0, Math.min(count, total - start)) }, (_, i) => {
            const index = start + i;
            if (!ready) return { text: pick.status === 'error' ? 'Unavailable' : 'Loading...', right: '', flags: IF.DIM };
            if (!index) return { text: 'All', right: String(pick.all), flags: current == null ? IF.CHECKED : 0 };
            const value = pick.values[index - 1];
            return { text: value.label, right: String(value.count), flags: value.value === current ? IF.CHECKED : 0 };
          }),
          select: index => { pick.selected = index; pick.moved = true; PT.soon(); } },
        // The filters of the source, for reference (the one being chosen shows the highlighted value).
        { list: 1, slotStart: 3, slotSpan: 3, flags: LF.OVER_SLOTS, title: 'Filters', total: defs.length, selected: Math.max(0, defs.findIndex(def => def.key === pick.field)),
          items: (start, count) => defs.slice(start, start + count).map(def => {
            const shown = def.key === pick.field ? (ready && at > 0 ? pick.values[at - 1]?.label : ready ? 'All' : set[def.key]?.label || 'All') : set[def.key]?.label || 'All';
            return { text: def.label, right: shown || 'All', flags: IF.VALUE | (def.key === pick.field ? 0 : IF.DIM) };
          }),
          select: () => {} }
      ],
      key: (key, keyState, mods) => {
        if (key === KEY.SHIFT) { state().shift = keyState !== KS.RELEASE; return; }
        if (keyState !== KS.PRESS) return;
        if (key === KEY.INSERT) return applyPick();
        if (key === KEY.LEFT && (!ctx.focus || ctx.focus.list === 0)) return closePicker();
      }
    };
  }

  pages.define(SC.SAMPLE_LOADER, ctx => {
    const fx = effectMode(), source = sourceOf(), path = pathOf(source);
    const pick = state().picking;
    if (pick && !fx && pick.source === source) return pickerPage(ctx, source, path, pick);
    const p = ctx.p, entry = node(source, path), list = rows(source, path, entry);
    const defs = facetsOf(source), shifted = !fx && defs.length > 0 && shiftHeld();
    const at = selectedIndex(source, path, list.total), row = list.total ? list.at(at) : null;
    const selected = clamp(st().instrument, 0, Math.max(0, p.instruments.length - 1)), inst = p.instruments[selected];
    // What the frame is on (ctx.focus: FOCUS from firmware 0.1.1, else the list moved last): the instrument list, or
    // the library (also when the frame is on Preview Vol / Source, or not known yet: the library is the stock default).
    const onInstruments = !fx && ctx.focus?.list === 1;
    const loading = entry.status === 'loading' && !list.total;
    const text = entry.status === 'error' ? `${source === 'card' ? 'The card could not be read' : 'The library could not be read'}:\n${entry.error}` : loading ? '' : !list.total
      ? (source === 'samples' && !path.length ? 'No library folders.\nAdd one in the Mac\'s browser.' : 'Nothing here.') : '';
    const isFolder = row && (row.type === 'folder' || row.type === 'up');
    const current = () => list.at(selectedIndex(source, path, list.total));
    // On the instrument list button 0 is "Add": the library file into the selected instrument (no folder browsing).
    const open = () => {
      const r = current(); if (!r) return;
      if (r.type === 'file') return add(r, false);
      if (!onInstruments) return enter(source, path, r, selectedIndex(source, path, list.total));
    };
    const canAudition = !!auditionTarget(selected) && auditionVelocity() > 0;
    const preview = {
      kind: KIND.ACTION, top: 'Preview', bottom: '', inactive: onInstruments ? !canAudition : !canPreview(row),
      press: keyState => {
        if (keyState !== KS.PRESS) return;
        holding = true; cancelAuto();
        if (onInstruments) { audition(selected, true); return; }
        return startPreview(row);
      },
      // Whatever the frame is on by now: a release stops both.
      release: () => { holding = false; stopPreview(); stopAudition(); }
    };
    const slots = [
      pages.action(isFolder && !onInstruments ? 'Enter' : 'Add', open,
        { inactive: !row || row.type === 'loading' || (onInstruments && row.type !== 'file') || (fx && !!state().request?.done) }),
      pages.action('Add next', () => add(row, true), { inactive: !row || row.type !== 'file' || fx || row.kind === 'kit' }),
      preview,
      fx ? null : pages.action('Rename', () => rename(selected), { inactive: !inst }),
      fx ? null : pages.action('Assign', () => assign(selected), { inactive: !inst || p.tracks[st().track]?.instrument === selected }),
      fx ? pages.action('Cancel', backToPlugins, { inactive: !!state().request?.done })
        : pages.action('Delete', () => remove(selected), { inactive: !inst || p.instruments.length < 2 }),
      volumeSlot(),
      sourceSlot()
    ];
    // Filters: while Shift is held buttons 0-2 are the facets and 5 is Clear (the labels follow KEY SHIFT, as the Track
    // Mixer's Mute / Solo); a press that carries Shift in its mods counts as one too, should a KEY SHIFT be missed.
    if (defs.length && !fx) {
      const row = filterSlots(source, path, entry);
      if (shifted) [0, 1, 2, 3, 4, 5].forEach(i => { slots[i] = row[i]; });
      else for (const i of [0, 1, 2, 5]) {
        const base = slots[i], alt = row[i];
        if (alt.inactive || !alt.top) continue;
        slots[i] = { ...base, press: (keyState, mods) => (mods & SHIFT) ? alt.press(keyState, mods) : base.press?.(keyState, mods) };
      }
    }
    /** Left on the leftmost target (firmware 0.1.1 sends KEY LEFT there): the first entry, then up a level. */
    function left() {
      const index = selectedIndex(source, path, list.total);
      if (index > 0) {
        stopAll(); setSelected(source, path, 0); resendAfterGuard();
        scheduleAuto({ list: 0, key: selKey(source, path), index: 0 });
        PT.soon(); return;
      }
      const first = list.total ? list.at(0) : null;
      if (first?.type === 'up') enter(source, path, first, 0);
    }
    return {
      id: fx ? 'loader:effects' : 'loader', layout: LAYOUT.BROWSER,
      title: fx ? 'Sample Loader - Add effect' : shifted ? 'Sample Loader - Filters' : 'Sample Loader',
      rightTitle: fx ? '' : `${selected + 1}. ${inst?.name || ''}`, slots, text,
      lists: [
        { list: 0, slotStart: 0, slotSpan: 3, flags: LF.OVER_SLOTS | LF.ACTIVE, title: location(source, path), total: list.total, selected: at,
          items: (start, count) => Array.from({ length: Math.max(0, Math.min(count, list.total - start)) }, (_, i) => {
            const r = list.at(start + i);
            if (r.type === 'loading') wantFile(source, path, entry, r.index);
            return { text: r.label, right: r.right || '', flags: (r.type === 'folder' || r.type === 'up' ? IF.FOLDER : 0) | (r.type === 'loading' || r.available === false ? IF.DIM : 0)
              | (r.type === 'file' && previewing && (r.previewPath === previewing || r.path === previewing) ? IF.PLAYING : 0) };
          }),
          select: index => {
            lastLocalMove = now();
            const moved = index !== selectedIndex(source, path, list.total);
            if (moved) stopAll();
            setSelected(source, path, index);
            // Jogging against the end of the list repeats the index: what plays keeps playing.
            // A file of the card is copied before it sounds: only once the selection has come to rest.
            if (moved || !previewing) scheduleAuto({ list: 0, key: selKey(source, path), index }, list.at(index)?.kind === 'card' && !list.at(index).localPath ? CARD_AUTO_MS : AUTO_MS);
            prefetch(list, index);
            PT.soon();
          } },
        // Picking an effect for a chain has nothing to do with the instrument slots (slots 3-4 are empty then).
        ...(fx ? [] : [{ list: 1, slotStart: 3, slotSpan: 3, flags: LF.OVER_SLOTS, title: 'Instruments', total: p.instruments.length, selected,
          items: (start, count) => p.instruments.slice(start, start + count).map((item, i) => ({ text: `${start + i + 1}. ${item?.name || ''}`, right: kindName(item),
            flags: (inUse(item) ? 0 : IF.DIM) | (auditioning?.index === start + i ? IF.PLAYING : 0) })),
          // The selection is the app's current instrument: the pads (core NOTE) play it.
          select: index => {
            const moved = index !== st().instrument;
            if (moved) { stopAll(); S().selectInstrument(index); }
            if (moved || !auditioning) scheduleAuto({ list: 1, index });
            PT.soon();
          } }])
      ],
      key: (key, keyState, mods) => {
        if (key === KEY.SHIFT) { const held = keyState !== KS.RELEASE; if (held !== shiftHeld()) { state().shift = held; PT.soon(); } return; }
        if (keyState !== KS.PRESS) return;
        if (key === KEY.INSERT) return open();
        if (key === KEY.DELETE && onInstruments) return remove(selected);
        if (key === KEY.LEFT && (!ctx.focus || ctx.focus.list === 0)) return left();
      }
    };
  }, { keep: ['page', 'source', 'paths', 'selected', 'filters'] });

  // Entering the screen reads the library again (new scans, new plug-ins); leaving it stops a preview.
  let shown = null;
  PT.hook('screen', msg => {
    if (msg.screen === SC.SAMPLE_LOADER && shown !== SC.SAMPLE_LOADER) { cache.clear(); cardLocal.clear(); generation++; }
    if (msg.screen !== SC.SAMPLE_LOADER) { holding = false; stopAll(); delete state().picking; state().shift = false; if (state().request?.done) delete state().request; }
    shown = msg.screen;
  });
  PT.hook('end', () => {
    cancelAuto(); holding = false; previewing = null; clearTimeout(previewTimer);
    if (auditioning) { clearTimeout(auditioning.timer); auditioning = null; }
    shown = null; delete state().picking; state().shift = false; if (state().request?.done) delete state().request;
  });
  /** showSamples set, replaced or cleared the AI list: the levels are read again; inside a list that is gone the loader
      goes back to the Samples level; open (and this screen showing, not picking an effect or a filter): into the list. */
  function sampleListChanged({ open = false } = {}) {
    cache.clear(); generation++;
    const list = sampleList(), path = (state().paths ||= {}).samples;
    if (path && inList(path)) {
      if (list) { path.splice(0, path.length, listStep(list)); setSelected('samples', path, 0); }
      else { path.length = 0; setSelected('samples', path, 0); }
    }
    const showing = PT.device?.screen === SC.SAMPLE_LOADER;
    if (open && list && showing && !effectMode() && !state().picking) {
      const left = sourceOf();
      if (left !== 'samples') { if (state().filters) delete state().filters[left]; leaveEmptyAll(left, pathOf(left)); state().source = 'samples'; }
      const samples = pathOf('samples');
      samples.splice(0, samples.length, listStep(list));
      setSelected('samples', samples, 0);
      stopAll();
    }
    if (showing) pages.invalidate();
  }

  // sample.previewEnded (the preview played to its end) reaches the controller through STPolyend.event.
  const polyend = window.STPolyend;
  if (polyend && typeof polyend.event === 'function') {
    const base = polyend.event;
    polyend.event = (type, payload) => { if (type === 'sample.previewEnded') previewEnded(payload); if (type === 'polyend.cardProgress') cardProgress(payload); return base(type, payload); };
  }

  Object.assign(pages, { loader: { SOURCES, FACETS, cache, clear: () => { cache.clear(); generation++; }, nextFreeSlot, pluginList, sampleListChanged,
    filters: source => filterValues(source), clearFilters,
    AUTO_MS, AUDITION_S, CARD_AUTO_MS, CARD_AUTO_MAX, sources, get cardFetch() { return cardFetch ? { path: cardFetch.path, purpose: cardFetch.purpose } : null; }, get previewing() { return previewing; }, get auditioning() { return auditioning; } } });
})();
