// Runs mist.wasm. Each canvas has one pixel to a cell, and the browser smooths it out to full size.
const mistReady = (async () => {
  const run = await bloodProgram("mist.wasm");
  const LAYERS = 4;

  // Returns a function that draws the next frame. `size` is the CSS pixels in one cell.
  return function makeMist(canvas, size) {
    const context = canvas.getContext("2d");
    // Four numbers for each cell, as the last frame left them.
    let cells = new Uint8Array();
    let clock = 0;
    let frame = 0;
    let last = null;
    return (seconds, pointer) => {
      const width = Math.max(Math.ceil(canvas.clientWidth / size), 3);
      const height = Math.max(Math.ceil(canvas.clientHeight / size), 3);
      if (width !== canvas.width || height !== canvas.height || !cells.length) {
        Object.assign(canvas, { width, height });
        cells = new Uint8Array();
        frame = 0;
      }
      const from = pointer && last ? last : pointer;
      const hand = new Float32Array([
        (from?.x ?? 0) / size, (from?.y ?? 0) / size, (pointer?.x ?? 0) / size, (pointer?.y ?? 0) / size,
        pointer && last ? 90 / size : 0, seconds, clock,
      ]);
      const answer = run(joinBytes([new Uint32Array([width, height]), hand, new Uint32Array([frame++]), cells]));
      last = pointer;
      clock += seconds;
      const count = width * height;
      cells = answer.subarray(0, count * LAYERS * 4);
      const pixels = new Uint8ClampedArray(answer.buffer, cells.length, count * 4);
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
