// Screens. Each one renders from app state and records events; the plan recomputes itself.
import { app, record, go, render, toast, syncNow, chooseLearner, timer } from "./app.js";
import * as remote from "./remote.js";
import * as data from "./data.js";
import { ACTS, CONF, LEARNED } from "./model.js";
import { STATUS } from "./planner.js";
import { note } from "./notes.js";
import { esc, plural, minutesLabel, hoursLabel, pct, dayKey, addDays, weekOf, shortDate, longDate, daysBetween, WEEKDAYS, clamp } from "./util.js";

const greeting = () => { const h = new Date().getHours(); return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"; };
const topicOf = id => app.blueprint.topics.find(t => t.id === id);
const topicTitle = id => topicOf(id)?.title || id || "";
const compName = id => app.blueprint.competencies.find(c => c.id === id)?.name || id;
const ACT_LABEL = { learn: "Learn", practice: "Practise", review: "Review", mock: "Mock exam", mockreview: "Mock review" };
const blockTitle = b => b.topic ? topicTitle(b.topic) : b.act === "mock" ? "Full timed mock exam" : "Go through your mock";
const DEFAULT_RESOURCES = ["Textbook", "Gemini Notebook", "Pharmachieve", "CPS", "Course or video", "My notes", "Other"];
const resources = () => app.plan.set.resources || DEFAULT_RESOURCES;
let ticker = null;

function fitLine(plan) {
  if (plan.phase === "unset") return { cls: "warn", text: "Set your exam date to build the plan" };
  if (plan.phase === "after") return { cls: "", text: "Your exam date has passed. Set the next one in Settings." };
  if (plan.phase === "examday") return { cls: "good", text: "Exam day. You've prepared for this. Good luck!" };
  if (plan.phase === "final") return { cls: "good", text: "Final phase: mock exams and review" };
  // Framed as what the plan does about it, never as failure.
  if (plan.fit === "fits") return { cls: "good", text: "On track: everything fits" };
  return { cls: "warn", text: `${plan.fit === "tight" ? "Nearly on track" : "Lighter pass"}: ${pct(plan.depth)} of the full plan` };
}

function blockList(blocks, { actions = false } = {}) {
  return `<ul class="blocks">${blocks.map(b => `
    <li class="block">
      <span class="act act-${b.act}">${ACT_LABEL[b.act]}</span>
      <span class="block-main"><span class="block-title">${esc(blockTitle(b))}</span>${b.why ? `<span class="block-why">${esc(b.why)}</span>` : ""}</span>
      <span class="block-min">${minutesLabel(b.min)}</span>
      ${actions ? `<span class="block-actions"><button class="btn small ghost" data-timer="${esc(b.topic || "")}|${b.act}">Start</button><a class="btn small ghost" href="#/log/${esc(b.topic || "-")}/${b.act === "mockreview" ? "review" : b.act}/${Math.round(b.min)}">Log</a></span>` : ""}
    </li>`).join("")}</ul>`;
}

function bindTimers(root) {
  root.querySelectorAll("[data-timer]").forEach(b => b.onclick = () => {
    const [topic, act] = b.dataset.timer.split("|");
    timer.start(topic || null, act === "mockreview" ? "review" : act);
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
    <h2>${esc(t.topic ? topicTitle(t.topic) : ACT_LABEL[t.act])}</h2>
    <p class="big-number" id="elapsed">${min < 60 ? `${min} min` : minutesLabel(min)}</p>
    <div class="actions"><button class="btn" id="stop">Stop and log</button><button class="link-btn" id="cancel-timer">Discard</button></div>
  </section>`;
}
function bindTimerCard(root) {
  const stop = root.querySelector("#stop");
  if (!stop) return;
  stop.onclick = () => { const t = timer.stop(); go(`log/${t.topic || "-"}/${t.act}/${t.min}`); };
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

// ---------- today ----------
function today(root) {
  const { plan, state, goals } = app;
  const fit = fitLine(plan);
  const t = plan.today || { blocks: [], cap: 0, logged: 0 };
  const target = (t.cap || 0) + (t.logged || 0);
  const thisWeek = weekOf(dayKey());
  const weekGoal = state.weeks[thisWeek] ?? plan.set.weekly;
  const weekDone = goals.weeks.at(-1)?.current ? goals.weeks.at(-1).logged : 0;
  const askWeek = state.weeks[thisWeek] === undefined && localStorage.getItem("pebcplan-asked") !== thisWeek && plan.phase !== "unset";
  const next = app.badges.filter(b => !b.earned && b.progress !== null).sort((a, b) => b.progress - a.progress)[0];
  const welcome = plan.gapDays !== null && plan.gapDays >= 5;
  const lastEarned = app.badges.filter(b => b.earned).length;
  const L = app.learner, days = plan.daysLeft;
  const message = note(L, plan.phase === "examday" ? "examDay" : plan.phase === "final" && days % 2 === 0 && note(L, "finalPhase") ? "finalPhase" : "daily", { days });
  const signoff = note(L, "signoff");
  root.innerHTML = `
    <header>
      <h1>${greeting()}, ${esc(L.name)}</h1>
      <p class="muted">${days > 0 ? `<b class="count">${plural(days, "day")}</b> to your exam · ${esc(shortDate(plan.set.examDate))}` : ""}</p>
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
    </section>` : ""}
    ${plan.phase === "unset" ? `<section class="card"><p>Set your exam date and weekly hours, and the plan builds itself.</p><a class="btn" href="#/settings">Set exam date</a></section>` : ""}
    ${askWeek ? `
    <section class="card" id="week-ask">
      <h2>How much time do you have this week?</h2>
      <p class="muted small">Plan for the week you really have. The plan adjusts around it.</p>
      <div class="chips">${[...new Set([Math.max(60, plan.set.weekly - 300), plan.set.weekly, plan.set.weekly + 300])].map(m => `<button class="chip${m === plan.set.weekly ? " on" : ""}" data-week="${m}">${hoursLabel(m)}</button>`).join("")}
        <button class="chip" data-week="0">Week off</button></div>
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
  root.querySelectorAll("[data-week]").forEach(b => b.onclick = async () => {
    localStorage.setItem("pebcplan-asked", thisWeek);
    await record("week", { w: thisWeek, min: +b.dataset.week });
    toast(+b.dataset.week ? `Planned ${hoursLabel(+b.dataset.week)} this week.` : "Week off. The plan moves around it.");
    render();
  });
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
    const r = p.pace.ratio;
    verdict += `<p class="small muted" id="pace">${!p.pace.topics
      ? "Topic hours start from the study plan and adjust to your pace as you log study and say how much you've covered."
      : Math.abs(r - 1) < 0.08 ? `You're covering material at about the planned pace (from ${plural(p.pace.topics, "topic")}).`
      : `Covering material is taking you ${paceWords(r)} (from ${plural(p.pace.topics, "topic")}), so the remaining estimates have been ${r > 1 ? "raised" : "trimmed"}.`}</p>`;
  }
  const mainDays = p.finalStart ? Math.max(0, daysBetween(p.todayKey, p.finalStart)) : 0;
  const finalDays = p.finalStart ? p.daysLeft - mainDays : 0;
  const groups = blueprint.competencies.map(c => {
    const topics = blueprint.topics.filter(t => t.competency === c.id);
    return `<div class="group"><h3>${esc(c.name)} <span class="muted small">· ${pct(c.mcq)} of the exam</span></h3>
      ${topics.map(t => { const v = p.views[t.id]; return `
        <a class="trow s-${v.status}" href="#/topic/${t.id}" data-topic="${t.id}">
          <span class="trow-title">${esc(t.title)}</span>
          <span class="pill s-${v.status}">${STATUS[v.status]}</span>
          <span class="bar"><i style="width:${Math.round(v.cov * 100)}%"></i></span>
          <span class="trow-meta">${pct(v.cov)} covered${v.acc !== null ? ` · ${pct(v.acc)} on questions` : ""}${v.nextReview ? ` · review ${v.nextReview <= p.todayKey ? "due" : shortDate(v.nextReview)}` : ""}</span>
        </a>`; }).join("")}</div>`;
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
      <p class="small muted">Your usual week. To change just one week, use the week's own button below.</p>
    </section>
    ${p.weeks.length ? `<h2 class="section-title">Week by week</h2>
    ${p.weeks.map((wk, i) => `
      <details class="card week-card${wk.final ? " final" : ""}" ${i < 2 ? "open" : ""} data-w="${wk.w}">
        <summary><span class="row"><b>${i === 0 ? "This week" : i === 1 ? "Next week" : `Week of ${shortDate(wk.w)}`}${wk.final ? ` <span class="pill warn">Final phase</span>` : ""}</b>
          <span class="small muted">${i === 0 && wk.logged ? `${hoursLabel(wk.logged)} done · ` : ""}${hoursLabel(wk.planned)} planned</span></span></summary>
        ${wk.blocks.length ? blockList(wk.blocks) : `<p class="muted small">Nothing planned${wk.goal === 0 ? ": week off" : ""}.</p>`}
        <div class="chips small-chips"><span class="small muted">This week only:</span>
          ${[0, Math.round(weekly / 2), weekly, weekly + 300].map(m => `<button class="chip${(state.weeks[wk.w] ?? weekly) === m ? " on" : ""}" data-wk="${wk.w}" data-min="${m}">${m ? hoursLabel(m) : "Off"}</button>`).join("")}</div>
      </details>`).join("")}` : ""}
    <h2 class="section-title">Topics</h2>
    <section class="card topics">${groups}</section>`;
  root.querySelectorAll("[data-weekly]").forEach(b => b.onclick = async () => { await record("set", { key: "weeklyMinutes", val: +b.dataset.weekly }); render.keepScroll = true; render(); });
  root.querySelectorAll("[data-wk]").forEach(b => b.onclick = async () => { await record("week", { w: b.dataset.wk, min: +b.dataset.min }); render.keepScroll = true; render(); });
}

// ---------- topic ----------
function paceWords(ratio) {
  return ratio >= 1 ? `about ${ratio.toFixed(1)}× the planned time` : `about ${Math.round((1 - ratio) * 100)}% less time than planned`;
}

function estimateText(t, v) {
  const est = `<b>${hoursLabel(v.planned)}</b>`;
  if (v.own) return `Your own estimate: ${est}.`;
  const st = app.state.topics[t.id];
  const ownEvidence = st && st.paceCov >= 0.05;
  const practice = v.adapt === "extra" ? " Practice time is up because recent scores are under 60%." : v.adapt === "enough" ? " Practice time is down because scores are strong." : "";
  if (Math.abs(v.ratio - 1) < 0.08 && !practice)
    return `Estimated ${est}, as in the study plan.${ownEvidence ? " You're covering this topic at about the planned pace." : " It adjusts as you log study and say how much you've covered."}`;
  return `Estimated ${est} (study plan: ${t.hours} h). ${Math.abs(v.ratio - 1) >= 0.08 ? `Covering material is taking ${paceWords(v.ratio)}${ownEvidence ? " on this topic" : " on the topics so far"}.` : ""}${practice}`;
}

function topic(root, id) {
  const t = topicOf(id);
  if (!t) return go("plan");
  const v = app.plan.views[id];
  const logs = app.state.logs.filter(l => l.topic === id);
  const covSteps = [0, 0.25, 0.5, 0.75, 1];
  const nearest = covSteps.reduce((a, b) => (Math.abs(b - v.cov) < Math.abs(a - v.cov) ? b : a));
  const hours = Math.round(v.planned / 60 * 2) / 2;
  root.innerHTML = `
    <header><a class="back" href="#/plan">← Plan</a><h1>${esc(t.title)}</h1>
      <p class="muted">${esc(compName(t.competency))} · about ${pct(t.weight)} of the exam</p></header>
    <section class="card">
      <div class="stats">
        <div><b>${pct(v.cov)}</b><span>covered</span></div>
        <div><b>${v.acc !== null ? pct(v.acc) : "–"}</b><span>${v.totalQ ? `on ${v.q} recent questions` : "no questions yet"}</span></div>
        <div><b>${hoursLabel(v.min)}</b><span>of ${hoursLabel(v.planned)} planned</span></div>
      </div>
      <p><span class="pill s-${v.status}">${STATUS[v.status]}</span>
        ${v.nextReview ? ` Next review ${v.nextReview <= app.plan.todayKey ? "<b>due now</b>" : shortDate(v.nextReview)}.` : ""}
        ${v.adapt === "extra" ? " Recent scores are under 60%, so the plan adds extra practice." : v.adapt === "enough" ? " Scores are strong, so practice time for this topic is done." : ""}</p>
      <div class="actions"><a class="btn" href="#/log/${id}/${v.learned ? (v.practiceLeft > 0 ? "practice" : "review") : "learn"}">Log study</a>
        <button class="btn ghost" data-timer="${id}|${v.learned ? (v.practiceLeft > 0 ? "practice" : "review") : "learn"}">Start timer</button></div>
    </section>
    <section class="card">
      <h2>How much have you covered?</h2>
      <p class="muted small">Your own estimate of the first pass. Covered topics get spaced reviews.</p>
      <div class="seg" id="cov">${covSteps.map(c => `<button data-cov="${c}" class="${c === nearest ? "on" : ""}">${pct(c)}</button>`).join("")}</div>
      <h2 class="section-title">How do you feel about it?</h2>
      <div class="seg" id="conf">${[1, 2, 3, 4].map(c => `<button data-conf="${c}" class="${v.conf === c ? "on" : ""}">${CONF[c]}</button>`).join("")}</div>
      <p class="muted small">Used until there are enough practice questions to go on.</p>
    </section>
    <section class="card">
      <h2>Planning</h2>
      <p id="estimate">${estimateText(t, v)}</p>
      ${v.own ? `<button class="link-btn" id="auto-hours">Go back to the automatic estimate</button>` : ""}
      <details${v.own ? " open" : ""}><summary class="small">Set your own estimate</summary>
        <label class="field">Hours this topic needs, start to finish <span class="inline"><input type="number" id="hours" min="0" max="200" step="0.5" value="${hours}"><button class="btn small ghost" id="save-hours">Save</button></span></label>
        <p class="muted small">Your own figure replaces the automatic estimate for this topic.</p></details>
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
  const topicEvent = async (fields, message) => { await record("topic", { topic: id, ...fields }); if (message) toast(message); render.keepScroll = true; render(); };
  root.querySelectorAll("[data-cov]").forEach(b => b.onclick = () => topicEvent({ cov: +b.dataset.cov }, +b.dataset.cov >= LEARNED ? "Covered. Reviews are now scheduled." : "Saved."));
  root.querySelectorAll("[data-conf]").forEach(b => b.onclick = () => topicEvent({ conf: +b.dataset.conf }));
  root.querySelector("#save-hours").onclick = () => {
    const h = +root.querySelector("#hours").value;
    if (!(h >= 0)) return toast("Enter the hours as a number.");
    topicEvent({ hours: h }, "Saved. The plan has been rebuilt.");
  };
  const auto = root.querySelector("#auto-hours");
  if (auto) auto.onclick = () => topicEvent({ hours: null }, "Back to the automatic estimate.");
  root.querySelector("#pin").onclick = () => topicEvent({ pin: !v.pin }, v.pin ? "" : "This topic comes next in the plan.");
  root.querySelector("#skip").onclick = () => topicEvent({ skip: !v.skip }, v.skip ? "Back in the plan." : "Left out. Its time goes to the other topics.");
}

// ---------- log ----------
function log(root, topicArg, actArg, minArg) {
  const s = { day: dayKey(), act: ACTS[actArg] ? actArg : "learn", topic: topicArg && topicOf(topicArg) ? topicArg : (app.plan.today?.blocks?.find(b => b.topic)?.topic || "T01"),
    min: +minArg > 0 ? +minArg : 30, covTouched: false, conf: null, src: "" };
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
      <div id="cov-field">
        <h3 class="section-title">Covered so far: <span id="cov-label"></span></h3>
        <input type="range" id="cov" min="0" max="100" step="5">
        <p class="muted small">Roughly how much of this topic you've been through once. 100% schedules its reviews.</p>
      </div>
      <div id="conf-field">
        <h3 class="section-title">How do you feel about this topic now?</h3>
        <div class="seg" id="conf">${[1, 2, 3, 4].map(c => `<button data-conf="${c}">${CONF[c]}</button>`).join("")}</div>
      </div>
      <h3 class="section-title">Using <span class="muted small">(optional)</span></h3>
      <div class="chips" id="src">${resources().map(r => `<button class="chip" data-src="${esc(r)}">${esc(r)}</button>`).join("")}</div>
      <label class="field">Note <span class="muted small">(optional)</span><textarea id="note" rows="2" maxlength="300" placeholder="What clicked, what to revisit"></textarea></label>
      <button class="btn big" id="save">Save</button>
    </section>`;
  const $ = sel => root.querySelector(sel);
  $("#topic").value = s.topic;
  const view = () => app.plan.views[s.topic];
  const suggestCov = () => {
    const v = view();
    return s.act === "learn" ? Math.min(1, v.cov + (v.learnTarget ? s.min / v.learnTarget : 0)) : v.cov;
  };
  const sync = () => {
    root.querySelectorAll("[data-act]").forEach(b => b.classList.toggle("on", b.dataset.act === s.act));
    root.querySelectorAll("[data-min]").forEach(b => b.classList.toggle("on", +b.dataset.min === s.min));
    root.querySelectorAll("[data-conf]").forEach(b => b.classList.toggle("on", +b.dataset.conf === s.conf));
    root.querySelectorAll("[data-src]").forEach(b => b.classList.toggle("on", b.dataset.src === s.src));
    $("#act-detail").textContent = ACTS[s.act].detail;
    const mock = s.act === "mock";
    $("#topic-field").hidden = mock;
    $("#mock-field").hidden = !mock;
    $("#q-field").hidden = !(s.act === "practice" || mock);
    $("#pct-field").hidden = !mock;
    $("#cov-field").hidden = mock || s.act === "review";
    $("#conf-field").hidden = mock;
    if (!s.covTouched && !mock) $("#cov").value = Math.round(suggestCov() * 20) * 5;
    $("#cov-label").textContent = `${$("#cov").value}%`;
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
  $("#topic").onchange = e => { s.topic = e.target.value; s.covTouched = false; sync(); };
  $("#cov").oninput = () => { s.covTouched = true; $("#cov-label").textContent = `${$("#cov").value}%`; };
  root.querySelectorAll("[data-conf]").forEach(b => b.onclick = () => { s.conf = s.conf === +b.dataset.conf ? null : +b.dataset.conf; sync(); });
  root.querySelectorAll("[data-src]").forEach(b => b.onclick = () => { s.src = s.src === b.dataset.src ? "" : b.dataset.src; sync(); });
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
      if (s.conf) fields.conf = s.conf;
      if (s.act !== "review") {
        const cov = +$("#cov").value / 100;
        if (s.covTouched || s.act === "learn") fields.cov = cov;
      }
    }
    if (s.src) fields.src = s.src;
    const noteText = $("#note").value.trim();
    if (noteText) fields.note = noteText.slice(0, 300);
    $("#save").disabled = true;
    const before = app.plan.views[s.topic]?.learned;
    await record("log", fields);
    const after = app.plan.views[s.topic]?.learned;
    toast(!before && after && s.act !== "mock" ? `${topicTitle(s.topic)} covered. First review is scheduled.` : `Logged ${minutesLabel(min)}. ${note(app.learner, "logged", { seed: Date.now(), days: app.plan.daysLeft })}`, !before && after ? "cheer" : "");
    go("today");
  };
  sync();
}

// ---------- progress ----------
function ring(value, label, sub, target = null) {
  return `<div class="ring-wrap"><div class="ring" style="--p:${clamp(value ?? 0, 0, 1)}"${target ? ` data-target="${target}"` : ""}><span>${value === null ? "–" : pct(value)}</span></div><b>${esc(label)}</b><span class="muted small">${esc(sub)}</span></div>`;
}

function progress(root) {
  const { state, plan: p, ready, goals, blueprint } = app;
  const set = p.set;
  const recent = goals.weeks.slice(-8);
  const maxWeek = Math.max(1, ...recent.map(w => Math.max(w.logged, w.goal)));
  // Calendar: the last 12 weeks, Monday to Sunday.
  const start = addDays(weekOf(dayKey()), -77);
  const cells = [];
  for (let i = 0; i < 84; i++) {
    const day = addDays(start, i), min = state.byDay[day] || 0;
    const level = min === 0 ? 0 : min < 45 ? 1 : min < 90 ? 2 : min < 150 ? 3 : 4;
    cells.push(`<i class="l${level}${day > dayKey() ? " future" : ""}" title="${shortDate(day)}: ${minutesLabel(min)}"></i>`);
  }
  const byAct = {}, bySrc = {};
  for (const l of state.logs) { byAct[l.act] = (byAct[l.act] || 0) + l.min; if (l.src) bySrc[l.src] = (bySrc[l.src] || 0) + l.min; }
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
    <section class="card">
      <h2>Last 12 weeks</h2>
      <div class="cal">${cells.join("")}</div>
      <div class="row small muted"><span>${shortDate(start)}</span><span>less <i class="key l1"></i><i class="key l2"></i><i class="key l3"></i><i class="key l4"></i> more</span></div>
    </section>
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
      ${Object.keys(bySrc).length ? `<h3 class="section-title">By resource</h3>${Object.entries(bySrc).sort((a, b) => b[1] - a[1]).map(([k, m]) => `<div class="bar-row"><span>${esc(k)}</span><span class="bar"><i style="width:${Math.round(m / srcMax * 100)}%"></i></span><span class="small">${hoursLabel(m)}</span></div>`).join("")}` : ""}
    </section>
    <a class="btn ghost" href="#/history">All sessions</a>`;
}

function historyList(logs, removable) {
  let last = "";
  return `<ul class="history">${logs.map(l => {
    const head = l.day !== last ? `<li class="h-day">${esc(longDate(l.day))}</li>` : "";
    last = l.day;
    const what = l.act === "mock" ? esc(l.name || "Mock exam") : esc(topicTitle(l.topic));
    const extra = [l.q ? `${l.ok}/${l.q} correct` : "", l.pct !== null && l.pct !== undefined ? `${l.pct}%` : "", l.cov !== null && l.cov !== undefined && l.act !== "mock" ? `${pct(l.cov)} covered` : "", l.conf ? CONF[l.conf] : "", l.src].filter(Boolean).join(" · ");
    return `${head}<li class="h-item"><span class="act act-${l.act}">${ACT_LABEL[l.act] || l.act}</span>
      <span class="block-main"><span class="block-title">${what}</span>${extra ? `<span class="block-why">${esc(extra)}</span>` : ""}${l.note ? `<span class="block-why">“${esc(l.note)}”</span>` : ""}</span>
      <span class="block-min">${minutesLabel(l.min)}</span>${removable ? `<button class="icon" data-undo="${esc(l.id)}" aria-label="Remove">✕</button>` : ""}</li>`;
  }).join("")}</ul>`;
}

function history(root) {
  const logs = app.state.logs;
  root.innerHTML = `<header><a class="back" href="#/progress">← Progress</a><h1>All sessions</h1><p class="muted">${plural(logs.length, "session")} · ${hoursLabel(app.state.totalMin)}</p></header>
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
    const rows = [["date", "activity", "topic", "minutes", "questions", "correct", "score_pct", "covered_pct", "confidence", "resource", "note"]];
    for (const l of logs.slice().reverse()) rows.push([l.day, l.act, l.act === "mock" ? l.name : `${l.topic} ${topicTitle(l.topic)}`, l.min, l.q || "", l.q ? l.ok : "", l.pct ?? "", l.cov !== null ? Math.round(l.cov * 100) : "", l.conf ? CONF[l.conf] : "", l.src, l.note]);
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
  const examValue = s.examDate || d.examDate || "";
  const weeklyValue = (Number(s.weeklyMinutes) || Number(d.weeklyHours) * 60 || 600) / 60;
  const welcome = note(app.learner, "welcome"), signoff = note(app.learner, "signoff");
  root.innerHTML = `
    <header><h1>${app.learner.notes ? `${esc(app.learner.name)}, let's build your plan` : "Let's build your plan"}</h1><p class="muted">Three questions. You can change any answer later.</p></header>
    <section class="card note"><p class="note-text">${esc(welcome)}</p>${signoff ? `<p class="note-sign">${esc(signoff)}</p>` : ""}</section>
    <section class="card">
      <h2>1. When is your exam?</h2>
      <input type="date" id="exam" value="${esc(examValue)}" min="${dayKey()}">
      <p class="muted small">PEBC Qualifying Exam Part I (MCQ). Check the date in your PEBC account.</p>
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
  root.querySelectorAll("[data-d]").forEach(b => b.onclick = () => b.classList.toggle("on"));
  root.querySelectorAll(".seg.mini button").forEach(b => b.onclick = () => b.parentElement.querySelectorAll("button").forEach(x => x.classList.toggle("on", x === b)));
  root.querySelector("#build").onclick = async () => {
    const exam = root.querySelector("#exam").value;
    const weekly = Math.round(+root.querySelector("#weekly").value * 60);
    const chosen = [...root.querySelectorAll("[data-d].on")].map(b => +b.dataset.d);
    const msg = root.querySelector("#msg");
    if (!exam || exam <= dayKey()) return (msg.textContent = "Choose an exam date in the future.");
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
      <label class="field">Exam date <input type="date" id="exam" value="${esc(s.examDate || "")}"></label>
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
  root.querySelectorAll("[data-d]").forEach(b => b.onclick = () => b.classList.toggle("on"));
  root.querySelector("#save").onclick = async () => {
    const exam = root.querySelector("#exam").value, weekly = Math.round(+root.querySelector("#weekly").value * 60);
    const days = [...root.querySelectorAll("[data-d].on")].map(b => +b.dataset.d);
    const target = clamp(+root.querySelector("#target").value / 100, 0.4, 1);
    const list = root.querySelector("#resources").value.split(",").map(x => x.trim()).filter(Boolean).slice(0, 12);
    if (!days.length) return toast("Choose at least one study day.");
    const opts = { celebrate: false };
    if (exam !== (s.examDate || "")) await record("set", { key: "examDate", val: exam }, opts);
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

export const screens = { today, plan, topic, log, progress, history, setup, settings, connect, learners, noContent };
