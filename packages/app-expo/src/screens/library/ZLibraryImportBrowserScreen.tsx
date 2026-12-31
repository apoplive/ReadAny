import {
  BookOpenIcon,
  ChevronLeftIcon,
  GlobeIcon,
  LinkIcon,
  Loader2Icon,
  RefreshCwIcon,
  SearchIcon,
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
} from "@readany/core/import/book-source";
import {
  ZLIBRARY_DEFAULT_URL,
  createZLibrarySourceAdapter,
  discoverZLibraryBaseUrl,
  resolveZLibraryBaseUrl,
} from "@readany/core/import/zlibrary-client";
import { getPlatformService } from "@readany/core/services/platform";
import { File, Paths } from "expo-file-system";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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

type Props = NativeStackScreenProps<RootStackParamList, "ZLibraryImportBrowser">;

const STORAGE_KEY = "readany_zlibrary_config_v1";
const LANGUAGES = [
  { value: "all", label: "全部" },
  { value: "chinese", label: "简体中文" },
  { value: "traditional chinese", label: "繁體中文" },
  { value: "english", label: "English" },
  { value: "japanese", label: "日本語" },
] as const;
const FORMATS = ["all", "EPUB", "PDF", "MOBI", "AZW3", "FB2", "TXT"] as const;

