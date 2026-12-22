package com.lukevo.openline

import android.app.Application
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.lukevo.openline.data.FirebaseClientConfig
import com.lukevo.openline.data.isComplete
import com.lukevo.openline.sync.OpenLineRepository
import com.lukevo.openline.sync.RingService

class OpenLineApp : Application() {
    lateinit var repository: OpenLineRepository
        private set

    @Volatile
    var firebaseReady: Boolean = false
        private set

    override fun onCreate() {
        super.onCreate()
        instance = this
        repository = OpenLineRepository(this)
        repository.alerts.createChannels()
        if (repository.session.hasAccess()) repository.session.alertsSince()
        firebaseReady = startFirebase(repository.session.loadFirebase())
        if (repository.session.listeningEnabled && repository.session.hasAccess() && !repository.session.androidWakePush) {
            RingService.start(this)
        }
    }

    fun applyFirebase(config: FirebaseClientConfig?): Boolean {
        if (config != null && config.isComplete()) {
            repository.session.saveFirebase(config)
            firebaseReady = startFirebase(config)
            return firebaseReady
        }
        repository.session.clearFirebase()
        if (!firebaseReady) {
            firebaseReady = startFirebase(null)
        }
        return firebaseReady
    }

    private fun startFirebase(config: FirebaseClientConfig?): Boolean {
        if (config != null && config.isComplete()) {
            val options = FirebaseOptions.Builder()
                .setApplicationId(config.applicationId.orEmpty().trim())
                .setApiKey(config.apiKey.orEmpty().trim())
                .setProjectId(config.projectId.orEmpty().trim())
                .setGcmSenderId(config.gcmSenderId.orEmpty().trim())
                .build()
            return try {
                val existing = FirebaseApp.getApps(this).firstOrNull()
                if (existing != null) {
                    val same = existing.options.applicationId == options.applicationId &&
                        existing.options.gcmSenderId == options.gcmSenderId &&
                        existing.options.apiKey == options.apiKey &&
                        existing.options.projectId == options.projectId
                    if (same) return true
                    existing.delete()
                }
                FirebaseApp.initializeApp(this, options)
                FirebaseApp.getApps(this).isNotEmpty()
            } catch (_: Exception) {
                false
            }
        }
        val appId = resources.getIdentifier("google_app_id", "string", packageName)
        if (appId == 0) return FirebaseApp.getApps(this).isNotEmpty()
        return try {
            if (FirebaseApp.getApps(this).isEmpty()) {
                FirebaseApp.initializeApp(this)
            }
            FirebaseApp.getApps(this).isNotEmpty()
        } catch (_: Exception) {
            false
        }
    }

    companion object {
        lateinit var instance: OpenLineApp
            private set
    }
}
