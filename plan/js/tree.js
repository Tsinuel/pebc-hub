// The master checklist: every topic, with the subtopics and sub-subtopics the Study Planner has
// defined. How far each one is covered comes from progress.js: hours done out of hours needed,
// with a part that has parts of its own adding up its children.
import { LEARNED } from "./model.js";
import { progress } from "./progress.js";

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

// Coverage 0-1 of any item: hours done ÷ (hours done + hours left).
export function coverage(blueprint, state, id) {
  return progress(blueprint, state).of(id)?.cov ?? 0;
}

// Counter and flag shown beside an item in the checklist.
export const FLAGS = { todo: "Not started", started: "Started", covered: "Covered", reviewed: "Reviewed", shaky: "Shaky" };
export function summary(blueprint, state, id, topicView = null) {
  const item = index(blueprint).get(id);
  const nodes = state.nodes || {};
  const isTopic = item.depth === 0;
  const prog = progress(blueprint, state), p = prog.of(id);
  const cov = p.cov;
  const covered = item.leaves.filter(l => prog.of(l).cov >= LEARNED).length;
  const logged = p.spent > 0;
  const reviewed = item.leaves.length && item.leaves.every(l => nodes[l]?.reviews?.length) && cov >= LEARNED;
  const confs = item.leaves.map(l => nodes[l]?.conf).filter(Boolean);
  const shaky = confs.length && Math.min(...confs) <= 2 && cov >= LEARNED;
  let flag = "todo";
  if (cov >= LEARNED) flag = shaky ? "shaky" : reviewed || (isTopic && topicView?.reviewsDone) ? "reviewed" : "covered";
  else if (cov > 0 || logged) flag = "started";
  return { id, cov, flag, covered, parts: item.leaves.length, hasParts: item.children.length > 0, done: p.done, left: p.left, total: p.total, spent: p.spent, known: p.known };
}

// Every item below a topic in reading order, with its depth.
export function descendants(blueprint, id) {
  const out = [];
  const walk = item => { for (const c of item.children) { out.push(c); walk(c); } };
  walk(index(blueprint).get(id));
  return out;
}

// A sensible length for a session on this item, in minutes: what is left of it, within 20-90 minutes.
export function suggestedMinutes(blueprint, id, state = null) {
  const item = index(blueprint).get(id);
  if (!item) return 45;
  const left = state ? progress(blueprint, state).of(id).left : item.hours * 60;
  const m = Math.round(left / 5) * 5;
  return Math.min(90, Math.max(20, m || 45));
}
