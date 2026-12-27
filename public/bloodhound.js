(() => {
// The page runs the extension's own scripts. This stands in for the parts of Chrome they use.
const chrome = (() => {
  const saved = {};
  const listeners = [];
  return {
    runtime: { getURL: (name) => globalThis.bloodhoundFiles?.[name] ?? `bloodhound/${name}` },
    storage: {
      local: {
        get: async (keys) => Object.fromEntries(keys.filter((key) => key in saved).map((key) => [key, saved[key]])),
        async set(changes) {
          Object.assign(saved, changes);
          for (const listener of listeners) listener(changes);
        },
      },
      onChanged: { addListener: (listener) => listeners.push(listener) },
    },
  };
})();

// Loads bloodhound.wasm and moves text in and out of its memory. Used by pages and the options.
async function bloodhoundWasm() {
  const { instance } = await WebAssembly.instantiateStreaming(
    fetch(chrome.runtime.getURL("bloodhound.wasm")),
  );
  const wasm = instance.exports;
  wasm.__wasm_call_ctors?.();

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  function withBuffer(bytes, use) {
    const size = Math.max(bytes, 1);
    const at = wasm.blood_alloc(size, 16) >>> 0;
    if (!at) throw new Error("Bloodhound: out of memory");
    try {
      return use(at);
    } finally {
      wasm.blood_free(at, size);
    }
  }

  function withText(text, use) {
    const bytes = encoder.encode(text);
    return withBuffer(bytes.length, (at) => {
      new Uint8Array(wasm.memory.buffer, at, bytes.length).set(bytes);
      return use(at, bytes.length);
    });
  }

  const readText = (size, write) =>
    withBuffer(size, (at) =>
      decoder.decode(new Uint8Array(wasm.memory.buffer, at, write(at, size))),
    );

  return { wasm, decoder, withBuffer, withText, readText };
}

// The drop, the blacklight and the tooltips. Blood draws every frame of light and liquid; this file
// decides when.
function bloodhoundOverlay({ css, wasm, groups, isCodeAt, explore, toggleTheme }) {
  // How long the pointer rests on a word before its tip opens, or before it replaces another tip.
  const OPEN_AFTER = 60;
  const SWITCH_AFTER = 90;
  // The same for a word on the way from the open tip's word to its pool.
  const PASSING_AFTER = 260;
  // A tip closes once the pointer has been away this long, and never before MIN_OPEN.
  const CLOSE_AFTER = 320;
  const MIN_OPEN = 500;
  // How near a word counts as on it.
  const SNAP = 5;
  const GAP = 15;
  // The same with GitHub's theme, where no blood runs between them.
  const PLAIN_GAP = 7;
  // The light stops moving after the pointer has been still this long.
  const REST_AFTER = 3000;
  // How long the beam on a word takes to go out.
  const BEAM_OFF = 180;
  // Milliseconds between frames while the blood moves quickly, and once it has settled. A little
  // under 1/60 and 1/30 of a second, so a frame that arrives slightly early still counts.
  const LIVELY = 15;
  const SETTLED = 31;

  const still = matchMedia("(prefers-reduced-motion: reduce)");
  const host = document.createElement("bloodhound-overlay");
  const root = host.attachShadow({ mode: "closed" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(css);
  root.adoptedStyleSheets = [sheet];
  root.innerHTML = `
    <button class="drop" type="button" hidden>
      <svg viewBox="0 0 44 52" aria-hidden="true">
        <defs>
          <path id="shape" d="M22 2C22 2 5 20.5 5 31.5a17 17 0 0 0 34 0C39 20.5 22 2 22 2Z"/>
          <clipPath id="inside"><use href="#shape"/></clipPath>
          <linearGradient id="blood" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="#ff4458"/><stop offset="1" stop-color="#8f0d20"/>
          </linearGradient>
        </defs>
        <path class="falling" fill="#d31f36" d="M22 48c0 0-3 3.6-3 5.6a3 3 0 0 0 6 0C25 51.6 22 48 22 48Z"/>
        <use class="glass" href="#shape"/>
        <g clip-path="url(#inside)"><g class="level">
          <path class="wave" fill="url(#blood)" d="M0 2q6-3.5 12 0t12 0 12 0 12 0 12 0 12 0V54H0Z"/>
        </g></g>
        <use class="rim" href="#shape"/>
        <path class="shine" d="M12 32.5c0 5 3 8.5 7 9.8"/>
      </svg>
    </button>`;
  const drop = root.querySelector(".drop");
  drop.addEventListener("click", toggleTheme);
  // Turbo replaces the body as you move around the site, so stay outside it.
  document.documentElement.append(host);

  const pointer = { x: -1, y: -1, pressed: false };
  const ruler = new Range();
  let open = null;
  // Whether tips look like GitHub's own instead of blood.
  let plain = false;

  // A word's place in the window, or null if the page has changed under it.
  function measure(word) {
    if (!word.node.isConnected || word.node.length < word.to) return null;
    ruler.setStart(word.node, word.from);
    ruler.setEnd(word.node, word.to);
    return ruler.getBoundingClientRect();
  }

  // False when a menu, sticky header or scrolled edge covers the word.
  function inView(box) {
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    return isCodeAt(x, y) || document.elementFromPoint(x, y) === host;
  }

  const within = (box, x, y, room) =>
    x >= box.left - room && x <= box.right + room && y >= box.top - room && y <= box.bottom + room;

  const gapTo = (box, x, y) =>
    Math.hypot(Math.max(box.left - x, 0, x - box.right), Math.max(box.top - y, 0, y - box.bottom));

  // The words with tips within `room` of a point. Words are in reading order, so search for the
  // first line in range instead of measuring them all.
  function wordsAround(x, y, room) {
    const found = [];
    for (const words of groups()) {
      if (words.length === 0) continue;
      // A block inside a closed <details> has no size.
      if (!measure(words[0])?.height) continue;
      let low = 0;
      let high = words.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        const box = measure(words[middle]);
        if (!box || box.bottom < y - room) low = middle + 1;
        else high = middle;
      }
      for (; low < words.length; low++) {
        const box = measure(words[low]);
        if (!box) continue;
        if (box.top > y + room) break;
        if (gapTo(box, x, y) <= room && inView(box)) found.push({ word: words[low], box });
      }
    }
    return found;
  }

  const make = (tag, className, ...content) => {
    const element = document.createElement(tag);
    element.className = className;
    element.append(...content);
    return element;
  };

  // A signature with the name it's for picked out.
  function buildSignature({ name, signature }) {
    const at = signature.search(new RegExp(`(?<![\\w])${name}(?![\\w.])`));
    if (at < 0) return make("p", "signature", signature);
    const end = at + name.length;
    return make("p", "signature", signature.slice(0, at), make("b", "", name), signature.slice(end));
  }

  // `tip` is a number for one of Blood's own words, or what's known about a name.
  function buildTip({ text, tip }) {
    const element = make("div", "tip");
    element.setAttribute("role", "tooltip");
    const own = typeof tip === "number";
    element.classList.toggle("wide", !own);
    element.append(own ? make("p", "word", text) : buildSignature(tip));
    const about = own ? wasm.about(tip) : tip.about;
    if (about) {
      const parts = about.split("`").map((piece, i) => make(i % 2 ? "code" : "span", "", piece));
      element.append(make("p", "about", ...parts));
    }
    const links = own
      ? [{ href: wasm.link(tip), label: "Read the Blood docs", external: true }]
      : tip.links;
    const row = make("p", "links");
    for (const target of links) {
      const link = make("a", "link", target.label);
      link.href = target.href;
      if (target.title) link.title = target.title;
      if (target.external) {
        link.target = "_blank";
        link.rel = "noopener";
      } else if (target.href.startsWith("#")) {
        link.addEventListener("click", (event) => goToLine(event, target.href));
      }
      row.append(link);
    }
    if (links.length > 0) element.append(row);
    return element;
  }

  // GitHub scrolls to the top when an in-page link is clicked inside a shadow
  // root, but it handles a changed hash correctly.
  function goToLine(event, hash) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    closeTip();
    if (location.hash !== hash) location.hash = hash;
    else document.getElementById(`LC${hash.slice(2)}`)?.scrollIntoView({ block: "center" });
  }

  function place(element, word, gap) {
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const left = Math.min(word.left - 22, innerWidth - width - wasm.margin);
    const below = word.bottom + gap;
    const fits = below + height + 24 < innerHeight || word.top < height + gap;
    return {
      left: Math.max(left, wasm.margin),
      top: fits ? below : word.top - gap - height,
      width,
      height,
    };
  }

  // One tooltip, from opening until the last drop has fallen. A plain one has no blood.
  function spill(target, word) {
    const bloody = !plain;
    const canvas = document.createElement("canvas");
    canvas.hidden = !bloody;
    const element = buildTip(target);
    element.classList.add(bloody ? "bloody" : "plain");
    const beam = document.createElement("canvas");
    const dark = isDark(target);
    beam.className = dark ? "light dark" : "light";
    root.append(beam, canvas, element);
    const pool = place(element, word, bloody ? GAP : PLAIN_GAP);
    element.style.left = `${pool.left}px`;
    element.style.top = `${pool.top}px`;

    const left = Math.floor(Math.min(word.left, pool.left) - wasm.margin);
    const top = Math.floor(Math.min(word.top, pool.top) - wasm.margin);
    const right = Math.max(word.right, pool.left + pool.width) + wasm.margin;
    const bottom = Math.max(word.bottom, pool.top + pool.height) + wasm.fall;
    const scale = Math.min(devicePixelRatio, 2);
    canvas.width = Math.ceil((right - left) * scale);
    canvas.height = Math.ceil((bottom - top) * scale);
    canvas.style.left = `${left}px`;
    canvas.style.top = `${top}px`;
    canvas.style.width = `${canvas.width / scale}px`;
    canvas.style.height = `${canvas.height / scale}px`;
    const context = canvas.getContext("2d");

    const { halo } = wasm;
    beam.width = Math.ceil((word.width + halo * 2) * scale);
    beam.height = Math.ceil((word.height + halo * 2) * scale);
    beam.style.left = `${word.left - halo}px`;
    beam.style.top = `${word.top - halo}px`;
    beam.style.width = `${beam.width / scale}px`;
    beam.style.height = `${beam.height / scale}px`;
    const beamContext = beam.getContext("2d");

    const began = performance.now();
    const seed = Math.floor(Math.random() * 1000);
    let closedAt = 0;
    let stir = 0;
    let stirred = false;
    let drawnAt = 0;
    // How far the page has moved the word since the tip opened.
    let dx = 0;
    let dy = 0;

    function draw(age, closing, clock) {
      if (bloody) pourBlood(age, closing, clock);
      if (beam.hidden) return;
      const power = (1 - Math.exp(-age / 45)) * Math.max(1 - closing / BEAM_OFF, 0);
      beam.hidden = power === 0;
      wasm.focus(
        [halo, halo, word.width, word.height, power, clock, dark ? 1 : 0, scale],
        beam.width,
        beam.height,
        (image) => beamContext.putImageData(image, 0, 0),
      );
    }

    function pourBlood(age, closing, clock) {
      const scene = [
        word.left - left, word.top - top, word.width, word.height,
        pool.left - left, pool.top - top, pool.width, pool.height,
        age, closing, clock,
        pointer.x - left - dx, pointer.y - top - dy, stir, scale, seed,
      ];
      wasm.pour(scene, canvas.width, canvas.height, (image) => context.putImageData(image, 0, 0));
    }

    function frame(now) {
      const closing = closedAt ? Math.max(now - closedAt, 0) : 0;
      if (closing >= (bloody ? wasm.drain : BEAM_OFF)) {
        remove();
        return;
      }
      requestAnimationFrame(frame);
      const settled = !closedAt && !stirred && stir === 0 && now - began > 600;
      if (now - drawnAt < (settled ? SETTLED : LIVELY)) return;
      drawnAt = now;
      stir += ((stirred && !closedAt ? 1 : 0) - stir) * 0.14;
      if (stir < 0.01) stir = 0;
      const age = Math.max((closedAt || now) - began, 0);
      draw(age, closing, Math.max(now - began, 0));
    }

    function remove() {
      beam.remove();
      canvas.remove();
      element.remove();
    }

    element.classList.add("open");
    if (still.matches) draw(1e5, 0, 0);
    else requestAnimationFrame(frame);

    return {
      word: target,
      began,
      follow(box) {
        dx = box.left - word.left;
        dy = box.top - word.top;
        beam.style.translate = canvas.style.translate = element.style.translate = `${dx}px ${dy}px`;
      },
      // Where a point is: "pool", "path" (between word and pool), "near", or "".
      locate(x, y) {
        const px = x - dx;
        const py = y - dy;
        const box = {
          left: pool.left,
          top: pool.top,
          right: pool.left + pool.width,
          bottom: pool.top + pool.height,
        };
        if (within(box, px, py, 0)) return "pool";
        const path = {
          left: Math.min(word.left, box.left),
          right: Math.max(word.right, box.right),
          top: Math.min(word.bottom, box.bottom),
          bottom: Math.max(word.top, box.top),
        };
        if (within(path, px, py, 0)) return "path";
        return within(word, px, py, 6) || within(box, px, py, 14) ? "near" : "";
      },
      stir(on) {
        stirred = on;
      },
      close() {
        if (closedAt) return;
        if (still.matches) {
          remove();
          return;
        }
        closedAt = performance.now();
        if (bloody) {
          // Make room for the drops to fall. Resizing clears the canvas, so draw before it's shown.
          canvas.height += Math.ceil((wasm.splash - wasm.fall) * scale);
          canvas.style.height = `${canvas.height / scale}px`;
        }
        draw(closedAt - began, 1, closedAt - began);
        element.classList.replace("open", "closing");
      },
    };
  }

  function showWords(name, words, priority) {
    for (const shade of ["dark", "light"]) CSS.highlights.delete(`bloodhound-${name}-${shade}`);
    if (words.length === 0) return;
    const ranges = new Highlight(...words.map((word) => word.range));
    ranges.priority = priority;
    CSS.highlights.set(`bloodhound-${name}-${lamp.dark ? "dark" : "light"}`, ranges);
  }

  // The word that opens next, or null to close, and when the pointer first asked for it.
  let intent = null;
  // A word whose tip was dismissed, until the pointer leaves it.
  let dismissed = null;

  function closeTip() {
    intent = null;
    if (!open) return;
    open.close();
    open = null;
    showWords("hot", [], 2);
  }

  function openTip({ word, box }) {
    closeTip();
    open = spill(word, box);
    showWords("hot", [word], 2);
  }

  // Whether `key` has been wanted for `ms` without a break.
  function wantedFor(key, ms, now) {
    if (intent?.key !== key) intent = { key, since: now };
    return now - intent.since >= ms;
  }

  function track(now, around) {
    const { x, y } = pointer;
    let hit = null;
    let nearest = SNAP;
    for (const candidate of around) {
      const gap = gapTo(candidate.box, x, y);
      if (gap <= nearest && (gap < nearest || !hit)) {
        nearest = gap;
        hit = candidate;
      }
    }
    // Only code under the pointer counts, not words behind the tip or a menu.
    if (!isCodeAt(x, y)) hit = null;
    if (hit?.word.key !== dismissed) dismissed = null;

    if (!open) {
      if (!hit || dismissed || pointer.pressed) intent = null;
      else if (wantedFor(hit.word.key, OPEN_AFTER, now)) openTip(hit);
      return;
    }

    const box = measure(open.word);
    if (box) {
      if (!inView(box)) {
        closeTip();
        return;
      }
      open.follow(box);
    }
    const place = open.locate(x, y);
    open.stir(place === "pool");
    const other = hit && nearest === 0 && hit.word.key !== open.word.key;
    if (other && place !== "pool" && !pointer.pressed) {
      if (wantedFor(hit.word.key, place === "path" ? PASSING_AFTER : SWITCH_AFTER, now)) openTip(hit);
    } else if (place || hit?.word.key === open.word.key) {
      intent = null;
    } else if (wantedFor(null, CLOSE_AFTER, now) && now - open.began >= MIN_OPEN) {
      closeTip();
    }
  }

  // The blacklight. `shown` says how far each word's print has developed.
  const lamp = { x: 0, y: 0, power: 0, glow: 1, on: false, litAt: 0, dark: true, shown: new Map(), lit: "" };
  const reach = wasm.reach + wasm.afterglow;
  const light = document.createElement("canvas");
  light.className = "light";
  light.width = light.height = reach * 2;
  light.hidden = true;
  root.prepend(light);
  const lightContext = light.getContext("2d");

  // Moves `from` toward `to`, covering about two thirds of the way in `ms`.
  const approach = (from, to, ms, passed) =>
    still.matches ? to : from + (to - from) * (1 - Math.exp(-passed / ms));

  // Light text means a dark page.
  function isDark(word) {
    const [r, g, b] = getComputedStyle(word.node.parentElement).color.match(/[\d.]+/g).map(Number);
    return r * 0.3 + g * 0.6 + b * 0.1 > 128;
  }

  function shine(now, passed, around) {
    const place = open?.locate(pointer.x, pointer.y);
    const on = place !== "pool" && (Boolean(place) || isCodeAt(pointer.x, pointer.y));
    if (on) explore();
    if (on && !lamp.on && lamp.power < 0.05) {
      lamp.litAt = now;
      lamp.x = pointer.x;
      lamp.y = pointer.y;
    }
    lamp.on = on;
    lamp.power = approach(lamp.power, on ? (open ? 0.4 : 1) : 0, on ? 45 : 110, passed);
    // Other words dim while one has the beam.
    lamp.glow = approach(lamp.glow, open ? 0.32 : 1, 80, passed);
    if (pointer.x >= 0) {
      lamp.x = approach(lamp.x, pointer.x, 22, passed);
      lamp.y = approach(lamp.y, pointer.y, 22, passed);
    }

    const before = lamp.shown;
    const left = Math.round(lamp.x - reach);
    const top = Math.round(lamp.y - reach);
    const prints = [];
    const lit = [];
    lamp.shown = new Map();
    for (const { word, box } of around) {
      const found = on && word.key !== open?.word.key &&
        gapTo(box, lamp.x, lamp.y) < wasm.reach * 0.85;
      const shown = approach(before.get(word.key) ?? 0, found ? 1 : 0, found ? 70 : 230, passed);
      if (shown < 0.02) continue;
      lamp.shown.set(word.key, shown);
      if (shown > 0.35 && !open) lit.push(word);
      const seed = (word.node.length * 7 + word.from * 13 + word.text.length * 31) % 997;
      prints.push(box.left - left, box.top - top, box.width, box.height, shown, seed);
    }

    const dark = around.length > 0 ? isDark(around[0].word) : lamp.dark;
    const keys = lit.map((word) => word.key).join();
    if (keys !== lamp.lit || dark !== lamp.dark) {
      lamp.lit = keys;
      lamp.dark = dark;
      showWords("lit", lit, 1);
      if (open) showWords("hot", [open.word], 2);
    }

    light.hidden = lamp.power < 0.01 && prints.length === 0;
    if (light.hidden) return;
    light.classList.toggle("dark", dark);
    light.style.translate = `${left}px ${top}px`;
    const age = still.matches ? 1e5 : now - lamp.litAt;
    const clock = still.matches ? 0 : now % 1e6;
    wasm.shine(
      [lamp.x - left, lamp.y - top, wasm.reach, lamp.power, lamp.glow, age, clock, dark ? 1 : 0, 1],
      prints,
      light.width,
      light.height,
      (image) => lightContext.putImageData(image, 0, 0),
    );
  }

  let running = false;
  let wokenAt = 0;
  let tickedAt = 0;

  function tick(now) {
    const passed = now - tickedAt;
    const busy = now - wokenAt < REST_AFTER;
    if (!busy && (light.hidden || lamp.on)) {
      running = false;
      return;
    }
    requestAnimationFrame(tick);
    if (passed < (now - wokenAt > 600 ? SETTLED : LIVELY)) return;
    tickedAt = now;
    const around = wordsAround(lamp.on ? lamp.x : pointer.x, lamp.on ? lamp.y : pointer.y, reach);
    track(now, around);
    shine(now, Math.min(passed, 50), around);
  }

  function wake() {
    wokenAt = performance.now();
    if (running) return;
    running = true;
    tickedAt = wokenAt - LIVELY;
    requestAnimationFrame(tick);
  }

  document.addEventListener("pointermove", (event) => {
    if (event.pointerType === "touch") return;
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    pointer.pressed = event.buttons !== 0;
    wake();
  }, { passive: true, capture: true });
  document.documentElement.addEventListener("pointerleave", () => {
    pointer.x = pointer.y = -1;
    closeTip();
    wake();
  });
  document.addEventListener("scroll", wake, { passive: true, capture: true });
  document.addEventListener("pointerdown", (event) => {
    if (open && event.target !== host && !open.locate(event.clientX, event.clientY)) closeTip();
  }, { passive: true, capture: true });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !open) return;
    dismissed = open.word.key;
    closeTip();
  }, { capture: true });

  return {
    wake,
    // Called when the code on the page changes. GitHub can replace a word's text node while its
    // tip is open, so look for the same word again before giving up on it.
    update(hasCode) {
      drop.hidden = !hasCode;
      if (open && !measure(open.word)) {
        const { key, text } = open.word;
        const word = groups().flat().find((word) => word.key === key && word.text === text);
        if (word) {
          open.word = word;
          showWords("hot", [word], 2);
        } else closeTip();
      }
      lamp.lit = null;
      wake();
    },
    showTheme(theme) {
      const blood = theme === "blood";
      if (plain === blood) closeTip();
      plain = !blood;
      drop.setAttribute("aria-pressed", String(blood));
      drop.setAttribute("aria-label", "Blood colors");
      drop.title = blood ? "Use GitHub's colors" : "Use Blood's colors";
      wake();
    },
  };
}

