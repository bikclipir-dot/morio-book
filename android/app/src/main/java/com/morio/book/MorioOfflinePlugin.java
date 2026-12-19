package com.morio.book;

import java.util.Iterator;
import android.graphics.Color;
import android.os.Build;
import android.view.View;
import android.view.Window;
import android.util.Base64;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.google.android.gms.tasks.Task;
import com.google.mlkit.common.model.DownloadConditions;
import com.google.mlkit.common.model.RemoteModelManager;
import com.google.mlkit.nl.languageid.LanguageIdentification;
import com.google.mlkit.nl.translate.TranslateLanguage;
import com.google.mlkit.nl.translate.TranslateRemoteModel;
import com.google.mlkit.nl.translate.Translation;
import com.google.mlkit.nl.translate.Translator;
import com.google.mlkit.nl.translate.TranslatorOptions;
import com.k2fsa.sherpa.onnx.GeneratedAudio;
import com.k2fsa.sherpa.onnx.OfflineTts;
import com.k2fsa.sherpa.onnx.OfflineTtsConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsVitsModelConfig;
import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(name = "MorioOffline")
public class MorioOfflinePlugin extends Plugin {
    private static final String PIPER_MANIFEST_URL = "https://huggingface.co/rhasspy/piper-voices/raw/main/voices.json";
    private static final String PIPER_FILES_URL = "https://huggingface.co/rhasspy/piper-voices/resolve/main/";
    private static final String[] LANGUAGE_CODES = {"en", "fa", "ar", "tr", "fr", "de", "es", "ru", "zh", "ja", "ko", "it", "pt", "hi", "ur", "ku", "az", "nl", "pl"};
    private static final String[] LANGUAGE_NAMES = {"English", "Persian", "Arabic", "Turkish", "French", "German", "Spanish", "Russian", "Chinese", "Japanese", "Korean", "Italian", "Portuguese", "Hindi", "Urdu", "Kurdish", "Azerbaijani", "Dutch", "Polish"};
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void setSystemBarTheme(PluginCall call) {
        boolean dark = call.getBoolean("dark", false);
        getActivity().runOnUiThread(() -> {
            Window window = getActivity().getWindow();
            window.setStatusBarColor(Color.parseColor(dark ? "#08253f" : "#1688e8"));
            window.setNavigationBarColor(Color.parseColor(dark ? "#12110f" : "#f3efe6"));
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                window.setNavigationBarContrastEnforced(false);
            }
            View decor = window.getDecorView();
            int flags = decor.getSystemUiVisibility();
            flags &= ~(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);
            if (!dark) flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            decor.setSystemUiVisibility(flags);
            call.resolve();
        });
    }

    @PluginMethod
    public void getOfflineLanguages(PluginCall call) {
        RemoteModelManager manager = RemoteModelManager.getInstance();
        manager.getDownloadedModels(TranslateRemoteModel.class).addOnSuccessListener(models -> {
            Set<String> installed = new HashSet<>();
            for (TranslateRemoteModel model : models) installed.add(model.getLanguage());
            JSArray languages = new JSArray();
            for (int index = 0; index < LANGUAGE_CODES.length; index++) {
                String code = LANGUAGE_CODES[index];
                boolean supported = !code.equals("ku") && !code.equals("az") && TranslateLanguage.fromLanguageTag(code) != null;
                JSObject language = new JSObject();
                language.put("code", code);
                language.put("name", LANGUAGE_NAMES[index]);
                language.put("installed", code.equals("en") || installed.contains(code));
                language.put("downloadSize", code.equals("en") ? 0 : 30_000_000);
                language.put("supported", supported);
                language.put("builtin", code.equals("en"));
                languages.put(language);
            }
            JSObject result = new JSObject();
            result.put("languages", languages);
            call.resolve(result);
        }).addOnFailureListener(error -> call.reject("Could not inspect downloaded language models.", error));
    }

    @PluginMethod
    public void downloadOfflineLanguage(PluginCall call) {
        String code = call.getString("language", "").toLowerCase(Locale.ROOT);
        if (TranslateLanguage.fromLanguageTag(code) == null || !isSupportedLanguage(code)) {
            call.reject("This language is not supported for offline translation.");
            return;
        }
        TranslateRemoteModel model = new TranslateRemoteModel.Builder(code).build();
        RemoteModelManager.getInstance().download(model, new DownloadConditions.Builder().build())
            .addOnSuccessListener(ignored -> call.resolve())
            .addOnFailureListener(error -> call.reject("Could not download the translation model.", error));
    }

    @PluginMethod
    public void translateOffline(PluginCall call) {
        String text = call.getString("text", "");
        String source = call.getString("sourceLang", "auto").toLowerCase(Locale.ROOT);
        String target = call.getString("targetLang", "").toLowerCase(Locale.ROOT);
        if (text.trim().isEmpty() || text.length() > 12000) {
            call.reject("Text must contain between 1 and 12000 characters.");
            return;
        }
        if (TranslateLanguage.fromLanguageTag(target) == null || !isSupportedLanguage(target)) {
            call.reject("This target language is not supported for offline translation.");
            return;
        }
        final Task<String> sourceTask;
        if (source.equals("auto") || source.isEmpty()) {
            sourceTask = LanguageIdentification.getClient().identifyLanguage(text);
        } else {
            sourceTask = com.google.android.gms.tasks.Tasks.forResult(source);
        }
        sourceTask.addOnSuccessListener(detected -> {
            String sourceCode = detected.toLowerCase(Locale.ROOT).split("-", 2)[0];
            if (sourceCode.equals("und") || TranslateLanguage.fromLanguageTag(sourceCode) == null || !isSupportedLanguage(sourceCode)) {
                call.reject("Could not identify a supported source language offline.");
                return;
            }
            if (sourceCode.equals(target)) {
                JSObject result = new JSObject();
                result.put("text", text);
                result.put("source", sourceCode);
                result.put("target", target);
                call.resolve(result);
                return;
            }
            TranslatorOptions options = new TranslatorOptions.Builder()
                .setSourceLanguage(TranslateLanguage.fromLanguageTag(sourceCode))
                .setTargetLanguage(TranslateLanguage.fromLanguageTag(target))
                .build();
            Translator translator = Translation.getClient(options);
            translator.downloadModelIfNeeded(new DownloadConditions.Builder().build())
                .continueWithTask(task -> {
                    if (!task.isSuccessful()) throw task.getException();
                    return translator.translate(text);
                })
                .addOnSuccessListener(translated -> {
                    translator.close();
                    JSObject result = new JSObject();
                    result.put("text", translated);
                    result.put("source", sourceCode);
                    result.put("target", target);
                    call.resolve(result);
                })
                .addOnFailureListener(error -> {
                    translator.close();
                    call.reject("Offline translation failed. Download both language models while online first.", error);
                });
        }).addOnFailureListener(error -> call.reject("Could not identify the source language.", error));
    }

    @PluginMethod
    public void translateOnline(PluginCall call) {
        JSONObject request = call.getData();
        JSONArray rawBlocks = request.optJSONArray("blocks");
        String source = request.optString("sourceLang", "en");
        String target = request.optString("targetLang", "fa");
        if (!source.matches("(?i)^(auto|[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?)$")
            || !target.matches("(?i)^(auto|[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})?)$")) {
            call.reject("Invalid source or target language.");
            return;
        }
        if (rawBlocks == null || rawBlocks.length() == 0 || rawBlocks.length() > 250) {
            call.reject("Invalid number of segments.");
            return;
        }
        executor.execute(() -> {
            try {
                List<JSONObject> blocks = new ArrayList<>();
                Set<String> ids = new HashSet<>();
                int characterCount = 0;
                for (int index = 0; index < rawBlocks.length(); index++) {
                    JSONObject raw = rawBlocks.optJSONObject(index);
                    if (raw == null) throw new IllegalArgumentException("Invalid segment.");
                    String id = raw.optString("id", Integer.toString(index));
                    String text = normalizeTranslationText(raw.optString("text", ""));
                    String category = raw.optString("category", "paragraph");
                    if (id.isEmpty() || id.length() > 80 || !ids.add(id) || text.isEmpty()
                        || !(category.equals("paragraph") || category.equals("selection"))) {
                        throw new IllegalArgumentException("Invalid segment id or text.");
                    }
                    characterCount += text.length();
                    if (characterCount > 30000) throw new IllegalArgumentException("Page text is too long for one request.");
                    JSONObject block = new JSONObject();
                    block.put("id", id);
                    block.put("category", category);
                    block.put("text", text);
                    blocks.add(block);
                }
                String nonce = java.util.UUID.randomUUID().toString().replace("-", "").substring(0, 10).toUpperCase(Locale.ROOT);
                StringBuilder markedText = new StringBuilder();
                for (int index = 0; index < blocks.size(); index++) {
                    if (index > 0) markedText.append("\n\n");
                    markedText.append("MORIO").append(nonce).append("BLOCKSTART").append(index).append("XQ\n")
                        .append(blocks.get(index).getString("text"))
                        .append("\nMORIO").append(nonce).append("BLOCKEND").append(index).append("XQ");
                }
                String[] translated = requestGoogleTranslation(markedText.toString(), source, target);
                List<String> translatedBlocks = new ArrayList<>();
                int cursor = 0;
                boolean markersPreserved = true;
                for (int index = 0; index < blocks.size(); index++) {
                    String startMarker = "MORIO" + nonce + "BLOCKSTART" + index + "XQ";
                    String endMarker = "MORIO" + nonce + "BLOCKEND" + index + "XQ";
                    int start = translated[0].indexOf(startMarker, cursor);
                    int end = start < 0 ? -1 : translated[0].indexOf(endMarker, start + startMarker.length());
                    if (start < 0 || end < 0) {
                        markersPreserved = false;
                        break;
                    }
                    cursor = end + endMarker.length();
                    translatedBlocks.add(translated[0].substring(start + startMarker.length(), end).trim());
                }
                if (!markersPreserved) {
                    String withoutMarkers = translated[0].replaceAll("MORIO\\w*BLOCK(?:START|END)\\d+XQ", "");
                    String[] paragraphs = withoutMarkers.split("\\n\\s*\\n");
                    translatedBlocks.clear();
                    for (String paragraph : paragraphs) if (!paragraph.trim().isEmpty()) translatedBlocks.add(paragraph.trim());
                    if (translatedBlocks.size() != blocks.size()) throw new IllegalStateException("Translation is incomplete.");
                }
                JSArray outputBlocks = new JSArray();
                for (int index = 0; index < blocks.size(); index++) {
                    JSONObject block = blocks.get(index);
                    JSObject output = new JSObject();
                    output.put("id", block.getString("id"));
                    output.put("category", block.getString("category"));
                    output.put("text", translatedBlocks.get(index));
                    outputBlocks.put(output);
                }
                JSObject result = new JSObject();
                result.put("ok", true);
                result.put("blocks", outputBlocks);
                if (translated[1] != null) result.put("detected", translated[1]);
                call.resolve(result);
            } catch (Exception error) {
                call.reject(error.getMessage() == null ? "Translation is unavailable." : error.getMessage(), error);
            }
        });
    }

    @PluginMethod
    public void getPiperVoices(PluginCall call) {
        executor.execute(() -> {
            try {
                JSONObject manifest = readPiperManifest();
                List<JSONObject> voices = new ArrayList<>();
                Iterator<String> keys = manifest.keys();
                while (keys.hasNext()) {
                    String id = keys.next();
                    JSONObject voice = manifest.optJSONObject(id);
                    if (voice == null || !id.matches("[A-Za-z0-9_-]{1,100}")) continue;
                    JSONObject language = voice.optJSONObject("language");
                    JSONObject files = voice.optJSONObject("files");
                    if (language == null || files == null) continue;
                    String locale = language.optString("code", "");
                    String code = language.optString("family", locale.split("_", 2)[0]).toLowerCase(Locale.ROOT);
                    String model = findFile(files, ".onnx");
                    String config = findFile(files, ".onnx.json");
                    if (!code.matches("[a-z]{2,3}") || model == null || config == null) continue;
                    JSONObject entry = new JSONObject();
                    entry.put("id", id);
                    entry.put("code", code);
                    entry.put("locale", locale);
                    entry.put("languageName", language.optString("name_english", code.toUpperCase(Locale.ROOT)));
                    entry.put("name", voice.optString("name", id));
                    entry.put("quality", voice.optString("quality", "unknown"));
                    entry.put("installed", isVoiceInstalled(id, model, config));
                    entry.put("modelPath", model);
                    entry.put("configPath", config);
                    voices.add(entry);
                }
                Collections.sort(voices, Comparator.comparing((JSONObject v) -> v.optString("code")).thenComparing(v -> v.optString("id")));
                JSArray result = new JSArray();
                for (JSONObject voice : voices) {
                    JSObject item = new JSObject();
                    item.put("id", voice.getString("id"));
                    item.put("code", voice.getString("code"));
                    item.put("locale", voice.getString("locale"));
                    item.put("languageName", voice.getString("languageName"));
                    item.put("name", voice.getString("name"));
                    item.put("quality", voice.getString("quality"));
                    item.put("installed", voice.getBoolean("installed"));
                    result.put(item);
                }
                JSObject response = new JSObject();
                response.put("voices", result);
                call.resolve(response);
            } catch (Exception error) {
                call.reject("Could not load the Piper voice catalog.", error);
            }
        });
    }

    @PluginMethod
    public void downloadPiperVoice(PluginCall call) {
        String voiceId = call.getString("voiceId", "");
        if (!voiceId.matches("[A-Za-z0-9_-]{1,100}")) {
            call.reject("Invalid voice selection.");
            return;
        }
        executor.execute(() -> {
            try {
                JSONObject voice = readPiperManifest().optJSONObject(voiceId);
                if (voice == null) throw new IllegalArgumentException("No voice is available for this selection.");
                JSONObject files = voice.optJSONObject("files");
                String model = findFile(files, ".onnx");
                String config = findFile(files, ".onnx.json");
                if (model == null || config == null) throw new IllegalArgumentException("This voice is missing required model files.");
                File directory = new File(getContext().getFilesDir(), "offline-translation/piper/" + voiceId);
                downloadPiperFile(voiceId, model);
                downloadPiperFile(voiceId, config);
                createTokensFile(voiceId, config, directory);
                call.resolve();
            } catch (Exception error) {
                call.reject("Could not download the Piper voice.", error);
            }
        });
    }

    @PluginMethod
    public void synthesizeSpeech(PluginCall call) {
        String text = call.getString("text", "");
        String language = call.getString("language", "").toLowerCase(Locale.ROOT);
        String voiceId = call.getString("voiceId", "");
        double speed = call.getDouble("speed", 1.0);
        if (text.trim().isEmpty() || text.length() > 12000 || !language.matches("[a-z]{2,3}") || !Double.isFinite(speed) || speed < 0.5 || speed > 2.0) {
            call.reject("Speech request is invalid.");
            return;
        }
        executor.execute(() -> {
            OfflineTts tts = null;
            try {
                JSONObject voice = resolveVoice(language, voiceId);
                String id = voice.getString("id");
                File directory = new File(getContext().getFilesDir(), "offline-translation/piper/" + id);
                String modelName = new File(voice.getString("modelPath")).getName();
                File modelFile = new File(directory, modelName);
                File tokensFile = new File(directory, "tokens.txt");
                if (!modelFile.isFile() || !tokensFile.isFile()) {
                    call.reject("Download this Piper voice before using it offline.");
                    return;
                }
                OfflineTtsVitsModelConfig vits = new OfflineTtsVitsModelConfig();
                vits.setModel(modelFile.getAbsolutePath());
                vits.setTokens(tokensFile.getAbsolutePath());
                OfflineTtsModelConfig model = new OfflineTtsModelConfig();
                model.setVits(vits);
                model.setNumThreads(Math.max(1, Math.min(4, Runtime.getRuntime().availableProcessors() - 1)));
                OfflineTtsConfig config = new OfflineTtsConfig();
                config.setModel(model);
                tts = new OfflineTts(null, config);
                GeneratedAudio audio = tts.generate(text, 0, (float) speed);
                byte[] wav = toWav(audio.getSamples(), audio.getSampleRate());
                JSObject result = new JSObject();
                result.put("audioBase64", Base64.encodeToString(wav, Base64.NO_WRAP));
                result.put("mimeType", "audio/wav");
                call.resolve(result);
            } catch (Exception error) {
                call.reject("Piper speech synthesis failed.", error);
            } finally {
                if (tts != null) tts.release();
            }
        });
    }

    private String[] requestGoogleTranslation(String text, String source, String target) throws Exception {
        String form = "client=gtx&sl=" + URLEncoder.encode(source, "UTF-8")
            + "&tl=" + URLEncoder.encode(target, "UTF-8")
            + "&dt=t&q=" + URLEncoder.encode(text, "UTF-8");
        HttpURLConnection connection = (HttpURLConnection) new URL("https://translate.googleapis.com/translate_a/single").openConnection();
        connection.setRequestMethod("POST");
        connection.setConnectTimeout(20000);
        connection.setReadTimeout(20000);
        connection.setDoOutput(true);
        connection.setRequestProperty("Content-Type", "application/x-www-form-urlencoded;charset=UTF-8");
        try (OutputStream output = connection.getOutputStream()) {
            output.write(form.getBytes(StandardCharsets.UTF_8));
        }
        int status = connection.getResponseCode();
        InputStream stream = status >= 200 && status < 300 ? connection.getInputStream() : connection.getErrorStream();
        if (stream == null) throw new IllegalStateException("Google Translate is unavailable.");
        StringBuilder responseText = new StringBuilder();
        try (InputStream input = new BufferedInputStream(stream)) {
            byte[] buffer = new byte[8192];
            int count;
            while ((count = input.read(buffer)) != -1) responseText.append(new String(buffer, 0, count, StandardCharsets.UTF_8));
        } finally {
            connection.disconnect();
        }
        if (status < 200 || status >= 300) throw new IllegalStateException("Google Translate is unavailable.");
        JSONArray payload = new JSONArray(responseText.toString());
        JSONArray segments = payload.optJSONArray(0);
        if (segments == null) throw new IllegalStateException("Google Translate returned an empty response.");
        StringBuilder translated = new StringBuilder();
        for (int index = 0; index < segments.length(); index++) {
            JSONArray segment = segments.optJSONArray(index);
            if (segment != null) translated.append(segment.optString(0, ""));
        }
        String result = translated.toString().trim();
        if (result.isEmpty()) throw new IllegalStateException("Google Translate returned an empty response.");
        String detected = payload.length() > 2 && !payload.isNull(2) ? payload.optString(2, null) : null;
        return new String[] { result, detected };
    }

    private String normalizeTranslationText(String text) {
        return java.text.Normalizer.normalize(text, java.text.Normalizer.Form.NFKC)
            .replace('ي', 'ی').replace('ى', 'ی').replace('ك', 'ک').replace("ـ", "").trim();
    }

    private boolean isSupportedLanguage(String code) {
        for (String supported : LANGUAGE_CODES) {
            if (supported.equals(code) && !code.equals("ku") && !code.equals("az")) return true;
        }
        return false;
    }

    private JSONObject readPiperManifest() throws Exception {
        File file = new File(getContext().getFilesDir(), "offline-translation/piper/voices.json");
        if (!file.isFile() || file.length() == 0) downloadFile(PIPER_MANIFEST_URL, file, null, 50_000_000L);
        return new JSONObject(new String(java.nio.file.Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
    }

    private String findFile(JSONObject files, String suffix) {
        if (files == null) return null;
        Iterator<String> keys = files.keys();
        while (keys.hasNext()) {
            String path = keys.next();
            if (path.endsWith(suffix) && safeRelativePath(path)) return path;
        }
        return null;
    }

    private boolean safeRelativePath(String path) {
        if (path == null || path.startsWith("/") || path.contains("\\")) return false;
        for (String part : path.split("/")) if (part.equals("..") || part.isEmpty()) return false;
        return true;
    }

    private File voiceFile(String voiceId, String modelPath) {
        return new File(new File(getContext().getFilesDir(), "offline-translation/piper/" + voiceId), new File(modelPath).getName());
    }

    private boolean isVoiceInstalled(String voiceId, String model, String config) {
        return voiceFile(voiceId, model).isFile() && voiceFile(voiceId, config).isFile() && new File(voiceFile(voiceId, config).getParentFile(), "tokens.txt").isFile();
    }

    private void downloadPiperFile(String voiceId, String relativePath) throws Exception {
        if (!safeRelativePath(relativePath)) throw new IllegalArgumentException("Invalid voice file path.");
        String encoded = URLEncoder.encode(relativePath, "UTF-8").replace("+", "%20").replace("%2F", "/");
        String url = PIPER_FILES_URL + encoded;
        downloadFile(url, voiceFile(voiceId, relativePath), (done, total) -> {
            JSObject progress = new JSObject();
            progress.put("language", "piper:" + voiceId);
            progress.put("downloaded", done);
            progress.put("total", total);
            notifyListeners("offlineDownloadProgress", progress);
        }, 1_000_000_000L);
    }

    private void downloadFile(String address, File destination, Progress progress, long maxBytes) throws Exception {
        if (destination.isFile() && destination.length() > 0) return;
        File parent = destination.getParentFile();
        if (!parent.exists() && !parent.mkdirs()) throw new IllegalStateException("Could not create model directory.");
        File partial = new File(parent, destination.getName() + ".part");
        HttpURLConnection connection = (HttpURLConnection) new URL(address).openConnection();
        connection.setConnectTimeout(20000);
        connection.setReadTimeout(60000);
        connection.setRequestProperty("User-Agent", "MorioBook/1.0 Android");
        long total = connection.getContentLengthLong();
        if (total > maxBytes) throw new IllegalArgumentException("The downloaded file exceeds the allowed size.");
        long downloaded = 0;
        try (InputStream input = new BufferedInputStream(connection.getInputStream()); OutputStream output = new FileOutputStream(partial)) {
            byte[] buffer = new byte[65536];
            int count;
            while ((count = input.read(buffer)) != -1) {
                downloaded += count;
                if (downloaded > maxBytes) throw new IllegalArgumentException("The downloaded file exceeds the allowed size.");
                output.write(buffer, 0, count);
                if (progress != null) progress.update(downloaded, total);
            }
        } catch (Exception error) {
            partial.delete();
            throw error;
        } finally {
            connection.disconnect();
        }
        if (!partial.renameTo(destination)) {
            partial.delete();
            throw new IllegalStateException("Could not finalize the downloaded model.");
        }
    }

    private void createTokensFile(String voiceId, String configPath, File directory) throws Exception {
        File configFile = voiceFile(voiceId, configPath);
        JSONObject config = new JSONObject(new String(java.nio.file.Files.readAllBytes(configFile.toPath()), StandardCharsets.UTF_8));
        JSONObject phonemes = config.optJSONObject("phoneme_id_map");
        if (phonemes == null) throw new IllegalArgumentException("Piper model is missing its phoneme table.");
        Map<Integer, String> tokens = new HashMap<>();
        Iterator<String> keys = phonemes.keys();
        while (keys.hasNext()) {
            String token = keys.next();
            JSONArray ids = phonemes.optJSONArray(token);
            if (ids == null || ids.length() == 0) continue;
            int tokenId = ids.optInt(0, -1);
            if (tokenId >= 0) tokens.put(tokenId, token);
        }
        List<Integer> ids = new ArrayList<>(tokens.keySet());
        Collections.sort(ids);
        StringBuilder content = new StringBuilder();
        for (Integer id : ids) content.append(tokens.get(id)).append(' ').append(id).append('\n');
        File tokenFile = new File(directory, "tokens.txt");
        try (FileOutputStream output = new FileOutputStream(tokenFile)) {
            output.write(content.toString().getBytes(StandardCharsets.UTF_8));
        }
    }

    private JSONObject resolveVoice(String language, String requestedId) throws Exception {
        JSONObject manifest = readPiperManifest();
        List<JSONObject> voices = new ArrayList<>();
        Iterator<String> keys = manifest.keys();
        while (keys.hasNext()) {
            String id = keys.next();
            JSONObject voice = manifest.optJSONObject(id);
            if (voice == null) continue;
            JSONObject languageData = voice.optJSONObject("language");
            JSONObject files = voice.optJSONObject("files");
            if (languageData == null || files == null) continue;
            String code = languageData.optString("family", languageData.optString("code", "").split("_", 2)[0]).toLowerCase(Locale.ROOT);
            String model = findFile(files, ".onnx");
            String config = findFile(files, ".onnx.json");
            if (code.equals(language) && model != null && config != null) {
                JSONObject result = new JSONObject();
                result.put("id", id);
                result.put("modelPath", model);
                result.put("configPath", config);
                voices.add(result);
            }
        }
        if (!requestedId.isEmpty()) {
            for (JSONObject voice : voices) if (voice.optString("id").equals(requestedId)) return voice;
            throw new IllegalArgumentException("Selected Piper voice does not match the requested language.");
        }
        if (voices.isEmpty()) throw new IllegalArgumentException("No Piper voice is available for this language.");
        for (JSONObject voice : voices) {
            if (isVoiceInstalled(voice.getString("id"), voice.getString("modelPath"), voice.getString("configPath"))) return voice;
        }
        return voices.get(0);
    }

    private byte[] toWav(float[] samples, int sampleRate) throws Exception {
        if (samples == null || samples.length == 0 || sampleRate <= 0) throw new IllegalArgumentException("Piper returned empty audio.");
        if (samples.length > 32_000_000) throw new IllegalArgumentException("Speech output is too long.");
        int dataLength = samples.length * 2;
        ByteBuffer buffer = ByteBuffer.allocate(44 + dataLength).order(ByteOrder.LITTLE_ENDIAN);
        buffer.put("RIFF".getBytes(StandardCharsets.US_ASCII));
        buffer.putInt(36 + dataLength);
        buffer.put("WAVEfmt ".getBytes(StandardCharsets.US_ASCII));
        buffer.putInt(16);
        buffer.putShort((short) 1);
        buffer.putShort((short) 1);
        buffer.putInt(sampleRate);
        buffer.putInt(sampleRate * 2);
        buffer.putShort((short) 2);
        buffer.putShort((short) 16);
        buffer.put("data".getBytes(StandardCharsets.US_ASCII));
        buffer.putInt(dataLength);
        for (float sample : samples) {
            float bounded = Math.max(-1.0f, Math.min(1.0f, sample));
            buffer.putShort((short) Math.round(bounded * 32767.0f));
        }
        return buffer.array();
    }

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }

    private interface Progress {
        void update(long downloaded, long total);
    }
}
