// Screens. Each one renders from app state and records events; the plan recomputes itself.
import { app, record, go, render, toast, syncNow, chooseLearner, timer } from "./app.js";
import * as remote from "./remote.js";
import * as data from "./data.js";
import { ACTS, CONF, DIFF, LEARNED, pinKey } from "./model.js";
import { newId, cleanHours } from "./edits.js";
import { STATUS, SPLIT } from "./planner.js";
import { progress as progressOf } from "./progress.js";
import * as tree from "./tree.js";
import { FLAGS } from "./tree.js";
import { note } from "./notes.js";
import { randomId } from "./util.js";
import { esc, plural, minutesLabel, hoursLabel, pct, dayKey, addDays, weekOf, shortDate, longDate, daysBetween, untilLabel, weekday, WEEKDAYS, clamp } from "./util.js";

const greeting = () => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"; };
const topicOf = id => app.blueprint.topics.find(t => t.id === id);
const topicTitle = id => topicOf(id)?.title || id || "";
const compName = id => app.blueprint.competencies.find(c => c.id === id)?.name || id;
const ACT_LABEL = { learn: "Learn", practice: "Practise", review: "Review", mock: "Mock exam", mockreview: "Mock review" };
const nodeTitle = id => tree.index(app.blueprint).get(id)?.title || id;
const blockTitle = b => b.topic ? (b.node ? nodeTitle(b.node) : topicTitle(b.topic)) : b.act === "mock" ? "Full timed mock exam" : "Go through your mock";
const dayName = d => `${WEEKDAYS[weekday(d)]} ${shortDate(d)}`;
const NOEV = { celebrate: false };
const DEFAULT_RESOURCES = ["Textbook", "Gemini Notebook", "Pharmachieve", "CPS", "Course or video", "My notes", "Other"];
// Whatever she has saved, Pharmachieve is always on the list.
const resources = () => { const list = app.plan.set.resources || DEFAULT_RESOURCES; return list.some(r => /^pharmachieve$/i.test(r)) ? list : [...list, "Pharmachieve"]; };
let ticker = null;
const prog = () => progressOf(app.blueprint, app.state);
const hrs = min => Math.round(min / 60 * 20) / 20;          // minutes to hours, to the nearest 3 minutes
const itemName = id => { const it = tree.index(app.blueprint).get(id); return it ? it.title : topicTitle(id); };

function fitLine(plan) {
  if (plan.phase === "unset") return { cls: "warn", text: "Set your exam date to build the plan" };
  if (plan.phase === "after") return { cls: "", text: "Your exam date has passed. Set the next one in Settings." };
  if (plan.phase === "examday") return { cls: "good", text: "Exam day. You've prepared for this. Good luck!" };
  if (plan.phase === "final") return { cls: "good", text: "Final phase: mock exams and review" };
  // Framed as what the plan does about it, never as failure.
  if (plan.fit === "fits") return { cls: "good", text: "On track: everything fits" };
  return { cls: "warn", text: `${plan.fit === "tight" ? "Nearly on track" : "Lighter pass"}: ${pct(plan.depth)} of the full plan` };
}

function blockList(blocks, { actions = false, edit = false, open = 0, day = "" } = {}) {
  return `<ul class="blocks">${blocks.map(b => {
    const key = `${b.topic || ""}|${b.node || ""}|${b.act}${b.fixed ? "|fixed" : ""}`;
    const sub = [b.node ? topicTitle(b.topic) : "", b.why].filter(Boolean).join(" · ");
    return `
    <li class="block${b.fixed ? " chosen" : ""}">
      <span class="act act-${b.act}">${ACT_LABEL[b.act]}</span>
      <span class="block-main"><span class="block-title">${esc(blockTitle(b))}</span>${sub ? `<span class="block-why">${esc(sub)}</span>` : ""}</span>
      <span class="block-min">${minutesLabel(b.min)}</span>
      ${actions ? `<span class="block-actions"><button class="btn small ghost" data-timer="${esc(b.topic || "")}|${b.act}|${esc(b.node || "")}">Start</button><a class="btn small ghost" href="#/log/${esc(b.topic || "-")}/${b.act === "mockreview" ? "review" : b.act}/${Math.round(b.min)}/${esc(b.node || "")}">Log</a></span>` : ""}
      ${edit && b.topic ? `<span class="block-actions"><button class="btn small ghost" data-swap="${esc(key)}">Swap for another</button><button class="btn small ghost" data-postpone="${esc(key)}">Postpone</button><button class="btn small ghost" data-delete="${esc(key)}">Delete</button></span>` : ""}
    </li>`; }).join("")}${open ? `<li class="block open"><span class="act act-open">Open</span><span class="block-main"><span class="block-title">Unfilled time</span><span class="block-why">Nothing is planned for this time yet</span></span><span class="block-min">${minutesLabel(open)}</span>${edit ? `<span class="block-actions"><a class="btn small" href="#/pick/${esc(day)}">Fill it</a></span>` : ""}</li>` : ""}</ul>`;
}

function bindTimers(root) {
  root.querySelectorAll("[data-timer]").forEach(b => b.onclick = () => {
    const [topic, act, node] = b.dataset.timer.split("|");
    timer.start(topic || null, act === "mockreview" ? "review" : act, node || "");
    toast("Timer started. Stop it when you finish and the time is logged for you.");
    render.keepScroll = true;
    render();
  });
}

function timerCard() {
  const t = timer.get();
  if (!t) return "";
  const min = Math.floor((Date.now() - t.start) / 60000);
  return `<section class="card timer" id="timer-card">
    <p class="eyebrow">Studying now</p>
    <h2>${esc(t.topic ? (t.node ? nodeTitle(t.node) : topicTitle(t.topic)) : ACT_LABEL[t.act])}</h2>
    <p class="big-number" id="elapsed">${min < 60 ? `${min} min` : minutesLabel(min)}</p>
    <div class="actions"><button class="btn" id="stop">Stop and log</button><button class="link-btn" id="cancel-timer">Discard</button></div>
  </section>`;
}
function bindTimerCard(root) {
  const stop = root.querySelector("#stop");
  if (!stop) return;
  stop.onclick = () => { const t = timer.stop(); go(`log/${t.topic || "-"}/${t.act}/${t.min}/${t.node || ""}`); };
  root.querySelector("#cancel-timer").onclick = () => { if (confirm("Discard this timer without logging?")) { timer.stop(); render(); } };
  clearInterval(ticker);
  ticker = setInterval(() => {
    const t = timer.get(), el = document.getElementById("elapsed");
    if (!t || !el) return clearInterval(ticker);
    const min = Math.floor((Date.now() - t.start) / 60000);
    el.textContent = min < 60 ? `${min} min` : minutesLabel(min);
  }, 20000);
}

function weekDots(state) {
  const monday = weekOf(dayKey());
  return `<div class="dots">${WEEKDAYS.map((name, i) => {
    const day = addDays(monday, i), min = state.byDay[day] || 0;
    return `<span class="dot${min ? " on" : ""}${day === dayKey() ? " today" : ""}" title="${shortDate(day)}: ${minutesLabel(min)}">${name[0]}</span>`;
  }).join("")}</div>`;
}

// ---------- exam day: PEBC's published days only ----------
const sittings = () => app.blueprint.exam?.sittings || [];
const dayLabel = d => `${WEEKDAYS[weekday(d)]}, ${shortDate(d)}, ${d.slice(0, 4)}`;
const sittingOf = d => sittings().find(st => st.mcq.includes(d));
const officialFuture = () => new Set(sittings().flatMap(st => st.mcq.filter(d => d > dayKey())));

// Consecutive days are shown as one range ("Feb 16-20"); the exact day is chosen next.
function rangesOf(days) {
  const out = [];
  for (const d of days) {
    const last = out.at(-1);
    if (last && addDays(last.at(-1), 1) === d) last.push(d); else out.push([d]);
  }
  return out;
}
const rangeLabel = r => {
  const a = r[0], b = r.at(-1);
  if (r.length === 1) return `${dayLabel(a).replace(/, \d{4}$/, "")}`;
  const sameMonth = a.slice(0, 7) === b.slice(0, 7);
  return `${shortDate(a)}-${sameMonth ? Number(b.slice(8)) : shortDate(b)} (${WEEKDAYS[weekday(a)]}-${WEEKDAYS[weekday(b)]}, ${r.length} days)`;
};

function examOptions(selected) {
  const now = dayKey();
  let html = `<option value="">Choose when your exam is…</option>`;
  for (const st of sittings()) {
    const ranges = rangesOf(st.mcq.filter(d => d > now));
    if (!ranges.length) continue;
    html += `<optgroup label="${esc(`${st.name} · ${st.deadline < now ? "applications closed" : "apply by"} ${shortDate(st.deadline)}, ${st.deadline.slice(0, 4)}`)}">${ranges.map(r => `<option value="${r[0]}" data-days="${r.join(",")}"${r.includes(selected) ? " selected" : ""}>${esc(rangeLabel(r))}</option>`).join("")}</optgroup>`;
  }
  if (selected && !officialFuture().has(selected)) html += `<option value="${esc(selected)}" data-days="${esc(selected)}" selected>${dayLabel(selected)} (${selected <= now ? "date has passed" : "not one of PEBC's published days"})</option>`;
  return html;
}

function examNote(value, picking = false) {
  const ex = app.blueprint.exam || {};
  if (picking) return "Which day did you book? Choose it below.";
  if (!value) return `PEBC's published Part I (MCQ) days, checked ${ex.datesChecked ? longDate(ex.datesChecked) : "recently"}. Choose the window, then the day you booked in your PEBC account.`;
  const st = sittingOf(value);
  if (!st) return "That isn't one of PEBC's published days. Choose one from the list, or keep it if PEBC gave you a different day.";
  const closed = st.deadline < dayKey();
  return `${st.name}: ${closed ? `applications closed ${longDate(st.deadline)}. If you are already registered, this is the right list.` : `apply by ${longDate(st.deadline)}.`}`;
}

// Once the day is saved it is shown as text, and the choice only appears after "Change", so it
// can't be altered by accident. A saved date PEBC doesn't list is shown unlocked, so it can be fixed.
function examField(value, lock) {
  const locked = lock && officialFuture().has(value);
  return `${locked ? `<div class="exam-locked" id="exam-locked"><div><b>${esc(dayLabel(value))}</b><span class="muted small"> · ${esc(untilLabel(dayKey(), value))} to go</span></div>
      <button type="button" class="btn small ghost" id="change-exam">Change</button></div>` : ""}
    <div id="exam-edit"${locked ? " hidden" : ""}>
      <select id="exam-range" aria-label="Exam window">${examOptions(value)}</select>
      <div class="chips" id="exam-days" aria-label="Exam day"></div>
      <input type="hidden" id="exam" value="${esc(value)}">
    </div>
    <p class="muted small" id="exam-note">${esc(examNote(value))}</p>`;
}

function bindExamPicker(root) {
  const range = root.querySelector("#exam-range"), hidden = root.querySelector("#exam"), chips = root.querySelector("#exam-days"), note = root.querySelector("#exam-note");
  const showDays = () => {
    const days = (range.selectedOptions[0]?.dataset.days || "").split(",").filter(Boolean);
    chips.innerHTML = days.length > 1 ? days.map(d => `<button type="button" class="chip${d === hidden.value ? " on" : ""}" data-day="${d}">${WEEKDAYS[weekday(d)]} ${Number(d.slice(8))}</button>`).join("") : "";
    chips.querySelectorAll("[data-day]").forEach(b => b.onclick = () => {
      hidden.value = b.dataset.day;
      chips.querySelectorAll("[data-day]").forEach(x => x.classList.toggle("on", x === b));
      note.textContent = examNote(hidden.value);
    });
  };
  range.onchange = () => {
    const days = (range.selectedOptions[0]?.dataset.days || "").split(",").filter(Boolean);
    hidden.value = days.length === 1 ? days[0] : "";
    showDays();
    note.textContent = examNote(hidden.value, days.length > 1);
  };
  showDays();
  const change = root.querySelector("#change-exam");
  if (change) change.onclick = () => {
    root.querySelector("#exam-locked").hidden = true;
    root.querySelector("#exam-edit").hidden = false;
    note.textContent = "Changing the exam day rebuilds the whole plan. Choose the window and the day, then Save.";
    range.focus();
  };
}

