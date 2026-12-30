/**
 * Who a company is connected to: who buys from it and sells to it, whom it depends on,
 * whom it competes with, and which scarce thing it needs that others need too.
 *
 * An AI looks these up on request, together with a review. Only a connection whose
 * page code found among the ones its searches returned is kept; the others are
 * counted and dropped. Background only: no score, label or plan reads this.
 */

import type { AiName } from "../data/ai.ts";
import type { CompanyFacts } from "../data/types.ts";
import { type AnalystOptions, type ClaimedPoint, normalizeUrl, type SourcedPoint, sourceChecker } from "./deep-analysis.ts";
import { FACT_RULES } from "./fact-rules.ts";

export const CONNECTION_KINDS = ["customers", "suppliers", "depends_on", "competitors", "scarce"] as const;
export type ConnectionKind = (typeof CONNECTION_KINDS)[number];

/** More than four of a kind is a list, not an explanation. */
const MAX_PER_KIND = 4;

export interface Connection extends SourcedPoint {
  /** A company; for "scarce", the thing that is short. */
  name: string;
  /** The US ticker the AI gave; null when it has none. Not proven: see followedAs. */
  ticker: string | null;
}

export interface ConnectionMap {
  /** Who looked it up; absent on older maps, which are Claude's. */
  ai?: AiName;
  /** How it all fits together, in one plain sentence. */
  inShort: string;
  links: Record<ConnectionKind, Connection[]>;
  /** Connections dropped because their page was never seen. */
  leftOut: number;
  searchQueries: string[];
  pagesFound: number;
  model: string;
  foundAt: number;
}

export interface SavedConnections {
  symbol: string;
  map: ConnectionMap;
}

const PROMPT = `You map how one company is connected to others, for a private research tool that follows long-term trends in US-listed stocks. The reader is not a trader, English is not their first language, and they want to understand who gains or suffers when something changes at this company or around it.

${FACT_RULES}
- Here a point must rest on a page you found. "data" is not a valid source for a connection: the JSON holds none.

Find, with the company's annual report (10-K, 20-F) and recent news as the best sources:
- customers: who buys from it. Named companies; a group ("large cloud companies") only when no names are published.
- suppliers: who sells it something it could not easily buy elsewhere.
- depends_on: one customer, partner, supplier or product so important that losing it would badly hurt the company. Say how much of its sales it is when a source tells. Often empty, and never a repeat of an ordinary customer.
- competitors: who fights for the same buyers with a similar product.
- scarce: something in short supply that the company needs and others need too, such as electricity, advanced chip factories, a raw material or a rare skill. In text, name who else needs it.

At most four of each, the most important first. Write each text as one short sentence in everyday words that says what flows between the two and why it matters, with no trading terms. An empty list is a correct answer when no page says; never fill one from memory.

in_short: one sentence of at most 25 words that connects the most important ones as a chain, in the style of "It makes memory for Nvidia's chips, so it earns more when data centres grow". Use only connections you listed.

You are not giving investment advice, and you do not predict prices.`;

const LINKS = (description: string) => ({
  type: "array",
  description,
  items: {
    type: "object",
    properties: {
      name: { type: "string", description: "The company's usual short name, or the scarce thing." },
      ticker: { type: "string", description: "Its US stock ticker when it is listed there, otherwise empty." },
      text: { type: "string", description: "One short sentence." },
      source: { type: "string", description: "The exact URL of the search result this came from, copied character for character." },
    },
    required: ["name", "ticker", "text", "source"],
    additionalProperties: false,
  },
});

const SCHEMA = {
  type: "object",
  properties: {
    in_short: { type: "string", description: "The chain in one plain sentence." },
    customers: LINKS("Who buys from it."),
    suppliers: LINKS("Who sells to it."),
    depends_on: LINKS("What it could not lose. Often empty."),
    competitors: LINKS("Who competes with it."),
    scarce: LINKS("Scarce things it needs that others need too."),
  },
  required: ["in_short", ...CONNECTION_KINDS],
  additionalProperties: false,
};