// Works out what the names in Blood code refer to: something in the same file, in the same
// repository, or in Blood's standard library and packages. `outline` and `uses` are Blood.
function bloodhoundNames({ asset, outline, uses }) {
  const SOURCE = "https://github.com/anomalyco/blood";
  // How many of a repository's files to read, and how many at once.
  const MOST_FILES = 150;
  const AT_ONCE = 6;

  // Definitions by full name. `home` turns a definition into its links.
  const makeIndex = (home) => ({ names: new Map(), members: new Map(), short: new Map(), home });

  function addDefinitions(index, records, path) {
    for (const record of records.split("\n")) {
      if (record.startsWith("> ")) {
        path = record.slice(2);
        continue;
      }
      if (!record) continue;
      const [kind, prelude, name, line, signature, about, example] = record.split("\t");
      const definition = { kind, name, line, signature, about, example, path, index };
      const same = index.names.get(name);
      if (same) same.push(definition);
      else index.names.set(name, [definition]);
      const dot = name.lastIndexOf(".");
      if (dot > 0 && kind !== "namespace") {
        const parent = name.slice(0, dot);
        if (index.members.has(parent)) index.members.get(parent).push(definition);
        else index.members.set(parent, [definition]);
      }
      if (prelude) index.short.set(name.slice(dot + 1), name);
    }
  }

  const folder = (path) => path.slice(0, path.lastIndexOf("/") + 1);

  // The definition meant from `here`, a file's path, or null if it could be any of several.
  function choose(definitions, here) {
    const near = [
      (definition) => definition.path === here,
      (definition) => folder(definition.path) === folder(here ?? ""),
      () => true,
    ];
    for (const test of near) {
      const found = definitions.filter(test);
      if (found.length > 0) return found.length === 1 ? found[0] : null;
    }
    return null;
  }

  // Blood's library. A name's first part says which of its files to load.
  const library = makeIndex((definition, contents) => {
    const { path, line, example } = definition;
    const links = [];
    if (example) {
      const [file, at] = example.split(":");
      const label = /^(skills|examples)\//.test(file) ? "See an example" : "See it used";
      links.push(libraryLink(contents, label, `${file}#L${at}`));
    }
    links.push(libraryLink(contents, "Source", `${path}#L${line}`));
    const guide = guideFor(path, contents);
    if (guide) links.push(guide);
    return links;
  });

  const libraryLink = ({ release }, label, path) => ({
    href: `${SOURCE}/${path.endsWith("/") ? "tree" : "blob"}/${release}/${path.replace(/\/$/, "")}`,
    label,
    title: path.replace("#L", ":"),
    external: true,
  });

  // The README nearest to a file. The ones for all of `std` and `pkg` are too general to help.
  function guideFor(path, contents) {
    const parts = path.split("/").slice(0, -1);
    for (; parts.length > 1; parts.pop()) {
      const dir = parts.join("/");
      if (contents.guides.has(dir)) {
        return libraryLink(contents, `${parts.slice(1).join("/")} guide`, `${dir}/README.md`);
      }
    }
    return null;
  }

  // Where to read about a namespace of the library: its guide, and its folder or main file.
  function spaceLinks(name, page, members, contents) {
    if (name === "std") return [libraryLink(contents, "Standard library guide", "std/README.md")];
    const paths = members.map(({ path }) => path);
    const inner = name.split(".").join("/");
    const dir = [`${inner}/`, `pkg/${inner}/`].find((dir) => paths.some((path) => path.startsWith(dir)));
    const count = (path) => paths.filter((other) => other === path).length;
    const main = page?.path ?? paths.reduce((best, path) => (count(path) > count(best) ? path : best));
    const guide = guideFor(dir ?? main, contents);
    const browse = dir ? libraryLink(contents, "Browse the source", dir) : libraryLink(contents, "Source", main);
    return guide ? [guide, browse] : [browse];
  }

  const text = (name) => asset(`library/${name}`).then((response) => response.text());
  const loaded = new Map();
  let contents;
  const libraryContents = () =>
    (contents ??= Promise.all(["groups.txt", "packages.txt", "guides.txt", "release.txt"].map(text)).then(
      ([groups, packages, guides, release]) => ({
        groups: new Set(groups.trim().split("\n")),
        packages: new Map(packages.trim().split("\n").map((line) => line.split("\t"))),
        guides: new Set(guides.trim().split("\n")),
        release: release.trim(),
      }),
    ));

  async function loadLibrary(paths) {
    const { groups } = await libraryContents();
    const wanted = new Set(["std"]);
    for (const path of paths) wanted.add(path.split(".")[0]);
    await Promise.all(
      [...wanted].filter((group) => groups.has(group)).map((group) => {
        if (!loaded.has(group)) {
          loaded.set(group, text(`${group}.txt`).then((records) => addDefinitions(library, records)));
        }
        return loaded.get(group);
      }),
    );
    return libraryContents();
  }

  // The words of `source` worth looking up, each with the dotted name up to and including it.
  function readUses(source) {
    const found = uses(source);
    const words = [];
    for (let i = 0; i < found.length; i += 5) {
      const [start, end, path, spaceStart, spaceEnd] = found.subarray(i, i + 5);
      words.push({
        start,
        end,
        path: source.slice(path, end).replaceAll("r#", "").replace(/\s+/g, ""),
        space: source.slice(spaceStart, spaceEnd).replaceAll("r#", ""),
        // Whether the next word carries on the same dotted name.
        more: found[i + 5 + 2] === path,
      });
    }
    return words;
  }

  // Every full name that `word` could mean, likeliest first.
  function fullNames({ path, space }) {
    const [first, ...rest] = path.split(".");
    const names = space ? [`${space}.${path}`, path] : [path];
    if (library.short.has(first)) names.push([library.short.get(first), ...rest].join("."));
    return names;
  }

  function lookUp(word, indexes, here) {
    for (const name of fullNames(word)) {
      for (const index of indexes) {
        const found = index.names.get(name)?.filter(({ kind }) => kind !== "namespace");
        if (found?.length) return { definition: choose(found, here) };
      }
    }
    return null;
  }

  function list(names) {
    const shown = names.slice(0, names.length > 5 ? 4 : 5).map((name) => `\`${name}\``);
    if (names.length > shown.length) return `${shown.join(", ")} and ${names.length - shown.length} more`;
    return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}` : shown[0];
  }

  // A tip for a namespace, or for a type's name in front of one of its functions.
  function explainSpace(word, indexes, contents) {
    for (const name of fullNames(word)) {
      for (const index of indexes) {
        const members = index.members.get(name);
        if (!members) continue;
        const pages = (index.names.get(name) ?? []).filter(({ kind }) => kind === "namespace");
        const file = name.split(".").join("/");
        const last = name.split(".").at(-1);
        const page = pages.find(({ path }) => path === `${file}.blood` || path === `pkg/${file}.blood`) ??
          pages.find(({ path }) => path.endsWith(`${file}/${last}.blood`)) ??
          (pages.length === 1 ? pages[0] : null);
        const names = [...new Set(members.filter(({ kind }) => kind !== "variant")
          .map((member) => member.name.slice(name.length + 1)))];
        let about = page?.about;
        if (index === library && name === "std") {
          about = "Blood's standard library, which every program can use.";
        } else {
          if (index === library && contents.packages.has(name)) {
            about = `One of Blood's own packages: ${contents.packages.get(name)}.`;
          }
          about = [about, names.length > 0 && `Has ${list(names)}.`].filter(Boolean).join(" ");
        }
        let links = [];
        if (index === library) links = spaceLinks(name, page, members, contents);
        else if (page) links = index.home?.(page) ?? [];
        return tipFor(page ?? members[0], contents, { signature: name, about, links });
      }
    }
    return null;
  }

  function tipFor(definition, contents, { signature, about, links } = {}) {
    return {
      name: definition.name.split(".").at(-1),
      signature: signature ?? definition.signature,
      about: about ?? definition.about,
      links: links ?? definition.index.home?.(definition, contents) ?? [],
    };
  }

  // A tip for each word that can be explained, and the paths of those that can't yet.
  function explain(words, indexes, here, contents) {
    const names = [];
    const missing = [];
    const seen = new Map();
    for (let i = 0; i < words.length; i++) {
      const word = words[i];
      const key = `${word.space} ${word.path} ${word.more}`;
      if (!seen.has(key)) {
        const found = lookUp(word, indexes, here);
        let tip = null;
        if (found) tip = found.definition && tipFor(found.definition, contents);
        else if (word.more) tip = explainSpace(word, indexes, contents);
        seen.set(key, { tip, missing: !found && !word.more });
      }
      const { tip, missing: lost } = seen.get(key);
      if (tip) names.push({ start: word.start, end: word.end, tip });
      // One letter is a type parameter.
      if (lost && word.path.length > 1) missing.push(word.path);
    }
    return { names, missing: new Set(missing) };
  }

  // The commit that a file page shows, or null.
  function commitIn(page, { owner, name, rest }) {
    const data = page.querySelector('script[data-target="react-app.embeddedData"]')?.textContent;
    if (!data) return null;
    const { payload } = JSON.parse(data);
    const route = payload.codeViewLayoutRoute ?? payload;
    const ref = route.refInfo;
    const repo = route.repo;
    if (!ref || !/^[0-9a-f]{40,}$/.test(ref.currentOid)) return null;
    if (repo && (repo.ownerLogin !== owner || repo.name !== name)) return null;
    return rest.startsWith(`${ref.name}/`) ? { ref: ref.name, commit: ref.currentOid } : null;
  }

  // Where a file page is, or null on other pages.
  function placeOf(pathname) {
    const [, owner, name, view, ...rest] = decodeURIComponent(pathname).split("/");
    return view === "blob" || view === "blame" ? { owner, name, rest: rest.join("/") } : null;
  }

  async function openPlace(place) {
    let version = commitIn(document, place);
    if (!version) {
      // After moving between files, the page's data is about where you started.
      const response = await fetch(location.href, { headers: { Accept: "text/html" } });
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      version = commitIn(page, place);
    }
    return version && { ...place, ...version, path: place.rest.slice(version.ref.length + 1) };
  }

  const repos = new Map();
  const encodePath = (path) => path.split("/").map(encodeURIComponent).join("/");

  function openRepo({ owner, name, ref, commit }) {
    const key = `${owner}/${name}/${commit}/${ref}`;
    if (!repos.has(key)) {
      const base = `/${owner}/${name}`;
      const index = makeIndex(({ path, line }) => [{
        href: `${base}/blob/${encodePath(ref)}/${encodePath(path)}#L${line}`,
        label: `${path}:${line}`,
      }]);
      const raw = [`${base}/raw/${commit}/`];
      if (location.hostname === "github.com") {
        raw.unshift(`https://raw.githubusercontent.com${base}/${commit}/`);
      }
      const readPaths = () => fetch(`${base}/tree-list/${commit}`, {
        headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" },
        cache: "force-cache",
      })
        .then((response) => (response.ok ? response.json() : { paths: [] }))
        .then((tree) => tree.paths.filter((path) => path.endsWith(".blood")), () => []);
      let paths;
      repos.set(key, {
        index,
        raw,
        paths: () => (paths ??= readPaths()),
        texts: new Map(),
        read: new Map(),
        stopped: false,
      });
    }
    return repos.get(key);
  }

  // A file's text, or undefined if it can't be read.
  function readText(repo, path) {
    if (!repo.texts.has(path)) {
      repo.texts.set(path, (async () => {
        while (repo.raw.length > 0 && !repo.stopped) {
          const base = repo.raw[0];
          const response = await fetch(base + encodePath(path), { cache: "force-cache" }).catch(() => null);
          if (response?.ok) return response.text();
          if (response?.status === 429) repo.stopped = true;
          // The first address doesn't work for private repositories.
          else if (repo.raw[0] === base) repo.raw.shift();
        }
      })());
    }
    return repo.texts.get(path);
  }

  function readFile(repo, path) {
    if (!repo.read.has(path)) {
      repo.read.set(path, readText(repo, path).then((text) => {
        if (text !== undefined) addDefinitions(repo.index, outline(text), path);
      }));
    }
    return repo.read.get(path);
  }

  // Explains the names in part of a file, from the file it's in and Blood's library. The rest of the
  // repository isn't read: a page of search results can come from many of them.
  async function explainPart(source, { pathname, line }, show) {
    const place = placeOf(pathname);
    // Search results link to a commit.
    const [, commit, path] = place?.rest.match(/^([0-9a-f]{40,})\/(.+)$/) ?? [];
    if (!commit) return;
    const repo = openRepo({ ...place, ref: commit, commit });
    const file = (await readText(repo, path))?.replaceAll("\r\n", "\n");
    if (file === undefined) return;
    await readFile(repo, path);
    const start = file.split("\n", line - 1).reduce((at, text) => at + text.length + 1, 0);
    const end = start + source.length;
    // The file's last line may not end with a line break.
    if (`${file}\n`.slice(start, end) !== source) return;
    const words = readUses(file).filter((word) => word.start >= start && word.end <= end);
    const contents = await loadLibrary(words.map(({ path }) => path));
    const { names } = explain(words, [repo.index, library], path, contents);
    show(names.map((name) => ({ ...name, start: name.start - start, end: name.end - start })));
  }

  // Reads the files likeliest to define `missing`, until `enough` says there's no need for more.
  async function searchRepo(repo, here, missing, enough) {
    const spaces = new Set([...missing].map((path) => path.split(".")[0].toLowerCase()));
    const rank = (path) => {
      if (folder(path) === folder(here)) return 0;
      return path.toLowerCase().split(/[/.]/).some((part) => spaces.has(part)) ? 1 : 2;
    };
    const paths = (await repo.paths())
      .filter((path) => path !== here)
      .map((path) => ({ path, rank: rank(path) }))
      .sort((a, b) => a.rank - b.rank)
      .slice(0, MOST_FILES);
    let next = 0;
    let done = false;
    const work = async () => {
      while (!done && !repo.stopped && next < paths.length) {
        await readFile(repo, paths[next++].path);
        if (next % (AT_ONCE * 2) === 0) done ||= enough();
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, work));
  }

  // Explains the names in `source`, calling `show` with what's known so far each time that grows.
  // `place` is the address of the file and the line that `source` starts at, if it's from a file, and
  // `whole` is whether it's all of the page's file.
  return async function explainNames(source, { place: from, whole }, show) {
    const words = readUses(source);
    if (words.length === 0) return;
    const place = whole ? placeOf(from.pathname) : null;
    const own = makeIndex(place && (({ line }) => [{
      href: `#L${line}`,
      label: `Line ${line} of this file`,
    }]));
    // Until the branch's name is known, the end of the address is close enough.
    let here = place?.rest ?? "";
    addDefinitions(own, outline(source), here);
    const contents = await loadLibrary(words.map(({ path }) => path));
    let { names, missing } = explain(words, [own, library], here, contents);
    show(names);
    if (from && !whole) return explainPart(source, from, show);
    if (!place || missing.size === 0) return;

    const opened = await openPlace(place);
    if (!opened) return;
    const repo = openRepo(opened);
    for (const definitions of own.names.values()) {
      for (const definition of definitions) definition.path = opened.path;
    }
    here = opened.path;
    const indexes = [own, repo.index, library];
    await searchRepo(repo, here, missing, () => {
      const before = names.length;
      ({ names, missing } = explain(words, indexes, here, contents));
      if (names.length > before) show(names);
      return missing.size === 0;
    });
    ({ names } = explain(words, indexes, here, contents));
    show(names);
  };
}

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

  // Returns the definitions in `text`, one to a line.
  const outline = (text) =>
    withText(text, (at, size) => {
      let room = size * 2 + 4096;
      for (;;) {
        const [length, found] = withBuffer(room, (out) => {
          const length = wasm.outline(at, size, out, room) >>> 0;
          return [length, length <= room && decoder.decode(new Uint8Array(wasm.memory.buffer, out, length))];
        });
        if (length <= room) return found;
        room = length;
      }
    });

  // Returns start, end, path and namespace for each word worth looking up, flattened.
  const uses = (text) =>
    withText(text, (at, size) =>
      withBuffer(size * 20, (out) => {
        const count = wasm.uses(at, size, out, size * 5) >>> 0;
        return new Uint32Array(wasm.memory.buffer, out, count * 5).slice();
      }),
    );

  // Draws one frame and passes it on as an ImageData, valid only during the call.
  const render = (width, height, use, draw) =>
    withBuffer(width * height * 4, (out) => {
      draw(out, width * height);
      const pixels = new Uint8ClampedArray(wasm.memory.buffer, out, width * height * 4);
      use(new ImageData(pixels, width, height));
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
  // The words that have a tip: one list for the file and one for each block, in reading order.
  let groups = [];
  let targets = [];
  // The names that can be explained in each text on the page, once `explore` has looked them up.
  let named = new Map();

  function applyTheme() {
    for (const name of [...CSS.highlights.keys()]) {
      if (/^bloodhound-(github|blood)-/.test(name)) CSS.highlights.delete(name);
    }
    colors.forEach((ranges, i) => CSS.highlights.set(`bloodhound-${theme}-${i}`, ranges));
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

  const explainNames = bloodhoundNames({ asset, outline, uses });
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

// Runs mist.wasm. Each canvas has one pixel to a cell, and the browser smooths it out to full size.
const mistReady = (async () => {
  const { instance } = await WebAssembly.instantiateStreaming(fetch(chrome.runtime.getURL("mist.wasm")));
  const wasm = instance.exports;
  wasm.__wasm_call_ctors?.();
  const LAYERS = 4;
  const hand = wasm.blood_alloc(32, 16) >>> 0;

  // Returns a function that draws the next frame. `size` is the CSS pixels in one cell.
  return function makeMist(canvas, size) {
    const context = canvas.getContext("2d");
    let cells = 0;
    let out = 0;
    let count = 0;
    let clock = 0;
    let frame = 0;
    let last = null;
    return (seconds, pointer) => {
      const width = Math.max(Math.ceil(canvas.clientWidth / size), 3);
      const height = Math.max(Math.ceil(canvas.clientHeight / size), 3);
      if (width !== canvas.width || height !== canvas.height || !count) {
        if (count) {
          wasm.blood_free(cells, count * LAYERS * 4);
          wasm.blood_free(out, count * 4);
        }
        Object.assign(canvas, { width, height });
        count = width * height;
        cells = wasm.blood_alloc(count * LAYERS * 4, 16) >>> 0;
        out = wasm.blood_alloc(count * 4, 16) >>> 0;
        new Float32Array(wasm.memory.buffer, cells, count * LAYERS).fill(0);
        frame = 0;
      }
      const from = pointer && last ? last : pointer;
      new Float32Array(wasm.memory.buffer, hand, 7).set([
        (from?.x ?? 0) / size, (from?.y ?? 0) / size, (pointer?.x ?? 0) / size, (pointer?.y ?? 0) / size,
        pointer && last ? 90 / size : 0, seconds, clock,
      ]);
      new Uint32Array(wasm.memory.buffer, hand + 28, 1)[0] = frame++;
      last = pointer;
      clock += seconds;
      wasm.drift(hand, width, cells, count * LAYERS, out, count);
      const pixels = new Uint8ClampedArray(wasm.memory.buffer, out, count * 4);
      context.putImageData(new ImageData(pixels, width, height), 0, 0);
    };
  };
})();

(async () => {
  const drift = (await mistReady)(document.querySelector(".mist"), 14);
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let pointer = null;
  let stirredAt = -1e4;
  let drawnAt = 0;
  document.addEventListener("pointermove", (event) => {
    pointer = event.clientX < 0 ? null : { x: event.clientX, y: event.clientY };
    stirredAt = performance.now();
  }, { passive: true });
  drift(0.03, null);
  function tick(now) {
    if (still.matches) return;
    requestAnimationFrame(tick);
    // Slow swirls look the same at 15 frames a second as at 60, so only a stir gets more.
    const pause = now - stirredAt < 2500 ? 30 : 64;
    if (now - drawnAt < pause) return;
    const seconds = Math.min((now - drawnAt) / 1000, 0.07);
    drawnAt = now;
    drift(seconds, now - stirredAt < 200 ? pointer : null);
  }
  requestAnimationFrame(tick);
  still.addEventListener("change", () => requestAnimationFrame(tick));
  addEventListener("resize", () => still.matches && drift(0.03, null));
})();

// The parts of the page around the extension: the dog, the split, the tour and the workshop.
const calm = matchMedia("(prefers-reduced-motion: reduce)");
const $ = (selector, within = document) => within.querySelector(selector);
const $$ = (selector, within = document) => [...within.querySelectorAll(selector)];
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const smooth = (t) => t * t * (3 - 2 * t);
const clamp = (x, low, high) => Math.min(Math.max(x, low), high);

// Where some text is in the window. `after` skips to the first match past that text.
function boxOf(element, text, after = "") {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const range = new Range();
  while (walker.nextNode()) {
    const { data } = walker.currentNode;
    const from = data.indexOf(text, after ? data.indexOf(after) : 0);
    if (from < 0) continue;
    range.setStart(walker.currentNode, from);
    range.setEnd(walker.currentNode, from + text.length);
    return range.getBoundingClientRect();
  }
  return null;
}

/* The dog watches the pointer. */

const runner = $(".runner");
$(".head", runner).append(...$(".dog").cloneNode(true).childNodes);
$(".grip", runner).append(...$(".paws").cloneNode(true).childNodes);
const pupils = $$(".pupil");
let facing = 1;
function look(x, y) {
  for (const pupil of pupils) {
    const box = pupil.parentElement.getBoundingClientRect();
    const dx = x - box.left - box.width / 2;
    const dy = y - box.top - box.height / 2;
    const far = Math.hypot(dx, dy) || 1;
    const reach = Math.min(far / 60, 1);
    pupil.style.transform = `translate(${(dx / far) * 5.5 * reach * (runner.contains(pupil) ? facing : 1)}px, ${(dy / far) * 4 * reach}px)`;
  }
}

/* Once that dog has scrolled away, it runs back in along the bottom of the window. It keeps up with
   the scrolling, lies down when the page is still so it doesn't cover much, and ends up lying on
   the last heading. Its drawing is 420 wide and stands on y = 325. */

(function run() {
  const heading = $("footer h2");
  const trunk = $(".trunk", runner);
  const head = $(".head", runner);
  const grip = $(".grip", runner);
  // Far hind, far front, near hind, near front.
  const limbs = $$(".limb", runner).map((limb, i) => ({
    limb,
    shin: $(".shin", limb),
    hip: [116, 262, 98, 246][i],
    beat: [0.7, 3.9, 0, 3.2][i],
  }));
  const mix = (a, b, t) => a + (b - a) * t;
  let place;
  let x = -200;
  let last = 0;
  let scrolled = scrollY;
  let effort = 0;
  let stride = 0;
  let still = 0;
  let leap = 0;
  let lying = 0;
  let leaping = false;
  let awake = false;

  function measure() {
    const box = heading.getBoundingClientRect();
    const size = parseFloat(getComputedStyle(heading).fontSize);
    const seat = { x: box.left + scrollX + box.width / 2, y: box.top + scrollY + size * 0.1 };
    const bottom = document.documentElement.scrollHeight - innerHeight;
    place = {
      seat,
      gone: $(".desk").getBoundingClientRect().top + scrollY + 24,
      land: Math.min(seat.y - innerHeight * 0.75, bottom - 40),
      small: innerWidth < 700 ? 0.4 : 0.55,
      large: Math.min(0.93, innerWidth / 560),
    };
    wake();
  }

  function pose() {
    const { seat, small, large } = place;
    const lie = smooth(lying);
    const seated = leap === 1;
    const t = smooth(leap);
    const size = mix(small, large, t);
    const floor = innerHeight - lie * 14 * small + (seated ? 0 : scrollY);
    const left = mix(x, seat.x, t);
    const top = mix(floor, seat.y, t) - Math.sin(Math.PI * leap) * 110 - (seated ? 0 : scrollY);
    runner.classList.toggle("seated", seated);
    runner.classList.toggle("running", effort > 0.05 || (leap > 0 && !seated));
    runner.style.visibility = x < -190 && !leap ? "hidden" : "visible";
    runner.style.transform = `translate(${left}px, ${top}px) scale(${size * facing}, ${size}) translate(-217px, -325px)`;

    const go = seated ? 0 : Math.max(effort, Math.sin(Math.PI * leap));
    const bob = -9 * go * Math.abs(Math.sin(stride));
    trunk.setAttribute("transform", `translate(0 ${bob + lie * 48}) rotate(${go * 4 * Math.sin(stride + 0.8)} 190 210)`);
    head.setAttribute("transform", `translate(190 ${lie * 95 + go * 4 * Math.sin(stride + 2)}) scale(0.85)`);
    // The paws come out from under the chin once it's nearly down.
    const reach = clamp((lie - 0.8) / 0.2, 0, 1);
    grip.setAttribute("transform", `translate(190 ${mix(290, 304, reach)}) scale(0.85 ${0.85 * reach})`);
    grip.style.visibility = reach ? "" : "hidden";
    runner.style.setProperty("--flap", `${go * (16 + 14 * Math.sin(stride * 2))}deg`);
    for (const { limb, shin, hip, beat } of limbs) {
      const swing = go * 44 * Math.sin(stride + beat);
      const bend = go * (32 + 34 * Math.cos(stride + beat));
      limb.setAttribute("transform", `translate(${hip} 234) rotate(${mix(swing, -70, lie)})`);
      shin.setAttribute("transform", `translate(0 45) rotate(${mix(bend, -20, lie)})`);
    }
  }

  function step(now) {
    const dt = clamp((now - last) / 1000, 0.001, 0.05);
    last = now;
    const moved = scrollY - scrolled;
    scrolled = scrollY;
    const { gone, land } = place;
    const out = scrollY <= gone;
    leaping = !out && scrollY > land - (leaping ? 90 : 0);

    const along = clamp((scrollY - gone) / Math.max(land - gone, 1), 0, 1);
    const goal = out ? -200 : innerWidth * mix(0.14, 0.5, along);
    const before = x;
    x += clamp((goal - x) * (1 - Math.exp(-dt * 5)), -1100 * dt, 1100 * dt);
    if (Math.abs(goal - x) < 0.5) x = goal;

    const pace = Math.abs(x - before) / dt / 260 + Math.abs(moved) / dt / 700;
    effort += (Math.min(pace, 1) - effort) * (1 - Math.exp(-dt * (pace > effort ? 14 : 5)));
    if (effort < 0.01) effort = 0;
    stride += dt * mix(9, 19, effort);
    still = effort > 0.12 ? 0 : still + dt;
    const ahead = Math.abs(goal - before) > 6 ? Math.sign(goal - before) : 0;
    const want = leaping ? 1 : ahead || Math.sign(facing) || 1;
    facing = clamp(facing + Math.sign(want - facing) * dt * 14, -1, 1);
    if (Math.abs(want - facing) < dt * 14) facing = want;

    const landed = leap === 1;
    leap = clamp(leap + (leaping ? dt : -dt) / 0.7, 0, 1);
    if (leap === 1 && !landed) {
      heading.animate([{ transform: "scale(1.02, 0.9)" }, { transform: "scale(0.995, 1.03)" }, { transform: "none" }], { duration: 380, easing: "ease-out" });
    }
    const down = leaping ? leap === 1 : leap === 0 && still > 0.25;
    lying = clamp(lying + (down ? dt / 0.32 : -dt / 0.14), 0, 1);

    pose();
    const resting = x === goal && !effort && facing === want && leap === (leaping ? 1 : 0) && down && lying === 1;
    awake = !resting;
    if (awake) requestAnimationFrame(step);
  }

  function wake() {
    if (calm.matches) {
      // No running: it's on the heading from the start.
      leap = lying = facing = 1;
      effort = 0;
      pose();
    } else if (!awake) {
      awake = true;
      last = performance.now();
      requestAnimationFrame(step);
    }
  }

  measure();
  document.fonts.ready.then(measure);
  new ResizeObserver(measure).observe(document.body);
  addEventListener("resize", measure);
  addEventListener("scroll", wake, { passive: true });
  calm.addEventListener("change", wake);
})();

/* The name is wet. Letters sag toward the pointer, catch its light, and drip when it touches them. */

const letters = $$(".letter");
const title = $(".hero h1");
function touchName(event) {
  for (const letter of letters) {
    const box = letter.getBoundingClientRect();
    const near = 1 - Math.abs(event.clientX - box.left - box.width / 2) / (box.width * 1.9);
    letter.style.setProperty("--pull", calm.matches ? 0 : smooth(clamp(near, 0, 1)));
    letter.style.setProperty("--x", `${event.clientX - box.left}px`);
    letter.style.setProperty("--y", `${event.clientY - box.top}px`);
  }
}
title.addEventListener("pointermove", touchName, { passive: true });
title.addEventListener("pointerleave", () => {
  for (const letter of letters) for (const name of ["--pull", "--x", "--y"]) letter.style.removeProperty(name);
});
for (const letter of letters) {
  letter.addEventListener("pointerenter", () => letter.classList.add("dripping"));
  letter.addEventListener("animationend", (event) => {
    if (event.animationName === "fall") letter.classList.remove("dripping");
  });
}

/* The buttons lean toward the pointer. Clicking one splatters blood, and the other gets a paw print. */

function spatter(x, y, paw) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("spatter");
  svg.setAttribute("aria-hidden", "true");
  svg.style.left = `${x}px`;
  svg.style.top = `${y}px`;
  svg.setAttribute("width", 1);
  svg.setAttribute("height", 1);
  document.body.append(svg);
  const add = (name, attributes) => {
    const shape = document.createElementNS(svg.namespaceURI, name);
    for (const [key, value] of Object.entries(attributes)) shape.setAttribute(key, value);
    svg.append(shape);
    return shape;
  };
  if (paw) {
    const turn = `rotate(${Math.random() * 50 - 25}deg)`;
    add("use", { href: "#paw" }).animate(
      [
        { transform: `${turn} scale(7)`, opacity: 0 },
        { transform: `${turn} scale(2.6)`, opacity: 1, offset: 0.14 },
        { transform: `${turn} scale(3)`, opacity: 1, offset: 0.24 },
        { transform: `${turn} scale(3)`, opacity: 1, offset: 0.7 },
        { transform: `${turn} scale(3)`, opacity: 0 },
      ],
      { duration: 1100, fill: "both" },
    );
  }
  for (let i = 0; i < (paw ? 9 : 22); i++) {
    const angle = Math.random() * Math.PI * 2;
    const speed = 90 + Math.random() * 330;
    const size = 1.5 + Math.random() ** 2 * 7;
    const frames = [];
    for (let step = 0; step <= 8; step++) {
      const t = (step / 8) * 0.8;
      const across = Math.cos(angle) * speed;
      const down = Math.sin(angle) * speed - 170 + 1300 * t;
      const long = 1 + Math.min(Math.hypot(across, down) / 900, 0.9);
      frames.push({
        transform: `translate(${across * t}px, ${(Math.sin(angle) * speed - 170) * t + 650 * t * t}px) rotate(${Math.atan2(down, across)}rad) scale(${long}, ${1 / long})`,
        opacity: step === 8 ? 0 : 1,
      });
    }
    add("circle", { r: size }).animate(frames, { duration: 650 + Math.random() * 350, fill: "both" });
  }
  setTimeout(() => svg.remove(), 1150);
}

const install = $(".install");
for (const button of $$("[data-install]")) {
  button.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    install.showModal();
  });
}
// The sheet covers the whole dialog, so a click on the dialog itself is outside it.
install.addEventListener("click", (event) => event.target === install && install.close());

