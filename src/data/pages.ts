/**
 * Fetches a web page a Claude review cited, as plain text, so Jev can check that the
 * page says what the review claims.
 *
 * The URL comes from a model, so nothing here trusts it: only public http(s) hosts,
 * every redirect hop re-checked before it is requested, a time limit, a size limit,
 * and only HTML or plain text. Anything else returns null, never a partial page.
 * Resolving a public name to a private address through DNS is out of scope for a
 * local app that fetches a handful of pages the owner asked a model to cite.
 */

import { htmlToText, isPublicWebUrl } from "../core/web.ts";

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BYTES = 2_000_000;
const MAX_REDIRECTS = 5;

export interface PageFetchOptions {
  timeoutMs?: number;
  /** A page larger than this is refused rather than cut: a figure past the cut would look missing. */
  maxBytes?: number;
  /** For tests; defaults to the global fetch. */
  fetch?: typeof fetch;
}

/** The body, or null when it is empty or larger than `maxBytes`; reading stops as soon as the limit is passed. */
async function readBody(response: Response, maxBytes: number): Promise<Buffer | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (response.body === null) return null;
  const pieces: Uint8Array[] = [];
  let total = 0;
  for await (const piece of response.body as unknown as AsyncIterable<Uint8Array>) {
    total += piece.byteLength;
    if (total > maxBytes) return null;
    pieces.push(piece);
  }
  return Buffer.concat(pieces);
}

function decode(bytes: Buffer, contentType: string): string {
  const label = /charset\s*=\s*["']?([\w:.-]+)/i.exec(contentType)?.[1] ?? "utf-8";
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/**
 * The readable text of a public web page, or null when it cannot be had: a URL that
 * is not a public http(s) page, a redirect to one that is not, an error status,
 * anything but HTML or plain text, a page over the size limit, a timeout, or a
 * network failure.
 */
export async function fetchPageText(url: string, options: PageFetchOptions = {}): Promise<string | null> {
  const doFetch = options.fetch ?? fetch;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const signal = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  try {
    let current = url;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!isPublicWebUrl(current)) return null;
      // Redirects are followed here, one at a time, so a hop to a private host is
      // refused before any request is sent to it.
      const response = await doFetch(current, {
        redirect: "manual",
        signal,
        headers: { accept: "text/html,text/plain;q=0.9", "user-agent": "Mozilla/5.0 (compatible; ai-stock-advisor page check)" },
      });
      const location = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && location !== null) {
        await response.body?.cancel();
        current = new URL(location, current).href;
        continue;
      }
      if (!response.ok) return null;
      if (response.url !== "" && !isPublicWebUrl(response.url)) return null;

      const contentType = response.headers.get("content-type") ?? "";
      const isHtml = /^\s*text\/html\b/i.test(contentType);
      if (!isHtml && !/^\s*text\/plain\b/i.test(contentType)) return null;

      const bytes = await readBody(response, maxBytes);
      if (bytes === null) return null;
      const raw = decode(bytes, contentType);
      const text = isHtml ? htmlToText(raw) : raw.replace(/\r/g, "").trim();
      return text.length === 0 ? null : text;
    }
    return null;
  } catch {
    return null;
  }
}
