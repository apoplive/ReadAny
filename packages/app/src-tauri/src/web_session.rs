use base64::Engine;
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
#[cfg(target_os = "linux")]
use std::path::{Path, PathBuf};
#[cfg(target_os = "linux")]
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Manager, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
#[cfg(target_os = "linux")]
use tauri_plugin_http::reqwest;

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

#[cfg(target_os = "linux")]
fn first_exec_argument(line: &str) -> Option<String> {
    let value = line.trim().strip_prefix("Exec=")?.trim();
    if value.is_empty() {
        return None;
    }
    let mut result = String::new();
    let mut chars = value.chars();
    let mut quote: Option<char> = None;
    while let Some(character) = chars.next() {
        match quote {
            Some(active) if character == active => quote = None,
            Some(_) if character == '\\' => {
                if let Some(escaped) = chars.next() {
                    result.push(escaped);
                }
            }
            Some(_) => result.push(character),
            None if character == '"' || character == '\'' => quote = Some(character),
            None if character == '\\' => {
                if let Some(escaped) = chars.next() {
                    result.push(escaped);
                }
            }
            None if character.is_whitespace() => break,
            None => result.push(character),
        }
    }
    (!result.is_empty()).then_some(result)
}

#[cfg(target_os = "linux")]
fn resolve_linux_default_browser() -> Result<(String, String), String> {
    let desktop_id = Command::new("xdg-settings")
        .args(["get", "default-web-browser"])
        .output()
        .ok()
        .filter(|output| output.status.success())
        .and_then(|output| String::from_utf8(output.stdout).ok())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "Unable to determine the default desktop browser".to_string())?;
    let mut application_dirs = Vec::<PathBuf>::new();
    if let Some(data_home) = std::env::var_os("XDG_DATA_HOME") {
        application_dirs.push(PathBuf::from(data_home).join("applications"));
    }
    if let Some(home) = std::env::var_os("HOME") {
        application_dirs.push(PathBuf::from(&home).join(".local/share/applications"));
        application_dirs.push(PathBuf::from(&home).join(".local/share/flatpak/exports/share/applications"));
    }
    application_dirs.extend([
        PathBuf::from("/usr/local/share/applications"),
        PathBuf::from("/usr/share/applications"),
        PathBuf::from("/var/lib/flatpak/exports/share/applications"),
    ]);
    let executable = application_dirs
        .iter()
        .map(|directory| directory.join(&desktop_id))
        .find(|path| path.is_file())
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|contents| {
            contents
                .lines()
                .find(|line| line.trim_start().starts_with("Exec="))
                .and_then(first_exec_argument)
        })
        .or_else(|| desktop_id.strip_suffix(".desktop").map(str::to_string))
        .ok_or_else(|| "Unable to resolve the default browser executable".to_string())?;
    Ok((executable, desktop_id))
}

#[cfg(target_os = "linux")]
fn firefox_user_agent(executable: &str) -> String {
    let version = Command::new(executable)
        .arg("--version")
        .output()
        .ok()
        .filter(|output| output.status.success())
        .and_then(|output| String::from_utf8(output.stdout).ok())
        .and_then(|output| output.split_whitespace().last().map(str::to_string))
        .filter(|value| value.chars().next().is_some_and(|character| character.is_ascii_digit()))
        .unwrap_or_else(|| "128.0".to_string());
    format!("Mozilla/5.0 (X11; Linux x86_64; rv:{version}) Gecko/20100101 Firefox/{version}")
}

#[cfg(target_os = "linux")]
fn browser_executable_version(executable: &str) -> String {
    Command::new(executable)
        .arg("--version")
        .output()
        .ok()
        .filter(|output| output.status.success())
        .and_then(|output| String::from_utf8(output.stdout).ok())
        .and_then(|output| {
            output
                .split_whitespace()
                .find(|part| part.chars().next().is_some_and(|character| character.is_ascii_digit()))
                .map(str::to_string)
        })
        .unwrap_or_else(|| "131.0.0.0".to_string())
}

#[cfg(target_os = "linux")]
fn chromium_user_agent(executable: &str, desktop_id: &str) -> String {
    let version = browser_executable_version(executable);
    let major = version.split('.').next().unwrap_or("131");
    let chrome_version = format!("{major}.0.0.0");
    let lower = desktop_id.to_ascii_lowercase();
    let product = if lower.contains("edge") {
        format!(" Chrome/{chrome_version} Safari/537.36 Edg/{version}")
    } else if lower.contains("opera") {
        format!(" Chrome/{chrome_version} Safari/537.36 OPR/{version}")
    } else {
        format!(" Chrome/{chrome_version} Safari/537.36")
    };
    format!("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko){product}")
}

