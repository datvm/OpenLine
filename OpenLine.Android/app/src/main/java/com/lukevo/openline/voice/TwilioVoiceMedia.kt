package com.lukevo.openline.voice

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import com.lukevo.openline.OpenLineApp
import com.lukevo.openline.data.VoiceToken
import com.google.firebase.messaging.FirebaseMessaging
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
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlin.coroutines.resume

/**
 * Twilio Voice SDK media. FCM CallInvite arrives after this device wins
 * POST /api/calls/:sid/answer and the Worker Dials this client identity.
 */
class TwilioVoiceMedia(
    private val app: Context,
    private val publish: (VoiceUi) -> Unit,
    private val onCallEnded: () -> Unit,
    private val currentUi: () -> VoiceUi,
) : VoiceMedia {
    private var accessToken: String? = null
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
            onCallEnded()
        }

        override fun onRinging(call: Call) {
            publish(currentUi().copy(calling = true))
        }

        override fun onConnected(call: Call) {
            publish(
                currentUi().copy(
                    connected = true,
                    calling = false,
                    connectedAt = currentUi().connectedAt ?: System.currentTimeMillis(),
                    error = null,
                ),
            )
            setSpeaker(currentUi().speaker)
        }

        override fun onReconnecting(call: Call, callException: CallException) {
            publish(currentUi().copy(error = "Reconnecting…"))
        }

        override fun onReconnected(call: Call) {
            publish(currentUi().copy(error = null))
        }

        override fun onDisconnected(call: Call, callException: CallException?) {
            activeCall = null
            setSpeaker(false)
            publish(VoiceUi(registered = registered, error = callException?.message))
            onCallEnded()
        }
    }

    private val messageListener = object : MessageListener {
        override fun onCallInvite(callInvite: CallInvite) {
            synchronized(inviteLock) { pendingInvite = callInvite }
            publish(currentUi().copy(peer = displayFrom(callInvite.from), error = null))
            acceptPending()
        }

        override fun onCancelledCallInvite(cancelledCallInvite: CancelledCallInvite, callException: CallException?) {
            synchronized(inviteLock) {
                if (pendingInvite?.callSid == cancelledCallInvite.callSid) {
                    pendingInvite = null
                }
            }
            if (activeCall == null) {
                publish(currentUi().copy(calling = false, error = callException?.message))
            }
        }
    }

    override fun handleRemoteMessage(data: Map<String, String>): Boolean {
        if (!data.containsKey("twi_message_type")) return false
        return Voice.handleMessage(app, data, messageListener)
    }

    override fun onFcmToken(token: String) {
        fcmToken = token
        registered = false
        publish(currentUi().copy(registered = false))
    }

    override suspend fun ensureRegistered(issued: VoiceToken): Boolean {
        if (!OpenLineApp.instance.firebaseReady) {
            publish(
                currentUi().copy(
                    registered = false,
                    error = "An owner needs to paste google-services.json in web Settings → Admin Config.",
                ),
            )
            return false
        }
        if (issued.token.isBlank()) {
            publish(currentUi().copy(registered = false, error = "Could not get a voice token."))
            return false
        }
        val fcm = fcmToken ?: fetchFcmToken().also { fcmToken = it }
        if (fcm.isNullOrBlank()) {
            publish(currentUi().copy(registered = false, error = "Firebase did not return a push token."))
            return false
        }
        val ok = register(issued.token, fcm)
        if (ok) {
            accessToken = issued.token
            registered = true
            publish(currentUi().copy(registered = true, error = null))
        }
        return ok
    }

    override fun armAutoAccept() {
        synchronized(inviteLock) {
            autoAcceptUntil = System.currentTimeMillis() + AUTO_ACCEPT_MS
        }
        acceptPending()
    }

    override fun disarmAndRejectPending() {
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

    override fun connect(e164: String, fromE164: String?) {
        val token = accessToken
        if (token.isNullOrBlank()) {
            publish(currentUi().copy(error = "This phone is not registered for calls."))
            return
        }
        publish(currentUi().copy(calling = true, connected = false, peer = e164, muted = false, error = null, connectedAt = null, digits = ""))
        val params = mutableMapOf("To" to e164, "to" to e164)
        if (!fromE164.isNullOrBlank()) {
            params["From"] = fromE164
            params["from"] = fromE164
        }
        val options = ConnectOptions.Builder(token).params(params).build()
        try {
            activeCall = Voice.connect(app, options, callListener)
        } catch (error: SecurityException) {
            publish(currentUi().copy(calling = false, error = "Microphone permission is required."))
        }
    }

    override fun disconnect() {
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

    override fun setMuted(muted: Boolean) {
        activeCall?.mute(muted)
        publish(currentUi().copy(muted = muted))
    }

    override fun setSpeaker(on: Boolean) {
        val audio = app.getSystemService(AudioManager::class.java) ?: return
        val inCall = on || currentUi().connected || currentUi().calling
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
        publish(currentUi().copy(speaker = on))
    }

    override fun sendDigit(digit: Char) {
        val call = activeCall ?: return
        if (!currentUi().connected) return
        call.sendDigits(digit.toString())
        publish(currentUi().copy(digits = currentUi().digits + digit))
    }

    override fun unregister() {
        val token = accessToken
        val fcm = fcmToken
        registered = false
        accessToken = null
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
                publish(currentUi().copy(calling = true, muted = false, peer = displayFrom(invite.from), digits = ""))
            } catch (error: SecurityException) {
                publish(currentUi().copy(error = "Microphone permission is required."))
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
                    publish(currentUi().copy(registered = false, error = error.message ?: "Voice registration failed."))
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

    companion object {
        private const val AUTO_ACCEPT_MS = 25_000L
    }
}
