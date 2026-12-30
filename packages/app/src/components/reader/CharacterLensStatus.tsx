import { AlertTriangle, Check, Loader2, RotateCcw, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { CharacterLensAnalysisStatus } from "./FoliateViewer";

interface CharacterLensStatusProps {
  status: CharacterLensAnalysisStatus;
  onRetry: () => void;
  onClose: () => void;
}

export function CharacterLensStatus({ status, onRetry, onClose }: CharacterLensStatusProps) {
  const { t } = useTranslation();
  const progress = Math.max(0, Math.min(100, Math.round(status.progress)));

  return (
    <output
      aria-live="polite"
      className="pointer-events-auto absolute left-1/2 top-3 z-30 block w-[min(360px,calc(100%-2rem))] -translate-x-1/2 rounded-lg border border-border bg-background/95 px-3 py-2.5 shadow-lg backdrop-blur"
    >
      <div className="flex items-start gap-2.5">
        {status.phase === "analyzing" && (
          <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-primary" />
        )}
        {status.phase === "complete" && (
          <Check className="mt-0.5 h-4 w-4 shrink-0 text-green-600 dark:text-green-400" />
        )}
        {status.phase === "error" && (
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
        )}
        <div className="min-w-0 flex-1">
          {status.phase === "analyzing" && (
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium">
                {t("characterLens.analyzing", "人物透镜分析中…")}
              </span>
              <span className="text-[11px] tabular-nums text-muted-foreground">{progress}%</span>
            </div>
          )}
          {status.phase === "complete" && (
            <div className="text-xs font-medium">
              {status.annotationCount
                ? t(
                    "characterLens.complete",
                    "已识别 {{count}} 名人物，本章标记 {{annotations}} 处",
                    {
                      count: status.characterCount ?? 0,
                      annotations: status.annotationCount,
                    },
                  )
                : t("characterLens.completeNoMatch", "分析完成，本章未匹配到人物姓名")}
            </div>
          )}
          {status.phase === "error" && (
            <>
              <div className="text-xs font-medium text-destructive">
                {t("characterLens.failed", "人物透镜分析失败")}
              </div>
              {status.error && (
                <p className="mt-1 line-clamp-2 text-[11px] leading-4 text-muted-foreground">
                  {status.error}
                </p>
              )}
            </>
          )}
          {status.phase !== "error" && (
            <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  status.phase === "complete" ? "bg-green-600 dark:bg-green-500" : "bg-primary"
                }`}
                style={{ width: `${progress}%` }}
              />
            </div>
          )}
        </div>
        {status.phase === "error" ? (
          <button
            type="button"
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            title={t("characterLens.retry", "重试")}
            onClick={onRetry}
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
        ) : (
          <button
            type="button"
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            title={t("common.close", "关闭")}
            onClick={onClose}
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </output>
  );
}
