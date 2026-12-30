import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { useAppStore } from "@/stores/app-store";
import {
  getPlatformService,
  installDictionaryFiles,
  removeInstalledDictionary,
  type WordLensLevel,
} from "@readany/core";
import { useDictionaryStore } from "@readany/core/stores/dictionary-store";
import { BookOpen, Loader2, Trash2, Upload } from "lucide-react";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";

function getFileName(path: string): string {
  const clean = path.split(/[?#]/)[0].replace(/\\/g, "/");
  const name = clean.slice(clean.lastIndexOf("/") + 1);
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

export function DictionarySettingsSection() {
  const { t } = useTranslation();
  const dictionaries = useDictionaryStore((s) => s.dictionaries);
  const wordLensEnabled = useDictionaryStore((s) => s.wordLensEnabled);
  const wordLensLevel = useDictionaryStore((s) => s.wordLensLevel);
  const bookWordLensSettings = useDictionaryStore((s) => s.bookWordLensSettings);
  const setWordLensEnabled = useDictionaryStore((s) => s.setWordLensEnabled);
  const setWordLensLevel = useDictionaryStore((s) => s.setWordLensLevel);
  const setBookWordLens = useDictionaryStore((s) => s.setBookWordLens);
  const appTabs = useAppStore((s) => s.tabs);
  const activeTabId = useAppStore((s) => s.activeTabId);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const activeTab = appTabs.find((tab) => tab.id === activeTabId && tab.type === "reader");
  const currentBookId = activeTab?.bookId ?? null;
  const enabledForBook = currentBookId
    ? (bookWordLensSettings[currentBookId] ?? wordLensEnabled)
    : wordLensEnabled;

  const handleImport = useCallback(async () => {
    setMessage(null);
    setImporting(true);
    try {
      const platform = getPlatformService();
      const picked = await platform.pickFile({
        multiple: true,
        filters: [
          {
            name: t("dictionary.fileFilter", "词典文件"),
            extensions: ["ifo", "idx", "dict", "dz", "syn", "json", "tsv", "txt"],
          },
        ],
      });
      if (!picked) return;
      const paths = Array.isArray(picked) ? picked : [picked];
      const files = await Promise.all(
        paths.map(async (path) => ({
          name: getFileName(path),
          data: await platform.readFile(path),
        })),
      );
      const installed = await installDictionaryFiles(files);
      setMessage(
        t("dictionary.imported", "已导入 {{count}} 部词典：{{names}}", {
          count: installed.length,
          names: installed.map((item) => item.name).join("、"),
        }),
      );
    } catch (error) {
      console.error("[Dictionary] Import failed:", error);
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setImporting(false);
    }
  }, [t]);

  const handleRemove = useCallback(async (id: string) => {
    try {
      await removeInstalledDictionary(id);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    }
  }, []);

  return (
    <section className="rounded-lg bg-muted/60 p-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-1.5 text-sm font-medium text-foreground">
            <BookOpen className="h-4 w-4" />
            {t("dictionary.title", "词典与单词透镜")}
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {t(
              "dictionary.desc",
              "导入合法词典后在难词上方显示简短释义，点击词语可查看完整释义。",
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleImport()}
          disabled={importing}
          className="flex shrink-0 items-center gap-1 rounded-md bg-primary px-2.5 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
        >
          {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
          {t("dictionary.import", "导入")}
        </button>
      </div>

      <p className="mb-3 text-[11px] leading-5 text-muted-foreground">
        {t(
          "dictionary.formats",
          "支持 StarDict（请同时选择同名 .ifo、.idx、.dict/.dict.dz，可为 .syn）、JSON 与 TSV/TXT。",
        )}
      </p>

      {dictionaries.length === 0 ? (
        <div className="rounded-md border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
          {t("dictionary.empty", "尚未导入词典")}
        </div>
      ) : (
        <div className="space-y-1.5">
          {dictionaries.map((dictionary) => (
            <div
              key={dictionary.id}
              className="flex items-center justify-between rounded-md border border-border bg-background px-3 py-2"
            >
              <div className="min-w-0">
                <div className="truncate text-sm text-foreground">{dictionary.name}</div>
                <div className="text-[11px] text-muted-foreground">
                  {dictionary.entryCount.toLocaleString()} {t("dictionary.entries", "词条")} ·{" "}
                  {dictionary.format.toUpperCase()}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleRemove(dictionary.id)}
                className="rounded p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                title={t("common.delete", "删除")}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="mt-4 space-y-3 border-t border-border/70 pt-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-sm text-foreground">{t("dictionary.wordLens", "启用单词透镜")}</div>
            <div className="text-[11px] text-muted-foreground">
              {currentBookId
                ? t("dictionary.bookToggle", "仅对当前书籍生效")
                : t("dictionary.globalToggle", "作为所有书籍的默认设置")}
            </div>
          </div>
          <Switch
            checked={enabledForBook}
            disabled={dictionaries.length === 0}
            onCheckedChange={(checked) => {
              if (currentBookId) setBookWordLens(currentBookId, checked);
              else setWordLensEnabled(checked);
            }}
          />
        </div>
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-sm text-foreground">{t("dictionary.level", "提示密度")}</div>
            <div className="text-[11px] text-muted-foreground">
              {t("dictionary.levelDesc", "A1 显示更多提示，C2 仅显示高难词")}
            </div>
          </div>
          <Select value={wordLensLevel} onValueChange={(value) => setWordLensLevel(value as WordLensLevel)}>
            <SelectTrigger className="w-[96px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(["A1", "A2", "B1", "B2", "C1", "C2"] as const).map((level) => (
                <SelectItem key={level} value={level}>
                  {level}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {message && <p className="mt-3 text-xs text-muted-foreground">{message}</p>}
    </section>
  );
}
