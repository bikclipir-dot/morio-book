# Morio Book → Rust Core + React UI: Audit & Migration Checklist

Status legend: **[x]** done & verified in this environment · **[~]** implemented but not
runtime-verified (needs Windows/Android hardware/toolchain) · **[ ]** pending.

## 1. Repository audit (pre-migration state)

| Area | Finding |
| --- | --- |
| UI | React 19.2, TanStack Router/Start 1.168, Vite 8, Tailwind v4, zustand, Radix. One route `/` → `ReaderApp`. |
| PDF | `pdfjs-dist` 6.3 (`pdf-viewer.tsx`, `public/pdf.worker.min.mjs`, cmaps, standard_fonts), pdf-lib. PDF bytes stored in IndexedDB (`tarjomaan/files`). |
| OCR | OCRia Nano 1 via `@llamaindex/liteparse-wasm` + weights in `public/ocria-nano/`; layout grouping in `src/lib/offline-ocr.ts`; transparent selectable overlays built in `pdf-viewer.tsx`. |
| Translation | Web: Google Translate → MyMemory (`src/lib/translate.ts`). Windows: Python `offline_translate` helper (`electron/offline-translate/helper.py`) spawned by Electron main over JSON lines, packaged with PyInstaller. Android: Google ML Kit in Capacitor plugin `MorioOfflinePlugin.java`. |
| TTS | `piper-tts-web` in browser (onnxruntime-web, IndexedDB voice store, `piper-model-store.ts`), voice catalog `public/piper/models/voices.json`, plus free cloud engines (Fish Audio free models, FreeApi, Google voice proxy) with caching (`voice-cache.ts`). |
| Desktop | Electron 44 + electron-builder; `electron/main.cjs` (window, sidecar, IPC), `preload.cjs` (`window.morioDesktop`, `window.electronAPI`), `server.cjs` (local HTTP server replaying the Nitro/Vercel function for packaged app). |
| Android | Capacitor 9 project in `android/` with `MorioOfflinePlugin.java` (ML Kit languages/download/translate, online Google translate, system bars), `@capacitor/app` back button, `@capacitor/status-bar`. Build via `scripts/prepare-android.mjs` + `cap sync`. |
| Backend | Better Auth ~1.6 + Kysely, PostgreSQL via `pg` when `DATABASE_URL` set, PGlite fallback in dev; migrations in `migrations/`; Nitro `vercel` preset + `server/middleware/grok-pwa.ts`. |
| Assets | `public/ocria-nano` (~37 MB), `public/piper` (~19 MB voices catalog + phonemizer), `public/onnx` (~11 MB ort wasm), cmaps/standard fonts. |
| Toolchains in sandbox | Node 22 present. Rust, Java, Gradle, Android SDK/NDK absent at start; Rust 1.101 + `llvm-rc` installed for the core/app checks. No Windows or Android runtime available. |

## 2. Target architecture

See `docs/architecture.md`. Summary: shared React UI; Tauri 2 desktop/mobile with a
modular Rust core (`src-tauri` + `morio-core` crate); web keeps TanStack Start SSR on
Vercel and browser/WASM implementations; Electron and Capacitor removed.

## 3. Migration stages & checklist

### Stage 0 — Audit & plan
- [x] Inventory pages/components, Electron APIs/IPC, Capacitor plugins, Python helper, AI models, DB/auth, platform code (above).
- [x] Documented target architecture and build commands (`docs/architecture.md`).

### Stage 1 — Tauri 2 scaffold (Windows target)
- [x] `src-tauri/` crate (Tauri 2.13), `tauri.conf.json` (WebView2, custom title bar, NSIS bundle, resources), minimal capability permissions, generated icons.
- [x] SPA build for native shells: `vite.tauri.config.ts` + `scripts/finalize-tauri-build.mjs` (`dist/client/index.html`).
- [x] Tauri crate type-checks for `x86_64-pc-windows-msvc` (`cargo check`, no linking/packaging).
- [~] Full `tauri build` / NSIS installer + Windows startup: requires Windows host (not run here).