// ---------- today ----------
function today(root) {
  const { plan, state, goals } = app;
  const fit = fitLine(plan);
  const t = plan.today || { blocks: [], cap: 0, logged: 0 };
  const target = (t.cap || 0) + (t.logged || 0);
  const thisWeek = weekOf(dayKey());
  const weekGoal = state.weeks[thisWeek] ?? plan.set.weekly;
  const weekDone = goals.weeks.at(-1)?.current ? goals.weeks.at(-1).logged : 0;
  const askWeek = localStorage.getItem("pebcplan-checkin") !== thisWeek && (plan.phase === "main" || plan.phase === "final");
  const next = app.badges.filter(b => !b.earned && b.progress !== null).sort((a, b) => b.progress - a.progress)[0];
  const welcome = plan.gapDays !== null && plan.gapDays >= 5;
  const lastEarned = app.badges.filter(b => b.earned).length;
  const L = app.learner, days = plan.daysLeft;
  const message = note(L, plan.phase === "examday" ? "examDay" : plan.phase === "final" && days % 2 === 0 && note(L, "finalPhase") ? "finalPhase" : "daily", { days });
  const signoff = note(L, "signoff");
  root.innerHTML = `
    <header>
      ${L.hidden ? `<p class="test-banner" id="test-banner">Test account: nothing here touches the real plan.</p>` : ""}
      <h1>${greeting()}, ${esc(L.name)}</h1>
      ${days > 0 ? `<p class="countdown" id="countdown"><b class="count">${esc(untilLabel(dayKey(), plan.set.examDate))}</b> to your exam</p>
      <p class="muted small">${plural(days, "day")} · ${esc(dayLabel(plan.set.examDate))}</p>` : ""}
      <a class="status-pill ${fit.cls}" href="#/plan">${esc(fit.text)} →</a>
    </header>
    ${message ? `<section class="card note" id="note"><p class="note-text">${esc(message)}</p>${signoff ? `<p class="note-sign">${esc(signoff)}</p>` : ""}</section>` : ""}
    ${welcome ? `<section class="card soft"><h2>Welcome back</h2><p>${esc(note(L, "welcomeBack", { days }))}</p></section>` : ""}
    ${timerCard()}
    ${plan.phase === "main" || plan.phase === "final" ? `
    <section class="card" id="today-card">
      <div class="row"><h2>Today</h2><span class="muted small">${target ? `about ${minutesLabel(target)}` : ""}</span></div>
      ${target ? `<div class="progress"><i style="width:${Math.min(100, Math.round((t.logged || 0) / target * 100))}%"></i></div>` : ""}
      ${t.blocks.length ? blockList(t.blocks, { actions: true })
        : t.logged > 0 ? `<p class="done-msg">Today's plan is done: ${minutesLabel(t.logged)} logged. ${esc(note(L, "doneToday", { days }))}</p>`
        : `<p class="muted">Rest day: nothing planned. If you study anyway, log it and the plan will use it.</p>`}
      <a class="link-btn" href="#/day/${dayKey()}">Change today's plan</a>
    </section>` : ""}
    ${plan.phase === "unset" ? `<section class="card"><p>Set your exam date and weekly hours, and the plan builds itself.</p><a class="btn" href="#/settings">Set exam date</a></section>` : ""}
    ${askWeek ? `
    <section class="card soft" id="checkin-card">
      <h2>Weekly check-in</h2>
      <p class="small">Two minutes to refine this week: the hours you really have, the time left on what you studied last week, then lock in the week if you like.</p>
      <div class="actions"><a class="btn" href="#/checkin">Start the check-in</a><button class="link-btn" id="checkin-later">Not this week</button></div>
    </section>` : ""}
    <section class="card">
      <div class="row"><h2>This week</h2><span class="small muted">${hoursLabel(weekDone)} of ${hoursLabel(weekGoal)}</span></div>
      <div class="progress"><i style="width:${weekGoal ? Math.min(100, Math.round(weekDone / weekGoal * 100)) : 100}%"></i></div>
      ${weekDots(state)}
      <p class="small">${goals.metThisWeek ? esc(note(L, "weekGoal", { seed: thisWeek, days })) : weekGoal ? `${hoursLabel(Math.max(0, weekGoal * 0.8 - weekDone))} more meets this week's goal.` : "Week off. Rest well."}
        ${goals.streak >= 2 ? ` <b>${goals.streak} weeks</b> in a row on goal.` : ""}</p>
    </section>
    ${next ? `<section class="card"><div class="row"><h2>Next milestone</h2><span class="small muted">${lastEarned} earned</span></div><p><b>${esc(next.title)}</b> · ${esc(next.detail)}</p><div class="progress"><i style="width:${Math.round(next.progress * 100)}%"></i></div></section>` : ""}
    <a class="btn big" href="#/log">Log study</a>`;
  bindTimers(root);
  bindTimerCard(root);
  const later = root.querySelector("#checkin-later");
  if (later) later.onclick = () => { localStorage.setItem("pebcplan-checkin", thisWeek); render.keepScroll = true; render(); };
}

// ---------- the weekly check-in ----------
// Average hours over the last full weeks (not this one, and not the week she started in, which was partial).
function recentWeekly(n = 3) {
  const full = app.goals.weeks.filter(w => !w.current).slice(1).slice(-n);
  return full.length ? { min: full.reduce((a, w) => a + w.logged, 0) / full.length, weeks: full.length } : null;
}

// Every topic or part she logged time on in the last `days` days, with what is left of it.
function recentItems(days = 14) {
  const since = addDays(dayKey(), -days), seen = new Map();
  for (const l of app.state.logs) {
    if (l.day < since || (l.act !== "learn" && l.act !== "practice") || !l.topic) continue;
    const id = l.node && tree.index(app.blueprint).has(l.node) ? l.node : l.topic;
    if (!tree.index(app.blueprint).has(id)) continue;
    seen.set(id, (seen.get(id) || 0) + l.min);
  }
  return [...seen.entries()].map(([id, min]) => ({ id, min, p: prog().of(id) })).filter(x => x.p.left > 0).sort((a, b) => b.min - a.min);
}

// Her week, as she will study it: everything planned from today to Sunday becomes her own choice, so new
// estimates and logged time reshape next week instead of reshuffling this one.
async function lockWeek() {
  const w = weekOf(dayKey());
  const todo = [];
  for (const d of app.plan.days.filter(x => weekOf(x.day) === w)) {
    for (const b of d.blocks) if (b.topic && !b.fixed) todo.push({ day: d.day, topic: b.topic, node: b.node || "", act: b.act, min: b.min });
  }
  for (const b of todo) {
    const pinned = app.state.pins[b.day]?.[pinKey(b.topic, b.node, b.act)]?.min || 0;
    await record("put", { ...b, min: Math.round(pinned + b.min) }, NOEV);
  }
  return todo.length;
}
const weekLocked = () => {
  const w = weekOf(dayKey());
  const days = app.plan.days.filter(x => weekOf(x.day) === w);
  return days.some(d => d.blocks.length) && days.every(d => d.blocks.every(b => b.fixed || !b.topic));
};

function checkin(root) {
  const { plan: p, state } = app;
  const w = weekOf(dayKey());
  const goal = state.weeks[w] ?? p.set.weekly;
  const avg = recentWeekly();
  const avgMin = avg ? Math.max(60, Math.round(avg.min / 30) * 30) : null;
  const choices = [...new Set([avgMin, Math.max(60, p.set.weekly - 300), p.set.weekly, p.set.weekly + 300].filter(Boolean))].sort((a, b) => a - b);
  const items = recentItems();
  const days = p.days.filter(d => weekOf(d.day) === w);
  const locked = weekLocked();
  root.innerHTML = `
    <header><a class="back" href="#/today">← Today</a><h1>Weekly check-in</h1>
      <p class="muted">Week of ${esc(longDate(w))}. The plan is a rough outline; this is where it gets refined.</p></header>
    <section class="card" id="ci-hours">
      <h2>1. How much time do you have this week?</h2>
      <p class="small muted">${avg ? `You averaged <b>${hoursLabel(avg.min)}</b> a week over the last ${plural(avg.weeks, "full week")}.` : "Plan for the week you really have."} Your usual week is ${hoursLabel(p.set.weekly)}.</p>
      <div class="chips">${choices.map(m => `<button class="chip${m === goal ? " on" : ""}" data-week="${m}">${hoursLabel(m)}${m === avgMin ? " (your average)" : ""}</button>`).join("")}
        <button class="chip${goal === 0 ? " on" : ""}" data-week="0">Week off</button></div>
    </section>
    <section class="card" id="ci-left">
      <h2>2. Is the time left still right?</h2>
      ${items.length ? `<p class="small muted">What you studied in the last two weeks and haven't finished. Change any time left that no longer feels right; the plan follows.</p>
      <ul class="takes">${items.map(x => `<li class="take"><span class="block-main"><span class="block-title">${esc(itemName(x.id))}</span>
          <span class="block-why">${x.id.includes(".") ? `${esc(topicTitle(x.id.split(".")[0]))} · ` : ""}${hoursLabel(x.p.done)} done · ${pct(x.p.cov)} covered</span></span>
          <label class="inline small">left <input type="number" min="0" max="300" step="0.25" inputmode="decimal" data-ci="${esc(x.id)}" value="${hrs(x.p.left)}" aria-label="Hours left for ${esc(itemName(x.id))}"> h</label></li>`).join("")}</ul>
      <button class="btn small" id="ci-save">Save time left</button>` : `<p class="muted small">Nothing unfinished that you studied in the last two weeks.</p>`}
    </section>
    <section class="card" id="ci-week">
      <h2>3. This week</h2>
      <div class="days">${days.map(d => `<a class="day-row${d.day === p.todayKey ? " now" : ""}" href="#/day/${d.day}"><span class="day-name"><b>${WEEKDAYS[weekday(d.day)]}</b> ${shortDate(d.day)}</span>
        <span class="day-min">${d.blocks.length ? minutesLabel(d.blocks.reduce((a, b) => a + b.min, 0)) : "rest"}</span>
        ${d.blocks.map(b => `<span class="day-line"><i class="ldot act-${b.act}"></i>${esc(blockTitle(b))}<span class="muted"> · ${minutesLabel(b.min)}</span>${b.fixed ? ` <span class="pill">your choice</span>` : ""}</span>`).join("")}</a>`).join("") || `<p class="muted small">Nothing planned this week.</p>`}</div>
      ${locked ? `<p class="small" id="ci-locked"><b>Locked in.</b> New estimates and logged time now shape next week. Tap a day to change it.</p>`
        : days.some(d => d.blocks.length) ? `<button class="btn" id="ci-lock">Lock in the rest of this week</button>
      <p class="muted small">Keeps these days as they are: what you log and the time left you give then reshape next week, not this one. You can still change any day.</p>` : ""}
    </section>
    <button class="btn big" id="ci-done">Done</button>`;
  root.querySelectorAll("[data-week]").forEach(b => b.onclick = async () => {
    await record("week", { w, min: +b.dataset.week }, NOEV);
    toast(+b.dataset.week ? `Planned ${hoursLabel(+b.dataset.week)} this week.` : "Week off. The plan moves around it.");
    render.keepScroll = true; render();
  });
  const save = root.querySelector("#ci-save");
  if (save) save.onclick = async () => {
    let n = 0;
    for (const input of root.querySelectorAll("[data-ci]")) {
      const id = input.dataset.ci, min = Math.round(Math.max(0, +input.value || 0) * 60);
      if (input.value === "" || Math.abs(min - prog().of(id).left) < 5) continue;
      await record("left", { item: id, min }, NOEV);
      n++;
    }
    toast(n ? `Saved ${plural(n, "new estimate")}. The plan has been rebuilt.` : "Nothing changed.");
    render.keepScroll = true; render();
  };
  const lock = root.querySelector("#ci-lock");
  if (lock) lock.onclick = async () => {
    lock.disabled = true;
    const n = await lockWeek();
    toast(n ? "This week is locked in." : "Nothing to lock in.");
    render.keepScroll = true; render();
  };
  root.querySelector("#ci-done").onclick = () => { localStorage.setItem("pebcplan-checkin", w); go("today"); };
}

// ---------- topics checklist: topics, subtopics, sub-subtopics ----------
// pick = rows are selectable (radio); edit = pencil buttons, add buttons and PEBC's own statements;
// otherwise top-level rows open the topic page. "planned" shows when each item is next scheduled
// (after `after`, or from today).
const pebcNotice = () => `This comes straight from PEBC's blueprint (${app.blueprint.pebc?.version || "current version"}), so it can't be edited. Your own topics and parts can sit beside it.`;

function checklist({ pick = false, edit = false, selected = "", after = null } = {}) {
  const bp = app.blueprint, ix = tree.index(bp), p = app.plan;
  const planned = {};
  for (const d of p.days || []) {
    if (after ? d.day <= after : d.day < p.todayKey) continue;
    for (const b of d.blocks) for (const key of [b.topic, b.node]) if (key && !(key in planned)) planned[key] = d.day;
  }
  const open = new Set();
  for (let at = ix.get(selected)?.parent; at; at = ix.get(at).parent) open.add(at);
  if (selected && ix.get(selected)?.children.length) open.add(selected);
  const item = id => {
    const it = ix.get(id), view = p.views[it.topic], top = it.depth === 0;
    const sm = tree.summary(bp, app.state, id, top ? view : null);
    const meta = [sm.hasParts ? `${sm.covered} of ${sm.parts} parts covered` : "", sm.done > 0 && sm.left > 0 ? `${hoursLabel(sm.left)} left` : "", planned[id] ? `planned ${shortDate(planned[id])}` : "",
      top && view.acc !== null ? `${pct(view.acc)} on questions` : "", top && view.nextReview ? `review ${view.nextReview <= p.todayKey ? "due" : shortDate(view.nextReview)}` : "",
      top && view.skip ? "left out of the plan" : ""].filter(Boolean).join(" · ");
    const mine = it.custom ? ` <span class="pill">yours</span>` : it.edited ? ` <span class="pill">edited</span>` : "";
    const label = `<span class="cl-title">${esc(it.title)}${mine}</span><span class="pill f-${sm.flag}">${FLAGS[sm.flag]}</span>
      <span class="bar"><i style="width:${Math.round(sm.cov * 100)}%"></i></span><span class="cl-pct">${pct(sm.cov)}</span>${meta ? `<span class="cl-meta">${esc(meta)}</span>` : ""}`;
    const body = pick ? `<label class="cl-row"><input type="radio" name="item" value="${id}"${selected === id ? " checked" : ""}>${label}</label>`
      : top ? `<a class="cl-row" href="#/topic/${id}">${label}</a>` : `<div class="cl-row">${label}</div>`;
    const isOpen = open.has(id);
    return `<div class="cl-item depth-${it.depth}${top ? " cl-top" : ""}" data-id="${id}"><div class="cl-line">${it.children.length
      ? `<button type="button" class="cl-toggle" data-toggle="${id}" aria-expanded="${isOpen}" aria-label="Parts of ${esc(it.title)}">${isOpen ? "▾" : "▸"}</button>` : `<span class="cl-toggle gap"></span>`}${body}${edit
      ? `<button type="button" class="cl-edit" data-edit="${id}" aria-label="Edit ${esc(it.title)}">✎</button>` : ""}</div>
      ${it.children.length ? `<div class="cl-kids"${isOpen ? "" : " hidden"}>${it.children.map(c => item(c.id)).join("")}</div>` : ""}</div>`;
  };
  return bp.competencies.map(c => {
    const official = (bp.pebc?.domains || []).find(d => d.competency === c.id);
    return `<div class="group"><h3>${esc(c.name)} <span class="muted small">· ${pct(c.mcq)} of the exam</span>${edit
      ? ` <button type="button" class="lock" data-locked aria-label="Why can't I edit ${esc(c.name)}?">🔒</button>` : ""}</h3>
    ${bp.topics.filter(t => t.competency === c.id).map(t => item(t.id)).join("")}
    ${edit ? `<button type="button" class="link-btn" data-add-topic="${c.id}">+ Add a topic to ${esc(c.name)}</button>
      ${official ? `<details class="pebc"><summary>PEBC's own statements for this competency <span class="pill">PEBC</span></summary>
        <ul class="pebc-list">${official.statements.map(st => `<li><span class="pebc-code">${esc(st.code)}</span><span>${esc(st.text)}</span><button type="button" class="lock" data-locked aria-label="Why can't I edit ${esc(st.code)}?">🔒</button></li>`).join("")}</ul></details>` : ""}
      <p class="notice pebc-notice" role="status" hidden></p>` : ""}</div>`;
  }).join("");
}

function bindChecklist(root) {
  root.querySelectorAll("[data-toggle]").forEach(b => b.onclick = () => {
    const kids = b.closest(".cl-item").querySelector(":scope > .cl-kids");
    kids.hidden = !kids.hidden;
    b.setAttribute("aria-expanded", String(!kids.hidden));
    b.textContent = kids.hidden ? "▸" : "▾";
  });
  root.querySelectorAll("[data-edit]").forEach(b => b.onclick = () => go(`edit/${b.dataset.edit}`));
  root.querySelectorAll("[data-add-topic]").forEach(b => b.onclick = () => go(`add/comp:${b.dataset.addTopic}`));
  root.querySelectorAll("[data-locked]").forEach(b => b.onclick = () => {
    const note = b.closest(".group").querySelector(".pebc-notice");
    note.textContent = pebcNotice();
    note.hidden = false;
    note.scrollIntoView({ block: "nearest" });
  });
}

// ---------- the Topics tab ----------
function topicsScreen(root) {
  const hidden = app.blueprint.hidden || [];
  root.innerHTML = `
    <header><h1>Topics checklist</h1>
      <p class="muted">Everything you're studying, by PEBC competency, with how much you've covered. Tap a topic to open it, or ✎ to edit it or add parts. Every change rebuilds your plan.</p></header>
    <section class="card topics" id="checklist">${checklist({ edit: true })}</section>
    ${hidden.length ? `<section class="card" id="hidden-items"><h2>Hidden by you</h2>
      <ul class="parts">${hidden.map(h => `<li class="part"><span class="part-title">${esc(h.title)} <span class="muted small">· ${esc(topicTitle(h.topic))}</span></span><button class="btn small ghost" data-restore="${esc(h.id)}">Bring back</button></li>`).join("")}</ul></section>` : ""}`;
  bindChecklist(root);
  root.querySelectorAll("[data-restore]").forEach(b => b.onclick = async () => {
    await record("item", { op: "edit", item: b.dataset.restore, hide: null }, NOEV);
    toast("Brought back. Your plan has been rebuilt.");
    render.keepScroll = true; render();
  });
}

// ---------- time for a topic or part ----------
// Coverage is hours done out of hours needed. She can change the time left, or the time from start to
// finish, at any point; the other figure follows. For a topic or part with parts, her figure is shared
// out over its parts in proportion to their time left.
function timeCard(id) {
  const it = tree.index(app.blueprint).get(id), p = prog().of(id);
  return `<section class="card" id="time-card">
    <h2>Time</h2>
    <div class="stats">
      <div><b>${hrs(p.done)} h</b><span>done${p.known >= 1 ? `, ${hrs(p.known)} h of it known before` : ""}</span></div>
      <div><b>${hrs(p.left)} h</b><span>left</span></div>
      <div><b>${pct(p.cov)}</b><span>covered</span></div>
    </div>
    <div class="inline">
      <label class="field">Time left (h) <input type="number" id="t-left" min="0" max="300" step="0.25" inputmode="decimal" value="${hrs(p.left)}"></label>
      <label class="field">Start to finish (h) <input type="number" id="t-total" min="0" max="400" step="0.25" inputmode="decimal" value="${hrs(p.total)}"></label>
    </div>
    <button class="btn small" id="save-time">Save time</button>
    <p class="muted small">Change either figure whenever your sense of the time changes, even after logging sessions; the other follows${it.children.length ? ", and it is shared out over the parts by their time left" : ""}. First estimate: ${hoursLabel(p.est)}.</p>
  </section>`;
}

function bindTimeCard(root, id) {
  const p = prog().of(id), L = root.querySelector("#t-left"), T = root.querySelector("#t-total");
  if (!L) return;
  let fromTotal = false;      // the figure she typed last is the one saved exactly
  L.oninput = () => { fromTotal = false; T.value = hrs(p.done + Math.max(0, +L.value || 0) * 60); };
  T.oninput = () => { fromTotal = true; L.value = hrs(Math.max(0, (+T.value || 0) * 60 - p.done)); };
  root.querySelector("#save-time").onclick = async () => {
    const input = fromTotal ? T : L;
    if (input.value === "" || !(+input.value >= 0)) return toast("Enter the hours as a number.");
    const min = fromTotal ? Math.max(0, Math.round(+T.value * 60 - p.done)) : Math.round(+L.value * 60);
    if (Math.abs(min - p.left) < 1) return toast("Nothing changed.");
    await record("left", { item: id, min }, NOEV);
    const now = prog().of(id);
    toast(`Saved: ${hoursLabel(now.left)} left, ${pct(now.cov)} covered. The plan has been rebuilt.`);
    render.keepScroll = true; render();
  };
}

// ---------- edit one topic or part ----------
function editScreen(root, id) {
  const ix = tree.index(app.blueprint), it = ix.get(id);
  if (!it) return go("topics");
  const top = it.depth === 0, v = app.plan.views[it.topic], parts = it.children.length;
  const origin = it.custom ? "Added by you." : "From the study plan. PEBC doesn't publish topics below its six competencies, so you can reshape this.";
  root.innerHTML = `
    <header><a class="back" href="#/topics">← Topics</a><h1>Edit ${top ? "topic" : "part"}</h1><p class="muted">${esc(origin)}</p></header>
    <section class="card">
      <label class="field">Title <input id="title" maxlength="80" value="${esc(it.title)}"></label>
      <label class="field">What it covers <textarea id="scope" rows="3" maxlength="300">${esc(it.scope)}</textarea></label>
      <div class="actions"><button class="btn" id="save">Save</button>${it.edited ? `<button class="btn ghost" id="undo">Undo my changes</button>` : ""}</div>
    </section>
    ${timeCard(id)}
    <section class="card">
      <h2>Parts</h2>
      <p class="muted small">${parts ? `${plural(parts, "part")} under this.` : "No parts yet."} Break it down further to track it in smaller steps. Its hours then add up from the parts.</p>
      <a class="btn small" href="#/add/${esc(id)}">Add a part</a>
    </section>
    <section class="card">
      <h2>${top && !it.custom ? "Leave it out" : "Remove"}</h2>
      ${top && !it.custom ? `<p class="muted small">${v.skip ? "It is out of your plan right now." : "Its time goes to the other topics."}</p>
        <button class="btn small ghost" id="skip">${v.skip ? "Put it back in the plan" : "Leave it out of my plan"}</button>`
      : it.custom ? `<p class="muted small">Deletes what you added${parts ? ", with its parts" : ""}. Study you logged against it stays in your history.</p><button class="btn small danger" id="delete">Delete</button>`
      : `<p class="muted small">Hides it from your plan and checklist. You can bring it back from the Topics tab.</p><button class="btn small ghost" id="hide">Hide it</button>`}
    </section>`;
  const $ = sel => root.querySelector(sel);
  const done = message => { toast(message); go("topics"); };
  bindTimeCard(root, id);
  $("#save").onclick = async () => {
    const title = $("#title").value.trim().slice(0, 80), scope = $("#scope").value.trim().slice(0, 300);
    if (!title) return toast("Give it a title.");
    const fields = { op: "edit", item: id };
    if (title !== it.title) fields.title = title;
    if (scope !== it.scope) fields.scope = scope;
    if (Object.keys(fields).length === 2) return toast("Nothing changed.");
    await record("item", fields, NOEV);
    done("Saved.");
  };
  const undo = $("#undo");
  if (undo) undo.onclick = async () => { await record("item", { op: "edit", item: id, title: null, scope: null, hours: null }, NOEV); done("Back to the original. Your plan has been rebuilt."); };
  const skip = $("#skip");
  if (skip) skip.onclick = async () => { await record("topic", { topic: id, skip: !v.skip }, NOEV); done(v.skip ? "Back in your plan." : "Left out. Its time goes to the other topics."); };
  const hide = $("#hide");
  if (hide) hide.onclick = async () => { if (!confirm(`Hide "${it.title}" from your plan?`)) return; await record("item", { op: "edit", item: id, hide: true }, NOEV); done("Hidden. Your plan has been rebuilt."); };
  const del = $("#delete");
  if (del) del.onclick = async () => { if (!confirm(`Delete "${it.title}"${parts ? " and its parts" : ""}?`)) return; await record("item", { op: "del", item: id }, NOEV); done("Deleted. Your plan has been rebuilt."); };
}

// ---------- add a topic or a part ----------
function addScreen(root, parentArg) {
  const bp = app.blueprint, ix = tree.index(bp);
  const comp = parentArg?.startsWith("comp:") ? bp.competencies.find(c => c.id === parentArg.slice(5)) : null;
  const parent = comp ? null : ix.get(parentArg);
  if (!comp && !parent) return go("topics");
  root.innerHTML = `
    <header><a class="back" href="#/topics">← Topics</a><h1>${comp ? "Add a topic" : "Add a part"}</h1>
      <p class="muted">${comp ? `Under ${esc(comp.name)}.` : `Under ${esc(parent.title)}.`} It joins your plan right away.</p></header>
    <section class="card">
      <label class="field">Title <input id="title" maxlength="80" placeholder="${comp ? "e.g. Dental and oral health" : "e.g. Drug interactions"}"></label>
      <label class="field">What it covers <span class="muted small">(optional)</span> <textarea id="scope" rows="3" maxlength="300"></textarea></label>
      <label class="field">Hours to study it (a first estimate) <input type="number" id="hours" min="0.5" max="60" step="0.5" value="${comp ? 4 : 1}"></label>
      <p class="muted small">${comp ? "A new topic adds this time to your plan." : "Adding a part adds its hours to the topic."} You can change it at any time, even after logging sessions.</p>
      <button class="btn big" id="save">Add</button>
    </section>`;
  root.querySelector("#save").onclick = async () => {
    const title = root.querySelector("#title").value.trim().slice(0, 80);
    if (!title) return toast("Give it a title.");
    const id = newId(parent?.id || null, randomId);
    await record("item", { op: "add", item: id, parent: parent?.id || null, comp: comp?.id || null, title, scope: root.querySelector("#scope").value.trim().slice(0, 300),
      hours: cleanHours(root.querySelector("#hours").value, comp ? 4 : 1) }, NOEV);
    toast("Added. Your plan has been rebuilt.");
    go("topics");
  };
}

// ---------- plan ----------
function plan(root) {
  const { plan: p, blueprint, state } = app;
  const fit = fitLine(p);
  const weekly = p.set.weekly;
  let verdict = "";
  if (p.phase === "main" || p.phase === "final") {
    const finish = p.finishDay ? `First pass of everything done by about <b>${shortDate(p.finishDay)}</b>.` : "";
    if (p.fit === "fits") verdict = `<p>All topics fit at ${hoursLabel(weekly)} a week, with about ${hoursLabel(p.spare)} to spare. Spare time goes to extra practice on weaker, heavier topics.</p><p class="small">${finish}</p>`;
    else verdict = `<p>At ${hoursLabel(weekly)} a week, each topic gets about a <b>${pct(p.depth)}</b> pass: less reading time, the same coverage.</p>
      ${p.skipped.length ? `<p class="small">Left for last, as the smallest shares of the exam: ${p.skipped.map(id => esc(topicTitle(id))).join(", ")}.</p>` : ""}
      <p class="small">To cover everything fully you'd need about <b>${hoursLabel(Math.ceil(p.weeklyForFull / 30) * 30)}</b> a week.</p>`;
    const avg = recentWeekly();
    if (avg && Math.abs(avg.min - weekly) >= weekly * 0.1 && p.needed > 0) {
      const depthAt = Math.min(1, p.usable * avg.min / weekly / p.needed);
      verdict += `<p class="small" id="real-hours">Your last ${plural(avg.weeks, "full week")} averaged <b>${hoursLabel(avg.min)}</b> a week. At that pace ${depthAt >= 1 ? "everything still fits." : `each topic would get about a <b>${pct(depthAt)}</b> pass.`}</p>`;
    }
  }
  const pace = p.pace, scale = pace.scale, suggested = Math.round(pace.ratio * 20) / 20;
  const paceChoices = [...new Set([1, 1.25, 1.5, 2, pace.parts && Math.abs(suggested - 1) >= 0.1 ? suggested : null, scale].filter(Boolean))].sort((a, b) => a - b);
  const paceCard = `<section class="card" id="pace">
      <h2>Estimates</h2>
      <p class="small">${pace.parts ? `The parts you've studied and re-estimated are taking about <b>${paceWords(pace.ratio)}</b> (from ${plural(pace.parts, "part")}).` : "Estimates start from the study plan. They change as you tell the app how much time is left when you log a session."}
        Parts you haven't started are planned at <b>${scale === 1 ? "their first estimate" : `×${scale} their first estimate`}</b>.</p>
      ${pace.parts || scale !== 1 ? `<div class="chips">${paceChoices.map(x => `<button class="chip${Math.abs(x - scale) < 0.001 ? " on" : ""}" data-scale="${x}">×${x}${pace.parts && Math.abs(x - suggested) < 0.001 && x !== 1 ? " (your pace)" : ""}</button>`).join("")}</div>
      <p class="muted small">Your choice. It only changes parts you haven't started; what you've said about the others stays.</p>` : ""}
    </section>`;
  // A later week as a rough outline: each topic and activity with its hours.
  const outline = wk => wk.blocks.map(b => ({ act: b.act, title: b.topic ? topicTitle(b.topic) : blockTitle(b), min: b.min }));
  const mainDays = p.finalStart ? Math.max(0, daysBetween(p.todayKey, p.finalStart)) : 0;
  const finalDays = p.finalStart ? p.daysLeft - mainDays : 0;
  const dayRows = wk => p.days.filter(d => weekOf(d.day) === wk.w).map(d => {
    const total = d.blocks.reduce((sum, b) => sum + b.min, 0);
    return `<a class="day-row${d.day === p.todayKey ? " now" : ""}${d.mock ? " mock" : ""}" href="#/day/${d.day}">
      <span class="day-name"><b>${WEEKDAYS[weekday(d.day)]}</b> ${shortDate(d.day)}${d.day === p.todayKey ? " · today" : ""}</span>
      <span class="day-min">${total ? minutesLabel(total) : "rest"}</span>
      ${d.blocks.map(b => `<span class="day-line"><i class="ldot act-${b.act}"></i>${esc(blockTitle(b))}<span class="muted"> · ${minutesLabel(b.min)}</span>${b.fixed ? ` <span class="pill">your choice</span>` : ""}</span>`).join("")}
    </a>`;
  }).join("");
  root.innerHTML = `
    <header><h1>Your plan</h1>
      <p class="muted">${p.set.examDate ? `Exam ${esc(longDate(p.set.examDate))}` : "No exam date yet"}</p></header>
    <section class="card" id="verdict">
      <p class="verdict ${fit.cls}">${esc(fit.text)}</p>
      ${verdict}
      ${p.finalStart && p.daysLeft > 0 ? `
      <div class="phases" aria-label="Plan phases">
        ${mainDays ? `<span class="ph-main" style="flex:${mainDays}">Learn and practise</span>` : ""}
        ${finalDays ? `<span class="ph-final" style="flex:${finalDays}" title="Mock exams and final review">${finalDays / (mainDays + finalDays) > 0.3 ? "Mocks and review" : "Final"}</span>` : ""}
      </div>
      <p class="small muted">${mainDays ? `Learn and practise until ${shortDate(addDays(p.finalStart, -1))}, then ${p.mocks ? `${plural(p.mocks, "mock exam")} and ` : ""}final review from ${shortDate(p.finalStart)}.` : `Final phase: ${p.mocks ? `${plural(p.mocks, "mock exam")} and ` : ""}review.`} Exam ${shortDate(p.set.examDate)}.</p>` : ""}
      <h3 class="section-title">Weekly hours</h3>
      <div class="chips">${[300, 450, 600, 900, 1200, 1500, 1800].map(m => `<button class="chip${m === weekly ? " on" : ""}" data-weekly="${m}">${hoursLabel(m)}</button>`).join("")}</div>
      <p class="small muted">Your usual week. To change just one week, use the week's own button below or the <a href="#/checkin">weekly check-in</a>.</p>
    </section>
    ${paceCard}
    ${p.weeks.length ? `<h2 class="section-title">Week by week</h2>
    ${p.weeks.map((wk, i) => `
      <details class="card week-card${wk.final ? " final" : ""}" ${i < 2 ? "open" : ""} data-w="${wk.w}">
        <summary><span class="row"><b>${i === 0 ? "This week" : i === 1 ? "Next week" : `Week of ${shortDate(wk.w)}`}${wk.final ? ` <span class="pill warn">Final phase</span>` : ""}</b>
          <span class="small muted">${i === 0 && wk.logged ? `${hoursLabel(wk.logged)} done · ` : ""}${hoursLabel(wk.planned)} planned</span></span></summary>
        ${wk.blocks.length ? "" : `<p class="muted small">Nothing planned${wk.goal === 0 ? ": week off" : ""}.</p>`}
        ${i < 2 ? `<div class="days">${dayRows(wk)}</div>` : `${wk.blocks.length ? `<ul class="outline">${outline(wk).map(o => `<li><i class="ldot act-${o.act}"></i>${esc(ACT_LABEL[o.act])} · ${esc(o.title)}<span class="muted"> · ${hoursLabel(o.min)}</span></li>`).join("")}</ul>` : ""}
          <details class="week-days"><summary class="small">Day by day</summary><div class="days">${dayRows(wk)}</div></details>`}
        <div class="chips small-chips"><span class="small muted">This week only:</span>
          ${[0, Math.round(weekly / 2), weekly, weekly + 300].map(m => `<button class="chip${(state.weeks[wk.w] ?? weekly) === m ? " on" : ""}" data-wk="${wk.w}" data-min="${m}">${m ? hoursLabel(m) : "Off"}</button>`).join("")}</div>
      </details>`).join("")}` : ""}
    ${p.weeks.length ? `<section class="card exam-row"><b>${esc(longDate(p.set.examDate))}</b> · exam day. <button class="link-btn" id="schedule-csv">Download the whole schedule (CSV)</button></section>` : ""}
    <section class="card" id="to-topics"><div class="row"><h2>Topics checklist</h2><a class="btn small ghost" href="#/topics">Open</a></div>
      <p class="muted small">Every topic and its parts, with how much you've covered. Edit them there and this plan follows. To change a single day, open it from the weeks above.</p></section>`;
  const csv = root.querySelector("#schedule-csv");
  if (csv) csv.onclick = () => {
    const cell = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = [["date", "weekday", "activity", "topic", "part", "minutes", "note"]];
    for (const d of p.days) for (const b of d.blocks) rows.push([d.day, WEEKDAYS[weekday(d.day)], ACT_LABEL[b.act], b.topic ? topicTitle(b.topic) : blockTitle(b), b.node ? nodeTitle(b.node) : "", b.min, b.why]);
    download(`pebc-schedule-${dayKey()}.csv`, rows.map(r => r.map(cell).join(",")).join("\r\n"), "text/csv");
  };
  root.querySelectorAll("[data-weekly]").forEach(b => b.onclick = async () => { await record("set", { key: "weeklyMinutes", val: +b.dataset.weekly }); render.keepScroll = true; render(); });
  root.querySelectorAll("[data-scale]").forEach(b => b.onclick = async () => {
    await record("set", { key: "paceScale", val: +b.dataset.scale }, NOEV);
    toast(+b.dataset.scale === 1 ? "Parts you haven't started are back to their first estimates." : `Parts you haven't started are now planned at ×${+b.dataset.scale}.`);
    render.keepScroll = true; render();
  });
  root.querySelectorAll("[data-wk]").forEach(b => b.onclick = async () => { await record("week", { w: b.dataset.wk, min: +b.dataset.min }); render.keepScroll = true; render(); });
}

