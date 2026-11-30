const { getPuzzleInfo } = require('./_lib/stardleCore');
const { newSessionToken, getClientIP, createLimiter } = require('./_lib/session');

// Best-effort cap on fresh sessions per IP per day (a fresh session = a fresh set of guesses).
const sessionLimited = createLimiter(24 * 60 * 60 * 1000, 10);

module.exports = (req, res) => {
  // Cache headers
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  // Same-origin only: no CORS headers are sent.

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }

  // Ensure HTTP 200 is set on standard Node http.ServerResponse as well as Express/Vercel res
  res.statusCode = 200;

  try {
    const info = getPuzzleInfo();
    // Hand out a signed session token unless this IP exhausted its daily allowance.
    if (!info.error && !sessionLimited(getClientIP(req))) {
      info.token = newSessionToken(info.date);
    }
    if (typeof res.status === 'function' && typeof res.json === 'function') {
      return res.status(200).json(info);
    }
    return res.end(JSON.stringify(info));
  } catch (err) {
    console.error('[API /puzzle-info error]:', err);
    res.statusCode = 500;
    if (typeof res.status === 'function' && typeof res.json === 'function') {
      return res.status(500).json({ error: 'Failed to retrieve puzzle information' });
    }
    return res.end(JSON.stringify({ error: 'Failed to retrieve puzzle information' }));
  }
};

