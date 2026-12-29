# Morio Book — Rust Core + React UI Architecture

Morio Book now ships one shared React 19 + TypeScript UI on three targets:

| Target | Shell | UI delivery | Native core |
| --- | --- | --- | --- |
| Web (Vercel) | TanStack Start SSR + Nitro (`vite.config.ts`) | SSR + hydration | Browser APIs + WASM AI runners |
| Windows desktop | Tauri 2 (WebView2) | Static SPA build (`vite.tauri.config.ts`) | Rust (`src-tauri`) + optional native sidecars |
| Android | Tauri 2 (Android WebView) | Same SPA build | Rust + Kotlin plugin (`MorioAndroidPlugin`) |

Electron and Capacitor are no longer part of the project.

## 1. Repository layout

```
src/                          Shared React UI (unchanged design)
  components/reader/          ReaderApp, PdfViewer (PDF.js), SpeechPlayer, settings
  lib/
    native/tauri.ts           Tauri runtime detection + invoke/listen/window/dialog helpers
    native-offline.ts         Runtime dispatcher: web vs Tauri for translation, voices, progress
    tts.ts                    Speech orchestration; native Piper on Tauri desktop, piper-tts-web on web
    piper-web.ts              Web-only Piper engine (lazy-loaded; never executed on Tauri desktop)
    offline-ocr.ts            OCRia Nano (LiteParse WASM) + Rust layout grouping on Tauri
    translate.ts              Web-only online translation (Google -> MyMemory)
    pdf-storage.ts            IndexedDB on web, Rust file store on Tauri
  routes/, server.ts          TanStack Start web entry (Vercel only)
  lib/auth, lib/db.ts         Better Auth + Kysely + PostgreSQL/PGlite (web server only)
server/, migrations/          Nitro middleware + SQL migrations (unchanged)
public/                       PDF.js worker/cmaps, OCRia Nano weights, ONNX WASM, Piper phonemizer
src-tauri/                    Tauri 2 application (Rust)
  Cargo.toml                  App crate + workspace (morio-core)
  tauri.conf.json             Window, bundle, resources, frontendDist=dist/client
  capabilities/default.json   Minimal permission set
  crates/morio-core/          Pure, platform-independent Rust (unit tested, WASM-ready)
    src/core/                 errors, cancellation registry, text normalization, validation
    src/ocr/                  OCRia Nano layout grouping, grayscale/Otsu preprocessing
    src/translation/          request validation, block markers, offline segmentation, HTML decode
    src/tts/                  speech chunking, Piper voice catalog/selection, cache policy, WAV
    src/models/               model manifest checks, traversal-safe path joining
    src/storage/              atomic file store, cache filenames
    src/pdf/                  PDF inspection (lopdf): pages, title, version, encryption
  src/                        Tauri commands, events, sidecars, platform bridges
    core/ storage/ pdf/ ocr/ models/ tts/ translation/ platform/ state.rs lib.rs main.rs
  resources/offline-translate/  Existing Python helper source (packaged on Windows)
  android/MorioAndroidPlugin.kt  Kotlin plugin installed into generated Android project
  icons/                      Generated from build-assets/morio-book-icon.png
docs/                         This document + migration-plan.md
```

## 2. React ↔ Rust IPC

All commands are invoked through `src/lib/native/tauri.ts` (camelCase args in JS →
snake_case params in Rust).

| Command | Purpose |
| --- | --- |
| `app_info` | Version, platform, `nativePiper`, `offlineTranslation`, OCR engine info |
| `storage_list`, `storage_save_pdf`, `storage_import_pdf`, `storage_load_pdf`, `storage_delete_pdf` | PDF library on disk (`storage_load_pdf` returns raw bytes via `tauri::ipc::Response`) |
| `pdf_inspect` | Native PDF metadata/page count/encryption before PDF.js loads |
| `ocr_group_layout` | Groups OCRia Nano text items into positioned overlay paragraphs (Rust port of `offline-ocr.ts`) |
| `tts_voice_catalog`, `tts_voice_installed`, `tts_download_voice`, `tts_delete_voice` | Piper catalog + streaming model downloads to app data (models never bundled) |
| `tts_synthesize`, `tts_cancel`, `tts_clear_cache` | Native Piper synthesis (WAV bytes, per chunk), cooperative process cancellation, render cache |
| `translation_online` | Google Translate → MyMemory fallback (Rust port of `translate.ts` HTTP layer) |
| `translation_offline_languages`, `translation_offline_download`, `translation_offline_translate` | Windows helper sidecar or Android ML Kit plugin |
| `platform_set_system_bars`, `platform_exit` | Android bars/back-exit; no-ops on desktop |

