import { type ExtractorRef, ExtractorWebView } from "@/components/rag/ExtractorWebView";
import { useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { getPlatformService } from "@readany/core";
import { setFallbackContentProvider } from "@readany/core/ai";
import { File as ExpoFile } from "expo-file-system";

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

const MIME_TYPES: Record<string, string> = {
  epub: "application/epub+zip",
  pdf: "application/pdf",
  mobi: "application/x-mobipocket-ebook",
  azw: "application/vnd.amazon.ebook",
  azw3: "application/vnd.amazon.ebook",
  cbz: "application/vnd.comicbook+zip",
  cbr: "application/vnd.comicbook+zip",
  fb2: "application/x-fictionbook+xml",
  fbz: "application/x-zip-compressed-fb2",
  txt: "text/plain",
};

export function GlobalFallbackExtractor() {
  const extractorRef = useRef<ExtractorRef>(null);

  useEffect(() => {
    setFallbackContentProvider({
      async getChapters(book) {
        if (!extractorRef.current) throw new Error("Mobile fallback extractor is not ready");
        const platform = getPlatformService();
        const appData = await platform.getAppDataDir();
        const filePath =
          book.filePath.startsWith("/") ||
          book.filePath.startsWith("file://") ||
          book.filePath.startsWith("asset://") ||
          book.filePath.startsWith("http")
            ? book.filePath
            : await platform.joinPath(appData, book.filePath);
        if (/^https?:\/\//i.test(filePath)) {
          throw new Error("Mobile original-file search requires a local book file");
        }

        const file = new ExpoFile(filePath);
        if (!file.exists) throw new Error("Book file is not available on this device");

        const bytes = await platform.readFile(filePath);
        return extractorRef.current.extractChapters(
          bytesToBase64(bytes),
          MIME_TYPES[String(book.format || "").toLowerCase()] || "application/epub+zip",
        );
      },
    });

    return () => setFallbackContentProvider(null);
  }, []);

  return (
    <View pointerEvents="none" style={styles.host}>
      <ExtractorWebView ref={extractorRef} />
    </View>
  );
}

const styles = StyleSheet.create({
  host: {
    position: "absolute",
    left: -1000,
    top: -1000,
    width: 1,
    height: 1,
    opacity: 0,
  },
});
