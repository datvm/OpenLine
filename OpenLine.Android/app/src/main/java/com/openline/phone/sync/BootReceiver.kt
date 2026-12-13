package com.openline.phone.sync

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.openline.phone.data.SessionStore

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != Intent.ACTION_BOOT_COMPLETED) return
        val session = SessionStore(context.applicationContext)
        if (session.listeningEnabled && session.hasAccess()) {
            RingService.start(context.applicationContext)
        }
    }
}
