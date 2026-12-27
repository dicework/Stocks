/**
 * Pure helpers for reading a web page the app did not write: which URLs it may
 * fetch at all, and how a page's HTML becomes plain text. No I/O.
 */

type Octets = readonly [number, number, number, number];

function isPublicIpv4([a, b]: Octets): boolean {
  if (a === 0 || a === 10 || a === 127) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  // Shared address space (carrier-grade NAT, Tailscale) is reachable only from inside a network.
  if (a === 100 && b >= 64 && b <= 127) return false;
  // Multicast and reserved space never hosts a web page.
  return a < 224;
}

/** The eight 16-bit groups of an IPv6 address as the URL parser writes it, or null if it is malformed. */
function ipv6Groups(address: string): number[] | null {
  const halves = address.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string): number[] => (part === "" ? [] : part.split(":").map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN)));
  const head = parse(halves[0] ?? "");
  const tail = halves.length === 2 ? parse(halves[1] ?? "") : [];
  const gap = 8 - head.length - tail.length;
  if (halves.length === 1 ? gap !== 0 : gap < 1) return null;
  const groups = [...head, ...new Array<number>(halves.length === 2 ? gap : 0).fill(0), ...tail];
  return groups.some(Number.isNaN) ? null : groups;
}

function embeddedIpv4(high: number, low: number): Octets {
  return [high >> 8, high & 0xff, low >> 8, low & 0xff];
}

function isPublicIpv6(address: string): boolean {
  const g = ipv6Groups(address);
  if (g === null) return false;
  const [g0, , , , , g5, g6, g7] = g as [number, number, number, number, number, number, number, number];
  const leadingZeros = g.slice(0, 5).every((x) => x === 0);
  // ::, ::1 and ::a.b.c.d (deprecated IPv4-compatible) and ::ffff:a.b.c.d (IPv4-mapped).
  if (leadingZeros && (g5 === 0 || g5 === 0xffff)) return isPublicIpv4(embeddedIpv4(g6, g7));
  // 64:ff9b::a.b.c.d (NAT64) carries an IPv4 address too.
  if (g0 === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isPublicIpv4(embeddedIpv4(g6, g7));
  if ((g0 & 0xfe00) === 0xfc00) return false; // fc00::/7, unique local
  if ((g0 & 0xffc0) === 0xfe80) return false; // fe80::/10, link-local
  if ((g0 & 0xffc0) === 0xfec0) return false; // fec0::/10, site-local (deprecated)
  return true;
}

function isPublicHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host === "") return false;
  if (host.startsWith("[")) return isPublicIpv6(host.slice(1, -1));
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return isPublicIpv4(host.split(".").map(Number) as unknown as Octets);
  if (host === "localhost" || host.endsWith(".localhost")) return false;
  // A name with no dot ("router", "intranet") only resolves on a local network.
  return host.includes(".");
}

/**
 * Whether `input` is an http(s) URL on a public host. Refuses localhost, loopback,
 * private, link-local and shared address ranges, by the literal host name or IP.
 * The URL parser has already turned forms such as "http://2130706433" or
 * "http://0x7f.1" into dotted addresses by the time they are checked here.
 *
 * It judges the text of the URL only. A public name that a DNS server points at a
 * private address gets through; that is out of scope for an app that runs on the
 * owner's own computer and fetches only pages a model cited.
 */
export function isPublicWebUrl(input: string): boolean {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  return isPublicHost(url.hostname);
}

const BLOCK_TAGS =
  "address|article|aside|blockquote|body|dd|details|dialog|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hgroup|html|li|main|nav|ol|p|pre|section|table|tbody|tfoot|thead|tr|ul";

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  bull: "•",
  middot: "·",
  copy: "©",
  reg: "®",
  trade: "™",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  deg: "°",
  plusmn: "±",
  times: "×",
  laquo: "«",
  raquo: "»",
};

function fromCodePoint(code: number): string {
  // C1 controls are Windows-1252 punctuation in old pages; a space keeps "2010&#150;2012" from fusing into one number.
  if (code >= 0x80 && code <= 0x9f) return " ";
  if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return "�";
  return String.fromCodePoint(code);
}

/** One pass, so "&amp;lt;" becomes "&lt;" and not "<". Unknown names are left as written. */
function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,8}));/g, (whole, dec?: string, hex?: string, name?: string) => {
    if (dec !== undefined) return fromCodePoint(Number(dec));
    if (hex !== undefined) return fromCodePoint(parseInt(hex, 16));
    return ENTITIES[(name as string).toLowerCase()] ?? whole;
  });
}

/**
 * The readable text of an HTML page: no head, scripts, styles or comments; block
 * elements and line breaks become line breaks; tags are removed; entities decoded;
 * runs of spaces collapse to one and blank lines are dropped, leaving one line per block.
 * It is a text extractor, not an HTML parser: it needs no accuracy beyond "the
 * words a reader sees, in order".
 */
export function htmlToText(html: string): string {
  const text = html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
    .replace(/<(head|script|style|noscript|svg|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, " ")
    .replace(/<![^>]*>|<\?[\s\S]*?\?>/g, " ")
    .replace(/<(?:br|hr)\b[^>]*>/gi, "\n")
    .replace(new RegExp(`</?(?:${BLOCK_TAGS})\\b[^>]*>`, "gi"), "\n")
    .replace(/<\/?(?:td|th|caption)\b[^>]*>/gi, " ")
    // Inline tags vanish without a gap: "Micro<b>soft</b>" is one word.
    .replace(/<\/?[a-zA-Z][^>]*>/g, "");
  return decodeEntities(text)
    .replace(/[   ]/g, " ")
    .split("\n")
    .map((line) => line.replace(/[ \t\r\f\v]+/g, " ").trim())
    .filter((line) => line.length > 0)
    .join("\n");
}
