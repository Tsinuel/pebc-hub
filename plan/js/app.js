// Boot, routing, sync, the study timer and milestone celebrations.
import * as remote from "./remote.js";
import * as data from "./data.js";
import { kv } from "./store.js";
import { fold } from "./model.js";
import { buildPlan, weekGoals, readiness } from "./planner.js";
import { effective } from "./edits.js";
import { badges } from "./badges.js";
import { note } from "./notes.js";
import { esc } from "./util.js";
import * as tree from "./tree.js";
import { screens } from "./screens.js";

export const app = {
  user: null, learner: null, base: null, blueprint: null, state: null, plan: null, goals: null, badges: [], ready: null,
  sync: { state: "idle", message: "", last: null },
};
window.PEBCPLAN = app;     // for the self-test
app.record = (...args) => record(...args);

const view = () => document.getElementById("view");

export function toast(message, kind = "") {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.className = kind;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.hidden = true; }, kind === "cheer" ? 5000 : 3200);
}

export async function refresh({ celebrate = false } = {}) {
  if (!app.user || !app.base) return;
  app.state = fold(await data.localEvents(app.user));
  // The plan always works from the published topic list plus her own changes to it.
  app.blueprint = effective(app.base, app.state);
  app.plan = buildPlan(app.blueprint, app.state);
  app.goals = weekGoals(app.state, app.plan.set, app.plan.todayKey);
  app.ready = readiness(app.blueprint, app.plan.views);
  app.badges = badges(app.blueprint, app.state, app.plan, app.goals);
  // Each milestone is celebrated once. On a new device everything already earned counts as seen.
  const key = `badges:${app.user}`;
  const seen = await kv.get(key);
  const earned = app.badges.filter(b => b.earned).map(b => b.id);
  const fresh = seen ? earned.filter(id => !seen.includes(id)) : [];
  if (!seen || fresh.length) await kv.set(key, earned);
  if (celebrate && fresh.length) {
    const b = app.badges.find(x => x.id === fresh.at(-1));
    const extra = note(app.learner, "milestone", { seed: b.id });
    setTimeout(() => toast(`Milestone: ${b.title}. ${b.detail}${extra ? " " + extra : ""}`, "cheer"), 600);
  }
  renderStatus();
}

export async function record(kind, fields, { celebrate = true } = {}) {
  const ev = await data.record(app.user, kind, fields);
  await refresh({ celebrate });
  schedulePush();
  return ev;
}

function setSync(state, message = "") {
  app.sync = { ...app.sync, state, message, last: state === "ok" ? Date.now() : app.sync.last };
  renderStatus();
}

export function renderStatus() {
  const el = document.getElementById("status");
  if (!el) return;
  const pending = app.state?.pending || 0;
  el.textContent = {
    idle: pending ? "Saved on this device" : "",
    busy: "Syncing…",
    ok: pending ? "Saved on this device" : "Synced",
    offline: "Offline. Saved on this device",
    error: "Sync problem",
  }[app.sync.state] || "";
  el.dataset.state = app.sync.state;
  el.title = app.sync.message || "";
  el.onclick = app.sync.state === "error" || app.sync.state === "offline" ? () => go("settings") : null;
  el.style.cursor = el.onclick ? "pointer" : "";
}

let pushTimer = null;
export function schedulePush(delay = 4000) {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => syncNow({ pullFirst: false }), delay);
}

export async function syncNow({ pullFirst = true } = {}) {
  if (!app.user || app.sync.state === "busy") return;
  setSync("busy");
  try {
    if (pullFirst) await data.pull(app.user);
    await data.push(app.user);
    await refresh();
    setSync("ok");
  } catch (error) {
    await refresh();
    setSync(error.status === 0 ? "offline" : "error", error.message);
    if (error.status === 401) toast(error.message);
  }
}

// ---------- study timer (per device; survives closing the app) ----------
const TIMER = "pebcplan-timer";
export const timer = {
  get() { try { return JSON.parse(localStorage.getItem(TIMER) || "null"); } catch { return null; } },
  start(topic, act, node = "") { localStorage.setItem(TIMER, JSON.stringify({ start: Date.now(), topic, act, node })); },
  stop() { const t = timer.get(); localStorage.removeItem(TIMER); return t ? { ...t, min: Math.max(1, Math.round((Date.now() - t.start) / 60000)) } : null; },
};

