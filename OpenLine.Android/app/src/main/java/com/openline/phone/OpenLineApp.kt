package com.openline.phone

import android.app.Application
import com.google.firebase.FirebaseApp
import com.openline.phone.sync.OpenLineRepository
import com.openline.phone.sync.RingService

class OpenLineApp : Application() {
    lateinit var repository: OpenLineRepository
        private set

    var firebaseReady: Boolean = false
        private set

    override fun onCreate() {
        super.onCreate()
        instance = this
        firebaseReady = initFirebase()
        repository = OpenLineRepository(this)
        if (repository.session.listeningEnabled && repository.session.hasAccess()) {
            RingService.start(this)
        }
    }

    private fun initFirebase(): Boolean {
        val appId = resources.getIdentifier("google_app_id", "string", packageName)
        if (appId == 0) return false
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
