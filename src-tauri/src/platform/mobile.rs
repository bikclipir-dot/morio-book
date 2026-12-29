//! Bridge to the Kotlin `MorioAndroidPlugin` (Google ML Kit translation and
//! Android system bars). On desktop the bridge type exists but is never
//! registered, so calls fail with a clear message instead of panicking.
#![cfg_attr(not(target_os = "android"), allow(dead_code))]

use serde::de::DeserializeOwned;
use tauri::plugin::{Builder, TauriPlugin};
use tauri::Runtime;
#[cfg(target_os = "android")]
use tauri::plugin::PluginHandle;
#[cfg(target_os = "android")]
use tauri::Wry;

pub struct AndroidBridge {
    #[cfg(target_os = "android")]
    handle: PluginHandle<Wry>,
}

impl AndroidBridge {
    #[cfg(target_os = "android")]
    pub fn new(handle: PluginHandle<Wry>) -> Self {
        Self { handle }
    }

    #[cfg(target_os = "android")]
    pub fn invoke<T: DeserializeOwned>(&self, method: &str, payload: impl serde::Serialize) -> Result<T, String> {
        self.handle
            .run_mobile_plugin::<T>(method, payload)
            .map_err(|error| error.to_string())
    }

    #[cfg(not(target_os = "android"))]
    pub fn invoke<T: DeserializeOwned>(&self, _method: &str, _payload: impl serde::Serialize) -> Result<T, String> {
        Err("The Android bridge is unavailable on this platform.".into())
    }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("morio-android")
        .setup(|app, api| {
            #[cfg(target_os = "android")]
            {
                let handle = api.register_android_plugin("com.morio.book", "MorioAndroidPlugin")?;
                app.manage(AndroidBridge::new(handle));
            }
            #[cfg(not(target_os = "android"))]
            {
                let _ = (app, api);
            }
            Ok(())
        })
        .build()
}
