# Morio Book

PDF reader with offline OCR (OCRia Nano 1), online/offline translation, and
read-aloud with Piper voices. One React 19 + TypeScript UI runs on:

- **Web** — TanStack Start SSR on Vercel (`vite.config.ts`), browser/WASM engines
- **Windows desktop** — Tauri 2 + WebView2, Rust core (`src-tauri`)
- **Android** — Tauri 2, Rust core + Kotlin plugin (ML Kit translation)

Electron and Capacitor are no longer used. See [docs/architecture.md](docs/architecture.md)
for the module map, IPC contract, storage layout and model strategy, and
[docs/migration-plan.md](docs/migration-plan.md) for the audit checklist and the
list of items that still need Windows/Android runtime verification.

## Development

```bash
npm run dev            # web dev server on http://localhost:8080
npm run typecheck      # TypeScript
npm run lint
npm test               # web/script tests
npm run core:test      # Rust core unit tests (cargo test -p morio-core)
npm run build          # web production build (Vercel output)
```

## Platform builds

```bash
# Native desktop (spa shell + Tauri)
npm run tauri:dev
npm run build:offline-translate   # Windows host: packages the existing Python translator
npm run tauri:build:windows       # NSIS installer (needs resources/piper/x86_64-windows/piper.exe)

# Android
npm run tauri:android:init        # once, generates src-tauri/gen/android
npm run tauri:android:setup       # installs MorioAndroidPlugin + ML Kit dependencies
npm run tauri:android:dev
npm run tauri:android:build
```

Native Piper on Windows expects a Piper executable at
`src-tauri/resources/piper/x86_64-windows/piper.exe` (or `MORIO_PIPER_BIN`). Android
native Piper is not bundled yet; Android keeps the offline WASM Piper engine until the
native runtime is implemented and tested.

## Configuration

The web back end uses Better Auth, Kysely, PostgreSQL (`DATABASE_URL`) with a PGlite
fallback for local development, and Vercel/Nitro server routes. Server secrets stay on
the server; see `.env.development.local` for local variables injected by the platform.
