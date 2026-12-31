//! Native WebDAV file transfer for large book/cover files.
//!
//! Streams directly between disk and the HTTP server inside Rust so
//! multi-megabyte payloads never enter the webview's JS heap — plugin-http
//! serializes request bodies as JS number arrays on the renderer main
//! thread, which froze the whole app during library sync.

use std::collections::HashMap;

use base64::Engine;
use tauri::ipc::Channel;
use tauri_plugin_http::reqwest;

const TRANSFER_TIMEOUT_SECS: u64 = 300;

fn build_client(allow_insecure: Option<bool>) -> Result<reqwest::Client, String> {
    let mut builder = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(TRANSFER_TIMEOUT_SECS));
    if allow_insecure.unwrap_or(false) {
        builder = builder
            .danger_accept_invalid_certs(true)
            .danger_accept_invalid_hostnames(true);
    }
    builder
        .build()
        .map_err(|e| format!("failed to build HTTP client: {e}"))
}

fn to_header_map(headers: &HashMap<String, String>) -> reqwest::header::HeaderMap {
    let mut map = reqwest::header::HeaderMap::new();
    for (key, value) in headers {
        if let (Ok(name), Ok(value)) = (
            reqwest::header::HeaderName::from_bytes(key.as_bytes()),
            reqwest::header::HeaderValue::from_str(value),
        ) {
            map.insert(name, value);
        }
    }
    map
}

#[derive(Clone, serde::Serialize)]
pub struct TransferProgress {
    loaded: u64,
    total: u64,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BinaryHttpResponse {
    status: u16,
    content_type: Option<String>,
    content_disposition: Option<String>,
    content_length: Option<u64>,
    body_base64: String,
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextHttpResponse {
    status: u16,
    url: String,
    content_type: Option<String>,
    cf_mitigated: Option<String>,
    body_base64: String,
}

fn ascii_header_value(value: &reqwest::header::HeaderValue) -> String {
    String::from_utf8_lossy(value.as_bytes())
        .chars()
        .map(|character| if character.is_ascii() { character } else { '?' })
        .collect()
}

/// Fetch a binary response in Rust and return it through Tauri IPC. This avoids
/// browser-header restrictions and CORS failures for download hosts that send
/// raw UTF-8 filenames in Content-Disposition.
#[tauri::command(async)]
pub async fn http_fetch_binary(
    url: String,
    headers: HashMap<String, String>,
    allow_insecure: Option<bool>,
) -> Result<BinaryHttpResponse, String> {
    let client = build_client(allow_insecure)?;
    let response = client
        .get(&url)
        .headers(to_header_map(&headers))
        .send()
        .await
        .map_err(|error| format!("HTTP binary request failed: {error}"))?;
    let status = response.status().as_u16();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .map(ascii_header_value);
    let content_disposition = response
        .headers()
        .get(reqwest::header::CONTENT_DISPOSITION)
        .map(ascii_header_value);
    let content_length = response.content_length();
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("HTTP binary response failed: {error}"))?;
    Ok(BinaryHttpResponse {
        status,
        content_type,
        content_disposition,
        content_length,
        body_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
    })
}

/// Fetch a text/HTML response inside Rust while preserving browser-supplied
/// cookies and User-Agent. This bypasses WebView request restrictions for
/// Cloudflare-protected catalog sites such as Wenku8.
#[tauri::command(async)]
pub async fn http_fetch_text(
    url: String,
    headers: HashMap<String, String>,
    timeout_ms: Option<u64>,
) -> Result<TextHttpResponse, String> {
    let timeout = timeout_ms.unwrap_or(30_000).clamp(1_000, 300_000);
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_millis(timeout))
        .redirect(reqwest::redirect::Policy::limited(10))
        .build()
        .map_err(|error| format!("failed to build HTTP client: {error}"))?;
    let response = client
        .get(&url)
        .headers(to_header_map(&headers))
        .send()
        .await
        .map_err(|error| format!("HTTP text request failed: {error}"))?;
    let status = response.status().as_u16();
    let final_url = response.url().to_string();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .map(ascii_header_value);
    let cf_mitigated = response
        .headers()
        .get("cf-mitigated")
        .map(ascii_header_value);
    let bytes = response
        .bytes()
        .await
        .map_err(|error| format!("HTTP text response failed: {error}"))?;
    Ok(TextHttpResponse {
        status,
        url: final_url,
        content_type,
        cf_mitigated,
        body_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
    })
}

