package com.lukevo.openline.sync

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.lukevo.openline.OpenLineApp
import kotlinx.coroutines.launch

/** Runs banner Answer / Decline / Voicemail without waiting for IncomingCallActivity. */
class IncomingCallActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val sid = intent.getStringExtra(IncomingAlerts.EXTRA_SID).orEmpty()
        val from = intent.getStringExtra(IncomingAlerts.EXTRA_FROM)
        val auto = intent.getStringExtra(IncomingAlerts.EXTRA_AUTO) ?: return
        if (sid.isBlank()) return
        val pending = goAsync()
        val app = context.applicationContext as OpenLineApp
        app.repository.scope.launch {
            try {
                when (auto) {
                    "answer" -> app.repository.answer(sid)
                    "decline" -> app.repository.decline(sid)
                    "voicemail" -> app.repository.sendToVoicemail(sid)
                }
            } finally {
                pending.finish()
            }
        }
        if (auto == "answer") {
            runCatching { context.startActivity(IncomingAlerts.activityIntent(context, sid, from, null)) }
        }
    }
}
