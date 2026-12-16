// ─── My Assistant: tool layer ─────────────────────────────────────────────────
// Every capability the agent has lives here, as a Gemini function declaration plus
// an executor. Tools come in three tiers:
//   read    — look data up; never changes anything.
//   auto    — safe additive changes; applied immediately, recorded with an undo.
//   confirm — edits/deletes; surfaced as an approve/reject card, applied on approval.
//
// Write tools never touch React state directly. `prepare` validates the model's
// args against a state snapshot and returns a pure `op` (plus its `inverse`), which
// `applySliceOp` applies to one state slice. The same pure function is used for the
// agent loop's working copy and for the real React setters, so what the agent "sees"
// mid-turn can't drift from what actually gets committed — and undo is just
// applying the inverse op.
//
// XP stays earned: My Assistant never completes tasks, ticks habits, completes calendar
// blocks or resolves commitments, and undo refuses to remove anything XP was already
// earned on. CONNECTOR_TOOLS (Claude connector only) can check off a habit or write in the
// Daily Log, through the same helpers the app uses, when the user says they did it.

import {
  expandEventsForDates, normalizeEvent, getBlockOutcome, blockEndMs, getLinkedTasks, linkedTaskIds, withLinkedTasks, PLAN_KEPT_START,
} from './calendarUtils';
import {
  computeDailyScore, computeDailyScoreHistory, computeRankStatus, getLocalDateKey, shiftDateKey, STREAK_THRESHOLD,
} from './scoreUtils';
import { getHabitStreak, setHabitDay } from './habitUtils';
import { makeActivityEvent, addActivityEvent } from './xpUtils';
import { getGoalProgress, getGoalActivity, getGoalStatus, getGoalPace, paceLabel, daysLeft, makeGoal, goalForTag, setGoalTag, cleanWeeklyTarget, blockGoalId, withBlockGoal } from './goalUtils';
import { ACHIEVEMENTS } from './achievementsMeta';
import { CATEGORY_IDS, CATEGORY_GUIDE, aiCategoryFields, isHexColor } from './blockCategories';
import { carriedDays, isTop } from './taskUtils';
import { tagsOf, resolveTags, knownTags, canonicalTag, TAGS_PER_TASK } from './taskTags';
import { describeMorning } from './morningJournal';
import { describeBlockers } from './blockers';

// How the user said a no-phone block went, when it wasn't simply done ("partly", "skipped: Distracted").
const checkInOf = (ev) => {
  const o = getBlockOutcome(ev);
  if (!o || o.status === 'done') return null;
  return o.reason ? `${o.status}: ${o.reason}` : o.status;
};

/**
 * One time block as the tools report it. `status` is pending until the user answers;
 * `slipped` marks the ones that didn't happen: skipped, or ended with no answer. A
 * whole repeating series (no `_instanceDate`) has a status per day, so it gets none here.
 */
const describeBlock = (ev, todos, nowMs = Date.now()) => {
  const linked = getLinkedTasks(ev, todos);
  const outcome = getBlockOutcome(ev);
  const status = outcome?.status || 'pending';
  const slipped = status === 'skipped' || (status === 'pending' && ev._instanceDate >= PLAN_KEPT_START && blockEndMs(ev) <= nowMs);
  return {
    eventId: String(ev.id),
    date: ev._instanceDate || ev.date,
    time: `${fmtTime(ev.startHour, ev.startMin)}-${fmtTime(ev.endHour, ev.endMin)}`,
    title: ev.title,
    recurrence: ev.recurrence || 'none',
    ...(blockGoalId(ev) != null ? { goalId: String(blockGoalId(ev)) } : {}),
    ...(ev._instanceDate ? {
      status,
      ...(outcome?.reason ? { skipReason: outcome.reason } : {}),
      ...(slipped ? { slipped: true } : {}),
    } : {}),
    ...(linked.length ? { linkedTasks: linked.map((t) => ({ taskId: String(t.id), text: t.title, completed: t.completed })) } : {}),
    ...(ev.notes ? { notes: ev.notes } : {}),
    ...(isHexColor(ev.color) ? { color: ev.color } : {}),
  };
};

/** A day's time blocks in order, past ones included (get_calendar and the connector's get_today). */
export const describeBlocksOn = (state, dateKeys) => expandEventsForDates(state.calendarEvents || [], dateKeys)
  .sort(byStart)
  .map((ev) => describeBlock(ev, state.todos));

export const TASK_TIMEFRAME_XP = {
  today: 20,
  tomorrow: 30,
  'this-week': 50,
  'this-month': 100,
};
const VALID_TIMEFRAMES = Object.keys(TASK_TIMEFRAME_XP);
const VALID_RECURRENCE = ['none', 'daily', 'weekly'];
export const MEMORY_KINDS = ['pattern', 'preference', 'fact', 'win'];
export const MEMORY_LIMIT = 60;

// ─── Small helpers ────────────────────────────────────────────────────────────
const makeId = (prefix) => `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`;
// Tasks and calendar blocks use numeric ids everywhere else in the app.
const makeNumericId = () => Date.now() + Math.floor(Math.random() * 10_000);
const sameId = (a, b) => String(a) === String(b);
const toTrimmedString = (value) => (typeof value === 'string' ? value.trim() : '');
const toNumber = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const fmtTime = (h, m) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
const byStart = (a, b) => (a._instanceDate.localeCompare(b._instanceDate)) || ((a.startHour * 60 + a.startMin) - (b.startHour * 60 + b.startMin));
const has = (args, key) => args != null && args[key] !== undefined && args[key] !== null;

const parseTimeLike = (timeString) => {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(toTrimmedString(timeString));
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
};