/// Same retry policy as the JS layer: retry transient failures (network
/// errors, 429, 5xx) up to 3 times with exponential backoff; 4xx fails fast.
async fn send_with_retry(
    client: &reqwest::Client,
    method: reqwest::Method,
    url: &str,
    headers: reqwest::header::HeaderMap,
    body: Option<Vec<u8>>,
) -> Result<reqwest::Response, String> {
    const MAX_ATTEMPTS: u32 = 3;
    const BASE_DELAY_MS: u64 = 500;
    let mut last_error = String::new();
    for attempt in 0..MAX_ATTEMPTS {
        if attempt > 0 {
            let delay = BASE_DELAY_MS * 2u64.pow(attempt - 1);
            tokio::time::sleep(std::time::Duration::from_millis(delay)).await;
        }
        let request = if method == reqwest::Method::PUT {
            client.put(url)
        } else if method == reqwest::Method::GET {
            client.get(url)
        } else {
            client.request(method.clone(), url)
        };
        let request = request.headers(headers.clone());
        let request = if let Some(data) = &body {
            request.body(data.clone())
        } else {
            request
        };
        let response = match request.send().await {
            Ok(response) => response,
            Err(e) => {
                last_error = format!("WebDAV {method} failed for {url}: {e}");
                continue;
            }
        };
        let status = response.status();
        if status.is_success() {
            return Ok(response);
        }
        if status.as_u16() == 429 || status.is_server_error() {
            last_error = format!("WebDAV {method} failed for {url}: {status}");
            continue;
        }
        return Err(format!("WebDAV {method} failed for {url}: {status}"));
    }
    Err(last_error)
}

/// Stream a local file to the server via PUT. The file is read on the Rust
/// side; the webview only receives success/failure.
#[tauri::command(async)]
pub async fn webdav_upload_file(
    url: String,
    file_path: String,
    headers: HashMap<String, String>,
    allow_insecure: Option<bool>,
) -> Result<(), String> {
    let client = build_client(allow_insecure)?;
    let data = tokio::fs::read(&file_path)
        .await
        .map_err(|e| format!("failed to read {file_path}: {e}"))?;
    send_with_retry(
        &client,
        reqwest::Method::PUT,
        &url,
        to_header_map(&headers),
        Some(data),
    )
    .await
    .map(|_| ())
}

/// Stream a server file to local disk via GET, reporting progress over the
/// IPC channel (the JS side throttles UI updates).
#[tauri::command(async)]
pub async fn webdav_download_file(
    url: String,
    file_path: String,
    headers: HashMap<String, String>,
    allow_insecure: Option<bool>,
    on_progress: Channel<TransferProgress>,
) -> Result<(), String> {
    let client = build_client(allow_insecure)?;
    let mut response = send_with_retry(
        &client,
        reqwest::Method::GET,
        &url,
        to_header_map(&headers),
        None,
    )
    .await?;

    let total = response.content_length().unwrap_or(0);
    if let Some(parent) = std::path::Path::new(&file_path).parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("failed to create {parent:?}: {e}"))?;
    }
    let mut file = tokio::fs::File::create(&file_path)
        .await
        .map_err(|e| format!("failed to create {file_path}: {e}"))?;

    let mut loaded: u64 = 0;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| format!("download read failed: {e}"))?
    {
        {
            use tokio::io::AsyncWriteExt;
            file.write_all(&chunk)
                .await
                .map_err(|e| format!("download write failed: {e}"))?;
        }
        loaded += chunk.len() as u64;
        let _ = on_progress.send(TransferProgress { loaded, total });
    }
    {
        use tokio::io::AsyncWriteExt;
        file.flush()
            .await
            .map_err(|e| format!("download flush failed: {e}"))?;
    }
    Ok(())
}
