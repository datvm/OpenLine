package com.lukevo.openline.fcm

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.lukevo.openline.OpenLineApp
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull

class VoiceFirebaseService : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        val app = application as? OpenLineApp ?: return
        val data = message.data
        if (data.containsKey("twi_message_type")) {
            app.repository.voice.handleRemoteMessage(data)
            return
        }
        val sync = app.repository.handlePushMessage(data)
        // FCM may freeze the process once this returns, before a missed call is posted.
        runBlocking { withTimeoutOrNull(SYNC_WAIT_MS) { sync.join() } }
    }

    override fun onNewToken(token: String) {
        val app = application as? OpenLineApp ?: return
        app.repository.voice.onFcmToken(token)
        app.repository.scope.launch {
            app.repository.registerFcmToken(token)
            app.repository.ensureVoice()
        }
    }

    private companion object {
        const val SYNC_WAIT_MS = 8_000L
    }
}
