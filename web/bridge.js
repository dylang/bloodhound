// Connects the page to bloodhound.wasm. What to color, and how, is decided in Blood.
(async () => {
  const asset = (name) => fetch(chrome.runtime.getURL(name));
  const themeKey = `theme:${location.hostname}`;
  const [{ wasm, decoder, withBuffer, withText, readText }, css, saved] = await Promise.all([
    bloodhoundWasm(),
    asset("overlay.css").then((response) => response.text()),
    chrome.storage.local.get([themeKey, "theme"]),
  ]);

  const isBloodFile = (path) =>
    withText(path, (at, size) => wasm.is_blood_file(at, size) === 1);

  // Returns start, end, color and tip for each patch, flattened.
  const paint = (text) =>
    withText(text, (at, size) =>
      withBuffer(size * 16, (out) => {
        const count = wasm.paint(at, size, out, size * 4) >>> 0;
        return new Uint32Array(wasm.memory.buffer, out, count * 4).slice();
      }),
    );

  // Returns the text that `write` makes from `text`.
  const rewrite = (write, text) =>
    withText(text, (at, size) => {
      let room = size * 2 + 4096;
      for (;;) {
        const [length, found] = withBuffer(room, (out) => {
          const length = write(at, size, out, room) >>> 0;
          return [length, length <= room && decoder.decode(new Uint8Array(wasm.memory.buffer, out, length))];
        });
        if (length <= room) return found;
        room = length;
      }
    });

  // Returns the definitions in `text`, one to a line.
  const outline = (text) => rewrite(wasm.outline, text);

  // Returns what can be explained in a package's manifest, one to a line.
  const clues = (text) => rewrite(wasm.clues, text);

  // Returns start, end, path and namespace for each word worth looking up, flattened.
  const uses = (text) =>
    withText(text, (at, size) =>
      withBuffer(size * 20, (out) => {
        const count = wasm.uses(at, size, out, size * 5) >>> 0;
        return new Uint32Array(wasm.memory.buffer, out, count * 5).slice();
      }),
    );

  // Firefox keeps an extension's memory apart from the page's, and a canvas can only read the page's.
  const ownedByPage = (pixels) =>
    typeof cloneInto === "function" ? cloneInto(pixels.slice(), window) : pixels;

  // Draws one frame and passes it on as an ImageData, valid only during the call.
  const render = (width, height, use, draw) =>
    withBuffer(width * height * 4, (out) => {
      draw(out, width * height);
      const pixels = new Uint8ClampedArray(wasm.memory.buffer, out, width * height * 4);
      use(new ImageData(ownedByPage(pixels), width, height));
    });

  const withFloats = (values, use) =>
    withBuffer(values.length * 4, (at) => {
      new Float32Array(wasm.memory.buffer, at, values.length).set(values);
      return use(at);
    });

  const pour = (scene, width, height, use) =>
    withFloats(scene, (at) =>
      render(width, height, use, (out, size) => wasm.pour(at, width, out, size)),
    );

  // `prints` holds six numbers for each word.
  const shine = (lamp, prints, width, height, use) =>
    withFloats(lamp, (at) =>
      withFloats(prints, (words) =>
        render(width, height, use, (out, size) =>
          wasm.shine(at, words, prints.length / 6, width, out, size),
        ),
      ),
    );

  const focus = (spot, width, height, use) =>
    withFloats(spot, (at) =>
      render(width, height, use, (out, size) => wasm.focus(at, width, out, size)),
    );

  const [SOURCE, LINE, BLOCK, PANEL, COLORED, RESULT, RESULT_LINE, RESULT_LINK] =
    [0, 1, 2, 3, 4, 5, 6, 7].map((which) =>
      readText(512, (at, size) => wasm.selector(which, at, size)),
    );

  const hasColor = (element) => element.querySelector(COLORED) !== null;

  function textNodes(element) {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    return nodes;
  }

  // Blame pages don't hold the full source, and long files only render the lines near the
  // viewport, so remember the lines seen so far.
  let seen = { path: "", lines: [] };

  function fileTargets() {
    const path = location.pathname;
    if (!isBloodFile(path)) return [];
    const rows = [...document.querySelectorAll(LINE)].map((element) => ({
      element,
      index: Number(element.id.match(/\d+$/)[0]) - 1,
      text: element.textContent.replace(/\n$/, ""),
    }));
    if (rows.length === 0 || rows.some((row) => hasColor(row.element))) return [];

    let lines = document.querySelector(SOURCE)?.value.split("\n");
    // During navigation the source can briefly belong to another file.
    if (!lines || rows.some((row) => lines[row.index] !== row.text)) {
      if (seen.path !== path) seen = { path, lines: [] };
      for (const row of rows) seen.lines[row.index] = row.text;
      lines = Array.from(seen.lines, (line) => line ?? "");
    }

    const starts = [];
    let at = 0;
    for (const line of lines) {
      starts.push(at);
      at += line.length + 1;
    }
    const parts = rows.map((row) => ({ element: row.element, start: starts[row.index] }));
    const text = lines.join("\n");
    return [{ text, key: text, parts, file: true, place: { pathname: path, line: 1 } }];
  }

  const blockTargets = () =>
    [...document.querySelectorAll(BLOCK)]
      .filter((element) => !hasColor(element))
      .map((element) => {
        const text = element.textContent;
        return { text, key: text, parts: [{ element, start: 0 }] };
      });

  // A search result shows a few parts of a file. Each run of lines is read on its own.
  function resultTargets() {
    const targets = [];
    for (const result of document.querySelectorAll(RESULT)) {
      if (hasColor(result)) continue;
      let last = null;
      for (const row of result.querySelectorAll("tr")) {
        const link = row.querySelector(RESULT_LINK);
        const element = row.querySelector(RESULT_LINE);
        if (!link || !element) continue;
        const { pathname } = new URL(link.href);
        const line = Number(link.textContent);
        if (last?.place.pathname !== pathname || last.next !== line) {
          last = { text: "", parts: [], place: { pathname, line }, next: line };
          targets.push(last);
        }
        last.parts.push({ element, start: last.text.length });
        last.text += `${element.textContent.replace(/\n$/, "")}\n`;
        last.next++;
      }
    }
    // The same code can mean something else in another file.
    for (const target of targets) {
      target.key = `${target.place.pathname}:${target.place.line}\n${target.text}`;
    }
    return targets;
  }

  // Calls `visit` with the start and end within `piece.data`, color and tip of each patch there.
  function eachPatch({ data, start, patches }, visit) {
    const end = start + data.length;
    let low = 0;
    let high = patches.length / 4;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (patches[middle * 4 + 1] <= start) low = middle + 1;
      else high = middle;
    }
    for (let i = low * 4; i < patches.length && patches[i] < end; i += 4) {
      const from = Math.max(patches[i] - start, 0);
      visit(from, Math.min(patches[i + 1], end) - start, patches[i + 2], patches[i + 3]);
    }
  }

  // A site's own choice, made with the drop, wins over the one in the options.
  const themeIn = (saved) => saved[themeKey] ?? saved.theme ?? "blood";
  let theme = themeIn(saved);
  // The ranges on show, one Highlight per color.
  let colors = [];
  // Their names. Extensions can't loop over `CSS.highlights` in Firefox.
  let highlighted = [];
  // The words that have a tip: one list for the file and one for each block, in reading order.
  let groups = [];
  let targets = [];
  // The names that can be explained in each text on the page, once `explore` has looked them up.
  let named = new Map();

  function applyTheme() {
    for (const name of highlighted) CSS.highlights.delete(name);
    highlighted = [];
    colors.forEach((ranges, i) => {
      const name = `bloodhound-${theme}-${i}`;
      CSS.highlights.set(name, ranges);
      highlighted.push(name);
    });
    const page = document.documentElement;
    page.toggleAttribute("data-bloodhound-file", shown.some((piece) => piece.file));
    if (shown.length > 0) page.dataset.bloodhound = theme;
    else delete page.dataset.bloodhound;
  }

  function setTheme(next) {
    theme = next;
    overlay.showTheme(theme);
    applyTheme();
  }

  // Whether code is what you'd see at a point. On file pages an invisible textarea with the same
  // text covers the code, and after a click GitHub also puts its own text cursor on top.
  const CODE = `${SOURCE}, ${LINE}, ${BLOCK}, ${RESULT}`;
  function isCodeAt(x, y) {
    const [top, ...below] = document.elementsFromPoint(x, y);
    if (!top) return false;
    // A block's padding belongs to its <pre>.
    if (top.closest(CODE) || top.firstElementChild?.matches(BLOCK)) return true;
    return top.closest(PANEL) !== null && below.some((element) => element.matches(CODE));
  }

  let painted = new Map();
  let shown = [];

  class Word {
    constructor(piece, from, to, tip) {
      this.node = piece.node;
      this.from = from;
      this.to = to;
      // A number for one of Blood's own words, or what `explainNames` found.
      this.tip = tip;
      this.text = piece.data.slice(from, to);
      this.key = `${piece.group}:${piece.start + from}`;
    }
    get range() {
      return new StaticRange({
        startContainer: this.node,
        startOffset: this.from,
        endContainer: this.node,
        endOffset: this.to,
      });
    }
  }

  // Calls `visit` with the start and end within `piece.data`, and the tip, of each name there.
  function eachName({ data, start }, names, visit) {
    let low = 0;
    let high = names.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (names[middle].end <= start) low = middle + 1;
      else high = middle;
    }
    for (; low < names.length && names[low].start < start + data.length; low++) {
      const from = Math.max(names[low].start - start, 0);
      visit(from, Math.min(names[low].end - start, data.length), names[low].tip);
    }
  }

  function findWords() {
    groups = targets.map(() => []);
    for (const piece of shown) {
      const words = new Map();
      eachPatch(piece, (from, to, color, tip) => {
        if (tip) words.set(from, new Word(piece, from, to, tip - 1));
      });
      eachName(piece, named.get(targets[piece.group].key) ?? [], (from, to, tip) => {
        words.set(from, new Word(piece, from, to, tip));
      });
      groups[piece.group].push(...[...words.values()].sort((a, b) => a.from - b.from));
    }
  }

  // Looks up the names on the page. Waits for the pointer to reach some code, so pages you only
  // read cost nothing.
  function explore() {
    for (const { text, key, file, place } of targets) {
      if (named.has(key)) continue;
      named.set(key, []);
      const known = named;
      explainNames(text, { place, whole: file }, (names) => {
        if (known !== named) return;
        named.set(key, names);
        if (!targets.some((target) => target.key === key)) return;
        findWords();
        overlay.wake();
      }).catch((error) => console.debug("Bloodhound couldn't look up names:", error));
    }
  }

  let address = location.pathname;

  function refresh() {
    // The same code can mean something else in another file.
    if (address !== location.pathname) {
      address = location.pathname;
      named = new Map();
    }
    const before = painted;
    painted = new Map();
    const pieces = [];
    targets = [...fileTargets(), ...blockTargets(), ...resultTargets()];
    for (const [group, { text, parts, file }] of targets.entries()) {
      const patches = painted.get(text) ?? before.get(text) ?? paint(text);
      painted.set(text, patches);
      for (let { element, start } of parts) {
        for (const node of textNodes(element)) {
          pieces.push({ node, data: node.data, start, patches, file, group });
          start += node.length;
        }
      }
    }

    const keys = ["node", "data", "start", "patches"];
    const same = pieces.length === shown.length &&
      pieces.every((piece, i) => keys.every((key) => piece[key] === shown[i][key]));
    if (same) return;
    shown = pieces;

    colors = [];
    for (const piece of pieces) {
      eachPatch(piece, (from, to, color) => {
        const range = new StaticRange({
          startContainer: piece.node,
          startOffset: from,
          endContainer: piece.node,
          endOffset: to,
        });
        (colors[color] ??= new Highlight()).add(range);
      });
    }
    findWords();
    applyTheme();
    overlay.update(pieces.length > 0);
  }

  const explainNames = bloodhoundNames({ asset, outline, uses, clues });
  const overlay = bloodhoundOverlay({
    css,
    explore,
    isCodeAt,
    groups: () => groups,
    toggleTheme() {
      setTheme(theme === "blood" ? "github" : "blood");
      chrome.storage.local.set({ [themeKey]: theme });
    },
    wasm: {
      pour,
      shine,
      focus,
      halo: wasm.halo(),
      splash: wasm.splash(),
      about: (tip) => readText(512, (at, size) => wasm.tip_about(tip, at, size)),
      link: (tip) => readText(512, (at, size) => wasm.tip_link(tip, at, size)),
      margin: wasm.margin(),
      fall: wasm.fall(),
      drain: wasm.drain_ms(),
      reach: wasm.reach(),
      afterglow: wasm.afterglow(),
    },
  });
  overlay.showTheme(theme);
  chrome.storage.onChanged.addListener(async (changes) => {
    if (!changes[themeKey] && !changes.theme) return;
    const next = themeIn(await chrome.storage.local.get([themeKey, "theme"]));
    if (next !== theme) setTheme(next);
  });

  let queued = false;
  function queue() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      refresh();
    });
  }

  new MutationObserver(queue).observe(document, {
    childList: true,
    characterData: true,
    subtree: true,
  });
  refresh();
})();