// ---------- topic ----------
function paceWords(ratio) {
  return ratio >= 1 ? `${ratio.toFixed(1)}× their first estimates` : `${Math.round((1 - ratio) * 100)}% less time than first estimated`;
}

function estimateText(t, v) {
  const parts = [`${hoursLabel(v.spent)} studied`, v.known >= 1 ? `${hoursLabel(v.known)} known before` : "", `${hoursLabel(v.left)} left`].filter(Boolean).join(" + ");
  return `About <b>${hoursLabel(v.planned)}</b> from start to finish: ${parts}. The study plan's first estimate was ${hoursLabel(v.first)}.`;
}

function partsCard(t, v) {
  const bp = app.blueprint;
  if (!tree.hasParts(bp, t.id)) return "";
  const sm = tree.summary(bp, app.state, t.id, v);
  const nearest = c => [0, 0.5, 1].reduce((a, b) => (Math.abs(b - c) < Math.abs(a - c) ? b : a));
  return `<section class="card" id="parts">
    <h2>Parts of this topic</h2>
    <p class="muted small">${sm.covered} of ${sm.parts} parts covered. Coverage is hours done out of hours needed, part by part. Tap ✎ to change a part's time left; Covered marks it finished (or already known, if you haven't studied it here).</p>
    <ul class="parts">${tree.descendants(bp, t.id).map(it => {
      const s = tree.summary(bp, app.state, it.id), leaf = !it.children.length, now = nearest(s.cov);
      const hours = `<span class="part-hours small muted">${s.done > 0 ? `${hoursLabel(s.done)} of ${hoursLabel(s.total)}` : `${hoursLabel(s.total)}`}</span>`;
      return `<li class="part depth-${it.depth}"><span class="part-title">${esc(it.title)}</span><span class="pill f-${s.flag}">${FLAGS[s.flag]}</span>
        <span class="part-meta">${hours}<a class="cl-edit" href="#/edit/${it.id}" aria-label="Time and details for ${esc(it.title)}">✎</a></span>
        ${leaf ? `<span class="seg mini" data-part="${it.id}">${[[0, "Not yet"], [0.5, "Partly"], [1, "Covered"]].map(([c, l]) => `<button data-c="${c}" class="${c === now ? "on" : ""}">${l}</button>`).join("")}</span>`
          : `<span class="small muted">${s.covered}/${s.parts} · ${pct(s.cov)} <button class="link-btn" data-all="${it.id}">Mark all covered</button></span>`}</li>`;
    }).join("")}</ul></section>`;
}

