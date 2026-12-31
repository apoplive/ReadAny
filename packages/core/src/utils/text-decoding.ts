// @ts-expect-error text-encoding does not publish TypeScript declarations
import { TextDecoder as PolyfillTextDecoder } from "text-encoding";

type TextDecoderConstructor = new (label?: string) => TextDecoder;

const LegacyTextDecoder = PolyfillTextDecoder as unknown as TextDecoderConstructor;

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
      return new LegacyTextDecoder(label).decode(bytes);
    } catch {
      return new TextDecoder("utf-8").decode(bytes);
    }
  }
}