for (const button of $$(".button")) {
  button.addEventListener("pointermove", (event) => {
    const box = button.getBoundingClientRect();
    const x = event.clientX - box.left;
    const y = event.clientY - box.top;
    button.style.setProperty("--x", `${x}px`);
    button.style.setProperty("--y", `${y}px`);
    if (calm.matches || event.pointerType !== "mouse") return;
    button.style.setProperty("--lean-x", `${(x - box.width / 2) * 0.09}px`);
    button.style.setProperty("--lean-y", `${(y - box.height / 2) * 0.22}px`);
  });
  button.addEventListener("pointerleave", () => {
    button.style.removeProperty("--lean-x");
    button.style.removeProperty("--lean-y");
  });
  const hit = (event) => {
    if (calm.matches) return;
    const box = button.getBoundingClientRect();
    // A click from the keyboard has no position.
    const [x, y] = event.pointerType ? [event.clientX, event.clientY] : [box.left + box.width / 2, box.top + box.height / 2];
    spatter(x, y, button.classList.contains("quiet"));
  };
  // A mouse press shows it right away, before the link opens. A touch might be the start of a scroll.
  button.addEventListener("pointerdown", (event) => event.pointerType === "mouse" && event.button === 0 && hit(event));
  button.addEventListener("click", (event) => event.pointerType !== "mouse" && hit(event));
  // Firefox and Safari would drag the link instead.
  button.addEventListener("dragstart", (event) => event.preventDefault());
}

