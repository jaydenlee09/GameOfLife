// ─── OAuth 2.1 for Claude custom connectors ───────────────────────────────────
// Claude discovers this server from the 401 on /mcp, registers itself (dynamic
// client registration), sends the user to /oauth/authorize, then trades the code
// for tokens with PKCE. "Logging in" is the app's own Firebase Google sign-in, so a
// token only ever reaches the data of the person who signed in.

import { createRemoteJWKSet, jwtVerify } from 'jose';
import { sign, verify, randomId, pkceMatches } from './tokens';
import { redeemCodeOnce } from './store';

const CODE_TTL = 5 * 60;
const ACCESS_TTL = 60 * 60;
const REFRESH_TTL = 90 * 24 * 60 * 60;
const FIREBASE_WEB_SDK = 'https://www.gstatic.com/firebasejs/12.13.0';

// Firebase ID tokens are checked against Google's published keys directly.
// (firebase-admin/auth can't be used: it require()s the ESM-only jose package,
// which Vercel's Node loader refuses.)
const FIREBASE_JWKS = createRemoteJWKSet(new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'));

/** { uid, email } for a valid Firebase ID token of this project, else throws. */
const verifyFirebaseIdToken = async (idToken) => {
  const projectId = process.env.VITE_FIREBASE_PROJECT_ID;
  if (!projectId) throw new Error('VITE_FIREBASE_PROJECT_ID is not set');
  const { payload } = await jwtVerify(idToken, FIREBASE_JWKS, {
    algorithms: ['RS256'],
    issuer: `https://securetoken.google.com/${projectId}`,
    audience: projectId,
    maxTokenAge: '1h',
  });
  if (typeof payload.sub !== 'string' || !payload.sub || payload.sub.length > 128) throw new Error('Bad subject');
  if (typeof payload.auth_time === 'number' && payload.auth_time * 1000 > Date.now() + 60_000) throw new Error('Bad auth_time');
  return { uid: payload.sub, email: payload.email };
};

// Where a code may be sent. Claude's callbacks, plus localhost for MCP Inspector.
const DEFAULT_REDIRECT_HOSTS = ['claude.ai', 'claude.com', 'localhost', '127.0.0.1'];
const redirectHosts = () => (process.env.CONNECTOR_REDIRECT_HOSTS
  ? process.env.CONNECTOR_REDIRECT_HOSTS.split(',').map((h) => h.trim()).filter(Boolean)
  : DEFAULT_REDIRECT_HOSTS);

const isAllowedRedirect = (uri) => {
  let url;
  try { url = new URL(uri); } catch { return false; }
  const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return false;
  if (url.hash) return false;
  return redirectHosts().some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
};

const allowedEmails = () => (process.env.CONNECTOR_ALLOWED_EMAILS || '')
  .split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);

const trimSlash = (s) => String(s || '').replace(/\/+$/, '');

export const metadata = {
  protectedResource: (origin) => ({
    resource: `${origin}/mcp`,
    authorization_servers: [origin],
    bearer_methods_supported: ['header'],
    resource_name: 'APEX',
  }),
  authorizationServer: (origin) => ({
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    scopes_supported: ['apex'],
  }),
};

// ─── Dynamic client registration (RFC 7591) ───────────────────────────────────
export const register = (body) => {
  const uris = Array.isArray(body?.redirect_uris) ? body.redirect_uris.map(String) : [];
  if (!uris.length || uris.length > 5) return { status: 400, json: { error: 'invalid_redirect_uri', error_description: 'redirect_uris is required' } };
  const bad = uris.find((u) => !isAllowedRedirect(u));
  if (bad) return { status: 400, json: { error: 'invalid_redirect_uri', error_description: `Redirect not allowed: ${bad}` } };
  const name = String(body?.client_name || 'Claude').slice(0, 80);
  const clientId = sign({ typ: 'client', ru: uris, name });
  return {
    status: 201,
    json: {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name,
      redirect_uris: uris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
    },
  };
};

// ─── /oauth/authorize ─────────────────────────────────────────────────────────
const AUTH_PARAMS = ['response_type', 'client_id', 'redirect_uri', 'state', 'code_challenge', 'code_challenge_method', 'scope', 'resource'];

