import type { DictionaryLookupResult } from "@readany/core";
import { BookOpen, Copy, Loader2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

interface DictionaryPopoverProps {
  query: string;
  result: DictionaryLookupResult | null;
  loading: boolean;
  position: { x: number; y: number };
  onClose: () => void;
}

export function DictionaryPopover({
  query,
  result,
  loading,
  position,
  onClose,
}: DictionaryPopoverProps) {
  const { t } = useTranslation();
  const popoverRef = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const left = Math.min(Math.max(position.x, 16), Math.max(16, window.innerWidth - 336));
  const top = Math.min(Math.max(position.y, 16), Math.max(16, window.innerHeight - 320));

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(event.target as Node)) onClose();
    };
    const onWindowBlur = () => onClose();
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onWindowBlur);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onWindowBlur);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [onClose]);

  const copyDefinition = async () => {
    if (!result) return;
    const text = result.entries.map((entry) => `${entry.word}\n${entry.definition}`).join("\n\n");
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div
      ref={popoverRef}
      className="fixed z-50 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-background shadow-xl"
      style={{ left, top }}
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <BookOpen className="h-4 w-4 shrink-0 text-primary" />
          <span className="truncate text-sm font-medium">{result?.matchedWord || query}</span>
        </div>
        <div className="flex items-center gap-1">
          {result && (
            <button
              type="button"
              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={() => void copyDefinition()}
              title={t("dictionary.copy", "复制释义")}
            >
              {copied ? <span className="text-[10px]">✓</span> : <Copy className="h-3.5 w-3.5" />}
            </button>
          )}
          <button
            type="button"
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={onClose}
            title={t("common.close", "关闭")}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
      <div className="max-h-72 overflow-y-auto px-4 py-3 text-sm leading-6">
        {loading ? (
          <div className="flex items-center gap-2 py-4 text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t("dictionary.searching", "正在查词…")}
          </div>
        ) : result ? (
          <div className="space-y-3">
            {result.entries.map((entry, index) => (
              <div key={`${entry.word}-${index}`}>
                <div className="mb-1 flex items-baseline gap-2">
                  <span className="font-semibold text-foreground">{entry.word}</span>
                  {entry.phonetic && (
                    <span className="font-mono text-xs text-muted-foreground">{entry.phonetic}</span>
                  )}
                </div>
                {entry.partOfSpeech && (
                  <span className="mr-2 text-xs italic text-primary">{entry.partOfSpeech}</span>
                )}
                <span className="whitespace-pre-wrap text-foreground/90">{entry.definition}</span>
              </div>
            ))}
          </div>
        ) : (
          <div className="py-4 text-muted-foreground">
            {t("dictionary.notFound", "导入的词典中没有找到“{{word}}”", { word: query })}
          </div>
        )}
      </div>
    </div>
  );
}