const normalizeDateKey = (value) => {
  const text = toTrimmedString(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
};

const normalizeRecurrenceDays = (value, recurrence) => {
  if (recurrence !== 'weekly' || !Array.isArray(value)) return [];
  const days = value
    .map((day) => Math.floor(toNumber(day, NaN)))
    .filter((day) => Number.isInteger(day) && day >= 0 && day <= 6);
  return [...new Set(days)].sort((a, b) => a - b);
};

// Calendar times snap to the app's 15-minute grid; end must land after start.
const normalizeTimeRange = (startArg, endArg) => {
  const start = parseTimeLike(startArg);
  const end = parseTimeLike(endArg);
  if (!start) throw new Error('startTime must be HH:MM (24h).');
  if (!end) throw new Error('endTime must be HH:MM (24h).');
  const startTotal = start.hour * 60 + Math.floor(start.minute / 15) * 15;
  const endTotal = end.hour * 60 + Math.floor(end.minute / 15) * 15;
  if (endTotal <= startTotal) throw new Error('endTime must be after startTime.');
  return {
    startHour: Math.floor(startTotal / 60), startMin: startTotal % 60,
    endHour: Math.floor(endTotal / 60), endMin: endTotal % 60,
  };
};

// Inclusive list of YYYY-MM-DD keys, capped so a read can't explode the context.
const resolveRange = (args, defaultFrom, defaultTo, maxDays = 31) => {
  let from = normalizeDateKey(args?.from) || defaultFrom;
  let to = normalizeDateKey(args?.to) || defaultTo;
  if (from > to) [from, to] = [to, from];
  const keys = [];
  for (let key = from; key <= to && keys.length < maxDays; key = shiftDateKey(key, 1)) keys.push(key);
  return keys;
};

const findTask = (state, taskId) => {
  const task = (state.todos || []).find((t) => sameId(t.id, taskId));
  if (!task) throw new Error(`No task with id ${taskId}. Call get_tasks for current ids.`);
  return task;
};
const findEvent = (state, eventId) => {
  const event = (state.calendarEvents || []).find((e) => sameId(e.id, eventId));
  if (!event) throw new Error(`No calendar block with id ${eventId}. Call get_calendar for current ids.`);
  return event;
};
// `task_ids` → the tasks themselves, without repeats.
const findTasks = (state, ids) => [...new Set(ids.map(String))].map((id) => findTask(state, id));
const findGoal = (state, goalId) => {
  const goal = (state.goals || []).find((g) => sameId(g.id, goalId));
  if (!goal) throw new Error(`No goal with id ${goalId}. Call get_goals for current ids.`);
  return goal;
};

/** The tag a goal should use, in its existing spelling. Throws when another open goal already has it. */
const resolveGoalTag = (state, raw, ownId = null) => {
  const tag = canonicalTag(toTrimmedString(raw), state.user?.taskTags, state.todos) || null;
  const owner = tag ? goalForTag(state.goals, tag) : null;
  if (owner && !sameId(owner.id, ownId)) throw new Error(`The tag "${tag}" already feeds the goal "${owner.title}". Use another tag, or link tasks with goalId.`);
  return tag;
};

/**
 * What a patch needs to put an item back: its old values, plus the fields it didn't have.
 * Those go in `unset` because Firestore refuses to store `undefined`.
 */
const patchBack = (item, fields) => {
  const keys = Object.keys(fields);
  const unset = keys.filter((key) => item[key] === undefined);
  return {
    fields: Object.fromEntries(keys.filter((key) => item[key] !== undefined).map((key) => [key, item[key]])),
    ...(unset.length ? { unset } : {}),
  };
};
const omit = (item, keys = []) => Object.fromEntries(Object.entries(item).filter(([key]) => !keys.includes(key)));

const noteLines = (notes) => (notes?.trim() ? notes.trimEnd() : '');
/** `notes` without the last place `text` sits on its own line(s), or null when it isn't there. */
const withoutNote = (notes, text) => {
  const padded = `\n${notes || ''}\n`;
  const at = padded.lastIndexOf(`\n${text}\n`);
  return at === -1 ? null : (padded.slice(0, at) + padded.slice(at + text.length + 1)).slice(1, -1);
};

// ─── Pure state ops (shared by the agent loop, the React setters, and undo) ──
/** An action that touches several slices is one `batch` op; this lists its single-slice ops. */
export const flattenOp = (op) => (op.kind === 'batch' ? op.ops.flatMap(flattenOp) : [op]);

export const applySliceOp = (slice, op) => {
  const list = Array.isArray(slice) ? slice : [];
  switch (op.kind) {
    case 'insert':
      return [...list, op.item];
    case 'remove':
      return list.filter((item) => !sameId(item.id, op.id));
    case 'insertMany':
      return [...list, ...op.items];
    // Removes a batch (e.g. a day plan) but keeps anything already completed:
    // XP earned on it stays earned.
    case 'removeMany': {
      const ids = new Set(op.ids.map(String));
      return list.filter((item) => !ids.has(String(item.id)) || item.completed || item.completedDates?.length);
    }
    case 'restore': {
      if (list.some((item) => sameId(item.id, op.item.id))) return list;
      const next = [...list];
      next.splice(clamp(op.index ?? next.length, 0, next.length), 0, op.item);
      return next;
    }
    case 'patch':
      return list.map((item) => (sameId(item.id, op.id) ? { ...omit(item, op.unset), ...op.fields } : item));
    // Which tasks a block is linked to. `plan` (undo only) restores the link to the task it was made from.
    case 'setLinkedTasks':
      return list.map((ev) => (sameId(ev.id, op.id) ? withLinkedTasks(op.plan ? { ...ev, plan: op.plan } : ev, op.tasks) : ev));
    case 'setHabitDay':
      return list.map((habit) => {
        const change = sameId(habit.id, op.id) ? setHabitDay(habit, op.date, op.done) : null;
        return change ? { ...habit, history: change.history } : habit;
      });
    case 'logActivity':
      return addActivityEvent(list, op.event);
    case 'appendNote': {
      const entry = slice?.[op.date] || {};
      return { ...slice, [op.date]: { ...entry, notes: [noteLines(entry.notes), op.text].filter(Boolean).join('\n') } };
    }
    case 'removeNote': {
      const entry = slice?.[op.date];
      const notes = entry ? withoutNote(entry.notes, op.text) : null;
      if (notes == null) return slice;
      // An entry that only ever held this note goes away with it.
      return !notes.trim() && Object.keys(entry).length === 1 ? omit(slice, [op.date]) : { ...slice, [op.date]: { ...entry, notes } };
    }
    case 'addMilestone':
      return list.map((goal) => (sameId(goal.id, op.goalId)
        ? { ...goal, milestones: [...(goal.milestones || []), op.milestone], updatedAt: Date.now() }
        : goal));
    case 'removeMilestone':
      return list.map((goal) => (sameId(goal.id, op.goalId)
        ? { ...goal, milestones: (goal.milestones || []).filter((m) => !sameId(m.id, op.milestoneId)) }
        : goal));
    case 'setField':
      return { ...(slice || {}), [op.field]: op.value };
    default:
      throw new Error(`Unknown op kind: ${op.kind}`);
  }
};

export const applyOpToState = (state, op) => flattenOp(op).reduce((next, one) => ({
  ...next,
  [one.collection]: applySliceOp(next[one.collection], one),
}), state);

// Undo must never claw back XP that was genuinely earned after the agent acted.
export const undoBlocker = (inverse, state) => {
  if (inverse.kind === 'batch') {
    return inverse.ops.map((one) => undoBlocker(one, state)).find(Boolean) || null;
  }
  if (inverse.kind === 'removeNote' && withoutNote(state.logs?.[inverse.date]?.notes, inverse.text) == null) {
    return 'That note has been edited or removed since, so there is nothing to take back. Change it in the Daily Log.';
  }
  if (inverse.kind === 'remove' && inverse.collection === 'todos') {
    const task = (state.todos || []).find((t) => sameId(t.id, inverse.id));
    if (task?.completed) return 'That task is already completed — the XP was earned, so it stays.';
  }
  if (inverse.kind === 'remove' && inverse.collection === 'calendarEvents') {
    const event = (state.calendarEvents || []).find((e) => sameId(e.id, inverse.id));
    if (event?.completed || event?.completedDates?.length) {
      return 'That block was already completed — the XP was earned, so it stays.';
    }
  }
  if (inverse.kind === 'removeMany') {
    const ids = new Set(inverse.ids.map(String));
    const left = (state[inverse.collection] || []).filter((item) => ids.has(String(item.id)));
    if (left.length && left.every((item) => item.completed || item.completedDates?.length)) {
      return 'Every one of those is already completed — the XP was earned, so they stay.';
    }
  }
  if (inverse.kind === 'remove' && inverse.collection === 'goals') {
    const goal = (state.goals || []).find((g) => sameId(g.id, inverse.id));
    if (goal?.completedAt) return 'That goal is already achieved — the XP was earned, so it stays.';
  }
  if (inverse.kind === 'removeMilestone') {
    const goal = (state.goals || []).find((g) => sameId(g.id, inverse.goalId));
    const milestone = goal?.milestones?.find((m) => sameId(m.id, inverse.milestoneId));
    if (milestone?.completed) return 'That milestone is already done — the XP was earned, so it stays.';
  }
  return null;
};

// ─── Schema shorthands (Gemini OpenAPI-subset schema) ────────────────────────
const S = (description) => ({ type: 'STRING', description });
const I = (description) => ({ type: 'INTEGER', description });
const B = (description) => ({ type: 'BOOLEAN', description });
const E = (values, description) => ({ type: 'STRING', enum: values, description });
const ARR = (items, description) => ({ type: 'ARRAY', items, description });
// No-arg tools get no schema at all: Gemini rejects an OBJECT with empty properties.
const OBJ = (properties = {}, required = []) => (Object.keys(properties).length
  ? { type: 'OBJECT', properties, ...(required.length ? { required } : {}) }
  : undefined);
const DATE_RANGE = {
  from: S('Start date YYYY-MM-DD (inclusive).'),
  to: S('End date YYYY-MM-DD (inclusive). Max 31 days per call.'),
};
const TASK_IDS_HINT = 'A repeating block shows them on every occurrence.';
const WEEKDAYS = ARR({ type: 'INTEGER' }, "For weekly recurrence: weekdays 0-6 (Sun=0…Sat=6), e.g. every Mon = [1], every Sat & Sun = [0,6]. Omit to repeat on the start date's own weekday.");

// ─── Read tools ───────────────────────────────────────────────────────────────
const READ_TOOLS = [
  {
    name: 'get_tasks',
    description: 'List tasks with their ids, timeframe, tags and notes, plus every tag the user has. Use before editing or deleting a task.',
    parameters: OBJ({ include_completed: B('Also include completed tasks (default false).') }),
    run: (args, { state }) => ({
      allTags: knownTags(state.user?.taskTags, state.todos).map((t) => t.name),
      tasks: (state.todos || [])
        .filter((t) => args?.include_completed || !t.completed)
        .map((t) => ({
          id: String(t.id),
          text: t.text,
          timeFrame: t.timeFrame,
          completed: !!t.completed,
          ...(t.scheduledDate ? { scheduledDate: t.scheduledDate } : {}),
          ...(t.dueDate ? { dueDate: t.dueDate } : {}),
          ...(isTop(t) ? { topThreeToday: true } : {}),
          ...(carriedDays(t) > 0 ? { carriedOverDays: carriedDays(t) } : {}),
          ...(t.notes ? { notes: t.notes } : {}),
          ...(t.goalId != null ? { goalId: String(t.goalId) } : {}),
          ...(tagsOf(t).length ? { tags: tagsOf(t) } : {}),
          ...(t.subtasks?.length ? { subtasks: `${t.subtasks.filter((s) => s.completed).length}/${t.subtasks.length} done` } : {}),
        })),
    }),
  },
  {
    name: 'get_calendar',
    description: "Time blocks, No Phone blocks and reminders for a date range (default: today + next 6 days). Each block's eventId is what update/move/delete take; recurring blocks appear once per occurrence with the same eventId. status is pending (not answered yet), done, partly or skipped; slipped: true marks blocks that did not happen (skipped, or ended while still pending). linkedTasks are the tasks tied to the block.",
    parameters: OBJ(DATE_RANGE),
    run: (args, { state }) => {
      const today = getLocalDateKey(0);
      const keys = resolveRange(args, today, shiftDateKey(today, 6));
      const blocks = describeBlocksOn(state, keys);
      const noPhone = expandEventsForDates(state.noPhoneBlocks || [], keys).sort(byStart).map((b) => ({
        date: b._instanceDate,
        time: `${fmtTime(b.startHour, b.startMin)}-${fmtTime(b.endHour, b.endMin)}`,
        honored: getBlockOutcome(b)?.status === 'done',
        ...(checkInOf(b) ? { checkIn: checkInOf(b) } : {}),
      }));
      const reminders = keys.flatMap((key) => (state.calendarDayEvents?.[key] || [])
        .map((r) => ({ date: key, title: r.title, ...(r.time ? { time: r.time } : {}) })));
      return { range: `${keys[0]}..${keys[keys.length - 1]}`, blocks, noPhone, reminders };
    },
  },
  {
    name: 'get_goals',
    description: 'Goals with ids, deadline, progress, milestones (with ids), obstacle and if-then plan, plus momentum: what moved it in the last 7 days (linked tasks done, habit check-ins, focus minutes, kept blocks) and days since it last moved.',
    parameters: OBJ({ include_completed: B('Also include completed goals (default false).') }),
    run: (args, { state }) => {
      const now = new Date();
      return {
        goals: (state.goals || [])
          .filter((g) => args?.include_completed || !g.completed)
          .map((g) => {
            const activity = getGoalActivity(g, state, now);
            const progress = getGoalProgress(g, activity);
            const left = daysLeft(g, now);
            return {
              id: String(g.id),
              title: g.title,
              deadline: g.deadline || null,
              ...(g.tag ? { tag: g.tag } : {}),
              ...(g.weeklyTarget ? { weeklyTarget: g.weeklyTarget } : {}),
              ...(left != null && !g.completed ? { daysLeft: left } : {}),
              status: getGoalStatus(g, activity, now),
              pinned: !!g.pinned,
              completed: !!g.completed,
              progress: `${progress.done}/${progress.total}${g.unit ? ` ${g.unit}` : ''} (${Math.round(progress.ratio * 100)}%)`,
              milestones: (g.milestones || []).map((m) => ({ id: String(m.id), text: m.text, completed: !!m.completed })),
              last7Days: { thingsDone: activity.weekCount, focusMinutes: activity.weekMinutes },
              ...(paceLabel(getGoalPace(g, now)) ? { pace: paceLabel(getGoalPace(g, now)) } : {}),
              lastMoved: activity.lastMovedDate,
              daysQuiet: activity.daysQuiet,
              ...(g.obstacle ? { obstacle: g.obstacle } : {}),
              ...(g.ifThenPlan ? { ifThenPlan: g.ifThenPlan } : {}),
            };
          }),
      };
    },
  },
  {
    name: 'get_habits',
    description: 'Habits with current streak, whether done today, and the last 14 days (oldest→newest, x = done, . = missed).',
    parameters: OBJ(),
    run: (_args, { state }) => {
      const today = getLocalDateKey(0);
      const last14 = Array.from({ length: 14 }, (_, i) => shiftDateKey(today, i - 13));
      return {
        habits: (state.habits || []).map((h) => {
          const history = h.history || {};
          return {
            id: String(h.id),
            name: h.name || h.text,
            streak: getHabitStreak({ ...h, history }),
            doneToday: !!history[today],
            last14: last14.map((key) => (history[key] ? 'x' : '.')).join(''),
          };
        }),
      };
    },
  },
  {
    name: 'get_journal',
    description: 'Daily Log journal entries (morning journal: what makes the day a win, if-then plan, who they want to be that day, and whether they did the win; then the night: emotions, proud of, wants to improve, learned, free notes, commitment for tomorrow, 1-10 day rating, what got in the way that day, nightly question answer (older entries), whether they worked on the last improve item) for a date range (default last 7 days).',
    parameters: OBJ(DATE_RANGE),
    run: (args, { state }) => {
      const today = getLocalDateKey(0);
      const keys = resolveRange(args, shiftDateKey(today, -6), today);
      const entries = keys.filter((key) => state.logs?.[key]).map((key) => {
        const e = state.logs[key];
        const clean = (list) => (Array.isArray(list) ? list.filter((x) => x?.trim()) : []);
        return {
          date: key,
          ...(describeMorning(e) ? { morningJournal: describeMorning(e) } : {}),
          ...(e.emotions?.length ? { emotions: e.emotions } : {}),
          ...(clean(e.proud).length ? { proud: clean(e.proud) } : {}),
          ...(clean(e.improve).length ? { improve: clean(e.improve) } : {}),
          ...(e.learned?.trim() ? { learned: e.learned } : {}),
          ...(e.notes?.trim() ? { notes: e.notes } : {}),
          ...(e.commitment?.trim() ? { commitmentForNextDay: e.commitment } : {}),
          ...(e.dayRating ? { dayRating: e.dayRating } : {}),
          ...(describeBlockers(e) ? { whatGotInTheWay: describeBlockers(e) } : {}),
          ...(e.prompt?.answer?.trim() ? { nightlyQuestion: { question: e.prompt.text, answer: e.prompt.answer } } : {}),
          ...(e.loopCheck?.result ? { workedOnLastImprove: { item: e.loopCheck.text, answer: e.loopCheck.result } } : {}),
        };
      });
      return { entries, daysWithoutEntry: keys.filter((key) => !state.logs?.[key]) };
    },
  },
  {
    name: 'get_health',
    description: 'Health log (sleep hours, energy 1-5, workouts, screen time, water) for a date range (default last 7 days).',
    parameters: OBJ(DATE_RANGE),
    run: (args, { state }) => {
      const today = getLocalDateKey(0);
      const keys = resolveRange(args, shiftDateKey(today, -6), today);
      return {
        days: keys.filter((key) => state.healthLog?.[key]).map((key) => {
          const e = state.healthLog[key];
          return {
            date: key,
            ...(e.sleepHours != null ? { sleepHours: Math.round(e.sleepHours * 10) / 10 } : {}),
            ...(e.energyLevel ? { energy: e.energyLevel } : {}),
            ...(e.workouts?.length ? { workouts: e.workouts.map((w) => w.type) } : {}),
            ...(e.screentimeHours != null ? { screenTimeHours: Math.round(e.screentimeHours * 10) / 10 } : {}),
            ...(e.waterGlasses ? { waterBottles: e.waterGlasses } : {}),
          };
        }),
        foodBudget: state.foodPoints?.balance ?? null,
      };
    },
  },
  {
    name: 'get_score_history',
    description: `Day-by-day Daily Score (0-10) history, today's breakdown, and rank. A day counts toward the streak at ${STREAK_THRESHOLD}+.`,
    parameters: OBJ({ days: I('How many days back, including today (default 14, max 60).') }),
    run: (args, { state }) => {
      const days = clamp(Math.round(toNumber(args?.days, 14)), 1, 60);
      const today = computeDailyScore(state);
      const rank = computeRankStatus(state);
      return {
        history: computeDailyScoreHistory(state, days),
        today: { score: today.score, breakdown: Object.fromEntries(Object.entries(today.breakdown).map(([k, v]) => [k, `${v.label} → ${v.value}/10 (weight ${v.weight}%)`])) },
        rank: { tier: rank.tier.name, streakDays: rank.streakDays, nextTier: rank.nextTier?.name || null, nextTierMin: rank.nextTier?.min ?? null },
      };
    },
  },
  {
    name: 'get_focus_sessions',
    description: 'Focus/pomodoro minutes per day for the last N days.',
    parameters: OBJ({ days: I('Days back including today (default 7, max 31).') }),
    run: (args, { state }) => {
      const n = clamp(Math.round(toNumber(args?.days, 7)), 1, 31);
      const today = getLocalDateKey(0);
      const keys = Array.from({ length: n }, (_, i) => shiftDateKey(today, i - n + 1));
      const sessions = (state.pomodoroSessions || []).filter((s) => s.completed);
      return {
        days: keys.map((key) => {
          const daySessions = sessions.filter((s) => s.date === key);
          return { date: key, minutes: daySessions.reduce((sum, s) => sum + Math.floor((s.durationSecs || 0) / 60), 0), sessions: daySessions.length };
        }),
      };
    },
  },
  {
    name: 'get_xp_breakdown',
    description: 'XP per day over the last N days. XP is the Daily Score banked (score × 10 per day, 500 XP a level), so this is each day\'s score as XP, plus the current level.',
    parameters: OBJ({ days: I('Days back including today (default 7, max 60).') }),
    run: (args, { state }) => {
      const n = clamp(Math.round(toNumber(args?.days, 7)), 1, 60);
      const since = shiftDateKey(getLocalDateKey(0), -(n - 1));
      const days = (state.xpSeries || [])
        .filter((d) => d.dateKey >= since)
        .map((d) => ({ date: d.dateKey, score: d.xp / 10, xp: d.xp, ...(d.today ? { soFar: true } : {}) }));
      const { level, into, cap, total } = state.xp || {};
      return { since, days, level, into, cap, total };
    },
  },
  {
    name: 'get_commitments',
    description: 'Daily commitments (made in the Daily Log for the next day) and whether each was kept, missed or is still unresolved.',
    parameters: OBJ({ days: I('Days back (default 14, max 60).') }),
    run: (args, { state }) => {
      const n = clamp(Math.round(toNumber(args?.days, 14)), 1, 60);
      const since = shiftDateKey(getLocalDateKey(0), -n);
      return {
        commitments: (state.commitmentArchive || [])
          .filter((c) => c.date >= since)
          .sort((a, b) => b.date.localeCompare(a.date))
          .map((c) => ({
            madeOn: c.date,
            text: c.text,
            status: c.denied === true ? 'missed' : c.confirmedOn ? 'kept' : 'unresolved',
          })),
      };
    },
  },
  {
    name: 'get_weekly_reviews',
    description: 'The most recent Weekly Reviews, keyed by the Monday of the week reviewed: wins, blockers, lessons, how last week\'s plan went (lastWeek), and the plan for the FOLLOWING week (priority, outcomes, experiment). Older ones have wentWell / heldBack / improvements text.',
    parameters: OBJ({ count: I('How many recent reviews (default 2, max 8).') }),
    run: (args, { state }) => {
      const count = clamp(Math.round(toNumber(args?.count, 2)), 1, 8);
      const reviews = state.weeklyReviews || {};
      return {
        reviews: Object.keys(reviews).sort().reverse().slice(0, count).map((week) => ({
          week,
          // The AI draft and goal-coach output are working data, not what they decided.
          ...Object.fromEntries(Object.entries(reviews[week] || {}).filter(([k, v]) => k !== 'draft' && k !== 'goalCoach' && (typeof v === 'string' ? v.trim() : v != null))),
        })),
      };
    },
  },
  {
    name: 'search_brain_dump',
    description: 'Search Brain Dump notes by text (case-insensitive). Empty query returns the 20 newest.',
    parameters: OBJ({ query: S('Text to search for.') }),
    run: (args, { state }) => {
      const query = toTrimmedString(args?.query).toLowerCase();
      const notes = (state.brainDumpNotes || [])
        .filter((n) => n.text?.trim() && (!query || n.text.toLowerCase().includes(query)))
        .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0))
        .slice(0, 20);
      return { notes: notes.map((n) => ({ id: String(n.id), text: n.text })) };
    },
  },
  {
    name: 'get_wishlist',
    description: 'Unpurchased Reward Shop wishlist items (things to buy, with prices).',
    parameters: OBJ(),
    run: (_args, { state }) => ({
      items: (state.shop?.items || []).filter((i) => !i.purchased).map((i) => ({
        name: i.name, price: Number(i.price) || 0, ...(i.priority ? { priority: i.priority } : {}),
      })),
    }),
  },
  {
    name: 'get_achievements',
    description: 'Unlocked achievements and the ones still locked (useful for suggesting the next milestone).',
    parameters: OBJ(),
    run: (_args, { state }) => {
      const unlocked = state.achievements || {};
      return {
        unlocked: ACHIEVEMENTS.filter((a) => unlocked[a.id]).map((a) => a.label),
        locked: ACHIEVEMENTS.filter((a) => !unlocked[a.id]).map((a) => `${a.label}: ${a.desc}`),
      };
    },
  },
];