// ---------- the timer that stays on screen ----------
// A small bar above the menu on every screen while the timer runs, the elapsed time in the browser tab's
// title, and, where the browser allows it (Chrome and Edge on a computer), a tiny window that floats above
// other apps so the timer is in view while you study from a book or another page.
let pip = null;
const pad = n => String(n).padStart(2, "0");
const clock = ms => { const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600); return h ? `${h}:${pad(Math.floor(s % 3600 / 60))}:${pad(s % 60)}` : `${pad(Math.floor(s / 60))}:${pad(s % 60)}`; };
function timerTitle(t) {
  if (!t.topic) return ({ mock: "Mock exam", review: "Mock review" })[t.act] || "Studying";
  if (t.node) return tree.index(app.blueprint || { topics: [] }).get(t.node)?.title || "Studying";
  return app.blueprint?.topics.find(x => x.id === t.topic)?.title || "Studying";
}
export function stopTimer() {
  const t = timer.stop();
  if (pip) { try { pip.close(); } catch { /* already closed */ } pip = null; }
  renderMiniTimer();
  if (!t) return;
  window.focus();
  go(`log/${t.topic || "-"}/${t.act}/${t.min}/${t.node || ""}`);
}
export function renderMiniTimer() {
  const bar = document.getElementById("mini-timer"), t = timer.get();
  const show = !!t && !!app.user && document.body.dataset.route !== "log";
  if (bar) bar.hidden = !show;
  document.body.classList.toggle("has-timer", show);
  if (!t) {
    document.title = "PEBC Plan";
    if (pip) { try { pip.close(); } catch { /* already closed */ } pip = null; }
    return;
  }
  const time = clock(Date.now() - t.start), title = timerTitle(t);
  document.title = `⏱ ${time} · PEBC Plan`;
  if (show) {
    document.getElementById("mt-title").textContent = title;
    document.getElementById("mt-time").textContent = time;
  }
  if (pip) {
    const d = pip.document;
    if (d.getElementById("t")) { d.getElementById("t").textContent = time; d.getElementById("n").textContent = title; }
  }
}
async function popOut() {
  if (pip) { try { pip.focus(); } catch { /* ignore */ } return; }
  if (!window.documentPictureInPicture) return toast("This browser can't float the timer over other windows. Chrome or Edge on a computer can. The bar stays on every screen here.");
  try {
    pip = await window.documentPictureInPicture.requestWindow({ width: 250, height: 96 });
  } catch (error) { return toast("The floating timer didn't open. Try again from the ⧉ button."); }
  const d = pip.document;
  d.head.innerHTML = `<meta charset="utf-8"><title>Study timer</title><style>
    html,body{margin:0;height:100%;font:14px system-ui,sans-serif;background:#0f2a27;color:#e8f3f1}
    body{display:grid;grid-template-columns:1fr auto;align-items:center;gap:8px;padding:10px 12px;box-sizing:border-box}
    #n{display:block;font-size:12px;opacity:.8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
    #t{font-size:30px;font-weight:700;font-variant-numeric:tabular-nums;line-height:1.1}
    button{font:inherit;font-weight:600;border:0;border-radius:8px;padding:10px 14px;background:#2bb3a3;color:#04201d;cursor:pointer}
  </style>`;
  d.body.innerHTML = `<div style="min-width:0"><span id="n"></span><span id="t">0:00</span></div><button id="s">Stop</button>`;
  d.getElementById("s").onclick = stopTimer;
  pip.addEventListener("pagehide", () => { pip = null; });
  renderMiniTimer();
}

// ---------- routing ----------
export function go(route) {
  if (location.hash === "#/" + route) render();
  else location.hash = "#/" + route;
}

