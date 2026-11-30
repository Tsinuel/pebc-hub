// The adaptive plan. Recomputed from scratch on every change, so it always reflects
// what has actually been done, the time that is actually available, and how practice is going.
//
// Each topic's hours start from the study plan and then follow the learner's real pace (or her
// own figure), split into learning (60%) and practice questions (40%, more when scores are low,
// less when they are high). Once a topic is covered, reviews follow at
// widening gaps (about 7, 21 and 45 days; sooner when practice is weak, later when strong).
// The last 10-21 days before the exam are the final phase: timed mock exams, then a final
// review of every topic, weakest and heaviest first.
//
// The learner can change any day: she can put a topic (or a subtopic) on a day ("put"), or keep
// a topic off a day ("skip", a postponement). Those choices are fixed points; everything else is
// still planned around them, and the time she chose counts as done work.
import { addDays, daysBetween, dayKey, weekOf, weekday, clamp } from "./util.js";
import { LEARNED, minutesInWeek, recentAccuracy, pinKey } from "./model.js";
import { coverage, learnedDay, hasParts } from "./tree.js";

export const SPLIT = { learn: 0.6, practice: 0.4 };
export const REVIEW_GAPS = [7, 21, 45];
export const MOCK_MIN = 270, MOCK_REVIEW_MIN = 90;
const CONF_QUALITY = { 1: 0.45, 2: 0.6, 3: 0.72, 4: 0.85 };
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const round5 = x => Math.round(x / 5) * 5;
const NONE = new Set();

export function settingsOf(state) {
  const s = state.settings;
  const days = Array.isArray(s.studyDays) && s.studyDays.length ? s.studyDays.map(Number).sort() : ALL_DAYS;
  return {
    examDate: s.examDate || null,
    weekly: Number(s.weeklyMinutes) || 600,
    days,
    target: Number(s.target) || 0.7,
    resources: Array.isArray(s.resources) ? s.resources : null,
  };
}

const EMPTY = { hours: null, skip: false, pin: 0, cov: 0, covSet: false, conf: null, learnedDay: null, learnMin: 0, practiceMin: 0, reviewMin: 0, min: 0, q: 0, ok: 0, practice: [], reviews: [], lastDay: null, logs: 0, covStart: null, paceMin: 0, paceCov: 0 };

// Learning pace: how long covering material actually takes, compared with the study plan's
// estimates, from every topic with coverage reports. Starts at 1 (as planned) and moves only
// as evidence builds up; capped between half and double.
const PACE_PRIOR = 240, TOPIC_PRIOR = 120;

// What is known about a topic that is tracked by its parts: coverage from the parts, and (for pace)
// the learning time against it. Null when the topic has no parts or nothing has been recorded.
export function partsOf(blueprint, state, topic, tp = EMPTY) {
  if (!hasParts(blueprint, topic.id)) return null;
  const cov = coverage(blueprint, state, topic.id);
  if (cov === null) return null;
  const own = tp.paceCov >= 0.05;
  return { cov, day: learnedDay(blueprint, state, topic.id), paceMin: own ? tp.paceMin : tp.learnMin, paceCov: own ? tp.paceCov : cov };
}

export function learningPace(blueprint, state) {
  let spent = 0, planned = 0, topics = 0;
  for (const t of blueprint.topics) {
    const tp = state.topics[t.id];
    if (!tp || tp.hours !== null) continue;
    const parts = partsOf(blueprint, state, t, tp);
    const min = parts ? parts.paceMin : tp.paceMin, cov = parts ? parts.paceCov : tp.paceCov;
    if (cov < 0.05 || min <= 0) continue;
    spent += min;
    planned += cov * t.hours * 60 * SPLIT.learn;
    topics++;
  }
  return { ratio: clamp((spent + PACE_PRIOR) / (planned + PACE_PRIOR), 0.5, 2), topics, spent, planned };
}