function topic(root, id) {
  const t = topicOf(id);
  if (!t) return go("plan");
  const v = app.plan.views[id];
  const logs = app.state.logs.filter(l => l.topic === id);
  const next = v.learned ? (v.left > 0 ? "practice" : "review") : v.learnLeft > 0 ? "learn" : "practice";
  root.innerHTML = `
    <header><a class="back" href="#/plan">← Plan</a><h1>${esc(t.title)}</h1>
      <p class="muted">${esc(compName(t.competency))} · about ${pct(t.weight)} of the exam</p></header>
    <section class="card">
      <div class="stats">
        <div><b>${pct(v.cov)}</b><span>covered</span></div>
        <div><b>${v.acc !== null ? pct(v.acc) : "–"}</b><span>${v.totalQ ? `on ${v.q} recent questions` : "no questions yet"}</span></div>
        <div><b>${hoursLabel(v.done)}</b><span>of about ${hoursLabel(v.planned)}</span></div>
      </div>
      <p><span class="pill s-${v.status}">${STATUS[v.status]}</span>
        ${v.nextReview ? ` Next review ${v.nextReview <= app.plan.todayKey ? "<b>due now</b>" : shortDate(v.nextReview)}.` : ""}</p>
      <div class="actions"><a class="btn" href="#/log/${id}/${next}">Log study</a>
        <button class="btn ghost" data-timer="${id}|${next}">Start timer</button></div>
    </section>
    ${timeCard(id)}
    ${partsCard(t, v)}
    <section class="card">
      <h2>How do you feel about it?</h2>
      <div class="seg" id="conf">${[1, 2, 3, 4].map(c => `<button data-conf="${c}" class="${v.conf === c ? "on" : ""}">${CONF[c]}</button>`).join("")}</div>
      <p class="muted small">Used until there are enough practice questions to go on.</p>
    </section>
    <section class="card">
      <h2>Planning</h2>
      <p id="estimate">${estimateText(t, v)}</p>
      <p class="muted small">The first ${pct(SPLIT.learn)} of a topic's time is planned as learning and the rest as practice questions. Covered (${pct(LEARNED)} of its hours) brings spaced reviews.</p>
      <div class="actions">
        <button class="btn small ${v.pin ? "" : "ghost"}" id="pin">${v.pin ? "Next up ✓" : "Do this next"}</button>
        <button class="btn small ghost" id="skip">${v.skip ? "Put back in the plan" : "Leave out of the plan"}</button>
      </div>
      <p class="muted small">${esc(t.scope || "")}</p>
    </section>
    <section class="card">
      <h2>Sessions</h2>
      ${logs.length ? historyList(logs.slice(0, 20), false) : `<p class="muted">Nothing logged for this topic yet.</p>`}
    </section>`;
  bindTimers(root);
  bindTimeCard(root, id);
  const topicEvent = async (fields, message) => { await record("topic", { topic: id, ...fields }); if (message) toast(message); render.keepScroll = true; render(); };
  root.querySelectorAll("[data-conf]").forEach(b => b.onclick = () => topicEvent({ conf: +b.dataset.conf }));
  root.querySelectorAll("[data-part] button").forEach(b => b.onclick = async () => {
    await record("topic", { topic: b.parentElement.dataset.part, cov: +b.dataset.c });
    render.keepScroll = true; render();
  });
  root.querySelectorAll("[data-all]").forEach(b => b.onclick = async () => {
    await record("topic", { topic: b.dataset.all, cov: 1 }, NOEV);
    toast("Marked as covered.");
    render.keepScroll = true; render();
  });
  root.querySelector("#pin").onclick = () => topicEvent({ pin: !v.pin }, v.pin ? "" : "This topic comes next in the plan.");
  root.querySelector("#skip").onclick = () => topicEvent({ skip: !v.skip }, v.skip ? "Back in the plan." : "Left out. Its time goes to the other topics.");
}

