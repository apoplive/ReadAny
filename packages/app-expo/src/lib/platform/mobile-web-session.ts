import type { BrowserSession } from "@readany/core/services";

export const MOBILE_WEB_SESSION_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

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
