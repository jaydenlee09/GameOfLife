// ─── MCP server: My Assistant's tools, served to Claude ───────────────────────
// Every tool comes from src/utils/assistantTools.js: the exact ones My Assistant uses,
// plus two only Claude gets (log_habit, add_journal_entry). Every write goes through
// the app's own rules and is logged in My Assistant → Activity with an undo. Tiers map to MCP annotations:
//   read    → readOnlyHint
//   auto    → additive write (applied straight away, undoable)
//   confirm → destructiveHint (edits/moves/deletes: Claude asks the user first)

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { CONNECTOR_TOOLS, describeBlocksOn } from '../../src/utils/assistantTools';
import { buildWidgetSnapshot } from '../../src/utils/widgetSnapshot';
import { syncTagGoals } from '../../src/utils/goalUtils';
import { getLocalDateKey } from '../../src/utils/scoreUtils';
import { loadState, commitOp } from './store';

const INSTRUCTIONS = `APEX is the user's personal life-tracking app (tasks, calendar time blocks, goals, habits, Daily Log journal, health, Daily Score and rank).
Start with get_today for a quick picture of the day, then the get_* tools for detail.
Write tools change the user's real data. Additive ones (create_*, add_*, log_habit, remember) apply immediately; every change can be undone in the app under My Assistant → Activity.
Tools marked destructive (update_*, move_*, delete_*, forget, set_north_star) change or remove existing data: always ask the user and get a yes before calling them.
Time blocks have a status: pending, done, partly or skipped. slipped: true means it didn't happen (skipped, or it ended while still pending).
log_habit and add_journal_entry count toward the Daily Score, so only record what the user says they did or wrote.
Goals move when linked work gets done: tasks carrying the goal's tag, or tasks and blocks given its goalId. When you plan a day, set goalId on blocks that serve a goal.
Ids come from the get_* tools; never guess one. Dates are YYYY-MM-DD in the user's timezone.`;

// Gemini's OpenAPI-subset schema (type: 'STRING', …) → JSON Schema (type: 'string', …).
export const toJsonSchema = (schema) => {
  if (Array.isArray(schema)) return schema.map(toJsonSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'type' && typeof value === 'string') out.type = value.toLowerCase();
    else if (key === 'properties') out.properties = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toJsonSchema(v)]));
    else if (key === 'items') out.items = toJsonSchema(value);
    else out[key] = value;
  }
  return out;
};

const titleOf = (name) => name.split('_').map((w, i) => (i ? w : w[0].toUpperCase() + w.slice(1))).join(' ');

const annotationsFor = (tier, name) => ({
  title: titleOf(name),
  readOnlyHint: tier === 'read',
  destructiveHint: tier === 'confirm',
  idempotentHint: tier === 'read',
  openWorldHint: false,
});

// Extra read tool: the same at-a-glance summary as the Lock Screen widget.
const GET_TODAY = {
  name: 'get_today',
  description: "Today at a glance: Daily Score so far, streak and what's needed to hit today's threshold, rank, all of today's time blocks with their status and linked tasks (slipped: true = it didn't happen), the next calendar items, Top tasks, habits not done yet, the suggested next move, and Close the Day progress. Call this first.",
  inputSchema: { type: 'object', properties: {} },
  annotations: annotationsFor('read', 'get_today'),
};

const stripColors = (value) => {
  if (Array.isArray(value)) return value.map(stripColors);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([k]) => k !== 'color').map(([k, v]) => [k, stripColors(v)]));
};

export const listTools = () => [
  GET_TODAY,
  ...CONNECTOR_TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.parameters ? toJsonSchema(tool.parameters) : { type: 'object', properties: {} },
    annotations: annotationsFor(tool.tier, tool.name),
  })),
];

const text = (value, isError = false) => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
  ...(isError ? { isError: true } : {}),
});

const makeId = (prefix) => `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`;

/**
 * Runs one tool for this user. The shared utils read "today" from the process
 * clock, so TZ is set to the user's timezone first (single user per request; the
 * value is the same for every request of that user).
 */
export const callTool = async (uid, name, args = {}) => {
  const { state, timezone } = await loadState(uid);
  if (timezone) process.env.TZ = timezone;
  state.todos = syncTagGoals(state.todos, state.goals); // what the app does on open

  if (name === 'get_today') {
    const { v: _v, generatedAt: _g, ...snapshot } = buildWidgetSnapshot(state, new Date());
    const todaysBlocks = describeBlocksOn(state, [getLocalDateKey(0)]);
    return text({ ...stripColors({ ...snapshot, todaysBlocks }), timezone: timezone || 'unknown (server time)' });
  }

  const tool = CONNECTOR_TOOLS.find((t) => t.name === name);
  if (!tool) return text(`Unknown tool: ${name}`, true);
  try {
    if (tool.tier === 'read') return text(tool.run(args, { state }));
    const prepared = tool.prepare(args, { state });
    const entry = {
      id: makeId('act'),
      at: Date.now(),
      tool: tool.name,
      label: `${prepared.label} (via Claude)`,
      inverse: prepared.inverse,
      undone: false,
      source: 'claude',
    };
    await commitOp(uid, prepared.op, entry);
    return text({ ok: true, done: prepared.label, ...(prepared.result || {}), undo: 'The user can undo this in APEX under My Assistant → Activity.' });
  } catch (err) {
    return text(err?.message || String(err), true);
  }
};

export const createServer = (uid) => {
  const server = new Server(
    { name: 'apex', title: 'APEX', version: '1.0.0' },
    { capabilities: { tools: {} }, instructions: INSTRUCTIONS },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listTools() }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => callTool(uid, req.params.name, req.params.arguments || {}));
  return server;
};
