// The private data repository, through the GitHub contents API.
// Same device settings as the first web hub, so a connected device stays connected.
import { utf8ToBase64, base64ToUtf8 } from "./util.js";

const KEY = "pebc-web-device-v1";
const LOCAL = ["127.0.0.1", "localhost"].includes(location.hostname);

export class RemoteError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export function config() {
  try {
    const c = JSON.parse(localStorage.getItem(KEY) || "null");
    return c && /^[\w.-]+\/[\w.-]+$/.test(c.repo || "") && c.token ? c : null;
  } catch { return null; }
}
export function saveConfig(value) { localStorage.setItem(KEY, JSON.stringify(value)); }
export function clearConfig() { localStorage.removeItem(KEY); }

// "#connect=<base64url JSON>" setup links, as in the first hub.
export function configFromHash(hash = location.hash) {
  const match = /connect=([\w-]+)/.exec(hash);
  if (!match) return null;
  try {
    const value = JSON.parse(atob(match[1].replace(/-/g, "+").replace(/_/g, "/")));
    return value.repo && value.token ? value : null;
  } catch { return null; }
}

function apiBase(c) {
  const api = (LOCAL && c.api) ? c.api.replace(/\/$/, "") : "https://api.github.com";
  return `${api}/repos/${c.repo}`;
}

async function call(method, path, { raw = false, body, c = config() } = {}) {
  if (!c) throw new RemoteError(401, "This device is not connected.");
  const url = `${apiBase(c)}/contents/${path.split("/").map(encodeURIComponent).join("/")}`;
  let response;
  try {
    response = await fetch(url, {
      method, cache: "no-cache",
      headers: {
        Authorization: `Bearer ${c.token}`,
        Accept: raw ? "application/vnd.github.raw" : "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new RemoteError(0, "No connection. Your work is saved on this device and will sync later.");
  }
  if (response.status === 401) throw new RemoteError(401, "GitHub refused the access token. Reconnect this device.");
  if (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0")
    throw new RemoteError(429, "GitHub's hourly limit was reached. Sync will retry later.");
  return response;
}

export async function checkAccess(c) {
  const response = await fetch(`${apiBase(c)}`, {
    cache: "no-cache",
    headers: { Authorization: `Bearer ${c.token}`, Accept: "application/vnd.github+json" },
  }).catch(() => null);
  if (!response) throw new RemoteError(0, "Could not reach GitHub. Check the connection and try again.");
  if (response.status === 401) throw new RemoteError(401, "GitHub refused this token.");
  if (response.status === 404) throw new RemoteError(404, "That repository was not found, or the token cannot see it.");
  if (!response.ok) throw new RemoteError(response.status, `GitHub answered ${response.status}.`);
  return true;
}

export async function getText(path) {
  const response = await call("GET", path, { raw: true });
  if (response.status === 404) return null;
  if (!response.ok) throw new RemoteError(response.status, `Could not read ${path} (${response.status}).`);
  return response.text();
}

export async function getJson(path) {
  const text = await getText(path);
  return text === null ? null : JSON.parse(text);
}

// File with its blob sha, needed before replacing it.
export async function getWithSha(path) {
  const response = await call("GET", path);
  if (response.status === 404) return null;
  if (!response.ok) throw new RemoteError(response.status, `Could not read ${path} (${response.status}).`);
  const body = await response.json();
  if (body.encoding === "base64") return { sha: body.sha, text: base64ToUtf8(body.content) };
  return { sha: body.sha, text: await getText(path) };
}

export async function list(dir) {
  const response = await call("GET", dir);
  if (response.status === 404) return [];
  if (!response.ok) throw new RemoteError(response.status, `Could not list ${dir} (${response.status}).`);
  const body = await response.json();
  return Array.isArray(body) ? body.map(({ name, path, sha, type, size }) => ({ name, path, sha, type, size })) : [];
}

export async function put(path, text, sha, message) {
  const response = await call("PUT", path, {
    body: { message, content: utf8ToBase64(text), ...(sha ? { sha } : {}) },
  });
  if (response.status === 409 || response.status === 422)
    throw new RemoteError(409, "The file changed on another device.");
  if (!response.ok) throw new RemoteError(response.status, `Could not save ${path} (${response.status}).`);
  return (await response.json()).content.sha;
}
