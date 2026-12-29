import { describe, expect, it } from "vitest";
import { buildOpml, parseOpml } from "./opml";

const OPML = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head><title>My Feeds</title></head>
  <body>
    <outline text="Tech">
      <outline type="rss" text="A Blog" xmlUrl="https://a.example.com/rss" htmlUrl="https://a.example.com"/>
      <outline text="News">
        <outline type="rss" text="B News" xmlUrl="https://b.example.com/rss"/>
      </outline>
    </outline>
    <outline type="rss" text="Top Level" xmlUrl="https://top.example.com/rss"/>
  </body>
</opml>`;

describe("parseOpml", () => {
  it("parses title and flattens nested categories into folder paths", () => {
    const doc = parseOpml(OPML);
    expect(doc.title).toBe("My Feeds");
    expect(doc.outlines).toHaveLength(3);
    const a = doc.outlines.find((o) => o.xmlUrl === "https://a.example.com/rss");
    expect(a?.title).toBe("A Blog");
    expect(a?.folder).toBe("Tech");
    expect(a?.htmlUrl).toBe("https://a.example.com");
    const b = doc.outlines.find((o) => o.xmlUrl === "https://b.example.com/rss");
    expect(b?.folder).toBe("Tech/News");
    const top = doc.outlines.find((o) => o.xmlUrl === "https://top.example.com/rss");
    expect(top?.folder).toBeUndefined();
  });

  it("throws when the input has no root element", () => {
    expect(() => parseOpml("not xml at all")).toThrow();
  });
});

describe("buildOpml", () => {
  it("round-trips feeds through export and import", () => {
    const xml = buildOpml([
      { title: "A Blog", url: "https://a.example.com/rss", siteUrl: "https://a.example.com", folder: "Tech" },
      { title: "Top Level", url: "https://top.example.com/rss" },
    ]);
    const doc = parseOpml(xml);
    expect(doc.outlines).toHaveLength(2);
    expect(doc.outlines.find((o) => o.xmlUrl === "https://a.example.com/rss")?.folder).toBe("Tech");
    expect(doc.outlines.find((o) => o.xmlUrl === "https://top.example.com/rss")?.folder).toBeUndefined();
  });

  it("escapes special characters in titles and urls", () => {
    const xml = buildOpml([{ title: `A & B "quoted"`, url: "https://x.example.com/rss?a=1&b=2" }]);
    expect(xml).toContain("A &amp; B &quot;quoted&quot;");
    expect(xml).toContain("a=1&amp;b=2");
    const doc = parseOpml(xml);
    expect(doc.outlines[0].title).toBe(`A & B "quoted"`);
    expect(doc.outlines[0].xmlUrl).toBe("https://x.example.com/rss?a=1&b=2");
  });
});