// ─── Write tools ──────────────────────────────────────────────────────────────
const AUTO_TOOLS = [
  {
    name: 'create_task',
    description: 'Create a task. Applied immediately (user can undo). XP is set automatically from the timeframe.',
    parameters: OBJ({
      text: S('The task, phrased as a concrete action.'),
      timeFrame: E(VALID_TIMEFRAMES, 'When it is due (default today).'),
      notes: S('Optional extra detail.'),
      goalId: S('Optional id of the goal this task moves forward.'),
      tags: ARR(S('Tag name'), `Optional tags (max ${TAGS_PER_TASK}). Prefer the user's existing tags (get_tasks allTags); only invent a new one when none fits.`),
    }, ['text']),
    prepare: (args, { state }) => {
      const text = toTrimmedString(args?.text);
      if (!text) throw new Error('Task text is required.');
      const asked = VALID_TIMEFRAMES.includes(args?.timeFrame) ? args.timeFrame : 'today';
      // "Tomorrow" is a today-task scheduled for tomorrow (how the Tasks page stores it).
      const timeFrame = asked === 'tomorrow' ? 'today' : asked;
      const goal = has(args, 'goalId') && toTrimmedString(String(args.goalId)) ? findGoal(state, args.goalId) : null;
      const tags = resolveTags(args?.tags, state.user?.taskTags, state.todos);
      const item = {
        id: makeNumericId(),
        text,
        timeFrame,
        xp: TASK_TIMEFRAME_XP[timeFrame],
        completed: false,
        notes: toTrimmedString(args?.notes),
        subtasks: [],
        createdAt: Date.now(),
        ...(asked === 'tomorrow' ? { scheduledDate: getLocalDateKey(1) } : {}),
        ...(goal ? { goalId: goal.id } : {}),
        ...(tags.length ? { tags } : {}),
      };
      return {
        op: { collection: 'todos', kind: 'insert', item },
        inverse: { collection: 'todos', kind: 'remove', id: item.id },
        label: `Added task "${text}" (${asked})`,
        result: { taskId: String(item.id) },
      };
    },
  },
  {
    name: 'create_calendar_event',
    description: 'Add a time block to the calendar. Applied immediately (user can undo). Check get_calendar first so it does not collide with existing blocks.',
    parameters: OBJ({
      title: S('Block title.'),
      date: S('YYYY-MM-DD (the first occurrence if recurring).'),
      startTime: S('HH:MM 24h, on a 15-minute boundary.'),
      endTime: S('HH:MM 24h, after startTime.'),
      recurrence: E(VALID_RECURRENCE, 'Default none.'),
      recurrenceDays: WEEKDAYS,
      notes: S('Optional notes shown on hover.'),
      category: E(CATEGORY_IDS, `What area of life the block is; it sets the block's color. ${CATEGORY_GUIDE}.`),
      goalId: S('Optional id of the goal this block moves forward (get_goals). Doing the block then counts as progress. Set it whenever the block clearly serves one of their goals.'),
      task_ids: ARR(S('Task id from get_tasks.'), `Optional existing tasks to link: they show as a checklist inside the block. ${TASK_IDS_HINT}`),
    }, ['title', 'date', 'startTime', 'endTime']),
    prepare: (args, { state }) => {
      const title = toTrimmedString(args?.title);
      if (!title) throw new Error('Block title is required.');
      const date = normalizeDateKey(args?.date);
      if (!date) throw new Error('date must be YYYY-MM-DD.');
      const times = normalizeTimeRange(args?.startTime, args?.endTime);
      const recurrence = VALID_RECURRENCE.includes(args?.recurrence) ? args.recurrence : 'none';
      const linked = findTasks(state, Array.isArray(args?.task_ids) ? args.task_ids : []);
      const goal = has(args, 'goalId') && toTrimmedString(String(args.goalId)) ? findGoal(state, args.goalId) : null;
      const item = withLinkedTasks({
        id: makeNumericId(),
        title,
        date,
        ...times,
        // XP for blocks is duration-based at completion time; this is just the stored default.
        xpAmount: 20,
        recurrence,
        recurrenceDays: normalizeRecurrenceDays(args?.recurrenceDays, recurrence),
        notes: toTrimmedString(args?.notes),
        subEvents: [],
        bonusTasks: [],
        completed: false,
        completedDates: [],
        ...aiCategoryFields(args?.category),
        ...(goal ? { goalId: goal.id } : {}),
      }, linked);
      const repeat = recurrence === 'none' ? '' : `, repeats ${recurrence}`;
      return {
        op: { collection: 'calendarEvents', kind: 'insert', item },
        inverse: { collection: 'calendarEvents', kind: 'remove', id: item.id },
        label: `Scheduled "${title}" ${date} ${fmtTime(times.startHour, times.startMin)}-${fmtTime(times.endHour, times.endMin)}${repeat}${linked.length ? `, linked to ${linked.length} task${linked.length === 1 ? '' : 's'}` : ''}${goal ? `, for "${goal.title}"` : ''}`,
        result: { eventId: String(item.id), ...(linked.length ? { linkedTasks: linked.map((t) => ({ taskId: String(t.id), text: t.text })) } : {}) },
      };
    },
  },
  {
    name: 'create_quick_event_template',
    description: 'Create a reusable time-block template on the Calendar page. Applied immediately (user can undo).',
    parameters: OBJ({
      title: S('Template title.'),
      duration: I('Minutes, 15-720 (default 60).'),
      recurrence: E(VALID_RECURRENCE, 'Default none.'),
      recurrenceDays: WEEKDAYS,
      color: S('Optional hex color like #818cf8.'),
    }, ['title']),
    prepare: (args) => {
      const title = toTrimmedString(args?.title);
      if (!title) throw new Error('Template title is required.');
      const recurrence = VALID_RECURRENCE.includes(args?.recurrence) ? args.recurrence : 'none';
      const item = {
        id: makeId('tmpl'),
        title,
        duration: clamp(Math.round(toNumber(args?.duration, 60)), 15, 720),
        xpAmount: 20,
        recurrence,
        recurrenceDays: normalizeRecurrenceDays(args?.recurrenceDays, recurrence),
        color: /^#[0-9a-fA-F]{6}$/.test(toTrimmedString(args?.color)) ? args.color : '#818cf8',
      };
      return {
        op: { collection: 'quickEvents', kind: 'insert', item },
        inverse: { collection: 'quickEvents', kind: 'remove', id: item.id },
        label: `Created template "${title}" (${item.duration} min)`,
        result: { templateId: item.id },
      };
    },
  },
  {
    name: 'add_brain_dump_note',
    description: 'Capture a thought or idea as a Brain Dump note. Applied immediately (user can undo).',
    parameters: OBJ({ text: S('The note text.') }, ['text']),
    prepare: (args, { state }) => {
      const text = toTrimmedString(args?.text);
      if (!text) throw new Error('Note text is required.');
      // Lay agent notes out on a loose grid so they don't stack on one spot.
      const n = (state.brainDumpNotes || []).length;
      const now = Date.now();
      const item = { id: makeId('note'), text, x: 40 + (n % 4) * 240, y: 40 + (Math.floor(n / 4) % 6) * 150, createdAt: now, updatedAt: now };
      return {
        op: { collection: 'brainDumpNotes', kind: 'insert', item },
        inverse: { collection: 'brainDumpNotes', kind: 'remove', id: item.id },
        label: `Saved Brain Dump note "${text.length > 60 ? `${text.slice(0, 57)}…` : text}"`,
        result: { noteId: item.id },
      };
    },
  },
  {
    name: 'add_goal_milestone',
    description: 'Add a milestone (a concrete next step) to an existing goal. Applied immediately (user can undo).',
    parameters: OBJ({ goalId: S('Goal id from get_goals.'), text: S('The milestone.') }, ['goalId', 'text']),
    prepare: (args, { state }) => {
      const goal = findGoal(state, args?.goalId);
      if (goal.completed) throw new Error('That goal is already completed.');
      const text = toTrimmedString(args?.text);
      if (!text) throw new Error('Milestone text is required.');
      const milestone = { id: makeId('m'), text, completed: false };
      return {
        op: { collection: 'goals', kind: 'addMilestone', goalId: goal.id, milestone },
        inverse: { collection: 'goals', kind: 'removeMilestone', goalId: goal.id, milestoneId: milestone.id },
        label: `Added milestone "${text}" to "${goal.title}"`,
        result: { milestoneId: milestone.id },
      };
    },
  },
  {
    name: 'create_goal',
    description: 'Create a goal the user has stated in their own words. Applied immediately (user can undo). Add milestones afterwards with add_goal_milestone if they want steps.',
    parameters: OBJ({
      title: S('The goal, short and specific, in their words.'),
      deadline: S('Optional YYYY-MM-DD it should be done by. Omit for no deadline.'),
      pinned: B('Pin it as a focus goal (default false).'),
      tag: S('Optional task tag (get_tasks allTags) that feeds it: every task with that tag counts as progress. One open goal per tag.'),
      weeklyTarget: I('Only for a repeating goal ("read 5 nights a week"): days per week, 1-7. Omit for something reached once.'),
    }, ['title']),
    prepare: (args, { state }) => {
      const title = toTrimmedString(args?.title).slice(0, 140);
      if (!title) throw new Error('title is required.');
      const deadline = toTrimmedString(args?.deadline) || null;
      if (deadline && !normalizeDateKey(deadline)) throw new Error('deadline must be YYYY-MM-DD.');
      if ((state.goals || []).some((g) => !g.completed && g.title.trim().toLowerCase() === title.toLowerCase())) {
        throw new Error('A goal with that title already exists. Call get_goals.');
      }
      const tag = resolveGoalTag(state, args?.tag);
      const goal = makeGoal({ title, deadline, pinned: args?.pinned === true, tag, weeklyTarget: args?.weeklyTarget });
      goal.id = makeId('goal');
      return {
        op: { collection: 'goals', kind: 'insert', item: goal },
        inverse: { collection: 'goals', kind: 'remove', id: goal.id },
        label: `Created goal "${title}"${deadline ? ` (by ${deadline})` : ''}${goal.weeklyTarget ? `, ${goal.weeklyTarget}x a week` : ''}${tag ? `, tag ${tag}` : ''}`,
        result: { goalId: goal.id },
      };
    },
  },
  {
    name: 'remember',
    description: `Save a durable insight about the user to long-term memory (max ${MEMORY_LIMIT}). Use for patterns, preferences, facts and wins that should shape future coaching — not one-off details.`,
    parameters: OBJ({
      text: S('One sentence, written so it is useful months from now, e.g. "Skips workouts after nights under 6h sleep."'),
      kind: E(MEMORY_KINDS, 'pattern = recurring behavior, preference = how they like to work, fact = life context, win = notable achievement.'),
    }, ['text']),
    prepare: (args, { state }) => {
      const text = toTrimmedString(args?.text);
      if (!text) throw new Error('Memory text is required.');
      const memory = state.assistantMemory || [];
      if (memory.some((m) => m.text.trim().toLowerCase() === text.toLowerCase())) throw new Error('Already remembered.');
      if (memory.length >= MEMORY_LIMIT) throw new Error(`Memory is full (${MEMORY_LIMIT}). Forget or merge an outdated entry first.`);
      const item = { id: makeId('mem'), text, kind: MEMORY_KINDS.includes(args?.kind) ? args.kind : 'fact', createdAt: Date.now() };
      return {
        op: { collection: 'assistantMemory', kind: 'insert', item },
        inverse: { collection: 'assistantMemory', kind: 'remove', id: item.id },
        label: `Remembered: ${text}`,
        result: { memoryId: item.id },
      };
    },
  },
  {
    name: 'forget',
    description: 'Remove an outdated or wrong entry from long-term memory. Applied immediately (user can undo).',
    parameters: OBJ({ memoryId: S('Memory id from the LONG-TERM MEMORY section.') }, ['memoryId']),
    prepare: (args, { state }) => {
      const memory = state.assistantMemory || [];
      const index = memory.findIndex((m) => sameId(m.id, args?.memoryId));
      if (index === -1) throw new Error(`No memory with id ${args?.memoryId}.`);
      const item = memory[index];
      return {
        op: { collection: 'assistantMemory', kind: 'remove', id: item.id },
        inverse: { collection: 'assistantMemory', kind: 'restore', item, index },
        label: `Forgot: ${item.text}`,
        result: { forgotten: item.text },
      };
    },
  },
];

