package com.openline.phone.voice

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.openline.phone.OpenLineApp
import com.openline.phone.data.OpenLineApi
import com.twilio.voice.Call
import com.twilio.voice.CallException
import com.twilio.voice.CallInvite
import com.twilio.voice.CancelledCallInvite
import com.twilio.voice.ConnectOptions
import com.twilio.voice.MessageListener
import com.twilio.voice.RegistrationException
import com.twilio.voice.RegistrationListener
import com.twilio.voice.UnregistrationListener
import com.twilio.voice.Voice
import com.google.firebase.messaging.FirebaseMessaging
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlin.coroutines.resume

data class VoiceUi(
    val registered: Boolean = false,
    val connected: Boolean = false,
    val calling: Boolean = false,
    val muted: Boolean = false,
    val speaker: Boolean = false,
    val peer: String? = null,
    val connectedAt: Long? = null,
    val error: String? = null,
)

/**
 * Twilio media only. Household answer/hangup/voicemail still go through /api first.
 * An invite arrives after this device wins POST /api/calls/:sid/answer and the Worker Dials it.
 */
class VoiceController(
    private val app: Context,
    private val api: OpenLineApi,
) {
    private val gate = Mutex()
    private val _ui = MutableStateFlow(VoiceUi())
    val ui: StateFlow<VoiceUi> = _ui

    var onCallEnded: (() -> Unit)? = null

    private var accessToken: String? = null
    private var tokenAt: Long = 0
    private var fcmToken: String? = null
    private var registered = false
    private var activeCall: Call? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private val inviteLock = Any()
    private var pendingInvite: CallInvite? = null
    private var autoAcceptUntil: Long = 0

    private val callListener = object : Call.Listener {
        override fun onConnectFailure(call: Call, callException: CallException) {
            activeCall = null
            publish(VoiceUi(registered = registered, error = callException.message ?: "Call failed."))
            onCallEnded?.invoke()
        }

        override fun onRinging(call: Call) {
            publish(_ui.value.copy(calling = true))
        }

        override fun onConnected(call: Call) {
            publish(
                _ui.value.copy(
                    connected = true,
                    calling = false,
                    connectedAt = _ui.value.connectedAt ?: System.currentTimeMillis(),
                    error = null,
                ),
            )
        }

        override fun onReconnecting(call: Call, callException: CallException) {
            publish(_ui.value.copy(error = "Reconnecting…"))
        }

        override fun onReconnected(call: Call) {
            publish(_ui.value.copy(error = null))
        }

        override fun onDisconnected(call: Call, callException: CallException?) {
            activeCall = null
            setSpeaker(false)
            publish(VoiceUi(registered = registered, error = callException?.message))
            onCallEnded?.invoke()
        }
    }

    private val messageListener = object : MessageListener {
        override fun onCallInvite(callInvite: CallInvite) {
            synchronized(inviteLock) { pendingInvite = callInvite }
            publish(_ui.value.copy(peer = displayFrom(callInvite.from), error = null))
            acceptPending()
        }

        override fun onCancelledCallInvite(cancelledCallInvite: CancelledCallInvite, callException: CallException?) {
            synchronized(inviteLock) {
                if (pendingInvite?.callSid == cancelledCallInvite.callSid) {
                    pendingInvite = null
                }
            }
            if (activeCall == null) {
                publish(_ui.value.copy(calling = false, error = callException?.message))
            }
        }
    }

    fun handleRemoteMessage(data: Map<String, String>): Boolean {
        if (!data.containsKey("twi_message_type")) return false
        return Voice.handleMessage(app, data, messageListener)
    }

    fun onFcmToken(token: String) {
        fcmToken = token
        registered = false
        publish(_ui.value.copy(registered = false))
    }

    suspend fun ensureRegistered(): Boolean = gate.withLock {
        if (!OpenLineApp.instance.firebaseReady) {
            publish(
                _ui.value.copy(
                    registered = false,
                    error = "Add google-services.json from the Firebase project Twilio uses, then rebuild.",
                ),
            )
            return false
        }
        val fresh = registered && accessToken != null && System.currentTimeMillis() - tokenAt < TOKEN_REFRESH_MS
        if (fresh) return true
        val issued = api.voiceToken()
        if (issued == null || issued.token.isBlank()) {
            publish(_ui.value.copy(registered = false, error = api.lastError ?: "Could not get a voice token."))
            return false
        }
        val fcm = fcmToken ?: fetchFcmToken().also { fcmToken = it }
        if (fcm.isNullOrBlank()) {
            publish(_ui.value.copy(registered = false, error = "Firebase did not return a push token."))
            return false
        }
        val ok = register(issued.token, fcm)
        if (ok) {
            accessToken = issued.token
            tokenAt = System.currentTimeMillis()
            registered = true
            publish(_ui.value.copy(registered = true, error = null))
        }
        ok
    }

    fun armAutoAccept() {
        synchronized(inviteLock) {
            autoAcceptUntil = System.currentTimeMillis() + AUTO_ACCEPT_MS
        }
        acceptPending()
    }

    fun disarmAndRejectPending() {
        val invite = synchronized(inviteLock) {
            autoAcceptUntil = 0
            val current = pendingInvite
            pendingInvite = null
            current
        }
        if (invite != null) {
            runCatching { invite.reject(app) }
        }
    }

    fun connect(e164: String) {
        val token = accessToken
        if (token.isNullOrBlank()) {
            publish(_ui.value.copy(error = "This phone is not registered for calls."))
            return
        }
        publish(_ui.value.copy(calling = true, connected = false, peer = e164, muted = false, error = null, connectedAt = null))
        val options = ConnectOptions.Builder(token)
            .params(mapOf("To" to e164, "to" to e164))
            .build()
        try {
            activeCall = Voice.connect(app, options, callListener)
        } catch (error: SecurityException) {
            publish(_ui.value.copy(calling = false, error = "Microphone permission is required."))
        }
    }

    fun disconnect() {
        val invite = synchronized(inviteLock) {
            autoAcceptUntil = 0
            val current = pendingInvite
            pendingInvite = null
            current
        }
        if (invite != null) {
            runCatching { invite.reject(app) }
        }
        activeCall?.disconnect()
    }

    fun setMuted(muted: Boolean) {
        activeCall?.mute(muted)
        publish(_ui.value.copy(muted = muted))
    }

    fun setSpeaker(on: Boolean) {
        val audio = app.getSystemService(AudioManager::class.java) ?: return
        val inCall = on || _ui.value.connected || _ui.value.calling
        audio.mode = if (inCall) AudioManager.MODE_IN_COMMUNICATION else AudioManager.MODE_NORMAL
        if (Build.VERSION.SDK_INT >= 31) {
            if (!on && !inCall) {
                audio.clearCommunicationDevice()
            } else {
                val type = if (on) AudioDeviceInfo.TYPE_BUILTIN_SPEAKER else AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
                val device = audio.availableCommunicationDevices.firstOrNull { it.type == type }
                if (device != null) {
                    audio.setCommunicationDevice(device)
                } else if (!on) {
                    audio.clearCommunicationDevice()
                }
            }
        } else {
            @Suppress("DEPRECATION")
            audio.isSpeakerphoneOn = on
        }
        publish(_ui.value.copy(speaker = on))
    }

    fun unregister() {
        val token = accessToken
        val fcm = fcmToken
        registered = false
        accessToken = null
        tokenAt = 0
        disconnect()
        publish(VoiceUi())
        if (!token.isNullOrBlank() && !fcm.isNullOrBlank()) {
            Voice.unregister(token, Voice.RegistrationChannel.FCM, fcm, object : UnregistrationListener {
                override fun onUnregistered(accessToken: String?, fcmToken: String?) = Unit
                override fun onError(error: RegistrationException, accessToken: String, fcmToken: String) = Unit
            })
        }
    }

    private fun acceptPending() {
        val invite = synchronized(inviteLock) {
            val current = pendingInvite ?: return
            if (System.currentTimeMillis() >= autoAcceptUntil) return
            autoAcceptUntil = 0
            pendingInvite = null
            current
        }
        val accept = Runnable {
            try {
                activeCall = invite.accept(app, callListener)
                publish(_ui.value.copy(calling = true, peer = displayFrom(invite.from)))
            } catch (error: SecurityException) {
                publish(_ui.value.copy(error = "Microphone permission is required."))
            }
        }
        if (Looper.myLooper() == Looper.getMainLooper()) accept.run() else mainHandler.post(accept)
    }

    private suspend fun register(token: String, fcm: String): Boolean =
        suspendCancellableCoroutine { cont ->
            Voice.register(token, Voice.RegistrationChannel.FCM, fcm, object : RegistrationListener {
                override fun onRegistered(accessToken: String, fcmToken: String) {
                    if (cont.isActive) cont.resume(true)
                }

                override fun onError(error: RegistrationException, accessToken: String, fcmToken: String) {
                    publish(_ui.value.copy(registered = false, error = error.message ?: "Voice registration failed."))
                    if (cont.isActive) cont.resume(false)
                }
            })
        }

    private suspend fun fetchFcmToken(): String? = suspendCancellableCoroutine { cont ->
        FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
            if (!cont.isActive) return@addOnCompleteListener
            cont.resume(if (task.isSuccessful) task.result else null)
        }
    }

    private fun displayFrom(from: String?): String? {
        if (from.isNullOrBlank()) return null
        if (from.startsWith("client:", ignoreCase = true)) return null
        return from
    }

    private fun publish(next: VoiceUi) {
        _ui.value = next
    }

    companion object {
        private const val TOKEN_REFRESH_MS = 50 * 60 * 1000L
        private const val AUTO_ACCEPT_MS = 25_000L
    }
}