// Each topic's estimate moves with progress: the overall pace, refined by the topic's own
// evidence. A learner's own figure for a topic replaces the estimate entirely.
export function topicView(topic, tp = EMPTY, today = dayKey(), pace = 1, parts = null) {
  const own = tp.hours !== null && tp.hours !== undefined;
  const base = Math.max(0, (own ? tp.hours : topic.hours) * 60);
  const paceMin = parts ? parts.paceMin : tp.paceMin, paceCov = parts ? parts.paceCov : tp.paceCov;
  const ratio = own ? 1 : clamp((paceMin + TOPIC_PRIOR * pace) / (paceCov * base * SPLIT.learn + TOPIC_PRIOR), 0.5, 2.5);
  const learnTarget = base * SPLIT.learn * ratio;
  // Without an explicit "how much is covered", estimate from time spent, but never call it finished.
  // A topic tracked by its parts takes its coverage from them.
  const cov = parts ? parts.cov : tp.covSet ? tp.cov : Math.min(0.8, learnTarget ? tp.learnMin / learnTarget : 0);
  const learnedOn = parts ? (parts.cov >= LEARNED ? parts.day || tp.learnedDay || today : null) : tp.learnedDay;
  const recent = recentAccuracy(tp);
  let practiceTarget = base * SPLIT.practice, adapt = null;
  if (recent.q >= 20 && recent.acc < 0.6) { practiceTarget *= 1.4; adapt = "extra"; }
  else if (recent.q >= 30 && recent.acc >= 0.8) { practiceTarget = Math.min(practiceTarget, tp.practiceMin); adapt = "enough"; }
  const learnLeft = learnTarget * (1 - cov);
  const practiceLeft = Math.max(0, practiceTarget - tp.practiceMin);
  const planned = learnTarget + practiceTarget;
  const quality = recent.q >= 10 ? recent.acc : tp.conf ? CONF_QUALITY[tp.conf] : null;
  const factor = quality === null ? 1 : quality < 0.6 ? 0.6 : quality >= 0.8 ? 1.4 : 1;
  const learned = cov >= LEARNED;
  const reviewsSince = learned && learnedOn ? tp.reviews.filter(d => d >= learnedOn) : [];
  let nextReview = null;
  if (learned && reviewsSince.length < REVIEW_GAPS.length) {
    const from = reviewsSince.at(-1) || learnedOn || today;
    nextReview = addDays(from, Math.round(REVIEW_GAPS[reviewsSince.length] * factor));
  }
  let status;
  if (tp.skip) status = "skipped";
  else if (!learned && cov === 0 && !tp.logs) status = "todo";
  else if (!learned) status = "learning";
  else if (quality !== null && quality < 0.6) status = "weak";
  else if (practiceLeft > 0) status = "practising";
  else if (quality !== null && quality >= 0.75 && reviewsSince.length >= 1) status = "solid";
  else status = "reviewing";
  return {
    id: topic.id, topic, planned, base, ratio, own, evidence: paceCov >= 0.05, byParts: !!parts, learnTarget, practiceTarget, cov, learnLeft, practiceLeft, adapt,
    acc: recent.acc, q: recent.q, totalQ: tp.q, conf: tp.conf, quality, factor, learned,
    reviewsDone: reviewsSince.length, nextReview, reviewBlock: clamp(round5(planned * 0.08), 20, 60),
    status, skip: tp.skip, pin: tp.pin, min: tp.min, lastDay: tp.lastDay, learnedDay: learnedOn,
  };
}

export const STATUS = {
  todo: "Not started", learning: "Learning", practising: "Practising", reviewing: "Reviewing",
  weak: "Needs work", solid: "Solid", skipped: "Left out",
};

// Capacity in minutes for each day from today until the day before the exam.
function capacities(state, set, today, examDate) {
  const perStudyDay = w => (state.weeks[w] ?? set.weekly) / set.days.length;
  const thisWeek = weekOf(today);
  const loggedToday = state.byDay[today] || 0;
  const before = minutesInWeek(state, thisWeek) - loggedToday;
  const remainingDays = set.days.filter(d => d >= weekday(today)).length;
  const caps = [];
  for (let day = today; day < examDate; day = addDays(day, 1)) {
    let cap = 0;
    if (set.days.includes(weekday(day))) {
      if (weekOf(day) === thisWeek) {
        const share = remainingDays ? Math.max(0, (state.weeks[thisWeek] ?? set.weekly) - before) / remainingDays : 0;
        cap = day === today ? Math.max(0, share - loggedToday) : share;
      } else cap = perStudyDay(weekOf(day));
    }
    if (addDays(day, 1) === examDate) cap *= 0.5;      // keep the last day light
    caps.push({ day, cap: round5(cap) });
  }
  return caps;
}

