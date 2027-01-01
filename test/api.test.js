process.env.STARDLE_TOKEN_SECRET = 'test-secret-test-secret-123456';
const test = require('node:test');
const assert = require('node:assert');
const core = require('../api/_lib/stardleCore');
const checkGuess = require('../api/check-guess');
const puzzleInfo = require('../api/puzzle-info');

function call(handler, { method = 'POST', body, ip = '1.1.1.1' } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      status(c) { this.statusCode = c; return this; },
      json(d) { resolve({ status: this.statusCode, body: d, headers: this.headers }); return this; },
      end(d) { resolve({ status: this.statusCode, body: d ? JSON.parse(d) : null, headers: this.headers }); return this; },
    };
    handler({ method, body, headers: { 'x-real-ip': ip }, socket: {} }, res);
  });
}

const today = core.getTodayWordEntry().word;
const decode = (t) => JSON.parse(Buffer.from(t.split('.')[0], 'base64url').toString());

test('dictionary loads fully (not just curated words)', () => {
  assert.ok(core.isValidWord('crane'));
  assert.ok(core.isValidWord('orbit'));
  assert.ok(!core.isValidWord('jamie') && !core.isValidWord('megan'));
  assert.ok(!core.isValidWord('zzzzz'));
});

test('dated CSV mapping selects rows across the full schedule through 31-03-2027', () => {
  assert.strictEqual(core.getWordEntryByDate('2026-11-30').word, 'space');
  assert.strictEqual(core.getWordEntryByDate('2026-12-31').word, 'dusty');
  assert.strictEqual(core.getWordEntryByDate('2027-01-02').word, 'cloud');
  assert.strictEqual(core.getWordEntryByDate('2027-03-31').word, 'flame');

  // Verify every single day from 24-10-2026 through 31-03-2027 has a unique word and valid metadata
  const start = Date.UTC(2026, 9, 24);
  const end = Date.UTC(2027, 2, 31);
  const seen = new Set();
  for (let ts = start; ts <= end; ts += 86400000) {
    const iso = new Date(ts).toISOString().slice(0, 10);
    const entry = core.getWordEntryByDate(iso);
    assert.ok(entry, `Missing entry for ${iso}`);
    assert.ok(!seen.has(entry.word), `Duplicate word ${entry.word} on ${iso}`);
    seen.add(entry.word);
    assert.ok(core.isValidWord(entry.word), `Word ${entry.word} not in dictionary`);
    assert.ok(entry.spotify.startsWith('https://open.spotify.com/'));
    assert.ok(entry.apple.startsWith('https://music.apple.com/'));
    assert.ok(entry.youtube.startsWith('https://music.youtube.com/'));
    assert.ok(entry.articleUrl.startsWith('https://'));
    assert.ok(entry.explanation && entry.explanation.length > 20);
  }
  assert.strictEqual(seen.size, 159);
});

test('puzzle-info issues a token and never reveals the word', async () => {
  const r = await call(puzzleInfo, { method: 'GET', ip: '2.2.2.2' });
  assert.ok(r.body.token);
  assert.ok(!JSON.stringify(r.body).toLowerCase().includes(today));
  assert.strictEqual(r.headers['Access-Control-Allow-Origin'], undefined);
});

test('token never contains the answer, before or after guessing', async () => {
  const info = await call(puzzleInfo, { method: 'GET', ip: '3.3.3.3' });
  const g = await call(checkGuess, { body: { guess: 'crane', token: info.body.token }, ip: '3.3.3.3' });
  assert.strictEqual(g.status, 200);
  for (const t of [info.body.token, g.body.token]) {
    const payload = decode(t);
    assert.ok(!('t' in payload));
    assert.ok(!JSON.stringify(payload).includes(today) || payload.g.includes(today));
  }
});

test('guesses without a valid token are rejected (no unlimited probing)', async () => {
  assert.strictEqual((await call(checkGuess, { body: { guess: 'crane' }, ip: '4.4.4.4' })).status, 401);
  assert.strictEqual((await call(checkGuess, { body: { guess: 'crane', token: 'a.b' }, ip: '4.4.4.4' })).status, 401);
  const info = await call(puzzleInfo, { method: 'GET', ip: '4.4.4.4' });
  const forged = info.body.token.split('.')[0] + '.AAAA';
  assert.strictEqual((await call(checkGuess, { body: { guess: 'crane', token: forged }, ip: '4.4.4.4' })).status, 401);
});

test('six guesses end the game and reveal the solution; a 7th is refused', async () => {
  const ip = '5.5.5.5';
  let token = (await call(puzzleInfo, { method: 'GET', ip })).body.token;
  const words = ['crane', 'slate', 'audit', 'bench', 'pilot', 'motor', 'grain'].filter((w) => w !== today).slice(0, 6);
  let last;
  for (const w of words) {
    last = await call(checkGuess, { body: { guess: w, token }, ip });
    token = last.body.token;
  }
  assert.strictEqual(last.body.solution.word, today);
  const seventh = await call(checkGuess, { body: { guess: 'delta', token }, ip });
  assert.ok(seventh.body.gameOver);
});

test('winning returns the solution', async () => {
  const ip = '6.6.6.6';
  const token = (await call(puzzleInfo, { method: 'GET', ip })).body.token;
  const r = await call(checkGuess, { body: { guess: today, token }, ip });
  assert.ok(r.body.won);
  assert.strictEqual(r.body.solution.word, today);
});

test('daily order is a full permutation, differs per cycle, and is not sequential', () => {
  const n = 38;
  const o0 = core.getCycleOrder(0, n), o1 = core.getCycleOrder(1, n);
  assert.deepStrictEqual([...o0].sort((a, b) => a - b), Array.from({ length: n }, (_, i) => i));
  assert.notDeepStrictEqual(o0, o1);
  assert.notDeepStrictEqual(o0, Array.from({ length: n }, (_, i) => i));
});

test('scoring handles repeated letters', () => {
  assert.deepStrictEqual(core.evaluateGuess('allee', 'apple'),
    ['rightSpot', 'wrongSpot', 'wrongLetter', 'wrongLetter', 'rightSpot']);
});
