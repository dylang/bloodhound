// Works out what the names in Blood code refer to: something in the same file, in the same
// repository, or in Blood's standard library and packages. `outline` and `uses` are Blood.
function bloodhoundNames({ asset, outline, uses }) {
  const SOURCE = "https://github.com/anomalyco/blood";
  // How many of a repository's files to read, and how many at once.
  const MOST_FILES = 150;
  const AT_ONCE = 6;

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
    let version = commitIn(document, place);
    if (!version) {
      // After moving between files, the page's data is about where you started.
      const response = await fetch(location.href, { headers: { Accept: "text/html" } });
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      version = commitIn(page, place);
    }
    return version && { ...place, ...version, path: place.rest.slice(version.ref.length + 1) };
  }

  const repos = new Map();
  const encodePath = (path) => path.split("/").map(encodeURIComponent).join("/");

  function openRepo({ owner, name, ref, commit }) {
    const key = `${owner}/${name}/${commit}/${ref}`;
    if (!repos.has(key)) {
      const base = `/${owner}/${name}`;
      const index = makeIndex(({ path, line }) => [{
        href: `${base}/blob/${encodePath(ref)}/${encodePath(path)}#L${line}`,
        label: `${path}:${line}`,
      }]);
      const raw = [`${base}/raw/${commit}/`];
      if (location.hostname === "github.com") {
        raw.unshift(`https://raw.githubusercontent.com${base}/${commit}/`);
      }
      const readPaths = () => fetch(`${base}/tree-list/${commit}`, {
        headers: { Accept: "application/json", "X-Requested-With": "XMLHttpRequest" },
        cache: "force-cache",
      })
        .then((response) => (response.ok ? response.json() : { paths: [] }))
        .then((tree) => tree.paths.filter((path) => path.endsWith(".blood")), () => []);
      let paths;
      repos.set(key, {
        index,
        raw,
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
    await readFile(repo, path);
    const start = file.split("\n", line - 1).reduce((at, text) => at + text.length + 1, 0);
    const end = start + source.length;
    // The file's last line may not end with a line break.
    if (`${file}\n`.slice(start, end) !== source) return;
    const words = readUses(file).filter((word) => word.start >= start && word.end <= end);
    const contents = await loadLibrary(words.map(({ path }) => path));
    const { names } = explain(words, [repo.index, library], path, contents);
    show(names.map((name) => ({ ...name, start: name.start - start, end: name.end - start })));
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

  // Explains the names in `source`, calling `show` with what's known so far each time that grows.
  // `place` is the address of the file and the line that `source` starts at, if it's from a file, and
  // `whole` is whether it's all of the page's file.
  return async function explainNames(source, { place: from, whole }, show) {
    const words = readUses(source);
    if (words.length === 0) return;
    const place = whole ? placeOf(from.pathname) : null;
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
