import {
  type MobileWebSessionRequest,
  cancelMobileWebSession,
  finishMobileWebSession,
  saveMobileWebSessionUserAgent,
  setMobileWebSessionListener,
} from "@/lib/platform/mobile-web-session";
import CookieManager from "@react-native-cookies/cookies";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  Modal,
  SafeAreaView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { WebView, type WebViewNavigation } from "react-native-webview";

const WENKU8_SESSION_URLS = [
  "https://www.wenku8.net/",
  "https://www.wenku8.cc/",
  "https://www.wenku8.com/",
];

const WEBVIEW_USER_AGENT_PROBE = `
  if (window.ReactNativeWebView) {
    window.ReactNativeWebView.postMessage(JSON.stringify({
      type: "readany-user-agent",
      userAgent: navigator.userAgent
    }));
  }
  true;
`;

export function MobileWebSessionDialog() {
  const { t } = useTranslation();
  const [request, setRequest] = useState<MobileWebSessionRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const currentUrlRef = useRef("");
  const userAgentRef = useRef("");

  useEffect(() => setMobileWebSessionListener(setRequest), []);

  useEffect(() => {
    if (!request) return;
    currentUrlRef.current = request.url;
    userAgentRef.current = "";
    setBusy(false);
    setError(null);
  }, [request]);

  const readCookieHeader = async (
    urls: string[],
  ): Promise<{ cookie: string; hasLogin: boolean }> => {
    const cookies = new Map<string, string>();
    for (const url of new Set(urls)) {
      try {
        const stored = await CookieManager.get(url);
        for (const [name, value] of Object.entries(stored)) {
          if (value.value) cookies.set(name, value.value);
        }
      } catch {
        // A WebView may only expose cookies for its current host.
      }
    }
    return {
      cookie: Array.from(cookies, ([name, value]) => `${name}=${value}`).join("; "),
      hasLogin: cookies.has("jieqiUserInfo"),
    };
  };

  const complete = async (requestToFinish = request) => {
    if (!requestToFinish || busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await readCookieHeader([
        currentUrlRef.current,
        requestToFinish.url,
        ...WENKU8_SESSION_URLS,
      ]);
      if (!result.cookie) {
        throw new Error(
          t("library.lightNovel.sessionNoCookies", "尚未检测到登录状态，请先完成登录。"),
        );
      }
      const userAgent = userAgentRef.current.trim();
      if (!userAgent) {
        throw new Error(
          t("library.lightNovel.sessionInitializing", "正在初始化浏览器环境，请稍后重试。"),
        );
      }
      try {
        await CookieManager.flush();
      } catch {
        // Some platforms keep WebView cookies automatically without an explicit flush API.
      }
      await saveMobileWebSessionUserAgent(userAgent);
      finishMobileWebSession(requestToFinish, {
        cookie: result.cookie,
        userAgent,
      });
      setRequest(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const cancel = () => {
    if (request) cancelMobileWebSession(request);
    setRequest(null);
    setError(null);
  };

  const handleNavigation = (navigation: WebViewNavigation) => {
    currentUrlRef.current = navigation.url;
    if (!/wenku8\.(?:net|cc|com)\//i.test(navigation.url) || /login\.php/i.test(navigation.url)) {
      return;
    }
    setTimeout(() => {
      void readCookieHeader([navigation.url, ...WENKU8_SESSION_URLS]).then((result) => {
        if (result.hasLogin && /(?:^|;\s*)cf_clearance=/.test(result.cookie)) {
          void complete(request);
        }
      });
    }, 600);
  };

  return (
    <Modal
      visible={Boolean(request)}
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={cancel}
    >
      <SafeAreaView style={styles.container}>
        <View style={styles.header}>
          <Text style={styles.title}>
            {t("library.lightNovel.sessionTitle", "验证并登录轻小说文库")}
          </Text>
          <TouchableOpacity style={styles.headerButton} onPress={cancel} disabled={busy}>
            <Text style={styles.headerButtonText}>{t("common.cancel", "取消")}</Text>
          </TouchableOpacity>
        </View>
        <View style={styles.notice}>
          <Text style={styles.noticeText}>
            {t(
              "library.lightNovel.sessionHint",
              "请在下方完成浏览器验证和账号登录。登录完成后会自动返回书库；也可以手动点击“完成”。",
            )}
          </Text>
          {error ? <Text style={styles.error}>{error}</Text> : null}
        </View>
        {request ? (
          <WebView
            key={request.url}
            source={{ uri: request.url }}
            sharedCookiesEnabled
            thirdPartyCookiesEnabled
            javaScriptEnabled
            domStorageEnabled
            injectedJavaScriptBeforeContentLoaded={WEBVIEW_USER_AGENT_PROBE}
            injectedJavaScript={WEBVIEW_USER_AGENT_PROBE}
            onMessage={(event) => {
              try {
                const message = JSON.parse(event.nativeEvent.data) as {
                  type?: string;
                  userAgent?: string;
                };
                if (message.type === "readany-user-agent" && message.userAgent) {
                  userAgentRef.current = message.userAgent;
                }
              } catch {
                // Ignore messages emitted by the remote page itself.
              }
            }}
            onNavigationStateChange={handleNavigation}
            onLoadEnd={() => {
              setTimeout(() => {
                void readCookieHeader([currentUrlRef.current, ...WENKU8_SESSION_URLS]).then(
                  (result) => {
                    if (result.hasLogin && /(?:^|;\s*)cf_clearance=/.test(result.cookie)) {
                      void complete(request);
                    }
                  },
                );
              }, 800);
            }}
            style={styles.webview}
          />
        ) : null}
        <View style={styles.footer}>
          <TouchableOpacity
            style={styles.primaryButton}
            onPress={() => void complete()}
            disabled={busy}
          >
            {busy ? (
              <ActivityIndicator size="small" color="#fff" />
            ) : (
              <Text style={styles.primaryButtonText}>
                {t("library.lightNovel.sessionDone", "我已完成验证")}
              </Text>
            )}
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#fff" },
  header: {
    height: 54,
    paddingHorizontal: 16,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: "#d4d4d8",
  },
  title: { flex: 1, fontSize: 17, fontWeight: "600", color: "#18181b" },
  headerButton: { padding: 8 },
  headerButtonText: { fontSize: 14, color: "#2563eb" },
  notice: { paddingHorizontal: 16, paddingVertical: 10, backgroundColor: "#f4f4f5", gap: 4 },
  noticeText: { fontSize: 12, lineHeight: 18, color: "#52525b" },
  error: { fontSize: 12, color: "#dc2626" },
  webview: { flex: 1 },
  footer: { padding: 12, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: "#d4d4d8" },
  primaryButton: {
    minHeight: 46,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#2563eb",
  },
  primaryButtonText: { color: "#fff", fontSize: 15, fontWeight: "600" },
});
