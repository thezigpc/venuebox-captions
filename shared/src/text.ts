// Turning what the speech model heard into what the TVs show. Pure functions, no I/O:
// bingo calls written the way a board shows them ("B-12"), the venue's own words in their
// own spelling, and swearing masked under the family content setting.

export interface CaptionStyle {
  /** Write bingo calls as "B-12" and fix a column letter the model misheard. */
  bingo: boolean;
  /** The venue's content level is "family": mask swear words. */
  family: boolean;
  /** Words to keep in this spelling (names, "blackout"), from the vocabulary hint. */
  words: string[];
}

const ONES: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70 };

/** Bingo columns: B 1-15, I 16-30, N 31-45, G 46-60, O 61-75. */
export function bingoColumn(n: number): "B" | "I" | "N" | "G" | "O" | null {
  if (!Number.isInteger(n) || n < 1 || n > 75) return null;
  return (["B", "I", "N", "G", "O"] as const)[Math.floor((n - 1) / 15)];
}

// Letters (and words) a model writes for a spoken column letter. "Be"/"bee", "eye",
// "gee", "oh", "end"/"and"/"an" (N); and letters that sound like "B" or "G" in a noisy room
// (D, E, P, T, V, Z, C, J). Longer words first, so "eye" isn't read as "e".
const LETTER = "(?:bee|be|eye|aye|gee|jee|oh|end|and|an|en|[BINGODEPTVZCJ])";
const NUMBER_WORD = `(?:${Object.keys(TENS).join("|")})(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?|${Object.keys(ONES).join("|")}`;
const CALL_RE = new RegExp(`\\b(under the |on the )?(${LETTER})(?:[\\s,.:-]{0,3})(\\d{1,2}|${NUMBER_WORD})\\b`, "gi");

function wordsToNumber(s: string): number {
  if (/^\d+$/.test(s)) return Number(s);
  const parts = s.toLowerCase().split(/[- ]/);
  let n = 0;
  for (const p of parts) n += TENS[p] ?? ONES[p] ?? NaN;
  return n;
}

/**
 * "Under the B, twelve" → "Under the B-12"; "O seventy one" → "O-71"; "D12" → "B-12" (the
 * number decides the column). Only when a letter comes right before the number, so "table
 * six" and "two dollars" stay as they are. A single "I"/"O" before a number outside the
 * game's range (e.g. "I 100") is left alone.
 */
export function formatBingoCalls(text: string): string {
  return text.replace(CALL_RE, (whole, lead: string | undefined, letter: string, num: string) => {
    const n = wordsToNumber(num);
    const col = bingoColumn(n);
    if (!col) return whole;
    const l = letter.toLowerCase();
    const strict = l.length === 1 && "bingo".includes(l);
    // A sound-alike ("D", "T") or an everyday word ("be", "and": "we'll be 5 minutes") only
    // counts after "under the"/"on the", or written onto the number ("D12"). "Oh" also
    // counts when the number is an O number ("Oh, 63"), but not in "Oh, twenty people".
    const ohFits = l === "oh" && col === "O";
    if (!strict && !ohFits && !["eye", "aye", "gee", "jee"].includes(l) && !lead && !/^[A-Za-z]\d/.test(whole)) return whole;
    return `${lead ?? ""}${col}-${n}`;
  });
}

/**
 * Whisper sometimes gets stuck repeating itself ("N-34, N-34, N-34, N-34, ..."). A phrase of
 * up to 6 words said more than twice in a row is cut back to two (callers do say a call twice).
 */
export function collapseRepeats(text: string): string {
  const words = text.split(/\s+/).filter(Boolean);
  const key = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}-]/gu, "");
  for (let size = 1; size <= 6; size++) {
    for (let i = 0; i + size * 3 <= words.length; i++) {
      const phrase = words.slice(i, i + size).map(key).join(" ");
      if (!phrase) continue;
      let reps = 1;
      while (i + (reps + 1) * size <= words.length && words.slice(i + reps * size, i + (reps + 1) * size).map(key).join(" ") === phrase) reps++;
      if (reps > 2) {
        const kept = words.slice(i, i + size * 2);
        kept[kept.length - 1] = kept[kept.length - 1].replace(/[,;]$/, ".");
        words.splice(i, size * reps, ...kept);
      }
    }
  }
  return words.join(" ");
}

// Masked under "family". Whole words only, any case; plurals and -ing/-ed forms too.
const SWEARS = [
  "fuck", "fucking", "fucker", "motherfucker", "shit", "shitty", "bullshit", "bitch", "bastard", "asshole",
  "dick", "cock", "cunt", "pussy", "slut", "whore", "damn", "goddamn", "piss", "pissed", "crap", "wank", "twat",
  "bollocks", "prick",
];
const SWEAR_RE = new RegExp(`\\b(${SWEARS.join("|")})(s|es|ed|ing|in')?\\b`, "gi");

/** "shit" → "s***". Keeps the first letter so the sentence still reads. */
export function maskSwears(text: string): string {
  return text.replace(SWEAR_RE, (w) => w[0] + "*".repeat(w.length - 1));
}

/** The vocabulary hint, split into words to keep: "Sarah, Kava Kai; blackout" → 3 entries. */
export function hintWords(hint: string): string[] {
  return hint
    .split(/[,;\n]+/)
    .map((w) => w.trim().replace(/\s+/g, " "))
    .filter((w) => w.length >= 2 && w.length <= 40)
    .slice(0, 50);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Spell the venue's words their way: "kava kai" → "Kava Kai" when the hint says so. */
export function applyWords(text: string, words: string[]): string {
  let out = text;
  for (const w of words) {
    if (/^[A-Z]-\d+$/i.test(w)) continue; // calls are handled by formatBingoCalls
    const re = new RegExp(`(?<![\\w'])${escapeRe(w).replace(/\\? /g, "[\\s-]+")}(?![\\w'])`, "gi");
    out = out.replace(re, w);
  }
  return out;
}

/** Everything, in order. */
export function styleCaption(raw: string, style: CaptionStyle): string {
  let t = raw.replace(/\s+/g, " ").trim();
  // Whisper sometimes hallucinates on near-silence: drop the well-known filler lines.
  if (/^(\[.*\]|\(.*\)|thank you\.?|thanks for watching!?|you)$/i.test(t)) return "";
  t = collapseRepeats(t);
  if (style.bingo) t = formatBingoCalls(t);
  if (style.words.length) t = applyWords(t, style.words);
  if (style.family) t = maskSwears(t);
  return t;
}

/** The prompt the model gets, from the vocabulary hint (and bingo's calls when bingo is on). */
export function modelPrompt(hint: string, bingo: boolean): string {
  const words = hintWords(hint);
  const parts: string[] = [];
  if (bingo) parts.push("Bingo night. Calls like B-12, I-19, N-34, G-55, O-71. Blackout.");
  if (words.length) parts.push(words.join(", ") + ".");
  return parts.join(" ").slice(0, 400);
}

/**
 * The last lines that fit: captions roll like TV subtitles. Breaks at spaces; a word longer
 * than a line is cut.
 */
export function lastLines(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w0 of words) {
    const w = w0.length > maxChars ? w0.slice(0, maxChars) : w0;
    if (!cur) cur = w;
    else if (cur.length + 1 + w.length <= maxChars) cur += " " + w;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines.slice(-maxLines);
}
