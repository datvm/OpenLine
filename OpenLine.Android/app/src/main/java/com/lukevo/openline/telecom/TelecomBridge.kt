package com.lukevo.openline.telecom

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.telecom.DisconnectCause
import android.telecom.PhoneAccount
import android.telecom.PhoneAccountHandle
import android.telecom.TelecomManager
import com.lukevo.openline.OpenLineApp
import com.lukevo.openline.sync.IncomingAlerts

object TelecomBridge {
    const val EXTRA_SID = "com.lukevo.openline.extra.SID"
    const val EXTRA_FROM = "com.lukevo.openline.extra.FROM"
    private const val ACCOUNT_ID = "openline"

    private var connection: OpenLineConnection? = null
    private var shownSid: String? = null

    fun prepare(context: Context) {
        ensureAccount(context)
    }

    fun handle(context: Context): PhoneAccountHandle =
        PhoneAccountHandle(ComponentName(context, OpenLineConnectionService::class.java), ACCOUNT_ID)

    fun isIncomingPermitted(context: Context): Boolean {
        val telecom = context.getSystemService(TelecomManager::class.java) ?: return false
        val accountHandle = handle(context)
        ensureAccount(context)
        return try {
            if (Build.VERSION.SDK_INT >= 26) {
                telecom.isIncomingCallPermitted(accountHandle)
            } else {
                telecom.getPhoneAccount(accountHandle)?.isEnabled == true
            }
        } catch (_: SecurityException) {
            false
        }
    }

    fun openAccountSettings(context: Context) {
        ensureAccount(context)
        val intent = Intent(TelecomManager.ACTION_CHANGE_PHONE_ACCOUNTS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        runCatching { context.startActivity(intent) }
    }

    fun showIncoming(context: Context, sid: String, from: String?) {
        if (sid.isBlank()) return
        synchronized(this) {
            if (shownSid == sid) return
            shownSid = sid
        }
        ensureAccount(context)
        if (!isIncomingPermitted(context)) {
            synchronized(this) {
                if (connection == null) shownSid = null
            }
            IncomingAlerts.show(context, sid, from, telecom = false)
            return
        }
        try {
            val telecom = context.getSystemService(TelecomManager::class.java)
                ?: error("TelecomManager missing")
            val number = from?.takeIf { it.isNotBlank() } ?: "unknown"
            val accountHandle = handle(context)
            val extras = Bundle().apply {
                putParcelable(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, accountHandle)
                putParcelable(TelecomManager.EXTRA_INCOMING_CALL_ADDRESS, Uri.fromParts("tel", number, null))
                putString(EXTRA_SID, sid)
                putString(EXTRA_FROM, from.orEmpty())
            }
            telecom.addNewIncomingCall(accountHandle, extras)
        } catch (_: Exception) {
            synchronized(this) {
                if (connection == null) shownSid = null
            }
            IncomingAlerts.show(context, sid, from, telecom = false)
        }
    }

    fun onConnection(value: OpenLineConnection) {
        synchronized(this) {
            connection = value
            shownSid = value.sid
        }
    }

    fun onCreateFailed(sid: String, from: String?) {
        synchronized(this) {
            if (shownSid == sid && connection == null) shownSid = null
        }
        IncomingAlerts.show(OpenLineApp.instance, sid, from, telecom = false)
    }

    fun markActive() {
        val current = synchronized(this) { connection }
        runCatching { current?.setActive() }
    }

    fun finish(cause: Int) {
        val current = synchronized(this) {
            val value = connection
            connection = null
            shownSid = null
            value
        }
        if (current != null) {
            current.markClosing()
            runCatching {
                current.setDisconnected(DisconnectCause(cause))
                current.destroy()
            }
        }
        runCatching { IncomingAlerts.stop(OpenLineApp.instance) }
    }

    private fun ensureAccount(context: Context) {
        val telecom = context.getSystemService(TelecomManager::class.java) ?: return
        val account = PhoneAccount.builder(handle(context), "OpenLine")
            .setCapabilities(PhoneAccount.CAPABILITY_SELF_MANAGED)
            .setShortDescription("Household line")
            .addSupportedUriScheme(PhoneAccount.SCHEME_TEL)
            .build()
        telecom.registerPhoneAccount(account)
    }
}