const CONFIRM_TOOLS = [
  {
    name: 'update_task',
    description: 'Edit a task (text, timeframe, notes, tags). Needs the user\'s approval.',
    parameters: OBJ({
      taskId: S('Task id from get_tasks.'),
      text: S('New text.'),
      timeFrame: E(VALID_TIMEFRAMES, 'New timeframe.'),
      notes: S('New notes.'),
      tags: ARR(S('Tag name'), `The task's full new tag list (replaces the old one; [] clears it). Prefer existing tags.`),
    }, ['taskId']),
    prepare: (args, { state }) => {
      const task = findTask(state, args?.taskId);
      if (task.completed) throw new Error('That task is already completed.');
      const fields = {};
      const changes = [];
      if (has(args, 'text') && toTrimmedString(args.text) && args.text.trim() !== task.text) {
        fields.text = args.text.trim();
        changes.push(`rename to "${fields.text}"`);
      }
      if (args?.timeFrame === 'tomorrow') {
        const tomorrow = getLocalDateKey(1);
        if (task.timeFrame !== 'today' || task.scheduledDate !== tomorrow) {
          Object.assign(fields, { timeFrame: 'today', xp: TASK_TIMEFRAME_XP.today, scheduledDate: tomorrow });
          changes.push(`${task.timeFrame} → tomorrow`);
        }
      } else if (VALID_TIMEFRAMES.includes(args?.timeFrame) && args.timeFrame !== task.timeFrame) {
        fields.timeFrame = args.timeFrame;
        fields.xp = TASK_TIMEFRAME_XP[args.timeFrame];
        changes.push(`${task.timeFrame} → ${args.timeFrame}`);
      }
      if (has(args, 'notes') && toTrimmedString(args.notes) !== (task.notes || '')) {
        fields.notes = toTrimmedString(args.notes);
        changes.push('update notes');
      }
      if (Array.isArray(args?.tags)) {
        const tags = resolveTags(args.tags, state.user?.taskTags, state.todos);
        const before = tagsOf(task);
        if (tags.join('\n').toLowerCase() !== before.join('\n').toLowerCase()) {
          fields.tags = tags;
          changes.push(tags.length ? `tags: ${tags.join(', ')}` : 'remove tags');
        }
      }
      if (!changes.length) throw new Error('Nothing to change.');
      return {
        op: { collection: 'todos', kind: 'patch', id: task.id, fields },
        inverse: { collection: 'todos', kind: 'patch', id: task.id, ...patchBack(task, fields) },
        label: `Edit task "${task.text}": ${changes.join(', ')}`,
      };
    },
  },
  {
    name: 'delete_task',
    description: 'Delete a task that is no longer relevant. Needs the user\'s approval.',
    parameters: OBJ({ taskId: S('Task id from get_tasks.') }, ['taskId']),
    prepare: (args, { state }) => {
      const task = findTask(state, args?.taskId);
      const index = state.todos.indexOf(task);
      return {
        op: { collection: 'todos', kind: 'remove', id: task.id },
        inverse: { collection: 'todos', kind: 'restore', item: task, index },
        label: `Delete task "${task.text}"`,
      };
    },
  },
  {
    name: 'update_calendar_event',
    description: "Edit a time block's title, notes, times, color, goal or linked tasks. Only the fields you pass change; to change its day use move_calendar_event. On a recurring block the change applies to the whole series. Needs the user's approval. Returns the updated block.",
    parameters: OBJ({
      eventId: S('eventId from get_calendar.'),
      title: S('New title.'),
      notes: S('New notes (replaces the old ones; an empty string clears them).'),
      startTime: S('New start HH:MM 24h. The end stays where it is unless endTime is passed too.'),
      endTime: S('New end HH:MM 24h. The start stays where it is unless startTime is passed too.'),
      goalId: S('Id of the goal this block moves forward (get_goals), or "none" to unlink it.'),
      color: S('New color as hex like #38bdf8, or "none" to go back to its category color.'),
      task_ids: ARR(S('Task id from get_tasks.'), `The full list of tasks linked to the block (replaces the old one; [] unlinks them all). ${TASK_IDS_HINT}`),
    }, ['eventId']),
    prepare: (args, { state }) => {
      const event = findEvent(state, args?.eventId);
      const recurring = event.recurrence && event.recurrence !== 'none';
      const fields = {};
      const unset = [];
      const changes = [];
      if (has(args, 'title')) {
        const title = toTrimmedString(args.title);
        if (!title) throw new Error('title cannot be empty.');
        if (title !== event.title) { fields.title = title; changes.push(`rename to "${title}"`); }
      }
      if (has(args, 'notes')) {
        const notes = toTrimmedString(args.notes);
        if (notes !== (event.notes || '')) { fields.notes = notes; changes.push(notes ? 'update notes' : 'clear notes'); }
      }
      if (has(args, 'startTime') || has(args, 'endTime')) {
        // Only a time that was passed snaps to the 15-minute grid; the other one is left exactly as it is.
        const timeOf = (key, side) => {
          if (!has(args, key)) return { hour: event[`${side}Hour`], minute: event[`${side}Min`] };
          const parsed = parseTimeLike(args[key]);
          if (!parsed) throw new Error(`${key} must be HH:MM (24h).`);
          return { hour: parsed.hour, minute: Math.floor(parsed.minute / 15) * 15 };
        };
        const start = timeOf('startTime', 'start');
        const end = timeOf('endTime', 'end');
        if (end.hour * 60 + end.minute <= start.hour * 60 + start.minute) {
          throw new Error(`The block would end (${fmtTime(end.hour, end.minute)}) before it starts (${fmtTime(start.hour, start.minute)}). Pass both startTime and endTime.`);
        }
        const times = { startHour: start.hour, startMin: start.minute, endHour: end.hour, endMin: end.minute };
        const moved = Object.keys(times).filter((key) => event[key] !== times[key]);
        moved.forEach((key) => { fields[key] = times[key]; });
        if (moved.length) changes.push(`${fmtTime(start.hour, start.minute)}-${fmtTime(end.hour, end.minute)}`);
      }
      if (has(args, 'color')) {
        const color = toTrimmedString(args.color).toLowerCase();
        if (color === 'none') {
          if (isHexColor(event.color)) { unset.push('color'); changes.push('category color'); }
        } else if (!isHexColor(color)) {
          throw new Error('color must be a hex color like #38bdf8, or "none".');
        } else if (color !== event.color?.toLowerCase()) {
          fields.color = color;
          changes.push(`color ${color}`);
        }
      }
      if (has(args, 'goalId')) {
        const raw = toTrimmedString(String(args.goalId));
        const goal = !raw || raw.toLowerCase() === 'none' ? null : findGoal(state, raw);
        if (String(blockGoalId(event) ?? '') !== String(goal?.id ?? '')) {
          const next = withBlockGoal(event, goal?.id ?? null);
          if (goal) fields.goalId = goal.id; else if (event.goalId != null) unset.push('goalId');
          if (next.plan !== event.plan) fields.plan = next.plan;
          changes.push(goal ? `for goal "${goal.title}"` : 'unlink its goal');
        }
      }
      const ops = [];
      const inverses = [];
      if (changes.length) {
        ops.push({ collection: 'calendarEvents', kind: 'patch', id: event.id, fields, ...(unset.length ? { unset } : {}) });
        inverses.push({ collection: 'calendarEvents', kind: 'patch', id: event.id, ...patchBack(event, { ...fields, ...Object.fromEntries(unset.map((key) => [key, null])) }) });
      }
      if (Array.isArray(args?.task_ids)) {
        const before = linkedTaskIds(event);
        const wanted = [...new Set(args.task_ids.map(String))];
        if (wanted.length !== before.length || before.some((id) => !wanted.includes(String(id)))) {
          // A task already linked may have been done and cleared out of the list since; it can stay.
          const current = getLinkedTasks(event, state.todos).map((t) => ({ id: t.id, text: t.title }));
          const tasks = wanted.map((id) => current.find((t) => sameId(t.id, id)) || (({ id: taskId, text }) => ({ id: taskId, text }))(findTask(state, id)));
          ops.push({ collection: 'calendarEvents', kind: 'setLinkedTasks', id: event.id, tasks });
          inverses.push({
            collection: 'calendarEvents', kind: 'setLinkedTasks', id: event.id, tasks: current,
            ...(event.plan?.taskId != null && !wanted.includes(String(event.plan.taskId)) ? { plan: event.plan } : {}),
          });
          changes.push(tasks.length ? `link ${tasks.length} task${tasks.length === 1 ? '' : 's'} (${tasks.map((t) => t.text).join(', ')})` : 'unlink its tasks');
        }
      }
      if (!ops.length) throw new Error('Nothing to change.');
      const op = ops.length === 1 ? ops[0] : { kind: 'batch', ops };
      const inverse = inverses.length === 1 ? inverses[0] : { kind: 'batch', ops: inverses.reverse() };
      const next = normalizeEvent(applyOpToState(state, op).calendarEvents.find((e) => sameId(e.id, event.id)));
      return {
        op,
        inverse,
        label: `Update "${event.title}"${recurring ? ' (whole series)' : ` on ${event.date}`}: ${changes.join(', ')}`,
        result: { event: describeBlock(recurring ? next : { ...next, _instanceDate: next.date }, state.todos) },
      };
    },
  },
  {
    name: 'move_calendar_event',
    description: 'Reschedule a time block (new date and/or times). For a recurring block only the times can change, and the change applies to the whole series. Needs the user\'s approval.',
    parameters: OBJ({
      eventId: S('eventId from get_calendar.'),
      date: S('New date YYYY-MM-DD (one-off blocks only).'),
      startTime: S('New start HH:MM 24h.'),
      endTime: S('New end HH:MM 24h.'),
    }, ['eventId']),
    prepare: (args, { state }) => {
      const event = findEvent(state, args?.eventId);
      const recurring = event.recurrence && event.recurrence !== 'none';
      const fields = {};
      if (has(args, 'date')) {
        const date = normalizeDateKey(args.date);
        if (!date) throw new Error('date must be YYYY-MM-DD.');
        if (recurring && date !== event.date) throw new Error('Recurring blocks can only have their times changed here; the user can move single occurrences on the Calendar page.');
        if (date !== event.date) fields.date = date;
      }
      if (has(args, 'startTime') || has(args, 'endTime')) {
        const duration = (event.endHour * 60 + event.endMin) - (event.startHour * 60 + event.startMin);
        const start = has(args, 'startTime') ? args.startTime : fmtTime(event.startHour, event.startMin);
        let end = has(args, 'endTime') ? args.endTime : null;
        if (!end) {
          // Only a new start was given: keep the block's original length.
          const parsed = parseTimeLike(start);
          if (!parsed) throw new Error('startTime must be HH:MM (24h).');
          const endTotal = Math.min(parsed.hour * 60 + parsed.minute + duration, 23 * 60 + 45);
          end = fmtTime(Math.floor(endTotal / 60), endTotal % 60);
        }
        const times = normalizeTimeRange(start, end);
        Object.entries(times).forEach(([key, value]) => { if (event[key] !== value) fields[key] = value; });
      }
      if (!Object.keys(fields).length) throw new Error('Nothing to change.');
      const next = { ...event, ...fields };
      return {
        op: { collection: 'calendarEvents', kind: 'patch', id: event.id, fields },
        inverse: { collection: 'calendarEvents', kind: 'patch', id: event.id, ...patchBack(event, fields) },
        label: `Move "${event.title}" to ${next.date} ${fmtTime(next.startHour, next.startMin)}-${fmtTime(next.endHour, next.endMin)}${recurring ? ' (whole series)' : ''}`,
      };
    },
  },
  {
    name: 'delete_calendar_event',
    description: 'Delete a time block. Deleting a recurring block removes the whole series. Needs the user\'s approval.',
    parameters: OBJ({ eventId: S('eventId from get_calendar.') }, ['eventId']),
    prepare: (args, { state }) => {
      const event = findEvent(state, args?.eventId);
      const index = state.calendarEvents.indexOf(event);
      const recurring = event.recurrence && event.recurrence !== 'none';
      return {
        op: { collection: 'calendarEvents', kind: 'remove', id: event.id },
        inverse: { collection: 'calendarEvents', kind: 'restore', item: event, index },
        label: `Delete "${event.title}"${recurring ? ' (entire recurring series)' : ` on ${event.date}`}`,
      };
    },
  },
  {
    name: 'update_goal',
    description: 'Edit a goal: title, deadline, tag, weekly target, WOOP obstacle, if-then plan, or pinned. Needs the user\'s approval.',
    parameters: OBJ({
      goalId: S('Goal id from get_goals.'),
      title: S('New title.'),
      deadline: S('New deadline YYYY-MM-DD, or "none" to remove it.'),
      obstacle: S('The main inner obstacle (WOOP).'),
      ifThenPlan: S('"If <obstacle>, then I will <action>."'),
      pinned: B('Pin or unpin the goal.'),
      tag: S('Task tag that feeds it (every task with that tag counts as progress), or "none".'),
      weeklyTarget: I('Days per week for a repeating goal, 1-7; 0 makes it a goal reached once.'),
    }, ['goalId']),
    prepare: (args, { state }) => {
      const goal = findGoal(state, args?.goalId);
      const fields = {};
      ['title', 'obstacle', 'ifThenPlan'].forEach((key) => {
        if (has(args, key) && toTrimmedString(args[key]) !== (goal[key] || '')) fields[key] = toTrimmedString(args[key]);
      });
      if (fields.title === '') delete fields.title;
      if (has(args, 'deadline')) {
        const raw = toTrimmedString(args.deadline);
        const deadline = !raw || raw.toLowerCase() === 'none' ? null : raw;
        if (deadline && !normalizeDateKey(deadline)) throw new Error('deadline must be YYYY-MM-DD or "none".');
        if (deadline !== (goal.deadline || null)) fields.deadline = deadline;
      }
      if (has(args, 'tag')) {
        const raw = toTrimmedString(args.tag);
        const next = setGoalTag(goal, raw.toLowerCase() === 'none' ? null : resolveGoalTag(state, raw, goal.id));
        if (next !== goal) Object.assign(fields, { tag: next.tag, tagSince: next.tagSince });
      }
      if (has(args, 'weeklyTarget') && cleanWeeklyTarget(args.weeklyTarget) !== (goal.weeklyTarget || null)) fields.weeklyTarget = cleanWeeklyTarget(args.weeklyTarget);
      if (typeof args?.pinned === 'boolean' && args.pinned !== !!goal.pinned) fields.pinned = args.pinned;
      if (!Object.keys(fields).length) throw new Error('Nothing to change.');
      fields.updatedAt = Date.now();
      return {
        op: { collection: 'goals', kind: 'patch', id: goal.id, fields },
        inverse: { collection: 'goals', kind: 'patch', id: goal.id, ...patchBack(goal, fields) },
        label: `Update goal "${goal.title}": ${Object.keys(fields).filter((key) => key !== 'updatedAt' && key !== 'tagSince').join(', ')}`,
      };
    },
  },
  {
    name: 'set_north_star',
    description: "Write or revise the user's North Star: the person they are becoming. Only after they have said it in their own words. Needs the user's approval.",
    parameters: OBJ({
      vision: S('One or two sentences, first person: who they are becoming.'),
      identity: ARR({ type: 'STRING' }, 'Up to 5 short identity statements, e.g. "I train 5 days a week."'),
    }, ['vision']),
    prepare: (args, { state }) => {
      const vision = toTrimmedString(args?.vision);
      if (!vision) throw new Error('vision is required.');
      const identity = (Array.isArray(args?.identity) ? args.identity : []).map(toTrimmedString).filter(Boolean).slice(0, 5);
      const value = { vision, identity, updatedAt: Date.now() };
      return {
        op: { collection: 'user', kind: 'setField', field: 'northStar', value },
        inverse: { collection: 'user', kind: 'setField', field: 'northStar', value: state.user?.northStar ?? null },
        label: `Set North Star: "${vision}"`,
      };
    },
  },
];

