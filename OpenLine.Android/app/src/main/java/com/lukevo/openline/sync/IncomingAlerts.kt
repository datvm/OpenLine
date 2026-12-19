package com.lukevo.openline.sync

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.Ringtone
import android.media.RingtoneManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import com.lukevo.openline.R
import com.lukevo.openline.data.PhoneFormat
import com.lukevo.openline.ui.IncomingCallActivity

object IncomingAlerts {
    const val EXTRA_SID = "sid"
    const val EXTRA_FROM = "from"
    const val EXTRA_AUTO = "auto"

    private const val CHANNEL_ID = "calls"
    private const val CALL_ID = 1002

    private var ringtone: Ringtone? = null

    fun show(context: Context, sid: String, from: String?, telecom: Boolean = false) {
        if (sid.isBlank()) return
        val app = context.applicationContext
        ensureChannel(app)
        val title = PhoneFormat.phone(from)
        val caller = Person.Builder()
            .setName(title.ifBlank { "Incoming call" })
            .setImportant(true)
            .build()
        val builder = NotificationCompat.Builder(app, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_call)
            .setContentTitle(title)
            .setContentText("Incoming call")
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setAutoCancel(false)
            .setFullScreenIntent(pending(app, sid, from, null, 1), true)
            .setContentIntent(pending(app, sid, from, null, 1))
        if (Build.VERSION.SDK_INT >= 31) {
            builder.setStyle(
                NotificationCompat.CallStyle.forIncomingCall(
                    caller,
                    actionPending(app, sid, from, "decline", 3),
                    actionPending(app, sid, from, "answer", 2),
                ),
            )
            builder.addAction(0, "Voicemail", actionPending(app, sid, from, "voicemail", 4))
        } else {
            builder
                .addAction(0, "Answer", actionPending(app, sid, from, "answer", 2))
                .addAction(0, "End", actionPending(app, sid, from, "decline", 3))
                .addAction(0, "Voicemail", actionPending(app, sid, from, "voicemail", 4))
        }
        NotificationManagerCompat.from(app).notify(CALL_ID, builder.build())
        if (!telecom) startRing(app)
        try {
            app.startActivity(activityIntent(app, sid, from, null))
        } catch (_: Exception) {
            // The full-screen intent is the background path.
        }
    }

    fun stop(context: Context) {
        stopRing()
        NotificationManagerCompat.from(context.applicationContext).cancel(CALL_ID)
    }

    fun activityIntent(context: Context, sid: String, from: String?, auto: String?): Intent =
        Intent(context, IncomingCallActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                Intent.FLAG_ACTIVITY_SINGLE_TOP or
                Intent.FLAG_ACTIVITY_CLEAR_TOP
            putExtra(EXTRA_SID, sid)
            putExtra(EXTRA_FROM, from)
            if (auto != null) putExtra(EXTRA_AUTO, auto)
        }

    private fun pending(context: Context, sid: String, from: String?, auto: String?, request: Int): PendingIntent =
        PendingIntent.getActivity(
            context,
            request,
            activityIntent(context, sid, from, auto),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    private fun actionPending(context: Context, sid: String, from: String?, auto: String, request: Int): PendingIntent {
        val intent = Intent(context, IncomingCallActionReceiver::class.java).apply {
            putExtra(EXTRA_SID, sid)
            putExtra(EXTRA_FROM, from)
            putExtra(EXTRA_AUTO, auto)
        }
        return PendingIntent.getBroadcast(
            context,
            request,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

    private fun ensureChannel(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(CHANNEL_ID, "Calls", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Incoming OpenLine calls"
            setSound(null, null)
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 400, 200, 400)
            lockscreenVisibility = NotificationCompat.VISIBILITY_PUBLIC
        }
        manager.createNotificationChannel(channel)
    }

    private fun startRing(context: Context) {
        if (ringtone?.isPlaying == true) return
        val uri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE) ?: return
        ringtone = RingtoneManager.getRingtone(context, uri)?.also { tone ->
            if (Build.VERSION.SDK_INT >= 28) tone.isLooping = true
            tone.audioAttributes = AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                .build()
            tone.play()
        }
    }

    private fun stopRing() {
        ringtone?.stop()
        ringtone = null
    }
}
