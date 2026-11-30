const { getTodayWordEntry, isValidWord, evaluateGuess, getISTDateString } = require('./_lib/stardleCore');
const { signToken, verifyToken, getClientIP, createLimiter } = require('./_lib/session');

const MAX_GUESSES_PER_DAY = 6;
const MAX_BODY_BYTES = 4096;

// Best-effort per-instance limits (see session.js): burst limit + daily per-IP ceiling.
const burstLimited = createLimiter(60 * 1000, 30);
const dailyLimited = createLimiter(24 * 60 * 60 * 1000, 60);

function buildSolution(entry) {
  return {
    word: entry.word,
    explanation: entry.explanation,
    articleUrl: entry.articleUrl,
    song: entry.song,
    artist: entry.artist,
    spotify: entry.spotify,
    apple: entry.apple,
    youtube: entry.youtube
  };
}

// ---------------------------------------------------------------
// Main Handler
// ---------------------------------------------------------------
module.exports = async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  // Same-origin only: no CORS headers are sent, so other sites cannot call this API from a browser.

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ valid: false, message: 'Method Not Allowed' });
  }

  // Rate limiting check
  const clientIP = getClientIP(req);
  if (burstLimited(clientIP) || dailyLimited(clientIP)) {
    return res.status(429).json({ valid: false, message: 'Too many requests. Please slow down.' });
  }

  try {
    // Parse JSON body
    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch(e) {}
    } else if (!body && typeof req.on === 'function') {
      body = await new Promise((resolve) => {
        let data = '';
        req.on('data', chunk => {
          if (data.length < MAX_BODY_BYTES) data += chunk;
        });
        req.on('end', () => {
          try { resolve(JSON.parse(data)); } catch(e) { resolve({}); }
        });
        req.on('error', () => resolve({}));
      });
    }
    body = body || {};

    const rawGuess = body.guess;
    if (!rawGuess || typeof rawGuess !== 'string') {
      return res.status(400).json({ valid: false, message: 'Missing guess' });
    }

    const guess = rawGuess.trim().toLowerCase();
    if (guess.length !== 5) {
      return res.status(400).json({ valid: false, message: 'Word must be 5 letters' });
    }

    // Check against dictionary of valid 5-letter words
    if (!isValidWord(guess)) {
      return res.status(200).json({ valid: false, message: 'Not in word list' });
    }

    const todayEntry = getTodayWordEntry();
    if (!todayEntry) {
      return res.status(500).json({ valid: false, message: 'Daily puzzle not found' });
    }

    const todayDate = getISTDateString();
    const targetWord = todayEntry.word.toLowerCase();

    // A valid session token for today is mandatory (issued by /api/puzzle-info).
    // It is signed, so guess history/count cannot be spoofed. It does NOT contain the answer.
    const tokenData = verifyToken(body.token);
    if (!tokenData || tokenData.d !== todayDate || !Array.isArray(tokenData.g)) {
      return res.status(401).json({ valid: false, sessionExpired: true, message: 'Session expired. Please retry.' });
    }

    // Already finished today -> game over
    if (tokenData.c >= MAX_GUESSES_PER_DAY || tokenData.w) {
      return res.status(200).json({
        valid: false,
        message: 'You have already completed today\'s puzzle.',
        gameOver: true,
        solution: buildSolution(todayEntry)
      });
    }

    if (tokenData.g.includes(guess)) {
      return res.status(200).json({ valid: false, message: 'Already guessed' });
    }

    const previousGuesses = tokenData.g;

    const evalResult = evaluateGuess(guess, targetWord);
    const won = (guess === targetWord);

    const newGuesses = [...previousGuesses, guess];
    const newCount = newGuesses.length;
    const isGameOver = won || (newCount >= MAX_GUESSES_PER_DAY);

    // Issue new cryptographically signed token for the client
    const newToken = signToken({
      d: todayDate,
      c: newCount,
      g: newGuesses,
      w: won
    });

    const response = {
      valid: true,
      won,
      eval: evalResult,
      activeRow: previousGuesses.length, // Server-verified 0-indexed row
      token: newToken
    };

    // Solution is strictly released ONLY when the player wins or legitimately exhausts all 6 attempts
    if (isGameOver) {
      response.solution = buildSolution(todayEntry);
    }

    return res.status(200).json(response);
  } catch (err) {
    console.error('[API /check-guess error]:', err);
    return res.status(500).json({ valid: false, message: 'Internal server error' });
  }
};
