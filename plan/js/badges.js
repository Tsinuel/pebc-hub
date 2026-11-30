// Milestones. Earned from the record, never lost, and each shown once as a celebration.
import { daysBetween } from "./util.js";
import { LEARNED } from "./model.js";

const HOURS = [1, 10, 25, 50, 100, 150, 200];
const QUESTIONS = [100, 500, 1000, 2000];
const STREAKS = [2, 4, 8];

export function badges(blueprint, state, plan, goals) {
  const views = plan.views;
  const hours = state.totalMin / 60;
  const covered = blueprint.topics.filter(t => views[t.id].cov >= LEARNED);
  const byComp = comp => blueprint.topics.filter(t => t.competency === comp);
  const allCovered = comp => byComp(comp).every(t => views[t.id].cov >= LEARNED);
  const target = plan.set.target;
  let comeback = false;
  const days = Object.keys(state.byDay).sort();
  for (let i = 1; i < days.length; i++) if (daysBetween(days[i - 1], days[i]) >= 7) comeback = true;
  const weighted = blueprint.topics.reduce((s, t) => s + t.weight * views[t.id].cov, 0);

  const list = [];
  const add = (id, title, detail, earned, progress = null) => list.push({ id, title, detail, earned: !!earned, progress });
  for (const h of HOURS) add(`h${h}`, h === 1 ? "First hour" : `${h} hours`, h === 1 ? "Your first hour of study logged." : `${h} hours of study logged.`, hours >= h, Math.min(1, hours / h));
  add("topic1", "First topic covered", "Covered a whole topic at least once.", covered.length >= 1);
  add("started-all", "Every topic started", `Started all ${blueprint.topics.length} topics.`, blueprint.topics.every(t => views[t.id].cov > 0 || views[t.id].skip), blueprint.topics.filter(t => views[t.id].cov > 0).length / blueprint.topics.length);
  add("half", "Halfway", "Covered half the exam, weighted by each topic's share.", weighted >= 0.5, Math.min(1, weighted / 0.5));
  add("clinical", "Clinical care covered", "Every clinical topic covered once. Half the exam.", allCovered("clinical"));
  add("distribution", "Distribution covered", "Both distribution topics covered. A fifth of the exam.", allCovered("distribution"));
  add("all", "Whole exam covered", "Every topic covered at least once.", covered.length === blueprint.topics.length, covered.length / blueprint.topics.length);
  for (const q of QUESTIONS) add(`q${q}`, `${q} questions`, `${q} practice questions answered.`, state.questions >= q, Math.min(1, state.questions / q));
  for (const s of STREAKS) add(`w${s}`, `${s}-week run`, `Met your weekly goal ${s} weeks in a row.`, goals.best >= s, Math.min(1, goals.best / s));
  add("mock1", "First mock exam", "Sat a full timed mock exam.", state.mocks.length >= 1);
  add("mock-target", "Mock on target", `Scored ${Math.round(target * 100)}% or more on a mock exam.`, state.mocks.some(m => m.score !== null && m.score >= target));
  add("comeback", "Back at it", "Came back after a week or more away. That's the hard part.", comeback);
  return list;
}