// Claude connector only: in the app you tick habits and write in the Daily Log yourself,
// so My Assistant is never offered these.
const JOURNAL_ENTRY_MAX = 4000;
const LOG_MAX_DAYS_BACK = 365;
const pastOrToday = (value) => {
  const date = normalizeDateKey(value);
  if (!date || shiftDateKey(date, 0) !== date) throw new Error('date must be a real date as YYYY-MM-DD.');
  if (date > getLocalDateKey(0)) throw new Error(`${date} hasn't happened yet (today is ${getLocalDateKey(0)}).`);
  // History is scored from the first day with data, so a typo like 2006 must not become that day.
  if (date < getLocalDateKey(-LOG_MAX_DAYS_BACK)) throw new Error(`${date} is more than a year ago.`);
  return date;
};

const CONNECTOR_ONLY_TOOLS = [
  {
    name: 'log_habit',
    description: "Check off a habit for a day, or uncheck it. Counts toward that day's Daily Score exactly like ticking it in the app. Applied immediately (user can undo). Only log what the user says they did; never assume.",
    parameters: OBJ({
      habitId: S('Habit id from get_habits.'),
      date: S('YYYY-MM-DD, today or earlier.'),
      done: B('true to check it off, false to uncheck it.'),
    }, ['habitId', 'date', 'done']),
    prepare: (args, { state }) => {
      const habit = (state.habits || []).find((h) => sameId(h.id, args?.habitId));
      if (!habit) throw new Error(`No habit with id ${args?.habitId}. Call get_habits for current ids.`);
      const date = pastOrToday(args?.date);
      if (typeof args?.done !== 'boolean') throw new Error('done must be true or false.');
      const name = habit.name || habit.text;
      const change = setHabitDay(habit, date, args.done);
      if (!change) throw new Error(`"${name}" is already ${args.done ? 'checked off' : 'unchecked'} for ${date}.`);
      const event = makeActivityEvent(change.amount, 'habit', name);
      const op = {
        kind: 'batch',
        ops: [
          { collection: 'habits', kind: 'setHabitDay', id: habit.id, date, done: args.done },
          { collection: 'xpLog', kind: 'logActivity', event },
        ],
      };
      return {
        op,
        inverse: {
          kind: 'batch',
          ops: [
            { collection: 'habits', kind: 'setHabitDay', id: habit.id, date, done: !args.done },
            { collection: 'xpLog', kind: 'remove', id: event.id },
          ],
        },
        label: `${args.done ? 'Checked off' : 'Unchecked'} habit "${name}" for ${date}`,
        result: { habitId: String(habit.id), date, doneThatDay: args.done, dailyScore: computeDailyScore(applyOpToState(state, op), date).score },
      };
    },
  },
  {
    name: 'add_journal_entry',
    description: "Add text to a day's Daily Log, at the end of its Notes (nothing already there is changed). A note fills the log, so it counts toward that day's Daily Score like writing it in the app. Applied immediately (user can undo). Use the user's own words.",
    parameters: OBJ({
      date: S('YYYY-MM-DD, today or earlier.'),
      text: S('What to add.'),
    }, ['date', 'text']),
    prepare: (args, { state }) => {
      const date = pastOrToday(args?.date);
      const text = toTrimmedString(args?.text).replace(/\r\n?/g, '\n');
      if (!text) throw new Error('text is required.');
      if (text.length > JOURNAL_ENTRY_MAX) throw new Error(`text is too long (max ${JOURNAL_ENTRY_MAX} characters).`);
      const op = { collection: 'logs', kind: 'appendNote', date, text };
      const next = applyOpToState(state, op);
      const preview = text.replace(/\s+/g, ' ');
      return {
        op,
        inverse: { collection: 'logs', kind: 'removeNote', date, text },
        label: `Added to the Daily Log for ${date}: "${preview.length > 60 ? `${preview.slice(0, 57)}…` : preview}"`,
        result: { date, notes: next.logs[date].notes, dailyScore: computeDailyScore(next, date).score },
      };
    },
  },
];

// ─── Registry ─────────────────────────────────────────────────────────────────
const tiered = (tools, tier) => tools.map((tool) => ({ ...tool, tier }));
export const TOOLS = [
  ...tiered(READ_TOOLS, 'read'),
  ...tiered(AUTO_TOOLS, 'auto'),
  ...tiered(CONFIRM_TOOLS, 'confirm'),
];
export const CONNECTOR_TOOLS = [...TOOLS, ...tiered(CONNECTOR_ONLY_TOOLS, 'auto')];
const TOOL_MAP = Object.fromEntries(TOOLS.map((tool) => [tool.name, tool]));
export const getTool = (name) => TOOL_MAP[name] || null;

export const TOOL_DECLARATIONS = TOOLS.map(({ name, description, parameters }) => ({ name, description, ...(parameters ? { parameters } : {}) }));
