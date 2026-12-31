/**
 * Finding a stock or a coin by its short name (ticker) or by a part of its full name.
 *
 * Capitals, accents and punctuation do not count, on either side: "mcdonalds" finds
 * McDonald's, "coca cola" finds Coca-Cola and "brkb" finds BRK.B. Pure functions, no I/O.
 */

export interface Named {
  symbol: string;
  name: string;
}

/** What somebody typed, ready to compare. */
export interface Query {
  /** In small letters, words apart by one space. */
  words: string;
  /** The same without the spaces. */
  letters: string;
  /** The same as a short name, or null when a sign was typed that no short name has ("S&P" is not SP). */
  ticker: string | null;
}

/** How well something fits: 0 is its short name exactly, 1 its short name starts so, 2 a word of its name starts so, 3 it is somewhere inside. */
export type Fit = 0 | 1 | 2 | 3;

/** From this many letters on, spaces do not count either: "jpmorgan" finds J P Morgan. With fewer, too much would fit. */
const LOOSE_FROM = 4;

const lettersOnly = (text: string): string => text.replace(/[^\p{L}\p{N}]/gu, "");

function wordsOf(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\p{M}'’‘`]/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Null when there is no letter or digit in it. */
export function readQuery(text: string): Query | null {
  const words = wordsOf(text);
  const letters = lettersOnly(words);
  if (letters === "") return null;
  return { words, letters, ticker: /^[\p{L}\p{N}\s./-]+$/u.test(text.normalize("NFC")) ? letters : null };
}

/** How well one thing fits, or null when it does not. */
export function fitOf(item: Named, query: Query): Fit | null {
  const symbol = lettersOnly(wordsOf(item.symbol));
  if (query.ticker !== null && symbol === query.ticker) return 0;
  if (query.ticker !== null && symbol.startsWith(query.ticker)) return 1;
  const name = wordsOf(item.name);
  if (` ${name}`.includes(` ${query.words}`)) return 2;
  if (query.letters.length >= LOOSE_FROM) {
    // Only from the start of a word: "coca" is not in Minco Capital.
    const words = name.split(" ");
    if (words.some((_, i) => words.slice(i).join("").startsWith(query.letters))) return 2;
  }
  // Several words only fit from the start of a word: "s&p" is not in "Holdings PLC".
  return (!query.words.includes(" ") && name.includes(query.words)) || (query.ticker !== null && symbol.includes(query.ticker)) ? 3 : null;
}

/** Whether exactly this was typed: its short name, or its whole name. */
export function isTyped(item: Named, query: Query): boolean {
  return fitOf(item, query) === 0 || wordsOf(item.name) === query.words;
}

/** Whether its name begins with what was typed, not just one of its later words. */
export function startsName(item: Named, query: Query): boolean {
  return wordsOf(item.name).startsWith(query.words);
}

/** Everything that fits, the best first. Between equals the given order stays, so give the biggest first. */
export function findNamed<T extends Named>(items: readonly T[], query: Query): (T & { fit: Fit })[] {
  return items
    .flatMap((item) => {
      const fit = fitOf(item, query);
      return fit === null ? [] : [{ ...item, fit }];
    })
    .sort((a, b) => a.fit - b.fit);
}

/**
 * The same question as patterns for a data source that searches by regular expression:
 * short names that start so, and short names or names with it somewhere inside. They let
 * through a little more than `fitOf` does, never less, and hold nothing but the letters
 * and digits typed, so no typed sign can change their meaning.
 */
export function patternsFor(query: Query): { ticker: string; anywhere: string } {
  const spelled = [...query.letters];
  return {
    ticker: `^${spelled.join("\\W?")}`,
    anywhere: query.letters.length >= LOOSE_FROM ? spelled.join("\\W*") : query.words.split(" ").map((word) => [...word].join("['’]?")).join("\\W+"),
  };
}
