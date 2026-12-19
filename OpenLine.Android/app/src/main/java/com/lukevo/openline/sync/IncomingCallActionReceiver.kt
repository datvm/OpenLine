package com.lukevo.openline.sync

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.lukevo.openline.OpenLineApp
import kotlinx.coroutines.launch

/**
 * Runs banner Decline / Voicemail without waiting for IncomingCallActivity.
 * Answer is an activity PendingIntent instead: the phone must be in the foreground to capture the mic.
 */
class IncomingCallActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val sid = intent.getStringExtra(IncomingAlerts.EXTRA_SID).orEmpty()
        val auto = intent.getStringExtra(IncomingAlerts.EXTRA_AUTO) ?: return
        if (sid.isBlank()) return
        val pending = goAsync()
        val app = context.applicationContext as OpenLineApp
        app.repository.scope.launch {
            try {
                when (auto) {
                    "decline" -> app.repository.decline(sid)
                    "voicemail" -> app.repository.sendToVoicemail(sid)
                }
            } finally {
                pending.finish()
            }
        }
    }
}