#[cfg(target_os = "linux")]
fn copy_cookie_database(database: &Path) -> Result<PathBuf, String> {
    let snapshot = std::env::temp_dir().join(format!(
        "readany-wenku8-cookies-{}.sqlite",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::copy(database, &snapshot)
        .map_err(|error| format!("Failed to copy browser cookies: {error}"))?;
    let wal = PathBuf::from(format!("{}-wal", database.display()));
    let snapshot_wal = PathBuf::from(format!("{}-wal", snapshot.display()));
    if wal.is_file() {
        let _ = std::fs::copy(wal, &snapshot_wal);
    }
    Ok(snapshot)
}

#[cfg(target_os = "linux")]
fn load_firefox_wenku8_cookies(database: &Path) -> Result<(String, bool, bool), String> {
    if !database.is_file() {
        return Ok((String::new(), false, false));
    }
    let snapshot = copy_cookie_database(database)?;
    let snapshot_wal = PathBuf::from(format!("{}-wal", snapshot.display()));
    let connection = rusqlite::Connection::open_with_flags(
        &snapshot,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|error| format!("Failed to open browser cookies: {error}"))?;
    let _ = connection.busy_timeout(Duration::from_millis(800));
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64;
    let mut statement = connection
        .prepare(
            "SELECT name, value FROM moz_cookies \
             WHERE (host = 'www.wenku8.net' OR host = '.wenku8.net' OR host = 'wenku8.net') \
             AND (expiry = 0 OR expiry > ?1) \
             ORDER BY CASE host WHEN 'www.wenku8.net' THEN 0 WHEN '.wenku8.net' THEN 1 ELSE 2 END, name",
        )
        .map_err(|error| format!("Failed to read browser cookies: {error}"))?;
    let rows = statement
        .query_map([now], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| format!("Failed to query browser cookies: {error}"))?;
    let mut cookies = BTreeMap::new();
    for row in rows {
        let (name, value) = row.map_err(|error| format!("Failed to read browser cookie: {error}"))?;
        cookies.insert(name, value);
    }
    let has_login = cookies.contains_key("jieqiUserInfo");
    let has_clearance = cookies.contains_key("cf_clearance");
    let cookie = cookies
        .into_iter()
        .map(|(name, value)| format!("{name}={value}"))
        .collect::<Vec<_>>()
        .join("; ");
    drop(statement);
    drop(connection);
    let _ = std::fs::remove_file(&snapshot);
    let _ = std::fs::remove_file(&snapshot_wal);
    Ok((cookie, has_login, has_clearance))
}

#[cfg(target_os = "linux")]
fn chromium_password_candidates() -> Vec<String> {
    let mut passwords = vec!["peanuts".to_string()];
    for application in ["chrome", "chromium", "microsoft-edge", "brave-browser"] {
        if let Ok(output) = Command::new("secret-tool")
            .args(["lookup", "application", application])
            .output()
        {
            if output.status.success() {
                if let Ok(password) = String::from_utf8(output.stdout) {
                    let password = password.trim_end_matches(['\r', '\n']).to_string();
                    if !password.is_empty() && !passwords.contains(&password) {
                        passwords.push(password);
                    }
                }
            }
        }
    }
    passwords
}

#[cfg(target_os = "linux")]
fn decrypt_chromium_cookie(encrypted: &[u8], host: &str) -> Option<String> {
    use aes::Aes128;
    use cbc::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
    use sha2::{Digest, Sha256};

    if encrypted.starts_with(b"v10") || encrypted.starts_with(b"v11") {
        let ciphertext = &encrypted[3..];
        let iv = [b' '; 16];
        for password in chromium_password_candidates() {
            let mut key = [0u8; 16];
            pbkdf2::pbkdf2_hmac::<sha1::Sha1>(password.as_bytes(), b"saltysalt", 1, &mut key);
            let mut buffer = ciphertext.to_vec();
            let Ok(decrypted) = cbc::Decryptor::<Aes128>::new(&key.into(), &iv.into())
                .decrypt_padded_mut::<Pkcs7>(&mut buffer)
            else {
                continue;
            };
            let mut value = decrypted.to_vec();
            let host_hash = Sha256::digest(host.as_bytes());
            if value.len() >= 32 && value[..32] == host_hash[..] {
                value.drain(..32);
            }
            return Some(String::from_utf8_lossy(&value).to_string());
        }
        return None;
    }
    String::from_utf8(encrypted.to_vec()).ok()
}

#[cfg(target_os = "linux")]
fn load_chromium_wenku8_cookies(database: &Path) -> Result<(String, bool, bool), String> {
    if !database.is_file() {
        return Ok((String::new(), false, false));
    }
    let snapshot = copy_cookie_database(database)?;
    let snapshot_wal = PathBuf::from(format!("{}-wal", snapshot.display()));
    let connection = rusqlite::Connection::open_with_flags(
        &snapshot,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|error| format!("Failed to open Chromium cookies: {error}"))?;
    let _ = connection.busy_timeout(Duration::from_millis(800));
    let mut statement = connection
        .prepare(
            "SELECT host_key, name, value, encrypted_value, expires_utc FROM cookies \
             WHERE host_key IN ('www.wenku8.net', '.wenku8.net', 'wenku8.net')",
        )
        .map_err(|error| format!("Failed to read Chromium cookies: {error}"))?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Vec<u8>>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })
        .map_err(|error| format!("Failed to query Chromium cookies: {error}"))?;
    let now_chromium = (std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
        + 11_644_473_600_000)
        * 1000;
    let mut cookies = BTreeMap::new();
    for row in rows {
        let (host, name, plain, encrypted, expires) =
            row.map_err(|error| format!("Failed to read Chromium cookie: {error}"))?;
        if expires != 0 && expires < now_chromium {
            continue;
        }
        let value = if !plain.is_empty() {
            plain
        } else if let Some(decrypted) = decrypt_chromium_cookie(&encrypted, &host) {
            decrypted
        } else {
            continue;
        };
        cookies.insert(name, value);
    }
    let has_login = cookies.contains_key("jieqiUserInfo");
    let has_clearance = cookies.contains_key("cf_clearance");
    let cookie = cookies
        .into_iter()
        .map(|(name, value)| format!("{name}={value}"))
        .collect::<Vec<_>>()
        .join("; ");
    drop(statement);
    drop(connection);
    let _ = std::fs::remove_file(&snapshot);
    let _ = std::fs::remove_file(&snapshot_wal);
    Ok((cookie, has_login, has_clearance))
}

