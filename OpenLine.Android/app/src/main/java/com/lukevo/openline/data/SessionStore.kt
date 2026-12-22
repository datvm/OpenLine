package com.lukevo.openline.data

import android.content.Context
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.lukevo.openline.sync.AlertPrefs
import java.time.Instant

class SessionStore(context: Context) {
    private val prefs: SharedPreferences = create(context.applicationContext)

    var apiBaseUrl: String
        get() = prefs.getString(KEY_BASE, DEFAULT_BASE)?.trimEnd('/')?.ifBlank { DEFAULT_BASE } ?: DEFAULT_BASE
        set(value) = edit { putString(KEY_BASE, value.trim().trimEnd('/').ifBlank { DEFAULT_BASE }) }

    var appToken: String
        get() = prefs.getString(KEY_APP_TOKEN, "") ?: ""
        set(value) = edit { putString(KEY_APP_TOKEN, value.trim()) }

    var accessClientId: String
        get() = prefs.getString(KEY_ID, "") ?: ""
        set(value) = edit { putString(KEY_ID, value.trim()) }

    var accessClientSecret: String
        get() = prefs.getString(KEY_SECRET, "") ?: ""
        set(value) = edit { putString(KEY_SECRET, value.trim()) }

    var pendingLoginState: String
        get() = prefs.getString(KEY_PENDING_STATE, "") ?: ""
        set(value) = edit { putString(KEY_PENDING_STATE, value) }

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

    /** Worker can send high-priority FCM, so the always-on poll notification is not required. */
    var androidWakePush: Boolean
        get() = prefs.getBoolean(KEY_WAKE_PUSH, false)
        set(value) = edit { putBoolean(KEY_WAKE_PUSH, value) }

    var alertPrefs: AlertPrefs
        get() = AlertPrefs(
            notifySms = prefs.getBoolean(KEY_NOTIFY_SMS, true),
            notifyCalls = prefs.getBoolean(KEY_NOTIFY_CALLS, true),
            doNotRing = prefs.getBoolean(KEY_DO_NOT_RING, false),
        )
        set(value) = edit {
            putBoolean(KEY_NOTIFY_SMS, value.notifySms)
            putBoolean(KEY_NOTIFY_CALLS, value.notifyCalls)
            putBoolean(KEY_DO_NOT_RING, value.doNotRing)
        }

    /** Events before this predate the sign-in (or this feature) and are never announced. */
    fun alertsSince(): Instant {
        prefs.getString(KEY_ALERTS_SINCE, null)?.let { return Instant.parse(it) }
        val start = Instant.now().minusSeconds(60)
        edit { putString(KEY_ALERTS_SINCE, start.toString()) }
        return start
    }

    var lastFromE164: String?
        get() = prefs.getString(KEY_FROM, null)
        set(value) = edit { if (value.isNullOrBlank()) remove(KEY_FROM) else putString(KEY_FROM, value) }

    fun loadFirebase(): FirebaseClientConfig? {
        val applicationId = prefs.getString(KEY_FIREBASE_APP_ID, null)
        val apiKey = prefs.getString(KEY_FIREBASE_API_KEY, null)
        val projectId = prefs.getString(KEY_FIREBASE_PROJECT, null)
        val gcmSenderId = prefs.getString(KEY_FIREBASE_SENDER, null)
        val config = FirebaseClientConfig(applicationId, apiKey, projectId, gcmSenderId)
        return config.takeIf { it.isComplete() }
    }

    fun saveFirebase(config: FirebaseClientConfig) {
        edit {
            putString(KEY_FIREBASE_APP_ID, config.applicationId)
            putString(KEY_FIREBASE_API_KEY, config.apiKey)
            putString(KEY_FIREBASE_PROJECT, config.projectId)
            putString(KEY_FIREBASE_SENDER, config.gcmSenderId)
        }
    }

    fun clearFirebase() {
        edit {
            remove(KEY_FIREBASE_APP_ID)
            remove(KEY_FIREBASE_API_KEY)
            remove(KEY_FIREBASE_PROJECT)
            remove(KEY_FIREBASE_SENDER)
        }
    }

    fun hasAccess(): Boolean =
        appToken.isNotBlank() || (accessClientId.isNotBlank() && accessClientSecret.isNotBlank())

    fun saveAccess(baseUrl: String, clientIdHeader: String, clientSecret: String) {
        val previous = accessClientId
        val previousBase = apiBaseUrl
        apiBaseUrl = baseUrl
        accessClientId = clientIdHeader
        accessClientSecret = clientSecret
        pendingLoginState = ""
        if (previous != accessClientId || previousBase != apiBaseUrl) {
            clearDevice()
            since = EPOCH
        }
    }

    fun savePasskeyLogin(baseUrl: String, token: String, accessId: String, accessSecret: String) {
        val previousToken = appToken
        val previousBase = apiBaseUrl
        apiBaseUrl = baseUrl
        appToken = token
        pendingLoginState = ""
        if (accessId.isNotBlank() && accessSecret.isNotBlank()) {
            accessClientId = accessId
            accessClientSecret = accessSecret
        }
        if (previousToken != appToken || previousBase != apiBaseUrl) {
            clearDevice()
            since = EPOCH
        }
    }

    fun clearSession() {
        appToken = ""
        accessClientId = ""
        accessClientSecret = ""
        pendingLoginState = ""
        listeningEnabled = false
        androidWakePush = false
        since = EPOCH
        edit { remove(KEY_ALERTS_SINCE) }
        clearFirebase()
        clearDevice()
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
        private const val KEY_APP_TOKEN = "appToken"
        private const val KEY_ID = "accessClientId"
        private const val KEY_SECRET = "accessClientSecret"
        private const val KEY_PENDING_STATE = "pendingLoginState"
        private const val KEY_CLIENT_ID = "clientId"
        private const val KEY_IDENTITY = "clientIdentity"
        private const val KEY_SINCE = "since"
        private const val KEY_LISTENING = "listening"
        private const val KEY_WAKE_PUSH = "androidWakePush"
        private const val KEY_NOTIFY_SMS = "notifySms"
        private const val KEY_NOTIFY_CALLS = "notifyCalls"
        private const val KEY_DO_NOT_RING = "doNotRing"
        private const val KEY_ALERTS_SINCE = "alertsSince"
        private const val KEY_FROM = "lastFromE164"
        private const val KEY_FIREBASE_APP_ID = "firebaseApplicationId"
        private const val KEY_FIREBASE_API_KEY = "firebaseApiKey"
        private const val KEY_FIREBASE_PROJECT = "firebaseProjectId"
        private const val KEY_FIREBASE_SENDER = "firebaseGcmSenderId"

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
