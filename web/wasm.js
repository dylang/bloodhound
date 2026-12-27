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
