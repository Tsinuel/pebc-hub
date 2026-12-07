// Folds the add-only event record into the learner's current state.
// Events never change; everything on screen is computed from them.
import { dayKey, weekOf } from "./util.js";
import { emptyItems, foldItem } from "./edits.js";

// Event kinds:
//  log     {day, topic, act: learn|practice|review|mock, min, left?, q?, ok?, conf?, src?, note?, pct?, name?}
//          a study session. left = minutes she thinks are still needed to finish what she studied (the part,
//          or the whole topic), conf = 1-4 self-rating, q/ok = practice questions done/correct,
//          pct = mock score when only a percentage is known. Older sessions carry cov (share covered,
//          0-1) instead of left; progress.js reads both.
//  undo    {ref}                        removes a logged session entered by mistake
//          node = a subtopic or sub-subtopic ID (e.g. T01.2.1) the session was about; topic stays the top-level topic.
//  topic   {topic, skip?, pin?, cov?, conf?, hours?}   per-topic changes; each field: last write wins.
//          topic may be a subtopic ID (T01.2), in which case only cov and conf apply to that part.
//          cov 1 = covered (already known, if nothing was studied), 0.5 = partly, 0 = not yet; hours is an
//          older "time needed, start to finish" for the topic. Both feed progress.js.
//  left    {item, min}                  her estimate of the time still needed for a topic or part (minutes)
//  put     {day, topic, node?, act, min}  she chose to study this on that day (min 0 takes it back off)
//  skip    {day, topic, off?}             keep this topic off that day (postponed); off:true undoes it
//  fix     {ref, day?, topic?, node?, act?, min?, q?, ok?, note?}  corrects the logged session `ref`
//  free    {day, min}                     minutes of that day she took out and left open (min < 0 uses some of it up)
//  reset   {day}                          forget her changes to that day and go back to the suggested plan
//  item    {op: add|edit|del, item, ...}  her own changes to the topic list (see edits.js)
//          log fields: srcs = every tool used (src is the old single-tool field), diff = how hard it felt, 1 easy - 4 very hard
//  set     {key, val}                   setting; last write wins
//  week    {w, min}                     available minutes for the week starting Monday w
//  migrated {from}
export const ACTS = {
  learn: { name: "Learn", verb: "Learn", detail: "Read, watch or work through the topic for the first time" },
  practice: { name: "Practice questions", verb: "Practise", detail: "Question banks, cases, flashcards" },
  review: { name: "Review", verb: "Review", detail: "Come back to a topic you have covered" },
  mock: { name: "Mock exam", verb: "Mock exam", detail: "A timed practice exam" },
};
export const CONF = { 1: "Lost", 2: "Shaky", 3: "Okay", 4: "Solid" };
export const DIFF = { 1: "Easy", 2: "Okay", 3: "Hard", 4: "Very hard" };
export const LEARNED = 0.9;
export const FIXABLE = ["day", "topic", "node", "act", "min", "q", "ok", "note", "left"];
export const pinKey = (topic, node, act) => `${topic || ""}|${node || ""}|${act}`;

const order = (a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : a.id < b.id ? -1 : 1);

function emptyTopic() {
  return { skip: false, pin: 0, conf: null, learnMin: 0, practiceMin: 0, reviewMin: 0, min: 0, q: 0, ok: 0, practice: [], reviews: [], lastDay: null, logs: 0 };
}

function emptyNode() {
  return { conf: null, min: 0, learnMin: 0, practiceMin: 0, logs: 0, lastDay: null, q: 0, ok: 0, reviews: [] };
}

