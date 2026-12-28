// The parts of the page around the extension: the dog, the split and the tour.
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

/* The buttons lean toward the pointer. Clicking a red one splatters blood, and the other gets a paw print. */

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

for (const button of $$("[data-install]")) {
  button.addEventListener("click", (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
    event.preventDefault();
    $(`#install-${button.dataset.install}`).showModal();
  });
}
// The sheet covers the whole dialog, so a click on the dialog itself is outside it.
for (const install of $$(".install")) install.addEventListener("click", (event) => event.target === install && install.close());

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