#[cfg(target_os = "linux")]
fn firefox_cookie_databases() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(home) = std::env::var_os("HOME") {
        let home = PathBuf::from(home);
        roots.push(home.join(".mozilla/firefox"));
        roots.push(home.join("snap/firefox/common/.mozilla/firefox"));
        roots.push(home.join(".var/app/org.mozilla.firefox/.mozilla/firefox"));
    }
    let mut databases = Vec::new();
    for root in roots {
        let Ok(entries) = std::fs::read_dir(root) else {
            continue;
        };
        for entry in entries.flatten() {
            let database = entry.path().join("cookies.sqlite");
            if database.is_file() {
                databases.push(database);
            }
        }
    }
    databases
}

#[cfg(target_os = "linux")]
fn load_default_firefox_session() -> Option<(String, bool, bool)> {
    let mut fallback = None;
    for database in firefox_cookie_databases() {
        let Ok(session) = load_firefox_wenku8_cookies(&database) else {
            continue;
        };
        if session.1 && session.2 && !session.0.is_empty() {
            return Some(session);
        }
        if fallback.is_none() && !session.0.is_empty() {
            fallback = Some(session);
        }
    }
    fallback
}

#[cfg(target_os = "linux")]
async fn is_authenticated_wenku8_session(cookie: &str, user_agent: &str) -> bool {
    let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .redirect(reqwest::redirect::Policy::limited(4))
        .build()
    else {
        return false;
    };
    let Ok(response) = client
        .get("https://www.wenku8.net/index.php")
        .header(reqwest::header::COOKIE, cookie)
        .header(reqwest::header::USER_AGENT, user_agent)
        .send()
        .await
    else {
        return false;
    };
    if !response.status().is_success() {
        return false;
    }
    let Ok(body) = response.bytes().await else {
        return false;
    };
    body.windows(b"logout.php".len())
        .any(|window| window.eq_ignore_ascii_case(b"logout.php"))
}