export function render() {
  const route = location.hash.replace(/^#\/?/, "") || "today";
  const [name, ...args] = route.split("/");
  const nav = document.getElementById("nav");
  document.body.dataset.route = name;
  renderMiniTimer();
  nav.hidden = true;
  if (!remote.config()) return screens.connect(view());
  if (!app.user) return screens.learners(view());
  if (!app.blueprint) return screens.noContent(view());
  if (!app.state.settings.setupDone && name !== "settings") return screens.setup(view());
  nav.hidden = name === "setup";
  const tab = { topic: "topics", edit: "topics", add: "topics", day: "plan", pick: "plan", history: "progress", fixlog: "progress", checkin: "today", settings: "" }[name] ?? name;
  for (const a of nav.querySelectorAll("a")) a.classList.toggle("on", a.dataset.route === tab);
  (screens[name] || screens.today)(view(), ...args);
  if (!render.keepScroll) window.scrollTo(0, 0);
  render.keepScroll = false;
}

// ---------- boot ----------
export async function chooseLearner(profile) {
  app.user = profile.id;
  app.learner = profile;
  localStorage.setItem("pebcplan-user", JSON.stringify(profile));
  await start();
}

async function start() {
  await loadBlueprint();
  await refresh();
  render();
  await Promise.all([syncNow(), refreshProfile()]);
  render.keepScroll = true;
  render();
}

// Personal notes can be edited in the repository at any time; pick up the latest copy.
async function refreshProfile() {
  try {
    const profile = await data.loadProfile(app.user);
    if (profile && profile.id === app.user) {
      app.learner = profile;
      localStorage.setItem("pebcplan-user", JSON.stringify(profile));
    }
  } catch (error) { /* offline: keep the saved copy */ }
}

async function loadBlueprint() {
  try {
    app.base = await data.syncBlueprint();
  } catch (error) {
    app.base = await data.cachedBlueprint();
    if (!app.base) { app.contentError = error.message; return; }
    if (error.status === 0) setSync("offline", error.message);
  }
  // PEBC's published exam days are public and ship with the app, so choosing the exam day works even
  // when this device has an older cached topic list or can't reach the private repository.
  app.blueprint = app.base;
  if (!app.base.exam?.sittings?.length) {
    try {
      const dates = await (await fetch("exam-dates.json", { cache: "no-cache" })).json();
      app.base = { ...app.base, exam: { ...(app.base.exam || {}), sittings: dates.sittings, datesSource: dates.source, datesChecked: dates.checked } };
      app.blueprint = app.base;
    } catch { /* offline with no copy: the list stays empty */ }
  }
}

async function boot() {
  if ("serviceWorker" in navigator && !navigator.webdriver) navigator.serviceWorker.register("sw.js").catch(() => {});
  const fromLink = remote.configFromHash();
  if (fromLink) { remote.saveConfig(fromLink); history.replaceState(null, "", location.pathname + "#/today"); }
  window.addEventListener("hashchange", render);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden" && app.state?.pending) data.push(app.user).catch(() => {});
    if (document.visibilityState === "visible" && app.user && app.base) { refresh().then(() => { render.keepScroll = true; render(); }); }
  });
  window.addEventListener("online", () => syncNow());
  document.getElementById("mt-stop").onclick = stopTimer;
  document.getElementById("mt-pop").onclick = popOut;
  setInterval(renderMiniTimer, 1000);
  setInterval(() => { if (app.state?.pending && app.sync.state !== "busy") syncNow({ pullFirst: false }); }, 120000);
  // "#as=<id>" opens a hidden test account (it isn't in the learner list).
  const as = /[#&]as=([\w-]+)/.exec(location.hash)?.[1];
  if (as && remote.config()) {
    try {
      const profile = await data.loadProfile(as);
      if (profile && profile.id === as) {
        history.replaceState(null, "", location.pathname + "#/today");
        await chooseLearner(profile);
        return;
      }
    } catch (error) { console.error(error); }
  }
  try {
    const saved = JSON.parse(localStorage.getItem("pebcplan-user") || "null");
    if (saved && remote.config()) {
      app.user = saved.id;
      app.learner = saved;
      await start();
      return;
    }
  } catch (error) {
    console.error(error);
  }
  render();
}

document.addEventListener("DOMContentLoaded", () => {
  boot().catch(error => {
    view().innerHTML = `<section class="card"><h2>Something went wrong</h2><p>${esc(error.message)}</p><button class="btn" onclick="location.reload()">Try again</button></section>`;
  });
});
