import { describe, it } from "node:test";

import { equal } from "./testing.ts";
import { htmlToText, isPublicWebUrl } from "./web.ts";

describe("isPublicWebUrl", () => {
  it("accepts ordinary public pages", () => {
    for (const url of [
      "https://www.reuters.com/markets/story?id=1#top",
      "http://example.com",
      "https://news.example.co.uk:8443/a/b",
      "https://8.8.8.8/",
      "https://[2606:4700:4700::1111]/",
      "https://172.15.0.1/",
      "https://172.32.0.1/",
      "https://100.63.0.1/",
    ]) {
      equal(isPublicWebUrl(url), true, url);
    }
  });

  it("refuses anything but http and https", () => {
    for (const url of ["ftp://example.com/file", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi", "not a url", ""]) {
      equal(isPublicWebUrl(url), false, url);
    }
  });

  it("refuses localhost and names that only resolve on a local network", () => {
    for (const url of ["http://localhost/", "http://localhost:3000/x", "http://LOCALHOST./", "http://app.localhost/", "http://router/", "http://intranet:8080/"]) {
      equal(isPublicWebUrl(url), false, url);
    }
  });

  it("refuses loopback, private and link-local IPv4 ranges", () => {
    for (const url of [
      "http://127.0.0.1/",
      "http://127.255.255.254/",
      "http://10.0.0.5/",
      "http://10.255.255.255/",
      "http://172.16.0.1/",
      "http://172.31.255.255/",
      "http://192.168.1.1/",
      "http://169.254.169.254/latest/meta-data",
      "http://0.0.0.0/",
      "http://100.64.0.1/",
      "http://224.0.0.1/",
    ]) {
      equal(isPublicWebUrl(url), false, url);
    }
  });

  it("refuses the same addresses written the unusual ways the URL parser accepts", () => {
    for (const url of ["http://2130706433/", "http://0x7f.1/", "http://127.1/", "http://0177.0.0.1/", "http://3232235777/"]) {
      equal(isPublicWebUrl(url), false, url);
    }
  });

  it("refuses loopback, unique-local and link-local IPv6, and IPv4 addresses carried inside IPv6", () => {
    for (const url of [
      "http://[::1]/",
      "http://[::]/",
      "http://[fc00::1]/",
      "http://[fd12:3456:789a::1]/",
      "http://[fe80::1]/",
      "http://[febf::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:10.1.2.3]/",
      "http://[::ffff:192.168.0.1]/",
      "http://[64:ff9b::7f00:1]/",
    ]) {
      equal(isPublicWebUrl(url), false, url);
    }
    equal(isPublicWebUrl("http://[::ffff:8.8.8.8]/"), true);
  });
});

describe("htmlToText", () => {
  it("drops the head, scripts, styles, noscript blocks and comments", () => {
    const html = `<!DOCTYPE html><html><head><title>Hidden title</title><style>p{color:red}</style></head>
      <body><script>var secret = "x < y";</script><noscript>Enable JS</noscript><!-- a comment --><p>Visible text.</p></body></html>`;
    equal(htmlToText(html), "Visible text.");
  });

  it("drops a script that is never closed instead of printing it", () => {
    equal(htmlToText("<p>Before</p><script>alert(1)"), "Before");
  });

  it("turns block tags and line breaks into line breaks and keeps inline tags inside a word", () => {
    const html = "<h1>Title</h1><p>First<br>second line</p><ul><li>one</li><li>two</li></ul><p>Micro<b>soft</b> grew</p>";
    equal(htmlToText(html), "Title\nFirst\nsecond line\none\ntwo\nMicrosoft grew");
  });

  it("separates table cells with a space", () => {
    equal(htmlToText("<table><tr><td>Revenue</td><td>$4.2bn</td></tr><tr><td>Profit</td><td>$1.1bn</td></tr></table>"), "Revenue $4.2bn\nProfit $1.1bn");
  });

  it("decodes named, decimal and hexadecimal entities, once", () => {
    equal(htmlToText("<p>AT&amp;T &lt;b&gt; &quot;up&quot; 5&nbsp;%&ndash;6 %  it&#39;s &#x2019; &#8364;5</p>"), "AT&T <b> \"up\" 5 %–6 % it's ’ €5");
    equal(htmlToText("<p>&amp;lt;</p>"), "&lt;");
    equal(htmlToText("<p>&unknown; &#0; &#xD800;</p>"), "&unknown; � �");
  });

  it("does not let a legacy punctuation reference fuse two numbers", () => {
    equal(htmlToText("<p>2010&#150;2012</p>"), "2010 2012");
  });

  it("collapses runs of spaces and drops blank lines", () => {
    equal(htmlToText("<div>  a \t b  </div>\n\n\n\n<div>   </div><div>c</div>"), "a b\nc");
  });

  it("returns an empty string for a page with no text", () => {
    equal(htmlToText("<html><head><title>t</title></head><body><script>x()</script></body></html>"), "");
  });

  it("leaves a lone less-than sign in the text alone", () => {
    equal(htmlToText("<p>Revenue fell if a < b and 3 < 5</p>"), "Revenue fell if a < b and 3 < 5");
  });
});
