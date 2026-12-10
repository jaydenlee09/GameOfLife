// ─── Vercel entry point for the Claude connector ──────────────────────────────
// vercel.json rewrites the public paths here with ?r=<route>:
//   /mcp                                        → r=mcp
//   /.well-known/oauth-protected-resource(/mcp) → r=prm
//   /.well-known/oauth-authorization-server     → r=asm
//   /oauth/register | /oauth/authorize | /oauth/token → r=register | authorize | token
// Bundled by connector/build.mjs into api/connector.js (do not edit that file).

import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createServer } from './mcp';
import { metadata, register, authorizeGet, authorizePost, token, authenticate } from './oauth';

const originOf = (req) => {
  if (process.env.CONNECTOR_PUBLIC_URL) return process.env.CONNECTOR_PUBLIC_URL.replace(/\/+$/, '');
  // Vercel always sends x-forwarded-proto; a bare local server falls back to the socket.
  const proto = String(req.headers['x-forwarded-proto'] || (req.socket?.encrypted ? 'https' : 'http')).split(',')[0].trim();
  const host = String(req.headers['x-forwarded-host'] || req.headers.host).split(',')[0].trim();
  return `${proto}://${host}`;
};

// Vercel pre-parses JSON and form bodies into req.body; a plain Node server doesn't.
const readBody = async (req) => {
  if (req.body !== undefined) {
    if (typeof req.body === 'string' || Buffer.isBuffer(req.body)) return parseBody(String(req.body), req.headers['content-type']);
    return req.body;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return parseBody(Buffer.concat(chunks).toString('utf8'), req.headers['content-type']);
};
const parseBody = (raw, type = '') => {
  if (!raw) return {};
  if (type.includes('application/x-www-form-urlencoded')) return Object.fromEntries(new URLSearchParams(raw));
  try { return JSON.parse(raw); } catch { return {}; }
};

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id',
  'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id',
};

const sendJson = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS, ...headers });
  res.end(JSON.stringify(body));
};
const sendHtml = (res, status, html) => {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
  });
  res.end(html);
};
const sendResult = (res, result) => {
  if (result.redirect) {
    res.writeHead(303, { Location: result.redirect, 'Cache-Control': 'no-store' });
    return res.end();
  }
  if (result.html) return sendHtml(res, result.status, result.html);
  return sendJson(res, result.status, result.json);
};

const handleMcp = async (req, res, origin) => {
  const uid = authenticate(req.headers.authorization, origin);
  if (!uid) {
    return sendJson(res, 401, { error: 'invalid_token', error_description: 'Sign in to APEX to use this connector' }, {
      'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
    });
  }
  if (req.method !== 'POST') {
    // Stateless server: no standalone SSE stream and no sessions to delete.
    return sendJson(res, 405, { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed' }, id: null }, { Allow: 'POST' });
  }
  const body = await readBody(req);
  const server = createServer(uid);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { transport.close(); server.close(); });
  await server.connect(transport);
  Object.entries(CORS).forEach(([k, v]) => res.setHeader(k, v));
  await transport.handleRequest(req, res, body);
};

const PATH_ROUTES = {
  '/mcp': 'mcp',
  '/.well-known/oauth-protected-resource': 'prm',
  '/.well-known/oauth-protected-resource/mcp': 'prm',
  '/.well-known/oauth-authorization-server': 'asm',
  '/oauth/register': 'register',
  '/oauth/authorize': 'authorize',
  '/oauth/token': 'token',
};

export default async function handler(req, res) {
  const url = new URL(req.url, 'http://local');
  // Vercel may hand over the original path instead of the rewrite target, so fall back to it.
  const route = url.searchParams.get('r') || PATH_ROUTES[url.pathname.replace(/\/+$/, '')] || '';
  const origin = originOf(req);
  try {
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
    switch (route) {
      case 'mcp':
        return await handleMcp(req, res, origin);
      case 'prm':
        return sendJson(res, 200, metadata.protectedResource(origin));
      case 'asm':
        return sendJson(res, 200, metadata.authorizationServer(origin));
      case 'register':
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });
        return sendResult(res, register(await readBody(req)));
      case 'authorize': {
        if (req.method === 'GET') {
          return sendResult(res, authorizeGet(Object.fromEntries(url.searchParams), origin));
        }
        return sendResult(res, await authorizePost(await readBody(req), origin));
      }
      case 'token':
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'method_not_allowed' });
        return sendResult(res, await token(await readBody(req), origin));
      default:
        return sendJson(res, 404, { error: 'not_found' });
    }
  } catch (err) {
    console.error('[connector]', route, err);
    if (!res.headersSent) sendJson(res, 500, { error: 'server_error', error_description: 'Something went wrong on the APEX connector' });
    else res.end();
  }
}