// ---------- log ----------
function log(root, topicArg, actArg, minArg, nodeArg) {
  const s = { day: dayKey(), act: ACTS[actArg] ? actArg : "learn", topic: topicArg && topicOf(topicArg) ? topicArg : (app.plan.today?.blocks?.find(b => b.topic)?.topic || "T01"),
    min: +minArg > 0 ? +minArg : 30, leftTouched: false, left: 0, conf: null, srcs: [], diff: null, node: "" };
  const ix = tree.index(app.blueprint);
  if (nodeArg && ix.get(nodeArg)?.topic === s.topic && nodeArg !== s.topic) s.node = nodeArg;
  if (s.act === "mock" && !(+minArg > 0)) s.min = 270;
  const options = app.blueprint.competencies.map(c => `<optgroup label="${esc(c.name)}">${app.blueprint.topics.filter(t => t.competency === c.id).map(t => `<option value="${t.id}">${esc(t.title)}</option>`).join("")}</optgroup>`).join("");
  root.innerHTML = `
    <header><h1>Log study</h1></header>
    <section class="card log-form">
      <div class="seg" id="day"><button data-day="${dayKey()}" class="on">Today</button><button data-day="${addDays(dayKey(), -1)}">Yesterday</button><button data-day="other">Earlier</button></div>
      <input type="date" id="day-other" hidden max="${dayKey()}">
      <h3 class="section-title">What did you do?</h3>
      <div class="seg" id="act">${Object.entries(ACTS).map(([k, a]) => `<button data-act="${k}">${a.verb}</button>`).join("")}</div>
      <p class="muted small" id="act-detail"></p>
      <label class="field" id="topic-field">Topic <select id="topic">${options}</select></label>
      <label class="field" id="node-field" hidden>Which part? <select id="node"></select></label>
      <label class="field" id="mock-field" hidden>Which mock? <input id="mock-name" list="mock-names" placeholder="e.g. PEBC sample exam"></label>
      <datalist id="mock-names"><option>PEBC sample exam</option><option>Pharmachieve mock</option><option>Practice exam</option></datalist>
      <h3 class="section-title">How long?</h3>
      <div class="chips" id="mins">${[15, 30, 45, 60, 90, 120, 180, 270].map(m => `<button class="chip" data-min="${m}">${minutesLabel(m)}</button>`).join("")}</div>
      <label class="field">Minutes <input type="number" id="min" min="1" max="720" value="${s.min}"></label>
      <div id="q-field" hidden>
        <h3 class="section-title">Questions <span class="muted small">(optional, but it sharpens the plan)</span></h3>
        <div class="inline"><label class="field">Done <input type="number" id="q" min="0" max="2000" inputmode="numeric"></label>
          <label class="field">Correct <input type="number" id="ok" min="0" max="2000" inputmode="numeric"></label>
          <label class="field" id="pct-field" hidden>or score % <input type="number" id="pct" min="0" max="100" inputmode="numeric"></label></div>
      </div>
      <div id="left-field">
        <h3 class="section-title">How much more time to finish <span id="left-name"></span>?</h3>
        <div class="chips" id="lefts">${[[0, "Done"], [15, "15 min"], [30, "30 min"], [60, "1 h"], [120, "2 h"], [180, "3 h"], [300, "5 h"], [480, "8 h"]].map(([m, l]) => `<button class="chip" data-left="${m}">${l}</button>`).join("")}</div>
        <label class="field">Hours left <input type="number" id="left" min="0" max="300" step="0.25" inputmode="decimal"></label>
        <p class="small" id="left-line"></p>
        <p class="muted small">Your best guess after this session, including the practice questions you want to do on it. It sets how much is covered and refines the plan; you can change it any time.</p>
      </div>
      <div id="conf-field">
        <h3 class="section-title">How do you feel about this topic now?</h3>
        <div class="seg" id="conf">${[1, 2, 3, 4].map(c => `<button data-conf="${c}">${CONF[c]}</button>`).join("")}</div>
      </div>
      <div id="diff-field">
        <h3 class="section-title">How hard was it? <span class="muted small">(optional)</span></h3>
        <div class="seg" id="diff">${[1, 2, 3, 4].map(c => `<button data-diff="${c}">${DIFF[c]}</button>`).join("")}</div>
      </div>
      <h3 class="section-title">Tools used <span class="muted small">(pick any that you used)</span></h3>
      <div class="chips" id="src">${resources().map(r => `<button class="chip" data-src="${esc(r)}">${esc(r)}</button>`).join("")}</div>
      <label class="field">Note <span class="muted small">(optional)</span><textarea id="note" rows="2" maxlength="300" placeholder="What clicked, what to revisit"></textarea></label>
      <button class="btn big" id="save">Save</button>
    </section>`;
  const $ = sel => root.querySelector(sel);
  $("#topic").value = s.topic;
  const view = () => app.plan.views[s.topic];
  const fillNodes = () => {
    const parts = tree.descendants(app.blueprint, s.topic);
    $("#node-field").hidden = !parts.length || s.act === "mock";
    $("#node").innerHTML = `<option value="">The whole topic</option>${parts.map(it => `<option value="${it.id}">${"– ".repeat(it.depth - 1)}${esc(it.title)}</option>`).join("")}`;
    $("#node").value = s.node;
  };
  // What is left of the topic or part before this session; the suggestion takes this session off it.
  const before = () => prog().of(s.node || s.topic);
  const showLeft = () => {
    const b = before();
    if (!s.leftTouched) s.left = Math.max(0, Math.round(b.left - s.min));
    const done = b.done + s.min, total = done + s.left;
    $("#left-name").textContent = s.node ? nodeTitle(s.node) : topicTitle(s.topic);
    if (document.activeElement !== $("#left")) $("#left").value = hrs(s.left);
    root.querySelectorAll("[data-left]").forEach(x => x.classList.toggle("on", +x.dataset.left === s.left));
    $("#left-line").innerHTML = `With this session: <b>${hoursLabel(done)}</b> done of about <b>${hoursLabel(total)}</b>, so <b>${pct(total ? done / total : 0)}</b> covered.`;
  };
  const sync = () => {
    const mock = s.act === "mock";
    root.querySelectorAll("[data-act]").forEach(b => b.classList.toggle("on", b.dataset.act === s.act));
    root.querySelectorAll("[data-min]").forEach(b => b.classList.toggle("on", +b.dataset.min === s.min));
    root.querySelectorAll("[data-conf]").forEach(b => b.classList.toggle("on", +b.dataset.conf === s.conf));
    root.querySelectorAll("[data-src]").forEach(b => { const on = s.srcs.includes(b.dataset.src); b.classList.toggle("on", on); b.setAttribute("aria-pressed", String(on)); });
    root.querySelectorAll("[data-diff]").forEach(b => b.classList.toggle("on", +b.dataset.diff === s.diff));
    $("#diff-field").hidden = mock;
    $("#act-detail").textContent = ACTS[s.act].detail;
    $("#topic-field").hidden = mock;
    if (mock) $("#node-field").hidden = true;
    $("#mock-field").hidden = !mock;
    $("#q-field").hidden = !(s.act === "practice" || mock);
    $("#pct-field").hidden = !mock;
    $("#left-field").hidden = mock || s.act === "review";
    $("#conf-field").hidden = mock;
    if (!mock && s.act !== "review") showLeft();
  };
  root.querySelectorAll("[data-day]").forEach(b => b.onclick = () => {
    root.querySelectorAll("[data-day]").forEach(x => x.classList.toggle("on", x === b));
    $("#day-other").hidden = b.dataset.day !== "other";
    s.day = b.dataset.day === "other" ? ($("#day-other").value || addDays(dayKey(), -2)) : b.dataset.day;
  });
  $("#day-other").onchange = e => { if (e.target.value) s.day = e.target.value; };
  root.querySelectorAll("[data-act]").forEach(b => b.onclick = () => { s.act = b.dataset.act; if (s.act === "mock" && s.min < 120) { s.min = 270; $("#min").value = 270; } sync(); });
  root.querySelectorAll("[data-min]").forEach(b => b.onclick = () => { s.min = +b.dataset.min; $("#min").value = s.min; sync(); });
  $("#min").oninput = e => { s.min = Math.max(0, +e.target.value || 0); sync(); };
  $("#topic").onchange = e => { s.topic = e.target.value; s.node = ""; s.leftTouched = false; fillNodes(); sync(); };
  $("#node").onchange = e => { s.node = e.target.value; s.leftTouched = false; sync(); };
  root.querySelectorAll("[data-left]").forEach(b => b.onclick = () => { s.leftTouched = true; s.left = +b.dataset.left; sync(); });
  $("#left").oninput = e => { if (e.target.value === "") return; s.leftTouched = true; s.left = Math.round(Math.max(0, +e.target.value || 0) * 60); sync(); };
  root.querySelectorAll("[data-conf]").forEach(b => b.onclick = () => { s.conf = s.conf === +b.dataset.conf ? null : +b.dataset.conf; sync(); });
  root.querySelectorAll("[data-src]").forEach(b => b.onclick = () => { const t = b.dataset.src; s.srcs = s.srcs.includes(t) ? s.srcs.filter(x => x !== t) : [...s.srcs, t]; sync(); });
  root.querySelectorAll("[data-diff]").forEach(b => b.onclick = () => { s.diff = s.diff === +b.dataset.diff ? null : +b.dataset.diff; sync(); });
  $("#save").onclick = async () => {
    const min = Math.round(+$("#min").value);
    if (!(min > 0)) return toast("Enter how many minutes you studied.");
    if (s.day > dayKey()) return toast("That date is in the future.");
    const fields = { day: s.day, act: s.act, min };
    const q = Math.round(+$("#q").value || 0), ok = Math.round(+$("#ok").value || 0);
    if (q || ok) {
      if (ok > q) return toast("Correct can't be more than done.");
      fields.q = q; fields.ok = ok;
    }
    if (s.act === "mock") {
      fields.name = $("#mock-name").value.trim().slice(0, 60) || "Mock exam";
      const p = $("#pct").value;
      if (!q && p !== "") fields.pct = clamp(Math.round(+p), 0, 100);
    } else {
      fields.topic = s.topic;
      if (s.node) fields.node = s.node;
      if (s.conf) fields.conf = s.conf;
      if (s.act !== "review" && s.leftTouched) fields.left = Math.round(s.left);
    }
    if (s.srcs.length) fields.srcs = s.srcs;
    if (s.diff && s.act !== "mock") fields.diff = s.diff;
    const noteText = $("#note").value.trim();
    if (noteText) fields.note = noteText.slice(0, 300);
    $("#save").disabled = true;
    const wasLearned = app.plan.views[s.topic]?.learned;
    await record("log", fields);
    const after = app.plan.views[s.topic]?.learned;
    const now = s.act === "mock" ? null : prog().of(s.node || s.topic);
    const where = now && s.act !== "review" ? ` ${s.node ? nodeTitle(s.node) : topicTitle(s.topic)}: ${pct(now.cov)} covered${now.left > 0 ? `, about ${hoursLabel(now.left)} left` : ""}.` : "";
    toast(!wasLearned && after && s.act !== "mock" ? `${topicTitle(s.topic)} covered. First review is scheduled.` : `Logged ${minutesLabel(min)}.${where} ${note(app.learner, "logged", { seed: Date.now(), days: app.plan.daysLeft })}`, !wasLearned && after ? "cheer" : "");
    go("today");
  };
  fillNodes();
  sync();
}

// ---------- change a day ----------
const keyParts = key => { const [topic, node, act, fixed] = key.split("|"); return { topic: topic || null, node: node || "", act, fixed: fixed === "fixed" }; };
const itemOf = id => { const it = tree.index(app.blueprint).get(id); return { topic: it.topic, node: it.depth ? id : "" }; };
const validDay = d => /^\d{4}-\d\d-\d\d$/.test(d || "") && d >= dayKey() && app.plan.set.examDate && d < app.plan.set.examDate;
const planDayOf = day => app.plan.days.find(x => x.day === day) || { day, blocks: [], cap: 0, open: 0 };
const sameSlot = (b, k) => b.topic === k.topic && (b.node || "") === (k.node || "") && b.act === k.act;
// Time on a day that nothing is planned for: time she took out, or hours the plan has no work for.
const openOn = d => { const total = d.blocks.reduce((sum, b) => sum + b.min, 0); const m = Math.max(d.open || 0, Math.round(d.cap - total)); return m >= 5 ? m : 0; };
const adjustOpen = (day, min) => min ? record("free", { day, min: Math.round(min) }, NOEV) : null;

// Every helper looks the day up fresh: each event rebuilds the plan.
async function removeAuto(day, b) {
  // Skipping a topic drops all of its planned blocks that day, so the ones we keep are chosen again.
  const keep = planDayOf(day).blocks.filter(x => !x.fixed && x.topic === b.topic && !sameSlot(x, b)).map(x => ({ ...x }));
  await record("skip", { day, topic: b.topic }, NOEV);
  for (const x of keep) await record("put", { day, topic: x.topic, node: x.node || "", act: x.act, min: x.min }, NOEV);
}

// Takes `min` minutes of a block off a day (all of it when min >= its length). The topic's work
// is still needed, so the plan fits it in again later unless it is moved somewhere on purpose.
async function takeFrom(day, k, min) {
  const b = planDayOf(day).blocks.find(x => sameSlot(x, k));
  if (!b) return;
  if (b.fixed) {
    const pin = app.state.pins[day]?.[pinKey(b.topic, b.node, b.act)];
    const rest = Math.round((pin ? pin.min : b.min) - Math.min(min, b.min));
    await record("put", { day, topic: b.topic, node: b.node || "", act: b.act, min: Math.max(0, rest) }, NOEV);
  } else {
    await removeAuto(day, b);
    const rest = Math.round(b.min - min);
    if (rest > 0) await record("put", { day, topic: b.topic, node: b.node || "", act: b.act, min: rest }, NOEV);
  }
}

// Adds time for a topic to a day on top of what is already there, using up the day's open time first.
async function addToDay(day, item, act, min) {
  let cur = app.state.pins[day]?.[pinKey(item.topic, item.node, act)]?.min || 0;
  const auto = planDayOf(day).blocks.find(x => !x.fixed && sameSlot(x, { ...item, act }));
  if (auto) { cur += auto.min; await removeAuto(day, auto); }
  const used = Math.min(planDayOf(day).open || 0, min);
  await record("put", { day, topic: item.topic, node: item.node || "", act, min: Math.round(cur + min) }, NOEV);
  await adjustOpen(day, -used);
}

async function postpone(day, b) {
  if (b.fixed) await record("put", { day, topic: b.topic, node: b.node, act: b.act, min: 0 }, NOEV);
  else await removeAuto(day, b);
}

// Removes a block and leaves its time open on the day.
async function deleteBlock(day, b) {
  await takeFrom(day, b, b.min);
  await adjustOpen(day, b.min);
}

// Where this item's time could swap into: the item's next planned slot after `day`.
function swapSlot(day, item) {
  const later = app.plan.days.filter(d => d.day > day);
  const exact = x => x.topic === item.topic && (x.node || "") === item.node;
  const slot = later.find(d => d.blocks.some(exact)) || later.find(d => d.blocks.some(x => x.topic === item.topic));
  if (!slot) return null;
  return { day: slot.day, hit: slot.blocks.filter(x => (slot.blocks.some(exact) ? exact(x) : x.topic === item.topic)).map(x => ({ ...x })) };
}

// Puts `item` on `day` for `min` minutes. The time comes from the day's open time first, then from the
// blocks in `take` ([{key, min}], whole or part). With one whole block taken for a topic that is planned
// later, the two trade places. Otherwise the taken time goes to `dest` (a day), or back to the plan's
// pool with dest === "later". Returns where the time went: { swappedTo, movedTo }.
async function place(day, item, act, min, take = [], dest = "later") {
  const d0 = planDayOf(day);
  const taken = take.filter(t => t.min > 0).map(t => ({ ...t, block: { ...d0.blocks.find(x => sameSlot(x, t.key)) } })).filter(t => t.block.topic);
  const openUsed = Math.min(d0.open || 0, min);
  const whole = taken.length === 1 && taken[0].min >= taken[0].block.min - 1;
  const slot = whole ? swapSlot(day, item) : null;      // find it first: every event rebuilds the plan
  const out = { swappedTo: null, movedTo: null };
  for (const t of taken) await takeFrom(day, t.key, t.min);
  if (slot) {
    for (const x of slot.hit) {
      if (x.fixed) await record("put", { day: slot.day, topic: x.topic, node: x.node || "", act: x.act, min: 0 }, NOEV);
      else await removeAuto(slot.day, x);
    }
    const r = taken[0].block;
    await addToDay(slot.day, { topic: r.topic, node: r.node || "" }, r.act, r.min);
    out.swappedTo = slot.day;
  } else if (dest !== "later" && taken.length) {
    for (const t of taken) await addToDay(dest, { topic: t.block.topic, node: t.block.node || "" }, t.block.act, t.min);
    out.movedTo = dest;
  }
  const cur = app.state.pins[day]?.[pinKey(item.topic, item.node, act)]?.min || 0;
  await record("put", { day, topic: item.topic, node: item.node, act, min: Math.round(cur + min) }, NOEV);
  await adjustOpen(day, -openUsed);
  return out;
}