Events emitted to the UI:

- `models://progress` — `{ kind, language, voiceId?, downloaded, total }`. `language` keeps the
  existing `OfflineDownloadProgress` contract (`piper:<voiceId>` for Piper voices).
- `android-back` — emitted by `MorioAndroidPlugin`; `ReaderApp` closes sheets/popovers
  first, then calls `platform_exit`.

Window chrome uses `@tauri-apps/api/window` (`minimize`/`maximize`/`close`) with
`decorations: false` and a `data-tauri-drag-region` header, replacing the Electron IPC
window handlers.

## 3. AI models and processing

### OCR (OCRia Nano 1)
- Model files stay in `public/ocria-nano/` (unchanged) and inference still runs through
  `@llamaindex/liteparse-wasm` (`OcriaNano.fromUrl` with `latin` + `rtl` scripts, layout
  enabled) inside the shared WebView on every target.
- On Tauri builds, layout grouping (paragraph blocks, RTL ordering, hyphen joining,
  overlay coordinates, font sizes) runs in Rust (`ocr_group_layout`), matching the web
  TypeScript implementation (the web path now also dedupes repeated block indices).
- Rust also provides RGBA→grayscale and Otsu binarization primitives (`morio_core::ocr::preprocess`)
  for a future native inference backend.
- **Not done:** native ONNX Runtime OCR inference on Windows/Android. Investigation note:
  ONNX Runtime ships native Windows and Android (JNI) libraries (and the `ort` Rust crate),
  but OCRia Nano needs its detector/recognizer/router/table-net graph wiring and charset
  decoding ported to that runtime, then benchmarked against the WASM engine. Until that
  is verified, WASM inference is the single source of truth on all targets.

### Translation
- **Web:** unchanged `src/lib/translate.ts` (Google → MyMemory) with existing block markers.
- **Windows:** existing Python engine (`helper.py`, unchanged logic) is kept as a JSON-lines
  sidecar. `npm run build:offline-translate` packages it with PyInstaller into
  `src-tauri/resources/offline-translate/offline-translate-helper.exe`, which Tauri bundles
  and Rust spawns directly — users do not install Python. In development the Rust adapter
  can fall back to `python3 helper.py` when present.
- **Android:** the Capacitor plugin's Google ML Kit logic (language identification,
  model download, translation) was ported to `MorioAndroidPlugin.kt`, called from Rust via
  `register_android_plugin`. Same ML Kit model quality as before.
- **Rust core:** request validation/normalization, Persian Unicode normalization, block
  marker build/parse with paragraph fallback, offline segmentation (sentence/clause/28-word
  rules ported from `helper.py`), offline language catalog, and HTML entity decoding are
  migrated and unit tested. The actual neural inference stays in the engines above.

### Piper TTS
- Voice catalog (`public/piper/models/voices.json`), voice selection (Ganji preference for
  Persian, then quality/installed/id), asset URL derivation, chunking, cache keys, cache
  pruning and WAV wrapping are ported to Rust and unit tested. Downloads are streamed to
  the app data directory and can be deleted per voice.
- **Windows desktop:** `tts.ts` routes Piper synthesis to `streamNativePiper`, which chunks
  text (900 chars), calls `tts_synthesize` per chunk, plays WAV Blob URLs sequentially,
  cancels by killing the Piper process, and caches renders on disk. Rust runs a bundled
  native Piper executable (`piper.exe`) with the existing `.onnx` + `.onnx.json` voices:
  `--model <voice.onnx> --config <voice.onnx.json> --output_file <tmp.wav>` with text on stdin.
  **Packaging step:** place a native Piper build at
  `src-tauri/resources/piper/x86_64-windows/piper.exe` (or set `MORIO_PIPER_BIN`) before
  `tauri build`; Tauri bundles `resources/**/*`. No binary is checked into the repo, and the
  command path has not yet been benchmarked on a real Windows machine.
  If no binary is present, `app_info.nativePiper` is `false` and synthesis returns a clear error.
