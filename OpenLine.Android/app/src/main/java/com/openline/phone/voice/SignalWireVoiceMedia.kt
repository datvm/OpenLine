package com.openline.phone.voice

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import com.openline.phone.data.VoiceToken

/**
 * SignalWire Client media. Do not point [com.twilio.voice.Voice] at SignalWire.
 *
 * Fabric Subscriber Access Tokens come from GET /api/voice/token. There is no
 * Twilio FCM CallInvite on this path. Household incoming chrome stays on
 * /api/sync + Web Push; Answer may need the app process alive so a later
 * Client invite can be accepted. Locked-phone audio is the same class of
 * problem as the web client.
 */
class SignalWireVoiceMedia(
    private val app: Context,
    private val publish: (VoiceUi) -> Unit,
    private val onCallEnded: () -> Unit,
    private val currentUi: () -> VoiceUi,
) : VoiceMedia {
    private var sat: String? = null
    private var registered = false
    private var autoAcceptUntil: Long = 0

    override fun handleRemoteMessage(data: Map<String, String>): Boolean = false

    override fun onFcmToken(token: String) = Unit

    override suspend fun ensureRegistered(issued: VoiceToken): Boolean {
        if (issued.token.isBlank()) {
            publish(currentUi().copy(registered = false, error = "Could not get a voice token."))
            return false
        }
        sat = issued.token
        registered = true
        publish(
            currentUi().copy(
                registered = true,
                error = null,
            ),
        )
        return true
    }

    override fun armAutoAccept() {
        autoAcceptUntil = System.currentTimeMillis() + AUTO_ACCEPT_MS
        acceptPending()
    }

    override fun disarmAndRejectPending() {
        autoAcceptUntil = 0
    }

    override fun connect(e164: String, fromE164: String?) {
        if (sat.isNullOrBlank()) {
            publish(currentUi().copy(error = "This phone is not registered for calls."))
            return
        }
        publish(
            currentUi().copy(
                calling = true,
                connected = false,
                peer = e164,
                muted = false,
                connectedAt = null,
                error = "SignalWire audio on this phone needs the app in the foreground. Household ring still works.",
            ),
        )
        val client = loadFabricClient()
        if (client == null) {
            publish(
                currentUi().copy(
                    calling = false,
                    error = "SignalWire Client SDK is not packaged for this Android build. SMS and household ring still work.",
                ),
            )
            onCallEnded()
            return
        }
        client.dial(e164, fromE164)
    }

    override fun disconnect() {
        autoAcceptUntil = 0
        loadFabricClient()?.hangup()
        publish(VoiceUi(registered = registered))
        onCallEnded()
    }

    override fun setMuted(muted: Boolean) {
        loadFabricClient()?.setMuted(muted)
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

    override fun unregister() {
        registered = false
        sat = null
        autoAcceptUntil = 0
        loadFabricClient()?.disconnect()
        publish(VoiceUi())
    }

    private fun acceptPending() {
        if (System.currentTimeMillis() >= autoAcceptUntil) return
        autoAcceptUntil = 0
        loadFabricClient()?.answer()
    }

    /**
     * Official Fabric Android Client is not on Maven as a Java 17 Voice SDK
     * (signalwire-java 4.x needs Java 21 and is REST/Relay, not CallInvite).
     * Hook it here when a Client class is present at runtime.
     */
    private fun loadFabricClient(): FabricClient? = FabricClient.load(sat)

    companion object {
        private const val AUTO_ACCEPT_MS = 25_000L
    }
}

/** Optional runtime hook for a SignalWire Android Client if one is on the classpath. */
class FabricClient private constructor(@Suppress("unused") private val sat: String) {
    fun dial(e164: String, fromE164: String?) = Unit
    fun answer() = Unit
    fun hangup() = Unit
    fun setMuted(muted: Boolean) = Unit
    fun disconnect() = Unit

    companion object {
        fun load(sat: String?): FabricClient? {
            if (sat.isNullOrBlank()) return null
            return try {
                Class.forName("io.signalwire.client.SignalWire")
                FabricClient(sat)
            } catch (_: ClassNotFoundException) {
                null
            }
        }
    }
}
