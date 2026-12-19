package com.lukevo.openline.telecom

import android.telecom.CallAudioState
import android.telecom.Connection
import android.telecom.DisconnectCause
import android.telecom.TelecomManager
import com.lukevo.openline.OpenLineApp
import com.lukevo.openline.sync.IncomingAlerts

class OpenLineConnection(
    val sid: String,
    private val from: String,
) : Connection() {
    @Volatile
    private var closing = false

    init {
        connectionProperties = PROPERTY_SELF_MANAGED
        connectionCapabilities = CAPABILITY_MUTE
        audioModeIsVoip = true
        setCallerDisplayName(
            from.ifBlank { "Unknown" },
            TelecomManager.PRESENTATION_ALLOWED,
        )
    }

    fun markClosing() {
        closing = true
    }

    override fun onShowIncomingCallUi() {
        IncomingAlerts.show(OpenLineApp.instance, sid, from, telecom = true)
    }

    override fun onSilence() {
        IncomingAlerts.silence()
    }

    override fun onAnswer() {
        setActive()
        OpenLineApp.instance.repository.answerFromTelecom(sid)
        val app = OpenLineApp.instance
        runCatching { app.startActivity(IncomingAlerts.activityIntent(app, sid, from, null)) }
    }

    override fun onReject() {
        OpenLineApp.instance.repository.declineFromTelecom(sid)
    }

    override fun onDisconnect() {
        if (closing) return
        closing = true
        OpenLineApp.instance.repository.hangup()
    }

    override fun onAbort() {
        closing = true
        setDisconnected(DisconnectCause(DisconnectCause.CANCELED))
        destroy()
    }

    @Suppress("DEPRECATION")
    override fun onCallAudioStateChanged(state: CallAudioState?) {
        if (state == null) return
        OpenLineApp.instance.repository.setMuted(state.isMuted)
        val speaker = state.route == CallAudioState.ROUTE_SPEAKER
        OpenLineApp.instance.repository.setSpeaker(speaker)
    }
}
