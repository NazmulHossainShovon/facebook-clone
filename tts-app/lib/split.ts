// Splits text into pieces of at most `max` characters (used by a card's
// "Split in two" button).
// Prefers to cut at sentence ends (। . ! ? and line breaks), then at commas
// and similar, and only then at spaces. Never cuts inside a word unless a
// single word is longer than `max`.

const len = (s: string) => [...s].length;

// Splits after each match of `re`, keeping the punctuation with its piece.
function splitAfter(text: string, re: RegExp): string[] {
  const out: string[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    const end = (m.index ?? 0) + m[0].length;
    out.push(text.slice(last, end));
    last = end;
  }
  out.push(text.slice(last));
  return out.map((s) => s.trim()).filter(Boolean);
}

const SENTENCE_END = /[।॥.!?…]+["'”’)\]]*\s+|\n+/g;
const CLAUSE_END = /[,;:—–-]\s+|،\s*/g;

// Greedily packs pieces into chunks of at most `max` characters.
function pack(pieces: string[], max: number, joiner = ' '): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const piece of pieces) {
    const candidate = current ? current + joiner + piece : piece;
    if (len(candidate) <= max) {
      current = candidate;
    } else {
      if (current) chunks.push(current);
      current = piece;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

function hardCut(word: string, max: number): string[] {
  const chars = [...word];
  const out: string[] = [];
  for (let i = 0; i < chars.length; i += max) out.push(chars.slice(i, i + max).join(''));
  return out;
}

// Breaks one piece that is too long into smaller pieces, coarsest cut first.
function breakDown(piece: string, max: number): string[] {
  if (len(piece) <= max) return [piece];
  const clauses = splitAfter(piece, CLAUSE_END);
  if (clauses.length > 1) return pack(clauses.flatMap((c) => breakDown(c, max)), max);
  const words = piece.split(/\s+/).filter(Boolean);
  if (words.length > 1) return pack(words.flatMap((w) => (len(w) > max ? hardCut(w, max) : [w])), max);
  return hardCut(piece, max);
}

export function splitScript(script: string, max = 100): string[] {
  const text = script.replace(/\r\n?/g, '\n').trim();
  if (!text) return [];
  const sentences = splitAfter(text, SENTENCE_END).flatMap((s) => breakDown(s, max));
  return pack(sentences, max);
}

// The Reel Maker's split: every paragraph (each line of the pasted script)
// becomes one voice, exactly as she wrote it. Blank lines are skipped.
export function splitParagraphs(script: string): string[] {
  return script
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

export const charCount = len;
