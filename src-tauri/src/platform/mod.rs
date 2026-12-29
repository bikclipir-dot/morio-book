pub mod mobile;

use tauri::AppHandle;

/// Applies the Android status/navigation bar look. No-op on desktop, where the
/// custom title bar is drawn by the webview.
#[tauri::command]
pub fn platform_set_system_bars(app: AppHandle, dark: bool) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let bridge = app
            .try_state::<mobile::AndroidBridge>()
            .ok_or_else(|| "Android bridge is unavailable.".to_string())?;
        bridge.invoke::<serde_json::Value>("setSystemBarTheme", serde_json::json!({ "dark": dark })).map(|_| ())
    }
    #[cfg(not(target_os = "android"))]
    {
        let _ = (app, dark);
        Ok(())
    }
}

/// Exits the app from the Android hardware back handler.
#[tauri::command]
pub fn platform_exit(app: AppHandle) -> Result<(), String> {
    #[cfg(target_os = "android")]
    {
        use tauri::Manager;
        let bridge = app
            .try_state::<mobile::AndroidBridge>()
            .ok_or_else(|| "Android bridge is unavailable.".to_string())?;
        bridge.invoke::<serde_json::Value>("exitApp", serde_json::json!({})).map(|_| ())
    }
    #[cfg(not(target_os = "android"))]
    {
        app.exit(0);
        Ok(())
    }
}
