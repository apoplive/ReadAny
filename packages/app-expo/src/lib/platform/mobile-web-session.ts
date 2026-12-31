import CookieManager from "@react-native-cookies/cookies";
import type { BrowserSession } from "@readany/core/services";
import * as SecureStore from "expo-secure-store";

const WENKU8_USER_AGENT_KEY = "readany.wenku8.webview-user-agent";

const WENKU8_COOKIE_URLS = [
  "https://www.wenku8.net/",
  "https://www.wenku8.cc/",
  "https://www.wenku8.com/",
];

async function readCookieHeader(urls: string[]): Promise<{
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

export async function getCachedMobileWebSession(url: string): Promise<BrowserSession | null> {
  let isWenku8 = false;
  try {
    isWenku8 = /(?:^|\.)wenku8\.(?:net|cc|com)$/i.test(new URL(url).hostname);
  } catch {
    return null;
  }
  if (!isWenku8) return null;
  const result = await readCookieHeader([url, ...WENKU8_COOKIE_URLS]);
  if (!result.cookie || !result.hasLogin || !result.hasClearance) return null;
  const userAgent = await SecureStore.getItemAsync(WENKU8_USER_AGENT_KEY);
  if (!userAgent) return null;
  return {
    cookie: result.cookie,
    userAgent,
    cached: true,
  };
}

export async function saveMobileWebSessionUserAgent(userAgent: string): Promise<void> {
  const normalized = userAgent.trim();
  if (!normalized) return;
  await SecureStore.setItemAsync(WENKU8_USER_AGENT_KEY, normalized);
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
