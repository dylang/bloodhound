// Works out what the names in Blood code refer to: something in the same file, in the same
// repository, or in Blood's standard library and packages. In a package's manifest, works out what
// each field means and where the dependencies are. `outline`, `uses` and `clues` are Blood.
function bloodhoundNames({ asset, outline, uses, clues, site }) {
  const SOURCE = "https://github.com/anomalyco/blood";
  // How many of a repository's files to read, and how many at once.
  const MOST_FILES = 150;
  const AT_ONCE = 6;
  // How many folders to list on a site that only lists one at a time.
  const MOST_FOLDERS = 100;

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
    if (site === "Tangled") return openTangled(place);
    let version = commitIn(document, place);
    if (!version) {
      // After moving between files, the page's data is about where you started.
      const response = await fetch(location.href, { headers: { Accept: "text/html" } });
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      version = commitIn(page, place);
    }
    return version && { ...place, ...version, path: place.rest.slice(version.ref.length + 1) };
  }

  // Tangled's raw file pages lead to its API, whose addresses have the repository's ID.
  async function openTangled({ owner, name }) {
    const [ref, ...path] = location.pathname.split("/").slice(4).map(decodeURIComponent);
    const raw = `/${owner}/${name}/raw/${encodeURIComponent(ref)}/${encodePath(path.join("/"))}`;
    const response = await fetch(raw).catch(() => null);
    const id = response?.ok && new URL(response.url).searchParams.get("repo");
    if (!id) return null;
    const api = (method) =>
      `${response.url.split("?")[0].replace(/\w+$/, method)}?${new URLSearchParams({ repo: id, ref })}&path=`;
    return { owner, name, ref, commit: ref, path: path.join("/"), api };
  }

  // The paths of a repository's Blood files on Tangled, nearest the top first.
  async function listTangled(api) {
    const paths = [];
    let folders = [""];
    let left = MOST_FOLDERS;
    while (folders.length > 0 && left > 0) {
      const batch = folders.splice(0, Math.min(AT_ONCE, left));
      left -= batch.length;
      const lists = await Promise.all(batch.map(async (dir) => {
        const response = await fetch(api("getTree") + encodePath(dir)).catch(() => null);
        if (response?.status === 429) left = 0;
        const { entries = [] } = response?.ok ? await response.json() : {};
        return entries.map(({ name, mode }) => ({ path: dir ? `${dir}/${name}` : name, name, folder: /^0*40000$/.test(mode) }));
      }));
      for (const { path, name, folder } of lists.flat()) {
        if (!folder && name.endsWith(".blood")) paths.push(path);
        else if (folder && !name.startsWith(".")) folders.push(path);
      }
    }
    return paths;
  }

  const repos = new Map();
  const encodePath = (path) => path.split("/").map(encodeURIComponent).join("/");

  function openRepo({ owner, name, ref, commit, api }) {
    const key = `${owner}/${name}/${commit}/${ref}`;
    if (!repos.has(key)) {
      const base = `/${owner}/${name}`;
      // Tangled wants a branch's name in one piece.
      const at = api ? encodeURIComponent(ref) : encodePath(ref);
      const index = makeIndex(({ path, line }) => [{
        href: `${base}/blob/${at}/${encodePath(path)}#L${line}`,
        label: `${path}:${line}`,
      }]);
      const raw = [api ? api("getBlob") : `${base}/raw/${commit}/`];
      if (location.hostname === "github.com") {
        raw.unshift(`https://raw.githubusercontent.com${base}/${commit}/`);
      }
      const readPaths = () => api ? listTangled(api) : fetch(`${base}/tree-list/${commit}`, {
        headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" },
        cache: "force-cache",
      })
        .then((response) => (response.ok ? response.json() : { paths: [] }))
        .then((tree) => tree.paths.filter((path) => path.endsWith(".blood")), () => []);
      let paths;
      repos.set(key, {
        index,
        raw,
        page: (path) => `${base}/${path.endsWith(".blood") ? "blob" : "tree"}/${at}${path && `/${encodePath(path)}`}`,
        packages: new Map(),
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
    const start = file.split("\n", line - 1).reduce((at, text) => at + text.length + 1, 0);
    const end = start + source.length;
    // The file's last line may not end with a line break.
    if (`${file}\n`.slice(start, end) !== source) return;
    const showPart = (names) =>
      show(names.filter((name) => name.start >= start && name.end <= end)
        .map((name) => ({ ...name, start: name.start - start, end: name.end - start })));
    const manifest = readClues(file);
    if (manifest.length > 0) return showPart(explainClues(manifest, await loadDependencies(manifest), repo, path));
    await readFile(repo, path);
    const words = readUses(file).filter((word) => word.start >= start && word.end <= end);
    const contents = await loadLibrary(words.map(({ path }) => path));
    const { names } = explain(words, [repo.index, library], path, contents);
    showPart(names);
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

  const CLUE = ["start", "end", "kind", "name", "signature", "about", "guide", "text", "comment", "line",
    "dep", "source", "url", "version", "path"];

  // What can be explained in a manifest, or nothing if `source` is other code.
  const readClues = (source) =>
    clues(source).split("\n").filter(Boolean).map((record) => {
      const cells = record.split("\t");
      const clue = Object.fromEntries(CLUE.map((name, i) => [name, cells[i]]));
      return { ...clue, start: Number(clue.start), end: Number(clue.end) };
    });

  const loadDependencies = (found) =>
    loadLibrary(found.filter(({ source }) => source === "Blood").map(({ dep }) => dep));

  const MANIFEST = "package.blood";

  // The path that `relative` leads to from the folder `from`, or null if that's outside the repository.
  function resolve(from, relative) {
    const parts = [];
    for (const part of `${from}/${relative}`.split("/")) {
      if (part === "..") {
        if (parts.length === 0) return null;
        parts.pop();
      } else if (part && part !== ".") {
        parts.push(part);
      }
    }
    return parts.join("/");
  }

  const manifestIn = (dir) => (dir ? `${dir}/${MANIFEST}` : MANIFEST);

  // The clues about each dependency in a manifest, by name.
  const readDependencies = (found) =>
    new Map(found.filter(({ kind, dep }) => kind === "dep" && dep).map((clue) => [clue.dep, clue]));

  // Remembers the package that a manifest describes: its name, comment, path, line and dependencies.
  async function readPackage(repo, path) {
    if (repo.packages.has(path)) return;
    const found = readClues((await readText(repo, path)) ?? "");
    const start = found.find(({ kind }) => kind === "package");
    repo.packages.set(path, start && {
      name: start.text, about: start.comment, path, line: start.line, deps: readDependencies(found),
    });
  }

  const packageNamed = (repo, name) => [...repo.packages.values()].find((found) => found?.name === name);

  // How a package that a grant names is brought in, by the manifest itself or by another one that has
  // been read: a clue about it, and the path of the manifest it's in.
  function sourceOf(name, deps, repo, here) {
    if (deps.has(name)) return { clue: deps.get(name), from: here };
    if (!repo) return null;
    if (packageNamed(repo, name)) return { clue: { dep: name, source: "Workspace" }, from: here };
    const user = [...repo.packages.values()].find((found) => found?.deps.has(name));
    return user ? { clue: user.deps.get(name), from: user.path } : null;
  }

  // The first package in the `via` of each of a manifest's grants, by the clue for each name there.
  function readLeads(found) {
    const leads = new Map();
    let lead = null;
    for (const clue of found) {
      if (clue.kind !== "via" && clue.kind !== "approved") continue;
      leads.set(clue, (lead ??= clue.text));
      if (clue.kind === "approved") lead = null;
    }
    return leads;
  }

  // Whether a path matches a workspace's `members` pattern, such as `pkg/*`.
  function matcher(pattern) {
    const parts = pattern.split(/(\*+)/).map((part) =>
      part.startsWith("**") ? ".+" : part === "*" ? "[^/]+" : part.replace(/\W/g, "\\$&"));
    return new RegExp(`^${parts.join("")}$`);
  }

  const sentence = (text) => (!text || /[.!?:]$/.test(text) ? text : `${text}.`);

  // Links to a folder of the repository, and to its package's manifest if that has been read.
  function folderLinks(repo, dir, found) {
    const links = [{ href: repo.page(dir), label: "Browse the source" }];
    if (found) {
      links.push({ href: `${repo.page(found.path)}#L${found.line}`, label: `${found.path}:${found.line}` });
    }
    return links;
  }

  // What to say about a package in this repository.
  function explainFolder(repo, dir, found) {
    const where = dir ? `In \`${dir}\` in this repository.` : "At the top of this repository.";
    return { about: [sentence(found?.about), where].filter(Boolean).join(" "), links: folderLinks(repo, dir, found) };
  }

  // The web page of a Git repository, or null if its address doesn't say.
  function gitPage({ url, version, path }) {
    const address = url.replace(/^(?:ssh:\/\/)?git@([^:/]+)[:/]/, "https://$1/").replace(/\/?(\.git)?\/?$/, "");
    if (!/^https:\/\/[^/]+\/./.test(address)) return null;
    const { hostname, pathname } = new URL(address);
    const github = hostname === "github.com" || hostname === location.hostname;
    const inside = github && (version || path);
    return {
      name: pathname.slice(1),
      href: inside ? `${address}/tree/${encodePath([version || "HEAD", path].filter(Boolean).join("/"))}` : address,
    };
  }

  function explainDependency(clue, contents, repo, here) {
    const { dep, source, url, version, path } = clue;
    if (source === "Blood") {
      const found = explainSpace({ path: dep, space: "" }, [library], contents);
      return found ?? { about: "One of Blood's own packages.", links: [] };
    }
    if (source === "Git") {
      const page = gitPage(clue);
      const at = version && ` at \`${/^[0-9a-f]{40}$/.test(version) ? version.slice(0, 7) : version}\``;
      return {
        about: `From \`${page?.name ?? url}\`${at}${path && `, in \`${path}\``}.`,
        links: page ? [{ href: page.href, label: "Browse the source", external: true }] : [],
      };
    }
    if (source === "Path") {
      const dir = repo && resolve(folder(here), path);
      if (!repo) return { about: `In \`${path}\`, starting from this manifest's folder.`, links: [] };
      if (dir === null) return { about: `In \`${path}\`, outside this repository.`, links: [] };
      return explainFolder(repo, dir, repo.packages.get(manifestIn(dir)));
    }
    const found = repo && packageNamed(repo, dep);
    if (found) return explainFolder(repo, folder(found.path).slice(0, -1), found);
    return { about: "Another package in the same workspace.", links: [] };
  }

  function explainMember(pattern, repo, here, paths) {
    const root = pattern.includes("*") ? pattern.slice(0, pattern.indexOf("*")).replace(/[^/]*$/, "") : pattern;
    const dir = resolve(folder(here), root);
    if (dir === null) return { about: "Outside this repository.", links: [] };
    if (!pattern.includes("*")) {
      if (!repo) return { about: "The folder of one of this workspace's packages.", links: [] };
      return explainFolder(repo, dir, repo.packages.get(manifestIn(dir)));
    }
    const matches = matcher(manifestIn(resolve(folder(here), pattern)));
    const names = paths.filter((path) => matches.test(path)).map((path) => path.split("/").at(-2)).sort();
    const about = [
      `Every package ${pattern.includes("**") ? "at any depth" : "directly"} in ${dir ? `\`${dir}\`` : "this repository"}.`,
      names.length > 0 && `Has ${list(names)}.`,
    ];
    return { about: about.filter(Boolean).join(" "), links: repo ? [{ href: repo.page(dir), label: "Browse the source" }] : [] };
  }

  // What has to be read before a clue can be explained in full, if anything.
  function needOf({ kind, source }) {
    if (kind === "entry") return "entry";
    if (kind === "dep") return source === "Blood" || source === "Git" ? "" : "packages";
    return ["via", "approved", "member", "folder"].includes(kind) ? "packages" : "";
  }

  // Tips for a manifest, except those that still need something in `waiting`, because an open tip
  // doesn't change. `paths` is the repository's Blood files.
  function explainClues(found, contents, repo, here, { paths = [], waiting = [] } = {}) {
    const deps = readDependencies(found);
    const leads = readLeads(found);
    const docs = (href) => [{ href, label: "Read the Blood docs", external: true }];
    const explainOne = (clue) => {
      const { kind, text } = clue;
      switch (kind) {
        case "word":
        case "package":
          return { ...clue, links: docs(clue.guide) };
        case "dep":
          return { signature: clue.dep || text, ...explainDependency(clue, contents, repo, here) };
        case "via":
        case "approved": {
          const role = kind === "via" ? "Leads to the package this grant approves." : "The package this grant approves.";
          // Blood's own packages only use each other.
          const own = sourceOf(leads.get(clue), deps, repo, here)?.clue.source === "Blood";
          const known = own ? { clue: { dep: text, source: "Blood" }, from: here } : sourceOf(text, deps, repo, here);
          const { about, links } = known ? explainDependency(known.clue, contents, repo, known.from) : { links: [] };
          return { signature: text, about: [role, about].filter(Boolean).join(" "), links };
        }
        case "member":
          return { signature: text, ...explainMember(text, repo, here, paths) };
        case "folder": {
          const dir = resolve(folder(here), text);
          const links = repo && dir !== null ? folderLinks(repo, dir) : [];
          return { signature: text, about: "The folder that holds this package's code.", links };
        }
        case "entry": {
          const definition = choose(repo?.index.names.get(text)?.filter(({ kind }) => kind === "fn") ?? [], here);
          return definition ? tipFor(definition, contents)
            : { signature: text, about: "The function that `blood run` starts here.", links: [] };
        }
        case "release":
          return {
            signature: `Blood ${text}`,
            about: "The version of Blood that builds this.",
            links: /^\d+(\.\d+)+$/.test(text)
              ? [{ href: `${SOURCE}/releases/tag/v${text}`, label: "See what's in it", external: true }] : [],
          };
      }
    };
    const ready = (clue) =>
      !waiting.includes(needOf(clue)) || (repo && clue.kind === "dep" && packageNamed(repo, clue.dep));
    return found.filter(ready).map((clue) => {
      const { name, signature, about, links } = explainOne(clue);
      return { start: clue.start, end: clue.end, tip: { name: name ?? signature, signature, about, links } };
    });
  }

  // Finds a manifest's packages and entry in the rest of its repository, calling `update` as it goes.
  async function followClues(found, repo, here, update) {
    const paths = await repo.paths();
    const manifests = paths.filter((path) => path === MANIFEST || path.endsWith(`/${MANIFEST}`));
    const near = [];
    const names = new Set();
    for (const { kind, text, dep, source, path } of found) {
      if (kind === "member" && !text.includes("*")) near.push(resolve(folder(here), text));
      else if (kind === "dep" && source === "Path") near.push(resolve(folder(here), path));
      else if (kind === "dep" && source === "Workspace") names.add(dep);
    }
    const deps = readDependencies(found);
    const leads = new Set(readLeads(found).values());
    for (const lead of leads) if (!deps.has(lead)) names.add(lead);

    const first = new Set(near.filter((dir) => dir !== null).map(manifestIn).filter((path) => paths.includes(path)));
    // A package's folder usually has its name: `ui.tokens` is in `ui/tokens`.
    const plain = (text) => `/${text.replaceAll("_", "-")}`;
    const ends = [...names].map((name) => plain(name.replaceAll(".", "/")));
    for (const path of manifests) {
      const dir = plain(path.slice(0, -MANIFEST.length - 1));
      if (ends.some((end) => dir.endsWith(end))) first.add(path);
    }
    const queue = [...new Set([...first, ...manifests])].slice(0, MOST_FILES);
    const lost = () => [...names].some((name) => !sourceOf(name, deps, repo, here));
    const entry = found.find(({ kind }) => kind === "entry")?.text;
    let next = 0;
    const readTo = (end, needed) => {
      const work = async () => {
        while (!repo.stopped && next < end && needed()) await readPackage(repo, queue[next++]);
      };
      return Promise.all(Array.from({ length: AT_ONCE }, work));
    };
    await readTo(Math.min(first.size, queue.length), () => true);
    if (lost()) {
      update({ paths, waiting: ["packages", "entry"] });
      await readTo(queue.length, lost);
    }
    const own = found.filter(({ kind }) => kind === "via" || kind === "approved").map(({ text }) => text);
    if ([...leads].some((lead) => sourceOf(lead, deps, repo, here)?.clue.source === "Blood")) await loadLibrary(own);
    update({ paths, waiting: entry ? ["entry"] : [] });
    if (!entry) return;
    await searchRepo(repo, here, new Set([entry]), () => repo.index.names.has(entry));
    update({ paths });
  }

  async function explainManifest(found, place, show) {
    const contents = await loadDependencies(found);
    if (place) show(explainClues(found, contents, null, "", { waiting: ["packages", "entry"] }));
    const opened = place && (await openPlace(place));
    if (!opened) return show(explainClues(found, contents, null, ""));
    const repo = openRepo(opened);
    await followClues(found, repo, opened.path, (progress) =>
      show(explainClues(found, contents, repo, opened.path, progress)));
  }

  // Explains the names in `source`, calling `show` with what's known so far each time that grows.
  // `place` is the address of the file and the line that `source` starts at, if it's from a file, and
  // `whole` is whether it's all of the page's file.
  return async function explainNames(source, { place: from, whole }, show) {
    const place = whole ? placeOf(from.pathname) : null;
    // A few lines of a manifest don't say what they're part of.
    if (from && !whole && /\/(package|workspace)\.blood$/.test(from.pathname)) return explainPart(source, from, show);
    const manifest = readClues(source);
    if (manifest.length > 0) return explainManifest(manifest, place, show);
    const words = readUses(source);
    if (words.length === 0) return;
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
