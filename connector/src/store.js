// ─── Firestore access for the Claude connector ────────────────────────────────
// Same docs App.jsx syncs: users/{uid}/data/{key} → { value }. The app listens to
// every key with onSnapshot, so a write here shows up in open tabs right away.

import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { applySliceOp, flattenOp } from '../../src/utils/assistantTools';
import { normalizeGoal } from '../../src/utils/goalUtils';

// State name the shared utils expect → Firestore key. Mirrors functions/src/push.js
// plus the slices only the agent's write tools touch.
export const STATE_KEYS = {
  user: 'gameOfLife_user',
  todos: 'gameOfLife_todos',
  habits: 'gameOfLife_habits',
  logs: 'gameOfLife_logs',
  healthLog: 'gameOfLife_healthLog',
  foodPoints: 'gameOfLife_foodPoints',
  pomodoroSessions: 'gameOfLife_pomodoroSessions',
  goals: 'gameOfLife_goals_v1',
  weeklyReviews: 'gameOfLife_weeklyReviews',
  xpLog: 'gameOfLife_xpLog',
  commitmentArchive: 'gameOfLife_commitmentArchive',
  calendarEvents: 'gameOfLife_calendarEvents',
  noPhoneBlocks: 'gameOfLife_noPhoneBlocks',
  calendarDayEvents: 'gameOfLife_calendarDayEvents',
  quickEvents: 'gameOfLife_quickEvents',
  achievements: 'gameOfLife_achievements',
  shop: 'gameOfLife_shop',
  brainDumpNotes: 'gameOfLife_brainDump',
  assistantMemory: 'gameOfLife_assistantMemory',
  assistantCheckins: 'gameOfLife_assistantCheckins',
  logReviews: 'gameOfLife_logReviews',
};
const ACTIVITY_KEY = 'gameOfLife_assistantActivity';
const ACTIVITY_LIMIT = 100; // same cap as useAssistant
const TIMEZONE_SOURCES = ['gameOfLife_pushSettings', 'gameOfLife_widget'];

let cached = null;
export const firebase = () => {
  if (cached) return cached;
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) throw new Error('FIREBASE_SERVICE_ACCOUNT is not set');
  const app = getApps()[0] || initializeApp({ credential: cert(JSON.parse(raw)) });
  cached = { db: getFirestore(app) };
  return cached;
};

const dataDoc = (db, uid, key) => db.doc(`users/${uid}/data/${key}`);
const readValue = (snap, fallback) => (snap.exists ? snap.data()?.value ?? fallback : fallback);

const isValidTimeZone = (tz) => {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
};

/** Every slice the tools read, plus the user's timezone (from push/widget settings). */
export const loadState = async (uid) => {
  const { db } = firebase();
  const entries = Object.entries(STATE_KEYS);
  const snaps = await db.getAll(
    ...entries.map(([, key]) => dataDoc(db, uid, key)),
    ...TIMEZONE_SOURCES.map((key) => dataDoc(db, uid, key)),
  );
  const state = {};
  entries.forEach(([name], i) => { state[name] = readValue(snaps[i], undefined); });
  state.user = { name: 'you', level: 1, xp: 0, stats: {}, ...state.user };
  state.goals = (state.goals || []).map(normalizeGoal); // same load-time migration as App
  const timezone = snaps.slice(entries.length)
    .map((snap) => readValue(snap, null)?.timezone)
    .find((tz) => typeof tz === 'string' && isValidTimeZone(tz)) || null;
  return { state, timezone };
};

/**
 * Applies one agent op to the freshest copy of every slice it touches and logs it in the
 * app's Activity list (so it can be undone from My Assistant), in one transaction.
 */
export const commitOp = async (uid, op, entry) => {
  const ops = flattenOp(op);
  const names = [...new Set(ops.map((one) => one.collection))];
  names.forEach((name) => { if (!STATE_KEYS[name]) throw new Error(`Unknown collection ${name}`); });
  const { db } = firebase();
  const refs = names.map((name) => dataDoc(db, uid, STATE_KEYS[name]));
  const activityRef = dataDoc(db, uid, ACTIVITY_KEY);
  await db.runTransaction(async (tx) => {
    const snaps = await tx.getAll(...refs, activityRef);
    const slices = Object.fromEntries(names.map((name, i) => [name, readValue(snaps[i], undefined)]));
    ops.forEach((one) => { slices[one.collection] = applySliceOp(slices[one.collection], one); });
    const activity = readValue(snaps[names.length], []);
    names.forEach((name, i) => tx.set(refs[i], { value: slices[name] }));
    tx.set(activityRef, { value: [entry, ...(Array.isArray(activity) ? activity : [])].slice(0, ACTIVITY_LIMIT) });
  });
};

/** One-time use of an OAuth authorization code: fails if it was already redeemed. */
export const redeemCodeOnce = async (jti, expiresAtMs) => {
  const { db } = firebase();
  try {
    await db.doc(`connectorCodes/${jti}`).create({ usedAt: Date.now(), expiresAt: new Date(expiresAtMs) });
    return true;
  } catch (err) {
    if (err?.code === 6 || /already exists/i.test(err?.message || '')) return false;
    throw err;
  }
};
