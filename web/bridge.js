// Connects the page to bloodhound.wasm. What to color, and how, is decided in Blood.
(async () => {
  const asset = (name) => fetch(chrome.runtime.getURL(name));
  const themeKey = `theme:${location.hostname}`;
  const [blood, css, saved] = await Promise.all([
    bloodhoundWasm(),
    asset("overlay.css").then((response) => response.text()),
    chrome.storage.local.get([themeKey, "theme"]),
  ]);

  const { isBloodFile, paint, outline, uses, clues, site, paints } = blood;

  // Firefox keeps an extension's memory apart from the page's, and a canvas can only read the page's.
  const ownedByPage = (pixels) =>
    typeof cloneInto === "function" ? cloneInto(pixels, window) : pixels;

  const image = (pixels, width, height) => new ImageData(ownedByPage(pixels), width, height);

  const {
    root: ROOT,
    source: SOURCE,
    line: LINE,
    block: BLOCK,
    panel: PANEL,
    colored: COLORED,
    result: RESULT,
    resultLine: RESULT_LINE,
    resultLink: RESULT_LINK,
  } = blood.selectors;

  // Where a file page's code is: the page itself, or a shadow root in it.
  const fileRoot = () => document.querySelector(ROOT)?.shadowRoot ?? document;

  const lineNumber = (element) => Number(element.dataset.line ?? element.id.match(/\d+$/)[0]);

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
    const root = fileRoot();
    const rows = [...root.querySelectorAll(LINE)].map((element) => ({
      element,
      index: lineNumber(element) - 1,
      text: element.textContent.replace(/\n$/, ""),
    }));
    if (rows.length === 0 || rows.some((row) => hasColor(row.element))) return [];

    let lines = document.querySelector(SOURCE)?.value.split("\n");
    // During navigation the source can briefly belong to another file.
    if (!lines || rows.some((row) => lines[row.index] !== row.text)) {
      // A shadow root always has every line, and could still have had another file's a moment ago.
      if (seen.path !== path || root !== document) seen = { path, lines: [] };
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
    // A site that colors Blood itself keeps its colors.
    if (theme === "blood" || !paints) colors.forEach((ranges, i) => {
      const name = `bloodhound-${theme}-${i}`;
      CSS.highlights.set(name, ranges);
      highlighted.push(name);
    });
    const page = document.documentElement;
    page.toggleAttribute("data-bloodhound-file", shown.some((piece) => piece.file));
    if (shown.length > 0) page.dataset.bloodhound = theme;
    else delete page.dataset.bloodhound;
    const { host } = fileRoot();
    if (host) host.dataset.bloodhound = page.hasAttribute("data-bloodhound-file") ? theme : "";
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
    const root = fileRoot();
    let [top, ...below] = document.elementsFromPoint(x, y);
    if (top && top === root.host) [top, ...below] = root.elementsFromPoint(x, y);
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

  // The page's styles and `observer` don't reach into a shadow root. The site can also replace the
  // root's styles, so check each time.
  let shadowSheet = null;
  let watched = document;
  async function openShadow() {
    const root = fileRoot();
    if (root === document) return;
    if (root !== watched) {
      watched = root;
      observer.observe(root, CHANGES);
    }
    shadowSheet ??= asset("shadow.css").then((response) => response.text()).then((css) => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      return sheet;
    });
    const sheet = await shadowSheet;
    if (!root.adoptedStyleSheets.includes(sheet)) root.adoptedStyleSheets.push(sheet);
  }

  function refresh() {
    openShadow();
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

  const explainNames = bloodhoundNames({ asset, outline, uses, clues, site });
  const overlay = bloodhoundOverlay({
    css,
    site,
    explore,
    findLine: (number) =>
      [...fileRoot().querySelectorAll(LINE)].find((element) => lineNumber(element) === number),
    isCodeAt,
    groups: () => groups,
    toggleTheme() {
      setTheme(theme === "blood" ? "github" : "blood");
      chrome.storage.local.set({ [themeKey]: theme });
    },
    wasm: {
      ...blood.sizes,
      tip: blood.tip,
      pour: (scene, width, height) => image(blood.pour(scene, width, height), width, height),
      shine: (lamp, prints, width, height) =>
        image(blood.shine(lamp, prints, width, height), width, height),
      focus: (spot, width, height) => image(blood.focus(spot, width, height), width, height),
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

  const CHANGES = { childList: true, characterData: true, subtree: true };
  const observer = new MutationObserver(queue);
  observer.observe(document, CHANGES);
  refresh();
})();
