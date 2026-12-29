//! Online translation for native builds: Google Translate first, MyMemory as
//! the free fallback. Validation, marker mapping and HTML decoding come from
//! `morio-core`; only the HTTP calls live here. The web build keeps the
//! existing `src/lib/translate.ts` implementation.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use futures_util::stream::{self, StreamExt};
use morio_core::translation::html::decode_html_entities;
use morio_core::translation::markers::{build_marked_batch, parse_marked_response, Block};
use morio_core::translation::validate::{normalize_request, BlockInput};
use morio_core::tts::chunk::split_speech_text;
use serde::{Deserialize, Serialize};
use serde_json::Value;

const GOOGLE_TRANSLATE_URL: &str = "https://translate.googleapis.com/translate_a/single";
const MYMEMORY_TRANSLATE_URL: &str = "https://api.mymemory.translated.net/get";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
const MYMEMORY_MAX_CHARS: usize = 450;
const MYMEMORY_CONCURRENCY: usize = 4;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslateInput {
    #[serde(default)]
    pub blocks: Vec<BlockInput>,
    #[serde(default)]
    pub source_lang: Option<String>,
    #[serde(default)]
    pub target_lang: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TranslateResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocks: Option<Vec<Block>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detected: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn success(blocks: Vec<Block>, detected: Option<String>) -> TranslateResult {
    TranslateResult { ok: true, blocks: Some(blocks), detected, error: None }
}

fn failure(message: impl Into<String>) -> TranslateResult {
    TranslateResult { ok: false, blocks: None, detected: None, error: Some(message.into()) }
}

fn nonce() -> String {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let mixed = stamp ^ ((std::process::id() as u128) << 32);
    format!("{mixed:X}")
        .chars()
        .rev()
        .take(10)
        .collect::<String>()
        .chars()
        .rev()
        .collect()
}

struct GoogleResult {
    text: String,
    detected: Option<String>,
}

async fn request_google(client: &reqwest::Client, text: &str, source: &str, target: &str) -> Result<GoogleResult, String> {
    let response = client
        .post(GOOGLE_TRANSLATE_URL)
        .timeout(REQUEST_TIMEOUT)
        .header("content-type", "application/x-www-form-urlencoded;charset=UTF-8")
        .form(&[("client", "gtx"), ("sl", source), ("tl", target), ("dt", "t"), ("q", text)])
        .send()
        .await
        .map_err(|error| format!("Google Translate is unreachable: {error}"))?;
    if !response.status().is_success() {
        return Err(format!("Google Translate is unavailable ({}).", response.status()));
    }
    let payload: Value = response
        .json()
        .await
        .map_err(|error| format!("Google Translate returned invalid data: {error}"))?;
    let segments = payload.get(0).and_then(Value::as_array).cloned().unwrap_or_default();
    let text: String = segments
        .iter()
        .filter_map(|segment| segment.get(0).and_then(Value::as_str))
        .collect::<Vec<_>>()
        .join("");
    let text = text.trim().to_string();
    if text.is_empty() {
        return Err("Google Translate returned an empty response.".into());
    }
    let detected = payload.get(2).and_then(Value::as_str).map(str::to_string);
    Ok(GoogleResult { text, detected })
}

async fn translate_with_google(
    client: &reqwest::Client,
    blocks: &[Block],
    source: &str,
    target: &str,
) -> Result<(Vec<Block>, Option<String>), String> {
    let nonce = nonce();
    let marked = build_marked_batch(blocks, &nonce);
    let result = request_google(client, &marked, source, target).await?;
    let merged = parse_marked_response(blocks, &result.text, &nonce).map_err(|error| error.to_string())?;
    Ok((merged, result.detected))
}

async fn request_mymemory(
    client: &reqwest::Client,
    text: &str,
    source: &str,
    target: &str,
) -> Result<String, String> {
    let response = client
        .get(MYMEMORY_TRANSLATE_URL)
        .timeout(REQUEST_TIMEOUT)
        .query(&[("q", text), ("langpair", &format!("{source}|{target}"))])
        .header("accept", "application/json")
        .send()
        .await
        .map_err(|error| format!("MyMemory is unreachable: {error}"))?;
    if !response.status().is_success() {
        return Err(format!("MyMemory is unavailable ({}).", response.status()));
    }
    let payload: Value = response
        .json()
        .await
        .map_err(|error| format!("MyMemory returned invalid data: {error}"))?;
    let raw = payload
        .get("responseData")
        .and_then(|data| data.get("translatedText"))
        .and_then(Value::as_str)
        .unwrap_or_default();
    let translated = decode_html_entities(raw).trim().to_string();
    let quota_finished = payload.get("quotaFinished").and_then(Value::as_bool).unwrap_or(false);
    let bad_status = payload
        .get("responseStatus")
        .and_then(Value::as_f64)
        .map(|status| status != 200.0)
        .unwrap_or(false);
    let warning = translated.to_uppercase().contains("MYMEMORY WARNING")
        || translated.to_uppercase().contains("QUERY LENGTH LIMIT");
    if translated.is_empty() || quota_finished || bad_status || warning {
        return Err("MyMemory has no translation for this text.".into());
    }
    Ok(translated)
}

async fn translate_with_mymemory(
    client: &reqwest::Client,
    blocks: &[Block],
    source: &str,
    target: &str,
) -> Result<Vec<Block>, String> {
    if source.eq_ignore_ascii_case("auto") {
        return Err("MyMemory needs a known source language.".into());
    }
    let source = source.split('-').next().unwrap_or("en").to_string();
    let target = target.split('-').next().unwrap_or("fa").to_string();

    let mut pieces_by_block: Vec<Vec<String>> = Vec::with_capacity(blocks.len());
    let mut tasks: Vec<(usize, usize, String)> = Vec::new();
    for (block_index, block) in blocks.iter().enumerate() {
        let pieces = split_speech_text(&block.text, MYMEMORY_MAX_CHARS);
        for (part_index, piece) in pieces.iter().enumerate() {
            tasks.push((block_index, part_index, piece.clone()));
        }
        pieces_by_block.push(pieces);
    }

    let client = client.clone();
    let results: Vec<(usize, usize, Result<String, String>)> = stream::iter(tasks)
        .map(|(block_index, part_index, text)| {
            let client = client.clone();
            let source = source.clone();
            let target = target.clone();
            async move {
                let result = request_mymemory(&client, &text, &source, &target).await;
                (block_index, part_index, result)
            }
        })
        .buffer_unordered(MYMEMORY_CONCURRENCY)
        .collect()
        .await;

    let mut translated_parts: Vec<Vec<Option<String>>> =
        pieces_by_block.iter().map(|pieces| vec![None; pieces.len()]).collect();
    for (block_index, part_index, result) in results {
        let translated = result?;
        if let Some(slot) = translated_parts
            .get_mut(block_index)
            .and_then(|parts| parts.get_mut(part_index))
        {
            *slot = Some(translated);
        }
    }

    let mut translated_blocks = Vec::with_capacity(blocks.len());
    for (block_index, block) in blocks.iter().enumerate() {
        let text = translated_parts[block_index]
            .iter()
            .map(|part| part.clone().unwrap_or_default())
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join(" ");
        if text.is_empty() {
            return Err("MyMemory returned an empty response.".into());
        }
        translated_blocks.push(Block { id: block.id.clone(), category: block.category.clone(), text });
    }
    Ok(translated_blocks)
}

pub async fn translate_batch(input: TranslateInput) -> TranslateResult {
    let normalized = match normalize_request(
        input.source_lang.as_deref(),
        input.target_lang.as_deref(),
        &input.blocks,
    ) {
        Ok(request) => request,
        Err(error) => return failure(error.to_string()),
    };

    let client = match reqwest::Client::builder().build() {
        Ok(client) => client,
        Err(error) => return failure(format!("Translation is unavailable right now. {error}")),
    };

    if let Ok((blocks, detected)) =
        translate_with_google(&client, &normalized.blocks, &normalized.source_lang, &normalized.target_lang).await
    {
        return success(blocks, detected);
    }
    match translate_with_mymemory(&client, &normalized.blocks, &normalized.source_lang, &normalized.target_lang).await {
        Ok(blocks) => success(blocks, None),
        Err(error) => failure(format!("Translation is unavailable right now. {error}")),
    }
}
