package com.lukevo.openline.sync

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.lukevo.openline.data.SessionStore

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != Intent.ACTION_BOOT_COMPLETED) return
        val session = SessionStore(context.applicationContext)
        if (session.listeningEnabled && session.hasAccess()) {
            RingService.start(context.applicationContext)
        }
    }
}