#[cfg(target_os = "linux")]
fn chromium_cookie_databases() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Some(home) = std::env::var_os("HOME") {
        let home = PathBuf::from(home);
        for directory in [
            ".config/google-chrome",
            ".config/chromium",
            ".config/microsoft-edge",
            ".config/BraveSoftware/Brave-Browser",
            ".config/vivaldi",
        ] {
            roots.push(home.join(directory));
        }
    }
    let mut databases = Vec::new();
    for root in roots {
        let Ok(entries) = std::fs::read_dir(root) else {
            continue;
        };
        for entry in entries.flatten() {
            for relative in ["Network/Cookies", "Cookies"] {
                let database = entry.path().join(relative);
                if database.is_file() {
                    databases.push(database);
                    break;
                }
            }
        }
    }
    databases
}

#[cfg(target_os = "linux")]
fn load_default_chromium_session() -> Option<(String, bool, bool)> {
    let mut fallback = None;
    for database in chromium_cookie_databases() {
        let Ok(session) = load_chromium_wenku8_cookies(&database) else {
            continue;
        };
        if session.1 && session.2 && !session.0.is_empty() {
            return Some(session);
        }
        if fallback.is_none() && !session.0.is_empty() {
            fallback = Some(session);
        }
    }
    fallback
}

#[cfg(target_os = "linux")]
fn stop_browser(child: &mut Option<Child>) {
    if let Some(mut browser) = child.take() {
        let _ = browser.kill();
        let _ = browser.wait();
    }
}

#[cfg(target_os = "linux")]
fn seed_firefox_session_profile(profile: &Path) {
    let target = profile.join("cookies.sqlite");
    for database in firefox_cookie_databases() {
        let Ok((_, login, _)) = load_firefox_wenku8_cookies(&database) else {
            continue;
        };
        if !login {
            continue;
        }
        if std::fs::copy(&database, &target).is_err() {
            continue;
        }
        let wal = PathBuf::from(format!("{}-wal", database.display()));
        let target_wal = PathBuf::from(format!("{}-wal", target.display()));
        let target_shm = PathBuf::from(format!("{}-shm", target.display()));
        let _ = std::fs::remove_file(&target_wal);
        let _ = std::fs::remove_file(&target_shm);
        if wal.is_file() {
            let _ = std::fs::copy(wal, target_wal);
        }
        return;
    }
}

#[cfg(target_os = "linux")]
fn write_firefox_network_preferences(profile: &Path) {
    let proxy = [
        "HTTPS_PROXY",
        "https_proxy",
        "HTTP_PROXY",
        "http_proxy",
        "ALL_PROXY",
        "all_proxy",
    ]
    .into_iter()
    .find_map(|name| std::env::var(name).ok().filter(|value| !value.trim().is_empty()))
    .and_then(|value| Url::parse(&value).ok().or_else(|| Url::parse(&format!("http://{value}")).ok()));
    let preferences = match proxy {
        Some(proxy) if proxy.host_str().is_some() => {
            let host = proxy.host_str().unwrap_or_default();
            let port = proxy.port().unwrap_or(8080);
            format!(
                "user_pref(\"network.proxy.type\", 1);\nuser_pref(\"network.proxy.http\", \"{host}\");\nuser_pref(\"network.proxy.http_port\", {port});\nuser_pref(\"network.proxy.ssl\", \"{host}\");\nuser_pref(\"network.proxy.ssl_port\", {port});\n"
            )
        }
        _ => "user_pref(\"network.proxy.type\", 0);\n".to_string(),
    };
    let _ = std::fs::write(profile.join("user.js"), preferences);
}

#[cfg(target_os = "linux")]
fn clear_firefox_cloudflare_cookies(profile: &Path) {
    let database = profile.join("cookies.sqlite");
    let Ok(connection) = rusqlite::Connection::open(database) else {
        return;
    };
    let _ = connection.execute(
        "DELETE FROM moz_cookies WHERE host LIKE '%wenku8%' \
         AND name IN ('cf_clearance', '__cf_bm', '_clck', '_clsk')",
        [],
    );
    let _ = connection.execute_batch("PRAGMA wal_checkpoint(TRUNCATE)");
}