// Two streams run side by side, clinical topics and everything else, so study alternates
// between them and both finish at about the same time. Within a stream: pinned topics first,
// then ones already started, then the largest share of the exam, never before a prerequisite.
function streamOrder(list) {
  const ids = new Set(list.map(v => v.id));
  const placed = new Set(), out = [];
  const key = v => [v.pin ? 1 : 0, v.pin, v.status === "learning" || v.status === "practising" ? 1 : 0, v.topic.weight];
  const better = (a, b) => { const x = key(a), y = key(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i]; return a.id < b.id; };
  while (out.length < list.length) {
    const rest = list.filter(v => !placed.has(v.id));
    const ready = rest.filter(v => (v.topic.depends || []).every(d => !ids.has(d) || placed.has(d)));
    const pool = ready.length ? ready : rest;
    const best = pool.reduce((a, b) => (better(b, a) ? b : a));
    placed.add(best.id);
    out.push(best);
  }
  return out;
}

export function buildPlan(blueprint, state, now = Date.now()) {
  const set = settingsOf(state);
  const today = dayKey(now);
  const pace = learningPace(blueprint, state);
  const views = {};
  for (const t of blueprint.topics) views[t.id] = topicView(t, state.topics[t.id], today, pace.ratio, partsOf(blueprint, state, t, state.topics[t.id]));
  const gapDays = state.lastDay ? daysBetween(state.lastDay, today) : null;
  const base = { set, todayKey: today, views, pace, gapDays, days: [], weeks: [], skipped: [], depth: 1, needed: 0, usable: 0 };
  if (!set.examDate) return { ...base, phase: "unset" };
  const daysLeft = daysBetween(today, set.examDate);
  if (daysLeft < 0) return { ...base, phase: "after", daysLeft };
  if (daysLeft === 0) return { ...base, phase: "examday", daysLeft };

  const finalDays = daysLeft >= 42 ? clamp(Math.round(daysLeft * 0.15), 10, 21) : Math.round(daysLeft * 0.25);
  const finalStart = addDays(set.examDate, -finalDays);
  const caps = capacities(state, set, today, set.examDate);
  const mainCap = caps.filter(c => c.day < finalStart).reduce((s, c) => s + c.cap, 0);
  const finalCap = caps.filter(c => c.day >= finalStart).reduce((s, c) => s + c.cap, 0);

  // Does the remaining work fit? About 12% of the main phase goes to reviews. The final phase
  // is kept for mocks and review, unless the exam is so close that there is hardly a main phase.
  const active = Object.values(views).filter(v => !v.skip);
  const mainDayCount = caps.filter(c => c.day < finalStart).length;
  const usable = mainCap * 0.88 + (mainDayCount < 21 ? finalCap * 0.4 : 0);
  let needed = active.reduce((s, v) => s + v.learnLeft + v.practiceLeft, 0);
  let depth = needed > 0 ? Math.min(1, usable / needed) : 1;
  const fullDepthNeed = needed;
  // Short of time, every topic gets a lighter pass. Only below 40% are whole topics left for
  // last, smallest share of the exam first, and never one already covered.
  const skipped = [];
  if (depth < 0.4) {
    for (const v of active.slice().sort((a, b) => a.topic.weight - b.topic.weight)) {
      if (needed * 0.4 <= usable) break;
      if (v.learned || v.learnLeft + v.practiceLeft <= 0) continue;
      skipped.push(v.id);
      needed -= v.learnLeft + v.practiceLeft;
    }
    depth = needed > 0 ? Math.min(1, usable / needed) : 1;
  }
  const weeklyForFull = fullDepthNeed > 0 && usable > 0 ? set.weekly * fullDepthNeed / usable : fullDepthNeed > 0 ? Infinity : 0;

  // ---------- simulate day by day ----------
  const work = {}, rev = {};
  for (const v of active) {
    const out = skipped.includes(v.id);
    work[v.id] = { learn: out ? 0 : v.learnLeft * depth, practice: out ? 0 : v.practiceLeft * depth };
    rev[v.id] = { next: v.nextReview, k: v.reviewsDone, factor: v.factor, block: v.reviewBlock, learned: v.learned };
  }
  const streams = {
    clinical: streamOrder(active.filter(v => v.topic.competency === "clinical" && !skipped.includes(v.id))),
    other: streamOrder(active.filter(v => v.topic.competency !== "clinical" && !skipped.includes(v.id))),
  };
  const remaining = s => streams[s].reduce((sum, v) => sum + work[v.id].learn + work[v.id].practice, 0);
  const weakness = v => v.topic.weight * (1.05 - (v.quality ?? 0.6));

  // Mock exams in the final phase: 1-3, minus any already done recently.
  const wantMocks = finalDays >= 14 ? 3 : finalDays >= 7 ? 2 : finalDays >= 3 ? 1 : 0;
  const recentMocks = state.mocks.filter(m => m.day >= addDays(finalStart, -7)).length;
  const mockSlots = caps.filter(c => c.day >= finalStart && c.day <= addDays(set.examDate, -3) && c.cap > 0 && c.day !== today);
  const nMocks = Math.min(Math.max(0, wantMocks - recentMocks), mockSlots.length);
  const mockDays = new Set();
  for (let i = 0; i < nMocks; i++) mockDays.add(mockSlots[nMocks === 1 ? 0 : Math.round(i * (mockSlots.length - 1) / (nMocks - 1))].day);
  const reviewedInFinal = new Set(state.logs.filter(l => l.act === "review" && l.day >= finalStart).map(l => l.topic));
  // Final review: a short pass over every topic first, then longer passes over the weakest half.
  let sweep = [], sweepPass = 0;
  const refillSweep = () => {
    const pool = active.filter(v => !skipped.includes(v.id));
    sweep = pool.filter(v => !(sweepPass === 0 && reviewedInFinal.has(v.id))).sort((a, b) => weakness(b) - weakness(a));
    if (sweepPass > 0) sweep = sweep.slice(0, Math.max(3, Math.ceil(sweep.length / 2)));
    sweepPass++;
  };
  const sweepBlock = v => sweepPass <= 1 ? clamp(round5(v.planned * 0.06), 20, 45) : clamp(round5(v.planned * 0.1), 30, 90);
  let sweepStarted = false, mockReviewDue = false, finishDay = needed <= 0 ? today : null, strengthenTurn = 0;

  const days = [];
  for (const { day, cap } of caps) {
    const blocks = [];
    const add = (topic, act, min, why = "", node = "", fixed = false) => {
      min = Math.round(min);
      if (min <= 0) return;
      const same = blocks.find(b => b.topic === topic && b.act === act && b.node === node && b.fixed === fixed);
      if (same) same.min += min; else blocks.push({ topic, act, min, why, node, fixed });
    };
    const inFinal = day >= finalStart;
    const skipDay = state.skips[day] || NONE;

    // What she chose for this day comes first. It counts as work done, and today it comes off
    // whatever she has already logged for it.
    let fixedMin = 0;
    for (const pin of Object.values(state.pins[day] || {})) {
      if (pin.topic && !views[pin.topic]) continue;
      let m = pin.min - (day === today ? state.doneBy[today]?.[pinKey(pin.topic, pin.node, pin.act)] || 0 : 0);
      m = Math.round(m);
      if (m <= 0) continue;
      add(pin.topic, pin.act, m, "You chose this", pin.node, true);
      fixedMin += m;
      const w = work[pin.topic], r = rev[pin.topic];
      if (w && (pin.act === "learn" || pin.act === "practice")) {
        w[pin.act] = Math.max(0, w[pin.act] - m);
        if (pin.act === "learn" && w.learn < 1 && !r.learned) { r.learned = true; r.next = addDays(day, Math.round(REVIEW_GAPS[0] * r.factor)); }
      } else if (r && pin.act === "review" && r.next) {
        r.k++;
        r.next = r.k < REVIEW_GAPS.length ? addDays(day, Math.round(REVIEW_GAPS[r.k] * r.factor)) : null;
      }
    }
    if (cap <= 0 && !fixedMin) { days.push({ day, cap: 0, blocks, final: inFinal }); continue; }
    const dayCap = Math.max(cap, fixedMin);
    // Time she took out of the day and left open stays open; the plan doesn't refill it.
    const open = Math.min(state.open[day] || 0, Math.max(0, cap - fixedMin));
    let left = Math.max(0, cap - fixedMin - open);
    if (mockDays.has(day)) {
      add(null, "mock", MOCK_MIN, "Full timed mock, exam conditions");
      blocks.sort((a, b) => (b.act === "mock" ? 1 : 0) - (a.act === "mock" ? 1 : 0));
      days.push({ day, cap: dayCap, blocks, final: true, mock: true });
      mockReviewDue = true;
      continue;
    }
    if (mockReviewDue) { const m = Math.min(left, MOCK_REVIEW_MIN); add(null, "mockreview", m, "Go through every question you missed"); left -= m; mockReviewDue = false; }

    // Reviews that are due, oldest first, up to half the day.
    const due = Object.entries(rev).filter(([id, r]) => r.next && r.next <= day && !skipDay.has(id)).sort((a, b) => (a[1].next < b[1].next ? -1 : 1));
    for (const [id, r] of due) {
      if (left < 15 || left < cap * 0.5) break;
      const m = Math.min(r.block, left);
      add(id, "review", m, r.k === 0 ? "First review since you covered it" : `Review ${r.k + 1}`);
      left -= m;
      r.k++;
      r.next = r.k < REVIEW_GAPS.length ? addDays(day, Math.round(REVIEW_GAPS[r.k] * r.factor)) : null;
    }

    // New learning and practice, shared between the two streams by how much each has left.
    let budget = inFinal ? Math.min(left, cap * 0.4) : left;
    const fill = (s, share) => {
      let used = 0;
      for (const v of streams[s]) {
        if (share - used < 5) break;
        if (skipDay.has(v.id)) continue;
        const w = work[v.id];
        for (const act of ["learn", "practice"]) {
          if (share - used < 5 || w[act] < 1) continue;
          const m = Math.min(share - used, w[act]);
          add(v.id, act, m, act === "learn" ? (v.cov > 0 || w.learn < v.learnLeft * depth ? "Continue" : "Start")
            : v.adapt === "extra" ? "Extra practice: recent scores under 60%" : "");
          w[act] -= m; used += m;
          if (act === "learn" && w.learn < 1 && !rev[v.id].learned) {
            rev[v.id].learned = true;
            rev[v.id].next = addDays(day, Math.round(REVIEW_GAPS[0] * rev[v.id].factor));
          }
        }
      }
      left -= used; budget -= used;
    };
    const remA = remaining("clinical"), remB = remaining("other");
    if (remA + remB > 0 && budget >= 5) {
      let shareA = round5(budget * remA / (remA + remB));
      if (shareA < 20) shareA = remB === 0 ? budget : 0;
      else if (budget - shareA < 20) shareA = budget;
      fill("clinical", shareA);
      fill("other", budget);
      if (budget >= 5) fill("clinical", budget);     // one stream ran out; the other takes the rest
      if (remaining("clinical") + remaining("other") < 1 && !finishDay) finishDay = day;
    }

    // Time left over.
    if (left >= 15) {
      if (inFinal) {
        if (!sweepStarted) { refillSweep(); sweepStarted = true; }
        while (left >= 15) {
          if (!sweep.length) refillSweep();
          if (!sweep.length) break;
          const at = sweep.findIndex(x => !skipDay.has(x.id));
          if (at < 0) break;
          const v = sweep.splice(at, 1)[0];
          const m = Math.min(left, sweepBlock(v));
          add(v.id, "review", m, "Final review");
          left -= m;
        }
      } else {
        const pool = active.filter(v => !skipped.includes(v.id) && !skipDay.has(v.id) && (rev[v.id].learned || v.cov > 0)).sort((a, b) => weakness(b) - weakness(a));
        if (pool.length) {
          const v = pool[strengthenTurn++ % Math.min(3, pool.length)];
          add(v.id, "practice", left, "Spare time: strengthen a weaker, heavier topic");
          left = 0;
        }
      }
    }
    blocks.sort((a, b) => (b.fixed ? 1 : 0) - (a.fixed ? 1 : 0));      // her choices first
    days.push({ day, cap: dayCap, blocks, final: inFinal, open });
  }

  // ---------- weeks ----------
  const weeks = [];
  for (const d of days) {
    const w = weekOf(d.day);
    let wk = weeks.at(-1);
    if (!wk || wk.w !== w) { wk = { w, cap: 0, planned: 0, blocks: [], final: false, logged: minutesInWeek(state, w), goal: state.weeks[w] ?? set.weekly }; weeks.push(wk); }
    wk.cap += d.cap;
    wk.final ||= d.final;
    for (const b of d.blocks) {
      wk.planned += b.min;
      const same = wk.blocks.find(x => x.topic === b.topic && x.act === b.act);
      if (same) same.min += b.min; else wk.blocks.push({ ...b });
    }
  }
  const order = { mock: 0, mockreview: 1, learn: 2, practice: 3, review: 4 };
  for (const wk of weeks) wk.blocks.sort((a, b) => order[a.act] - order[b.act] || b.min - a.min);

  const todayDay = days[0]?.day === today ? days[0] : { day: today, cap: 0, blocks: [] };
  const fit = depth >= 1 ? "fits" : depth >= 0.85 ? "tight" : "short";
  return {
    ...base, phase: today >= finalStart ? "final" : "main", daysLeft, finalStart, finalDays, days, weeks,
    today: { ...todayDay, logged: state.byDay[today] || 0 }, depth, skipped, needed: fullDepthNeed, usable,
    spare: Math.max(0, usable - fullDepthNeed), fit, weeklyForFull, finishDay, mocks: nMocks,
    reviewsDue: Object.values(views).filter(v => v.nextReview && v.nextReview <= today).map(v => v.id),
  };
}

