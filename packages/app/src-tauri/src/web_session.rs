use base64::Engine;
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const WENKU8_LOGIN_URL: &str = "https://www.wenku8.cc/login.php";
const SESSION_TIMEOUT: Duration = Duration::from_secs(180);
const READY_FRAGMENT_PREFIX: &str = "readany-session-ready-";

pub type SessionSignals = Arc<Mutex<HashMap<String, tokio::sync::oneshot::Sender<String>>>>;

fn session_probe_script(token: &str) -> String {
  let token_json = serde_json::to_string(token).unwrap_or_else(|_| "\"\"".to_string());
  r##"
(() => {
  const challenge = /just a moment|verifying your browser|checking your browser|attention required|challenge-platform|cf-turnstile|diamwall/i;
  const wenku8 = /^https:\/\/www\.wenku8\.(?:cc|net|com)\//i;
  const token = __SESSION_TOKEN__;
  let attempts = 0;
  const check = () => {
    attempts += 1;
    const title = document.title || "";
    const text = ((document.body && document.body.innerText) || "").slice(0, 2000);
    if (document.readyState === "complete" && wenku8.test(location.href) && !challenge.test(title + "\n" + text)) {
      const userAgent = navigator.userAgent || "";
      const bytes = unescape(encodeURIComponent(userAgent));
      const encoded = btoa(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
      location.hash = "#readany-session-ready-" + encoded;
      try {
        const internals = window.__TAURI_INTERNALS__;
        if (internals && typeof internals.invoke === "function") {
          internals.invoke("report_wenku8_session", { token, userAgent }).catch(() => {});
        }
      } catch (_) {}
      setTimeout(() => {
        location.assign(location.origin + "/readany-session-ready-" + encoded);
      }, 50);
      return;
    }
    if (attempts < 140) setTimeout(check, 250);
  };
  setTimeout(check, 250);
})();
"##
  .replace("__SESSION_TOKEN__", &token_json)
}

struct SessionSignalCleanup {
    signals: SessionSignals,
    token: String,
}

impl Drop for SessionSignalCleanup {
    fn drop(&mut self) {
        if let Ok(mut signals) = self.signals.lock() {
            signals.remove(&self.token);
        }
    }
}

#[tauri::command]
pub fn report_wenku8_session(
    signals: State<'_, SessionSignals>,
    token: String,
    user_agent: String,
) -> Result<(), String> {
    let user_agent = user_agent.trim();
    if user_agent.is_empty() {
        return Err("Browser session reported an empty user agent".to_string());
    }
    let sender = signals
        .lock()
        .map_err(|_| "Browser session state is unavailable".to_string())?
        .remove(&token)
        .ok_or_else(|| "Browser session is no longer active".to_string())?;
    sender
        .send(user_agent.to_string())
        .map_err(|_| "Browser session listener is unavailable".to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WebSessionInfo {
    user_agent: String,
    cookie: String,
}

struct WebviewCleanup(WebviewWindow);

impl Drop for WebviewCleanup {
    fn drop(&mut self) {
        if let Err(error) = self.0.destroy() {
            eprintln!("[Wenku8] Failed to destroy hidden browser window: {error}");
        }
    }
}

fn wenku8_login_url(raw: &str) -> Result<Url, String> {
    let requested = Url::parse(raw).map_err(|error| format!("Invalid session URL: {error}"))?;
    let host = requested.host_str().unwrap_or_default();
    if !matches!(host, "www.wenku8.cc" | "www.wenku8.net" | "www.wenku8.com") {
        return Err("Refusing to open a non-Wenku8 session URL".to_string());
    }
    let mut login = requested;
    login.set_path("/login.php");
    login.set_query(None);
    login.set_fragment(None);
    Ok(login)
}

fn decode_user_agent(fragment: &str) -> Result<String, String> {
    let encoded = fragment
        .strip_prefix(READY_FRAGMENT_PREFIX)
        .ok_or_else(|| "Browser verification marker is missing".to_string())?;
    let bytes = base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(encoded)
        .map_err(|error| format!("Invalid browser user agent data: {error}"))?;
    String::from_utf8(bytes).map_err(|error| format!("Invalid browser user agent: {error}"))
}

async fn read_cookie_header(window: &WebviewWindow, urls: Vec<Url>) -> Result<String, String> {
    let (sender, receiver) = tokio::sync::oneshot::channel();
    let cookie_window = window.clone();
    std::thread::spawn(move || {
        let result: Result<BTreeMap<String, String>, String> = (|| {
            let mut cookies = BTreeMap::new();
            for mut url in urls {
                url.set_fragment(None);
                for cookie in cookie_window
                    .cookies_for_url(url)
                    .map_err(|error| format!("Failed to read browser cookies: {error}"))?
                {
                    cookies.insert(cookie.name().to_string(), cookie.value().to_string());
                }
            }
            Ok(cookies)
        })();
        let _ = sender.send(result);
    });
    let cookies = receiver
        .await
        .map_err(|_| "Cookie reader stopped unexpectedly".to_string())??;
    Ok(cookies
        .into_iter()
        .map(|(name, value)| format!("{name}={value}"))
        .collect::<Vec<_>>()
        .join("; "))
}

#[tauri::command]
pub async fn establish_wenku8_session(
    app: AppHandle,
    url: String,
) -> Result<WebSessionInfo, String> {
    let requested_url = if url.trim().is_empty() {
        WENKU8_LOGIN_URL.to_string()
    } else {
        url
    };
    let login_url = wenku8_login_url(&requested_url)?;
    let label = format!("wenku8-session-{}", uuid::Uuid::new_v4().simple());
    let token = uuid::Uuid::new_v4().to_string();
    let signals = app.state::<SessionSignals>().inner().clone();
    let (sender, mut receiver) = tokio::sync::oneshot::channel();
    signals
        .lock()
        .map_err(|_| "Browser session state is unavailable".to_string())?
        .insert(token.clone(), sender);
    let _signal_cleanup = SessionSignalCleanup {
        signals: signals.clone(),
        token: token.clone(),
    };
    let window = WebviewWindowBuilder::new(
        &app,
        label,
        WebviewUrl::External(login_url.clone()),
    )
    .title("Wenku8 - 完成后将自动关闭")
    .inner_size(1040.0, 760.0)
    .center()
    .visible(true)
    .resizable(false)
    .initialization_script(session_probe_script(&token))
    .build()
    .map_err(|error| format!("Failed to create hidden browser window: {error}"))?;
    let cleanup = WebviewCleanup(window.clone());
    let _ = window.show();
    let _ = window.set_focus();
    eprintln!("[Wenku8] Opened browser verification window");

    let deadline = tokio::time::Instant::now() + SESSION_TIMEOUT;
    let mut user_agent: Option<String> = None;
    let mut poll = tokio::time::interval(Duration::from_millis(300));
    while tokio::time::Instant::now() < deadline {
        if app.get_webview_window(window.label()).is_none() {
            break;
        }
        if let Ok(current_url) = window.url() {
            let marker = current_url
                .fragment()
                .map(str::to_string)
                .or_else(|| {
                    current_url
                        .path_segments()
                        .and_then(|segments| segments.last())
                        .map(str::to_string)
                });
            if let Some(marker) = marker {
                if marker.starts_with(READY_FRAGMENT_PREFIX) {
                    if let Ok(value) = decode_user_agent(&marker) {
                        if !value.trim().is_empty() {
                            user_agent = Some(value);
                            break;
                        }
                    }
                }
            }
        }
        if user_agent.is_some() {
            break;
        }
        tokio::select! {
          _ = poll.tick() => {}
          result = &mut receiver => {
            if let Ok(value) = result {
              user_agent = Some(value);
            }
          }
        }
    }

    let user_agent = user_agent.ok_or_else(|| "Wenku8 browser verification timed out".to_string())?;
    let final_url = window.url().unwrap_or_else(|_| login_url.clone());
    eprintln!(
        "[Wenku8] Browser verification completed at {}",
        final_url
    );
    let cookie = read_cookie_header(&window, vec![login_url, final_url]).await?;
    drop(cleanup);

    Ok(WebSessionInfo {
        user_agent,
        cookie,
    })
}
