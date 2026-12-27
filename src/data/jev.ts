/**
 * Client for TypeSafe's System One API (the Jev model).
 *
 * Contract, as documented at https://docs.typesafe.ai/api.md:
 *   POST https://api.typesafe.ai/v1/systemone
 *   Authorization: Bearer <key>
 *   { state, model, questions } -> { model, answers, usage }
 *
 * Jev returns typed judgements and probabilities, not prose. Its confidence says
 * how concentrated its own answer distribution is; it says nothing about whether
 * a stock will rise. The engine treats every answer as one more factor to record
 * and measure, never as permission to trade.
 */

export type JevQuestion =
  | { type: "noul"; instructions: string; criteria: { true: string; false: string } }
  | { type: "choice"; instructions: string; criteria: Record<string, string> }
  | { type: "score"; instructions: string; criteria: string[] };

export interface JevAnswer {
  type: "noul" | "choice" | "score";
  /** Probability of "yes", for noul questions. */
  noul?: number;
  /** Selected option key, for choice questions. */
  choice?: string;
  probabilities?: Record<string, number>;
  /** Concentration of the answer distribution in [0, 1]; absent for noul. */
  confidence?: number;
  /** Probability-weighted level in [0, levels - 1], for score questions. */
  score?: number;
  legend?: Record<string, string>;
}

export interface JevResponse {
  model: string;
  answers: Record<string, JevAnswer>;
  usage: { input_tokens: number; output_tokens: number };
}

export interface JevClientOptions {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
  maxRetries?: number;
}

export class JevError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null) {
    super(message);
    this.name = "JevError";
    this.status = status;
  }
}

/** Statuses the API documents as transient: rate limited and overloaded. */
const RETRYABLE = new Set([429, 529, 502, 503, 504]);

export class JevClient {
  readonly #apiKey: string;
  readonly #model: string;
  readonly #url: string;
  readonly #timeoutMs: number;
  readonly #maxRetries: number;

  constructor(options: JevClientOptions) {
    if (!options.apiKey || options.apiKey.trim().length === 0) {
      throw new Error("JevClient: an API key is required (set TYPESAFE_API_KEY)");
    }
    this.#apiKey = options.apiKey.trim();
    this.#model = options.model ?? "jev-latest";
    this.#url = `${(options.baseUrl ?? "https://api.typesafe.ai").replace(/\/+$/, "")}/v1/systemone`;
    this.#timeoutMs = options.timeoutMs ?? 15_000;
    this.#maxRetries = options.maxRetries ?? 4;
  }

  async systemOne(state: unknown, questions: Record<string, JevQuestion>): Promise<JevResponse> {
    validateQuestions(questions);
    const body = JSON.stringify({ state, model: this.#model, questions });

    let attempt = 0;
    for (;;) {
      let response: Response;
      try {
        response = await fetch(this.#url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${this.#apiKey}`,
            "content-type": "application/json",
          },
          body,
          signal: AbortSignal.timeout(this.#timeoutMs),
        });
      } catch (error) {
        if (attempt >= this.#maxRetries) {
          throw new JevError(`Jev request failed after ${attempt + 1} attempts: ${String(error)}`, null);
        }
        await sleep(backoffMs(attempt, null));
        attempt += 1;
        continue;
      }

      if (response.ok) return parseResponse(await response.json(), questions);

      const text = await response.text();
      if (RETRYABLE.has(response.status) && attempt < this.#maxRetries) {
        await sleep(backoffMs(attempt, response.headers.get("retry-after")));
        attempt += 1;
        continue;
      }
      if (response.status === 401) {
        throw new JevError("Jev rejected the API key (401). Check TYPESAFE_API_KEY.", 401);
      }
      throw new JevError(`Jev HTTP ${response.status}: ${text.slice(0, 300)}`, response.status);
    }
  }
}

/** Exponential backoff with full jitter, honouring a server Retry-After when given. */
function backoffMs(attempt: number, retryAfter: string | null): number {
  if (retryAfter !== null) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, 30_000);
  }
  const ceiling = Math.min(500 * 2 ** attempt, 8_000);
  return Math.random() * ceiling;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Enforces the documented limits before spending a request on them. */
export function validateQuestions(questions: Record<string, JevQuestion>): void {
  const entries = Object.entries(questions);
  if (entries.length === 0) throw new Error("Jev: at least one question is required");
  for (const [id, q] of entries) {
    if (q.instructions.trim().length === 0) throw new Error(`Jev question ${id}: empty instructions`);
    if (q.type === "score" && (q.criteria.length < 2 || q.criteria.length > 10)) {
      throw new Error(`Jev question ${id}: score needs 2-10 levels, got ${q.criteria.length}`);
    }
    if (q.type === "choice") {
      const n = Object.keys(q.criteria).length;
      if (n < 2 || n > 255) throw new Error(`Jev question ${id}: choice needs 2-255 options, got ${n}`);
    }
  }
}

function parseResponse(raw: unknown, questions: Record<string, JevQuestion>): JevResponse {
  if (typeof raw !== "object" || raw === null) throw new JevError("Jev returned a non-object body", null);
  const body = raw as Partial<JevResponse>;
  if (typeof body.answers !== "object" || body.answers === null) {
    throw new JevError("Jev response has no answers", null);
  }
  for (const id of Object.keys(questions)) {
    const answer = body.answers[id];
    if (answer === undefined) throw new JevError(`Jev response is missing an answer for ${id}`, null);
    const q = questions[id] as JevQuestion;
    if (answer.type !== q.type) {
      throw new JevError(`Jev answered ${id} as ${answer.type}, expected ${q.type}`, null);
    }
  }
  return {
    model: typeof body.model === "string" ? body.model : "unknown",
    answers: body.answers,
    usage: body.usage ?? { input_tokens: 0, output_tokens: 0 },
  };
}
