import { Uint8ArrayReader, Uint8ArrayWriter, ZipReader } from "@zip.js/zip.js";
import str2gbk from "str2gbk";
import { describe, expect, it, vi } from "vitest";
import { WENKU8_SOURCE_URL, Wenku8Client } from "./wenku8-source";

const listHtml = `<html><body><div id="content"><table><tbody><tr><td>
  <div>
    <div><a href="/book/12345.htm" title="测试轻小说">测试轻小说</a></div>
    <div>
      <p>类别：轻小说</p>
      <p>小说作者：测试作者 / 插画：测试画师</p>
      <p>更新：2026-12-30 / 字数：100K / 连载中</p>
      <p>标签：<span>校园 恋爱</span></p>
      <p>简介: 一段测试简介。</p>
    </div>
  </div>
</td></tr></tbody></table><div id="pagelink"><em>1/2</em></div></div></body></html>`;

function encodeGbk(value: string): string {
  return Array.from(str2gbk(value), (byte) => `%${byte.toString(16).padStart(2, "0")}`).join("");
}

function gbkResponse(html: string): Response {
  return new Response(str2gbk(html) as unknown as BodyInit, {
    status: 200,
    headers: { "content-type": "text/html; charset=gbk" },
  });
}

describe("Wenku8Client", () => {
  it("reports Cloudflare challenges as blocked instead of a download-permission error", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response("<html><title>Just a moment...</title></html>", {
          status: 403,
          headers: { "cf-mitigated": "challenge" },
        }),
    );
    const client = new Wenku8Client(fetcher);

    await expect(client.page(WENKU8_SOURCE_URL)).rejects.toMatchObject({ reason: "blocked" });
  });

  it("detects Cloudflare challenges returned with HTTP 200", async () => {
    const fetcher = vi.fn(
      async () =>
        new Response(
          "<html><head><title>Just a moment...</title></head><body>Checking your browser</body></html>",
          { status: 200 },
        ),
    );
    const client = new Wenku8Client(fetcher);

    await expect(client.page(WENKU8_SOURCE_URL)).rejects.toMatchObject({ reason: "blocked" });
  });

  it("establishes a browser session after a challenge and reuses its credentials", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("<html><title>Just a moment...</title></html>", {
          status: 403,
          headers: { "cf-mitigated": "challenge" },
        }),
      )
      .mockResolvedValueOnce(gbkResponse(listHtml));
    const sessionProvider = vi.fn(async () => ({
      userAgent: "Browser Agent",
      cookie: "cf_clearance=clearance-token",
    }));
    const client = new Wenku8Client(fetcher, sessionProvider);

    const page = await client.page(WENKU8_SOURCE_URL);

    expect(sessionProvider).toHaveBeenCalledOnce();
    expect(page.books).toHaveLength(1);
    expect(fetcher.mock.calls[1]?.[1]).toMatchObject({
      headers: expect.objectContaining({
        Cookie: "cf_clearance=clearance-token",
        "User-Agent": "Browser Agent",
      }),
    });
  });

  it("establishes a browser session when the catalog redirects to the login page", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          '<html><body><form action="/login.php"><input name="username"/><input type="password"/></form></body></html>',
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(gbkResponse(listHtml));
    const sessionProvider = vi.fn(async () => ({
      userAgent: "Browser Agent",
      cookie: "jieqiUserInfo=login-token",
    }));
    const client = new Wenku8Client(fetcher, sessionProvider);

    const page = await client.page(WENKU8_SOURCE_URL);

    expect(sessionProvider).toHaveBeenCalledOnce();
    expect(page.books).toHaveLength(1);
    expect(fetcher.mock.calls[1]?.[1]).toMatchObject({
      headers: expect.objectContaining({ Cookie: "jieqiUserInfo=login-token" }),
    });
  });

  it("forces a fresh browser session when credentials expire during download", async () => {
    const catalog = `<html><body><a href="/book/12345.htm">返回书页</a><a href="100.htm">第一章</a></body></html>`;
    const chapter = `<html><body><div id="title">第一章</div><div id="content">正文内容</div></body></html>`;
    const challenge = () =>
      new Response("<html><title>Just a moment...</title></html>", {
        status: 403,
        headers: { "cf-mitigated": "challenge" },
      });
    let catalogCalls = 0;
    let chapterCalls = 0;
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith("index.htm")) {
        catalogCalls += 1;
        return catalogCalls === 1 ? challenge() : gbkResponse(catalog);
      }
      chapterCalls += 1;
      return chapterCalls <= 2 ? challenge() : gbkResponse(chapter);
    });
    const sessionProvider = vi.fn(async (_url: string, options?: { forceRefresh?: boolean }) => ({
      cookie: options?.forceRefresh ? "fresh-cookie" : "stale-cookie",
    }));
    const client = new Wenku8Client(fetcher, sessionProvider);

    const book = await client.download(
      { title: "测试轻小说", author: "测试作者" },
      { href: "wenku8://book/12345" },
    );

    expect(book.format).toBe("epub");
    expect(sessionProvider.mock.calls.some(([, options]) => options?.forceRefresh)).toBe(true);
  });

  it("accepts a logged-in catalog page that contains the sidebar login heading", async () => {
    const html = listHtml.replace(
      "<body>",
      '<body><div class="blocktitle">用户登录</div><form action="/login.php"><input name="username"/><input type="password"/></form>',
    );
    const fetcher = vi.fn(async () => gbkResponse(html));
    const sessionProvider = vi.fn();
    const client = new Wenku8Client(fetcher, sessionProvider);

    const page = await client.page(WENKU8_SOURCE_URL);

    expect(page.books[0]?.title).toBe("测试轻小说");
    expect(sessionProvider).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("detects a standalone login form wrapped in the content container", async () => {
    const html = `<html><body><div id="content"><form action="/login.php"><input name="username"/><input type="password"/></form></div></body></html>`;
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(gbkResponse(html))
      .mockResolvedValueOnce(gbkResponse(listHtml));
    const sessionProvider = vi.fn(async () => ({
      userAgent: "Browser Agent",
      cookie: "jieqiUserInfo=login-token; cf_clearance=clearance-token",
    }));
    const client = new Wenku8Client(fetcher, sessionProvider);

    const page = await client.page(WENKU8_SOURCE_URL);

    expect(sessionProvider).toHaveBeenCalledOnce();
    expect(page.books).toHaveLength(1);
  });

  it("loads the built-in catalog without reading a custom JSON source", async () => {
    const fetcher = vi.fn(async () => gbkResponse(listHtml));
    const client = new Wenku8Client(fetcher);

    const page = await client.page(WENKU8_SOURCE_URL);

    expect(fetcher).toHaveBeenCalledWith(
      "https://www.wenku8.net/modules/article/articlelist.php?page=1",
      expect.objectContaining({ timeoutMs: 30_000 }),
    );
    expect(page.books[0]).toMatchObject({
      id: "12345",
      title: "测试轻小说",
      author: "测试作者",
      summary: "一段测试简介。",
    });
    expect(page.next).toContain("page=2");
    expect(page.navigation.map((item) => item.title)).toEqual([
      "轻小说列表",
      "最新小说",
      "今日更新",
      "热门轻小说",
      "动画化作品",
      "完结全本",
    ]);
  });

  it("parses the current Wenku8 grid markup without an implicit tbody", async () => {
    const html = `<html><body><div id="content"><table class="grid"><tr><td>
      <div style="float:left">
        <div><a href="/book/4587.htm" title="魔镜"><img src="cover.jpg"/></a></div>
        <div>
          <b><a href="/book/4587.htm" title="魔镜">魔镜</a></b>
          <p>作者:三秋缒/分类:其他文库</p>
          <p>更新:2026-12-31/字数:130K/连载中</p>
          <p>Tags:<span>科幻 校园</span></p>
          <p>简介:大学生片平伊织是公认的美男子。</p>
          <p><a href="/book/4587.htm">我要阅读</a></p>
        </div>
      </div>
    </td></tr></table></div></body></html>`;
    const client = new Wenku8Client(vi.fn(async () => gbkResponse(html)));

    const page = await client.page(WENKU8_SOURCE_URL);

    expect(page.books).toHaveLength(1);
    expect(page.books[0]).toMatchObject({
      id: "4587",
      title: "魔镜",
      author: "三秋缒",
      summary: "大学生片平伊织是公认的美男子。",
    });
  });

  it("opens the latest-book and ranked navigation entries", async () => {
    const fetcher = vi.fn(async (_url: string) => gbkResponse(listHtml));
    const client = new Wenku8Client(fetcher);

    await client.page("wenku8://list/postdate");
    await client.page("wenku8://list/allvisit");

    expect(fetcher.mock.calls[0]?.[0]).toBe(
      "https://www.wenku8.net/modules/article/toplist.php?sort=postdate&page=1",
    );
    expect(fetcher.mock.calls[1]?.[0]).toBe(
      "https://www.wenku8.net/modules/article/toplist.php?sort=allvisit&page=1",
    );
  });

  it("uses GBK encoding for Chinese search terms", async () => {
    const fetcher = vi.fn(async () => gbkResponse(listHtml));
    const client = new Wenku8Client(fetcher);

    await client.search("敌人");

    expect(fetcher).toHaveBeenCalledWith(
      expect.stringContaining(`searchkey=${encodeGbk("敌人")}`),
      expect.objectContaining({ timeoutMs: 30_000 }),
    );
  });

  it("serializes searches with the site's five-second rate limit", async () => {
    vi.useFakeTimers();
    try {
      const fetcher = vi.fn(async () => gbkResponse(listHtml));
      const client = new Wenku8Client(fetcher);

      const first = client.search("第一本");
      await vi.advanceTimersByTimeAsync(0);
      await first;

      const second = client.search("第二本");
      await vi.advanceTimersByTimeAsync(4_999);
      expect(fetcher).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      await second;
      expect(fetcher).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("downloads the chapter list as an EPUB", async () => {
    const catalog = `<html><body>
      <a href="/book/12345.htm">返回书页</a>
      <table><tr><td><a href="100.htm">第一章</a></td></tr></table>
    </body></html>`;
    const chapter = `<html><body><div id="title">第一章</div><div id="content">正文内容</div></body></html>`;
    const fetcher = vi.fn(async (url: string) =>
      gbkResponse(url.endsWith("index.htm") ? catalog : chapter),
    );
    const client = new Wenku8Client(fetcher);

    const book = await client.download(
      { title: "测试轻小说", author: "测试作者" },
      { href: "wenku8://book/12345" },
    );

    expect(book.format).toBe("epub");
    expect(book.filename).toBe("测试轻小说.epub");
    expect(Array.from(book.bytes.slice(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
  });

  it("offers volume downloads and embeds the Wenku8 cover", async () => {
    const catalog = `<html><body><div id="content"><table class="css">
      <tr><td class="vcss">第一卷 相遇</td></tr>
      <tr><td class="ccss"><a href="100.htm">第一章</a></td></tr>
      <tr><td class="vcss">第二卷 离别</td></tr>
      <tr><td class="ccss"><a href="200.htm">第二章</a></td></tr>
    </table></div></body></html>`;
    const chapter = `<html><body><div id="title">章节</div><div id="content">正文内容</div></body></html>`;
    const coverBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith("index.htm")) return gbkResponse(catalog);
      if (url.includes("img.wenku8.com")) {
        return new Response(coverBytes as unknown as BodyInit, {
          headers: { "content-type": "image/jpeg" },
        });
      }
      return gbkResponse(chapter);
    });
    const client = new Wenku8Client(fetcher);
    const book = { title: "测试轻小说", author: "测试作者" };
    const acquisition = { href: "wenku8://book/12345" };

    const options = await client.getDownloadOptions(book, acquisition);
    expect(options.map((item) => item.title)).toEqual([
      "整套 EPUB（2 卷）",
      "第一卷 相遇",
      "第二卷 离别",
    ]);

    const volume = await client.download(book, options[1]);
    expect(volume.filename).toBe("测试轻小说 - 第一卷 相遇.epub");
    expect(fetcher.mock.calls.some(([url]) => url.endsWith("100.htm"))).toBe(true);
    expect(fetcher.mock.calls.some(([url]) => url.endsWith("200.htm"))).toBe(false);

    const reader = new ZipReader(new Uint8ArrayReader(volume.bytes));
    try {
      const entries = await reader.getEntries();
      const opf = entries.find((entry) => entry.filename === "OEBPS/content.opf");
      expect(opf).toBeDefined();
      if (!opf?.getData) throw new Error("Missing OPF entry");
      const opfBytes = await opf.getData(new Uint8ArrayWriter());
      const opfText = new TextDecoder().decode(opfBytes);
      expect(opfText).toContain('properties="cover-image"');
      expect(opfText).toContain('<meta name="cover" content="cover-image"/>');
      expect(entries.some((entry) => entry.filename === "OEBPS/cover.jpg")).toBe(true);
    } finally {
      await reader.close();
    }
  });
});
