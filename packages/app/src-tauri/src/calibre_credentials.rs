#[derive(serde::Deserialize, serde::Serialize)]
pub struct CalibreCredentials {
    address: String,
    username: String,
    password: String,
}

#[tauri::command]
pub async fn load_calibre_credentials() -> Result<Option<CalibreCredentials>, String> {
    #[cfg(target_os = "macos")]
    return keychain::load().map_err(str::to_owned);

    #[cfg(not(target_os = "macos"))]
    Ok(None)
}

#[tauri::command]
pub async fn set_calibre_credentials(
    credentials: Option<CalibreCredentials>,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    return keychain::set(credentials).map_err(str::to_owned);

    #[cfg(not(target_os = "macos"))]
    {
        let _ = credentials;
        Err("Keychain unavailable".to_owned())
    }
}

#[cfg(target_os = "macos")]
mod keychain {
    use super::CalibreCredentials;
    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };
    use security_framework_sys::base::errSecItemNotFound;

    const SERVICE: &str = "com.readany.app.calibre-import";
    const ACCOUNT: &str = "saved-server";
    const ERROR: &str = "Could not access the saved calibre-web connection";

    pub fn load() -> Result<Option<CalibreCredentials>, &'static str> {
        match get_generic_password(SERVICE, ACCOUNT) {
            Ok(bytes) => serde_json::from_slice(&bytes).map(Some).map_err(|_| ERROR),
            Err(error) if error.code() == errSecItemNotFound => Ok(None),
            Err(_) => Err(ERROR),
        }
    }

    pub fn set(credentials: Option<CalibreCredentials>) -> Result<(), &'static str> {
        if let Some(credentials) = credentials {
            let bytes = serde_json::to_vec(&credentials).map_err(|_| ERROR)?;
            return set_generic_password(SERVICE, ACCOUNT, &bytes).map_err(|_| ERROR);
        }

        match delete_generic_password(SERVICE, ACCOUNT) {
            Ok(()) => Ok(()),
            Err(error) if error.code() == errSecItemNotFound => Ok(()),
            Err(_) => Err(ERROR),
        }
    }
}
