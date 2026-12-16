package com.lukevo.openline.data

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Base64
import androidx.browser.customtabs.CustomTabsIntent
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.security.SecureRandom

object AppLogin {
    const val SCHEME = "openline"
    const val HOST = "auth"
    const val REDIRECT_URI = "openline://auth"
    const val TOKEN_PREFIX = "oln_"

    fun isCallback(uri: Uri): Boolean = isCallbackUrl(uri.toString())

    fun isCallbackUrl(url: String): Boolean {
        val parsed = parseUri(url) ?: return false
        return parsed.scheme == SCHEME && hostOf(parsed) == HOST
    }

    fun newState(): String {
        val bytes = ByteArray(24)
        SecureRandom().nextBytes(bytes)
        return Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    }

    fun loginUrl(apiBaseUrl: String, state: String): String {
        val base = apiBaseUrl.trim().trimEnd('/')
        val encoded = URLEncoder.encode(state, Charsets.UTF_8.name())
        return "$base/login/app?state=$encoded"
    }

    fun fallbackLoginUrl(apiBaseUrl: String, state: String): String {
        val base = apiBaseUrl.trim().trimEnd('/')
        val encoded = URLEncoder.encode(state, Charsets.UTF_8.name())
        return "$base/api/app-login?state=$encoded"
    }

    data class Callback(
        val token: String,
        val state: String,
        val accessClientId: String,
        val accessClientSecret: String,
        val error: String?,
    )

    fun parseCallback(uri: Uri): Callback? = parseCallbackUrl(uri.toString())

    fun parseCallbackUrl(url: String): Callback? {
        if (!isCallbackUrl(url)) return null
        val parsed = parseUri(url) ?: return null
        val query = parsed.rawQuery?.takeIf { it.isNotBlank() } ?: parsed.rawFragment.orEmpty()
        val params = queryParams(query)
        return Callback(
            token = params["token"].orEmpty().trim(),
            state = params["state"].orEmpty().trim(),
            accessClientId = params["access_id"].orEmpty().trim(),
            accessClientSecret = params["access_secret"].orEmpty().trim(),
            error = params["error"]?.trim()?.ifBlank { null },
        )
    }

    fun launch(context: Context, url: String): Boolean {
        val uri = Uri.parse(url)
        return try {
            CustomTabsIntent.Builder()
                .setShowTitle(true)
                .build()
                .launchUrl(context, uri)
            true
        } catch (_: Exception) {
            try {
                context.startActivity(
                    Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                )
                true
            } catch (_: Exception) {
                false
            }
        }
    }

    private fun parseUri(url: String): URI? = try {
        URI(url)
    } catch (_: Exception) {
        null
    }

    private fun hostOf(uri: URI): String? = uri.host ?: uri.authority

    private fun queryParams(query: String): Map<String, String> {
        if (query.isBlank()) return emptyMap()
        val out = linkedMapOf<String, String>()
        for (part in query.split("&")) {
            if (part.isBlank()) continue
            val eq = part.indexOf("=")
            val key = if (eq == -1) decode(part) else decode(part.substring(0, eq))
            val value = if (eq == -1) "" else decode(part.substring(eq + 1))
            if (key.isNotBlank() && !out.containsKey(key)) {
                out[key] = value
            }
        }
        return out
    }

    private fun decode(value: String): String = try {
        URLDecoder.decode(value, Charsets.UTF_8.name())
    } catch (_: Exception) {
        value
    }
}