- **Android:** the native Piper runtime is **not yet implemented**. `isNativeSpeechApp()`
  returns false on Android Tauri, so voices/playback continue through the existing
  piper-tts-web WASM engine inside the Android WebView (fully offline). This is the main
  remaining TTS task: integrate a Piper/VITS runtime for ARM64 (ONNX Runtime Android or
  sherpa-onnx JNI), expose it to Rust, switch `isNativeSpeechApp` to capability detection,
  then benchmark.
- **Web:** unchanged piper-tts-web (lazy-loaded chunk).

## 4. Build commands

Prerequisites:
- Node 22+, npm
- Rust stable 1.77+ (`rustup target add x86_64-pc-windows-msvc` for Windows checks)
- Windows packaging: Tauri CLI (`npm run tauri -- ...`), WebView2 runtime, MSVC build tools,
  Python 3 only on the build machine for `build:offline-translate`
- Android: Android Studio/SDK + NDK, Java 17, `rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android`

| Task | Command |
| --- | --- |
| Web dev (port 8080) | `npm run dev` |
| Web production build (Vercel/Nitro) | `npm run build` |
| Web preview | `npm run preview:restart` |
| Typecheck / lint / tests | `npm run typecheck`, `npm run lint`, `npm test` |
| Rust core unit tests (no Tauri/OS deps) | `npm run core:test` |
| Cross-check Tauri crate for Windows (host without MSVC) | `cargo check --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc` |
| Tauri dev against web dev server | `npm run tauri:dev` |
| Build Windows desktop (NSIS) | `npm run build:offline-translate` then `npm run tauri:build:windows` |
| Prepare Android project | `npm run tauri:android:init` (once) → `npm run tauri:android:setup` |
| Android dev / APK | `npm run tauri:android:dev`, `npm run tauri:android:build` |

`npm run build:tauri` runs the SPA build into `dist/client` and copies TanStack Start's
`_shell.html` to `index.html` (Tauri has no server rewrites).

## 5. Storage, security, backend

- Rust writes only under OS app-data/app-cache directories:
  `library/` (imported PDFs), `models/piper/<voiceId>/`, `renders/` (Piper WAV cache),
  `offline-translation/models/`.
- All filenames from IPC go through `sanitize_file_name`; model paths go through
  `validate_relative_path`/`safe_join` (no traversal, no absolute paths); voice ids are
  validated before any URL or filesystem use. Downloads are written to temp files and
  renamed into place.
- Web-only back end is untouched: Better Auth, Kysely, PostgreSQL (`DATABASE_URL`) with
  PGlite fallback, migrations, Nitro server routes and Vercel deployment. No database or
  auth secrets exist in the frontend or Rust client.
- Native SPA builds do not include server routes. Accounts/session APIs (Better Auth)
  remain on the deployed web server; native auth requires pointing the client at that
  server and is tracked as pending in the migration plan. Local reader features work
  offline without an account.
- Android network permission is required only for ML Kit model downloads and online
  translation; OCR, Piper playback and ML Kit translation run offline once models exist.

## 6. Known limitations (see migration-plan.md for the full checklist)

1. Windows/Android binaries were not built or run in this environment (no Windows OS,
   no Android SDK/NDK/JDK in the sandbox). The Tauri crate was type-checked for
   `x86_64-pc-windows-msvc` only; Android `cfg(target_os = "android")` code paths and the
   Kotlin plugin are compile-unverified and device-untested.
2. Native Piper executable must be supplied for Windows; Android native Piper is pending.
3. Native ONNX Runtime OCR is not implemented; OCRia Nano runs via WASM everywhere.
4. Native (Tauri) authentication against the deployed Better Auth server is not wired yet.
5. Performance benchmarks (native Piper vs piper-tts-web, CPU/memory of Tauri core) have
   not been executed; do not assume native is faster until measured.
