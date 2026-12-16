package com.lukevo.openline.fcm

import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.lukevo.openline.OpenLineApp
import kotlinx.coroutines.launch

class VoiceFirebaseService : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        val app = application as? OpenLineApp ?: return
        app.repository.voice.handleRemoteMessage(message.data)
    }

    override fun onNewToken(token: String) {
        val app = application as? OpenLineApp ?: return
        app.repository.voice.onFcmToken(token)
        app.repository.scope.launch { app.repository.ensureVoice() }
    }
}
