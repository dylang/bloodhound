// Runs Bloodhound on the domains added in the options. Browsers forget these when the extension
// updates, so they are registered again then.
const ID = "added-domains";

async function register() {
  const { domains = [] } = await chrome.storage.local.get("domains");
  const matches = [];
  for (const domain of domains) {
    const pattern = `https://${domain}/*`;
    if (await chrome.permissions.contains({ origins: [pattern] })) matches.push(pattern);
  }
  const old = await chrome.scripting.getRegisteredContentScripts({ ids: [ID] });
  if (old.length > 0) await chrome.scripting.unregisterContentScripts({ ids: [ID] });
  if (matches.length === 0) return;
  // Firefox lists the files by their full addresses, but only registers relative ones.
  const base = chrome.runtime.getURL("");
  const relative = (files) => files.map((file) => file.replace(base, ""));
  const { js, css } = chrome.runtime.getManifest().content_scripts[0];
  await chrome.scripting.registerContentScripts([{ id: ID, matches, js: relative(js), css: relative(css) }]);
}

let last = Promise.resolve();
const update = () => {
  last = last.then(register).catch((error) => console.error("Bloodhound:", error));
};

chrome.runtime.onInstalled.addListener(update);
chrome.permissions.onAdded.addListener(update);
chrome.permissions.onRemoved.addListener(update);
chrome.storage.onChanged.addListener((changes) => {
  if (changes.domains) update();
});
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
