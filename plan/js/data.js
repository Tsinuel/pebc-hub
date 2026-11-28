// The plan's topic list, learners, and progress sync with the private repository.
// Each device writes only its own monthly event files, so devices never overwrite each other.
import * as remote from "./remote.js";
import { kv, events } from "./store.js";
import { ulid, randomId, monthKey } from "./util.js";

const ROOT = "plan";

export function deviceId() {
  let id = localStorage.getItem("pebcplan-device");
  if (!id) { id = randomId(8); localStorage.setItem("pebcplan-device", id); }
  return id;
}

// ---------- the topic list (blueprint) ----------
export async function syncBlueprint() {
  const blueprint = await remote.getJson(`${ROOT}/blueprint.json`);
  if (!blueprint) throw new remote.RemoteError(404, "The plan's topic list has not been published to this repository yet.");
  await kv.set("blueprint", blueprint);
  return blueprint;
}
export async function cachedBlueprint() { return kv.get("blueprint"); }

// ---------- learners ----------
export async function listLearners() {
  try {
    const dirs = (await remote.list(`${ROOT}/users`)).filter(d => d.type === "dir");
    const learners = [];
    for (const d of dirs) {
      const profile = await remote.getJson(`${d.path}/profile.json`).catch(() => null);
      if (profile && !profile.hidden) learners.push(profile);   // hidden = a test account, opened by link only
    }
    const result = { learners };
    await kv.set("learners", result);
    return result;
  } catch (error) {
    const cached = await kv.get("learners");
    if (cached && error.status === 0) return { ...cached, offline: true };
    throw error;
  }
}

// The profile can carry personal notes (see README), so it is re-read on each start.
export async function loadProfile(user) {
  return remote.getJson(`${ROOT}/users/${user}/profile.json`);
}

export async function createLearner(name, id = randomId(12)) {
  const profile = { id, name: name.trim().slice(0, 40), created: new Date().toISOString() };
  try { await remote.put(`${ROOT}/users/${id}/profile.json`, JSON.stringify(profile, null, 1) + "\n", null, `Add learner ${profile.name}`); }
  catch (error) { if (error.status !== 409) throw error; }
  return profile;
}

// ---------- events ----------
export async function record(user, kind, fields = {}) {
  const ev = { id: ulid(), t: new Date().toISOString(), d: deviceId(), k: kind, ...fields, u: user, pending: true };
  await events.putMany([ev]);
  return ev;
}

const wire = ({ u, pending, ...rest }) => rest;

let pushing = null;
export function push(user) {
  // One push at a time; a failed push does not block the next one.
  pushing = (pushing || Promise.resolve()).catch(() => {}).then(() => pushNow(user));
  return pushing;
}

async function pushNow(user) {
  const pending = (await events.forUser(user)).filter(e => e.pending);
  const device = deviceId();
  const months = {};
  for (const ev of pending) (months[monthKey(Date.parse(ev.t))] ||= []).push(ev);
  for (const [month, list] of Object.entries(months)) {
    const path = `${ROOT}/users/${user}/events/${device}/${month}.ndjson`;
    for (let attempt = 0; ; attempt++) {
      const current = await remote.getWithSha(path);
      const lines = current ? current.text.split("\n").filter(Boolean) : [];
      const have = new Set(lines.map(l => { try { return JSON.parse(l).id; } catch { return null; } }));
      const add = list.filter(e => !have.has(e.id)).map(e => JSON.stringify(wire(e)));
      try {
        const sha = add.length
          ? await remote.put(path, [...lines, ...add].join("\n") + "\n", current?.sha, `Progress ${month} (${add.length})`)
          : current.sha;
        await kv.set(`sha:${path}`, sha);
        break;
      } catch (error) {
        if (error.status !== 409 || attempt >= 2) throw error;
      }
    }
    await events.markSynced(list.map(e => e.id));
  }
  return pending.length;
}

export async function pull(user) {
  const base = `${ROOT}/users/${user}`;
  let added = 0;
  for (const device of (await remote.list(`${base}/events`)).filter(d => d.type === "dir")) {
    for (const file of await remote.list(device.path)) {
      if (file.type !== "file" || (await kv.get(`sha:${file.path}`)) === file.sha) continue;
      const text = await remote.getText(file.path);
      const list = text.split("\n").filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } })
        .filter(e => e && e.id && e.k).map(e => ({ ...e, u: user, pending: false }));
      added += await events.putMany(list, { keepPending: false });
      await kv.set(`sha:${file.path}`, file.sha);
    }
  }
  return added;
}

export async function localEvents(user) { return events.forUser(user); }