function dayScreen(root, dayArg) {
  const day = dayArg === "today" ? dayKey() : dayArg;
  if (!validDay(day)) return go("plan");
  const p = app.plan, d = planDayOf(day);
  const changed = !!(app.state.pins[day] && Object.keys(app.state.pins[day]).length) || !!app.state.skips[day]?.size || !!app.state.open[day];
  const logged = day === dayKey() ? app.state.byDay[day] || 0 : 0;
  const total = d.blocks.reduce((sum, b) => sum + b.min, 0);
  const open = openOn(d);
  const left = daysBetween(dayKey(), p.set.examDate) - daysBetween(dayKey(), day);
  root.innerHTML = `
    <header><a class="back" href="#/plan">← Plan</a><h1>${esc(longDate(day))}</h1>
      <p class="muted">${day === dayKey() ? "Today · " : ""}${plural(left, "day")} before the exam${total ? ` · about ${minutesLabel(total)} planned` : ""}${open ? ` · ${minutesLabel(open)} open` : ""}${logged ? ` · ${minutesLabel(logged)} already logged` : ""}</p></header>
    <section class="card" id="day-card">
      ${d.blocks.length || open ? blockList(d.blocks, { edit: true, open, day }) : `<p class="muted">${logged ? "Everything planned for today is done." : d.cap ? "Nothing planned." : "A rest day. You can still add something."}</p>`}
      <div class="actions"><a class="btn" href="#/pick/${day}">Add a topic</a>${changed ? `<button class="btn ghost" id="reset-day">Back to the suggested plan</button>` : ""}</div>
      <p class="muted small">Delete takes a topic off this day and leaves its time open for you to fill. Postpone takes it off and lets the plan fill the time with something else. Swap lets you choose something else for the slot. Either way, the topic's hours stay in your plan and come back on a later day.</p>
    </section>`;
  const find = key => { const k = keyParts(key); return d.blocks.find(b => sameSlot(b, k) && !!b.fixed === k.fixed); };
  root.querySelectorAll("[data-postpone]").forEach(b => b.onclick = async () => {
    const block = find(b.dataset.postpone);
    await postpone(day, block);
    toast(`${blockTitle(block)} is postponed. The plan will fit it in later.`);
    render.keepScroll = true; render();
  });
  root.querySelectorAll("[data-delete]").forEach(b => b.onclick = async () => {
    const block = find(b.dataset.delete);
    await deleteBlock(day, block);
    toast(`${blockTitle(block)} is off this day. ${minutesLabel(block.min)} is open to fill.`);
    render.keepScroll = true; render();
  });
  root.querySelectorAll("[data-swap]").forEach(b => b.onclick = () => {
    const k = find(b.dataset.swap);
    go(`pick/${day}/${k.topic}/${k.node || "-"}/${k.act}${k.fixed ? "/fixed" : ""}`);
  });
  const reset = root.querySelector("#reset-day");
  if (reset) reset.onclick = async () => { await record("reset", { day }, NOEV); toast("This day is back to the suggested plan."); render.keepScroll = true; render(); };
}

function pickScreen(root, dayArg, topicArg, nodeArg, actArg, fixedArg) {
  const day = dayArg === "today" ? dayKey() : dayArg;
  if (!validDay(day)) return go("plan");
  const d = planDayOf(day);
  const replaced = topicArg ? d.blocks.find(b => b.topic === topicArg && (b.node || "") === (nodeArg === "-" ? "" : nodeArg || "") && b.act === actArg && !!b.fixed === (fixedArg === "fixed")) : null;
  const open = openOn(d);
  const blocks = d.blocks.filter(b => b.topic);
  const keyOf = b => `${b.topic}|${b.node || ""}|${b.act}`;
  const s = { item: "", act: "learn", min: replaced ? Math.round(replaced.min) : 45, touched: false, take: replaced ? { [keyOf(replaced)]: Math.round(replaced.min) } : {}, dest: "" };
  const later = app.plan.days.filter(x => x.day > day);
  const destOptions = [...later.filter(x => openOn(x) > 0).map(x => ({ day: x.day, label: `${dayName(x.day)} · ${minutesLabel(openOn(x))} open` })),
    ...later.filter(x => openOn(x) <= 0 && x.cap > 0).slice(0, 7).map(x => ({ day: x.day, label: dayName(x.day) }))];
  root.innerHTML = `
    <header><a class="back" href="#/day/${day}">← ${esc(dayName(day))}</a><h1>${replaced ? "Swap for another topic" : "Add a topic"}</h1>
      <p class="muted">${esc(longDate(day))}</p></header>
    <section class="card soft" id="day-room"></section>
    <section class="card"><h2>Choose from the checklist</h2>
      <p class="muted small">Tap a topic or one of its parts. The flag and percentage show how much you've covered; "planned" shows its next slot.</p>
      <div id="checklist">${checklist({ pick: true, after: day })}</div></section>
    <section class="card" id="pick-form">
      <h3 class="section-title">What will you do?</h3>
      <div class="seg" id="act">${["learn", "practice", "review"].map(a => `<button data-act="${a}">${ACTS[a].verb}</button>`).join("")}</div>
      <h3 class="section-title">How long?</h3>
      <div class="chips" id="mins">${[15, 30, 45, 60, 90, 120, 180, 240].map(m => `<button class="chip" data-min="${m}">${minutesLabel(m)}</button>`).join("")}</div>
      <label class="field">Minutes <input type="number" id="min" min="5" max="480" value="${s.min}"></label>
      <div id="room"></div>
      ${blocks.length ? `<h3 class="section-title">Where does the time come from?</h3>
        <p class="muted small" id="source-help"></p>
        <ul class="takes">${blocks.map(b => `<li class="take"><span class="block-main"><span class="block-title">${esc(blockTitle(b))}</span><span class="block-why">${esc(ACT_LABEL[b.act])} · ${minutesLabel(b.min)} planned</span></span>
          <span class="inline"><input type="number" min="0" max="${Math.round(b.min)}" step="5" inputmode="numeric" data-take="${esc(keyOf(b))}" value="${s.take[keyOf(b)] || 0}" aria-label="Minutes to take from ${esc(blockTitle(b))}"><button class="btn small ghost" data-all="${esc(keyOf(b))}">All</button></span></li>`).join("")}</ul>
        <div id="dest-field" hidden><label class="field">The time you take out goes to
          <select id="dest">${destOptions.map(o => `<option value="${o.day}">${esc(o.label)}</option>`).join("")}<option value="later">Let the plan fit it in later</option></select></label></div>` : ""}
      <button class="btn big" id="go" disabled>${replaced ? "Swap it in" : "Add to this day"}</button>
    </section>`;
  bindChecklist(root);
  const $ = sel => root.querySelector(sel);
  const blockOf = k => blocks.find(b => keyOf(b) === k);
  const takenTotal = () => Object.values(s.take).reduce((a, b) => a + b, 0);
  // Open time is used first; the rest has to come from a planned block, or it goes beyond the day's plan.
  const fix = () => {
    let room = Math.max(0, s.min - Math.min(open, s.min));
    for (const k of Object.keys(s.take)) { s.take[k] = clamp(Math.round(s.take[k]) || 0, 0, Math.min(Math.round(blockOf(k).min), room)); room -= s.take[k]; }
  };
  const sync = () => {
    fix();
    root.querySelectorAll("[data-act]").forEach(b => b.classList.toggle("on", b.dataset.act === s.act));
    root.querySelectorAll("[data-min]").forEach(b => b.classList.toggle("on", +b.dataset.min === s.min));
    root.querySelectorAll("[data-take]").forEach(i => { if (document.activeElement !== i) i.value = s.take[i.dataset.take] || 0; });
    const used = Math.min(open, s.min), taken = takenTotal(), over = Math.max(0, s.min - used - taken);
    const planned = d.blocks.reduce((a, b) => a + b.min, 0);
    $("#day-room").innerHTML = `<p><b>${open ? `${minutesLabel(open)} open` : "No open time"}</b> on this day · ${minutesLabel(planned)} planned of ${minutesLabel(Math.max(d.cap, planned))}.</p>${replaced ? `<p class="muted small">Replacing <b>${esc(blockTitle(replaced))}</b> (${minutesLabel(replaced.min)}).</p>` : ""}`;
    $("#room").innerHTML = s.item ? `<p class="small" id="room-line">${[used ? `${minutesLabel(used)} comes from the open time.` : "", taken ? `${minutesLabel(taken)} comes from planned topics.` : "",
      over ? `<b>${minutesLabel(over)}</b> is on top of the day's plan. Take it from a topic below to keep the day as long as planned.` : ""].filter(Boolean).join(" ") || "Choose how long above."}</p>` : "";
    const help = $("#source-help");
    const one = Object.entries(s.take).filter(([, m]) => m > 0);
    const whole = one.length === 1 && one[0][1] >= Math.round(blockOf(one[0][0]).min) - 1;
    const clear = s.item && whole ? swapSlot(day, itemOf(s.item)) : null;
    if (help) help.textContent = clear ? `Clear swap: ${blockTitle(blockOf(one[0][0]))} moves to ${dayName(clear.day)}, where ${nodeTitle(s.item)} was planned.`
      : taken ? "" : open >= s.min ? "The open time covers it. You can still take time from a topic, all or part of it." : "Take all or part of the time from a planned topic. Leave these at 0 to add it on top of the day.";
    const df = $("#dest-field");
    if (df) df.hidden = !taken || !!clear;
    $("#go").disabled = !s.item;
  };
  root.querySelectorAll("input[name=item]").forEach(r => r.onchange = () => {
    s.item = r.value;
    const sm = tree.summary(app.blueprint, app.state, s.item, tree.index(app.blueprint).get(s.item).depth ? null : app.plan.views[s.item]);
    s.act = sm.cov >= LEARNED ? "review" : "learn";
    if (!s.touched && !replaced) { s.min = tree.suggestedMinutes(app.blueprint, s.item, app.state); $("#min").value = s.min; }
    sync();
  });
  root.querySelectorAll("[data-act]").forEach(b => b.onclick = () => { s.act = b.dataset.act; sync(); });
  root.querySelectorAll("[data-min]").forEach(b => b.onclick = () => { s.touched = true; s.min = +b.dataset.min; $("#min").value = s.min; sync(); });
  $("#min").oninput = e => { s.touched = true; s.min = Math.max(0, +e.target.value || 0); sync(); };
  root.querySelectorAll("[data-take]").forEach(i => i.oninput = () => { s.take[i.dataset.take] = Math.max(0, +i.value || 0); sync(); });
  root.querySelectorAll("[data-all]").forEach(b => b.onclick = () => { s.take[b.dataset.all] = Math.round(blockOf(b.dataset.all).min); sync(); });
  $("#go").onclick = async () => {
    if (!s.item) return;
    if (!(s.min >= 5)) return toast("Choose at least 5 minutes.");
    $("#go").disabled = true;
    fix();
    const item = itemOf(s.item);
    const take = Object.entries(s.take).filter(([, m]) => m > 0).map(([k, m]) => ({ key: keyParts(k), min: m }));
    const destEl = $("#dest"), dest = destEl && !$("#dest-field").hidden ? destEl.value : "later";
    const first = Object.keys(s.take).find(k => s.take[k] > 0);
    const from = first ? blockTitle(blockOf(first)) : "";
    const r = await place(day, item, s.act, s.min, take, dest);
    const name = nodeTitle(s.item);
    toast(!take.length ? `${name} added to ${dayName(day)}.`
      : r.swappedTo ? `Swapped. ${from} moves to ${dayName(r.swappedTo)}.`
      : r.movedTo ? `${name} added. The time taken from ${from} goes to ${dayName(r.movedTo)}.`
      : `${name} added. The time taken from ${from} stays in your plan and is fitted in later.`);
    go(`day/${day}`);
  };
  sync();
}

// ---------- progress ----------
function ring(value, label, sub, target = null) {
  return `<div class="ring-wrap"><div class="ring" style="--p:${clamp(value ?? 0, 0, 1)}"${target ? ` data-target="${target}"` : ""}><span>${value === null ? "–" : pct(value)}</span></div><b>${esc(label)}</b><span class="muted small">${esc(sub)}</span></div>`;
}

