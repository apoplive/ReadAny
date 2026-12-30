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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useLibraryStore } from "@/stores/library-store";
import { useBookSourceBrowser } from "@readany/core/hooks";
import {
  type BookSourceBook,
  type BookSourceDownload,
  BookSourceError,
  type BookSourceErrorReason,
} from "@readany/core/import/book-source";
import {
  ZLIBRARY_DEFAULT_URL,
  createZLibrarySourceAdapter,
  discoverZLibraryBaseUrl,
  resolveZLibraryBaseUrl,
} from "@readany/core/import/zlibrary-client";
import { getPlatformService } from "@readany/core/services/platform";
import { join, tempDir } from "@tauri-apps/api/path";
import { mkdir, remove, writeFile } from "@tauri-apps/plugin-fs";
import { ArrowLeft, BookOpen, Home, Loader2, LogOut, RefreshCw, Search, Wifi } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

const STORAGE_KEY = "readany_zlibrary_config_v1";

const LANGUAGES = [
  { value: "all", label: "全部语言" },
  { value: "chinese", label: "简体中文" },
  { value: "traditional chinese", label: "繁體中文" },
  { value: "english", label: "English" },
  { value: "japanese", label: "日本語" },
] as const;

const FORMATS = [
  { value: "all", label: "全部格式" },
  { value: "EPUB", label: "EPUB" },
  { value: "PDF", label: "PDF" },
  { value: "MOBI", label: "MOBI" },
  { value: "AZW3", label: "AZW3" },
  { value: "FB2", label: "FB2" },
  { value: "TXT", label: "TXT" },
] as const;

interface StoredConfig {
  baseUrl?: string;
  email?: string;
  userId?: string;
  userKey?: string;
  language?: string;
  format?: string;
}

function reasonMessage(
  t: ReturnType<typeof useTranslation>["t"],
  reason: BookSourceErrorReason,
): string {
  const messages: Record<BookSourceErrorReason, [string, string]> = {
    url: ["library.zlibrary.invalidUrl", "请输入有效的 Z-Library 站点地址。"],
    credentials: [
      "library.zlibrary.badCredentials",
      "登录失败，请检查账号密码或重新填写会话 Cookie。",
    ],
    permission: ["library.zlibrary.noPermission", "当前账号没有下载这本书的权限。"],
    quota: ["library.zlibrary.quota", "已达到今日下载上限，或下载服务器返回了限制页面。"],
    blocked: [
      "library.zlibrary.blocked",
      "当前站点要求浏览器验证。请更换可用站点，或在浏览器中完成验证后重试。",
    ],
    feed: ["library.zlibrary.badFeed", "站点返回了无法识别的数据，请稍后或更换站点重试。"],
    link: ["library.zlibrary.badLink", "未能获取有效的下载链接。"],
    download: ["library.zlibrary.badDownload", "下载内容不是有效的电子书文件。"],
    upload: ["library.zlibrary.badDownload", "下载内容不是有效的电子书文件。"],
    size: ["library.zlibrary.tooLarge", "文件超过 300 MB，无法通过应用直接导入。"],
    http: ["library.zlibrary.requestFailed", "请求失败，请检查网络、站点地址或稍后重试。"],
  };
  const message = messages[reason];
  return t(message[0], message[1]);
}

function parseStoredConfig(raw: string | null): StoredConfig {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" ? (value as StoredConfig) : {};
  } catch {
    return {};
  }
}

