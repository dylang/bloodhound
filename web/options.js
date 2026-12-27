(async () => {
  const find = (id) => document.getElementById(id);
  const store = chrome.storage.local;
  const { wasm, withText, readText } = await bloodhoundWasm();
  const manifest = chrome.runtime.getManifest();

  // What is a domain, and which ones are built in, is decided in Blood.
  const readDomain = (typed) =>
    withText(typed, (at, size) => readText(size, (out, room) => wasm.domain(at, size, out, room)));
  const isBuiltIn = (domain) => withText(domain, (at, size) => wasm.is_built_in(at, size) === 1);
  const originsOf = (domain) => ({ origins: [`https://${domain}/*`] });
  const readDomains = async () => (await store.get("domains")).domains ?? [];
  const say = (text) => (find("message").textContent = text);

  async function showTheme() {
    find("theme").checked = (await store.get("theme")).theme !== "github";
  }

  function makeRow(domain, action) {
    const row = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = domain;
    row.append(name, action);
    return row;
  }

  function makeButton(label, domain, press) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.setAttribute("aria-label", `${label} ${domain}`);
    button.addEventListener("click", press);
    return button;
  }

  async function showDomains() {
    const rows = manifest.content_scripts[0].matches.map((pattern) => {
      const note = document.createElement("span");
      note.className = "note";
      note.textContent = "Built in";
      return makeRow(pattern.slice("https://".length, -"/*".length), note);
    });
    for (const domain of await readDomains()) {
      const row = makeRow(domain, makeButton("Remove", domain, () => remove(domain)));
      // Permission can also be taken away in the browser's own settings.
      if (!(await chrome.permissions.contains(originsOf(domain)))) {
        row.lastChild.before(makeButton("Allow", domain, () => add(domain)));
      }
      rows.push(row);
    }
    find("domains").replaceChildren(...rows);
  }

  // Browsers only show their question straight after a click, so ask before anything else.
  async function add(domain) {
    if (!(await chrome.permissions.request(originsOf(domain)))) {
      say(`Bloodhound needs permission to run on ${domain}.`);
      return false;
    }
    const domains = await readDomains();
    if (!domains.includes(domain)) await store.set({ domains: [...domains, domain].sort() });
    say(`Added ${domain}. Refresh any pages you already have open there.`);
    await showDomains();
    return true;
  }

  async function remove(domain) {
    await store.set({ domains: (await readDomains()).filter((other) => other !== domain) });
    await chrome.permissions.remove(originsOf(domain));
    say(`Removed ${domain}. Pages already open there change when you refresh them.`);
    await showDomains();
    find("domain").focus();
  }

  find("add").addEventListener("submit", async (event) => {
    event.preventDefault();
    const domain = readDomain(find("domain").value);
    if (!domain) say("Type a domain, like github.example.com.");
    else if (isBuiltIn(domain)) say(`Bloodhound already runs on ${domain}.`);
    else if (await add(domain)) find("domain").value = "";
  });

  find("theme").addEventListener("change", async ({ target }) => {
    const saved = Object.keys(await store.get(null));
    await store.set({ theme: target.checked ? "blood" : "github" });
    await store.remove(saved.filter((key) => key.startsWith("theme:")));
  });

  chrome.storage.onChanged.addListener((changes) => {
    if (changes.theme) showTheme();
    if (changes.domains) showDomains();
  });
  chrome.permissions.onAdded.addListener(showDomains);
  chrome.permissions.onRemoved.addListener(showDomains);
  find("version").textContent = `Version ${manifest.version}`;
  await Promise.all([showTheme(), showDomains()]);
})();