function readLinks(value: unknown, kind: ConnectionKind): Array<ClaimedPoint & { name: string; ticker: string | null }> {
  if (!Array.isArray(value)) throw new Error(`the connections' ${kind} must be an array`);
  return value.map((item, i) => {
    const o = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    const read = (field: string): string => {
      const v = o[field];
      if (typeof v !== "string") throw new Error(`the connections' ${kind}[${i}] needs a ${field}`);
      return v.trim();
    };
    const [name, text] = [read("name"), read("text")];
    if (name === "" || text === "") throw new Error(`the connections' ${kind}[${i}] needs a name and a text`);
    const ticker = read("ticker").toUpperCase();
    return { name, text, source: read("source"), ticker: /^[A-Z][A-Z.]{0,5}$/.test(ticker) ? ticker : null };
  });
}

export interface ConnectionsInput {
  facts: CompanyFacts;
  theme: string | null;
  reviewDate: string;
}

export async function findConnections(options: AnalystOptions, input: ConnectionsInput): Promise<ConnectionMap> {
  const { facts } = input;
  const { ai, ask, model, effort, maxWebSearches } = options;
  const payload = {
    review_date: input.reviewDate,
    ticker: facts.symbol,
    company: facts.name,
    industry: facts.industry,
    theme: input.theme,
    sales_last_12_months_usd: facts.revenueTtm,
    max_web_searches: maxWebSearches,
  };
  const answer = await ask({ system: PROMPT, prompt: `Map this company's connections.\n\n${JSON.stringify(payload, null, 2)}`, schema: SCHEMA, model, effort, maxWebSearches });
  if (typeof answer.output !== "object" || answer.output === null) throw new Error("the connections are not an object");
  const o = answer.output as Record<string, unknown>;
  if (typeof o.in_short !== "string" || o.in_short.trim() === "") throw new Error("the connections' in_short is empty");
  const checked = sourceChecker(answer, []);
  let leftOut = 0;
  const links = Object.fromEntries(
    CONNECTION_KINDS.map((kind) => {
      const all = readLinks(o[kind], kind).map((l): Connection => ({ ...checked(l), name: l.name, ticker: l.ticker }));
      const proven = all.filter((l) => l.check === "search");
      leftOut += all.length - proven.length;
      return [kind, proven.slice(0, MAX_PER_KIND)];
    }),
  ) as Record<ConnectionKind, Connection[]>;
  return {
    ai,
    // The sentence may lean on a connection that was dropped, so without any proven one it goes too.
    inShort: CONNECTION_KINDS.some((k) => links[k].length > 0) ? o.in_short.trim() : "",
    links,
    leftOut,
    searchQueries: [...answer.queries],
    pagesFound: new Set(answer.pages.map(normalizeUrl)).size,
    model: answer.model,
    foundAt: Date.now(),
  };
}

/** The newest map of each company. */
export function newestConnections(saved: readonly SavedConnections[]): Map<string, ConnectionMap> {
  const newest = new Map<string, ConnectionMap>();
  for (const s of saved) if (s.map.foundAt > (newest.get(s.symbol)?.foundAt ?? -Infinity)) newest.set(s.symbol, s.map);
  return newest;
}

const words = (name: string): string[] => name.toLowerCase().replace(/[^a-z0-9 ]/g, " ").split(" ").filter((w) => w !== "" && w !== "the");

/**
 * The company the tool follows under this ticker, if the names agree as well: a ticker
 * recalled wrongly must not put another company's label next to the name.
 */
export function followedAs(link: Pick<Connection, "name" | "ticker">, companies: ReadonlyArray<{ symbol: string; name: string | null }>): string | null {
  const company = link.ticker === null ? undefined : companies.find((c) => c.symbol === link.ticker);
  if (company === undefined) return null;
  const [given, known] = [words(link.name), words(company.name ?? "")];
  const same = given[0] !== undefined && (given[0] === known[0] || given[0].startsWith(company.symbol.toLowerCase()));
  return same ? company.symbol : null;
}