#[cfg(target_os = "linux")]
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
    let (browser, desktop_id) = resolve_linux_default_browser()?;
    let desktop_lower = desktop_id.to_ascii_lowercase();
    let is_firefox = desktop_lower.contains("firefox")
        || Path::new(&browser)
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.to_ascii_lowercase().contains("firefox"));
    let is_chromium = ["chrome", "chromium", "edge", "brave", "vivaldi", "opera"]
        .iter()
        .any(|name| desktop_lower.contains(name));
    if !is_firefox && !is_chromium {
        return Err(format!("Unsupported default browser: {desktop_id}"));
    }
    let load_session = || {
        if is_firefox {
            load_default_firefox_session()
        } else {
            load_default_chromium_session()
        }
    };
    let user_agent = if is_firefox {
        firefox_user_agent(&browser)
    } else {
        chromium_user_agent(&browser, &desktop_id)
    };
    let firefox_profile = if is_firefox {
        Some(
            app.path()
                .app_data_dir()
                .map_err(|error| format!("Failed to locate the app data directory: {error}"))?
                .join("browser-sessions/wenku8-firefox"),
        )
    } else {
        None
    };

    let existing_session = firefox_profile
        .as_ref()
        .and_then(|profile| load_firefox_wenku8_cookies(&profile.join("cookies.sqlite")).ok())
        .filter(|(cookie, has_login, has_clearance)| {
            !cookie.is_empty() && *has_login && *has_clearance
        })
        .or_else(load_session);
    if let Some((cookie, has_login, has_clearance)) = existing_session {
        if has_login && has_clearance && is_authenticated_wenku8_session(&cookie, &user_agent).await {
            eprintln!("[Wenku8] Reusing authenticated browser session");
            return Ok(WebSessionInfo { user_agent, cookie });
        }
    }

    if is_firefox {
        let profile = firefox_profile.expect("Firefox profile path must exist for Firefox");
        std::fs::create_dir_all(&profile)
            .map_err(|error| format!("Failed to create the browser session directory: {error}"))?;
        seed_firefox_session_profile(&profile);
        write_firefox_network_preferences(&profile);
        clear_firefox_cloudflare_cookies(&profile);
        eprintln!("[Wenku8] Opening default browser ({desktop_id}) for {login_url}");
        let child = Command::new(&browser)
            .arg("--no-remote")
            .arg("--profile")
            .arg(&profile)
            .arg(login_url.as_str())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| format!("Failed to open the default browser: {error}"))?;
        let mut child = Some(child);
        let deadline = tokio::time::Instant::now() + SESSION_TIMEOUT;
        loop {
            tokio::time::sleep(Duration::from_millis(400)).await;
            if let Ok((cookie, has_login, has_clearance)) =
                load_firefox_wenku8_cookies(&profile.join("cookies.sqlite"))
            {
                if has_login
                    && has_clearance
                    && !cookie.is_empty()
                    && is_authenticated_wenku8_session(&cookie, &user_agent).await
                {
                    tokio::time::sleep(Duration::from_millis(300)).await;
                    stop_browser(&mut child);
                    eprintln!("[Wenku8] Default browser verification completed");
                    return Ok(WebSessionInfo { user_agent, cookie });
                }
            }
            let browser_closed = child
                .as_mut()
                .and_then(|process| process.try_wait().ok())
                .flatten()
                .is_some();
            if browser_closed {
                stop_browser(&mut child);
                return Err("The browser was closed before Wenku8 verification completed".to_string());
            }
            if tokio::time::Instant::now() >= deadline {
                stop_browser(&mut child);
                return Err("Wenku8 browser verification timed out".to_string());
            }
        }
    }

    eprintln!("[Wenku8] Opening default browser ({desktop_id}) for {login_url}");
    Command::new("xdg-open")
        .arg(login_url.as_str())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("Failed to open the default browser: {error}"))?;
    let deadline = tokio::time::Instant::now() + SESSION_TIMEOUT;
    loop {
        tokio::time::sleep(Duration::from_millis(400)).await;
        if let Some((cookie, has_login, has_clearance)) = load_session() {
            if has_login
                && has_clearance
                && is_authenticated_wenku8_session(&cookie, &user_agent).await
            {
                tokio::time::sleep(Duration::from_millis(300)).await;
                eprintln!("[Wenku8] Default browser verification completed");
                return Ok(WebSessionInfo { user_agent, cookie });
            }
        }
        if tokio::time::Instant::now() >= deadline {
            return Err("Wenku8 browser verification timed out".to_string());
        }
    }
}

#[cfg(not(target_os = "linux"))]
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
