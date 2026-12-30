import {
  BookOpenIcon,
  ChevronLeftIcon,
  GlobeIcon,
  LibraryIcon,
  Loader2Icon,
  SearchIcon,
} from "@/components/ui/Icon";
import { useResponsiveLayout } from "@/hooks/use-responsive-layout";
import { resolveMobileBookPath } from "@/lib/rag/auto-vectorize-book";
import type { RootStackParamList } from "@/navigation/RootNavigator";
import { useLibraryStore } from "@/stores/library-store";
import { fontSize, fontWeight, radius, useColors, useTheme, withOpacity } from "@/styles/theme";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import {
  type ImportBooksResult,
  createImportDuplicateIndex,
  findLikelyDuplicateBook,
} from "@readany/core";
import { useBookSourceBrowser } from "@readany/core/hooks";
import {
  type BookSourceBook,
  BookSourceError,
  type BookSourceErrorReason,
  createCalibreWebSourceAdapter,
  toBookSourceError,
} from "@readany/core/import/book-source";
import { getPlatformService } from "@readany/core/services";
import { File, Paths } from "expo-file-system";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  Alert,
  FlatList,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

type Props = NativeStackScreenProps<RootStackParamList, "CalibreImportBrowser">;

function sanitizeFilename(name: string): string {
  return name.replace(/[\\/:*?"<>|\[\]{}#%&]/g, "_").trim() || `book-${Date.now()}`;
}

function createTempImportFile(
  bytes: Uint8Array,
  originalName: string,
): { uri: string; name: string } {
  const safeName = sanitizeFilename(originalName);
  const file = new File(Paths.cache, `readany-calibre-${Date.now()}-${safeName}`);
  if (file.exists) {
    file.delete();
  }
  file.write(bytes);
  return { uri: file.uri, name: safeName };
}

function formatImportResultMessage(
  t: ReturnType<typeof useTranslation>["t"],
  result: ImportBooksResult,
): string {
  return t("library.importResultSummary", {
    imported: result.imported.length,
    skipped: result.skippedDuplicates.length,
    failed: result.failures.length,
  });
}

export function CalibreImportBrowserScreen({ navigation, route }: Props) {
  const { t } = useTranslation();
  const colors = useColors();
  const { isDark } = useTheme();
  const layout = useResponsiveLayout();
  const { address, username, password } = route.params;
  const importBooks = useLibraryStore((state) => state.importBooks);
  const books = useLibraryStore((state) => state.books);
  const adapter = useMemo(
    () => createCalibreWebSourceAdapter(address, username, password),
    [address, username, password],
  );
  const duplicateIndex = useMemo(() => createImportDuplicateIndex(books), [books]);

  const [search, setSearch] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [showUploads, setShowUploads] = useState(false);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [uploadedIds, setUploadedIds] = useState<Set<string>>(new Set());
  const {
    page,
    busy: browserBusy,
    errorReason,
    connect,
    search: searchSource,
    next: nextPage,
    download,
    clearError,
  } = useBookSourceBrowser();
  const entries: BookSourceBook[] = page?.books ?? [];

  const s = useMemo(
    () =>
      StyleSheet.create({
        container: {
          flex: 1,
          backgroundColor: colors.background,
        },
        content: {
          flex: 1,
          paddingHorizontal: layout.horizontalPadding,
          alignItems: "center",
        },
        contentInner: {
          flex: 1,
          width: "100%",
          maxWidth: layout.centeredContentWidth,
        },
        header: {
          paddingHorizontal: layout.horizontalPadding,
          paddingTop: 12,
          paddingBottom: 10,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: withOpacity(colors.border, 0.9),
          alignItems: "center",
        },
        headerInner: {
          width: "100%",
          maxWidth: layout.centeredContentWidth,
          gap: 12,
        },
        headerRow: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
        },
        navBtn: {
          width: 36,
          height: 36,
          borderRadius: radius.full,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: colors.card,
        },
        headerText: {
          flex: 1,
          minWidth: 0,
        },
        title: {
          fontSize: fontSize.xl,
          fontWeight: fontWeight.semibold,
          color: colors.foreground,
        },
        subtitle: {
          marginTop: 2,
          fontSize: fontSize.sm,
          color: colors.mutedForeground,
        },
        searchWrap: {
          flexDirection: "row",
          alignItems: "center",
          gap: 10,
          borderRadius: radius.xl,
          borderWidth: 1,
          borderColor: withOpacity(colors.border, 0.92),
          backgroundColor: colors.card,
          paddingHorizontal: 12,
          height: 46,
        },
        searchInput: {
          flex: 1,
          minWidth: 0,
          padding: 0,
          fontSize: fontSize.base,
          color: colors.foreground,
        },
        summaryRow: {
          flexDirection: "row",
          justifyContent: "space-between",
          alignItems: "center",
          paddingVertical: 12,
        },
        summaryActions: {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
        },
        summaryText: {
          fontSize: fontSize.sm,
          color: colors.mutedForeground,
        },
        secondaryAction: {
          borderRadius: radius.full,
          backgroundColor: colors.card,
          paddingHorizontal: 12,
          paddingVertical: 8,
          borderWidth: 1,
          borderColor: withOpacity(colors.border, 0.9),
        },
        secondaryActionText: {
          fontSize: fontSize.sm,
          fontWeight: fontWeight.medium,
          color: colors.foreground,
        },
        listContent: {
          paddingBottom: 112,
        },
        entryCard: {
          borderRadius: radius.xxl,
          borderWidth: 1,
          borderColor: withOpacity(colors.border, 0.92),
          backgroundColor: colors.card,
          paddingHorizontal: 14,
          paddingVertical: 13,
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          marginBottom: 10,
        },
        entryIconWrap: {
          width: 40,
          height: 40,
          borderRadius: 14,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: withOpacity(colors.primary, 0.1),
        },
        entryText: {
          flex: 1,
          minWidth: 0,
        },
        entryTitle: {
          fontSize: fontSize.base,
          fontWeight: fontWeight.medium,
          color: colors.foreground,
        },
        entryMeta: {
          marginTop: 3,
          fontSize: fontSize.sm,
          lineHeight: 19,
          color: colors.mutedForeground,
        },
        entryTitleRow: {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
        },
        badge: {
          paddingHorizontal: 8,
          paddingVertical: 3,
          borderRadius: radius.full,
          backgroundColor: withOpacity("#d97706", 0.12),
        },
        badgeText: {
          fontSize: fontSize.xs,
          color: colors.foreground,
          fontWeight: fontWeight.medium,
        },
        importBtn: {
          height: 34,
          borderRadius: radius.full,
          paddingHorizontal: 14,
          backgroundColor: colors.primary,
          alignItems: "center",
          justifyContent: "center",
          flexDirection: "row",
          gap: 6,
        },
        importBtnDisabled: {
          backgroundColor: withOpacity(colors.primary, 0.45),
        },
        importBtnText: {
          fontSize: fontSize.xs,
          fontWeight: fontWeight.semibold,
          color: colors.primaryForeground,
        },
        stateWrap: {
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          paddingHorizontal: 24,
        },
        stateTitle: {
          marginTop: 14,
          fontSize: fontSize.lg,
          fontWeight: fontWeight.semibold,
          color: colors.foreground,
        },
        stateDesc: {
          marginTop: 8,
          fontSize: fontSize.sm,
          lineHeight: 21,
          color: colors.mutedForeground,
          textAlign: "center",
        },
        retryBtn: {
          marginTop: 18,
          height: 44,
          borderRadius: radius.full,
          paddingHorizontal: 18,
          backgroundColor: colors.primary,
          alignItems: "center",
          justifyContent: "center",
        },
        retryBtnText: {
          fontSize: fontSize.sm,
          fontWeight: fontWeight.semibold,
          color: colors.primaryForeground,
        },
        footerBar: {
          position: "absolute",
          left: layout.horizontalPadding,
          right: layout.horizontalPadding,
          bottom: 16,
          alignItems: "center",
        },
        footerInner: {
          width: "100%",
          maxWidth: layout.centeredContentWidth,
          borderRadius: 24,
          borderWidth: 1,
          borderColor: withOpacity(colors.border, 0.9),
          backgroundColor: isDark
            ? withOpacity(colors.card, 0.98)
            : withOpacity(colors.background, 0.98),
          paddingHorizontal: 14,
          paddingVertical: 12,
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          shadowColor: "#000",
          shadowOffset: { width: 0, height: 8 },
          shadowOpacity: 0.12,
          shadowRadius: 18,
          elevation: 6,
        },
        footerCopy: {
          flex: 1,
          minWidth: 0,
        },
        footerTitle: {
          fontSize: fontSize.sm,
          fontWeight: fontWeight.semibold,
          color: colors.foreground,
        },
        footerMeta: {
          marginTop: 2,
          fontSize: fontSize.xs,
          color: colors.mutedForeground,
        },
        footerActions: {
          flexDirection: "row",
          gap: 8,
        },
        footerGhostBtn: {
          height: 40,
          borderRadius: radius.full,
          paddingHorizontal: 12,
          backgroundColor: colors.card,
          borderWidth: 1,
          borderColor: withOpacity(colors.border, 0.9),
          alignItems: "center",
          justifyContent: "center",
        },
        footerGhostText: {
          fontSize: fontSize.xs,
          fontWeight: fontWeight.medium,
          color: colors.foreground,
        },
        footerPrimaryBtn: {
          height: 40,
          borderRadius: radius.full,
          paddingHorizontal: 16,
          backgroundColor: colors.primary,
          alignItems: "center",
          justifyContent: "center",
          flexDirection: "row",
          gap: 8,
        },
        footerPrimaryText: {
          fontSize: fontSize.sm,
          fontWeight: fontWeight.semibold,
          color: colors.primaryForeground,
        },
      }),
    [colors, isDark, layout.centeredContentWidth, layout.horizontalPadding],
  );

  const messageForReason = useCallback(
    (reason: BookSourceErrorReason): string => {
      switch (reason) {
        case "url":
          return t("library.calibre.invalidUrl", "请输入有效的 calibre-web 服务器地址。");
        case "credentials":
          return t("library.calibre.badCredentials", "登录被拒绝，请检查用户名和密码。");
        case "permission":
          return t(
            "library.calibre.noDownloads",
            "请在 calibre-web 为该账号开启允许下载（Allow Downloads）。",
          );
        case "feed":
          return t("library.calibre.badFeed", "服务器没有返回有效的 OPDS 目录。");
        case "link":
          return t("library.calibre.badLink", "链接不属于此服务器。");
        case "download":
          return t("library.calibre.badDownload", "服务器没有返回 EPUB 文件。");
        case "upload":
          return t(
            "library.calibre.uploadFailed",
            "服务器拒绝了上传，请检查文件格式和账号上传权限。",
          );
        case "size":
          return t("library.opds.tooLarge", "文件超过 300 MB，无法通过应用直接导入。");
        default:
          return t("library.calibre.requestFailed", "请求失败，请检查服务器地址和连接。");
      }
    },
    [t],
  );

  const describeError = useCallback(
    (err: unknown): string => messageForReason(toBookSourceError(err).reason),
    [messageForReason],
  );

  const loadInitial = useCallback(async () => {
    setLoading(true);
    setError(null);
    clearError();
    try {
      await connect(adapter);
    } finally {
      setLoading(false);
    }
  }, [adapter, clearError, connect]);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  const handleSearch = useCallback(
    async (query: string) => {
      setLoading(true);
      setError(null);
      clearError();
      try {
        await searchSource(query);
      } finally {
        setLoading(false);
      }
    },
    [clearError, searchSource],
  );

  const handleNextPage = useCallback(async () => {
    setError(null);
    clearError();
    await nextPage();
  }, [clearError, nextPage]);

  const visibleEntries = useMemo(() => {
    const query = search.trim().toLowerCase();
    const filtered = !query
      ? entries
      : entries.filter(
          (book) =>
            book.title.toLowerCase().includes(query) || book.author.toLowerCase().includes(query),
        );
    return filtered.map((book) => ({
      book,
      likelyDuplicate: !!findLikelyDuplicateBook(duplicateIndex, { name: book.title }),
    }));
  }, [duplicateIndex, entries, search]);

  const selectedCount = selectedIds.length;

  const toggleSelected = useCallback((id: string) => {
    setSelectedIds((current) =>
      current.includes(id) ? current.filter((value) => value !== id) : [...current, id],
    );
  }, []);

  const runImport = useCallback(
    async (targets: BookSourceBook[]) => {
      if (targets.length === 0) return;
      setImporting(true);
      setError(null);
      clearError();
      const tempFiles: Array<{ uri: string; name?: string }> = [];
      try {
        for (const book of targets) {
          setDownloadingId(book.id);
          const item = book.downloads[0];
          if (!item) throw new BookSourceError("download");
          const downloaded = await download(book, item);
          if (!downloaded) throw new BookSourceError("download");
          tempFiles.push(createTempImportFile(downloaded.bytes, downloaded.filename));
        }
        setDownloadingId(null);
        const result = await importBooks(tempFiles);
        setSelectedIds([]);
        Alert.alert(t("common.success", "成功！"), formatImportResultMessage(t, result), [
          {
            text: t("library.webdavImportContinue", "继续浏览"),
            style: "cancel",
          },
          {
            text: t("library.webdavImportBackToLibrary", "返回书库"),
            onPress: () => navigation.goBack(),
          },
        ]);
      } catch (err) {
        Alert.alert(t("common.failed", "失败"), describeError(err));
      } finally {
        setDownloadingId(null);
        setImporting(false);
        for (const tempFile of tempFiles) {
          try {
            const file = new File(tempFile.uri);
            if (file.exists) file.delete();
          } catch {
            // Ignore temp cleanup failures.
          }
        }
      }
    },
    [clearError, describeError, download, importBooks, navigation, t],
  );

  const handleImportBook = (book: BookSourceBook) => {
    void runImport([book]);
  };

  const handleImportSelected = () => {
    const targets = entries.filter((book) => selectedIds.includes(book.id));
    void runImport(targets);
  };

  const handleUpload = async (book: (typeof books)[number]) => {
    if (!adapter.upload || uploadingId) return;
    setUploadingId(book.id);
    setError(null);
    try {
      const path = await resolveMobileBookPath(book.filePath);
      const bytes = await getPlatformService().readFile(path);
      await adapter.upload({
        bytes,
        filename: `${book.meta.title || book.id}.${book.format}`,
        format: book.format,
      });
      setUploadedIds((current) => new Set(current).add(book.id));
      Alert.alert(
        t("common.success", "成功！"),
        t("library.calibre.uploadedOne", "已上传到 calibre-web"),
      );
    } catch (err) {
      Alert.alert(t("common.failed", "失败"), describeError(err));
    } finally {
      setUploadingId(null);
    }
  };

  const busy =
    importing || browserBusy || downloadingId !== null || uploadingId !== null || loading;
  const displayedError = error || (errorReason ? messageForReason(errorReason) : null);

  const renderState = () => {
    if (showUploads) {
      return (
        <FlatList
          data={books}
          keyExtractor={(book) => book.id}
          contentContainerStyle={s.listContent}
          ListEmptyComponent={
            <View style={s.stateWrap}>
              <LibraryIcon size={28} color={colors.mutedForeground} />
              <Text style={s.stateTitle}>{t("library.calibre.noLocalBooks", "本地书库为空")}</Text>
            </View>
          }
          renderItem={({ item: book }) => (
            <View style={s.entryCard}>
              <View style={s.entryIconWrap}>
                <BookOpenIcon size={18} color={colors.primary} />
              </View>
              <View style={s.entryText}>
                <Text style={s.entryTitle} numberOfLines={1}>
                  {book.meta.title}
                </Text>
                <Text style={s.entryMeta} numberOfLines={1}>
                  {book.meta.author || t("library.calibre.unknownAuthor", "未知作者")} ·{" "}
                  {book.format.toUpperCase()}
                </Text>
              </View>
              <TouchableOpacity
                style={[s.importBtn, (busy || uploadedIds.has(book.id)) && s.importBtnDisabled]}
                onPress={() => void handleUpload(book)}
                disabled={busy || uploadedIds.has(book.id)}
              >
                {uploadingId === book.id ? (
                  <Loader2Icon size={14} color={colors.primaryForeground} />
                ) : null}
                <Text style={s.importBtnText}>
                  {uploadedIds.has(book.id)
                    ? t("library.calibre.uploaded", "已上传")
                    : t("library.calibre.upload", "上传")}
                </Text>
              </TouchableOpacity>
            </View>
          )}
        />
      );
    }

    if (loading) {
      return (
        <View style={s.stateWrap}>
          <ActivityIndicator size="large" color={colors.primary} />
          <Text style={s.stateTitle}>{t("library.calibre.loading", "正在读取远程书库...")}</Text>
          <Text style={s.stateDesc}>
            {t("library.calibre.description", "浏览远程书库并导入 EPUB，不会更改现有同步设置。")}
          </Text>
        </View>
      );
    }

    if (displayedError) {
      return (
        <View style={s.stateWrap}>
          <GlobeIcon size={28} color={colors.destructive} />
          <Text style={s.stateTitle}>{t("library.calibre.loadFailed", "读取书库失败")}</Text>
          <Text style={s.stateDesc}>{displayedError}</Text>
          <TouchableOpacity style={s.retryBtn} onPress={() => void loadInitial()}>
            <Text style={s.retryBtnText}>{t("common.retry", "重试")}</Text>
          </TouchableOpacity>
        </View>
      );
    }

    if (visibleEntries.length === 0) {
      return (
        <View style={s.stateWrap}>
          <LibraryIcon size={28} color={colors.mutedForeground} />
          <Text style={s.stateTitle}>
            {search.trim()
              ? t("library.calibre.noSearchResults", "没找到匹配的书")
              : t("library.calibre.empty", "当前页没有可导入的 EPUB。")}
          </Text>
          <Text style={s.stateDesc}>
            {search.trim()
              ? t("library.calibre.noSearchResultsDesc", "试试换个关键词，或者继续翻页。")
              : t("library.calibre.emptyDesc", "换个服务器，或确认账号已开启下载权限。")}
          </Text>
        </View>
      );
    }

    return (
      <FlatList
        data={visibleEntries}
        keyExtractor={({ book }) => book.id}
        contentContainerStyle={s.listContent}
        renderItem={({ item }) => {
          const { book, likelyDuplicate } = item;
          const selected = selectedIds.includes(book.id);
          const rowBusy = downloadingId === book.id;
          return (
            <TouchableOpacity
              style={s.entryCard}
              onPress={() => toggleSelected(book.id)}
              activeOpacity={0.85}
              disabled={busy}
            >
              <View style={s.entryIconWrap}>
                <BookOpenIcon size={18} color={colors.primary} />
              </View>
              <View style={s.entryText}>
                <View style={s.entryTitleRow}>
                  <Text style={s.entryTitle} numberOfLines={1}>
                    {book.title}
                  </Text>
                  {likelyDuplicate ? (
                    <View style={s.badge}>
                      <Text style={s.badgeText}>{t("library.calibre.added", "已在书库中")}</Text>
                    </View>
                  ) : null}
                </View>
                <Text style={s.entryMeta} numberOfLines={1}>
                  {book.author || t("library.calibre.unknownAuthor", "未知作者")}
                </Text>
              </View>
              <TouchableOpacity
                style={[s.importBtn, (busy || selected) && s.importBtnDisabled]}
                onPress={() => handleImportBook(book)}
                activeOpacity={0.85}
                disabled={busy || selected}
              >
                {rowBusy ? <Loader2Icon size={14} color={colors.primaryForeground} /> : null}
                <Text style={s.importBtnText}>
                  {selected
                    ? t("library.calibre.deselect", "已选")
                    : t("library.calibre.import", "导入 EPUB")}
                </Text>
              </TouchableOpacity>
            </TouchableOpacity>
          );
        }}
      />
    );
  };

  const footerTitle = importing
    ? t("library.calibre.importing", "正在导入…")
    : selectedCount > 0
      ? t("library.calibre.selectedCount", {
          defaultValue: "已选 {{count}} 本",
          count: selectedCount,
        })
      : t("library.calibre.ready", "挑几本书带进当前书架");

  return (
    <SafeAreaView style={s.container}>
      <View style={s.header}>
        <View style={s.headerInner}>
          <View style={s.headerRow}>
            <TouchableOpacity
              style={s.navBtn}
              onPress={() => navigation.goBack()}
              activeOpacity={0.8}
            >
              <ChevronLeftIcon size={18} color={colors.foreground} />
            </TouchableOpacity>
            <View style={s.headerText}>
              <Text style={s.title}>{t("library.calibre.title", "从 calibre-web 导入")}</Text>
              <Text style={s.subtitle} numberOfLines={1}>
                {address}
              </Text>
            </View>
            <View style={s.navBtn}>
              <GlobeIcon size={16} color={colors.primary} />
            </View>
          </View>
          <View style={s.searchWrap}>
            <SearchIcon size={16} color={colors.mutedForeground} />
            <TextInput
              style={s.searchInput}
              value={search}
              onChangeText={setSearch}
              onSubmitEditing={() => void handleSearch(search)}
              returnKeyType="search"
              placeholder={t("library.calibre.search", "搜索")}
              placeholderTextColor={colors.mutedForeground}
            />
          </View>
        </View>
      </View>

      <View style={s.content}>
        <View style={s.contentInner}>
          {!loading && !displayedError ? (
            <View style={s.summaryRow}>
              <Text style={s.summaryText}>
                {showUploads
                  ? t("library.calibre.localSummary", {
                      defaultValue: "本地书库 {{count}} 本",
                      count: books.length,
                    })
                  : t("library.calibre.summary", {
                      defaultValue: "当前页 {{count}} 本可导入",
                      count: visibleEntries.length,
                    })}
              </Text>
              <View style={s.summaryActions}>
                <TouchableOpacity
                  style={s.secondaryAction}
                  onPress={() => setShowUploads((value) => !value)}
                  activeOpacity={0.85}
                  disabled={busy}
                >
                  <Text style={s.secondaryActionText}>
                    {showUploads
                      ? t("library.calibre.backToRemote", "返回远端")
                      : t("library.calibre.showUploads", "上传本地")}
                  </Text>
                </TouchableOpacity>
                {!showUploads && page?.next ? (
                  <TouchableOpacity
                    style={s.secondaryAction}
                    onPress={() => void handleNextPage()}
                    activeOpacity={0.85}
                    disabled={busy}
                  >
                    <Text style={s.secondaryActionText}>{t("library.calibre.next", "下一页")}</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            </View>
          ) : null}
          {renderState()}
        </View>
      </View>

      {(selectedCount > 0 || importing) && (
        <View pointerEvents="box-none" style={s.footerBar}>
          <View style={s.footerInner}>
            <View style={s.footerCopy}>
              <Text style={s.footerTitle}>{footerTitle}</Text>
              <Text style={s.footerMeta} numberOfLines={1}>
                {t("library.calibre.selectionHint", "可以继续多选，或直接导入所选")}
              </Text>
            </View>
            <View style={s.footerActions}>
              {selectedCount > 0 ? (
                <TouchableOpacity
                  style={s.footerGhostBtn}
                  onPress={() => setSelectedIds([])}
                  activeOpacity={0.85}
                  disabled={busy}
                >
                  <Text style={s.footerGhostText}>
                    {t("library.calibre.clearSelection", "清空")}
                  </Text>
                </TouchableOpacity>
              ) : null}
              <TouchableOpacity
                style={s.footerPrimaryBtn}
                onPress={handleImportSelected}
                activeOpacity={0.9}
                disabled={selectedCount === 0 || busy}
              >
                {importing ? <Loader2Icon size={14} color={colors.primaryForeground} /> : null}
                <Text style={s.footerPrimaryText}>
                  {selectedCount > 0
                    ? t("library.calibre.importSelectedCount", { count: selectedCount })
                    : t("library.calibre.importSelected", "导入所选")}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      )}
    </SafeAreaView>
  );
}
