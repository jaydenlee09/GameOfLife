// ─── Completing things (shared XP rules) ──────────────────────────────────────
// Completing a time block or a task is the one place XP gets paid for them. The
// Calendar, the Tasks page and the focus debrief all complete through these, so
// the payout can't differ depending on where you tapped. Pure: each returns the
// XP award (or null) plus a state updater; the caller applies both.

import { expandEventsForDates, getBlockOutcome, linkedTaskIds } from './calendarUtils';
import { xpForBlockMinutes } from './xpUtils';

const blockMinutes = (ev) => (ev.endHour * 60 + ev.endMin) - (ev.startHour * 60 + ev.startMin);

const CHECKIN_STATUSES = ['pending', 'done', 'partly', 'skipped'];

// What an answer logs for a block: done its scheduled length, partly half, otherwise nothing.
const amountFor = (ev, status) => {
  const full = Math.max(1, xpForBlockMinutes(blockMinutes(ev)));
  if (status === 'done') return full;
  return status === 'partly' ? Math.max(1, Math.floor(full / 2)) : 0;
};

/**
 * Set how a block instance (as expanded, with `_instanceDate`) went. Any answer can be
 * changed, and 'pending' clears it; the log records the difference (like unticking a
 * habit does), and the Daily Score follows the block's current status. Returns null when
 * nothing changes. Marking a block done leaves its tasks alone: `linkedTaskIds` lists
 * them so the caller can ask.
 */
export const checkInBlock = (ev, status, { reason = null, now = Date.now() } = {}) => {
  if (!ev || !CHECKIN_STATUSES.includes(status)) return null;
  const current = getBlockOutcome(ev);
  const prev = current?.status || 'pending';
  const addsReason = status === 'skipped' && reason && reason !== current?.reason;
  if (prev === status && !addsReason) return null;

  const amount = amountFor(ev, status) - amountFor(ev, prev);
  const outcome = status === 'pending' ? null : { status, ...(status === 'skipped' && reason ? { reason } : {}), at: now };
  const closes = status === 'done' || status === 'partly';
  const date = ev._instanceDate || ev.date;
  const recurring = ev.recurrence && ev.recurrence !== 'none';
  return {
    award: amount !== 0 ? { amount, source: ev._noPhone ? 'nophone' : 'calendar', label: ev.title } : null,
    xp: amount,
    linkedTaskIds: status === 'done' ? linkedTaskIds(ev) : [],
    update: (events) => events.map((e) => {
      if (e.id !== ev.id) return e;
      if (!recurring) {
        const { outcome: _old, ...rest } = e;
        return { ...rest, ...(outcome ? { outcome } : {}), completed: closes };
      }
      const { [date]: _old, ...outcomes } = e.outcomes || {};
      const otherDates = (e.completedDates || []).filter((d) => d !== date);
      return {
        ...e,
        outcomes: outcome ? { ...outcomes, [date]: outcome } : outcomes,
        completedDates: closes ? [...otherDates, date] : otherDates,
      };
    }),
  };
};

/** Marking a block done (the grid's check, the focus debrief). Returns null if already done. */
export const completeBlock = (ev, opts) => checkInBlock(ev, 'done', opts);

/**
 * One task, paying its own (timeframe-based) XP. The task stays in the list as
 * completed (Tasks shows "Done today", goal progress counts goal-linked ones);
 * taskUtils.pruneDoneTasks clears old ones. The award's `ref` (the task id) lets
 * counters tally the completion once. Returns null if already done.
 */
export const completeTask = (task, now = Date.now()) => {
  if (!task || task.completed) return null;
  const xp = Math.max(0, Math.floor(task.xp || 0));
  return {
    award: xp > 0 ? { amount: xp, source: 'task', label: task.text, ref: task.id } : null,
    xp,
    update: (todos) => todos.map((t) => (t.id === task.id ? { ...t, completed: true, completedAt: now } : t)),
  };
};

/** The instance of block `id` on `dateKey` (recurring blocks expand per date), or null. */
export const findBlockInstance = (calendarEvents, id, dateKey) => {
  if (id == null || !dateKey) return null;
  return expandEventsForDates(calendarEvents || [], [dateKey]).find((ev) => String(ev.id) === String(id)) || null;
};