// ---------- the study calendar (Progress) ----------
const CAL_LEVELS = [[1, "Under 1 h"], [2, "1–3 h"], [3, "3–6 h"], [4, "6 h or more"]];
const calLevel = min => (min <= 0 ? 0 : min < 60 ? 1 : min < 180 ? 2 : min < 360 ? 3 : 4);
const cal = { month: "", day: "" };
function drawCalendar(card) {
  const today = dayKey(), state = app.state;
  if (!cal.month) cal.month = today.slice(0, 7);
  const first = `${cal.month}-01`, [y, m] = cal.month.split("-").map(Number);
  const monthName = new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const days = [];
  for (let d = first; d.slice(0, 7) === cal.month; d = addDays(d, 1)) days.push(d);
  const planned = new Set(app.plan.days.filter(d => d.day >= today && d.blocks.length).map(d => d.day));
  const total = days.reduce((a, d) => a + (state.byDay[d] || 0), 0), studied = days.filter(d => (state.byDay[d] || 0) > 0).length;
  const prevMonth = addDays(first, -1).slice(0, 7), nextMonth = addDays(days[days.length - 1], 1).slice(0, 7);
  const earliest = (state.firstDay || today).slice(0, 7), exam = app.plan.set.examDate ? app.plan.set.examDate.slice(0, 7) : today.slice(0, 7);
  const canPrev = cal.month > earliest, canNext = cal.month < (exam > today.slice(0, 7) ? exam : today.slice(0, 7));
  if (cal.day && cal.day.slice(0, 7) !== cal.month) cal.day = "";
  const cells = [...Array(weekday(first)).fill('<i class="blank" aria-hidden="true"></i>'), ...days.map(d => {
    const min = state.byDay[d] || 0;
    return `<button class="cd l${calLevel(min)}${d === today ? " today" : ""}${d === cal.day ? " sel" : ""}${d > today ? " future" : ""}" data-day="${d}" aria-label="${esc(longDate(d))}: ${min ? minutesLabel(min) : "nothing logged"}${planned.has(d) ? ", planned" : ""}"${d === cal.day ? ' aria-pressed="true"' : ""}><span>${+d.slice(8)}</span>${planned.has(d) ? '<s title="Something is planned"></s>' : ""}</button>`;
  })];
  const dayLogs = cal.day ? state.logs.filter(l => l.day === cal.day) : [];
  card.innerHTML = `
    <div class="cal-head"><button class="icon" id="cal-prev" aria-label="Previous month"${canPrev ? "" : " disabled"}>‹</button>
      <div><h2>${esc(monthName)}</h2><p class="small muted">${total ? `${hoursLabel(total)} on ${plural(studied, "day")}` : "Nothing logged this month"}</p></div>
      <button class="icon" id="cal-next" aria-label="Next month"${canNext ? "" : " disabled"}>›</button></div>
    <div class="cal-grid" role="group" aria-label="${esc(monthName)}">${WEEKDAYS.map(w => `<b>${w[0]}</b>`).join("")}${cells.join("")}</div>
    <div class="cal-legend small muted"><span>Studied:</span>${CAL_LEVELS.map(([l, t]) => `<span class="lg"><i class="key l${l}"></i>${t}</span>`).join("")}<span class="lg"><i class="key plan"></i>Planned</span></div>
    ${cal.day ? `<div class="cal-day"><h3 class="section-title">${esc(longDate(cal.day))}</h3>
      ${dayLogs.length ? historyList(dayLogs, true) : `<p class="muted small">${cal.day > today ? "Nothing logged yet." : "Nothing logged on this day."}</p>`}
      <div class="actions">${cal.day >= today ? `<a class="btn small ghost" href="#/day/${cal.day}">See this day's plan</a>` : ""}<a class="btn small ghost" href="#/log">Log a session</a></div></div>`
      : `<p class="muted small">Tap a day to see what you logged, or to correct it.</p>`}`;
  const redraw = () => drawCalendar(card);
  card.querySelector("#cal-prev").onclick = () => { cal.month = prevMonth; cal.day = ""; redraw(); };
  card.querySelector("#cal-next").onclick = () => { cal.month = nextMonth; cal.day = ""; redraw(); };
  card.querySelectorAll("[data-day]").forEach(b => b.onclick = () => { cal.day = cal.day === b.dataset.day ? "" : b.dataset.day; redraw(); });
  card.querySelectorAll("[data-undo]").forEach(b => b.onclick = async () => {
    if (!confirm("Remove this session?")) return;
    await record("undo", { ref: b.dataset.undo }, { celebrate: false });
    toast("Removed.");
    render.keepScroll = true;
    render();
  });
}

function progress(root) {
  const { state, plan: p, ready, goals, blueprint } = app;
  const set = p.set;
  const recent = goals.weeks.slice(-8);
  const maxWeek = Math.max(1, ...recent.map(w => Math.max(w.logged, w.goal)));
  const byAct = {}, bySrc = {};
  for (const l of state.logs) { byAct[l.act] = (byAct[l.act] || 0) + l.min; for (const t of l.srcs) bySrc[t] = (bySrc[t] || 0) + l.min / l.srcs.length; }
  const actMax = Math.max(1, ...Object.values(byAct)), srcMax = Math.max(1, ...Object.values(bySrc));
  const earned = app.badges.filter(b => b.earned);
  // Earned milestones, then the four closest; the rest wait behind a fold.
  const open = app.badges.filter(b => !b.earned).sort((a, b) => (b.progress ?? 0) - (a.progress ?? 0));
  const upNext = open.slice(0, 4), later = open.slice(4);
  const badgeTile = b => `<div class="badge${b.earned ? " earned" : ""}" title="${esc(b.detail)}"><b>${esc(b.title)}</b><span>${esc(b.detail)}</span>
    ${!b.earned && b.progress ? `<span class="progress"><i style="width:${Math.round(b.progress * 100)}%"></i></span>` : ""}</div>`;
  root.innerHTML = `
    <header><h1>Progress</h1><p class="muted">${hoursLabel(state.totalMin)} studied${state.firstDay ? ` since ${shortDate(state.firstDay)}` : ""} · ${plural(state.questions, "question")} answered</p></header>
    <section class="card">
      <div class="rings">
        ${ring(ready.coverage, "Covered", "weighted by exam share")}
        ${ring(ready.accuracy, "Practice", ready.accuracy === null ? "log question scores" : `target ${pct(set.target)}`)}
        ${ring(ready.readiness, "Readiness", "covered × how it's going")}
      </div>
      <p class="muted small">Readiness multiplies how much of each topic you've covered by your recent practice score (or, without questions yet, how confident you feel), weighted by each topic's share of the exam. It's a guide to where you stand, not a predicted mark.</p>
    </section>
    <section class="card">
      <h2>By competency</h2>
      ${blueprint.competencies.map(c => { const b = ready.byComp[c.id] || { coverage: 0, accuracy: null }; return `
        <div class="bar-row"><span>${esc(c.name)} <span class="muted small">${pct(c.mcq)}</span></span>
          <span class="bar"><i style="width:${Math.round(b.coverage * 100)}%"></i></span><span class="small">${pct(b.coverage)}</span></div>
        ${b.accuracy !== null ? `<div class="bar-row sub"><span class="small muted">questions</span><span class="bar acc"><i style="width:${Math.round(b.accuracy * 100)}%"></i></span><span class="small">${pct(b.accuracy)}</span></div>` : ""}`; }).join("")}
      <p class="muted small">Bars show how much is covered; the thinner bar is the recent practice score where there is one.</p>
    </section>
    <section class="card">
      <div class="row"><h2>Weekly hours</h2><span class="small muted">${goals.streak >= 1 ? `${plural(goals.streak, "week")} on goal · best ${goals.best}` : "goal = 80% of the week's plan"}</span></div>
      <div class="weeks">${recent.map(w => `<div class="week${w.met ? " met" : ""}" title="${hoursLabel(w.logged)} of ${hoursLabel(w.goal)}">
        <span class="week-bar"><i style="height:${Math.round(w.logged / maxWeek * 100)}%"></i><s style="bottom:${Math.round(w.goal / maxWeek * 100)}%"></s></span>
        <span>${shortDate(w.w).replace(" ", "<br>")}</span></div>`).join("") || `<p class="muted">Log your first session to see this.</p>`}</div>
    </section>
    <section class="card" id="cal-card"></section>
    <section class="card">
      <h2>Mock exams</h2>
      ${state.mocks.length ? state.mocks.map(m => `<div class="bar-row"><span>${esc(m.name || "Mock")} <span class="muted small">${shortDate(m.day)}</span></span>
        <span class="bar target" style="--t:${Math.round(set.target * 100)}%"><i style="width:${m.score === null ? 0 : Math.round(m.score * 100)}%"></i></span><span class="small">${m.score === null ? "–" : pct(m.score)}</span></div>`).join("")
        : `<p class="muted">No mock exams logged yet. PEBC's free sample exam makes a good first one. The plan schedules mocks in the final phase.</p>`}
    </section>
    <section class="card">
      <div class="row"><h2>Milestones</h2><span class="small muted">${earned.length} of ${app.badges.length}</span></div>
      <div class="badges">${[...earned, ...upNext].map(badgeTile).join("")}</div>
      ${later.length ? `<details><summary class="small">${plural(later.length, "more milestone")} to come</summary><div class="badges">${later.map(badgeTile).join("")}</div></details>` : ""}
    </section>
    <section class="card">
      <h2>Where the time goes</h2>
      ${Object.entries(byAct).sort((a, b) => b[1] - a[1]).map(([k, m]) => `<div class="bar-row"><span>${esc(ACTS[k]?.name || k)}</span><span class="bar"><i style="width:${Math.round(m / actMax * 100)}%"></i></span><span class="small">${hoursLabel(m)}</span></div>`).join("") || `<p class="muted">Nothing logged yet.</p>`}
      ${Object.keys(bySrc).length ? `<h3 class="section-title">By tool <span class="muted small">(time shared when you used more than one)</span></h3>${Object.entries(bySrc).sort((a, b) => b[1] - a[1]).map(([k, m]) => `<div class="bar-row"><span>${esc(k)}</span><span class="bar"><i style="width:${Math.round(m / srcMax * 100)}%"></i></span><span class="small">${hoursLabel(m)}</span></div>`).join("")}` : ""}
    </section>
    <a class="btn ghost" href="#/history">All sessions</a>`;
  drawCalendar(root.querySelector("#cal-card"));
}

function historyList(logs, removable) {
  let last = "";
  return `<ul class="history">${logs.map(l => {
    const head = l.day !== last ? `<li class="h-day">${esc(longDate(l.day))}</li>` : "";
    last = l.day;
    const what = l.act === "mock" ? esc(l.name || "Mock exam") : esc(l.node ? `${nodeTitle(l.node)} · ${topicTitle(l.topic)}` : topicTitle(l.topic));
    const extra = [l.q ? `${l.ok}/${l.q} correct` : "", l.pct !== null && l.pct !== undefined ? `${l.pct}%` : "", l.left !== null && l.left !== undefined ? `${hoursLabel(l.left)} left` : l.cov !== null && l.cov !== undefined && l.act !== "mock" ? `${pct(l.cov)} covered` : "", l.conf ? CONF[l.conf] : "", l.diff ? `felt ${DIFF[l.diff].toLowerCase()}` : "", l.srcs.join(", ")].filter(Boolean).join(" · ");
    return `${head}<li class="h-item"><span class="act act-${l.act}">${ACT_LABEL[l.act] || l.act}</span>
      <span class="block-main"><span class="block-title">${what}</span>${extra ? `<span class="block-why">${esc(extra)}</span>` : ""}${l.note ? `<span class="block-why">“${esc(l.note)}”</span>` : ""}</span>
      <span class="block-min">${minutesLabel(l.min)}</span>${removable ? `<span class="h-actions"><a class="icon" href="#/fixlog/${esc(l.id)}" aria-label="Correct this session">✎</a><button class="icon" data-undo="${esc(l.id)}" aria-label="Remove">✕</button></span>` : ""}</li>`;
  }).join("")}</ul>`;
}

// Correct a logged session: the day, what it was against, the activity, the minutes and the questions.
function fixLog(root, id) {
  const l = app.state.logs.find(x => x.id === id);
  if (!l) return go("history");
  const ix = tree.index(app.blueprint);
  const items = app.blueprint.topics.flatMap(t => [t.id, ...tree.descendants(app.blueprint, t.id).map(c => c.id)]);
  const cur = l.node || l.topic || "";
  const acts = l.act === "mock" ? ["mock"] : ["learn", "practice", "review"];
  root.innerHTML = `
    <header><a class="back" href="#/history">← All sessions</a><h1>Correct a session</h1>
      <p class="muted">Logged ${esc(longDate(l.day))} · ${minutesLabel(l.min)}. Changing it updates the plan, coverage and pace. The original stays in the record and Undo goes back to it.</p></header>
    <section class="card">
      <label class="field">Day <input type="date" id="fday" value="${esc(l.day)}" max="${dayKey()}"></label>
      ${l.act === "mock" ? "" : `<label class="field">Topic or part <select id="fitem">${items.map(i => { const it = ix.get(i); return `<option value="${esc(i)}"${i === cur ? " selected" : ""}>${"– ".repeat(it.depth)}${esc(it.title)}</option>`; }).join("")}</select></label>
      <div class="seg" id="fact">${acts.map(a => `<button data-fact="${a}" class="${a === l.act ? "on" : ""}">${ACTS[a].verb}</button>`).join("")}</div>`}
      <label class="field">Minutes <input type="number" id="fmin" min="1" max="720" value="${Math.round(l.min)}"></label>
      ${l.act === "mock" || l.act === "practice" ? `<div class="inline"><label class="field">Questions done <input type="number" id="fq" min="0" max="2000" value="${l.q || ""}"></label>
        <label class="field">Correct <input type="number" id="fok" min="0" max="2000" value="${l.q ? l.ok : ""}"></label></div>` : ""}
      <label class="field">Note <input id="fnote" maxlength="300" value="${esc(l.note || "")}"></label>
      <div class="actions"><button class="btn" id="fsave">Save correction</button><a class="btn ghost" href="#/history">Cancel</a></div>
    </section>`;
  const $ = sel => root.querySelector(sel);
  let act = l.act;
  root.querySelectorAll("[data-fact]").forEach(b => b.onclick = () => { act = b.dataset.fact; root.querySelectorAll("[data-fact]").forEach(x => x.classList.toggle("on", x === b)); });
  $("#fsave").onclick = async () => {
    const f = { ref: id };
    const day = $("#fday").value, min = Math.round(+$("#fmin").value);
    if (!/^\d{4}-\d\d-\d\d$/.test(day) || day > dayKey()) return toast("Choose a day that has already happened.");
    if (!(min >= 1 && min <= 720)) return toast("Minutes must be between 1 and 720.");
    if (day !== l.day) f.day = day;
    if (min !== Math.round(l.min)) f.min = min;
    if ($("#fitem")) {
      const it = ix.get($("#fitem").value), topicId = it.topic, nodeId = it.depth ? it.id : "";
      if (topicId !== l.topic) f.topic = topicId;
      if (nodeId !== (l.node || "")) f.node = nodeId;
      if (act !== l.act) f.act = act;
    }
    if ($("#fq")) {
      const q = Math.max(0, Math.round(+$("#fq").value || 0)), ok = Math.min(q, Math.max(0, Math.round(+$("#fok").value || 0)));
      if (q !== (l.q || 0)) f.q = q;
      if (ok !== (l.q ? l.ok : 0)) f.ok = ok;
    }
    const noteText = $("#fnote").value.trim().slice(0, 300);
    if (noteText !== (l.note || "")) f.note = noteText;
    if (Object.keys(f).length === 1) return toast("Nothing changed.");
    await record("fix", f, NOEV);
    toast("Corrected. Your plan and coverage have been updated.");
    go("history");
  };
}

function history(root) {
  const logs = app.state.logs;
  root.innerHTML = `<header><a class="back" href="#/progress">← Progress</a><h1>All sessions</h1><p class="muted">${plural(logs.length, "session")} · ${hoursLabel(app.state.totalMin)}. Tap ✎ to correct a session (day, topic, activity, minutes) or ✕ to remove it. The plan and coverage update straight away.</p></header>
    <section class="card">${logs.length ? historyList(logs, true) : `<p class="muted">Nothing logged yet.</p>`}</section>
    <section class="card"><h2>Download</h2><p class="small muted">A spreadsheet of every session, to keep or share with a mentor.</p><button class="btn small ghost" id="csv">Download CSV</button></section>`;
  root.querySelectorAll("[data-undo]").forEach(b => b.onclick = async () => {
    if (!confirm("Remove this session?")) return;
    await record("undo", { ref: b.dataset.undo }, { celebrate: false });
    toast("Removed.");
    render.keepScroll = true;
    render();
  });
  root.querySelector("#csv").onclick = () => {
    const cell = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const rows = [["date", "activity", "topic", "part", "minutes", "hours_left", "questions", "correct", "score_pct", "covered_pct", "confidence", "difficulty", "tools", "note"]];
    for (const l of logs.slice().reverse()) rows.push([l.day, l.act, l.act === "mock" ? l.name : `${l.topic} ${topicTitle(l.topic)}`, l.node ? nodeTitle(l.node) : "", l.min, l.left !== null ? hrs(l.left) : "", l.q || "", l.q ? l.ok : "", l.pct ?? "", l.cov !== null ? Math.round(l.cov * 100) : "", l.conf ? CONF[l.conf] : "", l.diff ? DIFF[l.diff] : "", l.srcs.join("; "), l.note]);
    download(`pebc-study-log-${dayKey()}.csv`, rows.map(r => r.map(cell).join(",")).join("\r\n"), "text/csv");
  };
}

function download(name, text, type) {
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  a.click();
}

// ---------- first-run setup ----------
function setup(root) {
  const s = app.state.settings;
  const days = Array.isArray(s.studyDays) ? s.studyDays.map(Number) : [0, 1, 2, 3, 4, 5, 6];
  const levels = [["0", "None"], ["0.3", "Some"], ["0.7", "Most"], ["1", "All"]];
  const covOf = id => { const c = app.plan.views[id].cov; return c >= 0.9 ? "1" : c >= 0.5 ? "0.7" : c > 0 ? "0.3" : "0"; };
  // A profile can suggest starting values (exam date, weekly hours) for a first run.
  const d = app.learner.defaults || {};
  const examValue = s.examDate || (officialFuture().has(d.examDate) ? d.examDate : "");
  const weeklyValue = (Number(s.weeklyMinutes) || Number(d.weeklyHours) * 60 || 600) / 60;
  const welcome = note(app.learner, "welcome"), signoff = note(app.learner, "signoff");
  root.innerHTML = `
    <header><h1>${app.learner.notes ? `${esc(app.learner.name)}, let's build your plan` : "Let's build your plan"}</h1><p class="muted">Three questions. You can change any answer later.</p></header>
    <section class="card note"><p class="note-text">${esc(welcome)}</p>${signoff ? `<p class="note-sign">${esc(signoff)}</p>` : ""}</section>
    <section class="card">
      <h2>1. When is your exam?</h2>
      ${examField(examValue, false)}
    </section>
    <section class="card">
      <h2>2. How much time can you study?</h2>
      <label class="field">Hours in a usual week <input type="number" id="weekly" min="1" max="80" step="0.5" value="${weeklyValue}"></label>
      <p class="small">On which days?</p>
      <div class="chips" id="days">${WEEKDAYS.map((d, i) => `<button class="chip${days.includes(i) ? " on" : ""}" data-d="${i}">${d}</button>`).join("")}</div>
      <p class="muted small">Be realistic rather than ambitious: a plan you keep beats a plan you abandon. Each week you can say how much time that week really has.</p>
    </section>
    <section class="card">
      <h2>3. What have you already covered?</h2>
      <p class="muted small">A first pass, from earlier study or work. Rough is fine.</p>
      ${app.blueprint.competencies.map(c => `<h3 class="section-title">${esc(c.name)}</h3>${app.blueprint.topics.filter(t => t.competency === c.id).map(t => `
        <div class="setup-row"><span>${esc(t.title)}</span>
          <div class="seg mini" data-topic="${t.id}">${levels.map(([v, l]) => `<button data-v="${v}" class="${covOf(t.id) === v ? "on" : ""}">${l}</button>`).join("")}</div></div>`).join("")}`).join("")}
    </section>
    <button class="btn big" id="build">Build my plan</button>
    <p class="error small" id="msg"></p>`;
  bindExamPicker(root);
  root.querySelectorAll("[data-d]").forEach(b => b.onclick = () => b.classList.toggle("on"));
  root.querySelectorAll(".seg.mini button").forEach(b => b.onclick = () => b.parentElement.querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b)));
  root.querySelector("#build").onclick = async () => {
    const exam = root.querySelector("#exam").value;
    const weekly = Math.round(+root.querySelector("#weekly").value * 60);
    const chosen = [...root.querySelectorAll("[data-d].on")].map(b => +b.dataset.d);
    const msg = root.querySelector("#msg");
    if (!exam || exam <= dayKey()) return (msg.textContent = "Choose your exam day from the list.");
    if (!(weekly > 0)) return (msg.textContent = "Enter your weekly hours.");
    if (!chosen.length) return (msg.textContent = "Choose at least one study day.");
    root.querySelector("#build").disabled = true;
    const opts = { celebrate: false };
    if (exam !== s.examDate) await record("set", { key: "examDate", val: exam }, opts);
    if (weekly !== Number(s.weeklyMinutes)) await record("set", { key: "weeklyMinutes", val: weekly }, opts);
    if (chosen.join() !== days.join() || !Array.isArray(s.studyDays)) await record("set", { key: "studyDays", val: chosen }, opts);
    for (const seg of root.querySelectorAll(".seg.mini")) {
      const v = seg.querySelector(".on")?.dataset.v;
      if (v !== undefined && v !== covOf(seg.dataset.topic)) await record("topic", { topic: seg.dataset.topic, cov: +v }, opts);
    }
    await record("set", { key: "setupDone", val: true }, opts);
    toast("Your plan is ready.");
    go("today");
  };
}

// ---------- settings ----------
function settings(root) {
  const s = app.state.settings, set = app.plan.set;
  const c = remote.config();
  root.innerHTML = `
    <header><h1>Settings</h1></header>
    <section class="card">
      <h2>Exam and time</h2>
      <p class="small">Exam day</p>
      ${examField(s.examDate || "", true)}
      <label class="field">Hours in a usual week <input type="number" id="weekly" min="1" max="80" step="0.5" value="${set.weekly / 60}"></label>
      <p class="small">Study days</p>
      <div class="chips" id="days">${WEEKDAYS.map((d, i) => `<button class="chip${set.days.includes(i) ? " on" : ""}" data-d="${i}">${d}</button>`).join("")}</div>
      <label class="field">Practice target (%) <input type="number" id="target" min="40" max="100" value="${Math.round(set.target * 100)}"></label>
      <p class="muted small">PEBC doesn't publish a pass mark, so this is your own goal for question scores and mocks.</p>
      <label class="field">Resources you use (comma separated) <input id="resources" value="${esc(resources().join(", "))}"></label>
      <button class="btn small" id="save">Save</button>
    </section>
    <section class="card">
      <h2>Who's studying</h2>
      <p>${esc(app.learner.name)}</p>
      <div class="actions"><button class="btn small ghost" id="switch">Switch learner</button><button class="btn small ghost" id="redo">Redo first-time setup</button></div>
    </section>
    <section class="card">
      <h2>This device</h2>
      <p class="small">Data repository: <code>${esc(c?.repo || "")}</code></p>
      <p class="small">${app.state.pending ? `${plural(app.state.pending, "change")} waiting to sync.` : "Everything is synced."}${app.sync.last ? ` Last sync ${new Date(app.sync.last).toLocaleTimeString()}.` : ""}</p>
      ${app.sync.message ? `<p class="small warn">${esc(app.sync.message)}</p>` : ""}
      <div class="actions"><button class="btn small" id="sync">Sync now</button><button class="btn small ghost" id="export">Download everything (JSON)</button></div>
      <details><summary class="small">Disconnect this device</summary>
        <p class="small">Removes the access token from this device. Unsynced changes are lost, so sync first.</p>
        <button class="btn small danger" id="disconnect">Disconnect</button></details>
    </section>
    <section class="card"><h2>About</h2><p class="muted small">Topics and planned hours come from your study plan; each competency's share is from the PEBC 2026 blueprint (Part I). Topic list published ${esc(app.blueprint.built || "")}.</p></section>`;
  bindExamPicker(root);
  root.querySelectorAll("[data-d]").forEach(b => b.onclick = () => b.classList.toggle("on"));
  root.querySelector("#save").onclick = async () => {
    const exam = root.querySelector("#exam").value, weekly = Math.round(+root.querySelector("#weekly").value * 60);
    const days = [...root.querySelectorAll("[data-d].on")].map(b => +b.dataset.d);
    const target = clamp(+root.querySelector("#target").value / 100, 0.4, 1);
    const list = root.querySelector("#resources").value.split(",").map(x => x.trim()).filter(Boolean).slice(0, 12);
    if (!days.length) return toast("Choose at least one study day.");
    const opts = { celebrate: false };
    if (!exam && root.querySelector("#exam-range").value) return toast("Choose the exact day you booked.");
    if (exam && exam !== (s.examDate || "")) await record("set", { key: "examDate", val: exam }, opts);
    if (weekly > 0 && weekly !== set.weekly) await record("set", { key: "weeklyMinutes", val: weekly }, opts);
    if (days.join() !== set.days.join()) await record("set", { key: "studyDays", val: days }, opts);
    if (Math.abs(target - set.target) > 0.001) await record("set", { key: "target", val: target }, opts);
    if (list.join("|") !== resources().join("|")) await record("set", { key: "resources", val: list }, opts);
    toast("Saved. The plan has been rebuilt.");
  };
  root.querySelector("#switch").onclick = () => { sessionStorage.setItem("pebcplan-switching", "1"); localStorage.removeItem("pebcplan-user"); app.user = null; app.learner = null; go("today"); };
  root.querySelector("#redo").onclick = async () => { await record("set", { key: "setupDone", val: false }, { celebrate: false }); go("today"); };
  root.querySelector("#sync").onclick = async () => { await syncNow(); settings(root); };
  root.querySelector("#export").onclick = async () => {
    const events = await data.localEvents(app.user);
    download(`pebc-plan-${dayKey()}.json`, JSON.stringify({ learner: app.learner, events: events.map(({ pending, u, ...e }) => e) }, null, 1), "application/json");
  };
  root.querySelector("#disconnect").onclick = () => { remote.clearConfig(); localStorage.removeItem("pebcplan-user"); location.reload(); };
}

