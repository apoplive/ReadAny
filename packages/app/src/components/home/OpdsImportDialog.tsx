import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { useLibraryStore } from "@/stores/library-store";
import { useBookSourceBrowser } from "@readany/core/hooks";
import {
  type BookSourceBook,
  type BookSourceDownload,
  BookSourceError,
  type BookSourceErrorReason,
  createOpdsSourceAdapter,
  toBookSourceError,
} from "@readany/core/import/book-source";
import {
  WENKU8_SOURCE_URL,
  createLightNovelSourceAdapter,
} from "@readany/core/import/light-novel-source";
import { OPDS_PRESETS, downloadBookFromUrl } from "@readany/core/import/opds-client";
import { useOpdsSourceStore } from "@readany/core/stores/opds-source-store";
import { join, tempDir } from "@tauri-apps/api/path";
import { mkdir, remove, writeFile } from "@tauri-apps/plugin-fs";
import { ArrowLeft, BookOpen, Globe, Link2, Loader2, Save, Search, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

type Mode = "catalog" | "url";

function reasonMessage(
  t: ReturnType<typeof useTranslation>["t"],
  reason: BookSourceErrorReason,
  lightNovel = false,
): string {
  const messages: Record<string, [string, string]> = {
    url: ["library.opds.invalidUrl", "请输入有效的 HTTP(S) 书库或文件地址。"],
    credentials: ["library.opds.badCredentials", "书库拒绝登录，请检查账号和密码。"],
    permission: ["library.opds.noPermission", "当前账号没有下载这本书的权限。"],
    feed: lightNovel
      ? ["library.lightNovel.badFeed", "该地址没有返回有效的轻小说目录。"]
      : ["library.opds.badFeed", "该地址没有返回有效的 OPDS 书目。"],
    link: ["library.opds.badLink", "书目中包含不受支持的链接。"],
    download: ["library.opds.badDownload", "下载内容不是有效的 EPUB 或 PDF 文件。"],
    upload: ["library.calibre.uploadFailed", "服务器拒绝了上传，请检查文件格式和账号上传权限。"],
    size: ["library.opds.tooLarge", "文件超过 300 MB，无法通过应用直接导入。"],
    blocked: [
      "library.opds.blocked",
      "站点要求完成浏览器验证或暂时阻止了应用访问，请稍后重试或更换书源。",
    ],
    http: ["library.opds.requestFailed", "请求失败，请检查网络或稍后重试。"],
  };
  const message = messages[reason] ?? messages.http;
  return t(message[0], message[1]);
}

function errorMessage(
  t: ReturnType<typeof useTranslation>["t"],
  error: unknown,
  lightNovel = false,
): string {
  return reasonMessage(t, toBookSourceError(error).reason, lightNovel);
}

export function OpdsImportDialog({ onClose }: { onClose: () => void }) {
  return <CatalogImportDialog onClose={onClose} kind="opds" />;
}

export function LightNovelImportDialog({ onClose }: { onClose: () => void }) {
  return <CatalogImportDialog onClose={onClose} kind="light-novel" />;
}

function CatalogImportDialog({
  onClose,
  kind,
}: {
  onClose: () => void;
  kind: "opds" | "light-novel";
}) {
  const { t } = useTranslation();
  const isLightNovel = kind === "light-novel";
  const importBooks = useLibraryStore((state) => state.importBooks);
  const savedSources = useOpdsSourceStore((state) => state.sources);
  const addSavedSource = useOpdsSourceStore((state) => state.addSource);
  const updateSavedSource = useOpdsSourceStore((state) => state.updateSource);
  const removeSavedSource = useOpdsSourceStore((state) => state.removeSource);
  const [mode, setMode] = useState<Mode>("catalog");
  const [sourceId, setSourceId] = useState(isLightNovel ? "" : OPDS_PRESETS[0].id);
  const [sourceName, setSourceName] = useState(
    isLightNovel ? t("library.lightNovel.defaultSourceName", "轻小说文库") : OPDS_PRESETS[0].title,
  );
  const [address, setAddress] = useState(isLightNovel ? WENKU8_SOURCE_URL : OPDS_PRESETS[0].url);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState<Set<string>>(new Set());
  const [downloadChoices, setDownloadChoices] = useState<{
    book: BookSourceBook;
    downloads: BookSourceDownload[];
  } | null>(null);
  const [directUrl, setDirectUrl] = useState("");
  const [directBusy, setDirectBusy] = useState(false);
  const autoConnected = useRef(false);
  const preset = OPDS_PRESETS.find((item) => item.id === sourceId);
  const matchingSavedSources = savedSources.filter((source) => source.kind === kind);
  const savedSource = matchingSavedSources.find((source) => source.id === sourceId);
  const {
    page,
    historyLength,
    busy: browsing,
    errorReason,
    connect: connectSource,
    open,
    search: searchSource,
    back,
    download,
    getDownloadOptions,
    clearError,
    reset,
  } = useBookSourceBrowser();
  const busy = browsing || importing || directBusy;
  const displayedError = error || (errorReason ? reasonMessage(t, errorReason, isLightNovel) : "");

  const chooseSource = (id: string) => {
    setSourceId(id);
    reset();
    setError("");
    setQuery("");
    const nextPreset = OPDS_PRESETS.find((item) => item.id === id);
    const nextSaved = savedSources.find((source) => source.id === id);
    setSourceName(nextSaved?.name ?? nextPreset?.title ?? "");
    setAddress(nextSaved?.url ?? nextPreset?.url ?? "");
    setUsername(nextSaved?.username ?? "");
    setPassword(nextSaved?.password ?? "");
  };

  const saveSource = () => {
    const name = sourceName.trim();
    const url = address.trim();
    if (!name || !url) return;
    const id = savedSource
      ? savedSource.id
      : addSavedSource({
          name,
          url,
          username: username.trim() || undefined,
          password: password || undefined,
          kind,
        });
    if (savedSource) {
      updateSavedSource(id, {
        name,
        url,
        username: username.trim() || undefined,
        password: password || undefined,
        kind,
      });
    }
    setSourceId(id);
    toast.success(t("library.opds.sourceSaved", "书库已保存"));
  };

  const deleteSavedSource = (id: string) => {
    removeSavedSource(id);
    if (sourceId === id) {
      reset();
      setError("");
      setQuery("");
      if (isLightNovel) {
        setSourceId("");
        setSourceName("");
        setAddress(WENKU8_SOURCE_URL);
      } else {
        setSourceId(OPDS_PRESETS[0].id);
        setSourceName(OPDS_PRESETS[0].title);
        setAddress(OPDS_PRESETS[0].url);
      }
      setUsername("");
      setPassword("");
    }
  };

  const connect = () => {
    setError("");
    void connectSource(
      isLightNovel
        ? createLightNovelSourceAdapter(address, username.trim(), password)
        : createOpdsSourceAdapter(address, username.trim(), password, preset?.searchTemplate),
    );
  };

  useEffect(() => {
    if (!isLightNovel || autoConnected.current) return;
    autoConnected.current = true;
    void connectSource(createLightNovelSourceAdapter(WENKU8_SOURCE_URL));
  }, [connectSource, isLightNovel]);

  const restartSource = () => {
    reset();
    setError("");
    setQuery("");
    setUsername("");
    setPassword("");
    if (isLightNovel) {
      setAddress(WENKU8_SOURCE_URL);
      setSourceId("");
      setSourceName(t("library.lightNovel.defaultSourceName", "轻小说文库"));
    } else {
      chooseSource(sourceId);
    }
  };

  const openHref = (href: string, keepHistory = true) => {
    clearError();
    void open(href, keepHistory);
  };

  const search = () => {
    clearError();
    void searchSource(query);
  };

  const goBack = () => {
    clearError();
    back();
  };

  const importAcquisition = async (book: BookSourceBook, acquisition: BookSourceDownload) => {
    if (importing) return;
    const key = `${book.id}:${acquisition.href}`;
    setImporting(true);
    setError("");
    let workspace = "";
    try {
      const downloaded = await download(book, acquisition);
      if (!downloaded) return;
      workspace = await join(await tempDir(), `readany-opds-${Date.now()}`);
      await mkdir(workspace, { recursive: true });
      const filePath = await join(workspace, downloaded.filename);
      await writeFile(filePath, downloaded.bytes);
      const result = await importBooks([filePath]);
      if (result.failures.length > 0 && result.imported.length === 0) {
        throw new BookSourceError("download");
      }
      setImported((previous) => new Set(previous).add(key));
      toast.success(
        t("library.importResultSummary", {
          imported: result.imported.length,
          skipped: result.skippedDuplicates.length,
          failed: result.failures.length,
        }),
      );
    } catch (cause) {
      console.warn("[OPDS] Book source download or import failed", {
        source: isLightNovel ? "light-novel" : "opds",
        book: book.title,
        format: acquisition.format,
        cause,
      });
      setError(errorMessage(t, cause, isLightNovel));
    } finally {
      if (workspace) await remove(workspace, { recursive: true }).catch(() => {});
      setImporting(false);
    }
  };

  const prepareDownload = async (book: BookSourceBook, acquisition: BookSourceDownload) => {
    if (importing) return;
    const choices = await getDownloadOptions(book, acquisition);
    if (choices === null) return;
    if (choices.length === 0) {
      await importAcquisition(book, acquisition);
      return;
    }
    setDownloadChoices({ book, downloads: choices });
  };

  const importDirectUrl = async () => {
    if (!directUrl.trim() || directBusy) return;
    setDirectBusy(true);
    setError("");
    let workspace = "";
    try {
      const downloaded = await downloadBookFromUrl(directUrl);
      workspace = await join(await tempDir(), `readany-url-${Date.now()}`);
      await mkdir(workspace, { recursive: true });
      const filePath = await join(workspace, downloaded.filename);
      await writeFile(filePath, downloaded.bytes);
      const result = await importBooks([filePath]);
      if (result.failures.length > 0 && result.imported.length === 0) {
        throw new BookSourceError("download");
      }
      setDirectUrl("");
      toast.success(
        t("library.importResultSummary", {
          imported: result.imported.length,
          skipped: result.skippedDuplicates.length,
          failed: result.failures.length,
        }),
      );
    } catch (cause) {
      setError(errorMessage(t, cause, isLightNovel));
    } finally {
      if (workspace) await remove(workspace, { recursive: true }).catch(() => {});
      setDirectBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {isLightNovel
              ? t("library.lightNovel.title", "轻小说书源导入")
              : t("library.opds.title", "OPDS 公共书库与直链导入")}
          </DialogTitle>
          <DialogDescription>
            {isLightNovel
              ? t(
                  "library.lightNovel.description",
                  "默认使用 LightNovelReader 同源的轻小说文库，可直接浏览、搜索并下载 EPUB；也可填写自定义目录服务。",
                )
              : t(
                  "library.opds.description",
                  "浏览公开或自托管的 OPDS 目录，或导入你有权下载的 EPUB/PDF 文件。",
                )}
          </DialogDescription>
        </DialogHeader>

        {!isLightNovel && (
          <div className="flex gap-2 rounded-lg bg-muted p-1">
            <Button
              type="button"
              size="sm"
              variant={mode === "catalog" ? "default" : "ghost"}
              className="flex-1"
              onClick={() => setMode("catalog")}
            >
              <Globe className="size-4" />
              {t("library.opds.catalogTab", "OPDS 书库")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant={mode === "url" ? "default" : "ghost"}
              className="flex-1"
              onClick={() => setMode("url")}
            >
              <Link2 className="size-4" />
              {t("library.opds.urlTab", "EPUB/PDF URL")}
            </Button>
          </div>
        )}

        {!isLightNovel && mode === "url" ? (
          <div className="space-y-3">
            <div className="flex gap-2">
              <Input
                aria-label={t("library.opds.directUrl", "EPUB 或 PDF 文件 URL")}
                placeholder="https://example.org/book.epub"
                value={directUrl}
                onChange={(event) => setDirectUrl(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void importDirectUrl();
                }}
                disabled={directBusy}
              />
              <Button
                type="button"
                onClick={() => void importDirectUrl()}
                disabled={directBusy || !directUrl.trim()}
              >
                {directBusy ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <BookOpen className="size-4" />
                )}
                {t("library.opds.importUrl", "下载并导入")}
              </Button>
            </div>
            <p className="text-xs leading-5 text-muted-foreground">
              {t(
                "library.opds.legalNotice",
                "仅支持 HTTP(S) 直链。请确认你有权下载和使用该文件；ReadAny 只保存到本地书库。",
              )}
            </p>
          </div>
        ) : !page ? (
          <div className="space-y-3">
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {!isLightNovel &&
                OPDS_PRESETS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={`rounded-lg border p-3 text-left transition-colors ${
                      sourceId === item.id ? "border-primary bg-primary/5" : "hover:bg-muted/60"
                    }`}
                    onClick={() => chooseSource(item.id)}
                    disabled={busy}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium">{item.title}</span>
                      {item.authRequired && (
                        <Badge variant="secondary">{t("library.opds.member", "会员")}</Badge>
                      )}
                    </div>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">
                      {item.description}
                    </p>
                  </button>
                ))}
              {!isLightNovel && (
                <button
                  type="button"
                  className={`rounded-lg border p-3 text-left transition-colors ${
                    sourceId === "custom" ? "border-primary bg-primary/5" : "hover:bg-muted/60"
                  }`}
                  onClick={() => chooseSource("custom")}
                  disabled={busy}
                >
                  <span className="font-medium">
                    {t("library.opds.customSource", "自定义 OPDS 书库")}
                  </span>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">
                    {t(
                      "library.opds.customSourceDesc",
                      "连接学校、机构或个人运营的合法 OPDS 目录。",
                    )}
                  </p>
                </button>
              )}
              {matchingSavedSources.map((source) => (
                <div key={source.id} className="relative">
                  <button
                    type="button"
                    className={`w-full rounded-lg border p-3 pr-10 text-left transition-colors ${
                      sourceId === source.id ? "border-primary bg-primary/5" : "hover:bg-muted/60"
                    }`}
                    onClick={() => chooseSource(source.id)}
                    disabled={busy}
                  >
                    <span className="block truncate font-medium">{source.name}</span>
                    <span className="mt-1 block truncate text-xs text-muted-foreground">
                      {source.url}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="absolute right-2 top-2 rounded p-1 text-muted-foreground hover:bg-muted hover:text-destructive"
                    onClick={() => deleteSavedSource(source.id)}
                    disabled={busy}
                    title={t("library.opds.deleteSource", "删除书库")}
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                </div>
              ))}
            </div>
            <Input
              aria-label={t("library.opds.sourceName", "书库名称")}
              placeholder={t("library.opds.sourceName", "书库名称")}
              value={sourceName}
              onChange={(event) => setSourceName(event.target.value)}
              disabled={busy}
            />
            <Input
              aria-label={
                isLightNovel
                  ? t("library.lightNovel.catalogUrl", "轻小说书源或 JSON 目录 URL")
                  : t("library.opds.catalogUrl", "OPDS 目录 URL")
              }
              placeholder={isLightNovel ? WENKU8_SOURCE_URL : "https://example.org/opds"}
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && address.trim()) connect();
              }}
              disabled={busy}
            />
            {((isLightNovel && address.trim() !== WENKU8_SOURCE_URL) ||
              preset?.authRequired ||
              sourceId === "custom" ||
              Boolean(savedSource)) && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Input
                  aria-label={t("library.opds.username", "用户名（可选）")}
                  placeholder={t("library.opds.username", "用户名（可选）")}
                  autoComplete="username"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                  disabled={busy}
                />
                {!preset?.usernameOnly && (
                  <PasswordInput
                    aria-label={t("library.opds.password", "密码（可选）")}
                    placeholder={t("library.opds.password", "密码（可选）")}
                    autoComplete="current-password"
                    value={password}
                    onChange={(event) => setPassword(event.target.value)}
                    disabled={busy}
                  />
                )}
              </div>
            )}
            {preset?.authRequired && (
              <p className="text-xs leading-5 text-muted-foreground">
                {t(
                  "library.opds.standardEbooksHint",
                  "Standard Ebooks 完整目录面向 Patrons Circle 会员；请使用会员邮箱登录，密码留空。",
                )}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={connect} disabled={busy || !address.trim()}>
                {busy && <Loader2 className="size-4 animate-spin" />}
                {isLightNovel
                  ? t("library.lightNovel.openCatalog", "打开轻小说书源")
                  : t("library.opds.openCatalog", "打开书库")}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={saveSource}
                disabled={busy || !sourceName.trim() || !address.trim()}
              >
                <Save className="size-4" />
                {savedSource ? t("common.save", "保存") : t("library.opds.saveSource", "保存书库")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={goBack}
                disabled={busy || historyLength === 0}
              >
                <ArrowLeft className="size-4" />
                {t("library.opds.back", "返回")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={restartSource}
                disabled={busy}
              >
                {t("library.opds.switchSource", "更换书库")}
              </Button>
              <form
                className="ml-auto flex min-w-[220px] flex-1 gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  search();
                }}
              >
                <Input
                  aria-label={t("library.opds.search", "搜索书库")}
                  placeholder={t("library.opds.search", "搜索书库")}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  disabled={busy}
                />
                <Button type="submit" size="icon" variant="outline" disabled={busy}>
                  <Search className="size-4" />
                </Button>
              </form>
            </div>

            <div className="flex items-center justify-between gap-3">
              <h3 className="truncate font-semibold">
                {page.title ||
                  preset?.title ||
                  savedSource?.name ||
                  (isLightNovel
                    ? t("library.lightNovel.catalog", "轻小说目录")
                    : t("library.opds.catalog", "OPDS 目录"))}
              </h3>
              <span className="shrink-0 text-xs text-muted-foreground">
                {t("library.opds.bookCount", "{{count}} 本可导入", {
                  count: page.books.length,
                })}
              </span>
            </div>

            <div className="max-h-[48vh] space-y-2 overflow-auto pr-1">
              {page.navigation.map((link) => (
                <button
                  key={link.href}
                  type="button"
                  className="flex w-full items-center justify-between rounded-md border px-3 py-2 text-left text-sm hover:bg-muted/60"
                  onClick={() => openHref(link.href)}
                  disabled={busy}
                >
                  <span>{link.title}</span>
                  <span className="text-muted-foreground">›</span>
                </button>
              ))}
              {page.books.length === 0 && page.navigation.length === 0 && (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  {t("library.opds.empty", "此目录没有可导入的 EPUB 或 PDF。")}
                </p>
              )}
              {page.books.map((book) => (
                <div key={book.id} className="rounded-lg border p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="break-words font-medium">{book.title}</div>
                      <div className="mt-0.5 break-words text-sm text-muted-foreground">
                        {book.author || t("library.calibre.unknownAuthor", "未知作者")}
                      </div>
                      {book.summary && (
                        <p className="mt-2 line-clamp-2 text-xs leading-5 text-muted-foreground">
                          {book.summary}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 flex-wrap justify-end gap-1.5">
                      {book.downloads.map((acquisition) => {
                        const key = `${book.id}:${acquisition.href}`;
                        return (
                          <Button
                            key={key}
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy || imported.has(key)}
                            onClick={() => void prepareDownload(book, acquisition)}
                          >
                            {imported.has(key)
                              ? t("library.opds.added", "已导入")
                              : acquisition.format.toUpperCase()}
                          </Button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ))}
            </div>
            {page.next && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => openHref(page.next ?? "")}
              >
                {t("library.opds.next", "下一页")}
              </Button>
            )}
          </div>
        )}

        {(busy || directBusy) && (
          <output className="text-sm text-muted-foreground">
            {t("library.opds.working", "正在处理，请稍候…")}
          </output>
        )}
        {displayedError && (
          <p role="alert" className="text-sm text-destructive">
            {displayedError}
          </p>
        )}

        <Dialog
          open={downloadChoices !== null}
          onOpenChange={(open) => {
            if (!open) setDownloadChoices(null);
          }}
        >
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>
                {t("library.lightNovel.chooseDownload", "选择下载范围")}
              </DialogTitle>
              <DialogDescription>{downloadChoices?.book.title}</DialogDescription>
            </DialogHeader>
            <div className="max-h-[55vh] space-y-2 overflow-auto pr-1">
              {downloadChoices?.downloads.map((choice, index) => (
                <Button
                  key={choice.id}
                  type="button"
                  variant={index === 0 ? "default" : "outline"}
                  className="h-auto w-full justify-start whitespace-normal py-3 text-left"
                  disabled={busy}
                  onClick={() => {
                    const book = downloadChoices.book;
                    setDownloadChoices(null);
                    void importAcquisition(book, choice);
                  }}
                >
                  {choice.title || choice.format.toUpperCase()}
                </Button>
              ))}
            </div>
          </DialogContent>
        </Dialog>
      </DialogContent>
    </Dialog>
  );
}
