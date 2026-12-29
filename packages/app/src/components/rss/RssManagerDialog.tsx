/**
 * RssManagerDialog — desktop RSS subscription management surface.
 *
 * Lists subscribed feeds (add URL, import/export OPML, refresh one / all,
 * unsubscribe) and shows each feed's fetched articles with their status.
 * Feed articles are emitted into the library as EPUB books under the reserved
 * "rss" group; opening a feed jumps the library to that group.
 */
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
import { Switch } from "@/components/ui/switch";
import { useLibraryStore } from "@/stores/library-store";
import { useRssStore } from "@/stores/rss-store";
import { cn, getPlatformService } from "@readany/core";
import { RSS_GROUP_ID, RSS_GROUP_NAME, type RssArticle, type RssFeed } from "@readany/core";
import {
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  Loader2,
  Plus,
  RefreshCw,
  Rss,
  Trash2,
  Upload,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

interface RssManagerDialogProps {
  open: boolean;
  onClose: () => void;
}

const DEFAULT_ARTICLE_LIMIT = 20;

function formatTime(timestamp?: number): string {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

function statusVariant(status: RssArticle["status"]): "default" | "secondary" | "destructive" {
  if (status === "fetched") return "default";
  if (status === "failed") return "destructive";
  return "secondary";
}

export function RssManagerDialog({ open, onClose }: RssManagerDialogProps) {
  const { t } = useTranslation();
  const setActiveGroupId = useLibraryStore((s) => s.setActiveGroupId);

  const feeds = useRssStore((s) => s.feeds);
  const articlesByFeed = useRssStore((s) => s.articlesByFeed);
  const isLoaded = useRssStore((s) => s.isLoaded);
  const isLoading = useRssStore((s) => s.isLoading);
  const refreshing = useRssStore((s) => s.refreshing);
  const load = useRssStore((s) => s.load);
  const addFeed = useRssStore((s) => s.addFeed);
  const removeFeed = useRssStore((s) => s.removeFeed);
  const refreshFeed = useRssStore((s) => s.refreshFeed);
  const refreshAll = useRssStore((s) => s.refreshAll);
  const loadArticles = useRssStore((s) => s.loadArticles);
  const importOpml = useRssStore((s) => s.importOpml);
  const exportOpml = useRssStore((s) => s.exportOpml);

  const [newUrl, setNewUrl] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [fetchFullText, setFetchFullText] = useState(false);
  const [articleLimit, setArticleLimit] = useState<number>(DEFAULT_ARTICLE_LIMIT);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [pendingRemove, setPendingRemove] = useState<string | null>(null);

  const isRefreshingAll = refreshing.includes("__all__");

  useEffect(() => {
    if (open && !isLoaded) {
      void load();
    }
  }, [open, isLoaded, load]);

  const handleAdd = useCallback(async () => {
    const url = newUrl.trim();
    if (!url || adding) return;
    setAdding(true);
    try {
      const feed = await addFeed({
        url,
        title: newTitle.trim() || undefined,
        fetchFullText,
        articleLimit,
      });
      toast.success(feed.title);
      setNewUrl("");
      setNewTitle("");
      void refreshFeed(feed.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setAdding(false);
    }
  }, [addFeed, adding, articleLimit, fetchFullText, newTitle, newUrl, refreshFeed]);

  const handleImport = useCallback(async () => {
    if (importing) return;
    setImporting(true);
    try {
      const platform = getPlatformService();
      const picked = await platform.pickFile({
        filters: [{ name: "OPML", extensions: ["opml", "xml"] }],
      });
      if (!picked) return;
      const path = Array.isArray(picked) ? picked[0] : picked;
      if (!path) return;
      const xml = await platform.readTextFile(path);
      const result = await importOpml(xml, { fetchFullText, articleLimit });
      toast.success(
        `${t("library.rss.importedCount", { count: result.added })}` +
          (result.skipped > 0
            ? ` · ${t("library.rss.importSkipped", { count: result.skipped })}`
            : ""),
      );
      void refreshAll();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  }, [articleLimit, fetchFullText, importOpml, importing, refreshAll, t]);

  const handleExport = useCallback(async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const xml = await exportOpml();
      const platform = getPlatformService();
      const saved = await platform.shareOrDownloadFile(xml, "subscriptions.opml", "text/x-opml");
      if (saved) toast.success(t("library.rss.exportDone"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setExporting(false);
    }
  }, [exportOpml, exporting, t]);

  const handleRemove = useCallback(
    async (feed: RssFeed) => {
      setPendingRemove(null);
      try {
        await removeFeed(feed.id);
        toast.success(t("library.rss.removeFeed"));
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    },
    [removeFeed, t],
  );

  const handleToggleArticles = useCallback(
    (feedId: string) => {
      setExpanded((prev) => ({ ...prev, [feedId]: !prev[feedId] }));
      if (!articlesByFeed[feedId]) {
        void loadArticles(feedId);
      }
    },
    [articlesByFeed, loadArticles],
  );

  const openFeedInLibrary = useCallback(() => {
    setActiveGroupId(RSS_GROUP_ID);
    onClose();
  }, [onClose, setActiveGroupId]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="flex h-[84vh] max-h-[880px] w-[min(94vw,880px)] flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="border-b px-6 pt-6 pb-4 pr-16">
          <div className="flex items-start gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Rss className="size-5" />
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <DialogTitle>{t("library.rss.title")}</DialogTitle>
              <DialogDescription>{t("library.rss.emptyHint")}</DialogDescription>
            </div>
          </div>

          {/* Add-feed form */}
          <div className="mt-4 space-y-3 rounded-xl border border-border bg-muted/20 p-3">
            <div className="flex items-center gap-2">
              <Input
                value={newUrl}
                onChange={(e) => setNewUrl(e.target.value)}
                placeholder={t("library.rss.addFeedUrlPlaceholder")}
                aria-label={t("library.rss.addFeedUrl")}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleAdd();
                }}
                className="flex-1"
              />
              <Input
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder={t("library.rss.addFeedTitlePlaceholder")}
                aria-label={t("library.rss.addFeedTitle")}
                className="w-44 shrink-0"
              />
              <Button onClick={() => void handleAdd()} disabled={!newUrl.trim() || adding}>
                {adding ? <Loader2 className="size-4 animate-spin" /> : <Plus className="size-4" />}
                {t("library.rss.addFeedSubmit")}
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-xs text-muted-foreground">
              <label className="flex items-center gap-2">
                <Switch checked={fetchFullText} onCheckedChange={setFetchFullText} />
                <span>{t("library.rss.fetchFullText")}</span>
              </label>
              <label className="flex items-center gap-2">
                <span>{t("library.rss.articleLimit")}</span>
                <Input
                  type="number"
                  min={1}
                  max={500}
                  value={articleLimit}
                  onChange={(e) => {
                    const parsed = Number.parseInt(e.target.value, 10);
                    setArticleLimit(
                      Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_ARTICLE_LIMIT,
                    );
                  }}
                  className="h-7 w-20 px-2"
                />
              </label>
              <span className="max-w-md leading-5">{t("library.rss.fetchFullTextHint")}</span>
            </div>
          </div>

          {/* Toolbar */}
          <div className="mt-3 flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleImport()}
              disabled={importing}
            >
              {importing ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Upload className="size-4" />
              )}
              {t("library.rss.importOpml")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handleExport()}
              disabled={exporting || feeds.length === 0}
            >
              {exporting ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Download className="size-4" />
              )}
              {t("library.rss.exportOpml")}
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void refreshAll()}
              disabled={isRefreshingAll || feeds.length === 0}
            >
              <RefreshCw className={cn("size-4", isRefreshingAll && "animate-spin")} />
              {isRefreshingAll ? t("library.rss.refreshing") : t("library.rss.refreshAll")}
            </Button>
            <div className="ml-auto">
              <Button variant="ghost" size="sm" onClick={openFeedInLibrary}>
                {RSS_GROUP_NAME}
                <ChevronRight className="size-4" />
              </Button>
            </div>
          </div>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto px-6 py-4">
          {!isLoaded || isLoading ? (
            <div className="flex h-full min-h-64 items-center justify-center gap-3 text-muted-foreground">
              <Loader2 className="size-5 animate-spin" />
            </div>
          ) : feeds.length === 0 ? (
            <div className="flex h-full min-h-64 flex-col items-center justify-center gap-3 text-center">
              <Rss className="size-8 text-muted-foreground/50" />
              <p className="text-base font-semibold text-foreground">{t("library.rss.empty")}</p>
              <p className="max-w-md text-sm leading-6 text-muted-foreground">
                {t("library.rss.emptyHint")}
              </p>
            </div>
          ) : (
            <div className="space-y-2">
              {feeds.map((feed) => (
                <FeedRow
                  key={feed.id}
                  feed={feed}
                  articles={articlesByFeed[feed.id]}
                  refreshing={refreshing.includes(feed.id)}
                  expanded={Boolean(expanded[feed.id])}
                  pendingRemove={pendingRemove === feed.id}
                  onToggleArticles={() => handleToggleArticles(feed.id)}
                  onRefresh={() => void refreshFeed(feed.id)}
                  onRequestRemove={() => setPendingRemove(feed.id)}
                  onCancelRemove={() => setPendingRemove(null)}
                  onConfirmRemove={() => void handleRemove(feed)}
                />
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function FeedRow({
  feed,
  articles,
  refreshing,
  expanded,
  pendingRemove,
  onToggleArticles,
  onRefresh,
  onRequestRemove,
  onCancelRemove,
  onConfirmRemove,
}: {
  feed: RssFeed;
  articles: RssArticle[] | undefined;
  refreshing: boolean;
  expanded: boolean;
  pendingRemove: boolean;
  onToggleArticles: () => void;
  onRefresh: () => void;
  onRequestRemove: () => void;
  onCancelRemove: () => void;
  onConfirmRemove: () => void;
}) {
  const { t } = useTranslation();
  const lastFetched = feed.lastFetchedAt
    ? t("library.rss.lastFetched", { time: formatTime(feed.lastFetchedAt) })
    : t("library.rss.neverFetched");

  return (
    <div className="rounded-2xl border border-border bg-card">
      <div className="flex items-center gap-3 px-4 py-3">
        <button
          type="button"
          onClick={onToggleArticles}
          className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          aria-label={t("library.rss.articles")}
        >
          {expanded ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        </button>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-medium text-foreground">{feed.title}</span>
            {feed.fetchFullText && (
              <Badge variant="outline" className="shrink-0">
                {t("library.rss.fetchFullText")}
              </Badge>
            )}
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
            <span className="truncate">{feed.url}</span>
          </div>
          <div className="mt-0.5 text-xs text-muted-foreground">{lastFetched}</div>
          {feed.lastError && (
            <div className="mt-1 text-xs text-destructive">
              {t("library.rss.feedError", { error: feed.lastError })}
            </div>
          )}
        </div>

        {pendingRemove ? (
          <div className="flex shrink-0 items-center gap-2">
            <span className="max-w-56 text-right text-xs text-muted-foreground">
              {t("library.rss.removeFeedConfirm", { title: feed.title })}
            </span>
            <Button variant="destructive" size="sm" onClick={onConfirmRemove}>
              {t("library.rss.removeFeed")}
            </Button>
            <Button variant="ghost" size="sm" onClick={onCancelRemove}>
              {t("common.cancel")}
            </Button>
          </div>
        ) : (
          <div className="flex shrink-0 items-center gap-1">
            <Button
              variant="ghost"
              size="icon"
              onClick={onRefresh}
              disabled={refreshing}
              aria-label={t("library.rss.fetchNow")}
            >
              <RefreshCw className={cn("size-4", refreshing && "animate-spin")} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={onRequestRemove}
              aria-label={t("library.rss.removeFeed")}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        )}
      </div>

      {expanded && (
        <div className="border-t border-border px-4 py-3">
          {!articles ? (
            <div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
            </div>
          ) : articles.length === 0 ? (
            <p className="py-2 text-xs text-muted-foreground">{t("library.rss.noArticles")}</p>
          ) : (
            <ul className="space-y-1.5">
              {articles.map((article) => (
                <li key={article.id} className="flex flex-col gap-0.5 text-xs">
                  <div className="flex items-center gap-2">
                    <Badge variant={statusVariant(article.status)} className="shrink-0">
                      {article.status}
                    </Badge>
                    <span className="min-w-0 flex-1 truncate text-foreground">
                      {article.title}
                    </span>
                  {article.publishedAt && (
                    <span className="shrink-0 text-muted-foreground">
                      {formatTime(article.publishedAt)}
                    </span>
                  )}
                    {article.url && (
                      <a
                        href={article.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="shrink-0 text-muted-foreground transition-colors hover:text-primary"
                        aria-label={t("library.rss.openSource")}
                      >
                        <ExternalLink className="size-3.5" />
                      </a>
                    )}
                  </div>
                  {article.status === "failed" && article.error && (
                    <p className="pl-1 text-destructive/80 break-all">{article.error}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