interface StoredConfig {
  baseUrl?: string;
  email?: string;
  userId?: string;
  userKey?: string;
  language?: string;
  format?: string;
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

function saveTempImportFile(bytes: Uint8Array, originalName: string) {
  const safeName =
    originalName.replace(/[\\/:*?"<>|]/g, "_").trim() || `zlibrary-${Date.now()}.epub`;
  const file = new File(Paths.cache, `readany-zlibrary-${Date.now()}-${safeName}`);
  if (file.exists) file.delete();
  file.write(bytes);
  return { uri: file.uri, name: safeName };
}

export function ZLibraryImportBrowserScreen({ navigation }: Props) {
  const { t } = useTranslation();
  const colors = useColors();
  const layout = useResponsiveLayout();
  const importBooks = useLibraryStore((state) => state.importBooks);

  const [baseUrl, setBaseUrl] = useState(ZLIBRARY_DEFAULT_URL);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [userId, setUserId] = useState("");
  const [userKey, setUserKey] = useState("");
  const [language, setLanguage] = useState("all");
  const [format, setFormat] = useState("all");
  const [showSession, setShowSession] = useState(false);
  const [loadingSaved, setLoadingSaved] = useState(true);
  const [connected, setConnected] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [importingKey, setImportingKey] = useState<string | null>(null);
  const [imported, setImported] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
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

  const busy = browsing || connecting || discovering || importingKey !== null;
  const displayedError = error || (errorReason ? describeReason(errorReason) : null);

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
        },
        title: { flex: 1, fontSize: fontSize.lg, fontWeight: fontWeight.semibold, color: colors.foreground },
        content: { flex: 1 },
        scroll: {
          width: "100%",
          maxWidth: layout.centeredContentWidth,
          alignSelf: "center",
          padding: layout.horizontalPadding,
          paddingBottom: 36,
          gap: 12,
        },
        sectionTitle: { fontSize: fontSize.base, fontWeight: fontWeight.semibold, color: colors.foreground },
        label: { fontSize: fontSize.sm, fontWeight: fontWeight.medium, color: colors.foreground },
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
        row: { flexDirection: "row", alignItems: "center", gap: 8 },
        wrap: { flexDirection: "row", flexWrap: "wrap", gap: 7 },
        chip: {
          paddingHorizontal: 11,
          paddingVertical: 7,
          borderRadius: radius.full,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.card,
        },
        chipActive: { borderColor: colors.primary, backgroundColor: withOpacity(colors.primary, 0.12) },
        chipText: { fontSize: fontSize.xs, color: colors.mutedForeground },
        chipTextActive: { color: colors.primary, fontWeight: fontWeight.semibold },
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
          minHeight: 38,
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
        secondaryText: { color: colors.foreground, fontSize: fontSize.xs, fontWeight: fontWeight.medium },
        helper: { fontSize: fontSize.xs, lineHeight: 18, color: colors.mutedForeground },
        error: { fontSize: fontSize.sm, lineHeight: 20, color: "#dc2626" },
        book: {
          borderRadius: radius.xl,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.card,
          padding: 12,
          gap: 7,
        },
        bookTitle: { fontSize: fontSize.base, fontWeight: fontWeight.semibold, color: colors.foreground },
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

  function describeReason(reason: BookSourceErrorReason) {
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
    const item = messages[reason] ?? messages.http;
    return t(item[0], item[1]);
  }

  const persist = useCallback(async (next: StoredConfig) => {
    try {
      await getPlatformService().kvSetItem(STORAGE_KEY, JSON.stringify(next));
    } catch (cause) {
      console.warn("[ZLibrary] Failed to persist config:", cause);
    }
  }, []);

  const connectWith = useCallback(
    async (config: StoredConfig & { password?: string }) => {
      setError(null);
      clearError();
      let nextBaseUrl = config.baseUrl?.trim() || ZLIBRARY_DEFAULT_URL;
      try {
        const resolved = await resolveZLibraryBaseUrl(nextBaseUrl);
        if (resolved !== nextBaseUrl) {
          nextBaseUrl = resolved;
          setBaseUrl(resolved);
        }
      } catch {
        // The connection request will surface the final network error.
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
      let session = nextUserId && nextUserKey ? { userId: nextUserId, userKey: nextUserKey } : undefined;
      const instance = createZLibrarySourceAdapter(
        {
          baseUrl: nextBaseUrl,
          email: nextEmail,
          password: config.password,
          userId: nextUserId || undefined,
          userKey: nextUserKey || undefined,
          onSession: (next) => {
            session = next;
            setUserId(next.userId);
            setUserKey(next.userKey);
            void persist({
              baseUrl: nextBaseUrl,
              email: nextEmail,
              userId: next.userId,
              userKey: next.userKey,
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
      const ok = await connectSource(instance);
      if (ok) {
        setConnected(true);
        await persist({
          baseUrl: nextBaseUrl,
          email: nextEmail,
          userId: session?.userId,
          userKey: session?.userKey,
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
          setConnecting(true);
          void connectWith({
            ...saved,
            baseUrl: savedBaseUrl,
            language: savedLanguage,
            format: savedFormat,
          }).finally(() => setConnecting(false));
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingSaved(false);
      });
    return () => {
      cancelled = true;
    };
  }, [connectWith]);

  const handleConnect = async () => {
    if (busy) return;
    setConnecting(true);
    try {
      await connectWith({ baseUrl, email, password, userId, userKey, language, format });
    } finally {
      setConnecting(false);
    }
  };

  const handleDiscover = async () => {
    if (busy) return;
    setDiscovering(true);
    setError(null);
    try {
      const discovered = await discoverZLibraryBaseUrl();
      setBaseUrl(discovered);
      Alert.alert(t("library.zlibrary.discovered", "已找到可用站点：{{url}}", { url: discovered }));
    } catch (cause) {
      setError(describeReason(cause instanceof BookSourceError ? cause.reason : "http"));
    } finally {
      setDiscovering(false);
    }
  };

  const importAcquisition = async (book: BookSourceBook, acquisition: BookSourceDownload) => {
    if (busy) return;
    const key = `${book.id}:${acquisition.href}`;
    setImportingKey(key);
    setError(null);
    try {
      const downloaded = await download(book, acquisition);
      if (!downloaded) return;
      const tempFile = saveTempImportFile(downloaded.bytes, downloaded.filename);
      try {
        const result = await importBooks([tempFile]);
        if (result.failures.length > 0 && result.imported.length === 0) {
          throw new BookSourceError("download");
        }
        setImported((previous) => new Set(previous).add(key));
        Alert.alert(
          t("common.success", "成功！"),
          t("library.importResultSummary", {
            imported: result.imported.length,
            skipped: result.skippedDuplicates.length,
            failed: result.failures.length,
          }),
          [
            { text: t("library.webdavImportContinue", "继续浏览"), style: "cancel" },
            {
              text: t("library.webdavImportBackToLibrary", "返回书库"),
              onPress: () => navigation.goBack(),
            },
          ],
        );
      } finally {
        try {
          const file = new File(tempFile.uri);
          if (file.exists) file.delete();
        } catch {
          // Ignore temporary file cleanup failures.
        }
      }
    } catch (cause) {
      setError(describeReason(cause instanceof BookSourceError ? cause.reason : "download"));
    } finally {
      setImportingKey(null);
    }
  };

  const disconnect = () => {
    reset();
    setConnected(false);
    setImported(new Set());
    setQuery("");
    setPassword("");
    setError(null);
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
          <Text style={s.title}>{t("library.zlibrary.title", "从 Z-Library 导入书籍")}</Text>
        </View>
      </View>
      <View style={s.content}>
        <ScrollView contentContainerStyle={s.scroll} keyboardShouldPersistTaps="handled">
          {loadingSaved ? (
            <View style={s.state}>
              <ActivityIndicator color={colors.primary} />
              <Text style={s.stateText}>{t("library.zlibrary.loading", "正在读取登录信息…")}</Text>
            </View>
          ) : !connected ? (
            <>
              <Text style={s.helper}>
                {t(
                  "library.zlibrary.description",
                  "使用你自己的 Z-Library 账户搜索、浏览并下载合法的电子书到本地书库。ReadAny 不托管任何图书。",
                )}
              </Text>
              <Text style={s.label}>{t("library.zlibrary.baseUrl", "Z-Library 站点地址")}</Text>
              <View style={s.row}>
                <TextInput
                  style={[s.input, { flex: 1 }]}
                  placeholder={ZLIBRARY_DEFAULT_URL}
                  placeholderTextColor={colors.mutedForeground}
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  value={baseUrl}
                  onChangeText={setBaseUrl}
                  editable={!busy}
                />
                <TouchableOpacity
                  style={s.secondaryButton}
                  onPress={() => void handleDiscover()}
                  disabled={busy}
                >
                  {discovering ? (
                    <Loader2Icon size={16} color={colors.foreground} />
                  ) : (
                    <RefreshCwIcon size={16} color={colors.foreground} />
                  )}
                  <Text style={s.secondaryText}>{t("library.zlibrary.discover", "自动查找")}</Text>
                </TouchableOpacity>
              </View>
              <Text style={s.label}>{t("library.zlibrary.email", "邮箱")}</Text>
              <TextInput
                style={s.input}
                placeholder="name@example.com"
                placeholderTextColor={colors.mutedForeground}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                autoComplete="username"
                value={email}
                onChangeText={setEmail}
                editable={!busy}
              />
              <Text style={s.label}>{t("library.zlibrary.password", "密码")}</Text>
              <TextInput
                style={s.input}
                placeholder={t("library.zlibrary.password", "密码")}
                placeholderTextColor={colors.mutedForeground}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="current-password"
                value={password}
                onChangeText={setPassword}
                editable={!busy}
              />
              <Text style={s.label}>{t("library.zlibrary.language", "搜索语言")}</Text>
              <View style={s.wrap}>
                {LANGUAGES.map((item) => (
                  <TouchableOpacity
                    key={item.value}
                    style={[s.chip, language === item.value && s.chipActive]}
                    onPress={() => setLanguage(item.value)}
                    disabled={busy}
                  >
                    <Text style={[s.chipText, language === item.value && s.chipTextActive]}>
                      {item.label}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              <Text style={s.label}>{t("library.zlibrary.format", "搜索格式")}</Text>
              <View style={s.wrap}>
                {FORMATS.map((item) => (
                  <TouchableOpacity
                    key={item}
                    style={[s.chip, format === item && s.chipActive]}
                    onPress={() => setFormat(item)}
                    disabled={busy}
                  >
                    <Text style={[s.chipText, format === item && s.chipTextActive]}>
                      {item === "all" ? t("common.all", "全部") : item}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
              <TouchableOpacity onPress={() => setShowSession((value) => !value)}>
                <Text style={[s.helper, { textDecorationLine: "underline" }]}>
                  {showSession
                    ? t("library.zlibrary.hideSession", "收起会话凭据")
                    : t("library.zlibrary.useSession", "使用浏览器会话 Cookie 登录（高级）")}
                </Text>
              </TouchableOpacity>
              {showSession ? (
                <>
                  <TextInput
                    style={s.input}
                    placeholder="remix_userid"
                    placeholderTextColor={colors.mutedForeground}
                    autoCapitalize="none"
                    autoCorrect={false}
                    value={userId}
                    onChangeText={setUserId}
                    editable={!busy}
                  />
                  <TextInput
                    style={s.input}
                    placeholder="remix_userkey"
                    placeholderTextColor={colors.mutedForeground}
                    autoCapitalize="none"
                    autoCorrect={false}
                    secureTextEntry
                    value={userKey}
                    onChangeText={setUserKey}
                    editable={!busy}
                  />
                  <Text style={s.helper}>
                    {t(
                      "library.zlibrary.sessionHelp",
                      "在浏览器登录 Z-Library 后，从 Cookie 中复制这两个值。二者同时填写即可免密码登录。",
                    )}
                  </Text>
                </>
              ) : null}
              <Text style={s.helper}>
                {t(
                  "library.zlibrary.securityNotice",
                  "密码仅用于本次登录，不会保存；登录成功后的会话凭据会保存在本机。请确认你有权下载所选择的内容。",
                )}
              </Text>
              <TouchableOpacity
                style={[s.primaryButton, busy && { opacity: 0.6 }]}
                onPress={() => void handleConnect()}
                disabled={busy}
              >
                {busy ? (
                  <Loader2Icon size={18} color={colors.primaryForeground} />
                ) : (
                  <BookOpenIcon size={18} color={colors.primaryForeground} />
                )}
                <Text style={s.primaryText}>
                  {busy
                    ? t("library.zlibrary.connecting", "正在连接…")
                    : t("library.zlibrary.connect", "登录并打开书库")}
                </Text>
              </TouchableOpacity>
            </>
          ) : (
            <>
              <View style={s.row}>
                <TouchableOpacity
                  style={[s.secondaryButton, historyLength === 0 && { opacity: 0.45 }]}
                  onPress={back}
                  disabled={busy || historyLength === 0}
                >
                  <ChevronLeftIcon size={15} color={colors.foreground} />
                  <Text style={s.secondaryText}>{t("library.opds.back", "返回")}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={s.secondaryButton}
                  onPress={() => void open(adapter?.defaultHref ?? "zlibrary://root")}
                  disabled={busy}
                >
                  <BookOpenIcon size={15} color={colors.foreground} />
                  <Text style={s.secondaryText}>{t("library.zlibrary.home", "书库首页")}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={s.secondaryButton}
                  onPress={() => void open("zlibrary://popular")}
                  disabled={busy}
                >
                  <RefreshCwIcon size={15} color={colors.foreground} />
                  <Text style={s.secondaryText}>{t("library.zlibrary.popular", "热门")}</Text>
                </TouchableOpacity>
              </View>
              <View style={s.row}>
                <TextInput
                  style={[s.input, { flex: 1 }]}
                  placeholder={t("library.zlibrary.searchPlaceholder", "书名、作者或 ISBN")}
                  placeholderTextColor={colors.mutedForeground}
                  value={query}
                  onChangeText={setQuery}
                  returnKeyType="search"
                  onSubmitEditing={() => void searchSource(query)}
                  editable={!busy}
                />
                <TouchableOpacity
                  style={s.iconButton}
                  onPress={() => void searchSource(query)}
                  disabled={busy || !adapter}
                >
                  <SearchIcon size={19} color={colors.foreground} />
                </TouchableOpacity>
              </View>
              <View style={[s.row, { justifyContent: "space-between" }]}>
                <Text style={s.sectionTitle} numberOfLines={1}>
                  {page?.title || "Z-Library"}
                </Text>
                <TouchableOpacity onPress={disconnect} disabled={busy}>
                  <Text style={[s.helper, { textDecorationLine: "underline" }]}>
                    {t("library.zlibrary.changeAccount", "更换账号")}
                  </Text>
                </TouchableOpacity>
              </View>
              {page?.navigation.map((link) => (
                <TouchableOpacity
                  key={link.href}
                  style={s.navButton}
                  onPress={() => void open(link.href)}
                  disabled={busy}
                >
                  <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>{link.title}</Text>
                  <Text style={{ color: colors.mutedForeground }}>›</Text>
                </TouchableOpacity>
              ))}
              {page?.books.map((book) => (
                <View key={book.id} style={s.book}>
                  <Text style={s.bookTitle}>{book.title}</Text>
                  <Text style={s.author}>
                    {book.author || t("library.calibre.unknownAuthor", "未知作者")}
                    {book.language ? ` · ${book.language}` : ""}
                  </Text>
                  {book.summary ? (
                    <Text style={s.summary} numberOfLines={3}>
                      {book.summary}
                    </Text>
                  ) : null}
                  <View style={s.acquisitionRow}>
                    {book.downloads.map((acquisition) => {
                      const key = `${book.id}:${acquisition.href}`;
                      const isImporting = importingKey === key;
                      return (
                        <TouchableOpacity
                          key={key}
                          style={[s.acquisitionButton, (busy || imported.has(key)) && { opacity: 0.55 }]}
                          onPress={() => void importAcquisition(book, acquisition)}
                          disabled={busy || imported.has(key)}
                        >
                          {isImporting ? (
                            <Loader2Icon size={14} color={colors.primaryForeground} />
                          ) : null}
                          <Text style={s.acquisitionText}>
                            {imported.has(key)
                              ? t("library.opds.added", "已导入")
                              : acquisition.format.toUpperCase()}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>
              ))}
              {page && page.books.length === 0 && page.navigation.length === 0 ? (
                <Text style={s.stateText}>{t("library.zlibrary.empty", "没有找到可导入的电子书。")}</Text>
              ) : null}
              {page?.next ? (
                <TouchableOpacity
                  style={s.secondaryButton}
                  onPress={() => void open(page.next ?? "")}
                  disabled={busy}
                >
                  <LinkIcon size={15} color={colors.foreground} />
                  <Text style={s.secondaryText}>{t("library.opds.next", "下一页")}</Text>
                </TouchableOpacity>
              ) : null}
            </>
          )}
          {busy && !connecting ? (
            <View style={s.row}>
              <ActivityIndicator size="small" color={colors.primary} />
              <Text style={s.helper}>
                {importingKey
                  ? t("library.importing", "正在导入…")
                  : t("library.opds.working", "正在处理，请稍候…")}
              </Text>
            </View>
          ) : null}
          {displayedError ? <Text style={s.error}>{displayedError}</Text> : null}
        </ScrollView>
      </View>
    </SafeAreaView>
  );
}
