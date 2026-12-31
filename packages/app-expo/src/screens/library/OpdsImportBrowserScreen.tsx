import {
  BookOpenIcon,
  ChevronLeftIcon,
  GlobeIcon,
  LinkIcon,
  Loader2Icon,
  SearchIcon,
  Trash2Icon,
} from "@/components/ui/Icon";
import { useResponsiveLayout } from "@/hooks/use-responsive-layout";
import type { RootStackParamList } from "@/navigation/RootNavigator";
import { useLibraryStore } from "@/stores/library-store";
import { fontSize, fontWeight, radius, useColors, withOpacity } from "@/styles/theme";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import { useBookSourceBrowser } from "@readany/core/hooks";
import {
  type BookSourceBook,
  type BookSourceDownload,
  BookSourceError,
  type BookSourceErrorReason,
  createOpdsSourceAdapter,
  toBookSourceError,
} from "@readany/core/import/book-source";
import { createLightNovelSourceAdapter } from "@readany/core/import/light-novel-source";
import { OPDS_PRESETS, downloadBookFromUrl } from "@readany/core/import/opds-client";
import { WENKU8_SOURCE_URL } from "@readany/core/import/wenku8-source";
import { useOpdsSourceStore } from "@readany/core/stores/opds-source-store";
import { File, Paths } from "expo-file-system";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

type Props = NativeStackScreenProps<RootStackParamList, "OpdsImportBrowser">;
type LightNovelProps = NativeStackScreenProps<RootStackParamList, "LightNovelImportBrowser">;
type Mode = "catalog" | "url";

