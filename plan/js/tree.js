// The master checklist: every topic, with the subtopics and sub-subtopics the Study Planner has
// defined (today only T01 has any; the others are single items until they are defined).
// Coverage of a part with children is the hours-weighted average of its children, so ticking off
// the smallest parts moves everything above them.
import { LEARNED } from "./model.js";

const cache = new WeakMap();

// Flat index of every item: id -> { id, title, scope, hours, topic, parent, depth, children[], leaves[] }
export function index(blueprint) {
  if (cache.has(blueprint)) return cache.get(blueprint);
  const map = new Map();
  const add = (n, topic, parent, depth) => {
    const item = { id: n.id, title: n.title, scope: n.scope || "", hours: Number(n.hours) || 0, topic, parent, depth, children: [], leaves: [], custom: !!n.custom, edited: !!n.edited };
    map.set(item.id, item);
    item.children = (n.children || []).map(c => add(c, topic, item.id, depth + 1));
    item.leaves = item.children.length ? item.children.flatMap(c => c.leaves) : [item.id];
    return item;
  };
  for (const t of blueprint.topics) add({ id: t.id, title: t.title, scope: t.scope, hours: t.hours, children: t.tree, custom: t.custom }, t.id, null, 0);
  cache.set(blueprint, map);
  return map;
}

export const hasParts = (blueprint, topicId) => (index(blueprint).get(topicId)?.children.length || 0) > 0;

// Coverage 0-1 of any item, from what has been recorded for its leaves. Returns null when nothing
// has been recorded for any part (so the caller can fall back to the topic's own figure).
export function coverage(blueprint, state, id) {
  const item = index(blueprint).get(id);
  if (!item) return null;
  const nodes = state.nodes || {};
  if (!item.children.length) {
    if (nodes[id]?.covSet) return nodes[id].cov;
    // No figure of her own: time logged against the time the part needs, never calling it finished.
    return nodes[id]?.learnMin && item.hours ? Math.min(0.8, nodes[id].learnMin / (item.hours * 60 * 0.6)) : null;
  }
  let any = false, sum = 0, total = 0;
  for (const leaf of item.leaves) {
    const lc = coverage(blueprint, state, leaf), w = index(blueprint).get(leaf).hours || 1;
    total += w;
    if (lc !== null) { any = true; sum += w * lc; }
  }
  return any ? sum / total : null;
}

// When the last part was finished, for scheduling the first review of a topic covered by parts.
export function learnedDay(blueprint, state, id) {
  const item = index(blueprint).get(id);
  let day = null;
  for (const leaf of item?.leaves || []) { const d = state.nodes?.[leaf]?.learnedDay; if (d && (!day || d > day)) day = d; }
  return day;
}

// Counter and flag shown beside an item in the checklist.
export const FLAGS = { todo: "Not started", started: "Started", covered: "Covered", reviewed: "Reviewed", shaky: "Shaky" };
export function summary(blueprint, state, id, topicView = null) {
  const item = index(blueprint).get(id);
  const nodes = state.nodes || {};
  const isTopic = item.depth === 0;
  let cov = coverage(blueprint, state, id);
  if (isTopic && topicView) cov = topicView.cov;           // a topic's own figure already accounts for its parts
  cov ??= 0;
  // A topic marked covered as a whole, before its parts were tracked, counts all its parts as covered.
  const wholeOnly = isTopic && topicView && !topicView.byParts && item.children.length > 0;
  const covered = wholeOnly ? (cov >= LEARNED ? item.leaves.length : 0) : item.leaves.filter(l => (nodes[l]?.cov || 0) >= LEARNED).length;
  const logged = item.leaves.some(l => nodes[l]?.logs) || (isTopic && topicView ? topicView.min > 0 : false);
  const reviewed = item.leaves.length && item.leaves.every(l => nodes[l]?.reviews?.length) && cov >= LEARNED;
  const confs = item.leaves.map(l => nodes[l]?.conf).filter(Boolean);
  const shaky = confs.length && Math.min(...confs) <= 2 && cov >= LEARNED;
  let flag = "todo";
  if (cov >= LEARNED) flag = shaky ? "shaky" : reviewed || (isTopic && topicView?.reviewsDone) ? "reviewed" : "covered";
  else if (cov > 0 || logged) flag = "started";
  return { id, cov, flag, covered, parts: item.leaves.length, hasParts: item.children.length > 0 };
}

// Every item below a topic in reading order, with its depth.
export function descendants(blueprint, id) {
  const out = [];
  const walk = item => { for (const c of item.children) { out.push(c); walk(c); } };
  walk(index(blueprint).get(id));
  return out;
}

// A sensible length for a first session on this item, in minutes (a share of its planned hours).
export function suggestedMinutes(blueprint, id) {
  const item = index(blueprint).get(id);
  if (!item) return 45;
  const m = Math.round(item.hours * 60 * 0.6 / 5) * 5;
  return Math.min(90, Math.max(20, m || 45));
}
