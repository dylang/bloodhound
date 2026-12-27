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
