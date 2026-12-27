import { describe, it } from "node:test";

import { equal, isNull } from "../core/testing.ts";
import { fetchPageText } from "./pages.ts";

type FakeReply = { status?: number; headers?: Record<string, string>; body?: string | Uint8Array; url?: string };

/** A fetch that answers from a table of replies and remembers what it was asked. */
function fakeFetch(replies: Record<string, FakeReply | Error>): { fetch: typeof fetch; asked: string[] } {
  const asked: string[] = [];
  const fake = async (input: string | URL | Request): Promise<Response> => {
    const url = String(input);
    asked.push(url);
    const reply = replies[url];
    if (reply === undefined) throw new Error(`unexpected request to ${url}`);
    if (reply instanceof Error) throw reply;
    const response = new Response(reply.body ?? "", { status: reply.status ?? 200, ...(reply.headers === undefined ? {} : { headers: reply.headers }) });
    if (reply.url !== undefined) Object.defineProperty(response, "url", { value: reply.url });
    return response;
  };
  return { fetch: fake as typeof fetch, asked };
}

const html = (body: string): FakeReply => ({ headers: { "content-type": "text/html; charset=utf-8" }, body });

describe("fetchPageText", () => {
  it("returns the text of an HTML page", async () => {
    const { fetch, asked } = fakeFetch({ "https://example.com/a": html("<html><head><title>x</title></head><body><p>Net sales rose 12%.</p></body></html>") });
    equal(await fetchPageText("https://example.com/a", { fetch }), "Net sales rose 12%.");
    equal(asked, ["https://example.com/a"]);
  });

  it("returns a plain text page as it is", async () => {
    const { fetch } = fakeFetch({ "https://example.com/t": { headers: { "content-type": "text/plain" }, body: "Line one\r\nLine two\n" } });
    equal(await fetchPageText("https://example.com/t", { fetch }), "Line one\nLine two");
  });

  it("decodes the charset the page declares", async () => {
    const latin1 = new Uint8Array([0x43, 0x61, 0x66, 0xe9]);
    const { fetch } = fakeFetch({ "https://example.com/l": { headers: { "content-type": "text/html; charset=iso-8859-1" }, body: latin1 } });
    equal(await fetchPageText("https://example.com/l", { fetch }), "Café");
  });

  it("refuses a URL that is not a public web page without sending a request", async () => {
    const { fetch, asked } = fakeFetch({});
    for (const url of ["http://localhost:3000/", "http://127.0.0.1/", "http://169.254.169.254/latest", "http://192.168.1.1/", "file:///etc/passwd", "ftp://example.com/x", "nonsense"]) {
      isNull(await fetchPageText(url, { fetch }), url);
    }
    equal(asked, []);
  });

  it("follows a redirect to another public page", async () => {
    const { fetch, asked } = fakeFetch({
      "https://example.com/short": { status: 301, headers: { location: "/long" } },
      "https://example.com/long": html("<p>Moved here</p>"),
    });
    equal(await fetchPageText("https://example.com/short", { fetch }), "Moved here");
    equal(asked, ["https://example.com/short", "https://example.com/long"]);
  });

  it("refuses a redirect to a private host before it is requested", async () => {
    const { fetch, asked } = fakeFetch({
      "https://example.com/go": { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } },
      "http://169.254.169.254/latest/meta-data": html("<p>secret</p>"),
    });
    isNull(await fetchPageText("https://example.com/go", { fetch }));
    equal(asked, ["https://example.com/go"]);
  });

  it("refuses an answer whose final address is private", async () => {
    const { fetch } = fakeFetch({ "https://example.com/p": { ...html("<p>inside</p>"), url: "http://10.0.0.8/admin" } });
    isNull(await fetchPageText("https://example.com/p", { fetch }));
  });

  it("gives up on a redirect loop", async () => {
    const { fetch, asked } = fakeFetch({ "https://example.com/loop": { status: 302, headers: { location: "/loop" } } });
    isNull(await fetchPageText("https://example.com/loop", { fetch }));
    equal(asked.length, 6);
  });

  it("returns null for an error status", async () => {
    const { fetch } = fakeFetch({ "https://example.com/404": { ...html("<p>gone</p>"), status: 404 } });
    isNull(await fetchPageText("https://example.com/404", { fetch }));
  });

  it("accepts only HTML and plain text", async () => {
    const { fetch } = fakeFetch({
      "https://example.com/doc.pdf": { headers: { "content-type": "application/pdf" }, body: "%PDF" },
      "https://example.com/data.json": { headers: { "content-type": "application/json" }, body: '{"a":1}' },
      "https://example.com/unlabelled": { body: new TextEncoder().encode("<p>hello</p>") },
    });
    for (const url of ["https://example.com/doc.pdf", "https://example.com/data.json", "https://example.com/unlabelled"]) {
      isNull(await fetchPageText(url, { fetch }), url);
    }
  });

  it("refuses a page over the size limit, whether it says so or not", async () => {
    const big = "<p>" + "x".repeat(300) + "</p>";
    const { fetch } = fakeFetch({
      "https://example.com/declared": { headers: { "content-type": "text/html", "content-length": "5000" }, body: "<p>small</p>" },
      "https://example.com/streamed": html(big),
      "https://example.com/fits": html("<p>fits</p>"),
    });
    isNull(await fetchPageText("https://example.com/declared", { fetch, maxBytes: 1000 }));
    isNull(await fetchPageText("https://example.com/streamed", { fetch, maxBytes: 200 }));
    equal(await fetchPageText("https://example.com/fits", { fetch, maxBytes: 200 }), "fits");
  });

  it("returns null for a page with no text", async () => {
    const { fetch } = fakeFetch({ "https://example.com/empty": html("<html><body><script>x()</script></body></html>") });
    isNull(await fetchPageText("https://example.com/empty", { fetch }));
  });

  it("returns null when the network fails", async () => {
    const { fetch } = fakeFetch({ "https://example.com/down": new Error("connect ECONNREFUSED") });
    isNull(await fetchPageText("https://example.com/down", { fetch }));
  });

  it("gives up when the server is too slow", async () => {
    const slow = ((_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as unknown as typeof fetch;
    isNull(await fetchPageText("https://example.com/slow", { fetch: slow, timeoutMs: 30 }));
  });
});