export function fold(events) {
  const sorted = events.slice().sort(order);
  const undone = new Set(sorted.filter(e => e.k === "undo").map(e => e.ref));
  // Corrections to logged sessions ("fix") are applied to the session itself, wherever it sits in time.
  const fixes = {};
  for (const e of sorted) {
    if (e.k !== "fix" || !e.ref || undone.has(e.id)) continue;
    const now = (fixes[e.ref] ||= {});
    for (const key of FIXABLE) if (key in e) now[key] = e[key];
  }
  const list = sorted.map(e => (e.k === "log" && fixes[e.id] ? { ...e, ...fixes[e.id] } : e));
  const state = {
    settings: {}, weeks: {}, topics: {}, nodes: {}, pins: {}, skips: {}, open: {}, doneBy: {}, items: emptyItems(), logs: [], mocks: [], byDay: {}, migrated: new Set(),
    prog: [],     // what changes progress, in the order it happened (read by progress.js)
    pending: 0, totalMin: 0, questions: 0, correct: 0, firstDay: null, lastDay: null,
  };
  const topic = id => (state.topics[id] ||= emptyTopic());
  const node = id => (state.nodes[id] ||= emptyNode());
  for (const ev of list) {
    if (ev.pending) state.pending++;
    switch (ev.k) {
      case "log": {
        if (undone.has(ev.id)) break;
        const min = Math.max(0, Number(ev.min) || 0);
        const day = ev.day || dayKey(Date.parse(ev.t));
        const entry = { id: ev.id, t: ev.t, day, topic: ev.topic || null, act: ev.act, min, q: Number(ev.q) || 0, ok: Number(ev.ok) || 0,
          cov: ev.cov ?? null, left: ev.left ?? null, conf: ev.conf ?? null, srcs: Array.isArray(ev.srcs) && ev.srcs.length ? ev.srcs.map(String) : ev.src ? [String(ev.src)] : [], diff: ev.diff ?? null, note: ev.note || "", pct: ev.pct ?? null, name: ev.name || "", m: ev.m || "", node: ev.node || "" };
        entry.src = entry.srcs.join(", ");
        state.logs.push(entry);
        state.totalMin += min;
        if (min > 0) {
          state.byDay[day] = (state.byDay[day] || 0) + min;
          if (!state.firstDay || day < state.firstDay) state.firstDay = day;
          if (!state.lastDay || day > state.lastDay) state.lastDay = day;
        }
        if (entry.q) { state.questions += entry.q; state.correct += Math.min(entry.ok, entry.q); }
        if (entry.act === "mock") {
          const score = entry.q ? entry.ok / entry.q : entry.pct !== null ? Number(entry.pct) / 100 : null;
          state.mocks.push({ ...entry, score });
          break;
        }
        if (!entry.topic) break;
        const tp = topic(entry.topic);
        tp.min += min;
        tp.logs++;
        if (!tp.lastDay || day > tp.lastDay) tp.lastDay = day;
        const nd = entry.node ? node(entry.node) : null;
        if (ACTS[entry.act] && entry.act !== "mock") {
          const done = (state.doneBy[day] ||= {}), key = pinKey(entry.topic, entry.node, entry.act);
          done[key] = (done[key] || 0) + min;
        }
        if (nd) {
          nd.min += min; nd.logs++;
          if (entry.act === "learn") nd.learnMin += min;
          if (entry.act === "practice") nd.practiceMin += min;
          if (!nd.lastDay || day > nd.lastDay) nd.lastDay = day;
          if (entry.act === "practice" && entry.q) { nd.q += entry.q; nd.ok += Math.min(entry.ok, entry.q); }
          if (entry.act === "review") nd.reviews.push(day);
          if (entry.conf) nd.conf = Number(entry.conf);
        }
        // Learning and practice move a topic towards covered; reviews come after.
        if (entry.act === "learn" || entry.act === "practice") {
          const left = entry.left === null || entry.left === "" ? null : Math.max(0, Number(entry.left) || 0);
          state.prog.push({ kind: "time", day, topic: entry.topic, item: entry.node || entry.topic, min, left, cov: left === null && entry.cov !== null ? Number(entry.cov) : null });
        }
        if (entry.act === "learn") tp.learnMin += min;
        if (entry.act === "practice") {
          tp.practiceMin += min;
          if (entry.q) { tp.q += entry.q; tp.ok += Math.min(entry.ok, entry.q); tp.practice.push({ day, q: entry.q, ok: Math.min(entry.ok, entry.q) }); }
        }
        if (entry.act === "review") { tp.reviewMin += min; tp.reviews.push(day); }
        if (entry.conf && !nd) tp.conf = Number(entry.conf);
        break;
      }
      case "topic": {
        if (!ev.topic) break;
        const day = dayKey(Date.parse(ev.t));
        if (typeof ev.cov === "number") state.prog.push({ kind: "cov", day, item: ev.topic, topic: ev.topic.split(".")[0], cov: ev.cov });
        if (ev.topic.includes(".")) {      // a subtopic: only coverage and confidence
          if ("conf" in ev) node(ev.topic).conf = ev.conf ? Number(ev.conf) : null;
          break;
        }
        const tp = topic(ev.topic);
        if (typeof ev.hours === "number") state.prog.push({ kind: "total", day, item: ev.topic, topic: ev.topic, min: Math.max(0, ev.hours * 60) });
        if ("skip" in ev) tp.skip = !!ev.skip;
        if ("pin" in ev) tp.pin = ev.pin ? Date.parse(ev.t) : 0;
        if ("conf" in ev) tp.conf = ev.conf ? Number(ev.conf) : null;
        break;
      }
      case "left": {
        if (!ev.item || !(Number(ev.min) >= 0)) break;
        state.prog.push({ kind: "left", day: dayKey(Date.parse(ev.t)), item: ev.item, topic: ev.item.split(".")[0], min: Number(ev.min) });
        break;
      }
      case "put": {
        if (!ev.day || !ev.act) break;
        const day = (state.pins[ev.day] ||= {}), key = pinKey(ev.topic, ev.node, ev.act);
        if (Number(ev.min) > 0) day[key] = { topic: ev.topic || null, node: ev.node || "", act: ev.act, min: Number(ev.min) };
        else delete day[key];
        break;
      }
      case "skip": {
        if (!ev.day || !ev.topic) break;
        const set = (state.skips[ev.day] ||= new Set());
        if (ev.off) set.delete(ev.topic); else set.add(ev.topic);
        break;
      }
      case "free": {
        if (!ev.day) break;
        state.open[ev.day] = Math.max(0, (state.open[ev.day] || 0) + (Number(ev.min) || 0));
        break;
      }
      case "reset": delete state.pins[ev.day]; delete state.skips[ev.day]; delete state.open[ev.day]; break;
      case "item": foldItem(state.items, ev); break;
      case "set": state.settings[ev.key] = ev.val; break;
      case "week": state.weeks[ev.w] = ev.min === null ? undefined : Number(ev.min); break;
      case "migrated": state.migrated.add(ev.from); break;
    }
  }
  for (const tp of Object.values(state.topics)) tp.reviews.sort();
  for (const nd of Object.values(state.nodes)) nd.reviews.sort();
  state.logs.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : a.t < b.t ? 1 : -1));
  state.mocks.sort((a, b) => (a.day < b.day ? -1 : 1));
  return state;
}

export function minutesInWeek(state, w) {
  let sum = 0;
  for (const [day, min] of Object.entries(state.byDay)) if (weekOf(day) === w) sum += min;
  return sum;
}

// Accuracy over the most recent practice (about the last 60 questions), so improvement shows.
export function recentAccuracy(tp, window = 60) {
  let q = 0, ok = 0;
  for (let i = tp.practice.length - 1; i >= 0 && q < window; i--) { q += tp.practice[i].q; ok += tp.practice[i].ok; }
  return q ? { q, acc: ok / q } : { q: 0, acc: null };
}
