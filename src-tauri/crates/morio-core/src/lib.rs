//! Platform-independent Morio Book core.
//!
//! Everything in this crate is pure Rust without Tauri, filesystem-heavy or
//! network dependencies, so it can be unit tested on any host and compiled to
//! WebAssembly for the web build. The Tauri layer (`src-tauri/src`) and the
//! browser layer (`src/lib`) are thin adapters over these modules.

pub mod core;
pub mod models;
pub mod ocr;
pub mod pdf;
pub mod storage;
pub mod translation;
pub mod tts;
