const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const { getSecret } = require('./session');

const IST_OFFSET_MS = 330 * 60 * 1000; // UTC+5:30 in ms

// Load curated words list
const wordsPath = path.join(__dirname, '..', '_data', 'words.json');
let curatedWords = [];
try {
  curatedWords = JSON.parse(fs.readFileSync(wordsPath, 'utf8'));
} catch (e) {
  console.error('[Stardle Backend] Error reading words.json:', e);
}

// Load date-to-word mappings from the CSV. Dates use DD-MM-YYYY.
const dateWordsPath = path.join(__dirname, '..', '_data', 'astrophysics_wordle_song_links-4.csv');
const datedWordMap = new Map();

function parseCsvLine(line) {
  const fields = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (char === ',' && !inQuotes) {
      fields.push(field);
      field = '';
    } else {
      field += char;
    }
  }
  fields.push(field);
  return fields;
}

function normalizeDisplayDate(dateString) {
  const match = /^(\d{2})-(\d{2})-(\d{4})$/.exec(String(dateString).trim());
  if (!match) return null;
  return `${match[3]}-${match[2]}-${match[1]}`;
}

try {
  const lines = fs.readFileSync(dateWordsPath, 'utf8').split(/\r?\n/).filter(Boolean);
  if (lines.length > 1) {
    const headers = parseCsvLine(lines[0]).map(header => header.trim());
    const dateIndex = headers.indexOf('Date');
    const wordIndex = headers.indexOf('Word');
    if (dateIndex !== -1 && wordIndex !== -1) {
      for (const line of lines.slice(1)) {
        const fields = parseCsvLine(line);
        const isoDate = normalizeDisplayDate(fields[dateIndex]);
        const word = String(fields[wordIndex] || '').trim().toLowerCase();
        if (isoDate && word) datedWordMap.set(isoDate, word);
      }
    }
  }
} catch (e) {
  console.error('[Stardle Backend] Error reading dated CSV:', e);
}

// Load dictionary of valid 5-letter words from possibleWords.js.
// The file is a browser Worker script that declares `var possibleWords = () => [...]`
// (not exported), so evaluate it in an isolated vm context and read the binding back.
let dictionarySet = new Set();
try {
  const possibleWordsFilePath = path.join(__dirname, '..', '..', 'possibleWords.js');
  const content = fs.readFileSync(possibleWordsFilePath, 'utf8');
  const ctx = { postMessage() {} };
  vm.runInNewContext(content, ctx, { timeout: 2000 });
  if (typeof ctx.possibleWords === 'function') {
    ctx.possibleWords().forEach(w => {
      const n = String(w).toLowerCase().trim();
      if (n.length === 5) dictionarySet.add(n);
    });
  }
} catch (e) {
  console.error('[Stardle Backend] Error loading possibleWords.js dictionary:', e);
}

// Ensure all curated words are also recognized as valid words
curatedWords.forEach(item => {
  if (item.word) dictionarySet.add(item.word.toLowerCase().trim());
});

console.log(`[Stardle Backend] Loaded dictionary with ${dictionarySet.size} valid 5-letter words.`);

function getISTDate() {
  return new Date(Date.now() + IST_OFFSET_MS);
}

function getISTDateString() {
  const istDate = getISTDate();
  return istDate.toISOString().slice(0, 10);
}

function getDaysSinceEpoch(dateString) {
  const epoch = new Date('2024-01-01T00:00:00Z').getTime();
  if (dateString) {
    const date = new Date(`${dateString}T00:00:00Z`).getTime();
    if (Number.isFinite(date)) {
      return Math.max(0, Math.floor((date - epoch) / (24 * 60 * 60 * 1000)));
    }
  }
  const nowIST = Date.now() + IST_OFFSET_MS;
  return Math.floor((nowIST - epoch) / (24 * 60 * 60 * 1000));
}

// Daily word selection.
// Words are served in cycles of N days (N = list length). Within each cycle the order is a
// Fisher-Yates shuffle driven by HMAC(secret, cycle, i), so the word list and this code
// being public do not reveal which word comes on which day.
const orderCache = new Map();

function seededRandom(cycle, i) {
  const h = crypto.createHmac('sha256', getSecret()).update(`order:${cycle}:${i}`).digest();
  return h.readUInt32BE(0) / 0x100000000;
}

function getCycleOrder(cycle, length) {
  const key = `${cycle}:${length}`;
  if (orderCache.has(key)) return orderCache.get(key);
  const order = Array.from({ length }, (_, i) => i);
  for (let i = length - 1; i > 0; i--) {
    const j = Math.floor(seededRandom(cycle, i) * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  if (orderCache.size > 8) orderCache.clear();
  orderCache.set(key, order);
  return order;
}

function getISTDayIndex(length = curatedWords.length) {
  if (!length) return 0;
  const days = Math.max(0, getDaysSinceEpoch());
  const cycle = Math.floor(days / length);
  return getCycleOrder(cycle, length)[days % length];
}

function getWordEntryByDate(dateString) {
  const mappedWord = datedWordMap.get(dateString);
  if (mappedWord) {
    const datedEntry = curatedWords.find(entry =>
      String(entry.word).toLowerCase().trim() === mappedWord
    );
    if (datedEntry) return datedEntry;
  }

  if (!curatedWords.length) return null;
  const fallbackIndex = Math.max(0, getDaysSinceEpoch(dateString)) % curatedWords.length;
  return curatedWords[fallbackIndex];
}

function getTodayWordEntry() {
  return getWordEntryByDate(getISTDateString());
}

function isValidWord(guess) {
  if (!guess || typeof guess !== 'string' || guess.length !== 5) return false;
  const normalized = guess.trim().toLowerCase();
  return dictionarySet.has(normalized);
}

function evaluateGuess(guess, targetWord) {
  const g = guess.toLowerCase().trim();
  const t = targetWord.toLowerCase().trim();
  let foil = t;
  const result = new Array(5);

  // Pass 1: exact matches (greens)
  for (let i = 0; i < 5; i++) {
    if (g[i] === t[i]) {
      result[i] = 'rightSpot';
      foil = foil.slice(0, i) + '#' + foil.slice(i + 1);
    }
  }

  // Pass 2: wrong spot (yellows) vs wrong letter (grays)
  for (let i = 0; i < 5; i++) {
    if (result[i] === 'rightSpot') continue;
    const char = g[i];
    const foundIdx = foil.indexOf(char);
    if (foundIdx !== -1) {
      result[i] = 'wrongSpot';
      foil = foil.slice(0, foundIdx) + '#' + foil.slice(foundIdx + 1);
    } else {
      result[i] = 'wrongLetter';
    }
  }

  return result;
}

function getPuzzleInfo() {
  const entry = getTodayWordEntry();
  if (!entry) {
    return {
      error: 'No puzzle available'
    };
  }

  return {
    puzzleNumber: getDaysSinceEpoch(),
    date: getISTDateString(),
    hint: {
      song: entry.song,
      artist: entry.artist,
      spotify: entry.spotify,
      apple: entry.apple,
      youtube: entry.youtube
    }
  };
}

module.exports = {
  getCycleOrder,
  getDaysSinceEpoch,
  getISTDayIndex,
  getISTDateString,
  getWordEntryByDate,
  getTodayWordEntry,
  isValidWord,
  evaluateGuess,
  getPuzzleInfo
};

