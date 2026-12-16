package com.lukevo.openline.telecom

import android.telecom.Connection
import android.telecom.DisconnectCause
import com.lukevo.openline.OpenLineApp
import com.lukevo.openline.sync.IncomingAlerts

class OpenLineConnection(
    val sid: String,
    private val from: String,
) : Connection() {
    @Volatile
    private var closing = false

    fun markClosing() {
        closing = true
    }

    override fun onShowIncomingCallUi() {
        IncomingAlerts.show(OpenLineApp.instance, sid, from)
    }

    override fun onAnswer() {
        OpenLineApp.instance.repository.answerFromTelecom(sid)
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
}
