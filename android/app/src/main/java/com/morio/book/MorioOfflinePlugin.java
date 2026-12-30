package com.morio.book;

import android.graphics.Color;
import android.os.Build;
import android.view.View;
import android.view.Window;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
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
import java.io.BufferedInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(name = "MorioOffline")
public class MorioOfflinePlugin extends Plugin {
    private static final String[] LANGUAGE_CODES = {"en", "fa", "ar", "tr", "fr", "de", "es", "ru", "zh", "ja", "ko", "it", "pt", "hi", "ur", "ku", "az", "nl", "pl"};
    private static final String[] LANGUAGE_NAMES = {"English", "Persian", "Arabic", "Turkish", "French", "German", "Spanish", "Russian", "Chinese", "Japanese", "Korean", "Italian", "Portuguese", "Hindi", "Urdu", "Kurdish", "Azerbaijani", "Dutch", "Polish"};
    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void setSystemBarTheme(PluginCall call) {
        boolean dark = call.getBoolean("dark", false);
        getActivity().runOnUiThread(() -> {
            Window window = getActivity().getWindow();
            View decor = window.getDecorView();
            // Draw the web view behind the system bars so the app can paint its own
            // gradient navigation bar instead of a flat colour.
            WindowCompat.setDecorFitsSystemWindows(window, false);
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
                window.setStatusBarColor(Color.parseColor(dark ? "#08253f" : "#1688e8"));
            }
            window.setNavigationBarColor(Color.TRANSPARENT);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                window.setNavigationBarContrastEnforced(false);
            }
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, decor);
            controller.setAppearanceLightStatusBars(!dark);
            controller.setAppearanceLightNavigationBars(!dark);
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

    @Override
    protected void handleOnDestroy() {
        executor.shutdownNow();
        super.handleOnDestroy();
    }
}
