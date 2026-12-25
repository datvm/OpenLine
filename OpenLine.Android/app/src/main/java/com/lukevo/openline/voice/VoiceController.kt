package com.lukevo.openline.voice

import android.content.Context
import com.lukevo.openline.OpenLineApp
import com.lukevo.openline.data.OpenLineApi
import com.lukevo.openline.data.isComplete
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

data class VoiceUi(
    val registered: Boolean = false,
    val connected: Boolean = false,
    val calling: Boolean = false,
    val muted: Boolean = false,
    val speaker: Boolean = false,
    val peer: String? = null,
    val connectedAt: Long? = null,
    /** DTMF keys sent on the current call. */
    val digits: String = "",
    val error: String? = null,
)

/**
 * Household answer/hangup/voicemail still go through /api first.
 * Twilio FCM CallInvite stays on [TwilioVoiceMedia]. SignalWire uses SAT +
 * [SignalWireVoiceMedia] (no Twilio Voice SDK against SignalWire).
 */
class VoiceController(
    app: Context,
    private val api: OpenLineApi,
) {
    private val gate = Mutex()
    private val _ui = MutableStateFlow(VoiceUi())
    val ui: StateFlow<VoiceUi> = _ui

    var onCallEnded: (() -> Unit)? = null

    private var tokenAt: Long = 0
    private var provider: String = "twilio"

    private val twilio = TwilioVoiceMedia(
        app = app,
        publish = ::publish,
        onCallEnded = { onCallEnded?.invoke() },
        currentUi = { _ui.value },
    )
    private val signalwire = SignalWireVoiceMedia(
        app = app,
        publish = ::publish,
        onCallEnded = { onCallEnded?.invoke() },
        currentUi = { _ui.value },
    )
    private var media: VoiceMedia = twilio

    fun handleRemoteMessage(data: Map<String, String>): Boolean = twilio.handleRemoteMessage(data)

    fun onFcmToken(token: String) {
        twilio.onFcmToken(token)
        tokenAt = 0
    }

    suspend fun ensureRegistered(): Boolean = gate.withLock {
        val fresh = _ui.value.registered && System.currentTimeMillis() - tokenAt < TOKEN_REFRESH_MS
        if (fresh) return true
        val issued = api.voiceToken()
        if (issued == null || issued.token.isBlank()) {
            publish(_ui.value.copy(registered = false, error = api.lastError ?: "Could not get a voice token."))
            return false
        }
        if (issued.firebase.isComplete()) {
            OpenLineApp.instance.applyFirebase(issued.firebase)
        }
        val next = if (issued.provider.equals("signalwire", ignoreCase = true)) "signalwire" else "twilio"
        if (next != provider) {
            media.unregister()
            provider = next
            media = if (next == "signalwire") signalwire else twilio
        }
        val ok = media.ensureRegistered(issued)
        if (ok) tokenAt = System.currentTimeMillis()
        ok
    }

    fun armAutoAccept() = media.armAutoAccept()

    fun disarmAndRejectPending() = media.disarmAndRejectPending()

    fun connect(e164: String, fromE164: String? = null) = media.connect(e164, fromE164)

    fun disconnect() = media.disconnect()

    fun setMuted(muted: Boolean) = media.setMuted(muted)

    fun setSpeaker(on: Boolean) = media.setSpeaker(on)

    fun sendDigit(digit: Char) = media.sendDigit(digit)

    fun unregister() {
        tokenAt = 0
        media.unregister()
        twilio.unregister()
        signalwire.unregister()
        provider = "twilio"
        media = twilio
        publish(VoiceUi())
    }

    private fun publish(next: VoiceUi) {
        _ui.value = next
    }

    companion object {
        private const val TOKEN_REFRESH_MS = 50 * 60 * 1000L
    }
}
