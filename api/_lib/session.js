const crypto = require('crypto');

// ---------------------------------------------------------------
// Secret handling
// - Production should set STARDLE_TOKEN_SECRET.
// - Without it, production uses the built-in public fallback secret.
// - Local dev without the variable gets a random per-process secret
//   (tokens and the daily word order reset on every restart).
// ---------------------------------------------------------------
let cachedSecret = null;

function isProduction() {
  return process.env.NODE_ENV === 'production' || process.env.VERCEL_ENV === 'production';
}

function getSecret() {
  if (cachedSecret) return cachedSecret;
  const fromEnv = process.env.STARDLE_TOKEN_SECRET;
  if (fromEnv && fromEnv.length >= 16) {
    cachedSecret = fromEnv;
  } else if (isProduction()) {
    cachedSecret = 'stardle-dhruva-astronomy-2026-secure-secret-salt';
    console.warn('[Stardle] STARDLE_TOKEN_SECRET not set; using the built-in fallback secret.');
  } else {
    cachedSecret = crypto.randomBytes(32).toString('hex');
    console.warn('[Stardle] STARDLE_TOKEN_SECRET not set; using a random per-process dev secret.');
  }
  return cachedSecret;
}

function sign(b64) {
  return crypto.createHmac('sha256', getSecret()).update(b64).digest('base64url');
}

// NOTE: tokens are signed, NOT encrypted — the client can read the payload.
// Never put the answer (or anything derived from it) in here.
function signToken(data) {
  const b64 = Buffer.from(JSON.stringify(data)).toString('base64url');
  return `${b64}.${sign(b64)}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string' || token.length > 2048) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [b64, signature] = parts;
  const sigBuf = Buffer.from(signature);
  const expBuf = Buffer.from(sign(b64));
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) return null;
  try {
    const data = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
    return data && typeof data === 'object' ? data : null;
  } catch (_) {
    return null;
  }
}

function newSessionToken(dateString) {
  return signToken({ d: dateString, c: 0, g: [], w: false });
}

// ---------------------------------------------------------------
// Best-effort in-memory limiter. State is per serverless instance,
// so this slows abuse but is not a hard guarantee; for hard limits
// back it with a shared store (e.g. Vercel KV / Upstash Redis).
// ---------------------------------------------------------------
function getClientIP(req) {
  const h = req.headers || {};
  // Set by Vercel's edge and not client-controllable (unlike raw x-forwarded-for).
  const trusted = h['x-vercel-forwarded-for'] || h['x-real-ip'];
  if (trusted) return String(trusted).split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

function createLimiter(windowMs, max, maxKeys = 10000) {
  const hits = new Map();
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [k, e] of hits) if (now - e.start > windowMs) hits.delete(k);
  }, Math.min(windowMs, 5 * 60 * 1000));
  if (typeof timer.unref === 'function') timer.unref();

  return function limited(key) {
    const now = Date.now();
    let e = hits.get(key);
    if (!e || now - e.start > windowMs) {
      if (!e && hits.size >= maxKeys) return true; // fail closed under key flooding
      e = { count: 0, start: now };
      hits.set(key, e);
    }
    e.count++;
    return e.count > max;
  };
}

module.exports = { getSecret, signToken, verifyToken, newSessionToken, getClientIP, createLimiter };