// ---------- progress measures ----------
export function readiness(blueprint, views) {
  let coverage = 0, ready = 0, accW = 0, accSum = 0;
  const byComp = {};
  for (const t of blueprint.topics) {
    const v = views[t.id], w = t.weight;
    coverage += w * v.cov;
    ready += w * v.cov * (v.quality ?? 0.6);
    if (v.acc !== null && v.q >= 10) { accW += w; accSum += w * v.acc; }
    const c = (byComp[t.competency] ||= { weight: 0, cov: 0, accW: 0, accSum: 0 });
    c.weight += w; c.cov += w * v.cov;
    if (v.acc !== null && v.q >= 10) { c.accW += w; c.accSum += w * v.acc; }
  }
  for (const c of Object.values(byComp)) { c.coverage = c.weight ? c.cov / c.weight : 0; c.accuracy = c.accW ? c.accSum / c.accW : null; }
  return { coverage, readiness: ready, accuracy: accW ? accSum / accW : null, accShare: accW, byComp };
}

// Weekly goals: a week counts as met at 80% of the hours planned for it. Kinder than daily
// streaks, and a rest day never breaks anything.
export function weekGoals(state, set, today = dayKey()) {
  if (!state.firstDay) return { weeks: [], streak: 0, best: 0, metThisWeek: false };
  const out = [];
  const current = weekOf(today);
  for (let w = weekOf(state.firstDay); w <= current; w = addDays(w, 7)) {
    const goal = state.weeks[w] ?? set.weekly;
    const logged = minutesInWeek(state, w);
    out.push({ w, goal, logged, met: goal > 0 ? logged >= goal * 0.8 : true, current: w === current });
  }
  let streak = 0, best = 0, run = 0;
  for (const wk of out) { if (wk.met) { run++; best = Math.max(best, run); } else if (!wk.current) run = 0; }
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i].met) streak++;
    else if (!out[i].current) break;
  }
  return { weeks: out, streak, best, metThisWeek: out.at(-1)?.met || false };
}
