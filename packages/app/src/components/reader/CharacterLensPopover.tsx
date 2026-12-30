import type { CharacterLensProfile } from "@readany/core/types";
import { MapPin, UserRound, X } from "lucide-react";
import { useTranslation } from "react-i18next";

interface CharacterLensPopoverProps {
  profile: CharacterLensProfile;
  onNavigate: (chapterIndex: number, cfi?: string) => void;
  onClose: () => void;
}

export function CharacterLensPopover({
  profile,
  onNavigate,
  onClose,
}: CharacterLensPopoverProps) {
  const { t } = useTranslation();
  return (
    <div className="fixed left-1/2 top-24 z-50 w-80 max-w-[calc(100vw-2rem)] -translate-x-1/2 rounded-xl border border-border bg-background shadow-xl">
      <div className="flex items-start justify-between gap-3 border-b border-border px-4 py-3">
        <div className="flex min-w-0 items-start gap-2">
          <UserRound className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">{profile.name}</div>
            {profile.aliases.length > 0 && (
              <div className="truncate text-[11px] text-muted-foreground">
                {profile.aliases.join(" · ")}
              </div>
            )}
          </div>
        </div>
        <button
          type="button"
          className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="max-h-80 overflow-y-auto px-4 py-3">
        <p className="whitespace-pre-wrap text-sm leading-6 text-foreground">
          {profile.identity || t("characterLens.noIdentity", "AI 尚未生成身份说明")}
        </p>
        <div className="mt-4 border-t border-border/70 pt-3">
          <div className="mb-2 text-xs font-medium text-muted-foreground">
            {t("characterLens.appearances", "出现章节")}
          </div>
          {profile.appearances.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t("characterLens.noAppearances", "暂无章节记录")}
            </p>
          ) : (
            <div className="space-y-1">
              {profile.appearances.map((appearance) => (
                <button
                  key={appearance.chapterIndex}
                  type="button"
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground hover:bg-muted"
                  onClick={() => onNavigate(appearance.chapterIndex, appearance.cfi)}
                >
                  <MapPin className="h-3.5 w-3.5 shrink-0 text-primary" />
                  <span className="truncate">{appearance.chapterTitle}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
