package com.openline.phone.data

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

class SessionStore(context: Context) {
    private val prefs: SharedPreferences = create(context.applicationContext)

    var apiBaseUrl: String
        get() = prefs.getString(KEY_BASE, DEFAULT_BASE)?.trimEnd('/')?.ifBlank { DEFAULT_BASE } ?: DEFAULT_BASE
        set(value) = edit { putString(KEY_BASE, value.trim().trimEnd('/').ifBlank { DEFAULT_BASE }) }

    var accessClientId: String
        get() = prefs.getString(KEY_ID, "") ?: ""
        set(value) = edit { putString(KEY_ID, value.trim()) }

    var accessClientSecret: String
        get() = prefs.getString(KEY_SECRET, "") ?: ""
        set(value) = edit { putString(KEY_SECRET, value.trim()) }

    var clientId: String?
        get() = prefs.getString(KEY_CLIENT_ID, null)
        set(value) = edit { if (value.isNullOrBlank()) remove(KEY_CLIENT_ID) else putString(KEY_CLIENT_ID, value) }

    var clientIdentity: String?
        get() = prefs.getString(KEY_IDENTITY, null)
        set(value) = edit { if (value.isNullOrBlank()) remove(KEY_IDENTITY) else putString(KEY_IDENTITY, value) }

    var since: String
        get() = prefs.getString(KEY_SINCE, EPOCH) ?: EPOCH
        set(value) = edit { putString(KEY_SINCE, value) }

    var listeningEnabled: Boolean
        get() = prefs.getBoolean(KEY_LISTENING, false)
        set(value) = edit { putBoolean(KEY_LISTENING, value) }

    fun hasAccess(): Boolean = accessClientId.isNotBlank() && accessClientSecret.isNotBlank()

    fun saveAccess(baseUrl: String, clientIdHeader: String, clientSecret: String) {
        val previous = accessClientId
        val previousBase = apiBaseUrl
        apiBaseUrl = baseUrl
        accessClientId = clientIdHeader
        accessClientSecret = clientSecret
        if (previous != accessClientId || previousBase != apiBaseUrl) {
            clearDevice()
            since = EPOCH
        }
    }

    fun clearDevice() {
        clientId = null
        clientIdentity = null
    }

    private fun edit(block: SharedPreferences.Editor.() -> Unit) {
        prefs.edit().apply(block).apply()
    }

    companion object {
        const val DEFAULT_BASE = "https://openline.lukevo.com"
        const val EPOCH = "1970-01-01T00:00:00.000Z"

        private const val FILE = "openline.session"
        private const val KEY_BASE = "apiBaseUrl"
        private const val KEY_ID = "accessClientId"
        private const val KEY_SECRET = "accessClientSecret"
        private const val KEY_CLIENT_ID = "clientId"
        private const val KEY_IDENTITY = "clientIdentity"
        private const val KEY_SINCE = "since"
        private const val KEY_LISTENING = "listening"

        private fun create(context: Context): SharedPreferences {
            val masterKey = MasterKey.Builder(context)
                .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
                .build()
            return EncryptedSharedPreferences.create(
                context,
                FILE,
                masterKey,
                EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
                EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
            )
        }
    }
}