/* The split between GitHub alone and GitHub with Bloodhound */

const split = $(".split");
const handle = $(".handle");
let at = 100;
function setSplit(percent) {
  at = clamp(percent, 0, 100);
  split.style.setProperty("--at", `${at}%`);
  handle.setAttribute("aria-valuenow", Math.round(at));
  split.classList.toggle("tight-left", at < 14);
  split.classList.toggle("tight-right", at > 82);
}
const splitAt = (x) => {
  const box = split.getBoundingClientRect();
  setSplit(((x - box.left) / box.width) * 100);
};
async function slide(to, ms) {
  if (calm.matches) return setSplit(to);
  const from = at;
  const began = performance.now();
  for (let t = 0; t < 1;) {
    t = Math.min((await new Promise(requestAnimationFrame) - began) / ms, 1);
    if (handle.dataset.held) return;
    setSplit(from + (to - from) * smooth(Math.max(t, 0)));
  }
}
handle.addEventListener("pointerdown", (event) => {
  handle.setPointerCapture(event.pointerId);
  handle.dataset.held = "true";
});
handle.addEventListener("pointermove", (event) => {
  if (handle.hasPointerCapture(event.pointerId)) splitAt(event.clientX);
});
handle.addEventListener("keydown", (event) => {
  const step = { ArrowLeft: -4, ArrowDown: -4, ArrowRight: 4, ArrowUp: 4, Home: -100, End: 100 }[event.key];
  if (!step) return;
  event.preventDefault();
  handle.dataset.held = "true";
  setSplit(at + step);
});

