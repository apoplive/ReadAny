import { Switch } from "@/components/ui/switch";
import { useAppStore } from "@/stores/app-store";
import { useCharacterLensStore } from "@readany/core/stores/character-lens-store";
import { ScanFace } from "lucide-react";
import { useTranslation } from "react-i18next";

export function CharacterLensSettingsSection() {
  const { t } = useTranslation();
  const enabled = useCharacterLensStore((state) => state.enabled);
  const bookSettings = useCharacterLensStore((state) => state.bookCharacterLensSettings);
  const setEnabled = useCharacterLensStore((state) => state.setEnabled);
  const setBookEnabled = useCharacterLensStore((state) => state.setBookEnabled);
  const clearBook = useCharacterLensStore((state) => state.clearBook);
  const appTabs = useAppStore((state) => state.tabs);
  const activeTabId = useAppStore((state) => state.activeTabId);
  const activeTab = appTabs.find((tab) => tab.id === activeTabId && tab.type === "reader");
  const bookId = activeTab?.bookId ?? null;
  const profileCount = useCharacterLensStore((state) =>
    bookId ? Object.keys(state.books[bookId]?.profiles ?? {}).length : 0,
  );
  const effectiveEnabled = bookId ? (bookSettings[bookId] ?? enabled) : enabled;

  return (
    <section className="rounded-lg bg-muted/60 p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-1.5 text-sm font-medium text-foreground">
            <ScanFace className="h-4 w-4" />
            {t("characterLens.title", "人物透镜")}
          </h2>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">
            {t(
              "characterLens.desc",
              "使用当前 AI 模型标记人物姓名，并以波浪线显示身份与此前出现章节。点击姓名可查看人物档案。",
            )}
          </p>
        </div>
        <Switch
          checked={effectiveEnabled}
          onCheckedChange={(checked) => {
            if (bookId) setBookEnabled(bookId, checked);
            else setEnabled(checked);
          }}
        />
      </div>
      <p className="mt-3 text-[11px] text-muted-foreground">
        {t("characterLens.aiHint", "分析章节时会调用“设置 → AI”中当前启用的模型与 API。")}
      </p>
      {bookId && profileCount > 0 && (
        <button
          type="button"
          className="mt-2 text-xs text-muted-foreground underline hover:text-foreground"
          onClick={() => clearBook(bookId)}
        >
          {t("characterLens.clear", "清除本书人物缓存")}
        </button>
      )}
    </section>
  );
}
