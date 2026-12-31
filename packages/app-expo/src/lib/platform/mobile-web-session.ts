import CookieManager from "@react-native-cookies/cookies";
import type { BrowserSession } from "@readany/core/services";
import * as SecureStore from "expo-secure-store";

export const MOBILE_WEB_SESSION_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64; rv:162.0) Gecko/20100101 Firefox/162.0";

const WENKU8_COOKIE_URLS = [
  "https://www.wenku8.net/",
  "https://www.wenku8.cc/",
  "https://www.wenku8.com/",
];
const WENKU8_SESSION_STORAGE_KEY = "readany_mobile_wenku8_session_v1";

export async function readMobileWenku8Cookies(urls: string[]): Promise<{
  cookie: string;
  hasLogin: boolean;
  hasClearance: boolean;
}> {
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
    hasClearance: cookies.has("cf_clearance"),
  };
}

function hasWenku8LoginCookie(cookie: string): boolean {
  return /(?:^|;\s*)(?:jieqiUserInfo|jieqiUserPass)=/i.test(cookie);
}

async function saveMobileWebSession(session: BrowserSession): Promise<void> {
  if (!session.cookie || !hasWenku8LoginCookie(session.cookie)) return;
  try {
    await SecureStore.setItemAsync(
      WENKU8_SESSION_STORAGE_KEY,
      JSON.stringify({
        cookie: session.cookie,
        userAgent: session.userAgent || MOBILE_WEB_SESSION_USER_AGENT,
        savedAt: Date.now(),
      }),
    );
  } catch (error) {
    console.warn("[Wenku8] Failed to persist browser session", error);
  }
}

async function loadPersistedMobileWebSession(): Promise<BrowserSession | null> {
  try {
    const raw = await SecureStore.getItemAsync(WENKU8_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { cookie?: unknown; userAgent?: unknown; savedAt?: unknown };
    if (typeof parsed.cookie !== "string" || !hasWenku8LoginCookie(parsed.cookie)) return null;
    return {
      cookie: parsed.cookie,
      userAgent:
        typeof parsed.userAgent === "string" && parsed.userAgent
          ? parsed.userAgent
          : MOBILE_WEB_SESSION_USER_AGENT,
      cached: true,
    };
  } catch (error) {
    console.warn("[Wenku8] Failed to load persisted browser session", error);
    return null;
  }
}

export async function getCachedMobileWebSession(url: string): Promise<BrowserSession | null> {
  let isWenku8 = false;
  try {
    isWenku8 = /(?:^|\.)wenku8\.(?:net|cc|com)$/i.test(new URL(url).hostname);
  } catch {
    return null;
  }
  if (!isWenku8) return null;
  const result = await readMobileWenku8Cookies([url, ...WENKU8_COOKIE_URLS]);
  if (result.cookie && result.hasLogin) {
    const session: BrowserSession = {
      cookie: result.cookie,
      userAgent: MOBILE_WEB_SESSION_USER_AGENT,
      cached: true,
    };
    await saveMobileWebSession(session);
    return session;
  }
  return loadPersistedMobileWebSession();
}

export async function persistMobileWebSession(session: BrowserSession): Promise<void> {
  await saveMobileWebSession(session);
}

export interface MobileWebSessionRequest {
  url: string;
  resolve: (session: BrowserSession) => void;
  reject: (error: Error) => void;
}

type MobileWebSessionListener = (request: MobileWebSessionRequest) => void;

let listener: MobileWebSessionListener | null = null;
let activeRequest: MobileWebSessionRequest | null = null;

export function setMobileWebSessionListener(next: MobileWebSessionListener | null): () => void {
  listener = next;
  return () => {
    if (listener === next) listener = null;
  };
}

export function requestMobileWebSession(url: string): Promise<BrowserSession> {
  if (!listener) {
    return Promise.reject(new Error("浏览器会话窗口尚未就绪"));
  }
  activeRequest?.reject(new Error("浏览器会话已取消"));
  return new Promise((resolve, reject) => {
    activeRequest = { url, resolve, reject };
    listener?.(activeRequest);
  });
}

export function finishMobileWebSession(
  request: MobileWebSessionRequest,
  session: BrowserSession,
): void {
  if (activeRequest !== request) return;
  activeRequest = null;
  request.resolve(session);
}

export function cancelMobileWebSession(request: MobileWebSessionRequest): void {
  if (activeRequest !== request) return;
  activeRequest = null;
  request.reject(new Error("浏览器会话已取消"));
}