/* Until you take over, a ghost pointer shows what happens when you point at things. */

const ghost = $(".ghost");
const pointAt = (x, y) =>
  document.dispatchEvent(new PointerEvent("pointermove", { clientX: x, clientY: y, pointerType: "mouse" }));
let taken = false;
let spot = null;

function takeOver(event) {
  if (!event.isTrusted) return;
  if (event.type === "pointermove") {
    // Scrolling under a still pointer isn't taking over.
    if (event.pointerType === "touch" || (!event.movementX && !event.movementY)) return;
    look(event.clientX, event.clientY);
  }
  if (taken) return;
  taken = true;
  ghost.classList.remove("on");
}
for (const type of ["pointermove", "pointerdown", "keydown"]) {
  addEventListener(type, takeOver, { passive: true, capture: true });
}

async function glide(target, ms) {
  const first = target();
  if (!first) return;
  const from = spot ?? { x: first.x + 160, y: first.y + 190 };
  const began = performance.now();
  for (let t = 0; t < 1 && !taken;) {
    t = clamp((await new Promise(requestAnimationFrame) - began) / ms, 0, 1);
    const to = target();
    const bend = Math.sin(t * Math.PI) * 26;
    spot = { x: from.x + (to.x - from.x) * smooth(t), y: from.y + (to.y - from.y) * smooth(t) - bend };
    ghost.style.translate = `${spot.x}px ${spot.y}px`;
    ghost.classList.add("on");
    pointAt(spot.x, spot.y);
    look(spot.x, spot.y);
  }
}
async function rest(ms) {
  const until = performance.now() + ms;
  while (!taken && performance.now() < until) {
    pointAt(spot.x, spot.y);
    await wait(100);
  }
}

