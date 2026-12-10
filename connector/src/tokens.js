// ─── Signed tokens (HS256 JWT) ────────────────────────────────────────────────
// The connector keeps no token store: client ids, auth codes, access and refresh
// tokens are all signed with CONNECTOR_SECRET. Rotating that secret revokes every
// connection at once. Codes are additionally single-use (see store.redeemCodeOnce).

import { createHmac, createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const fromB64url = (str) => Buffer.from(str, 'base64url');

const secret = () => {
  const value = process.env.CONNECTOR_SECRET;
  if (!value || value.length < 32) throw new Error('CONNECTOR_SECRET must be set (32+ characters)');
  return value;
};

const HEADER = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));

export const sign = (payload, ttlSeconds) => {
  const now = Math.floor(Date.now() / 1000);
  const body = b64url(JSON.stringify({ ...payload, iat: now, ...(ttlSeconds ? { exp: now + ttlSeconds } : {}) }));
  const sig = b64url(createHmac('sha256', secret()).update(`${HEADER}.${body}`).digest());
  return `${HEADER}.${body}.${sig}`;
};

/** Returns the payload, or null if the token is malformed, forged, expired or of another type. */
export const verify = (token, typ) => {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== HEADER) return null;
  const expected = createHmac('sha256', secret()).update(`${parts[0]}.${parts[1]}`).digest();
  const given = fromB64url(parts[2]);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let payload;
  try { payload = JSON.parse(fromB64url(parts[1]).toString('utf8')); } catch { return null; }
  if (payload.typ !== typ) return null;
  if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) return null;
  return payload;
};

export const randomId = () => b64url(randomBytes(16));

/** PKCE S256: BASE64URL(SHA256(verifier)) === challenge. */
export const pkceMatches = (verifier, challenge) => {
  if (typeof verifier !== 'string' || typeof challenge !== 'string') return false;
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const computed = Buffer.from(b64url(createHash('sha256').update(verifier).digest()));
  const given = Buffer.from(challenge);
  return computed.length === given.length && timingSafeEqual(computed, given);
};
