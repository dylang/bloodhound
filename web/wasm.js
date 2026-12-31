// Loads a Blood program and returns a function that runs it. The program only has a standard input
// and output: it reads one request and writes one answer, which is what the function takes and returns.
async function bloodProgram(file) {
  const module = await WebAssembly.compileStreaming(fetch(chrome.runtime.getURL(file)));
  let program = null;
  let request = null;
  let answer = [];

  // Calls `move` with each piece of memory in a list of them, and stores the total that it moved.
  function eachPiece(list, count, total, move) {
    const { buffer } = program.memory;
    const view = new DataView(buffer);
    let moved = 0;
    for (let i = 0; i < count; i++) {
      const at = view.getUint32(list + i * 8, true);
      moved += move(new Uint8Array(buffer, at, view.getUint32(list + i * 8 + 4, true)));
    }
    view.setUint32(total, moved, true);
    return 0;
  }

  const wasi_snapshot_preview1 = {
    fd_read: (from, list, count, total) =>
      eachPiece(list, count, total, (piece) => {
        const next = request.subarray(0, piece.length);
        piece.set(next);
        request = request.subarray(next.length);
        return next.length;
      }),
    fd_write: (to, list, count, total) =>
      eachPiece(list, count, total, (piece) => {
        // 1 is the output. The program only writes anywhere else to say what went wrong.
        if (to === 1) answer.push(piece.slice());
        else console.debug("Bloodhound:", new TextDecoder().decode(piece));
        return piece.length;
      }),
    proc_exit(code) {
      throw new Error(`Bloodhound: ${file} stopped with code ${code}`);
    },
  };

  return (bytes) => {
    // Starting the same copy again is faster than making another for every frame.
    program ??= new WebAssembly.Instance(module, { wasi_snapshot_preview1 }).exports;
    request = bytes;
    answer = [];
    try {
      program._start();
    } catch (error) {
      program = null;
      throw error;
    }
    return answer.length === 1 ? answer[0] : joinBytes(answer);
  };
}

function joinBytes(parts) {
  const joined = new Uint8Array(parts.reduce((size, part) => size + part.byteLength, 0));
  let at = 0;
  for (const part of parts) {
    joined.set(new Uint8Array(part.buffer, part.byteOffset, part.byteLength), at);
    at += part.byteLength;
  }
  return joined;
}

// The questions that bloodhound.wasm answers. `browser/main.blood` is the other end.
async function bloodhoundWasm() {
  const run = await bloodProgram("bloodhound.wasm");
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const ask = (name, ...body) => run(joinBytes([encoder.encode(`${name}\n`), ...body]));
  const askText = (name, text = "") => decoder.decode(ask(name, encoder.encode(text)));
  const askNumbers = (name, text) => new Uint32Array(ask(name, encoder.encode(text)).buffer);
  // Returns one frame as RGBA pixels.
  const draw = (name, width, height, ...scene) =>
    new Uint8ClampedArray(
      ask(name, new Uint32Array([width, height]), ...scene.map((part) => new Float32Array(part))).buffer,
    );

  const [site, paints, ...setup] = askText("setup", location.hostname).split("\n");
  // What a site doesn't have gets a selector that never matches.
  const [root, source, line, block, panel, colored, result, resultLine, resultLink] = setup
    .slice(0, 9)
    .map((selector) => selector || ":not(*)");
  const [halo, splash, margin, fall, drain, reach, afterglow] = setup.slice(9).map(Number);

  return {
    site,
    // Whether the site colors Blood itself.
    paints: paints !== "",
    selectors: { root, source, line, block, panel, colored, result, resultLine, resultLink },
    sizes: { halo, splash, margin, fall, drain, reach, afterglow },
    isBloodFile: (path) => askText("is_blood_file", path) !== "",
    isBuiltIn: (domain) => askText("is_built_in", domain) !== "",
    // The domain that the options page offers to add.
    offered: () => askText("offered"),
    readDomain: (typed) => askText("domain", typed),
    // Start, end, color and tip for each patch, flattened.
    paint: (text) => askNumbers("paint", text),
    // The definitions in `text`, one to a line.
    outline: (text) => askText("outline", text),
    // What can be explained in a package's manifest, one to a line.
    clues: (text) => askText("clues", text),
    // Start, end, path and namespace for each word worth looking up, flattened.
    uses: (text) => askNumbers("uses", text),
    // A tip's explanation, and the address of its docs.
    tip: (which) => decoder.decode(ask("tip", new Uint32Array([which]))).split("\n"),
    pour: (scene, width, height) => draw("pour", width, height, scene),
    // `prints` holds six numbers for each word.
    shine: (lamp, prints, width, height) => draw("shine", width, height, lamp, prints),
    focus: (spot, width, height) => draw("focus", width, height, spot),
  };
}
