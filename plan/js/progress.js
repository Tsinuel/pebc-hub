// Progress by hours. Every part (a leaf of the topic list; a topic without parts is its own leaf) has:
//   spent  study time logged against it: learning and practice (reviews come after and don't count),
//   known  time counted as covered without being logged here (what she already knew),
//   left   the time she still needs for it.
// done = spent + known, total = done + left, coverage = done / total. A topic, or a part with parts
// of its own, is simply the sum of its leaves.
//
// Each part starts with its first estimate (the study plan's hours, or what she gave when she added it)
// as the time left. Every session takes its minutes off what is left, unless she says how much time is
// left, and then her answer replaces it. Time logged against a whole topic, and an answer about a whole
// topic, are spread over its parts in proportion to their time left.
//
// The record is replayed in time order from model.js (state.prog), so a correction or an undo of a
// session also corrects everything that followed from it. Older records said "x% covered" instead of
// giving the time left; those are read as "x% of the total at that moment" (see declare()).
import { index } from "./tree.js";
import { LEARNED } from "./model.js";
import { clamp } from "./util.js";

export const LEARN_SHARE = 0.6;   // the first 60% of each part's time is learning, the rest practice questions
export const STUDIED = 15;        // minutes: less than this on a part is not "studied it" but "already knew it"
const EVIDENCE = 30;              // minutes studied before a part's real time says anything about the estimates
const PACE_PRIOR = 240;           // minutes; keeps a part or two from swinging the suggested pace
const cache = new WeakMap();

const sum = (list, key) => list.reduce((a, x) => a + x[key], 0);

// Shares of `amount` for each leaf: by time left, or by first estimate when nothing is left.
function shares(ls, amount) {
  const by = sum(ls, "left") > 0 ? "left" : sum(ls, "est") > 0 ? "est" : null;
  const w = by ? sum(ls, by) : ls.length;
  return ls.map(x => amount * (by ? x[by] : 1) / w);
}

function addTime(ls, min) {
  const part = shares(ls, min);
  ls.forEach((x, i) => { x.spent += part[i]; x.left = Math.max(0, x.left - part[i]); x.touched = true; });
}

// "This much time is left" for a leaf, or spread over a group of leaves.
function setLeft(ls, min) {
  const part = shares(ls, Math.max(0, min));
  ls.forEach((x, i) => { x.left = part[i]; x.touched = true; x.own = true; });
}

// "x% covered" (older records, the Not yet / Partly / Covered buttons, and the first-run setup).
//   100%: nothing is left. If she hadn't studied it here, what was left counts as already known.
//   less: she has covered that share of the total. If what she studied here is less than that share,
//         the rest of it counts as already known and the total stays; if she studied more, the total
//         grows to fit (she studied 3 h and says 50%: about 3 h are left).
function declare(ls, c) {
  c = clamp(Number(c) || 0, 0, 1);
  const spent = sum(ls, "spent");
  if (c >= 1) {
    for (const x of ls) { if (spent < STUDIED) x.known += x.left; x.left = 0; x.touched = true; }
    return;
  }
  const total0 = spent + sum(ls, "known") + sum(ls, "left"), est = sum(ls, "est") || ls.length;
  let known, left;
  if (spent <= c * total0) { known = c * total0 - spent; left = total0 - c * total0; }
  else { known = 0; left = c > 0 ? spent / c - spent : Math.max(sum(ls, "left"), est - spent); }
  const part = shares(ls, left);
  ls.forEach((x, i) => { x.known = known * (x.est || 1) / est; x.left = part[i]; x.touched = true; });
}

export function progress(blueprint, state) {
  const hit = cache.get(state);
  if (hit && hit.blueprint === blueprint) return hit.out;
  const out = compute(blueprint, state);
  cache.set(state, { blueprint, out });
  return out;
}

function compute(blueprint, state) {
  const ix = index(blueprint);
  // Her answer to "the parts I haven't started will take about ×n their first estimate".
  const scale = clamp(Number(state.settings?.paceScale) || 1, 0.5, 3);
  const leaf = new Map();
  for (const it of ix.values()) {
    if (it.children.length) continue;
    const est = Math.max(0, it.hours * 60);
    leaf.set(it.id, { id: it.id, topic: it.topic, est, spent: 0, known: 0, left: est, touched: false, own: false, evidence: false });
  }
  const leavesOf = id => ix.get(id).leaves.map(l => leaf.get(l));
  const learned = {};
  const topicCov = t => { const ls = leavesOf(t), done = sum(ls, "spent") + sum(ls, "known"), total = done + sum(ls, "left"); return total > 0 ? done / total : 0; };
  for (const e of state.prog || []) {
    // A part that was hidden or deleted later: its time still counts for the topic.
    const id = ix.has(e.item) ? e.item : ix.has(e.topic) ? e.topic : null;
    if (!id) continue;
    const ls = leavesOf(id);
    if (e.kind === "time") {
      addTime(ls, e.min);
      if (e.left !== null && e.left !== undefined) setLeft(ls, e.left);
      else if (e.cov !== null && e.cov !== undefined) declare(ls, e.cov);
    } else if (e.kind === "left") setLeft(ls, e.min);
    else if (e.kind === "cov") declare(ls, e.cov);
    else if (e.kind === "total") setLeft(ls, Math.max(0, e.min - sum(ls, "spent") - sum(ls, "known")));
    // Her answers about something she has really studied are evidence of how long things take.
    if ((e.kind !== "time" || e.left != null || e.cov != null) && sum(ls, "spent") >= EVIDENCE) ls.forEach(x => { x.evidence = true; });
    const t = ix.get(id).topic;
    if (topicCov(t) >= LEARNED) learned[t] ||= e.day;
    else delete learned[t];
  }
  // Parts nothing has been said or logged about yet are planned at her chosen pace.
  for (const x of leaf.values()) if (!x.touched) x.left = x.est * scale;
  // Suggested pace: what the parts she has studied and re-estimated really need, against their first estimates.
  // A part that was mostly known already says little about how long studying takes.
  let need = 0, est = 0, parts = 0;
  for (const x of leaf.values()) if (x.evidence && x.known <= 0.25 * (x.spent + x.known)) { need += x.spent + x.known + x.left; est += x.est; parts++; }
  const pace = { ratio: clamp((need + PACE_PRIOR) / (est + PACE_PRIOR), 0.5, 3), parts, need, est, scale };

  const memo = new Map();
  const of = id => {
    if (memo.has(id)) return memo.get(id);
    const it = ix.get(id);
    if (!it) return null;
    const ls = leavesOf(id);
    const spent = sum(ls, "spent"), known = sum(ls, "known"), left = sum(ls, "left"), done = spent + known, total = done + left;
    // Learning still to do, part by part: a part she hasn't learned yet needs learning, one she has needs practice.
    const learnLeft = ls.reduce((a, x) => a + clamp(LEARN_SHARE * (x.spent + x.known + x.left) - x.spent - x.known, 0, x.left), 0);
    const r = {
      id, spent, known, done, left, total, est: sum(ls, "est"), learnLeft,
      cov: total > 0 ? done / total : 0,
      started: ls.some(x => x.spent > 0 || x.known > 0),
      own: ls.some(x => x.own),
    };
    memo.set(id, r);
    return r;
  };
  return { of, leaf, learned, pace, scale };
}
