// ─── The weekly goal check: Keep, Change or Drop ─────────────────────────────
// On Sunday (and Monday, if Sunday was missed) every open goal gets one question.
// The answer is kept on the goal, so it's the same wherever you give it (Close the
// Day, Goals, the Weekly Reset, Monday's journal):
//   goal.weekCheck { week, verdict: 'keep' | 'change', at, coach? }
// `week` is the Monday of the week looked back on. `coach` is My Assistant's
// suggestions for this goal, when asked: { verdict, changes, applied }.
// Dropping a goal deletes it (App's dropGoal, with Undo), so nothing is saved for it.

import { shiftDateKey } from './scoreUtils';
import { deadlineLabel, getActiveGoals, getGoalEvents, goalDateKey, patchGoal } from './goalUtils';
import { getReviewWeek } from './weeklyReset';

/** The week being checked today, or null on days that don't ask. */
export const getCheckWeek = (now) => (now.getDay() <= 1 ? getReviewWeek(goalDateKey(now)) : null);

/**
 * Open goals to ask about for `week`: ones that existed before its Sunday, not yet
 * answered. One answered today stays, so the answer can be changed or worked on.
 */
export const goalsToCheck = (goals, week, now) => {
  if (!week) return [];
  const sunday = shiftDateKey(week, 6);
  const today = goalDateKey(now);
  return getActiveGoals(goals).filter((g) => {
    if (g.createdAt && goalDateKey(new Date(g.createdAt)) >= sunday) return false;
    return g.weekCheck?.week !== week || goalDateKey(new Date(g.weekCheck.at)) === today;
  });
};

export const isUnanswered = (goal, week) => goal.weekCheck?.week !== week;

export const setWeekCheck = (goal, week, fields, now = Date.now()) => patchGoal(goal, {
  weekCheck: { ...(isUnanswered(goal, week) ? { week } : goal.weekCheck), ...fields, at: now },
}, now);

/** "Kept 3 of 5 days" / "4 things moved it · 12 days left", for the week being checked. */
export const weekLine = (goal, data, week, now) => {
  const sunday = shiftDateKey(week, 6);
  const events = getGoalEvents(goal, data).filter((e) => e.date >= week && e.date <= sunday);
  if (goal.weeklyTarget) {
    const kept = new Set(events.map((e) => e.date)).size;
    return { text: `Kept ${kept} of ${goal.weeklyTarget} days`, good: kept >= goal.weeklyTarget };
  }
  const n = events.length;
  const left = goal.deadline ? deadlineLabel(goal, now) : null;
  return { text: [n ? `${n} thing${n === 1 ? '' : 's'} moved it` : 'Nothing moved it', left].filter(Boolean).join(' · '), good: n > 0 };
};
