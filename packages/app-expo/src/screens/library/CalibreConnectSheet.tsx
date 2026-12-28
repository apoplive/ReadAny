import { CalibreWebClient, CalibreWebError } from "@readany/core/import/calibre-web-client";
import { useResponsiveLayout } from "@/hooks/use-responsive-layout";
import { fontSize, fontWeight, radius, useColors, withOpacity } from "@/styles/theme";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { getPlatformService } from "@readany/core/services";

const CALIBRE_IMPORT_TEMPORARY_CONFIG_KEY = "readany.calibre.temporary.config";
const CALIBRE_IMPORT_TEMPORARY_SECRET_KEY = "readany.calibre.temporary.secret";

interface StoredCalibreInput {
  address: string;
  username: string;
  password: string;
}

interface PersistedCalibreInput {
  address: string;
  username: string;
}

interface CalibreConnectSheetProps {
  visible: boolean;
  onClose: () => void;
  onConnected: (client: CalibreWebClient, credentials: StoredCalibreInput) => void;
}

export function CalibreConnectSheet({
  visible,
  onClose,
  onConnected,
}: CalibreConnectSheetProps) {
  const { t } = useTranslation();
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const layout = useResponsiveLayout();

  const [address, setAddress] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    void (async () => {
      const platform = getPlatformService();
      try {
        const [rawConfig, savedPassword] = await Promise.all([
          platform.kvGetItem(CALIBRE_IMPORT_TEMPORARY_CONFIG_KEY),
          platform.kvGetItem(CALIBRE_IMPORT_TEMPORARY_SECRET_KEY),
        ]);
        if (cancelled) return;
        if (rawConfig) {
          const parsed = JSON.parse(rawConfig) as PersistedCalibreInput;
          setAddress(parsed.address ?? "");
          setUsername(parsed.username ?? "");
        }
        if (savedPassword) {
          setPassword(savedPassword);
        }
      } catch (err) {
        console.warn("[import] failed to load saved calibre-web input", err);
      }
    })();
    setError(null);
    setSubmitting(false);
    return () => {
      cancelled = true;
    };
  }, [visible]);

  const insecure = address.trim().toLowerCase().startsWith("http://");
  const canSubmit = address.trim().length > 0 && !submitting;

  const s = useMemo(
    () =>
      StyleSheet.create({
        overlay: {
          flex: 1,
          backgroundColor: "rgba(0,0,0,0.36)",
          justifyContent: "flex-end",
        },
        sheet: {
          backgroundColor: colors.background,
          borderTopLeftRadius: 26,
          borderTopRightRadius: 26,
          paddingHorizontal: 20,
          paddingTop: 12,
          paddingBottom: Math.max(insets.bottom, 16) + 14,
          gap: 14,
          maxHeight: "92%",
        },
        keyboardWrap: {
          width: "100%",
          justifyContent: "flex-end",
        },
        handle: {
          alignSelf: "center",
          width: 38,
          height: 4,
          borderRadius: radius.full,
          backgroundColor: withOpacity(colors.border, 0.9),
        },
        title: {
          fontSize: fontSize.xl,
          fontWeight: fontWeight.semibold,
          color: colors.foreground,
        },
        subtitle: {
          fontSize: fontSize.sm,
          lineHeight: 20,
          color: colors.mutedForeground,
        },
        form: {
          gap: 12,
        },
        scroll: {
          flexGrow: 0,
        },
        scrollContent: {
          gap: 14,
          paddingBottom: 4,
        },
        field: {
          gap: 8,
        },
        label: {
          fontSize: fontSize.sm,
          fontWeight: fontWeight.medium,
          color: colors.foreground,
        },
        input: {
          height: 48,
          borderRadius: radius.xl,
          borderWidth: 1,
          borderColor: withOpacity(colors.border, 0.92),
          backgroundColor: colors.card,
          paddingHorizontal: 14,
          fontSize: fontSize.base,
          color: colors.foreground,
        },
        helper: {
          fontSize: fontSize.xs,
          lineHeight: 18,
          color: colors.mutedForeground,
        },
        warningBox: {
          borderRadius: radius.xl,
          paddingHorizontal: 12,
          paddingVertical: 10,
          backgroundColor: withOpacity("#d97706", 0.1),
          borderWidth: 1,
          borderColor: withOpacity("#d97706", 0.24),
        },
        warningText: {
          fontSize: fontSize.sm,
          lineHeight: 20,
          color: colors.foreground,
        },
        errorBox: {
          borderRadius: radius.xl,
          paddingHorizontal: 12,
          paddingVertical: 10,
          backgroundColor: withOpacity(colors.destructive, 0.08),
          borderWidth: 1,
          borderColor: withOpacity(colors.destructive, 0.18),
        },
        errorText: {
          fontSize: fontSize.sm,
          lineHeight: 20,
          color: colors.destructive,
        },
        footer: {
          flexDirection: "row",
          gap: 10,
        },
        secondaryBtn: {
          flex: 1,
          height: 48,
          borderRadius: radius.xl,
          backgroundColor: colors.card,
          borderWidth: 1,
          borderColor: withOpacity(colors.border, 0.9),
          alignItems: "center",
          justifyContent: "center",
        },
        primaryBtn: {
          flex: 1.2,
          height: 48,
          borderRadius: radius.xl,
          backgroundColor: canSubmit ? colors.primary : withOpacity(colors.primary, 0.45),
          alignItems: "center",
          justifyContent: "center",
          flexDirection: "row",
          gap: 8,
        },
        secondaryBtnText: {
          fontSize: fontSize.sm,
          fontWeight: fontWeight.medium,
          color: colors.foreground,
        },
        primaryBtnText: {
          fontSize: fontSize.sm,
          fontWeight: fontWeight.semibold,
          color: colors.primaryForeground,
        },
      }),
    [canSubmit, colors, insets.bottom],
  );

  const messageForReason = (reason: CalibreWebError["reason"]): string => {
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
      default:
        return t("library.calibre.requestFailed", "请求失败，请检查服务器地址和连接。");
    }
  };

  const handleConnect = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      const trimmedAddress = address.trim();
      const trimmedUsername = username.trim();
      const client = new CalibreWebClient(trimmedAddress, trimmedUsername, password);
      await client.connect();
      try {
        const platform = getPlatformService();
        await Promise.all([
          platform.kvSetItem(
            CALIBRE_IMPORT_TEMPORARY_CONFIG_KEY,
            JSON.stringify({
              address: trimmedAddress,
              username: trimmedUsername,
            } satisfies PersistedCalibreInput),
          ),
          platform.kvSetItem(CALIBRE_IMPORT_TEMPORARY_SECRET_KEY, password),
        ]);
      } catch (err) {
        console.warn("[import] failed to persist calibre-web input", err);
      }
      onConnected(client, {
        address: trimmedAddress,
        username: trimmedUsername,
        password,
      });
    } catch (err) {
      setError(
        err instanceof CalibreWebError
          ? messageForReason(err.reason)
          : err instanceof Error
            ? err.message
            : String(err),
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={s.overlay} onPress={onClose}>
        <KeyboardAvoidingView
          style={s.keyboardWrap}
          behavior={Platform.OS === "ios" ? "padding" : "height"}
        >
          <Pressable
            style={[
              s.sheet,
              layout.isTablet && {
                width: "100%",
              },
            ]}
            onPress={(event) => event.stopPropagation()}
          >
            <View style={s.handle} />
            <View>
              <Text style={s.title}>{t("library.calibre.title", "从 calibre-web 导入")}</Text>
              <Text style={s.subtitle}>
                {t(
                  "library.calibre.description",
                  "浏览远程书库并导入 EPUB，不会更改现有同步设置。",
                )}
              </Text>
            </View>

            <ScrollView
              style={s.scroll}
              contentContainerStyle={s.scrollContent}
              automaticallyAdjustKeyboardInsets={Platform.OS === "ios"}
              keyboardDismissMode="on-drag"
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              <View style={s.form}>
                <View style={s.field}>
                  <Text style={s.label}>{t("library.calibre.address", "服务器地址")}</Text>
                  <TextInput
                    style={s.input}
                    value={address}
                    onChangeText={setAddress}
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="url"
                    placeholder="https://calibre.example.com"
                    placeholderTextColor={colors.mutedForeground}
                  />
                </View>
                <View style={s.field}>
                  <Text style={s.label}>{t("library.calibre.username", "用户名")}</Text>
                  <TextInput
                    style={s.input}
                    value={username}
                    onChangeText={setUsername}
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder={t("library.calibre.username", "用户名")}
                    placeholderTextColor={colors.mutedForeground}
                  />
                </View>
                <View style={s.field}>
                  <Text style={s.label}>{t("library.calibre.password", "密码")}</Text>
                  <TextInput
                    style={s.input}
                    value={password}
                    onChangeText={setPassword}
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                    placeholder={t("library.calibre.password", "密码")}
                    placeholderTextColor={colors.mutedForeground}
                  />
                </View>

                {insecure ? (
                  <View style={s.warningBox}>
                    <Text style={s.warningText}>
                      {t(
                        "library.calibre.insecure",
                        "HTTP 连接不会加密账号凭据，建议使用 HTTPS。",
                      )}
                    </Text>
                  </View>
                ) : null}

                <Text style={s.helper}>
                  {t(
                    "library.calibre.helper",
                    "只支持不带用户名/密码的服务器地址；账号信息仅用于本次导入，保存在本机。",
                  )}
                </Text>
              </View>

              {error ? (
                <View style={s.errorBox}>
                  <Text style={s.errorText}>{error}</Text>
                </View>
              ) : null}
            </ScrollView>

            <View style={s.footer}>
              <TouchableOpacity style={s.secondaryBtn} onPress={onClose} activeOpacity={0.85}>
                <Text style={s.secondaryBtnText}>{t("common.cancel", "取消")}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={s.primaryBtn}
                onPress={handleConnect}
                activeOpacity={0.9}
                disabled={!canSubmit}
              >
                {submitting ? (
                  <ActivityIndicator size="small" color={colors.primaryForeground} />
                ) : null}
                <Text style={s.primaryBtnText}>
                  {submitting
                    ? t("library.calibre.working", "正在处理…")
                    : t("library.calibre.connectAndBrowse", "连接并浏览")}
                </Text>
              </TouchableOpacity>
            </View>
          </Pressable>
        </KeyboardAvoidingView>
      </Pressable>
    </Modal>
  );
}