export function ZLibraryImportDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const importBooks = useLibraryStore((state) => state.importBooks);
  const [baseUrl, setBaseUrl] = useState(ZLIBRARY_DEFAULT_URL);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [userId, setUserId] = useState("");
  const [userKey, setUserKey] = useState("");
  const [language, setLanguage] = useState("all");
  const [format, setFormat] = useState("all");
  const [showSession, setShowSession] = useState(false);
  const [connected, setConnected] = useState(false);
  const [loadingSaved, setLoadingSaved] = useState(true);
  const [discovering, setDiscovering] = useState(false);
  const [autoConnecting, setAutoConnecting] = useState(false);
  const [manualConnecting, setManualConnecting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [imported, setImported] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const autoConnected = useRef(false);

  const {
    adapter,
    page,
    historyLength,
    busy: browsing,
    errorReason,
    connect: connectSource,
    open,
    search: searchSource,
    back,
    download,
    clearError,
    reset,
  } = useBookSourceBrowser();
  const busy = browsing || importing || discovering;
  const formControlsDisabled = importing || discovering;
  const connectDisabled = importing || discovering || manualConnecting;
  const displayedError = error || (errorReason ? reasonMessage(t, errorReason) : "");

  const persist = useCallback(async (next: StoredConfig) => {
    try {
      await getPlatformService().kvSetItem(STORAGE_KEY, JSON.stringify(next));
    } catch (cause) {
      console.warn("[ZLibrary] Failed to persist config:", cause);
    }
  }, []);

  const connectWith = useCallback(
    async (config: StoredConfig & { password?: string }) => {
      setError("");
      clearError();
      let nextBaseUrl = config.baseUrl?.trim() || ZLIBRARY_DEFAULT_URL;
      try {
        const resolvedBaseUrl = await resolveZLibraryBaseUrl(nextBaseUrl);
        if (resolvedBaseUrl !== nextBaseUrl) {
          nextBaseUrl = resolvedBaseUrl;
          setBaseUrl(resolvedBaseUrl);
        }
      } catch {
        // Let the connection request surface the final network error.
      }
      const nextEmail = config.email?.trim() || "";
      const nextUserId = config.userId?.trim() || "";
      const nextUserKey = config.userKey?.trim() || "";
      if (!nextUserId && (!nextEmail || !config.password)) {
        setError(
          t(
            "library.zlibrary.credentialsRequired",
            "请输入 Z-Library 邮箱和密码，或填写 userId 与 userKey 会话凭据。",
          ),
        );
        return false;
      }
      let connectedSession =
        nextUserId && nextUserKey ? { userId: nextUserId, userKey: nextUserKey } : undefined;
      const adapterInstance = createZLibrarySourceAdapter(
        {
          baseUrl: nextBaseUrl,
          email: nextEmail,
          password: config.password,
          userId: nextUserId || undefined,
          userKey: nextUserKey || undefined,
          onSession: (session) => {
            connectedSession = session;
            setUserId(session.userId);
            setUserKey(session.userKey);
            void persist({
              baseUrl: nextBaseUrl,
              email: nextEmail,
              userId: session.userId,
              userKey: session.userKey,
              language: config.language,
              format: config.format,
            });
          },
        },
        {
          language: config.language && config.language !== "all" ? config.language : undefined,
          extension: config.format && config.format !== "all" ? config.format : undefined,
        },
      );
      const ok = await connectSource(adapterInstance);
      if (ok) {
        setConnected(true);
        await persist({
          baseUrl: nextBaseUrl,
          email: nextEmail,
          userId: connectedSession?.userId,
          userKey: connectedSession?.userKey,
          language: config.language,
          format: config.format,
        });
      }
      return ok;
    },
    [clearError, connectSource, persist, t],
  );

  useEffect(() => {
    let cancelled = false;
    void getPlatformService()
      .kvGetItem(STORAGE_KEY)
      .then((raw) => {
        if (cancelled) return;
        const saved = parseStoredConfig(raw);
        const savedBaseUrl = saved.baseUrl || ZLIBRARY_DEFAULT_URL;
        const savedLanguage = saved.language || "all";
        const savedFormat = saved.format || "all";
        setBaseUrl(savedBaseUrl);
        setEmail(saved.email || "");
        setUserId(saved.userId || "");
        setUserKey(saved.userKey || "");
        setLanguage(savedLanguage);
        setFormat(savedFormat);
        if (!autoConnected.current && saved.userId && saved.userKey) {
          autoConnected.current = true;
          setAutoConnecting(true);
          void connectWith({
            ...saved,
            baseUrl: savedBaseUrl,
            language: savedLanguage,
            format: savedFormat,
          }).finally(() => setAutoConnecting(false));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingSaved(false);
      });
    return () => {
      cancelled = true;
    };
  }, [connectWith]);

  const handleConnect = () => {
    if (autoConnecting) {
      reset();
      setAutoConnecting(false);
    }
    setManualConnecting(true);
    void connectWith({ baseUrl, email, password, userId, userKey, language, format }).finally(() =>
      setManualConnecting(false),
    );
  };

  const handleDiscover = async () => {
    if (autoConnecting) {
      reset();
      setAutoConnecting(false);
    }
    setDiscovering(true);
    setError("");
    try {
      const discovered = await discoverZLibraryBaseUrl();
      setBaseUrl(discovered);
      toast.success(
        t("library.zlibrary.discovered", "已找到可用站点：{{url}}", { url: discovered }),
      );
    } catch (cause) {
      setError(reasonMessage(t, cause instanceof BookSourceError ? cause.reason : "http"));
    } finally {
      setDiscovering(false);
    }
  };

  const importAcquisition = async (book: BookSourceBook, acquisition: BookSourceDownload) => {
    if (importing) return;
    const key = `${book.id}:${acquisition.href}`;
    setImporting(true);
    setError("");
    const downloaded = await download(book, acquisition);
    let workspace = "";
    try {
      if (!downloaded) return;
      workspace = await join(await tempDir(), `readany-zlibrary-${Date.now()}`);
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
      setError(reasonMessage(t, cause instanceof BookSourceError ? cause.reason : "download"));
    } finally {
      if (workspace) await remove(workspace, { recursive: true }).catch(() => {});
      setImporting(false);
    }
  };

  const disconnect = () => {
    reset();
    setConnected(false);
    setImported(new Set());
    setQuery("");
    setPassword("");
    setError("");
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
          <DialogTitle>{t("library.zlibrary.title", "从 Z-Library 导入书籍")}</DialogTitle>
          <DialogDescription>
            {t(
              "library.zlibrary.description",
              "使用你自己的 Z-Library 账户搜索、浏览并下载合法的电子书到本地书库。ReadAny 不托管任何图书。",
            )}
          </DialogDescription>
        </DialogHeader>

        {loadingSaved ? (
          <div className="flex items-center justify-center py-10 text-sm text-muted-foreground">
            <Loader2 className="mr-2 size-4 animate-spin" />
            {t("library.zlibrary.loading", "正在读取登录信息…")}
          </div>
        ) : !connected ? (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-sm font-medium" htmlFor="zlibrary-base-url">
                {t("library.zlibrary.baseUrl", "Z-Library 站点地址")}
              </label>
              <div className="flex gap-2">
                <Input
                  id="zlibrary-base-url"
                  placeholder={ZLIBRARY_DEFAULT_URL}
                  value={baseUrl}
                  onChange={(event) => setBaseUrl(event.target.value)}
                  disabled={formControlsDisabled}
                />
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void handleDiscover()}
                  disabled={formControlsDisabled}
                >
                  {discovering ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Wifi className="size-4" />
                  )}
                  {t("library.zlibrary.discover", "自动查找")}
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-sm font-medium" htmlFor="zlibrary-email">
                  {t("library.zlibrary.email", "邮箱")}
                </label>
                <Input
                  id="zlibrary-email"
                  type="email"
                  autoComplete="username"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  disabled={formControlsDisabled}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium" htmlFor="zlibrary-password">
                  {t("library.zlibrary.password", "密码")}
                </label>
                <PasswordInput
                  id="zlibrary-password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  disabled={formControlsDisabled}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-sm font-medium" htmlFor="zlibrary-language">
                  {t("library.zlibrary.language", "搜索语言")}
                </label>
                <Select
                  value={language}
                  onValueChange={setLanguage}
                  disabled={formControlsDisabled}
                >
                  <SelectTrigger id="zlibrary-language">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {LANGUAGES.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <label className="text-sm font-medium" htmlFor="zlibrary-format">
                  {t("library.zlibrary.format", "搜索格式")}
                </label>
                <Select value={format} onValueChange={setFormat} disabled={formControlsDisabled}>
                  <SelectTrigger id="zlibrary-format">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {FORMATS.map((item) => (
                      <SelectItem key={item.value} value={item.value}>
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <button
              type="button"
              className="text-xs text-muted-foreground underline hover:text-foreground"
              onClick={() => setShowSession((value) => !value)}
            >
              {showSession
                ? t("library.zlibrary.hideSession", "收起会话凭据")
                : t("library.zlibrary.useSession", "使用浏览器会话 Cookie 登录（高级）")}
            </button>
            {showSession && (
              <div className="grid grid-cols-1 gap-3 rounded-lg bg-muted/60 p-3 sm:grid-cols-2">
                <Input
                  aria-label="remix_userid"
                  placeholder="remix_userid"
                  value={userId}
                  onChange={(event) => setUserId(event.target.value)}
                  disabled={formControlsDisabled}
                />
                <PasswordInput
                  aria-label="remix_userkey"
                  placeholder="remix_userkey"
                  value={userKey}
                  onChange={(event) => setUserKey(event.target.value)}
                  disabled={formControlsDisabled}
                />
                <p className="text-xs leading-5 text-muted-foreground sm:col-span-2">
                  {t(
                    "library.zlibrary.sessionHelp",
                    "在浏览器登录 Z-Library 后，从 Cookie 中复制这两个值。二者同时填写即可免密码登录。",
                  )}
                </p>
              </div>
            )}

            <p className="text-xs leading-5 text-muted-foreground">
              {t(
                "library.zlibrary.securityNotice",
                "密码仅用于本次登录，不会保存；登录成功后的会话凭据会保存在本机。请确认你有权下载所选择的内容。",
              )}
            </p>

            <Button
              type="button"
              className="w-full"
              onClick={handleConnect}
              disabled={connectDisabled}
            >
              {busy ? <Loader2 className="size-4 animate-spin" /> : <BookOpen className="size-4" />}
              {busy
                ? t("library.zlibrary.connecting", "正在连接…")
                : t("library.zlibrary.connect", "登录并打开书库")}
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              {historyLength > 0 && (
                <Button type="button" size="sm" variant="outline" onClick={back} disabled={busy}>
                  <ArrowLeft className="size-4" />
                  {t("library.opds.back", "返回")}
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void open(adapter?.defaultHref ?? "zlibrary://root")}
                disabled={busy}
              >
                <Home className="size-4" />
                {t("library.zlibrary.home", "书库首页")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => void open("zlibrary://popular")}
                disabled={busy}
              >
                <RefreshCw className="size-4" />
                {t("library.zlibrary.popular", "热门")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="ml-auto"
                onClick={disconnect}
                disabled={busy}
              >
                <LogOut className="size-4" />
                {t("library.zlibrary.changeAccount", "更换账号")}
              </Button>
            </div>

            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                clearError();
                setError("");
                void searchSource(query);
              }}
            >
              <Input
                aria-label={t("library.opds.search", "搜索书库")}
                placeholder={t("library.zlibrary.searchPlaceholder", "书名、作者或 ISBN")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                disabled={busy}
              />
              <Button type="submit" disabled={busy || !adapter}>
                <Search className="size-4" />
                {t("library.zlibrary.search", "搜索")}
              </Button>
            </form>

            {page && (
              <>
                <div className="flex items-center justify-between gap-3">
                  <h3 className="truncate font-semibold">{page.title || "Z-Library"}</h3>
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
                      onClick={() => {
                        clearError();
                        setError("");
                        void open(link.href);
                      }}
                      disabled={busy}
                    >
                      <span>{link.title}</span>
                      <span className="text-muted-foreground">›</span>
                    </button>
                  ))}
                  {page.books.length === 0 && page.navigation.length === 0 && (
                    <p className="py-6 text-center text-sm text-muted-foreground">
                      {t("library.zlibrary.empty", "没有找到可导入的电子书。")}
                    </p>
                  )}
                  {page.books.map((book) => (
                    <div key={book.id} className="rounded-lg border p-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="break-words font-medium">{book.title}</div>
                          <div className="mt-0.5 break-words text-sm text-muted-foreground">
                            {book.author || t("library.calibre.unknownAuthor", "未知作者")}
                            {book.language ? ` · ${book.language}` : ""}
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
                                onClick={() => void importAcquisition(book, acquisition)}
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
                    onClick={() => {
                      clearError();
                      setError("");
                      void open(page.next ?? "");
                    }}
                  >
                    {t("library.opds.next", "下一页")}
                  </Button>
                )}
              </>
            )}
          </div>
        )}

        {busy && (
          <output className="text-sm text-muted-foreground">
            {importing
              ? t("library.importing", "正在导入…")
              : t("library.opds.working", "正在处理，请稍候…")}
          </output>
        )}
        {displayedError && (
          <p role="alert" className="text-sm text-destructive">
            {displayedError}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