### Stage 2 — Tauri 2 Android scaffold
- [x] Rust mobile plugin registration (`platform/mobile.rs` → `register_android_plugin("com.morio.book", "MorioAndroidPlugin")`).
- [x] Kotlin plugin ported from Capacitor: ML Kit languages/download/translate, status/nav bar theme, back button → `android-back` event, exit.
- [x] `scripts/setup-tauri-android.mjs`: installs the plugin into `src-tauri/gen/android` and adds ML Kit Gradle dependencies.
- [~] `tauri android init/dev/build` and on-device verification: requires Android SDK/NDK/JDK + device (not available here). Android `cfg` code has not been compiled.

### Stage 3 — Rust core (`morio-core`)
- [x] `core`: error type, cancellation tokens/JobRegistry, Persian/Arabic normalization, paragraphing, sentence/clause/word segmentation, language/text validation — 55 unit tests pass.
- [x] `ocr`: OCRia Nano layout grouping (RTL, block joining, hyphenation, overlay rects/font sizes) + grayscale/Otsu preprocess.
- [x] `translation`: request normalization (250 blocks / 30k chars / id rules), block markers + paragraph fallback, offline segmentation pipeline + language catalog, MyMemory HTML decoding.
- [x] `tts`: speech chunking (sentence-aware, 900-char chunks), Piper voice id validation + asset URLs + catalog mapping + recommendation (Ganji rule), render cache key (SHA-256), prune policy, PCM16→WAV.
- [x] `models`: manifest completeness check, traversal-safe path joining; `storage`: atomic file store + import copy; `pdf`: lopdf inspection (pages/title/version/encryption).
- [ ] WASM build of `morio-core` for the web target (crate is dependency-light and `wasm32`-compatible, but `wasm-bindgen` bindings/package are not added yet).

### Stage 4 — React ↔ Rust communication
- [x] `src/lib/native/tauri.ts` bridge (runtime detection, invoke, events, window controls, native file dialog).
- [x] `native-offline.ts` rewritten for Tauri; web keeps original browser behavior.
- [x] Commands + events implemented: storage, pdf, ocr layout, models/voices download/delete, TTS synth/cancel/clear, online/offline translation, system bars/exit.

### Stage 5 — Feature-by-feature migration
| Feature | Web | Windows (Tauri) | Android (Tauri) |
| --- | --- | --- | --- |
| PDF open/render/zoom/rotate/search/annotations/overlays | PDF.js (unchanged) | PDF.js in WebView2; native dialog + Rust library + `pdf_inspect` **[~ device/desktop run pending]** | PDF.js in WebView; Rust library/import **[~ pending device]** |
| PDF persistence | IndexedDB (unchanged) | Rust file store (atomic writes) **[~]** | Rust file store **[~]** |
| OCR (OCRia Nano) | LiteParse WASM + TS layout | LiteParse WASM + **Rust layout** **[~]** | LiteParse WASM + **Rust layout** **[~]** |
| OCR text → translation, overlays | unchanged | unchanged UI flow | unchanged UI flow |
| Online translation | unchanged TS | Rust `translation_online` (Google→MyMemory) **[~]** | Rust `translation_online` **[~]** |
| Offline translation | n/a | Existing Python engine as bundled sidecar **[~ build/run pending]** | ML Kit Kotlin plugin (same models as before) **[~ device pending]** |
| Piper voices download/remove | IndexedDB (unchanged) | Rust streaming download to app data + delete **[~]** | Web IndexedDB path retained until native runtime exists |
| Piper synthesis/playback | piper-tts-web (lazy) | Native Piper sidecar via Rust, chunked streaming, cancel, disk cache **[~ requires `piper.exe` + Windows run]** | piper-tts-web fallback **[native Android Piper pending]** |
| Cloud speech engines | unchanged | unchanged (fetch in WebView, native Piper fallback) | unchanged |
| Window controls | n/a | Tauri window API + drag region **[~]** | n/a |
| System bars / back button | n/a | n/a | Kotlin plugin + `android-back` listener **[~ device pending]** |
| Settings/history | zustand localStorage (unchanged) | unchanged | unchanged |

