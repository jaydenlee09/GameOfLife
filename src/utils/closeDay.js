// ─── Daily Log: "Close the Day" ───────────────────────────────────────────────
// The night routine the Daily Log walks through for today's entry. Everything in
// here is pure (no React, no storage) so the step rules and the carry-forward loop
// can be checked in plain node.
//
// Entry fields the routine adds (all optional, so older entries keep working):
//   dayRating  1-10, how the day felt (separate from the computed Daily Score)
//   loopCheck  { from, text, result: 'yes' | 'partly' | 'no' } — did you work on
//              the last entry's "improve" item?
//   blockers   { ids, note } — what got in the way (see blockers.js)
//   prompt     { id, text, answer } — the old rotating question, no longer asked
//   closedAt   ms timestamp of the last "Close the day"

import { shiftDateKey } from './scoreUtils';
import { getFocusGoal } from './goalUtils';
import { morningIfThen } from './morningJournal';

export const STEP_KEYS = ['lookBack', 'checkIn', 'reflect', 'tomorrow', 'finish'];

export const STEP_META = {
  lookBack: { label: 'Look back', title: 'Before anything else, close yesterday’s loop.' },
  checkIn: { label: 'Check in', title: 'How was today?' },
  reflect: { label: 'Reflect', title: 'What did today teach you?' },
  tomorrow: { label: 'Tomorrow', title: 'One promise to tomorrow’s you.' },
  finish: { label: 'Finish', title: 'Close the day.' },
};

const clean = (list) => (Array.isArray(list) ? list.map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean) : []);

// ─── Look back ────────────────────────────────────────────────────────────────

// How far back an unlogged gap can be bridged when carrying an "improve" item forward.
export const CARRY_LOOKBACK_DAYS = 3;

/** The newest "improve" item from the last few days' entries (not today's), or null. */
export const getCarryForward = (logs, todayKey) => {
  for (let i = 1; i <= CARRY_LOOKBACK_DAYS; i++) {
    const from = shiftDateKey(todayKey, -i);
    const items = clean(logs?.[from]?.improve);
    if (items.length) return { from, text: items[0], daysAgo: i };
  }
  return null;
};

/**
 * What the Look back step shows. `commitment` is homeUtils' getYesterdayCommitment
 * result (same pending rule as Home's tile). An answered loopCheck wins over a
 * fresh carry-forward so editing older entries can't change what was answered.
 */
export const getLookBack = ({ entry, logs, logReviews, todayKey, commitment }) => {
  const answered = entry?.loopCheck?.text ? { from: entry.loopCheck.from, text: entry.loopCheck.text } : null;
  const carry = answered || getCarryForward(logs, todayKey);
  const focus = logReviews?.[shiftDateKey(todayKey, -1)]?.tomorrowFocus?.trim() || null;
  // This morning's "Today is a win if I…" (Daily Log's morning journal).
  const win = entry?.morning?.win?.trim() || null;
  const ifThen = morningIfThen(entry?.morning) || null;
  const hasCommitment = commitment?.status && commitment.status !== 'none';
  return { commitment, carry, focus, win, ifThen, hasContent: !!(hasCommitment || carry || focus || win || ifThen) };
};

// ─── Steps ────────────────────────────────────────────────────────────────────

/** True once tonight's commitment text has been held-to-commit (the archive has that exact text). */
export const isCommitmentLocked = (entry, commitmentArchive, dateKey) => {
  const text = entry?.commitment?.trim();
  return !!text && (commitmentArchive || []).some((a) => a.date === dateKey && a.text === text);
};

/** Which steps are done. Look back is done when nothing in it is still waiting on an answer. */
export const getStepStatus = ({ entry, lookBack, commitmentLocked }) => ({
  lookBack: !lookBack.hasContent || (
    lookBack.commitment?.status !== 'pending'
    && (!lookBack.carry || !!entry?.loopCheck?.result)
    && (!lookBack.win || !!entry?.morning?.result)
    && (!lookBack.ifThen || !!entry?.morning?.planHeld)
  ),
  checkIn: (entry?.emotions?.length > 0) || entry?.dayRating > 0,
  reflect: clean(entry?.proud).length > 0,
  tomorrow: !!commitmentLocked,
  finish: !!entry?.closedAt,
});

