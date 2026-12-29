import { describe, expect, it } from "vitest";
import { extractHtmlTitle, extractReadableHtml } from "./readability";

const PAGE = `<!doctype html>
<html>
<head>
  <title>页面标题</title>
  <meta property="og:title" content="OG 标题"/>
</head>
<body>
  <nav>导航链接</nav>
  <header>站点头</header>
  <article>
    <h1>文章大标题</h1>
    <p>这是第一段正文，包含<b>加粗</b>与<a href="https://x.example.com">链接</a>。</p>
    <p>这是第二段正文。</p>
    <script>console.log('should be removed')</script>
    <ul><li>要点一</li><li>要点二</li></ul>
    <img src="https://img.example.com/a.jpg" alt="图片"/>
  </article>
  <footer>页脚</footer>
</body>
</html>`;

describe("extractReadableHtml", () => {
  it("extracts paragraphs, headings and list items from <article>", () => {
    const result = extractReadableHtml(PAGE, "fallback");
    expect(result.html).toContain("文章大标题");
    expect(result.html).toContain("这是第一段正文");
    expect(result.html).toContain("这是第二段正文");
    expect(result.textLength).toBeGreaterThan(20);
  });

  it("uses og:title and drops script/nav/footer content", () => {
    const result = extractReadableHtml(PAGE);
    expect(result.title).toBe("OG 标题");
    expect(result.html).not.toContain("should be removed");
    expect(result.html).not.toContain("导航链接");
    expect(result.html).not.toContain("页脚");
  });

  it("keeps safe inline tags and images but strips unknown ones", () => {
    const result = extractReadableHtml(PAGE);
    expect(result.html).toContain("<b>加粗</b>");
    expect(result.html).toContain('href="https://x.example.com"');
    expect(result.html).toContain('src="https://img.example.com/a.jpg"');
  });

  it("falls back to whole-page text when there is no article structure", () => {
    const result = extractReadableHtml("<html><body>只有一段纯文本。</body></html>");
    expect(result.html).toContain("只有一段纯文本");
  });
});

describe("extractHtmlTitle", () => {
  it("prefers og:title then <title>", () => {
    expect(extractHtmlTitle(PAGE)).toBe("OG 标题");
    expect(extractHtmlTitle("<title>只有标题</title>")).toBe("只有标题");
    expect(extractHtmlTitle("<p>无</p>")).toBeUndefined();
  });
});
