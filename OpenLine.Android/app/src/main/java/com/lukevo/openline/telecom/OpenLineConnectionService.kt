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
        val sid = request.extras?.getString(TelecomBridge.EXTRA_SID).orEmpty()
        val from = request.address?.schemeSpecificPart?.takeIf { it.isNotBlank() && it != "unknown" }.orEmpty()
        val connection = OpenLineConnection(sid, from).apply {
            connectionProperties = Connection.PROPERTY_SELF_MANAGED
            setAddress(request.address, TelecomManager.PRESENTATION_ALLOWED)
            audioModeIsVoip = true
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
        val sid = request?.extras?.getString(TelecomBridge.EXTRA_SID).orEmpty()
        val from = request?.address?.schemeSpecificPart
        TelecomBridge.onCreateFailed(sid, from)
    }
}
