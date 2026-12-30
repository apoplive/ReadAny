import { describe, expect, it, vi } from "vitest";
import { CalibreWebClient } from "./calibre-web-client";

const epub = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]);

describe("CalibreWebClient upload", () => {
  it("signs in with CSRF and uploads a multipart book", async () => {
    const fetcher = vi.fn(async (url: string, options: RequestInit) => {
      if (options.method !== "POST" && url.endsWith("/login")) {
        return new Response(
          '<form><input type="hidden" name="csrf_token" value="csrf-123"></form>',
          { status: 200, headers: { "set-cookie": "session=before-login; Path=/" } },
        );
      }
      if (url.endsWith("/login")) {
        expect(options.body).toBe("username=reader&password=secret&csrf_token=csrf-123");
        return new Response(null, {
          status: 302,
          headers: {
            location: "/",
            "set-cookie": "session=after-login; Path=/; HttpOnly",
          },
        });
      }
      if (url.endsWith("/upload")) {
        expect((options.headers as Record<string, string>).Cookie).toContain("session=after-login");
        expect((options.headers as Record<string, string>).Cookie).toBe("session=after-login");
        const form = options.body as FormData;
        expect(form.get("csrf_token")).toBe("csrf-123");
        const file = form.get("btn-upload") as File;
        expect(file.name).toMatch(/^readany-\d+\.epub$/);
        expect(file.type).toBe("application/epub+zip");
        return Response.json({ location: "/book/42" });
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    const client = new CalibreWebClient("https://books.example", "reader", "secret", fetcher);
    const result = await client.upload(epub, "中文书名.epub", "epub", "application/epub+zip");

    expect(result).toEqual({ location: "/book/42" });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("maps invalid credentials to a credentials error", async () => {
    const fetcher = vi.fn(async (_url: string, options: RequestInit) => {
      if (options.method !== "POST") {
        return new Response('<input name="csrf_token" value="token">', {
          status: 200,
          headers: { "set-cookie": "session=login-page; Path=/" },
        });
      }
      return new Response("invalid", { status: 401 });
    });
    const client = new CalibreWebClient("https://books.example", "reader", "wrong", fetcher);

    await expect(
      client.upload(epub, "book.epub", "epub", "application/epub+zip"),
    ).rejects.toMatchObject({ reason: "credentials" });
  });

  it("rejects uploads when the account lacks upload permission", async () => {
    const fetcher = vi.fn(async (url: string, options: RequestInit) => {
      if (url.endsWith("/login") && options.method !== "POST") {
        return new Response('<input name="csrf_token" value="token">', {
          status: 200,
          headers: { "set-cookie": "session=login-page; Path=/" },
        });
      }
      if (url.endsWith("/login")) {
        return new Response(null, {
          status: 302,
          headers: { "set-cookie": "session=logged-in; Path=/" },
        });
      }
      return new Response("forbidden", { status: 403 });
    });
    const client = new CalibreWebClient("https://books.example", "reader", "secret", fetcher);

    await expect(
      client.upload(epub, "book.epub", "epub", "application/epub+zip"),
    ).rejects.toMatchObject({ reason: "permission" });
  });
});
