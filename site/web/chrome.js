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