function createTempImportFile(
  bytes: Uint8Array,
  originalName: string,
): { uri: string; name: string } {
  const safeName = originalName.replace(/[\\/:*?"<>|]/g, "_").trim() || `book-${Date.now()}.epub`;
  const file = new File(Paths.cache, `readany-opds-${Date.now()}-${safeName}`);
  if (file.exists) file.delete();
  file.write(bytes);
  return { uri: file.uri, name: safeName };
}

export function OpdsImportBrowserScreen({ navigation }: Props) {
  return <CatalogImportBrowserScreen navigation={navigation} kind="opds" />;
}

export function LightNovelImportBrowserScreen({ navigation }: LightNovelProps) {
  return <CatalogImportBrowserScreen navigation={navigation} kind="light-novel" />;
}

function CatalogImportBrowserScreen({
  navigation,
  kind,
}: {
  navigation: { goBack: () => void };
  kind: "opds" | "light-novel";
}) {
  const { t } = useTranslation();
  const isLightNovel = kind === "light-novel";
  const colors = useColors();
  const layout = useResponsiveLayout();
  const importBooks = useLibraryStore((state) => state.importBooks);
  const savedSources = useOpdsSourceStore((state) => state.sources);
  const sourcesHydrated = useOpdsSourceStore((state) => state._hasHydrated);
  const addSavedSource = useOpdsSourceStore((state) => state.addSource);
  const updateSavedSource = useOpdsSourceStore((state) => state.updateSource);
  const removeSavedSource = useOpdsSourceStore((state) => state.removeSource);
  const [mode, setMode] = useState<Mode>("catalog");
  const [sourceId, setSourceId] = useState(isLightNovel ? "wenku8" : OPDS_PRESETS[0].id);
  const [sourceName, setSourceName] = useState(
    isLightNovel ? t("library.lightNovel.defaultSourceName", "轻小说文库") : OPDS_PRESETS[0].title,
  );
  const [address, setAddress] = useState(isLightNovel ? WENKU8_SOURCE_URL : OPDS_PRESETS[0].url);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [query, setQuery] = useState("");
  const [directUrl, setDirectUrl] = useState("");
  const [localBusy, setLocalBusy] = useState(false);
  const [importingKey, setImportingKey] = useState<string | null>(null);
  const [downloadChoices, setDownloadChoices] = useState<{
    book: BookSourceBook;
    downloads: BookSourceDownload[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const autoConnected = useRef(false);
  const preset = OPDS_PRESETS.find((item) => item.id === sourceId);
  const matchingSavedSources = savedSources.filter((source) => source.kind === kind);
  const savedSource = matchingSavedSources.find((source) => source.id === sourceId);
  const {
    page,
    historyLength,
    busy: browserBusy,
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
  const busy = localBusy || browserBusy || importingKey !== null;

  useEffect(() => {
    if (!isLightNovel || !sourcesHydrated || autoConnected.current) return;
    autoConnected.current = true;
    const latestSavedSource = savedSources
      .filter((source) => source.kind === "light-novel")
      .sort((left, right) => right.updatedAt - left.updatedAt)[0];
    if (latestSavedSource) {
      setSourceId(latestSavedSource.id);
      setSourceName(latestSavedSource.name);
      setAddress(latestSavedSource.url);
      setUsername(latestSavedSource.username ?? "");
      setPassword(latestSavedSource.password ?? "");
      void connectSource(
        createLightNovelSourceAdapter(
          latestSavedSource.url,
          latestSavedSource.username ?? "",
          latestSavedSource.password ?? "",
        ),
      );
      return;
    }
    void connectSource(createLightNovelSourceAdapter(WENKU8_SOURCE_URL));
  }, [connectSource, isLightNovel, savedSources, sourcesHydrated]);

  const s = useMemo(
    () =>
      StyleSheet.create({
        container: { flex: 1, backgroundColor: colors.background },
        header: {
          paddingHorizontal: layout.horizontalPadding,
          paddingVertical: 10,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: colors.border,
        },
        headerInner: {
          width: "100%",
          maxWidth: layout.centeredContentWidth,
          alignSelf: "center",
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
        },
        iconButton: {
          width: 38,
          height: 38,
          borderRadius: radius.full,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: colors.card,
        },
        title: {
          flex: 1,
          fontSize: fontSize.lg,
          fontWeight: fontWeight.semibold,
          color: colors.foreground,
        },
        content: {
          flex: 1,
          width: "100%",
          maxWidth: layout.centeredContentWidth,
          alignSelf: "center",
        },
        scroll: { padding: layout.horizontalPadding, paddingBottom: 36, gap: 12 },
        tabs: {
          flexDirection: "row",
          padding: 4,
          borderRadius: radius.xl,
          backgroundColor: colors.card,
          gap: 4,
        },
        tab: {
          flex: 1,
          height: 38,
          borderRadius: radius.lg,
          alignItems: "center",
          justifyContent: "center",
          flexDirection: "row",
          gap: 6,
        },
        tabActive: { backgroundColor: colors.primary },
        tabText: {
          fontSize: fontSize.sm,
          fontWeight: fontWeight.medium,
          color: colors.mutedForeground,
        },
        tabTextActive: { color: colors.primaryForeground },
        card: {
          borderRadius: radius.xl,
          borderWidth: 1,
          borderColor: withOpacity(colors.border, 0.9),
          backgroundColor: colors.card,
          padding: 12,
          gap: 5,
        },
        cardSelected: {
          borderColor: colors.primary,
          backgroundColor: withOpacity(colors.primary, 0.08),
        },
        cardTitleRow: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        },
        cardTitle: {
          fontSize: fontSize.base,
          fontWeight: fontWeight.semibold,
          color: colors.foreground,
        },
        cardDesc: { fontSize: fontSize.xs, lineHeight: 18, color: colors.mutedForeground },
        badge: {
          paddingHorizontal: 7,
          paddingVertical: 2,
          borderRadius: radius.full,
          backgroundColor: withOpacity(colors.primary, 0.12),
        },
        badgeText: { fontSize: 10, color: colors.primary, fontWeight: fontWeight.semibold },
        input: {
          minHeight: 46,
          borderRadius: radius.xl,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.card,
          paddingHorizontal: 13,
          fontSize: fontSize.sm,
          color: colors.foreground,
        },
        primaryButton: {
          minHeight: 46,
          borderRadius: radius.xl,
          backgroundColor: colors.primary,
          alignItems: "center",
          justifyContent: "center",
          flexDirection: "row",
          gap: 8,
          paddingHorizontal: 14,
        },
        primaryText: {
          color: colors.primaryForeground,
          fontSize: fontSize.sm,
          fontWeight: fontWeight.semibold,
        },
        secondaryButton: {
          minHeight: 36,
          borderRadius: radius.full,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.card,
          paddingHorizontal: 12,
          alignItems: "center",
          justifyContent: "center",
          flexDirection: "row",
          gap: 6,
        },
        secondaryText: {
          color: colors.foreground,
          fontSize: fontSize.xs,
          fontWeight: fontWeight.medium,
        },
        savedSourceRow: { flexDirection: "row", alignItems: "center", gap: 8 },
        deleteButton: {
          width: 40,
          height: 40,
          borderRadius: radius.full,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: colors.card,
        },
        row: { flexDirection: "row", alignItems: "center", gap: 8 },
        helper: { fontSize: fontSize.xs, lineHeight: 18, color: colors.mutedForeground },
        error: { fontSize: fontSize.sm, lineHeight: 20, color: "#dc2626" },
        sectionTitle: {
          fontSize: fontSize.base,
          fontWeight: fontWeight.semibold,
          color: colors.foreground,
        },
        book: {
          borderRadius: radius.xl,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.card,
          padding: 12,
          gap: 7,
        },
        bookTitle: {
          fontSize: fontSize.base,
          fontWeight: fontWeight.semibold,
          color: colors.foreground,
        },
        author: { fontSize: fontSize.sm, color: colors.mutedForeground },
        summary: { fontSize: fontSize.xs, lineHeight: 18, color: colors.mutedForeground },
        acquisitionRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 2 },
        acquisitionButton: {
          paddingHorizontal: 12,
          paddingVertical: 7,
          borderRadius: radius.full,
          backgroundColor: colors.primary,
        },
        acquisitionText: {
          color: colors.primaryForeground,
          fontSize: fontSize.xs,
          fontWeight: fontWeight.semibold,
        },
        navButton: {
          borderRadius: radius.xl,
          borderWidth: 1,
          borderColor: colors.border,
          paddingHorizontal: 12,
          paddingVertical: 11,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
        },
        state: { paddingVertical: 40, alignItems: "center", gap: 10 },
        stateText: { fontSize: fontSize.sm, color: colors.mutedForeground, textAlign: "center" },
      }),
    [colors, layout.centeredContentWidth, layout.horizontalPadding],
  );

  const describeReason = (reason: BookSourceErrorReason) => {
    const messages: Record<BookSourceErrorReason, [string, string]> = {
      url: ["library.opds.invalidUrl", "请输入有效的 HTTP(S) 书库或文件地址。"],
      credentials: ["library.opds.badCredentials", "书库拒绝登录，请检查账号和密码。"],
      permission: ["library.opds.noPermission", "当前账号没有下载这本书的权限。"],
      feed: isLightNovel
        ? ["library.lightNovel.badFeed", "该地址没有返回有效的轻小说目录。"]
        : ["library.opds.badFeed", "该地址没有返回有效的 OPDS 书目。"],
      link: ["library.opds.badLink", "书目中包含不受支持的链接。"],
      download: ["library.opds.badDownload", "下载内容不是有效的 EPUB 或 PDF 文件。"],
      upload: ["library.calibre.uploadFailed", "服务器拒绝了上传，请检查文件格式和账号上传权限。"],
      size: ["library.opds.tooLarge", "文件超过 300 MB，无法通过应用直接导入。"],
      quota: ["library.opds.requestFailed", "已达到站点下载限制，请稍后重试。"],
      blocked: [
        "library.opds.blocked",
        "站点要求完成浏览器验证或暂时阻止了应用访问，请稍后重试或更换书源。",
      ],
      http: ["library.opds.requestFailed", "请求失败，请检查网络或稍后重试。"],
    };
    const item = messages[reason] ?? messages.http;
    return t(item[0], item[1]);
  };
  const describeError = (cause: unknown) => describeReason(toBookSourceError(cause).reason);
  const displayedError = error || (errorReason ? describeReason(errorReason) : null);

  const chooseSource = (id: string) => {
    const nextPreset = OPDS_PRESETS.find((item) => item.id === id);
    const nextSaved = savedSources.find((source) => source.id === id);
    setSourceId(id);
    setSourceName(nextSaved?.name ?? nextPreset?.title ?? "");
    setAddress(nextSaved?.url ?? nextPreset?.url ?? "");
    setUsername(nextSaved?.username ?? "");
    setPassword(nextSaved?.password ?? "");
    reset();
    setError(null);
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
    Alert.alert(t("library.opds.sourceSaved", "书库已保存"));
  };

  const deleteSavedSource = (id: string) => {
    removeSavedSource(id);
    if (sourceId !== id) return;
    reset();
    setError(null);
    setUsername("");
    setPassword("");
    if (isLightNovel) {
      setSourceId("wenku8");
      setSourceName(t("library.lightNovel.defaultSourceName", "轻小说文库"));
      setAddress(WENKU8_SOURCE_URL);
    } else {
      setSourceId(OPDS_PRESETS[0].id);
      setSourceName(OPDS_PRESETS[0].title);
      setAddress(OPDS_PRESETS[0].url);
    }
  };

  const restartSource = () => {
    reset();
    setError(null);
    setUsername("");
    setPassword("");
    if (isLightNovel) {
      setSourceId("wenku8");
      setAddress(WENKU8_SOURCE_URL);
      setSourceName(t("library.lightNovel.defaultSourceName", "轻小说文库"));
    } else {
      chooseSource(sourceId);
    }
  };

  const connect = async () => {
    if (busy) return;
    setLocalBusy(true);
    setError(null);
    clearError();
    try {
      await connectSource(
        isLightNovel
          ? createLightNovelSourceAdapter(address, username.trim(), password)
          : createOpdsSourceAdapter(address, username.trim(), password, preset?.searchTemplate),
      );
    } finally {
      setLocalBusy(false);
    }
  };

  const openHref = async (href: string, keepHistory = true) => {
    if (!page || busy) return;
    setError(null);
    clearError();
    await open(href, keepHistory);
  };

  const search = async () => {
    if (!page || busy) return;
    setError(null);
    clearError();
    await searchSource(query);
  };

  const goBack = () => {
    setError(null);
    clearError();
    back();
  };

  const importBytes = async (bytes: Uint8Array, filename: string): Promise<string> => {
    const tempFile = createTempImportFile(bytes, filename);
    try {
      const result = await importBooks([tempFile]);
      if (result.failures.length > 0 && result.imported.length === 0) {
        throw new BookSourceError("download");
      }
      return t("library.importResultSummary", {
        imported: result.imported.length,
        skipped: result.skippedDuplicates.length,
        failed: result.failures.length,
      });
    } finally {
      try {
        const file = new File(tempFile.uri);
        if (file.exists) file.delete();
      } catch {
        // Ignore temporary file cleanup failures.
      }
    }
  };

  const importAcquisition = async (book: BookSourceBook, acquisition: BookSourceDownload) => {
    if (busy || importingKey) return;
    const key = `${book.id}:${acquisition.href}`;
    setImportingKey(key);
    setError(null);
    try {
      const downloaded = await download(book, acquisition);
      if (!downloaded) return;
      const summary = await importBytes(downloaded.bytes, downloaded.filename);
      Alert.alert(t("common.success", "成功！"), summary, [
        { text: t("library.webdavImportContinue", "继续浏览"), style: "cancel" },
        {
          text: t("library.webdavImportBackToLibrary", "返回书库"),
          onPress: () => navigation.goBack(),
        },
      ]);
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setImportingKey(null);
    }
  };

  const prepareDownload = async (book: BookSourceBook, acquisition: BookSourceDownload) => {
    if (busy || importingKey) return;
    const choices = await getDownloadOptions(book, acquisition);
    if (choices === null) return;
    if (choices.length === 0) {
      await importAcquisition(book, acquisition);
      return;
    }
    setDownloadChoices({ book, downloads: choices });
  };

  const importDirect = async () => {
    if (busy || !directUrl.trim()) return;
    setLocalBusy(true);
    setError(null);
    clearError();
    try {
      const downloaded = await downloadBookFromUrl(directUrl);
      const summary = await importBytes(downloaded.bytes, downloaded.filename);
      setDirectUrl("");
      Alert.alert(t("common.success", "成功！"), summary);
    } catch (cause) {
      setError(describeError(cause));
    } finally {
      setLocalBusy(false);
    }
  };

  return (
    <SafeAreaView style={s.container} edges={["top", "bottom"]}>
      <View style={s.header}>
        <View style={s.headerInner}>
          <TouchableOpacity
            style={s.iconButton}
            onPress={() => navigation.goBack()}
            accessibilityRole="button"
          >
            <ChevronLeftIcon size={20} color={colors.foreground} />
          </TouchableOpacity>
          <Text style={s.title}>
            {isLightNovel
              ? t("library.lightNovel.title", "轻小说书源导入")
              : t("library.opds.title", "OPDS 公共书库与直链导入")}
          </Text>
        </View>
      </View>
      <View style={s.content}>
        <ScrollView contentContainerStyle={s.scroll} keyboardShouldPersistTaps="handled">
          {!isLightNovel && (
            <View style={s.tabs}>
              <TouchableOpacity
                style={[s.tab, mode === "catalog" && s.tabActive]}
                onPress={() => setMode("catalog")}
              >
                <GlobeIcon
                  size={16}
                  color={mode === "catalog" ? colors.primaryForeground : colors.mutedForeground}
                />
                <Text style={[s.tabText, mode === "catalog" && s.tabTextActive]}>
                  {t("library.opds.catalogTab", "OPDS 书库")}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[s.tab, mode === "url" && s.tabActive]}
                onPress={() => setMode("url")}
              >
                <LinkIcon
                  size={16}
                  color={mode === "url" ? colors.primaryForeground : colors.mutedForeground}
                />
                <Text style={[s.tabText, mode === "url" && s.tabTextActive]}>
                  {t("library.opds.urlTab", "EPUB/PDF URL")}
                </Text>
              </TouchableOpacity>
            </View>
          )}

          {!isLightNovel && mode === "url" ? (
            <>
              <TextInput
                style={s.input}
                placeholder="https://example.org/book.epub"
                placeholderTextColor={colors.mutedForeground}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                value={directUrl}
                onChangeText={setDirectUrl}
                editable={!busy}
              />
              <TouchableOpacity
                style={s.primaryButton}
                onPress={() => void importDirect()}
                disabled={busy || !directUrl.trim()}
              >
                {busy ? (
                  <Loader2Icon size={18} color={colors.primaryForeground} />
                ) : (
                  <BookOpenIcon size={18} color={colors.primaryForeground} />
                )}
                <Text style={s.primaryText}>{t("library.opds.importUrl", "下载并导入")}</Text>
              </TouchableOpacity>
              <Text style={s.helper}>
                {t(
                  "library.opds.legalNotice",
                  "仅支持 HTTP(S) 直链。请确认你有权下载和使用该文件；ReadAny 只保存到本地书库。",
                )}
              </Text>
            </>
          ) : !page ? (
            <>
              {!isLightNovel &&
                OPDS_PRESETS.map((item) => (
                  <TouchableOpacity
                    key={item.id}
                    style={[s.card, sourceId === item.id && s.cardSelected]}
                    onPress={() => chooseSource(item.id)}
                    disabled={busy}
                  >
                    <View style={s.cardTitleRow}>
                      <Text style={s.cardTitle}>{item.title}</Text>
                      {item.authRequired && (
                        <View style={s.badge}>
                          <Text style={s.badgeText}>{t("library.opds.member", "会员")}</Text>
                        </View>
                      )}
                    </View>
                    <Text style={s.cardDesc}>{item.description}</Text>
                  </TouchableOpacity>
                ))}
              {!isLightNovel && (
                <TouchableOpacity
                  style={[s.card, sourceId === "custom" && s.cardSelected]}
                  onPress={() => chooseSource("custom")}
                  disabled={busy}
                >
                  <Text style={s.cardTitle}>
                    {t("library.opds.customSource", "自定义 OPDS 书库")}
                  </Text>
                  <Text style={s.cardDesc}>
                    {t(
                      "library.opds.customSourceDesc",
                      "连接学校、机构或个人运营的合法 OPDS 目录。",
                    )}
                  </Text>
                </TouchableOpacity>
              )}
              {matchingSavedSources.map((source) => (
                <View key={source.id} style={s.savedSourceRow}>
                  <TouchableOpacity
                    style={[s.card, { flex: 1 }, sourceId === source.id && s.cardSelected]}
                    onPress={() => chooseSource(source.id)}
                    disabled={busy}
                  >
                    <Text style={s.cardTitle} numberOfLines={1}>
                      {source.name}
                    </Text>
                    <Text style={s.cardDesc} numberOfLines={1}>
                      {source.url}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={s.deleteButton}
                    onPress={() => deleteSavedSource(source.id)}
                    disabled={busy}
                  >
                    <Trash2Icon size={16} color={colors.mutedForeground} />
                  </TouchableOpacity>
                </View>
              ))}
              <TextInput
                style={s.input}
                placeholder={t("library.opds.sourceName", "书库名称")}
                placeholderTextColor={colors.mutedForeground}
                value={sourceName}
                onChangeText={setSourceName}
                editable={!busy}
              />
              <TextInput
                style={s.input}
                placeholder={
                  isLightNovel
                    ? "https://example.org/light-novels.json"
                    : "https://example.org/opds"
                }
                placeholderTextColor={colors.mutedForeground}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                value={address}
                onChangeText={setAddress}
                editable={!busy}
              />
              {(isLightNovel ||
                preset?.authRequired ||
                sourceId === "custom" ||
                Boolean(savedSource)) && (
                <>
                  <TextInput
                    style={s.input}
                    placeholder={t("library.opds.username", "用户名（可选）")}
                    placeholderTextColor={colors.mutedForeground}
                    autoCapitalize="none"
                    value={username}
                    onChangeText={setUsername}
                    editable={!busy}
                  />
                  {!preset?.usernameOnly && (
                    <TextInput
                      style={s.input}
                      placeholder={t("library.opds.password", "密码（可选）")}
                      placeholderTextColor={colors.mutedForeground}
                      secureTextEntry
                      value={password}
                      onChangeText={setPassword}
                      editable={!busy}
                    />
                  )}
                </>
              )}
              {preset?.authRequired && (
                <Text style={s.helper}>
                  {t(
                    "library.opds.standardEbooksHint",
                    "Standard Ebooks 完整目录面向 Patrons Circle 会员；请使用会员邮箱登录，密码留空。",
                  )}
                </Text>
              )}
              <View style={s.row}>
                <TouchableOpacity
                  style={[s.primaryButton, { flex: 1 }]}
                  onPress={() => void connect()}
                  disabled={busy || !address.trim()}
                >
                  {busy ? (
                    <Loader2Icon size={18} color={colors.primaryForeground} />
                  ) : (
                    <GlobeIcon size={18} color={colors.primaryForeground} />
                  )}
                  <Text style={s.primaryText}>
                    {isLightNovel
                      ? t("library.lightNovel.openCatalog", "打开轻小说书源")
                      : t("library.opds.openCatalog", "打开书库")}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={s.secondaryButton}
                  onPress={saveSource}
                  disabled={busy || !sourceName.trim() || !address.trim()}
                >
                  <Text style={s.secondaryText}>
                    {savedSource
                      ? t("common.save", "保存")
                      : t("library.opds.saveSource", "保存书库")}
                  </Text>
                </TouchableOpacity>
              </View>
            </>
          ) : (
            <>
              <View style={s.row}>
                <TouchableOpacity
                  style={[s.secondaryButton, historyLength === 0 && { opacity: 0.45 }]}
                  onPress={goBack}
                  disabled={busy || historyLength === 0}
                >
                  <ChevronLeftIcon size={15} color={colors.foreground} />
                  <Text style={s.secondaryText}>{t("library.opds.back", "返回")}</Text>
                </TouchableOpacity>
                <TouchableOpacity style={s.secondaryButton} onPress={restartSource} disabled={busy}>
                  <Text style={s.secondaryText}>{t("library.opds.switchSource", "更换书库")}</Text>
                </TouchableOpacity>
              </View>
              <View style={s.row}>
                <TextInput
                  style={[s.input, { flex: 1 }]}
                  placeholder={
                    isLightNovel
                      ? t("library.lightNovel.search", "搜索轻小说")
                      : t("library.opds.search", "搜索书库")
                  }
                  placeholderTextColor={colors.mutedForeground}
                  value={query}
                  onChangeText={setQuery}
                  returnKeyType="search"
                  onSubmitEditing={() => void search()}
                  editable={!busy}
                />
                <TouchableOpacity
                  style={s.iconButton}
                  onPress={() => void search()}
                  disabled={busy}
                >
                  <SearchIcon size={19} color={colors.foreground} />
                </TouchableOpacity>
              </View>
              <Text style={s.sectionTitle}>
                {page.title ||
                  preset?.title ||
                  savedSource?.name ||
                  (isLightNovel
                    ? t("library.lightNovel.catalog", "轻小说目录")
                    : t("library.opds.catalog", "OPDS 目录"))}
              </Text>
              {busy && (
                <View style={s.state}>
                  <ActivityIndicator color={colors.primary} />
                  <Text style={s.stateText}>{t("library.opds.working", "正在处理，请稍候…")}</Text>
                </View>
              )}
              {page.navigation.map((link) => (
                <TouchableOpacity
                  key={link.href}
                  style={s.navButton}
                  onPress={() => void openHref(link.href)}
                  disabled={busy}
                >
                  <Text style={s.cardTitle}>{link.title}</Text>
                  <Text style={s.author}>›</Text>
                </TouchableOpacity>
              ))}
              {page.books.length === 0 && page.navigation.length === 0 && !busy && (
                <View style={s.state}>
                  <Text style={s.stateText}>
                    {t("library.opds.empty", "此目录没有可导入的 EPUB 或 PDF。")}
                  </Text>
                </View>
              )}
              {page.books.map((book) => (
                <View key={book.id} style={s.book}>
                  <Text style={s.bookTitle}>{book.title}</Text>
                  <Text style={s.author}>
                    {book.author || t("library.calibre.unknownAuthor", "未知作者")}
                  </Text>
                  {book.summary && (
                    <Text style={s.summary} numberOfLines={3}>
                      {book.summary}
                    </Text>
                  )}
                  <View style={s.acquisitionRow}>
                    {book.downloads.map((acquisition) => {
                      const key = `${book.id}:${acquisition.href}`;
                      const loading = importingKey === key;
                      return (
                        <TouchableOpacity
                          key={key}
                          style={[s.acquisitionButton, (busy || importingKey) && { opacity: 0.55 }]}
                          onPress={() => void prepareDownload(book, acquisition)}
                          disabled={busy || Boolean(importingKey)}
                        >
                          {loading && <Loader2Icon size={13} color={colors.primaryForeground} />}
                          <Text style={s.acquisitionText}>{acquisition.format.toUpperCase()}</Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                  {downloadChoices?.book.id === book.id && (
                    <View style={s.acquisitionRow}>
                      {downloadChoices.downloads.map((choice) => (
                        <TouchableOpacity
                          key={choice.id}
                          style={[s.secondaryButton, busy && { opacity: 0.55 }]}
                          onPress={() => {
                            setDownloadChoices(null);
                            void importAcquisition(book, choice);
                          }}
                          disabled={busy}
                        >
                          <Text style={s.secondaryText}>
                            {choice.title || choice.format.toUpperCase()}
                          </Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  )}
                </View>
              ))}
              {page.next && (
                <TouchableOpacity
                  style={s.primaryButton}
                  onPress={() => void openHref(page.next ?? "")}
                  disabled={busy}
                >
                  <Text style={s.primaryText}>{t("library.opds.next", "下一页")}</Text>
                </TouchableOpacity>
              )}
            </>
          )}

          {displayedError && <Text style={s.error}>{displayedError}</Text>}
        </ScrollView>
      </View>
    </SafeAreaView>
  );
}
