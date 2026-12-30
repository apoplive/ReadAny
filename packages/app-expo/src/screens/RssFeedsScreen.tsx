import { ChevronLeftIcon, ChevronRightIcon, PlusIcon, RefreshCwIcon, Trash2Icon } from "@/components/ui/Icon";
import { useResponsiveLayout } from "@/hooks/use-responsive-layout";
import { useLibraryStore } from "@/stores/library-store";
import { fontSize, fontWeight, radius, spacing, useColors } from "@/styles/theme";
import {
  type RssArticle,
  type RssFeed,
  addFeed,
  exportOpml,
  fetchAllFeeds,
  fetchFeed,
  getArticlesByFeed,
  getFeeds,
  getPlatformService,
  importOpml,
  removeFeed,
} from "@readany/core";
/**
 * RssFeedsScreen — mobile RSS subscription management.
 * List feeds, add-by-URL, import/export OPML, refresh (all + per feed),
 * per-feed article list with status, and unsubscribe with confirm.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  Alert,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useNavigation } from "@react-navigation/native";
import type { NavigationProp } from "@react-navigation/native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { RootStackParamList } from "@/navigation/RootNavigator";
import { SettingsHeader } from "./settings/SettingsHeader";

type Nav = NavigationProp<RootStackParamList>;

function formatRelativeTime(timestamp: number): string {
  const diff = Date.now() - timestamp;
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return "just now";
  if (diff < hour) return `${Math.floor(diff / minute)}m`;
  if (diff < day) return `${Math.floor(diff / hour)}h`;
  return `${Math.floor(diff / day)}d`;
}

export default function RssFeedsScreen() {
  const { t } = useTranslation();
  const loadLibraryBooks = useLibraryStore((st) => st.loadBooks);
  const loadLibraryGroups = useLibraryStore((st) => st.loadGroups);
  // Fetching feeds creates the RSS group and its books; refresh the library so
  // they show up without an app restart.
  const refreshLibrary = useCallback(async () => {
    await Promise.all([loadLibraryBooks(), loadLibraryGroups()]).catch(() => undefined);
  }, [loadLibraryBooks, loadLibraryGroups]);
  const colors = useColors();
  const layout = useResponsiveLayout();
  const nav = useNavigation<Nav>();

  const [feeds, setFeeds] = useState<RssFeed[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);

  const [addModalVisible, setAddModalVisible] = useState(false);
  const [addUrl, setAddUrl] = useState("");
  const [addTitle, setAddTitle] = useState("");
  const [addFullText, setAddFullText] = useState(true);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(false);

  const [activeFeed, setActiveFeed] = useState<RssFeed | null>(null);
  const [articles, setArticles] = useState<RssArticle[]>([]);
  const [articlesLoading, setArticlesLoading] = useState(false);

  const loadFeeds = useCallback(async () => {
    try {
      const list = await getFeeds();
      setFeeds(list);
    } catch (err) {
      console.warn("[RssFeeds] Failed to load feeds:", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFeeds();
  }, [loadFeeds]);

  const handleOpenFeed = useCallback(async (feed: RssFeed) => {
    setActiveFeed(feed);
    setArticlesLoading(true);
    setArticles([]);
    try {
      const list = await getArticlesByFeed(feed.id);
      setArticles(list);
    } catch (err) {
      console.warn("[RssFeeds] Failed to load articles:", err);
    } finally {
      setArticlesLoading(false);
    }
  }, []);

  const handleCloseFeed = useCallback(() => {
    setActiveFeed(null);
    setArticles([]);
  }, []);

  const handleAddFeed = useCallback(async () => {
    const url = addUrl.trim();
    if (!url) return;
    setAdding(true);
    try {
      const feed = await addFeed({
        url,
        title: addTitle.trim() || undefined,
        fetchFullText: addFullText,
      });
      setAddModalVisible(false);
      setAddUrl("");
      setAddTitle("");
      setAddFullText(true);
      await loadFeeds();
      // Kick off an initial fetch in the background so the feed isn't empty.
      void fetchFeed(feed)
        .then(loadFeeds)
        .then(refreshLibrary)
        .catch(() => undefined);
    } catch (err) {
      Alert.alert(
        t("library.rss.title"),
        err instanceof Error ? err.message : String(err),
      );
    } finally {
      setAdding(false);
    }
  }, [addUrl, addTitle, addFullText, loadFeeds, t]);

  const summarizeResult = useCallback(
    (results: Awaited<ReturnType<typeof fetchAllFeeds>>) => {
      const created = results.reduce((sum, r) => sum + r.newArticles, 0);
      const failed = results.reduce((sum, r) => sum + r.failed, 0);
      const errors = results.filter((r) => r.error);
      if (errors.length > 0) {
        Alert.alert(
          t("library.rss.refreshAll"),
          errors.map((r) => t("library.rss.feedError", { error: r.error })).join("\n"),
        );
      } else {
        Alert.alert(t("library.rss.refreshAll"), t("library.rss.newArticles", { count: created }) + (failed ? ` · ${t("library.rss.failed", { count: failed })}` : ""));
      }
    },
    [t],
  );

  const handleRefreshAll = useCallback(async () => {
    if (feeds.length === 0) return;
    setRefreshingAll(true);
    try {
      const results = await fetchAllFeeds();
      await loadFeeds();
      await refreshLibrary();
      summarizeResult(results);
    } catch (err) {
      Alert.alert(t("library.rss.title"), err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshingAll(false);
    }
  }, [feeds.length, loadFeeds, summarizeResult, t]);

  const handleRefreshOne = useCallback(
    async (feed: RssFeed) => {
      setRefreshingId(feed.id);
      try {
        const result = await fetchFeed(feed);
        await loadFeeds();
        await refreshLibrary();
        if (result.error) {
          Alert.alert(t("library.rss.title"), t("library.rss.feedError", { error: result.error }));
        } else {
          Alert.alert(
            t("library.rss.fetchNow"),
            t("library.rss.newArticles", { count: result.newArticles }),
          );
        }
        if (activeFeed?.id === feed.id) void handleOpenFeed(feed);
      } catch (err) {
        Alert.alert(t("library.rss.title"), err instanceof Error ? err.message : String(err));
      } finally {
        setRefreshingId(null);
      }
    },
    [activeFeed?.id, handleOpenFeed, loadFeeds, t],
  );

  const handleRemove = useCallback(
    (feed: RssFeed) => {
      Alert.alert(t("library.rss.removeFeed"), t("library.rss.removeFeedConfirm", { title: feed.title }), [
        { text: t("common.cancel", "取消"), style: "cancel" },
        {
          text: t("library.rss.removeFeed"),
          style: "destructive",
          onPress: () => {
            void (async () => {
              try {
                await removeFeed(feed.id);
                if (activeFeed?.id === feed.id) handleCloseFeed();
                await loadFeeds();
              } catch (err) {
                Alert.alert(t("library.rss.title"), err instanceof Error ? err.message : String(err));
              }
            })();
          },
        },
      ]);
    },
    [activeFeed?.id, handleCloseFeed, loadFeeds, t],
  );

  const handleImportOpml = useCallback(async () => {
    setImporting(true);
    try {
      const platform = getPlatformService();
      const picked = await platform.pickFile({
        filters: [{ name: "OPML", extensions: ["opml", "xml"] }],
      });
      const path = Array.isArray(picked) ? picked[0] : picked;
      if (!path) return;
      const text = await platform.readTextFile(path);
      const result = await importOpml(text, { fetchFullText: true });
      await loadFeeds();
      Alert.alert(
        t("library.rss.importOpml"),
        `${t("library.rss.importedCount", { count: result.added.length })}${
          result.skipped > 0 ? ` · ${t("library.rss.importSkipped", { count: result.skipped })}` : ""
        }`,
      );
    } catch (err) {
      Alert.alert(t("library.rss.title"), err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  }, [loadFeeds, t]);

  const handleExportOpml = useCallback(async () => {
    try {
      const xml = await exportOpml();
      const platform = getPlatformService();
      await platform.shareOrDownloadFile(xml, "subscriptions.opml", "text/x-opml");
      Alert.alert(t("library.rss.exportOpml"), t("library.rss.exportDone"));
    } catch (err) {
      Alert.alert(t("library.rss.title"), err instanceof Error ? err.message : String(err));
    }
  }, [t]);

  const contentWidth = useMemo(
    () => (layout.isTablet ? { maxWidth: layout.centeredContentWidth, alignSelf: "center" as const, width: "100%" as const } : null),
    [layout.isTablet, layout.centeredContentWidth],
  );

  const statusColor = (status: RssArticle["status"]) =>
    status === "fetched" ? colors.emerald : status === "failed" ? colors.destructive : colors.mutedForeground;

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={["top"]}>
      <SettingsHeader
        title={t("library.rss.title")}
        subtitle={`${feeds.length} ${t("library.rss.manageFeeds")}`}
      />
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={[styles.scrollContent, contentWidth]}
        keyboardShouldPersistTaps="handled"
      >
        {/* Action row */}
        <View style={styles.actionRow}>
          <TouchableOpacity
            style={[styles.actionBtn, { backgroundColor: colors.primary }]}
            onPress={() => setAddModalVisible(true)}
            activeOpacity={0.8}
          >
            <PlusIcon size={16} color={colors.primaryForeground} />
            <Text style={[styles.actionBtnText, { color: colors.primaryForeground }]}>
              {t("library.rss.addFeed")}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.actionBtn, { backgroundColor: colors.accent }]}
            onPress={handleRefreshAll}
            disabled={refreshingAll || feeds.length === 0}
            activeOpacity={0.8}
          >
            {refreshingAll ? (
              <ActivityIndicator size="small" color={colors.accentForeground} />
            ) : (
              <RefreshCwIcon size={16} color={colors.accentForeground} />
            )}
            <Text style={[styles.actionBtnText, { color: colors.accentForeground }]}>
              {refreshingAll ? t("library.rss.refreshing") : t("library.rss.refreshAll")}
            </Text>
          </TouchableOpacity>
        </View>
        <View style={styles.actionRow}>
          <TouchableOpacity
            style={[styles.actionBtn, { backgroundColor: colors.accent }]}
            onPress={handleImportOpml}
            disabled={importing}
            activeOpacity={0.8}
          >
            {importing ? (
              <ActivityIndicator size="small" color={colors.accentForeground} />
            ) : (
              <PlusIcon size={16} color={colors.accentForeground} />
            )}
            <Text style={[styles.actionBtnText, { color: colors.accentForeground }]}>
              {t("library.rss.importOpml")}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.actionBtn, { backgroundColor: colors.accent }]}
            onPress={handleExportOpml}
            disabled={feeds.length === 0}
            activeOpacity={0.8}
          >
            <Text style={[styles.actionBtnText, { color: colors.accentForeground }]}>
              {t("library.rss.exportOpml")}
            </Text>
          </TouchableOpacity>
        </View>

        {/* Feed list */}
        {loading ? (
          <View style={styles.centerBox}>
            <ActivityIndicator color={colors.mutedForeground} />
          </View>
        ) : feeds.length === 0 ? (
          <View style={styles.emptyBox}>
            <Text style={[styles.emptyTitle, { color: colors.foreground }]}>
              {t("library.rss.empty")}
            </Text>
            <Text style={[styles.emptyHint, { color: colors.mutedForeground }]}>
              {t("library.rss.emptyHint")}
            </Text>
          </View>
        ) : (
          <View style={styles.feedList}>
            {feeds.map((feed) => (
              <View
                key={feed.id}
                style={[styles.feedCard, { backgroundColor: colors.card, borderColor: colors.border }]}
              >
                <TouchableOpacity
                  style={styles.feedMain}
                  onPress={() => void handleOpenFeed(feed)}
                  activeOpacity={0.7}
                >
                  <View style={styles.feedTitleRow}>
                    <Text style={[styles.feedTitle, { color: colors.cardForeground }]} numberOfLines={1}>
                      {feed.title}
                    </Text>
                    <ChevronRightIcon size={16} color={colors.mutedForeground} />
                  </View>
                  <Text style={[styles.feedUrl, { color: colors.mutedForeground }]} numberOfLines={1}>
                    {feed.url}
                  </Text>
                  <Text style={[styles.feedMeta, { color: colors.mutedForeground }]}>
                    {feed.lastFetchedAt
                      ? t("library.rss.lastFetched", { time: formatRelativeTime(feed.lastFetchedAt) })
                      : t("library.rss.neverFetched")}
                    {feed.lastError ? ` · ${t("library.rss.feedError", { error: feed.lastError })}` : ""}
                  </Text>
                </TouchableOpacity>
                <View style={styles.feedActions}>
                  <TouchableOpacity
                    style={[styles.iconBtn, { backgroundColor: colors.accent }]}
                    onPress={() => void handleRefreshOne(feed)}
                    disabled={refreshingId === feed.id}
                    hitSlop={6}
                  >
                    {refreshingId === feed.id ? (
                      <ActivityIndicator size="small" color={colors.accentForeground} />
                    ) : (
                      <RefreshCwIcon size={16} color={colors.accentForeground} />
                    )}
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.iconBtn, { backgroundColor: colors.accent }]}
                    onPress={() => handleRemove(feed)}
                    hitSlop={6}
                  >
                    <Trash2Icon size={16} color={colors.destructive} />
                  </TouchableOpacity>
                </View>
              </View>
            ))}
          </View>
        )}
      </ScrollView>

      {/* Add feed modal */}
      <Modal
        visible={addModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setAddModalVisible(false)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setAddModalVisible(false)}>
          <Pressable
            style={[styles.modalCard, { backgroundColor: colors.card, borderColor: colors.border }]}
            onPress={(e) => e.stopPropagation()}
          >
            <Text style={[styles.modalTitle, { color: colors.cardForeground }]}>
              {t("library.rss.addFeed")}
            </Text>
            <Text style={[styles.inputLabel, { color: colors.mutedForeground }]}>
              {t("library.rss.addFeedUrl")}
            </Text>
            <TextInput
              style={[
                styles.input,
                { backgroundColor: colors.background, borderColor: colors.border, color: colors.foreground },
              ]}
              value={addUrl}
              onChangeText={setAddUrl}
              placeholder={t("library.rss.addFeedUrlPlaceholder")}
              placeholderTextColor={colors.mutedForeground}
              autoCapitalize="none"
              keyboardType="url"
            />
            <Text style={[styles.inputLabel, { color: colors.mutedForeground }]}>
              {t("library.rss.addFeedTitle")}
            </Text>
            <TextInput
              style={[
                styles.input,
                { backgroundColor: colors.background, borderColor: colors.border, color: colors.foreground },
              ]}
              value={addTitle}
              onChangeText={setAddTitle}
              placeholder={t("library.rss.addFeedTitlePlaceholder")}
              placeholderTextColor={colors.mutedForeground}
            />
            <TouchableOpacity
              style={styles.toggleRow}
              onPress={() => setAddFullText((v) => !v)}
              activeOpacity={0.7}
            >
              <View
                style={[
                  styles.checkbox,
                  {
                    borderColor: addFullText ? colors.primary : colors.border,
                    backgroundColor: addFullText ? colors.primary : "transparent",
                  },
                ]}
              >
                {addFullText ? (
                  <Text style={[styles.checkmark, { color: colors.primaryForeground }]}>✓</Text>
                ) : null}
              </View>
              <Text style={[styles.toggleLabel, { color: colors.foreground }]}>
                {t("library.rss.fetchFullText")}
              </Text>
            </TouchableOpacity>
            <Text style={[styles.hint, { color: colors.mutedForeground }]}>
              {t("library.rss.fetchFullTextHint")}
            </Text>
            <View style={styles.modalActions}>
              <TouchableOpacity
                style={[styles.modalBtn, { backgroundColor: colors.accent }]}
                onPress={() => setAddModalVisible(false)}
              >
                <Text style={[styles.modalBtnText, { color: colors.accentForeground }]}>
                  {t("common.cancel", "取消")}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalBtn, { backgroundColor: colors.primary }]}
                onPress={handleAddFeed}
                disabled={adding || !addUrl.trim()}
              >
                {adding ? (
                  <ActivityIndicator size="small" color={colors.primaryForeground} />
                ) : (
                  <Text style={[styles.modalBtnText, { color: colors.primaryForeground }]}>
                    {t("library.rss.addFeedSubmit")}
                  </Text>
                )}
              </TouchableOpacity>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      {/* Articles sub-screen modal */}
      <Modal visible={activeFeed !== null} animationType="slide" onRequestClose={handleCloseFeed}>
        <SafeAreaView style={[styles.container, { backgroundColor: colors.background }]} edges={["top"]}>
          <View style={[styles.subHeader, { borderBottomColor: colors.border }]}>
            <TouchableOpacity onPress={handleCloseFeed} hitSlop={8} style={styles.backBtn}>
              <ChevronLeftIcon size={20} color={colors.foreground} />
            </TouchableOpacity>
            <Text style={[styles.subHeaderTitle, { color: colors.foreground }]} numberOfLines={1}>
              {activeFeed?.title ?? ""}
            </Text>
            {activeFeed ? (
              <TouchableOpacity
                style={[styles.iconBtn, { backgroundColor: colors.accent }]}
                onPress={() => void handleRefreshOne(activeFeed)}
                disabled={refreshingId === activeFeed.id}
                hitSlop={6}
              >
                {refreshingId === activeFeed.id ? (
                  <ActivityIndicator size="small" color={colors.accentForeground} />
                ) : (
                  <RefreshCwIcon size={16} color={colors.accentForeground} />
                )}
              </TouchableOpacity>
            ) : null}
          </View>
          <ScrollView contentContainerStyle={[styles.scrollContent, contentWidth]}>
            {articlesLoading ? (
              <View style={styles.centerBox}>
                <ActivityIndicator color={colors.mutedForeground} />
              </View>
            ) : articles.length === 0 ? (
              <View style={styles.emptyBox}>
                <Text style={[styles.emptyTitle, { color: colors.foreground }]}>
                  {t("library.rss.noArticles")}
                </Text>
              </View>
            ) : (
              articles.map((article) => (
                <TouchableOpacity
                  key={article.id}
                  style={[styles.articleRow, { backgroundColor: colors.card, borderColor: colors.border }]}
                  activeOpacity={article.url ? 0.7 : 1}
                  onPress={() => {
                    if (article.url) void Linking.openURL(article.url);
                  }}
                >
                  <View style={styles.articleMain}>
                    <Text style={[styles.articleTitle, { color: colors.cardForeground }]} numberOfLines={2}>
                      {article.title}
                    </Text>
                    <View style={styles.articleMetaRow}>
                      <View style={[styles.statusDot, { backgroundColor: statusColor(article.status) }]} />
                      <Text style={[styles.articleMeta, { color: colors.mutedForeground }]}>
                        {article.status}
                        {article.url ? ` · ${t("library.rss.openSource")}` : ""}
                      </Text>
                    </View>
                    {article.status === "failed" && article.error ? (
                      <Text
                        style={[styles.articleMeta, { color: colors.destructive }]}
                        numberOfLines={4}
                      >
                        {article.error}
                      </Text>
                    ) : null}
                  </View>
                </TouchableOpacity>
              ))
            )}
          </ScrollView>
        </SafeAreaView>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scroll: { flex: 1 },
  scrollContent: { padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl },
  actionRow: { flexDirection: "row", gap: spacing.sm },
  actionBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.xs,
    paddingVertical: spacing.sm + 2,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
    flex: 1,
  },
  actionBtnText: { fontSize: fontSize.sm, fontWeight: fontWeight.semibold },
  centerBox: { paddingVertical: spacing.xxl, alignItems: "center" },
  emptyBox: { paddingVertical: spacing.xxl, alignItems: "center", gap: spacing.sm },
  emptyTitle: { fontSize: fontSize.base, fontWeight: fontWeight.semibold },
  emptyHint: { fontSize: fontSize.sm, textAlign: "center", paddingHorizontal: spacing.lg },
  feedList: { gap: spacing.sm },
  feedCard: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    padding: spacing.md,
    gap: spacing.sm,
  },
  feedMain: { flex: 1, gap: 2 },
  feedTitleRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  feedTitle: { fontSize: fontSize.base, fontWeight: fontWeight.semibold, flexShrink: 1 },
  feedUrl: { fontSize: fontSize.xs },
  feedMeta: { fontSize: fontSize.xs },
  feedActions: { flexDirection: "row", gap: spacing.xs },
  iconBtn: { padding: spacing.sm, borderRadius: radius.md },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "center",
    padding: spacing.lg,
  },
  modalCard: { borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, padding: spacing.lg, gap: spacing.sm },
  modalTitle: { fontSize: fontSize.lg, fontWeight: fontWeight.semibold },
  inputLabel: { fontSize: fontSize.xs, marginTop: spacing.xs },
  input: {
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    fontSize: fontSize.base,
  },
  toggleRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm, marginTop: spacing.xs },
  checkbox: {
    width: 20,
    height: 20,
    borderRadius: radius.sm,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  checkmark: { fontSize: 12, fontWeight: fontWeight.bold, lineHeight: 14 },
  toggleLabel: { fontSize: fontSize.sm },
  hint: { fontSize: fontSize.xs, marginTop: -spacing.xs },
  modalActions: { flexDirection: "row", gap: spacing.sm, marginTop: spacing.md },
  modalBtn: { flex: 1, paddingVertical: spacing.sm + 2, borderRadius: radius.md, alignItems: "center" },
  modalBtnText: { fontSize: fontSize.sm, fontWeight: fontWeight.semibold },
  subHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  backBtn: { padding: 2 },
  subHeaderTitle: { flex: 1, fontSize: fontSize.lg, fontWeight: fontWeight.semibold },
  articleRow: {
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  articleMain: { gap: spacing.xs },
  articleTitle: { fontSize: fontSize.base, fontWeight: fontWeight.medium },
  articleMetaRow: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  statusDot: { width: 8, height: 8, borderRadius: 4 },
  articleMeta: { fontSize: fontSize.xs },
});
