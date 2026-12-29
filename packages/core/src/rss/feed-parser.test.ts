import { describe, expect, it } from "vitest";
import { parseFeedXml } from "./feed-parser";

const RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>示例博客</title>
    <link>https://blog.example.com</link>
    <description>一个测试源</description>
    <item>
      <title>第一篇文章</title>
      <link>https://blog.example.com/p/1</link>
      <guid isPermaLink="false">post-1</guid>
      <pubDate>Mon, 01 Jan 2024 10:00:00 GMT</pubDate>
      <description>摘要一</description>
      <content:encoded><![CDATA[<p>正文一</p>]]></content:encoded>
    </item>
    <item>
      <title>第二篇文章</title>
      <link>/p/2</link>
      <guid>post-2</guid>
      <pubDate>bad date</pubDate>
    </item>
  </channel>
</rss>`;

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Atom 源</title>
  <link href="https://atom.example.com" rel="alternate"/>
  <subtitle>子标题</subtitle>
  <entry>
    <id>urn:uuid:1</id>
    <title>Atom 文章</title>
    <link href="https://atom.example.com/a/1" rel="alternate"/>
    <updated>2024-02-01T12:00:00Z</updated>
    <author><name>作者甲</name></author>
    <content type="html">&lt;p&gt;内容&lt;/p&gt;</content>
  </entry>
</feed>`;

describe("parseFeedXml — RSS 2.0", () => {
  it("parses channel metadata and items", () => {
    const feed = parseFeedXml(RSS, "https://blog.example.com/rss");
    expect(feed.title).toBe("示例博客");
    expect(feed.siteUrl).toBe("https://blog.example.com/");
    expect(feed.items).toHaveLength(2);
  });

  it("reads guid, content:encoded, pubDate and resolves relative links", () => {
    const feed = parseFeedXml(RSS, "https://blog.example.com/rss");
    const first = feed.items[0];
    expect(first.guid).toBe("post-1");
    expect(first.title).toBe("第一篇文章");
    expect(first.url).toBe("https://blog.example.com/p/1");
    expect(first.contentHtml).toContain("正文一");
    expect(first.publishedAt).toBe(Date.parse("Mon, 01 Jan 2024 10:00:00 GMT"));
    // Second item link is relative to the channel link.
    expect(feed.items[1].url).toBe("https://blog.example.com/p/2");
    expect(feed.items[1].publishedAt).toBeUndefined();
  });
});

describe("parseFeedXml — Atom", () => {
  it("parses entries with alternate link and author", () => {
    const feed = parseFeedXml(ATOM, "https://atom.example.com/feed");
    expect(feed.title).toBe("Atom 源");
    expect(feed.siteUrl).toBe("https://atom.example.com/");
    expect(feed.items).toHaveLength(1);
    const entry = feed.items[0];
    expect(entry.guid).toBe("urn:uuid:1");
    expect(entry.url).toBe("https://atom.example.com/a/1");
    expect(entry.author).toBe("作者甲");
    expect(entry.publishedAt).toBe(Date.parse("2024-02-01T12:00:00Z"));
  });
});

describe("parseFeedXml — errors", () => {
  it("throws when the input has no root element", () => {
    expect(() => parseFeedXml("not xml at all", "x")).toThrow();
  });
});
