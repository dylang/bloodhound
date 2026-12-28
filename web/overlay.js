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
    const at = signature.search(new RegExp(`(?<![\\w])${name.replace(/\W/g, "\\$&")}(?![\\w.])`));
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