/** The steps to show: Look back is dropped when there's nothing to look back on. */
export const getSteps = (lookBack) => STEP_KEYS.filter((key) => key !== 'lookBack' || lookBack.hasContent);

/** Where to open: the first unfinished step, or Finish when everything is done. */
export const getFirstOpenStep = (steps, status) => steps.find((key) => !status[key]) || 'finish';

// Small, stable string hash (djb2) so the same date always picks the same lesson.
const hash = (str) => {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
  return h;
};

// ─── Lessons ──────────────────────────────────────────────────────────────────

/** Every "one thing I learned", newest first. */
export const getLessons = (logs) => Object.entries(logs || {})
  .filter(([, entry]) => entry?.learned?.trim())
  .map(([date, entry]) => ({ date, text: entry.learned.trim() }))
  .sort((a, b) => b.date.localeCompare(a.date));

const ANNIVERSARIES = [
  { days: 365, label: 'A year ago tonight' },
  { days: 90, label: 'Three months ago' },
  { days: 30, label: 'A month ago tonight' },
  { days: 7, label: 'A week ago tonight' },
];

/**
 * One older lesson to bring back tonight: an exact week / month / 3-month / year
 * anniversary when there is one, otherwise a stable pick from lessons at least a
 * week old. Null when there's nothing old enough yet.
 */
export const pickResurfacedLesson = (logs, todayKey) => {
  for (const { days, label } of ANNIVERSARIES) {
    const date = shiftDateKey(todayKey, -days);
    const text = logs?.[date]?.learned?.trim();
    if (text) return { date, text, label };
  }
  const cutoff = shiftDateKey(todayKey, -7);
  const older = getLessons(logs).filter((l) => l.date < cutoff);
  if (!older.length) return null;
  const pick = older[hash(`lesson:${todayKey}`) % older.length];
  return { ...pick, label: null };
};

// ─── Tomorrow ─────────────────────────────────────────────────────────────────

/**
 * Up to 3 commitment ideas: the "Help me improve" step (while it still matches
 * tonight's notes), the plan for what got in the way, tonight's "improve" items, the focus goal's next milestone,
 * and tonight's pattern flags. Deduplicated, case-insensitively.
 */
export const getCommitmentSuggestions = ({ entry, goals, now, flags = [], blocker = null }) => {
  const out = [];
  const add = (source, text) => {
    const t = text?.trim();
    if (t && !out.some((s) => s.text.toLowerCase() === t.toLowerCase())) out.push({ source, text: t });
  };
  const coach = entry?.improveCoach;
  if (coach?.cue && coach?.action && coach.forText === clean(entry?.improve).join('\n')) {
    add('coach', composeIfThen(coach.cue, coach.action));
  }
  if (blocker) add('blocker', composeIfThen(blocker.cue, blocker.action));
  clean(entry?.improve).forEach((t) => add('improve', t));
  const goal = getFocusGoal(goals, now);
  if (goal) {
    const next = (goal.milestones || []).find((m) => !m.completed && m.text?.trim());
    add('goal', next ? `${next.text.trim()} (${goal.title})` : `Move “${goal.title}” forward`);
  }
  flags.forEach((f) => add('pattern', f.tryTomorrow));
  return out.slice(0, 3);
};

const IF_THEN_RE = /^(?:when|if)\s+(.*?),\s*i will\b\s*(.*)$/i;

/** Splits "When X, I will Y" back into its two halves, or null if it isn't one. */
export const parseIfThen = (text) => {
  const match = IF_THEN_RE.exec(text?.trim() || '');
  return match ? { cue: match[1], action: match[2] } : null;
};

export const composeIfThen = (cue, action) => (cue || action ? `When ${cue}, I will ${action}` : '');

