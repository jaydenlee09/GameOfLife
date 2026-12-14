# APEX connector for Claude

Lets Claude (claude.ai, the Desktop app, and Claude Duet if it picks up your Claude.ai connectors) read and
change your APEX data. It's a remote MCP server running as a Vercel function next to the site.

- **Tools:** 32. The same ones My Assistant uses (`src/utils/assistantTools.js`), plus `get_today`, `log_habit` and
  `add_journal_entry`, which only Claude gets. Reads are free. Adds (tasks, blocks, notes, milestones, goals, memories,
  habit ticks, journal text) apply straight away. Edits, moves and deletes are marked destructive, so Claude asks you first.
- **Score:** Claude has no way to grant XP directly. A habit it ticks or a journal entry it adds counts toward the Daily
  Score exactly as if you had done it in the app.
- **Blocks:** `get_today` and `get_calendar` give each time block a `status` (pending / done / partly / skipped), `slipped`
  when it ended without being done, and its `linkedTasks`.
- **Undo:** every change Claude makes is logged in **My Assistant → Activity** ("… (via Claude)") with an Undo.
- **Sign-in:** OAuth. Claude sends you to `/oauth/authorize`, you sign in with the same Google account as APEX,
  and the token only reaches that account's data.

## Files

| Path | What |
|---|---|
| `connector/src/handler.js` | Vercel entry point, routes |
| `connector/src/oauth.js` | Discovery metadata, client registration, sign-in page, tokens |
| `connector/src/mcp.js` | MCP server: tool list + calls |
| `connector/src/store.js` | Firestore reads/writes (`users/{uid}/data/{key}`) |
| `connector/src/tokens.js` | Signed tokens (HS256) and PKCE |
| `api/connector.js` | **Generated** bundle that Vercel runs. Rebuild with `npm run build:connector` after changing `connector/src` or the shared `src/utils`, and commit it. |
| `vercel.json` | Rewrites `/mcp`, `/oauth/*`, `/.well-known/*` to the function |

## One-time setup

1. **Vercel → Project → Settings → Environment Variables** (Production), then redeploy:
   - `FIREBASE_SERVICE_ACCOUNT`: the same service-account JSON as the GitHub secret of that name (paste all of it).
   - `CONNECTOR_SECRET`: a long random string, e.g. the output of `openssl rand -base64 48`. Changing it later signs
     Claude out everywhere (you'd reconnect).
   - Optional `CONNECTOR_ALLOWED_EMAILS`: comma-separated Google emails allowed to connect. Without it, any APEX
     account can connect, but only ever to its own data.
   - The `VITE_FIREBASE_*` variables the site already uses must also be available to Functions (they are by default).
2. **Claude.ai → Settings → Connectors → Add custom connector**: name `APEX`, URL `https://<your-site>/mcp`.
   Click **Connect**, sign in with Google, allow.
3. **Claude Duet:** Duet carries over the connected apps from your Claude account. If APEX doesn't show up there,
   Duet doesn't support custom connectors yet; it still works in Claude.ai and the Desktop app.

## Checking it works

- `https://<your-site>/.well-known/oauth-protected-resource/mcp` should return JSON.
- `https://<your-site>/mcp` with no token should return 401.
- In Claude: "What does my day look like in APEX?" (calls `get_today`), then "Add a task to email my coach" and
  check it shows up in Tasks and in My Assistant → Activity.

Errors are in Vercel → Project → Logs (prefixed `[connector]`).