const evidence = $(".with code");
const middle = (text, after) => () => {
  const box = boxOf(evidence, text, after);
  return { x: box.left + box.width / 2, y: box.top + box.height * 0.6 };
};
const restingPlace = () => (innerWidth < 700 ? 34 : 27);
async function tour() {
  await wait(500);
  await slide(restingPlace(), 1500);
  if (calm.matches) return;
  await wait(500);
  // The first is right of the split. The others need it moved out of the way.
  const stops = [
    [middle("fails"), 1300, 3000],
    [middle("service"), 1100, 3000, 1.5],
    [middle("Copy"), 900, 3400],
  ];
  for (const [target, travel, stay, aside] of stops) {
    if (aside !== undefined && !taken) await slide(aside, 900);
    if (taken) return;
    await glide(target, travel);
    if (!taken) await rest(stay);
    // Let the tooltip fall apart first. Crossing it would hold it open.
    if (!taken) pointAt(-1, -1);
    if (!taken) await wait(900);
  }
  if (taken) return;
  ghost.classList.remove("on");
  pointAt(-1, -1);
  slide(restingPlace(), 1200);
}
setSplit(100);
let touring = false;
new IntersectionObserver(([entry]) => {
  if (entry.isIntersecting && !touring) {
    touring = true;
    tour();
  } else if (!entry.isIntersecting && touring && !taken) {
    // Scrolled past, so there's nothing left to point at.
    taken = true;
    ghost.classList.remove("on");
    pointAt(-1, -1);
    setSplit(restingPlace());
  }
}, { threshold: 0.15 }).observe(split);

