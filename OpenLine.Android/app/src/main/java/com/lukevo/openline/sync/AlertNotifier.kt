package com.lukevo.openline.sync

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import com.lukevo.openline.R
import com.lukevo.openline.ui.MainActivity

/** System notifications for texts, missed calls, voicemail, and assistant recaps. */
class AlertNotifier(private val context: Context) {
    private val posted = context.getSharedPreferences("openline.alerts", Context.MODE_PRIVATE)
    private val manager = NotificationManagerCompat.from(context)

    /** Tag of the thread on screen; its new texts need no notification. */
    @Volatile
    var visibleTag: String? = null

    fun createChannels() {
        val system = context.getSystemService(NotificationManager::class.java) ?: return
        system.createNotificationChannels(
            listOf(
                NotificationChannel(MESSAGES, "Messages", NotificationManager.IMPORTANCE_HIGH),
                NotificationChannel(MISSED_CALLS, "Missed calls", NotificationManager.IMPORTANCE_DEFAULT),
                NotificationChannel(VOICEMAIL, "Voicemail and assistant", NotificationManager.IMPORTANCE_DEFAULT),
            ),
        )
    }

    @Synchronized
    fun post(alert: Alert) {
        val keys = posted.getString(KEY_POSTED, "").orEmpty().split('\n').filter { it.isNotEmpty() }
        if (alert.key in keys) return
        posted.edit().putString(KEY_POSTED, (keys + alert.key).takeLast(MAX_KEYS).joinToString("\n")).apply()
        if (alert.tag == visibleTag) return
        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }

        val open = Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
            .putExtra(MainActivity.EXTRA_ROUTE, alert.route)
        val notification = NotificationCompat.Builder(context, channel(alert.kind))
            .setSmallIcon(if (alert.kind == AlertKind.MESSAGE) R.drawable.ic_stat_message else R.drawable.ic_stat_call)
            .setContentTitle(alert.title)
            .setContentText(alert.body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(alert.body))
            .setCategory(category(alert.kind))
            .setPriority(
                if (alert.kind == AlertKind.MESSAGE) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_DEFAULT,
            )
            .setAutoCancel(true)
            .setContentIntent(
                PendingIntent.getActivity(
                    context,
                    alert.tag.hashCode(),
                    open,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                ),
            )
            .build()
        manager.notify(alert.tag, NOTIFICATION_ID, notification)
    }

    fun cancel(tag: String) = manager.cancel(tag, NOTIFICATION_ID)

    /** Sign-out: nothing from the previous account should stay on screen. */
    fun clear() {
        manager.cancelAll()
        posted.edit().clear().apply()
    }

    private fun channel(kind: AlertKind): String = when (kind) {
        AlertKind.MESSAGE -> MESSAGES
        AlertKind.MISSED_CALL -> MISSED_CALLS
        AlertKind.VOICEMAIL, AlertKind.ASSISTANT -> VOICEMAIL
    }

    private fun category(kind: AlertKind): String = when (kind) {
        AlertKind.MESSAGE -> NotificationCompat.CATEGORY_MESSAGE
        AlertKind.MISSED_CALL -> NotificationCompat.CATEGORY_MISSED_CALL
        AlertKind.VOICEMAIL, AlertKind.ASSISTANT -> NotificationCompat.CATEGORY_STATUS
    }

    private companion object {
        const val MESSAGES = "messages"
        const val MISSED_CALLS = "missed_calls"
        const val VOICEMAIL = "voicemail"
        const val NOTIFICATION_ID = 2000
        const val KEY_POSTED = "posted"
        const val MAX_KEYS = 500
    }
}