### Stage 6 — Electron replacement & removal
- [x] Removed `electron/` (main, preload, server), electron/electron-builder deps and scripts, offline-translate helper moved to `src-tauri/resources/offline-translate/`.
- [x] Window controls → Tauri window API; offline translation IPC → Tauri commands/sidecar.
- [x] `build-offline-translate.mjs` rewritten for the Tauri resource layout (Windows PyInstaller build).

### Stage 7 — Capacitor replacement & removal
- [x] Removed `android/` Capacitor project, `capacitor.config.ts`, `@capacitor/*` deps, `prepare-android.mjs`.
- [x] `native-offline.ts` no longer imports Capacitor; system bars/back/ML Kit live in the Tauri Kotlin plugin.
- [~] Needs `tauri android init` + device test to confirm full parity (permissions, lifecycle, background behavior).

### Stage 8 — Backend/auth preservation
- [x] Better Auth, Kysely, PostgreSQL/PGlite, migrations, Nitro routes and Vercel config untouched; `npm run build` and `npm test` pass; no secrets moved to the client.
- [ ] Native shells talking to the deployed Better Auth server (base URL config + cookie/CORS handling for `tauri://localhost`) — not implemented; native builds currently expose local reader features only.

### Stage 9 — Testing & benchmarks
Verified in this sandbox:
- `npm run typecheck` — pass
- `npm run lint` — pass
- `npm test` — 55/55 pass
- `npm run build` (web/Vercel output + PGlite migration step) — pass
- `npm run build:tauri` — SPA builds, `dist/client/index.html` emitted
- `npm run core:test` — 55/55 Rust unit tests pass
- `cargo check --manifest-path src-tauri/Cargo.toml --target x86_64-pc-windows-msvc` — pass (needed `llvm-rc` on the Linux host for Windows resources)
- Browser check of web dev preview (fresh session) — reader renders, PDF open/import + PDF.js text layer work, settings dialog opens, dark theme toggles, no console errors
- Browser check of the Tauri SPA build served statically (`dist/client/index.html`) — renders with no console errors in a fresh session
- Upgraded `@tanstack/react-start` 1.168.60 → 1.170.3 to include the TanStack SPA shell hydration fix (upstream PR #9460, Dec 27 2026); web typecheck/tests/build re-verified after the upgrade

Not verified here (must be done on real targets):
- [ ] Windows: `tauri dev`, `tauri build`, NSIS install, WebView2 asset loading, Piper inference with real `piper.exe`, offline translation sidecar execution, PDF/OCR/TTS end-to-end.
- [ ] Android: Gradle build, ML Kit plugin compilation/registration, permissions/file access, system bars, back button, lifecycle/background playback.
- [ ] Benchmarks: native Piper vs piper-tts-web (latency per 100 words, RTF, peak memory), cold start, large PDF memory, OCR latency WASM vs any future native backend.

## 4. Recommended next steps (in order)
1. On Windows: drop a Piper native build in `src-tauri/resources/piper/x86_64-windows/piper.exe`, run `npm run tauri:dev`, confirm voice download + reading aloud, then `npm run build:offline-translate && npm run tauri:build:windows`.
2. On Android: `npm run tauri:android:init && npm run tauri:android:setup`, add INTERNET permission if not present, verify ML Kit translation/offline download, back handling, file picker, and storage paths.
3. Implement Android native Piper (ARM64 ONNX Runtime / sherpa-onnx JNI), expose via the existing `tts_synthesize` contract, flip `isNativeSpeechApp()` to capability-based detection.
4. Evaluate native ONNX Runtime for OCRia Nano on Windows/Android; keep WASM until benchmarks show a win and parity on Persian layout.
5. Native auth/API base URL for the deployed Better Auth server; keep secrets server-side.
6. Add `morio-core` WASM bindings so web can share Rust text/layout logic instead of the mirrored TS implementation.
7. Run the benchmark matrix above and record results here; do not claim native performance gains before measuring.