/** Sleep length from bed/wake "HH:MM" times, wrapping past midnight; null if either is missing. */
export const calcSleepHours = (bed, wake) => {
  if (!bed || !wake) return null;
  const [bh, bm] = bed.split(':').map(Number);
  const [wh, wm] = wake.split(':').map(Number);
  let mins = (wh * 60 + wm) - (bh * 60 + bm);
  if (mins < 0) mins += 24 * 60;
  return Math.round((mins / 60) * 10) / 10;
};

// ─── Where your points went ───────────────────────────────────────────────────

const round1 = (n) => Math.round(n * 10) / 10;

export const SCORE_PARTS = [
  { key: 'habits', label: 'Habits' },
  { key: 'tasks', label: 'Tasks' },
  { key: 'plan', label: 'Plan kept' },
  { key: 'sleep', label: 'Sleep' },
  { key: 'screentime', label: 'Screen time' },
  { key: 'log', label: 'Daily Log' },
  { key: 'commitment', label: 'Commitment' },
];

/**
 * Turns computeDailyScore's breakdown into rows of points earned / possible,
 * each with a fix for tonight when one exists. A fix is either a routine step
 * (`step`) or another page (`page`); `note` explains points that can't be won
 * back tonight. The commitment's "fix" for a missed or absent one is about
 * tomorrow (lock tonight's), and says so.
 */
export const explainScore = ({ breakdown, habitsTotal, sleepLogged, screentimeLogged, commitmentStatus, tonightLocked, planPending = 0 }) => {
  // Days scored before "Plan kept" existed have no plan part.
  const rows = SCORE_PARTS.filter(({ key }) => breakdown[key]).map(({ key, label }) => {
    const part = breakdown[key];
    const max = part.weight / 10;
    const points = round1((part.value * part.weight) / 100);
    const missing = round1(max - points);
    let fix = null;
    let note = null;
    if (missing > 0) {
      if (key === 'habits') {
        fix = habitsTotal > 0
          ? { label: `Tick a habit (+${round1(max / habitsTotal)})`, step: 'checkIn' }
          : { label: 'Add a habit', step: 'checkIn' };
      } else if (key === 'tasks') {
        fix = { label: `Finish a task (+${round1(max / 3)})`, page: 'tasks' };
      } else if (key === 'plan') {
        const kept = part.kept || { total: 0, done: 0, partly: 0, skipped: 0 };
        const toCome = kept.total - kept.done - kept.partly - kept.skipped - planPending;
        if (planPending > 0) fix = { label: `Check in on ${planPending} block${planPending !== 1 ? 's' : ''}`, page: 'calendar' };
        else if (!kept.total) {
          note = 'No time blocks today.';
          fix = { label: 'Plan tomorrow on the Calendar', page: 'calendar' };
        } else if (toCome > 0) note = `${toCome} block${toCome !== 1 ? 's' : ''} still to come today.`;
        else note = 'Partly counts half, skipped counts nothing.';
      } else if (key === 'sleep') {
        if (sleepLogged) note = 'Only counts at 9 hours or more.';
        else fix = { label: 'Log last night’s sleep', step: 'checkIn' };
      } else if (key === 'screentime') {
        if (screentimeLogged) note = 'Only counts at 1 hour or less.';
        else fix = { label: 'Log today’s screen time', step: 'checkIn' };
      } else if (key === 'log') {
        fix = { label: 'Add a mood, a win or a note (+1)', step: 'checkIn' };
      } else if (key === 'commitment') {
        if (commitmentStatus === 'pending') fix = { label: 'Mark yesterday’s (+1 if kept)', step: 'lookBack' };
        else {
          note = commitmentStatus === 'missed' ? 'Yesterday’s was missed.' : 'No commitment yesterday.';
          if (!tonightLocked) fix = { label: 'Lock tonight’s to earn this tomorrow', step: 'tomorrow' };
        }
      }
    }
    return { key, label, detail: part.label, points, max, missing, fix, note };
  });
  return { rows, missing: round1(rows.reduce((sum, r) => sum + r.missing, 0)) };
};
