import { afterEach, describe, expect, it, vi } from "vitest";

const GBK_HELLO_WORLD = new Uint8Array([
  0xc4, 0xe3, 0xba, 0xc3, 0xca, 0xc0, 0xbd, 0xe7,
]);

describe("decodeTextWithFallback", () => {
  const NativeTextDecoder = globalThis.TextDecoder;

  afterEach(() => {
    globalThis.TextDecoder = NativeTextDecoder;
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("decodes GBK bytes when the native decoder only supports UTF-8", async () => {
    globalThis.TextDecoder = class extends NativeTextDecoder {
      constructor(label = "utf-8") {
        if (!/^(?:utf-?8)$/i.test(label.trim())) {
          throw new RangeError(`Unsupported encoding: ${label}`);
        }
        super("utf-8");
      }
    };
    const { decodeTextWithFallback } = await import("./text-decoding");

    expect(decodeTextWithFallback(GBK_HELLO_WORLD, "gbk")).toBe("你好世界");
  });
});
