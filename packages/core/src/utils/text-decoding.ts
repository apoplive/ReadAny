type TextDecoderConstructor = new (label?: string) => TextDecoder;

let legacyTextDecoder: TextDecoderConstructor | undefined;

function getLegacyTextDecoder(): TextDecoderConstructor {
  if (legacyTextDecoder) return legacyTextDecoder;

  // Hermes provides a UTF-8-only TextDecoder. The polyfill checks for that
  // global while initializing and then skips registering GBK/GB18030 support,
  // so temporarily hide the native implementation while loading it.
  const nativeTextDecoder = globalThis.TextDecoder;
  const nativeTextEncoder = globalThis.TextEncoder;
  try {
    globalThis.TextDecoder = undefined as unknown as typeof TextDecoder;
    globalThis.TextEncoder = undefined as unknown as typeof TextEncoder;
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const polyfill = require("text-encoding") as {
      TextDecoder: TextDecoderConstructor;
    };
    legacyTextDecoder = polyfill.TextDecoder;
    return legacyTextDecoder;
  } finally {
    globalThis.TextDecoder = nativeTextDecoder;
    globalThis.TextEncoder = nativeTextEncoder;
  }
}

export function decodeTextWithFallback(bytes: Uint8Array, encoding: string): string {
  const normalized = encoding.trim().toLowerCase();
  const label = normalized === "gbk" || normalized === "gb2312" ? "gb18030" : normalized || "utf-8";
  if (label === "utf-8" || label === "utf8") {
    return new TextDecoder("utf-8").decode(bytes);
  }
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    try {
      return new (getLegacyTextDecoder())(label).decode(bytes);
    } catch {
      return new TextDecoder("utf-8").decode(bytes);
    }
  }
}