// The extension leaves touches alone, so pass taps on. Tapping anywhere else puts the light out.
document.addEventListener("click", (event) => {
  if (event.pointerType !== "touch") return;
  if (event.target.closest(".blood-code")) pointAt(event.clientX, event.clientY);
  else if (event.target.localName !== "bloodhound-overlay") pointAt(-1, -1);
});

/* The workshop: what each Blood file makes, drawn live beside its source */

(async () => {
  const { wasm, decoder, withBuffer, withText, readText } = await bloodhoundWasm();
  const floats = (values, use) =>
    withBuffer(values.length * 4, (place) => {
      new Float32Array(wasm.memory.buffer, place, values.length).set(values);
      return use(place);
    });
  const paintCanvas = (canvas, draw) => {
    const { width, height } = canvas;
    withBuffer(width * height * 4, (out) => {
      draw(out, width * height);
      const pixels = new Uint8ClampedArray(wasm.memory.buffer, out, width * height * 4);
      canvas.getContext("2d").putImageData(new ImageData(pixels, width, height), 0, 0);
    });
  };
  // Start, end, color and tip for each run of color, flattened.
  const paint = (text) => withText(text, (from, size) =>
    withBuffer(size * 16, (out) => {
      const count = wasm.paint(from, size, out, size * 4) >>> 0;
      return new Uint32Array(wasm.memory.buffer, out, count * 4).slice();
    }),
  );
  // Matches a canvas to its size on the page and returns its device pixels in one CSS pixel.
  const fit = (canvas) => {
    const scale = Math.min(devicePixelRatio, 2);
    const width = Math.round(canvas.clientWidth * scale);
    const height = Math.round(canvas.clientHeight * scale);
    if (canvas.width !== width || canvas.height !== height) Object.assign(canvas, { width, height });
    return scale;
  };
  const within = (element, stage) => {
    const box = element.getBoundingClientRect();
    const home = stage.getBoundingClientRect();
    return { x: box.left - home.left, y: box.top - home.top, w: box.width, h: box.height };
  };

  function colorStage(stage) {
    const code = $("code", stage);
    const text = code.textContent;
    const inks = stage.dataset.inks.split(" ");
    const patches = paint(text);
    const spans = [];
    let done = 0;
    code.textContent = "";
    for (let i = 0; i < patches.length; i += 4) {
      code.append(text.slice(done, patches[i]));
      const span = document.createElement("span");
      span.textContent = text.slice(patches[i], patches[i + 1]);
      span.style.setProperty("--ink", inks[patches[i + 2]]);
      code.append(span);
      spans.push(span);
      done = patches[i + 1];
    }
    code.append(text.slice(done));
    return (time) => {
      const turn = calm.matches ? 0.7 : (time % 6500) / 6500;
      const reached = turn > 0.94 ? 0 : (turn / 0.62) * spans.length;
      spans.forEach((span, i) => span.classList.toggle("on", i < reached));
    };
  }

  function lampStage(stage) {
    const canvas = $("canvas", stage);
    const words = $$("span", stage).map((element, i) => ({ element, shown: 0, seed: 40 + i * 137 }));
    let last = 0;
    return (time) => {
      const scale = fit(canvas);
      const { clientWidth: width, clientHeight: height } = stage;
      const angle = calm.matches ? 0.9 : time / 1500;
      const x = width * (0.5 + 0.34 * Math.sin(angle));
      const y = height * (0.5 + 0.3 * Math.sin(angle * 1.63 + 0.6));
      const passed = calm.matches ? 1e4 : Math.min(time - last, 60);
      last = time;
      const prints = [];
      for (const word of words) {
        const box = within(word.element, stage);
        const near = Math.hypot(box.x + box.w / 2 - x, box.y + box.h / 2 - y) < wasm.reach() * 0.85;
        word.shown += ((near ? 1 : 0) - word.shown) * (1 - Math.exp(-passed / (near ? 90 : 260)));
        word.element.classList.toggle("lit", word.shown > 0.35);
        if (word.shown > 0.02) prints.push(box.x, box.y, box.w, box.h, word.shown, word.seed);
      }
      floats([x, y, wasm.reach(), 1, 1, 1e5, time % 1e6, 1, scale], (lamp) =>
        floats(prints, (marks) =>
          paintCanvas(canvas, (out, size) => wasm.shine(lamp, marks, prints.length / 6, canvas.width, out, size)),
        ),
      );
    };
  }

  function liquidStage(stage) {
    const canvas = $("canvas", stage);
    const word = $("b", stage);
    const tip = $("p", stage);
    const which = paint(word.textContent)[3] - 1;
    tip.textContent = readText(512, (place, size) => wasm.tip_about(which, place, size)).replaceAll("`", "");
    const OPEN = 3600;
    const cycle = OPEN + wasm.drain_ms() + 500;
    return (time) => {
      const scale = fit(canvas);
      const turn = calm.matches ? 2000 : time % cycle;
      const age = Math.min(turn, OPEN);
      const closing = Math.max(turn - OPEN, 0);
      tip.classList.toggle("on", turn > 230 && closing === 0);
      const from = within(word, stage);
      const pool = within(tip, stage);
      const seed = 11 + Math.floor(time / cycle) * 7;
      const scene = [
        from.x, from.y, from.w, from.h, pool.x, pool.y, pool.w, pool.h,
        age, closing, turn, -999, -999, 0, scale, seed,
      ];
      if (closing > wasm.drain_ms()) canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
      else floats(scene, (place) => paintCanvas(canvas, (out, size) => wasm.pour(place, canvas.width, out, size)));
    };
  }

  function trailStage(stage) {
    const code = $("code", stage);
    const text = code.textContent;
    const outline = withText(text, (from, size) =>
      withBuffer(size * 4 + 4096, (out) => {
        const length = wasm.outline(from, size, out, size * 4 + 4096) >>> 0;
        return decoder.decode(new Uint8Array(wasm.memory.buffer, out, length));
      }),
    );
    const found = outline.split("\n").map((record) => record.split("\t")).find(([kind, , name]) => kind === "fn" && name.endsWith("examine"));
    const line = text.split("\n")[Number(found[3]) - 1];
    const svg = $("svg", stage);
    let paws = [];
    let width = 0;
    const lay = () => {
      width = stage.clientWidth;
      const home = stage.getBoundingClientRect();
      const use = boxOf(code, "examine(spot)", "in floor");
      const target = boxOf(code, "examine", line);
      const start = { x: use.right - home.left + 14, y: use.top + use.height / 2 - home.top };
      const end = { x: target.left - home.left + 34, y: target.bottom - home.top + 14 };
      const bend = { x: width * 1.42, y: (start.y + end.y) / 2 - 12 };
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", `M${start.x} ${start.y}Q${bend.x} ${bend.y} ${end.x} ${end.y}`);
      const length = path.getTotalLength();
      svg.innerHTML = "";
      paws = Array.from({ length: 13 }, (_, i) => {
        const along = ((i + 0.5) / 13) * length;
        const here = path.getPointAtLength(along);
        const next = path.getPointAtLength(along + 1);
        const angle = Math.atan2(next.y - here.y, next.x - here.x);
        const side = i % 2 ? 6 : -6;
        const paw = document.createElementNS("http://www.w3.org/2000/svg", "use");
        paw.setAttribute("href", "#paw");
        paw.setAttribute("transform",
          `translate(${here.x - Math.sin(angle) * side} ${here.y + Math.cos(angle) * side}) rotate(${(angle * 180) / Math.PI + 90}) scale(0.8)`);
        svg.append(paw);
        return paw;
      });
      for (const [name, box] of [["use", use], ["def", target]]) {
        const mark = $(`.mark-${name}`, stage);
        mark.style.cssText = `left:${box.left - home.left - 4}px;top:${box.top - home.top - 2}px;width:${box.width + 8}px;height:${box.height + 4}px`;
      }
    };
    return (time) => {
      if (stage.clientWidth !== width) lay();
      const turn = calm.matches ? 3500 : time % 5200;
      paws.forEach((paw, i) => paw.classList.toggle("on", turn > 500 + i * 170 && turn < 4700));
      $(".mark-def", stage).classList.toggle("on", turn > 2800 && turn < 4700);
    };
  }

  function pageStage(stage) {
    const pre = $("pre", stage);
    const html = document.documentElement.outerHTML;
    fetch(location.pathname).then((response) => response.text()).catch(() => html).then((html) => {
      pre.textContent = html.slice(0, 26000);
    });
    return (time) => {
      const most = Math.max(pre.scrollHeight - stage.clientHeight, 0);
      pre.style.translate = `0 ${calm.matches ? 0 : -((time * 0.045) % (most || 1))}px`;
    };
  }

  const makers = { color: colorStage, lamp: lampStage, liquid: liquidStage, trail: trailStage, page: pageStage };
  const tabs = $$('[role="tab"]');
  const draws = new Map();
  let current = null;
  let began = 0;

  function choose(tab, focus) {
    for (const other of tabs) {
      const on = other === tab;
      other.setAttribute("aria-selected", on);
      other.tabIndex = on ? 0 : -1;
      $(`#${other.getAttribute("aria-controls")}`).hidden = !on;
    }
    // On phones the tabs scroll sideways.
    const row = tab.parentElement;
    row.scrollLeft = tab.offsetLeft - row.offsetLeft - (row.clientWidth - tab.offsetWidth) / 2;
    if (focus) tab.focus();
    const stage = $(".stage", $(`#${tab.getAttribute("aria-controls")}`));
    if (!draws.has(stage)) draws.set(stage, makers[stage.dataset.stage](stage));
    current = draws.get(stage);
    began = performance.now();
    current(0);
  }
  for (const [i, tab] of tabs.entries()) {
    tab.addEventListener("click", () => choose(tab));
    tab.addEventListener("keydown", (event) => {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
      if (!step) return;
      event.preventDefault();
      choose(tabs[(i + step + tabs.length) % tabs.length], true);
    });
  }

  let visible = false;
  let drawn = 0;
  function tick(now) {
    if (!visible) return;
    if (!calm.matches) requestAnimationFrame(tick);
    if (now - drawn < 24) return;
    drawn = now;
    current?.(Math.max(now - began, 0));
  }
  await document.fonts.ready;
  choose(tabs.find((tab) => tab.getAttribute("aria-selected") === "true"));
  new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting === visible) return;
    visible = entry.isIntersecting;
    if (visible) requestAnimationFrame(tick);
  }).observe($(".workshop"));
  addEventListener("resize", () => current?.(performance.now() - began));
})();

})();
