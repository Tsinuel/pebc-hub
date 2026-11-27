// Personal notes: encouragement written for one learner, kept in her profile in the private
// repository (never in this public app). Without notes, short neutral lines are used instead.
//
// profile.json may contain:
//   "notes": { "welcome": "...", "daily": ["...", ...], "milestone": [...], "logged": [...],
//              "doneToday": [...], "weekGoal": [...], "welcomeBack": [...], "finalPhase": [...],
//              "examDay": [...], "signoff": "..." }
// Each entry is a string or a list (one is picked per day, or per occasion).
// Placeholders: {name} and {days} (days to the exam).
import { dayKey } from "./util.js";

const FALLBACK = {
  welcome: "Tell the plan your exam date and the time you really have, and it takes care of the rest: what to study each day, when to review, and how far you've come.",
  daily: [],
  milestone: [],
  logged: ["Nice work."],
  doneToday: ["Well done."],
  weekGoal: ["Weekly goal met."],
  welcomeBack: ["Nothing has piled up: the plan has been rebuilt around the time you have left. Start with something short today."],
  finalPhase: [],
  examDay: ["You've prepared for this. Good luck!"],
  signoff: "",
};

function hash(text) {
  let h = 2166136261;
  for (const c of String(text)) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export function note(learner, kind, { seed = dayKey(), days = null } = {}) {
  const own = learner?.notes?.[kind];
  const value = own !== undefined && own !== null && own.length !== 0 ? own : FALLBACK[kind];
  const list = Array.isArray(value) ? value : [value];
  if (!list.length || !list[0]) return "";
  const text = list[hash(kind + seed) % list.length];
  return String(text).replace(/\{name\}/g, learner?.name || "").replace(/\{days\}/g, days ?? "");
}

export const hasNotes = learner => !!learner?.notes;
