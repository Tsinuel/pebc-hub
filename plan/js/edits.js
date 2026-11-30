// Her own changes to the topic list: rename, re-time, add and hide topics and parts.
// They are events like everything else, so they sync between devices and can be undone by a later
// event. The planner always works from the "effective" list (the published one plus her changes),
// so any edit rebuilds the plan on the spot.
//
// Event: item {op: "add" | "edit" | "del", item, ...}   (`item` is the topic or part; `id` stays the event's own ID)
//   add   {item, parent?, comp?, title, hours?, scope?}   parent = an item ID; without one, a new topic under `comp`
//   edit  {item, title?, hours?, scope?, hide?}           a null value puts the original back; hide:false brings an item back
//   del   {item}                                        removes something she added
// What PEBC itself publishes (the competency domains and their numbered statements) is not part of
// this list and cannot be edited.
import { clamp } from "./util.js";

const clone = nodes => (nodes || []).map(n => ({ ...n, children: clone(n.children) }));
const hoursOf = node => (node.children?.length ? node.children.reduce((s, c) => s + hoursOf(c), 0) : Number(node.hours) || 0);

export function emptyItems() { return { edits: {}, added: [], deleted: new Set() }; }

export function foldItem(items, ev) {
  const id = ev.item;
  if (!id) return;
  if (ev.op === "add") {
    if (!ev.title || items.added.some(a => a.id === id)) return;
    items.added.push({ id, parent: ev.parent || null, comp: ev.comp || null, title: String(ev.title), hours: Number(ev.hours) || 0, scope: ev.scope ? String(ev.scope) : "" });
    items.deleted.delete(id);
  } else if (ev.op === "edit") {
    const now = (items.edits[id] ||= {});
    for (const key of ["title", "hours", "scope", "hide"]) {
      if (!(key in ev)) continue;
      if (ev[key] === null) delete now[key]; else now[key] = ev[key];
    }
    if (!Object.keys(now).length) delete items.edits[id];
  } else if (ev.op === "del") items.deleted.add(id);
}

const touched = items => items.added.length || Object.keys(items.edits).length || items.deleted.size;

export function effective(base, state) {
  const items = state.items;
  if (!items || !touched(items)) return base;
  const topics = base.topics.map(t => ({ ...t, tree: t.tree ? clone(t.tree) : null }));
  const walk = (list, fn, parent = null) => { for (const n of list || []) { fn(n, parent, list); walk(n.children, fn, n); } };
  const hidden = [];

  // Her changes to what the study plan defines.
  for (const t of topics) {
    const e = items.edits[t.id];
    if (e) { if (e.title !== undefined) t.title = e.title; if (e.scope !== undefined) t.scope = e.scope; if (e.hours !== undefined && t.custom) t.hours = e.hours; }
    walk(t.tree, (n, parent, list) => {
      const ed = items.edits[n.id];
      if (!ed) return;
      if (ed.title !== undefined) n.title = ed.title;
      if (ed.scope !== undefined) n.scope = ed.scope;
      if (ed.hours !== undefined && !n.children.length) n.hours = ed.hours;
      if (ed.title !== undefined || ed.scope !== undefined || ed.hours !== undefined) n.edited = true;
      if (ed.hide) n.hide = true;
    });
  }
  // Hide (parts only; a whole topic is left out of the plan with the topic's own switch).
  const prune = (list, topicId) => list.filter(n => {
    if (n.hide) { hidden.push({ id: n.id, title: n.title, topic: topicId }); return false; }
    n.children = prune(n.children, topicId);
    return true;
  });
  for (const t of topics) if (t.tree) t.tree = prune(t.tree, t.id);

  // Things she added, in the order she added them.
  for (const a of items.added) {
    if (items.deleted.has(a.id)) continue;
    const e = items.edits[a.id] || {};
    const item = { id: a.id, title: e.title ?? a.title, scope: e.scope ?? a.scope, hours: e.hours ?? a.hours, children: [], custom: true };
    if (!a.parent) {
      if (!base.competencies.some(c => c.id === a.comp)) continue;
      topics.push({ ...item, competency: a.comp, priority: "Medium", hours: item.hours || 4, depends: [], weight: 0, tree: null });
      continue;
    }
    const top = topics.find(t => t.id === a.parent || a.id.startsWith(t.id + "."));
    if (!top) continue;
    if (a.parent === top.id) (top.tree ||= []).push({ ...item, hours: item.hours || 1 });
    else { let host = null; walk(top.tree, n => { if (n.id === a.parent) host = n; }); if (host) host.children.push({ ...item, hours: item.hours || 1 }); }
  }
  // Drop anything she deleted (and what sat under it).
  const kept = topics.filter(t => !items.deleted.has(t.id));
  const dropDeleted = list => list.filter(n => !items.deleted.has(n.id)).map(n => ({ ...n, children: dropDeleted(n.children) }));
  for (const t of kept) if (t.tree) t.tree = dropDeleted(t.tree);

  // Hours add up from the parts, and each topic's share of the exam follows from its hours.
  for (const t of kept) {
    if (t.tree?.length) { walk(t.tree, n => { if (n.children.length) n.hours = hoursOf(n); }); t.hours = hoursOf({ children: t.tree }); }
    else t.tree = null;
  }
  for (const c of base.competencies) {
    const group = kept.filter(t => t.competency === c.id), total = group.reduce((s, t) => s + t.hours, 0);
    for (const t of group) t.weight = total ? Math.round(c.mcq * t.hours / total * 1e5) / 1e5 : 0;
  }
  return { ...base, topics: kept, hidden };
}

// New IDs: a topic gets "U" + letters; a part extends its parent ("T05.2.u7k").
export function newId(parent, random) { return parent ? `${parent}.u${random(3)}` : `U${random(5)}`; }
export const cleanHours = (value, fallback = 1) => clamp(Math.round((Number(value) || fallback) * 2) / 2, 0.5, 60);
