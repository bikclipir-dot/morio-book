package com.morio.book

import android.app.Activity
import android.graphics.Color
import android.os.Build
import android.view.View
import android.view.Window
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.core.view.WindowCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSArray
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.common.model.DownloadConditions
import com.google.mlkit.common.model.RemoteModelManager
import com.google.mlkit.nl.languageid.LanguageIdentification
import com.google.mlkit.nl.translate.TranslateLanguage
import com.google.mlkit.nl.translate.TranslateRemoteModel
import com.google.mlkit.nl.translate.Translation
import com.google.mlkit.nl.translate.TranslatorOptions
import java.util.Locale

/**
 * Android-only capabilities for Morio Book, registered from Rust via
 * `api.register_android_plugin("com.morio.book", "MorioAndroidPlugin")`.
 *
 * - Google ML Kit offline translation (same engine as the previous Capacitor plugin)
 * - Status/navigation bar colors for the shared theme
 * - Hardware back button forwarded to the React UI as the `android-back` event
 *
 * Installed into the generated project by `npm run tauri:android:setup`.
 */
@TauriPlugin
class MorioAndroidPlugin(private val activity: Activity) : Plugin(activity) {
    private val languageCodes = arrayOf(
        "en", "fa", "ar", "tr", "fr", "de", "es", "ru", "zh", "ja", "ko",
        "it", "pt", "hi", "ur", "ku", "az", "nl", "pl"
    )
    private val languageNames = arrayOf(
        "English", "Persian", "Arabic", "Turkish", "French", "German", "Spanish",
        "Russian", "Chinese", "Japanese", "Korean", "Italian", "Portuguese", "Hindi",
        "Urdu", "Kurdish", "Azerbaijani", "Dutch", "Polish"
    )

    init {
        val component = activity as? ComponentActivity
        if (component != null) {
            try {
                component.onBackPressedDispatcher.addCallback(component, object : OnBackPressedCallback(true) {
                    override fun handleOnBackPressed() {
                        trigger("android-back", JSObject())
                    }
                })
            } catch (_: Throwable) {
                // Leave the system back behavior untouched if the dispatcher is unavailable.
            }
        }
    }

    @Command
    fun setSystemBarTheme(invoke: Invoke) {
        val args = invoke.parseArgs(SystemBarArgs::class.java)
        activity.runOnUiThread {
            val window: Window = activity.window
            val decor: View = window.decorView
            WindowCompat.setDecorFitsSystemWindows(window, false)
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
                window.statusBarColor = Color.parseColor(if (args.dark) "#08253f" else "#1688e8")
            }
            window.navigationBarColor = Color.TRANSPARENT
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                window.isNavigationBarContrastEnforced = false
            }
            val controller = WindowCompat.getInsetsController(window, decor)
            controller.isAppearanceLightStatusBars = !args.dark
            controller.isAppearanceLightNavigationBars = !args.dark
            invoke.resolve()
        }
    }

    @Command
    fun exitApp(invoke: Invoke) {
        activity.runOnUiThread {
            activity.finish()
            invoke.resolve()
        }
    }

    @Command
    fun getOfflineLanguages(invoke: Invoke) {
        RemoteModelManager.getInstance().getDownloadedModels(TranslateRemoteModel::class.java)
            .addOnSuccessListener { models ->
                val installed = models.map { it.language }.toSet()
                val languages = JSArray()
                for (index in languageCodes.indices) {
                    val code = languageCodes[index]
                    val supported = code != "ku" && code != "az" && TranslateLanguage.fromLanguageTag(code) != null
                    val language = JSObject()
                    language.put("code", code)
                    language.put("name", languageNames[index])
                    language.put("installed", code == "en" || installed.contains(code))
                    language.put("downloadSize", if (code == "en") 0 else 30_000_000)
                    language.put("supported", supported)
                    language.put("builtin", code == "en")
                    languages.put(language)
                }
                val result = JSObject()
                result.put("languages", languages)
                invoke.resolve(result)
            }
            .addOnFailureListener { invoke.reject("Could not inspect downloaded language models.") }
    }

    @Command
    fun downloadOfflineLanguage(invoke: Invoke) {
        val args = invoke.parseArgs(DownloadArgs::class.java)
        val code = args.language.lowercase(Locale.ROOT)
        if (TranslateLanguage.fromLanguageTag(code) == null || !isSupported(code)) {
            invoke.reject("This language is not supported for offline translation.")
            return
        }
        val model = TranslateRemoteModel.Builder(code).build()
        RemoteModelManager.getInstance().download(model, DownloadConditions.Builder().build())
            .addOnSuccessListener { invoke.resolve() }
            .addOnFailureListener { invoke.reject("Could not download the translation model.") }
    }

    @Command
    fun translateOffline(invoke: Invoke) {
        val args = invoke.parseArgs(TranslateArgs::class.java)
        val text = args.text
        val source = (args.sourceLang ?: "auto").lowercase(Locale.ROOT)
        val target = (args.targetLang ?: "").lowercase(Locale.ROOT)
        if (text.isBlank() || text.length > 12000) {
            invoke.reject("Text must contain between 1 and 12000 characters.")
            return
        }
        if (TranslateLanguage.fromLanguageTag(target) == null || !isSupported(target)) {
            invoke.reject("This target language is not supported for offline translation.")
            return
        }
        val sourceTask = if (source == "auto" || source.isEmpty()) {
            LanguageIdentification.getClient().identifyLanguage(text)
        } else {
            Tasks.forResult(source)
        }
        sourceTask.addOnSuccessListener { detected ->
            val sourceCode = detected.lowercase(Locale.ROOT).split("-", limit = 2)[0]
            if (sourceCode == "und" || TranslateLanguage.fromLanguageTag(sourceCode) == null || !isSupported(sourceCode)) {
                invoke.reject("Could not identify a supported source language offline.")
                return@addOnSuccessListener
            }
            if (sourceCode == target) {
                val result = JSObject()
                result.put("text", text)
                result.put("source", sourceCode)
                result.put("target", target)
                invoke.resolve(result)
                return@addOnSuccessListener
            }
            val options = TranslatorOptions.Builder()
                .setSourceLanguage(TranslateLanguage.fromLanguageTag(sourceCode)!!)
                .setTargetLanguage(TranslateLanguage.fromLanguageTag(target)!!)
                .build()
            val translator = Translation.getClient(options)
            translator.downloadModelIfNeeded(DownloadConditions.Builder().build())
                .continueWithTask { task ->
                    if (!task.isSuccessful) throw task.exception ?: RuntimeException("Model download failed.")
                    translator.translate(text)
                }
                .addOnSuccessListener { translated ->
                    translator.close()
                    val result = JSObject()
                    result.put("text", translated)
                    result.put("source", sourceCode)
                    result.put("target", target)
                    invoke.resolve(result)
                }
                .addOnFailureListener {
                    translator.close()
                    invoke.reject("Offline translation failed. Download both language models while online first.")
                }
        }.addOnFailureListener { invoke.reject("Could not identify the source language.") }
    }

    private fun isSupported(code: String) = languageCodes.contains(code) && code != "ku" && code != "az"

    @InvokeArg
    class SystemBarArgs {
        var dark: Boolean = false
    }

    @InvokeArg
    class DownloadArgs {
        lateinit var language: String
    }

    @InvokeArg
    class TranslateArgs {
        lateinit var text: String
        var sourceLang: String? = null
        var targetLang: String? = null
    }
}
