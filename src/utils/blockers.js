// ─── Daily Log: "What got in the way?" ────────────────────────────────────────
// The rest of the night routine records what happened. This asks why: tap the
// causes, next to the things that actually slipped today. The same causes coming
// back is the useful part, so they're a fixed list that can be counted, and each
// comes with an if-then plan for tomorrow. Pure, so it can be checked in plain node.
//
// Saved on the entry as `blockers` = { ids: [], note }. 'none' means "nothing did"
// and never sits next to a cause. It replaced the rotating nightly question
// (`prompt`), which older entries still carry.

import { shiftDateKey } from './scoreUtils';
import { expandEventsForDates, getBlockOutcome } from './calendarUtils';

export const NO_BLOCKER = 'none';

// `cue` / `action` fill "When {cue}, I will {action}".
export const BLOCKERS = [
  { id: 'phone', label: 'Phone', cue: 'I reach for my phone without deciding to', action: 'put it in another room' },
  { id: 'time', label: 'Lost track of time', cue: 'I start something', action: 'set an alarm for when it has to end' },
  { id: 'tired', label: 'Too tired', cue: 'I feel too tired to start', action: 'do a 5-minute version' },
  { id: 'toomuch', label: 'Planned too much', cue: 'I plan my day', action: 'cut it down to the three things that matter' },
  { id: 'school', label: 'Schoolwork ran over', cue: 'I sit down to do schoolwork', action: 'start with the hardest part' },
  { id: 'plans', label: 'Plans changed', cue: 'my plans change', action: 'move the block to a new time right away' },
  { id: 'mood', label: 'Didn’t feel like it', cue: 'I don’t feel like starting', action: 'do it for 2 minutes, then decide' },
  { id: 'stress', label: 'Stress', cue: 'I feel the pressure build', action: 'take ten slow breaths before I carry on' },
  { id: 'unprepared', label: 'Wasn’t prepared', cue: 'I finish dinner', action: 'set out what I need for the next day' },
  { id: 'forgot', label: 'Forgot', cue: 'I finish my morning journal', action: 'set a reminder for the thing I forget' },
];

const byId = (id) => BLOCKERS.find((b) => b.id === id);
const causeIds = (entry) => (entry?.blockers?.ids || []).filter(byId);

export const hasBlockers = (entry) => !!entry?.blockers?.ids?.length || !!entry?.blockers?.note?.trim();

/** Tapping a cause adds or removes it; "Nothing" and the causes clear each other. */
export const toggleBlocker = (blockers, id) => {
  const ids = blockers?.ids || [];
  const next = ids.includes(id) ? ids.filter((x) => x !== id)
    : id === NO_BLOCKER ? [NO_BLOCKER]
      : [...ids.filter((x) => x !== NO_BLOCKER), id];
  return { ...blockers, ids: next };
};

/** One line for the assistant, reviews and past entries: "Phone, Too tired (scrolled until 11)", or null. */
export const describeBlockers = (entry) => {
  if (!hasBlockers(entry)) return null;
  const note = entry.blockers.note?.trim();
  const labels = entry.blockers.ids?.includes(NO_BLOCKER) ? 'Nothing got in the way' : causeIds(entry).map((id) => byId(id).label).join(', ');
  if (!labels) return note;
  return note ? `${labels} (${note})` : labels;
};

const MAX_SLIPS = 4;

/**
 * What didn't fully happen today, from answers already given: the morning's win and
 * if-then plan, the commitment due today, last night's "improve" item, and skipped
 * time blocks. The same words never show twice.
 */
export const getSlips = ({ entry, commitment, calendarEvents, todayKey }) => {
  const missed = (answer) => answer === 'no' || answer === 'partly';
  const { win, result } = entry?.morning || {};
  const loop = entry?.loopCheck;
  const all = [
    missed(result) && win,
    commitment?.status === 'missed' && commitment.text,
    missed(loop?.result) && loop.text,
    missed(entry?.morning?.planHeld) && 'Your if-then plan',
    ...expandEventsForDates(calendarEvents || [], [todayKey])
      .filter((ev) => getBlockOutcome(ev)?.status === 'skipped')
      .map((ev) => ev.title),
  ].map((t) => (typeof t === 'string' ? t.trim() : '')).filter(Boolean);
  const seen = new Set();
  return all.filter((t) => {
    const key = t.toLowerCase();
    return !seen.has(key) && seen.add(key);
  }).slice(0, MAX_SLIPS);
};

export const BLOCKER_WINDOW_DAYS = 14;

/** Nights in the last two weeks (tonight included) that were answered, and how often each cause came up. */
export const countBlockers = (logs, entry, todayKey) => {
  const nights = Array.from({ length: BLOCKER_WINDOW_DAYS }, (_, i) => (i === 0 ? entry : logs?.[shiftDateKey(todayKey, -i)]))
    .filter((e) => e?.blockers?.ids?.length);
  const counts = {};
  nights.forEach((e) => causeIds(e).forEach((id) => { counts[id] = (counts[id] || 0) + 1; }));
  return { nights: nights.length, counts };
};

/** Tonight's cause that keeps coming back the most (first tapped wins a tie), with its plan for tomorrow. */
export const getTopBlocker = (logs, entry, todayKey) => {
  const { nights, counts } = countBlockers(logs, entry, todayKey);
  const id = causeIds(entry).reduce((best, x) => (!best || counts[x] > counts[best] ? x : best), null);
  if (!id) return null;
  const { label, cue, action } = byId(id);
  return { id, label, count: counts[id], nights, cue, action };
};