/** Checks the request. Errors before the redirect is trusted are shown on the page, never redirected. */
const checkAuthRequest = (params, origin) => {
  const client = verify(params.client_id, 'client');
  if (!client) return { fatal: 'Unknown client. Remove the connector in Claude and add it again.' };
  if (!params.redirect_uri || !client.ru.includes(params.redirect_uri) || !isAllowedRedirect(params.redirect_uri)) {
    return { fatal: 'This redirect address is not registered for this client.' };
  }
  if (params.response_type !== 'code') return { client, error: 'unsupported_response_type' };
  if (params.code_challenge_method !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(params.code_challenge || '')) {
    return { client, error: 'invalid_request', description: 'PKCE (S256) is required' };
  }
  if (params.resource && trimSlash(params.resource) !== `${origin}/mcp`) {
    return { client, error: 'invalid_target', description: 'Unknown resource' };
  }
  return { client };
};

const redirectWith = (redirectUri, query) => {
  const url = new URL(redirectUri);
  Object.entries(query).forEach(([k, v]) => { if (v != null && v !== '') url.searchParams.set(k, v); });
  return url.toString();
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const firebaseWebConfig = () => ({
  apiKey: process.env.VITE_FIREBASE_API_KEY,
  authDomain: process.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: process.env.VITE_FIREBASE_PROJECT_ID,
  appId: process.env.VITE_FIREBASE_APP_ID,
});

const page = (title, body, script = '') => `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@400;600;700&display=swap" rel="stylesheet">
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
    font-family: Montserrat, system-ui, sans-serif; color: #e8ebf0;
    background: radial-gradient(circle at 30% 0%, #1d2430 0%, #0f1217 60%); }
  .card { width: 100%; max-width: 420px; padding: 28px; border-radius: 20px;
    background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.1);
    backdrop-filter: blur(18px); box-shadow: 0 20px 60px rgba(0,0,0,0.4); }
  h1 { font-size: 1.3rem; margin: 0 0 6px; }
  p, li { color: #aab3c0; font-size: 0.92rem; line-height: 1.5; }
  ul { padding-left: 18px; margin: 12px 0 20px; }
  .who { color: #e8ebf0; font-weight: 600; }
  button { width: 100%; padding: 12px 16px; border-radius: 12px; border: 0; font: inherit; font-weight: 600; cursor: pointer; }
  .primary { background: #3b82f6; color: white; margin-bottom: 10px; }
  .primary:disabled { opacity: 0.6; cursor: wait; }
  .ghost { background: transparent; color: #aab3c0; border: 1px solid rgba(255,255,255,0.12); }
  .err { color: #f87171; min-height: 1.2em; font-size: 0.85rem; }
</style></head><body><main class="card">${body}</main>${script}</body></html>`;

const errorPage = (message) => page('Can’t connect', `<h1>Can’t connect to APEX</h1><p>${esc(message)}</p>`);

export const authorizeGet = (params, origin) => {
  const check = checkAuthRequest(params, origin);
  if (check.fatal) return { status: 400, html: errorPage(check.fatal) };
  if (check.error) {
    return { redirect: redirectWith(params.redirect_uri, { error: check.error, error_description: check.description, state: params.state }) };
  }
  const config = firebaseWebConfig();
  if (!config.apiKey || !config.projectId) return { status: 500, html: errorPage('The server is missing its Firebase web config (VITE_FIREBASE_* env vars).') };

  const hidden = AUTH_PARAMS.map((k) => `<input type="hidden" name="${k}" value="${esc(params[k])}">`).join('');
  const denyUrl = redirectWith(params.redirect_uri, { error: 'access_denied', state: params.state });
  const host = new URL(params.redirect_uri).hostname;
  const body = `
    <h1>Connect ${esc(check.client.name)} to APEX</h1>
    <p>Sign in with the Google account you use for APEX. <span class="who">${esc(host)}</span> will then be able to:</p>
    <ul>
      <li>Read your tasks, calendar, goals, habits, Daily Log, health and scores</li>
      <li>Add tasks, time blocks, notes and goal milestones</li>
      <li>Edit, move or delete them when you approve it in Claude</li>
    </ul>
    <p>Every change shows up in My Assistant → Activity, where you can undo it.</p>
    <form id="f" method="post" action="/oauth/authorize">${hidden}<input type="hidden" name="id_token" id="idt"></form>
    <button class="primary" id="go">Sign in with Google and allow</button>
    <button class="ghost" id="no">Cancel</button>
    <p class="err" id="err"></p>`;
  const script = `<script type="module">
    import { initializeApp } from '${FIREBASE_WEB_SDK}/firebase-app.js';
    import { getAuth, GoogleAuthProvider, signInWithPopup } from '${FIREBASE_WEB_SDK}/firebase-auth.js';
    const auth = getAuth(initializeApp(${JSON.stringify(config).replace(/</g, '\\u003c')}));
    const go = document.getElementById('go');
    document.getElementById('no').onclick = () => { location.href = ${JSON.stringify(denyUrl).replace(/</g, '\\u003c')}; };
    go.onclick = async () => {
      go.disabled = true; document.getElementById('err').textContent = '';
      try {
        const { user } = await signInWithPopup(auth, new GoogleAuthProvider());
        document.getElementById('idt').value = await user.getIdToken(true);
        document.getElementById('f').submit();
      } catch (e) {
        go.disabled = false;
        document.getElementById('err').textContent = e?.code === 'auth/popup-closed-by-user' ? 'Sign-in was closed.' : (e?.message || 'Sign-in failed.');
      }
    };
  </script>`;
  return { status: 200, html: page('Connect to APEX', body, script) };
};

export const authorizePost = async (params, origin) => {
  const check = checkAuthRequest(params, origin);
  if (check.fatal) return { status: 400, html: errorPage(check.fatal) };
  if (check.error) {
    return { redirect: redirectWith(params.redirect_uri, { error: check.error, error_description: check.description, state: params.state }) };
  }
  let decoded;
  try {
    decoded = await verifyFirebaseIdToken(String(params.id_token || ''));
  } catch {
    return { status: 401, html: errorPage('Google sign-in could not be verified. Go back and try again.') };
  }
  const emails = allowedEmails();
  if (emails.length && !emails.includes(String(decoded.email || '').toLowerCase())) {
    return { redirect: redirectWith(params.redirect_uri, { error: 'access_denied', error_description: 'This account is not allowed', state: params.state }) };
  }
  const code = sign({
    typ: 'code',
    jti: randomId(),
    uid: decoded.uid,
    cid: params.client_id,
    ru: params.redirect_uri,
    cc: params.code_challenge,
  }, CODE_TTL);
  return { redirect: redirectWith(params.redirect_uri, { code, state: params.state, iss: origin }) };
};

// ─── /oauth/token ─────────────────────────────────────────────────────────────
const tokenError = (error, description, status = 400) => ({ status, json: { error, ...(description ? { error_description: description } : {}) } });

const issueTokens = (uid, clientId, origin) => ({
  status: 200,
  json: {
    access_token: sign({ typ: 'access', uid, cid: clientId, aud: `${origin}/mcp` }, ACCESS_TTL),
    token_type: 'Bearer',
    expires_in: ACCESS_TTL,
    refresh_token: sign({ typ: 'refresh', jti: randomId(), uid, cid: clientId, aud: `${origin}/mcp` }, REFRESH_TTL),
    scope: 'apex',
  },
});

export const token = async (body, origin) => {
  if (body?.grant_type === 'authorization_code') {
    const code = verify(body.code, 'code');
    if (!code) return tokenError('invalid_grant', 'Code is invalid or expired');
    if (body.client_id && body.client_id !== code.cid) return tokenError('invalid_grant', 'Client mismatch');
    if (body.redirect_uri !== code.ru) return tokenError('invalid_grant', 'redirect_uri mismatch');
    if (!pkceMatches(body.code_verifier, code.cc)) return tokenError('invalid_grant', 'PKCE verification failed');
    if (!(await redeemCodeOnce(code.jti, code.exp * 1000))) return tokenError('invalid_grant', 'Code was already used');
    return issueTokens(code.uid, code.cid, origin);
  }
  if (body?.grant_type === 'refresh_token') {
    const refresh = verify(body.refresh_token, 'refresh');
    if (!refresh || refresh.aud !== `${origin}/mcp`) return tokenError('invalid_grant', 'Refresh token is invalid or expired');
    if (body.client_id && body.client_id !== refresh.cid) return tokenError('invalid_grant', 'Client mismatch');
    return issueTokens(refresh.uid, refresh.cid, origin);
  }
  return tokenError('unsupported_grant_type');
};

/** uid for a valid Bearer access token on this server, else null. */
export const authenticate = (authorization, origin) => {
  const match = /^Bearer\s+(.+)$/i.exec(authorization || '');
  const payload = match && verify(match[1].trim(), 'access');
  return payload && payload.aud === `${origin}/mcp` ? payload.uid : null;
};
