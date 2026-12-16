package com.lukevo.openline.telecom

import android.telecom.Connection
import android.telecom.ConnectionRequest
import android.telecom.PhoneAccountHandle
import android.telecom.TelecomManager
import android.telecom.ConnectionService

class OpenLineConnectionService : ConnectionService() {
    override fun onCreateIncomingConnection(
        connectionManagerPhoneAccount: PhoneAccountHandle?,
        request: ConnectionRequest,
    ): Connection {
        val extras = request.extras
        val sid = extras?.getString(TelecomBridge.EXTRA_SID).orEmpty()
        val from = request.address?.schemeSpecificPart
            ?.takeIf { it.isNotBlank() && it != "unknown" }
            ?: extras?.getString(TelecomBridge.EXTRA_FROM).orEmpty()
        val connection = OpenLineConnection(sid, from).apply {
            setAddress(request.address, TelecomManager.PRESENTATION_ALLOWED)
            setInitializing()
            setRinging()
        }
        TelecomBridge.onConnection(connection)
        return connection
    }

    override fun onCreateIncomingConnectionFailed(
        connectionManagerPhoneAccount: PhoneAccountHandle?,
        request: ConnectionRequest?,
    ) {
        val extras = request?.extras
        val sid = extras?.getString(TelecomBridge.EXTRA_SID).orEmpty()
        val from = request?.address?.schemeSpecificPart
            ?: extras?.getString(TelecomBridge.EXTRA_FROM)
        TelecomBridge.onCreateFailed(sid, from)
    }
}
