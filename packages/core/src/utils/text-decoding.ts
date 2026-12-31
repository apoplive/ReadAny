type TextDecoderConstructor = new (label?: string) => TextDecoder;

let polyfillDecoder: TextDecoderConstructor | undefined;

function getPolyfillDecoderConstructor(): TextDecoderConstructor {
  if (polyfillDecoder) return polyfillDecoder;
  const runtime = globalThis as Omit<typeof globalThis, "TextDecoder" | "TextEncoder"> & {
    TextDecoder?: TextDecoderConstructor;
    TextEncoder?: typeof TextEncoder;
  };
  const nativeDecoder = runtime.TextDecoder;
  const nativeEncoder = runtime.TextEncoder;
  try {
    runtime.TextDecoder = undefined;
    runtime.TextEncoder = undefined;
    const polyfill = require("text-encoding") as {
      TextDecoder: TextDecoderConstructor;
    };
    polyfillDecoder = polyfill.TextDecoder;
  } finally {
    runtime.TextDecoder = nativeDecoder;
    runtime.TextEncoder = nativeEncoder;
  }
  if (!polyfillDecoder) throw new Error("Text encoding polyfill is unavailable");
  return polyfillDecoder;
}

export function decodeTextWithFallback(bytes: Uint8Array, encoding: string): string {
  const normalized = encoding.trim().toLowerCase();
  const label =
    normalized === "gbk" || normalized === "gb2312" ? "gb18030" : normalized || "utf-8";
  try {
    const Decoder = label === "utf-8" || label === "utf8" ? TextDecoder : getPolyfillDecoderConstructor();
    return new Decoder(label).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}
