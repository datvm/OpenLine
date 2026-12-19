package com.lukevo.openline.sync

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.lukevo.openline.data.SessionStore

class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (
            action != Intent.ACTION_BOOT_COMPLETED &&
            action != Intent.ACTION_MY_PACKAGE_REPLACED &&
            action != "android.intent.action.QUICKBOOT_POWERON"
        ) {
            return
        }
        val session = SessionStore(context.applicationContext)
        if (session.listeningEnabled && session.hasAccess() && !session.androidWakePush) {
            RingService.start(context.applicationContext)
        }
    }
}
