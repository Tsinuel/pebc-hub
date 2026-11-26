/* PEBC web adapter.
 *
 * The Student pages were written against the local Python service
 * (tools/student_server.py). This file lets the same pages run from a static
 * host by answering those same routes from a PRIVATE GitHub data repository:
 *
 *   api/...        published content snapshots (tools/publish_web.py)
 *   materials/...  clean Student PDFs
 *   progress/...   one JSON file per student, written by devices
 *
 * The public site contains no study content and no credentials. Each device
 * stores its own access token in browser storage. Progress writes use the
 * file's git blob SHA as the revision, so a save based on stale data is
 * refused instead of overwriting another device's work.
 */
(function () {
  "use strict";

  const SCRIPT = document.currentScript;
  const BASE = new URL("../", SCRIPT.src);          // site root, e.g. https://x.github.io/hub/
  const CONFIG_KEY = "pebc-web-device-v1";
  const CACHE_NAME = "pebc-private-data-v1";
  const MIN_WRITE_GAP_MS = 4000;                     // stay well under GitHub's write limits
  const LEGACY = "my-progress";
  const PROFILE_ID = /^(?:my-progress|[0-9a-f]{32})$/;
  const LOCAL_HOST = ["127.0.0.1", "localhost"].includes(location.hostname);
  const nativeFetch = window.fetch.bind(window);

  class HubError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }

  /* ---------- device configuration ---------- */

  function readConfig() {
    try {
      const value = JSON.parse(localStorage.getItem(CONFIG_KEY));
      if (value && typeof value.repo === "string" && typeof value.token === "string") return value;
    } catch (error) { /* storage unavailable or empty */ }
    return null;
  }
  function saveConfig(value) { localStorage.setItem(CONFIG_KEY, JSON.stringify(value)); }
  async function clearDevice() {
    try { localStorage.removeItem(CONFIG_KEY); } catch (error) { /* ignore */ }
    try { await caches.delete(CACHE_NAME); } catch (error) { /* ignore */ }
  }
  function apiRoot(config) {
    // A custom API address is honoured only on a local test host.
    return LOCAL_HOST && config.api ? config.api : "https://api.github.com";
  }

  // Optional one-time setup link: <site>/#connect=<base64url of {"repo","token"}>.
  (function adoptSetupLink() {
    const match = /^#connect=([A-Za-z0-9_-]+)$/.exec(location.hash);
    if (!match) return;
    try {
      const text = atob(match[1].replace(/-/g, "+").replace(/_/g, "/"));
      const value = JSON.parse(text);
      if (/^[\w.-]+\/[\w.-]+$/.test(value.repo) && typeof value.token === "string" && value.token) {
        saveConfig({ repo: value.repo, token: value.token, api: value.api });
      }
    } catch (error) { /* ignore a malformed link */ }
    history.replaceState(null, "", location.pathname + location.search);
  })();

  /* ---------- GitHub contents API ---------- */

  function contentsUrl(config, path) {
    return apiRoot(config) + "/repos/" + config.repo + "/contents/" +
      path.split("/").map(encodeURIComponent).join("/");
  }
  async function github(method, path, options = {}) {
    const config = readConfig();
    if (!config) throw new HubError(401, "This device is not connected yet. Choose Device, then connect.");
    const headers = {
      "Accept": options.raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
      "Authorization": "Bearer " + config.token,
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (options.etag) headers["If-None-Match"] = options.etag;
    if (options.body) headers["Content-Type"] = "application/json";
    try {
      return await nativeFetch(contentsUrl(config, path), {
        method, headers, cache: "no-store",
        body: options.body ? JSON.stringify(options.body) : undefined,
      });
    } catch (error) {
      throw new HubError(0, "No connection to the private data store. Check your internet connection.");
    }
  }
  async function ensureOk(response, what) {
    if (response.ok) return;
    if (response.status === 401) throw new HubError(401, "The access token was rejected. Reconnect this device with a valid token.");
    if (response.status === 403 || response.status === 429) {
      throw new HubError(503, "GitHub refused the request (permission or rate limit). Wait a minute, then try again.");
    }
    if (response.status === 404) throw new HubError(404, what + " is not available in the data repository.");
    throw new HubError(502, what + " could not be read (GitHub status " + response.status + ").");
  }

  function toBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary);
  }
  function fromBase64(encoded) {
    const binary = atob(encoded.replace(/\s/g, ""));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }

  /* ---------- published content: network first, cached copy when offline ---------- */

  const MIME = { json: "application/json", pdf: "application/pdf", svg: "image/svg+xml" };
  function mime(path) { return MIME[path.split(".").pop().toLowerCase()] || "application/octet-stream"; }
  async function openCache() {
    try { return await caches.open(CACHE_NAME); } catch (error) { return null; }
  }
  async function dataFile(path) {
    const key = new URL("__private-data__/" + path, BASE).href;
    const cache = await openCache();
    const cached = cache ? await cache.match(key) : undefined;
    let response;
    try {
      response = await github("GET", path, { raw: true, etag: cached ? cached.headers.get("X-Data-ETag") : null });
    } catch (error) {
      if (cached && error.status === 0) return cached;   // offline: last published copy
      throw error;
    }
    if (response.status === 304 && cached) return cached;
    await ensureOk(response, "“" + path + "”");
    const blob = await response.blob();
    const headers = { "Content-Type": mime(path), "X-Data-ETag": response.headers.get("ETag") || "" };
    if (cache) {
      try { await cache.put(key, new Response(blob, { headers })); } catch (error) { /* storage full */ }
    }
    return new Response(blob, { headers });
  }
  async function dataJson(path) { return (await dataFile(path)).json(); }

  /* ---------- progress files: read with SHA, write only against that SHA ---------- */

  async function readJsonFile(path) {
    const response = await github("GET", path);
    if (response.status === 404) return null;
    await ensureOk(response, "Progress");
    const meta = await response.json();
    if (typeof meta.content !== "string" || !meta.content) {
      throw new HubError(502, "Progress file is too large to read safely.");
    }
    return { value: JSON.parse(fromBase64(meta.content)), sha: meta.sha };
  }
  let lastWrite = 0;
  let releaseGate = null;
  async function writeGate() {
    const wait = lastWrite + MIN_WRITE_GAP_MS - Date.now();
    if (wait > 0 && document.visibilityState === "visible") {
      await new Promise(resolve => {
        const timer = setTimeout(done, wait);
        function done() { clearTimeout(timer); releaseGate = null; resolve(); }
        releaseGate = done;                          // leaving the page saves immediately
      });
    }
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && releaseGate) releaseGate();
  });
  async function writeJsonFile(path, value, sha, message) {
    await writeGate();
    const body = { message, content: toBase64(JSON.stringify(value, null, 2) + "\n") };
    if (sha) body.sha = sha;
    let response;
    try { response = await github("PUT", path, { body }); }
    finally { lastWrite = Date.now(); }
    if (response.status === 409 || response.status === 422) {
      throw new HubError(409, "Progress changed on another device. Nothing was overwritten.");
    }
    await ensureOk(response, "Progress");
    return (await response.json()).content.sha;
  }

  /* ---------- students (port of tools/student_profiles.py) ---------- */

  function displayName(value) {
    if (typeof value !== "string" || !value.trim() || value.trim().length > 80 ||
        /[\u0000-\u001f\u007f]/.test(value)) {
      throw new HubError(400, "Use a display name of 1–80 characters without control characters.");
    }
    return value.trim();
  }
  async function manifest() {
    const file = await readJsonFile("progress/profiles.json");
    if (!file) return { value: { version: 1, profiles: [{ id: LEGACY, name: "My progress" }] }, sha: null };
    const value = file.value;
    const rows = value && value.profiles;
    if (!value || value.version !== 1 || !Array.isArray(rows) || !rows.length || rows.length > 100 ||
        rows.some(r => !r || typeof r.id !== "string" || !PROFILE_ID.test(r.id) || typeof r.name !== "string") ||
        new Set(rows.map(r => r.id)).size !== rows.length || !rows.some(r => r.id === LEGACY)) {
      throw new HubError(500, "Invalid student list; existing data was not changed.");
    }
    return { value, sha: file.sha };
  }
  async function requireStudent(id) {
    if (!PROFILE_ID.test(id)) throw new HubError(400, "Invalid immutable profile ID.");
    const current = await manifest();
    if (!current.value.profiles.some(p => p.id === id)) {
      throw new HubError(404, "Student profile no longer exists. Select a student explicitly.");
    }
  }
  function newId() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  }
  const sameKeys = (object, keys) => Object.keys(object).sort().join() === keys.slice().sort().join();

  async function changeStudents(action, revision) {
    const current = await manifest();
    if (revision !== (current.sha || "absent")) {
      throw new HubError(409, "Student list changed. Refresh the list and try again.");
    }
    if (!action || typeof action !== "object" || Array.isArray(action)) throw new HubError(400, "Expected a profile action.");
    const rows = current.value.profiles;
    let created = null;
    if (action.action === "create" && sameKeys(action, ["action", "name"])) {
      if (rows.length >= 100) throw new HubError(400, "At most 100 students are supported.");
      created = newId();
      rows.push({ id: created, name: displayName(action.name) });
    } else if (action.action === "rename" && sameKeys(action, ["action", "id", "name"])) {
      const row = rows.find(p => p.id === action.id);
      if (!row) throw new HubError(404, "Student profile no longer exists. Select a student explicitly.");
      row.name = displayName(action.name);
    } else if (action.action === "delete" && sameKeys(action, ["action", "id", "confirm"])) {
      if (!rows.some(p => p.id === action.id)) throw new HubError(404, "Student profile no longer exists. Select a student explicitly.");
      if (action.id === LEGACY) throw new HubError(400, "My progress is retained. Use its confirmed reset instead.");
      if (action.confirm !== action.id) throw new HubError(400, "Deletion requires confirmation of the immutable ID.");
      // Removal from the list only; the student's file stays in the repository history.
      current.value.profiles = rows.filter(p => p.id !== action.id);
    } else {
      throw new HubError(400, "Invalid profile management action.");
    }
    const sha = await writeJsonFile("progress/profiles.json", current.value, current.sha, "Update student list");
    return Object.assign({}, current.value, { revision: sha, created });
  }

  async function readProgress(id) {
    await requireStudent(id);
    const file = await readJsonFile("progress/" + id + ".json");
    return { profile: id, state: file ? file.value : null, revision: id + ":" + (file ? file.sha : "absent") };
  }
  async function writeProgress(id, state, revision) {
    const prefix = id + ":";
    if (!revision.startsWith(prefix)) throw new HubError(409, "Revision belongs to a different student. No data was saved.");
    await requireStudent(id);
    if (!state || typeof state !== "object" || Array.isArray(state) || state.version !== 1 ||
        typeof state.topics !== "object" || typeof state.settings !== "object") {
      throw new HubError(400, "Progress data is not in the expected format. Nothing was saved.");
    }
    const known = revision.slice(prefix.length);
    const sha = await writeJsonFile("progress/" + id + ".json", state, known === "absent" ? null : known,
      "Save progress (" + id.slice(0, 8) + ")");
    return { profile: id, revision: prefix + sha };
  }

  /* ---------- library search (port of Library.search) ---------- */

  async function searchLibrary(query) {
    if (query.length > 200) throw new HubError(400, "Search must be at most 200 characters.");
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    const rows = (await dataJson("api/library.json")).resources;
    let navigation = {};
    try { navigation = await dataJson("api/library/navigation.json"); }
    catch (error) { if (error.status !== 404) throw error; }
    const resources = [], hits = [];
    for (const row of rows) {
      const metadata = [row.title, ...row.authors, row.id, row.description || "", ...row.keywords,
        ...row.subjects.map(s => s.join(" › "))].join("\n").toLowerCase();
      if (terms.length && terms.every(t => metadata.includes(t))) resources.push(row.id);
      const lines = (navigation[row.id] || "").split(/\r\n|\r|\n/);
      lines.forEach((line, index) => {
        if (terms.length && terms.every(t => line.toLowerCase().includes(t))) {
          hits.push({ id: row.id, line: index + 1, snippet: line.slice(0, 1200) });
        }
      });
    }
    return {
      query, resources, hits: hits.slice(0, 500), total: hits.length,
      missing: rows.filter(r => r.toc.status === "missing").map(r => r.id),
      searched: rows.filter(r => r.toc.href).map(r => r.id),
    };
  }

  /* ---------- route table: the same paths the local service answers ---------- */

  const JSON_ROUTES = {
    "/api/hierarchy": "api/hierarchy.json",
    "/api/study": "api/study.json",
    "/api/materials": "api/materials.json",
    "/api/library": "api/library.json",
    "/api/learning/T01": "api/learning/T01.json",
  };
  function binaryPath(pathname) {
    if (pathname.startsWith("/api/learning/T01/assets/")) return "api/learning/T01/assets/" + pathname.split("/").pop();
    if (pathname.startsWith("/materials/")) {
      let relative = decodeURIComponent(pathname.slice("/materials/".length));
      if (relative.startsWith("publishing/pdf/")) relative = "publishing/student-pdf/" + relative.slice("publishing/pdf/".length);
      if (relative.split("/").some(part => part === ".." || part === "")) return null;
      return "materials/" + relative;
    }
    return null;
  }
  const isRouted = pathname => pathname.startsWith("/api/") || pathname.startsWith("/materials/");
  const reply = (status, value) => new Response(JSON.stringify(value),
    { status, headers: { "Content-Type": "application/json" } });

  async function route(url, init) {
    const method = (init.method || "GET").toUpperCase();
    const path = decodeURIComponent(url.pathname);
    const headers = new Headers(init.headers || {});
    const scoped = /^\/api\/profiles\/([^/]+)\/progress$/.exec(path);
    if (method === "GET") {
      if (JSON_ROUTES[path]) return dataFile(JSON_ROUTES[path]);
      if (path === "/api/profiles") {
        const current = await manifest();
        return reply(200, Object.assign({}, current.value, { revision: current.sha || "absent" }));
      }
      if (scoped) return reply(200, await readProgress(scoped[1]));
      if (path === "/api/library/search") return reply(200, await searchLibrary(url.searchParams.get("q") || ""));
      if (/^\/api\/library\/toc\/LIB\d{3,}$/.test(path)) {
        try { return await dataFile("api/library/toc/" + path.split("/").pop() + ".json"); }
        catch (error) { if (error.status === 404) throw new HubError(404, "Registered navigation is unavailable."); throw error; }
      }
      const binary = binaryPath(url.pathname);
      if (binary) return dataFile(binary);
      throw new HubError(404, "Route not available.");
    }
    if (method === "PUT" && (path === "/api/profiles" || scoped)) {
      const revision = headers.get("If-Match");
      if (!revision) throw new HubError(428, "A progress revision is required.");
      let value;
      try { value = JSON.parse(init.body); } catch (error) { throw new HubError(400, "Invalid JSON."); }
      return reply(200, scoped ? await writeProgress(scoped[1], value, revision) : await changeStudents(value, revision));
    }
    if (method === "POST" && path.startsWith("/api/library/open/")) {
      throw new HubError(501, "The desktop reader is only available in the Windows hub. Open this PDF from Google Drive on this device.");
    }
    throw new HubError(404, "Route not available.");
  }

  window.fetch = function (input, init) {
    let url;
    try { url = new URL(typeof input === "string" ? input : input.url, location.href); }
    catch (error) { return nativeFetch(input, init); }
    if (url.origin !== location.origin || !isRouted(url.pathname)) return nativeFetch(input, init);
    return route(url, init || {}).catch(error => {
      if (error instanceof HubError) return reply(error.status || 503, { error: error.message });
      return reply(500, { error: "Unexpected problem: " + error.message });
    });
  };

  /* ---------- links and images written for the local service ---------- */

  function fixAnchor(anchor) {
    const raw = anchor.getAttribute("href");
    if (!raw || raw[0] !== "/" || raw[1] === "/") return;
    const url = new URL(raw, location.origin);
    if (isRouted(url.pathname) || url.pathname.startsWith("/library-source-id/")) return;   // handled on click
    if (BASE.pathname !== "/" && url.pathname.startsWith(BASE.pathname)) return;            // already site-relative
    let path = url.pathname;
    if (path === "/") path = "/index.html";
    else if (path === "/library") path = "/student-assets/library/index.html";
    else if (path === "/topics/T01") path = "/student-assets/t01/index.html";
    const target = new URL(path.slice(1) + url.search + url.hash, BASE);
    const fixed = target.pathname + target.search + target.hash;
    if (fixed !== raw) anchor.setAttribute("href", fixed);
  }
  async function fixImage(image) {
    const raw = image.getAttribute("src");
    if (!raw || raw[0] !== "/" || image.dataset.pebcPrivate === raw) return;
    const path = binaryPath(new URL(raw, location.origin).pathname);
    if (!path) return;
    image.dataset.pebcPrivate = raw;
    try {
      const blob = await (await dataFile(path)).blob();
      image.src = URL.createObjectURL(blob);
      image.hidden = false;
    } catch (error) { /* the page's own fallback text remains */ }
  }
  function scan(root) {
    if (root.nodeType !== 1) return;
    if (root.matches("a[href]")) fixAnchor(root);
    if (root.matches("img[src]")) fixImage(root);
    root.querySelectorAll("a[href]").forEach(fixAnchor);
    root.querySelectorAll("img[src]").forEach(fixImage);
  }
  new MutationObserver(records => {
    for (const record of records) {
      if (record.type === "attributes") scan(record.target);
      else record.addedNodes.forEach(scan);
    }
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["href", "src"] });

  function toast(message) {
    const box = document.createElement("div");
    box.setAttribute("role", "status");
    box.textContent = message;
    box.style.cssText = "position:fixed;left:12px;right:12px;bottom:56px;z-index:2147483646;padding:12px 14px;" +
      "background:#1f2937;color:#fff;border-radius:10px;font:15px/1.4 system-ui,sans-serif;box-shadow:0 4px 18px rgba(0,0,0,.3)";
    document.body.append(box);
    setTimeout(() => box.remove(), 7000);
  }
  async function openPrivate(url) {
    const path = binaryPath(url.pathname);
    const tab = window.open("about:blank", "_blank");   // opened inside the tap, filled when the file arrives
    try {
      const blob = await (await dataFile(path)).blob();
      const address = URL.createObjectURL(blob) + url.hash;
      if (tab) tab.location.href = address; else location.href = address;
    } catch (error) {
      if (tab) tab.close();
      toast("Could not open this file: " + error.message);
    }
  }
  async function openOriginal(pathname) {
    const parts = pathname.split("/");                  // /library-source-id/LIB001[/2]
    let links = {};
    try { links = await dataJson("api/drive-links.json"); } catch (error) { /* not linked yet */ }
    const entry = links[parts[2]] || {};
    const address = entry[parts[3] || "1"] || links.folder;
    if (address && /^https:\/\/(drive|docs)\.google\.com\//.test(address)) location.href = address;
    else toast("Original PDFs stay in your Google Drive and are not linked to this app yet. Open this one from the Drive app.");
  }
  document.addEventListener("click", event => {
    const anchor = event.target.closest && event.target.closest("a[href]");
    if (!anchor) return;
    const raw = anchor.getAttribute("href");
    if (!raw || raw[0] !== "/" || raw[1] === "/") return;
    const url = new URL(raw, location.origin);
    if (url.pathname.startsWith("/library-source-id/")) { event.preventDefault(); openOriginal(url.pathname); }
    else if (binaryPath(url.pathname)) { event.preventDefault(); openPrivate(url); }
  }, true);

  /* ---------- connect-this-device panel ---------- */

  function field(labelText, input) {
    const label = document.createElement("label");
    label.textContent = labelText;
    label.style.cssText = "display:block;margin:14px 0 4px;font-weight:600";
    input.style.cssText = "display:block;width:100%;box-sizing:border-box;padding:10px;font:16px system-ui,sans-serif;" +
      "border:1px solid #9ca3af;border-radius:8px;margin-top:4px;background:#fff;color:#111";
    label.append(input);
    return label;
  }
  function devicePanel() {
    if (document.getElementById("pebc-device-panel")) return;
    const config = readConfig();
    const veil = document.createElement("div");
    veil.id = "pebc-device-panel";
    veil.style.cssText = "position:fixed;inset:0;z-index:2147483647;background:rgba(17,24,39,.72);display:flex;" +
      "align-items:flex-start;justify-content:center;overflow:auto;padding:16px";
    const card = document.createElement("form");
    card.style.cssText = "background:#fff;color:#111;max-width:440px;width:100%;margin-top:6vh;padding:20px;" +
      "border-radius:14px;font:16px/1.45 system-ui,sans-serif";
    const title = document.createElement("h2");
    title.textContent = config ? "This device" : "Connect this device";
    title.style.cssText = "margin:0 0 6px;font-size:20px";
    const intro = document.createElement("p");
    intro.style.margin = "0";
    intro.textContent = config
      ? "Connected to " + config.repo + ". Study content and progress are read from that private repository."
      : "Your study content and progress live in your private GitHub repository. Enter it once on each device; the token stays in this browser only.";
    const repo = document.createElement("input");
    repo.placeholder = "owner/repository"; repo.autocapitalize = "none"; repo.spellcheck = false;
    repo.value = config ? config.repo : ""; repo.required = true;
    const token = document.createElement("input");
    token.type = "password"; token.placeholder = "github_pat_…"; token.autocomplete = "off"; token.required = !config;
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    status.style.cssText = "min-height:1.4em;margin:12px 0 0;color:#b91c1c";
    const row = document.createElement("div");
    row.style.cssText = "display:flex;flex-wrap:wrap;gap:8px;margin-top:14px";
    const button = (text, primary) => {
      const b = document.createElement("button");
      b.type = primary ? "submit" : "button"; b.textContent = text;
      b.style.cssText = "padding:10px 16px;font:600 16px system-ui,sans-serif;border-radius:8px;cursor:pointer;" +
        (primary ? "background:#1d4ed8;color:#fff;border:0" : "background:#fff;color:#111;border:1px solid #9ca3af");
      return b;
    };
    const connect = button(config ? "Update" : "Connect", true);
    row.append(connect);
    if (config) {
      const close = button("Close"), forget = button("Disconnect this device");
      close.onclick = () => veil.remove();
      forget.onclick = async () => {
        if (!confirm("Remove the access token and cached study content from this browser?")) return;
        await clearDevice(); location.reload();
      };
      row.append(close, forget);
    }
    card.append(title, intro, field("Private data repository", repo),
      field(config ? "New access token (leave empty to keep the current one)" : "Access token", token), status, row);
    card.onsubmit = async event => {
      event.preventDefault();
      const name = repo.value.trim(), secret = token.value.trim() || (config && config.token);
      if (!/^[\w.-]+\/[\w.-]+$/.test(name)) { status.textContent = "Use the form owner/repository."; return; }
      connect.disabled = true; status.style.color = "#374151"; status.textContent = "Checking access…";
      const candidate = { repo: name, token: secret, api: config ? config.api : undefined };
      try {
        const response = await nativeFetch(apiRoot(candidate) + "/repos/" + name, {
          headers: { "Accept": "application/vnd.github+json", "Authorization": "Bearer " + secret }, cache: "no-store" });
        if (!response.ok) throw Error(response.status === 404 || response.status === 401
          ? "GitHub did not grant access. Check the repository name and that the token includes it."
          : "GitHub answered with status " + response.status + ".");
        saveConfig(candidate);
        location.reload();
      } catch (error) {
        status.style.color = "#b91c1c";
        status.textContent = error instanceof TypeError ? "No connection to GitHub." : error.message;
        connect.disabled = false;
      }
    };
    veil.append(card);
    document.body.append(veil);
    (config ? token : repo).focus();
  }
  function deviceButton() {
    const button = document.createElement("button");
    button.type = "button"; button.textContent = "Device";
    button.setAttribute("aria-label", "Device connection settings");
    button.style.cssText = "position:fixed;right:10px;bottom:10px;z-index:2147483645;padding:8px 12px;border-radius:999px;" +
      "border:1px solid #9ca3af;background:#fff;color:#111;font:600 13px system-ui,sans-serif;opacity:.9";
    button.onclick = devicePanel;
    document.body.append(button);
  }
  function start() {
    scan(document.documentElement);
    deviceButton();
    if (!readConfig()) devicePanel();
    if ("serviceWorker" in navigator && (location.protocol === "https:" || LOCAL_HOST)) {
      navigator.serviceWorker.register(new URL("sw.js", BASE)).catch(() => { /* offline shell is optional */ });
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();

  window.PEBCWeb = { base: BASE.href, connected: () => !!readConfig(), openDevicePanel: devicePanel };
})();