// ---------- connect, learners, no content ----------
function connect(root) {
  root.innerHTML = `
    <header><h1>Connect this device</h1></header>
    <section class="card">
      <p>Your plan and progress live in your private GitHub repository. Enter it once on each device.</p>
      <label class="field">Repository (owner/name) <input id="repo" placeholder="owner/pebc-data" autocomplete="off"></label>
      <label class="field">Access token <input id="token" type="password" autocomplete="off" placeholder="github_pat_…"></label>
      <p class="muted small">Use a fine-grained token limited to that repository, with Contents set to read and write.</p>
      <button class="btn" id="go">Connect</button>
      <p id="msg" class="error small"></p>
    </section>`;
  root.querySelector("#go").onclick = async () => {
    const cfg = { repo: root.querySelector("#repo").value.trim(), token: root.querySelector("#token").value.trim() };
    const msg = root.querySelector("#msg");
    if (!/^[\w.-]+\/[\w.-]+$/.test(cfg.repo) || !cfg.token) { msg.textContent = "Enter the repository as owner/name and paste the token."; return; }
    msg.textContent = "Checking…";
    try { await remote.checkAccess(cfg); remote.saveConfig(cfg); location.reload(); }
    catch (error) { msg.textContent = error.message; }
  };
}

async function learners(root) {
  root.innerHTML = `<header><h1>Who's studying?</h1></header><section class="card"><p class="muted">Loading…</p></section>`;
  let list;
  try { list = await data.listLearners(); }
  catch (error) { root.innerHTML = `<header><h1>Who's studying?</h1></header><section class="card"><p class="error">${esc(error.message)}</p><button class="btn" onclick="location.reload()">Try again</button></section>`; return; }
  // One learner and nobody chose "Switch learner": go straight to her plan.
  if (list.learners.length === 1 && !sessionStorage.getItem("pebcplan-switching")) return chooseLearner(list.learners[0]);
  sessionStorage.removeItem("pebcplan-switching");
  root.innerHTML = `
    <header><h1>Who's studying?</h1></header>
    <section class="card">
      ${list.learners.map(l => `<button class="btn wide" data-id="${esc(l.id)}">${esc(l.name)}</button>`).join("") || `<p class="muted">No learners yet.</p>`}
    </section>
    <section class="card">
      <h2>Someone new</h2>
      <div class="inline"><input id="name" placeholder="First name" maxlength="40"><button class="btn small" id="add">Add</button></div>
    </section>`;
  root.querySelectorAll("[data-id]").forEach(b => b.onclick = () => chooseLearner(list.learners.find(l => l.id === b.dataset.id)));
  root.querySelector("#add").onclick = async () => {
    const name = root.querySelector("#name").value.trim();
    if (!name) return toast("Enter a name.");
    try { await chooseLearner(await data.createLearner(name)); }
    catch (error) { toast(error.message); }
  };
}

function noContent(root) {
  root.innerHTML = `<header><h1>Almost there</h1></header><section class="card"><p>${esc(app.contentError || "Connect to the internet once so this device can download the plan's topic list.")}</p><button class="btn" onclick="location.reload()">Try again</button></section>`;
}

export const screens = { today, plan, topics: topicsScreen, edit: editScreen, add: addScreen, topic, day: dayScreen, pick: pickScreen, log, progress, history, setup, settings, connect, learners, noContent, fixlog: fixLog, checkin };
