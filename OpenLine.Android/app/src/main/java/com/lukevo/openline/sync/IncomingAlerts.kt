package com.lukevo.openline.sync

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.Ringtone
import android.media.RingtoneManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.provider.Settings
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

    private const val CHANNEL_ID = "incoming_calls"
    private const val LEGACY_CHANNEL_ID = "calls"
    private const val CALL_ID = 1002
    private const val VOLUME_CHANGED_ACTION = "android.media.VOLUME_CHANGED_ACTION"
    private const val EXTRA_VOLUME_STREAM_TYPE = "android.media.EXTRA_VOLUME_STREAM_TYPE"

    private val ringAttributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
        .setLegacyStreamType(AudioManager.STREAM_RING)
        .build()

    private val vibratePattern = longArrayOf(0, 1_000, 1_000)
    private val mainHandler = Handler(Looper.getMainLooper())
    private val lock = Any()

    private var player: MediaPlayer? = null
    private var ringtone: Ringtone? = null
    private var audioManager: AudioManager? = null
    private var focusRequest: AudioFocusRequest? = null
    private var vibrator: Vibrator? = null
    private var volumeReceiver: BroadcastReceiver? = null
    private var delayedTone: Runnable? = null
    private var ringingSid: String? = null
    private var silenced: Boolean = false
    private var appContext: Context? = null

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
                    pending(app, sid, from, "answer", 2),
                ),
            )
            builder.addAction(0, "Voicemail", actionPending(app, sid, from, "voicemail", 4))
        } else {
            builder
                .addAction(0, "Answer", pending(app, sid, from, "answer", 2))
                .addAction(0, "End", actionPending(app, sid, from, "decline", 3))
                .addAction(0, "Voicemail", actionPending(app, sid, from, "voicemail", 4))
        }
        NotificationManagerCompat.from(app).notify(CALL_ID, builder.build())
        val restartRing = synchronized(lock) {
            val same = ringingSid == sid
            ringingSid = sid
            appContext = app
            if (!same) silenced = false
            !silenced
        }
        if (restartRing) startRing(app)
        try {
            app.startActivity(activityIntent(app, sid, from, null))
        } catch (_: Exception) {
            // The full-screen intent is the background path.
        }
    }

    /** Volume-down / Telecom onSilence: stop sound and vibration, keep the incoming UI. */
    fun silence() {
        synchronized(lock) {
            if (silenced) return
            silenced = true
        }
        stopSoundAndVibrate()
        unregisterVolumeReceiver()
    }

    fun stop(context: Context) {
        synchronized(lock) {
            ringingSid = null
            silenced = false
        }
        stopSoundAndVibrate()
        unregisterVolumeReceiver()
        synchronized(lock) { appContext = null }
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
        if (manager.getNotificationChannel(LEGACY_CHANNEL_ID) != null) {
            manager.deleteNotificationChannel(LEGACY_CHANNEL_ID)
        }
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        val channel = NotificationChannel(CHANNEL_ID, "Incoming calls", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Incoming OpenLine calls"
            // Looping ringtone follows STREAM_RING; a channel sound would beep once on notification volume.
            setSound(null, null)
            enableVibration(false)
            lockscreenVisibility = NotificationCompat.VISIBILITY_PUBLIC
        }
        manager.createNotificationChannel(channel)
    }

    private fun startRing(context: Context) {
        if (synchronized(lock) { silenced || ringingSid == null }) return
        if (player != null || ringtone?.isPlaying == true) return
        val audio = context.getSystemService(AudioManager::class.java) ?: return
        val notifications = context.getSystemService(NotificationManager::class.java)
        val plan = IncomingRingPolicy.plan(
            ringerMode = audio.ringerMode,
            interruptionFilter = notifications?.currentInterruptionFilter
                ?: NotificationManager.INTERRUPTION_FILTER_ALL,
            vibrateWhenRinging = vibrateWhenRinging(context),
            vibrateThenRing = vibrateThenRing(context),
        )
        if (plan == IncomingRingPlan.SILENT) return
        audioManager = audio
        registerVolumeReceiver(context)
        requestRingFocus(audio)
        if (audio.mode != AudioManager.MODE_IN_COMMUNICATION) {
            audio.mode = AudioManager.MODE_RINGTONE
        }
        when (plan) {
            IncomingRingPlan.SILENT -> Unit
            IncomingRingPlan.VIBRATE -> startVibrate(context)
            IncomingRingPlan.RING -> startTone(context)
            IncomingRingPlan.RING_AND_VIBRATE -> {
                startTone(context)
                startVibrate(context)
            }
            IncomingRingPlan.VIBRATE_THEN_RING -> {
                startVibrate(context)
                val later = Runnable {
                    if (synchronized(lock) { !silenced && ringingSid != null }) startTone(context)
                }
                delayedTone = later
                mainHandler.postDelayed(later, IncomingRingPolicy.VIBRATE_THEN_RING_MS)
            }
        }
    }

    private fun startTone(context: Context) {
        val uri = RingtoneManager.getActualDefaultRingtoneUri(context, RingtoneManager.TYPE_RINGTONE)
            ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
            ?: return
        try {
            ringtone = RingtoneManager.getRingtone(context, uri)?.also { tone ->
                if (Build.VERSION.SDK_INT >= 28) tone.isLooping = true
                tone.audioAttributes = ringAttributes
                runCatching { tone.play() }
            }
            if (ringtone == null) playMediaFallback(context, uri)
        } catch (_: Exception) {
            playMediaFallback(context, uri)
        }
    }

    private fun playMediaFallback(context: Context, uri: android.net.Uri) {
        try {
            val media = MediaPlayer()
            player = media
            media.setDataSource(context, uri)
            media.setAudioAttributes(ringAttributes)
            media.isLooping = true
            media.setOnPreparedListener { prepared ->
                if (player === prepared && synchronized(lock) { !silenced }) {
                    runCatching { prepared.start() }
                }
            }
            media.prepareAsync()
        } catch (_: Exception) {
            releasePlayer()
        }
    }

    private fun startVibrate(context: Context) {
        val device = if (Build.VERSION.SDK_INT >= 31) {
            context.getSystemService(VibratorManager::class.java)?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            context.getSystemService(Vibrator::class.java)
        } ?: return
        if (!device.hasVibrator()) return
        vibrator = device
        val effect = VibrationEffect.createWaveform(vibratePattern, 0)
        if (Build.VERSION.SDK_INT >= 33) {
            device.vibrate(
                effect,
                VibrationAttributes.Builder().setUsage(VibrationAttributes.USAGE_RINGTONE).build(),
            )
        } else {
            @Suppress("DEPRECATION")
            device.vibrate(effect, ringAttributes)
        }
    }

    private fun vibrateWhenRinging(context: Context): Boolean =
        Settings.System.getInt(context.contentResolver, "vibrate_when_ringing", 1) != 0

    private fun vibrateThenRing(context: Context): Boolean {
        val resolver = context.contentResolver
        val keys = arrayOf("vibrate_then_ring", "vibrate_first")
        return keys.any { key ->
            Settings.System.getInt(resolver, key, 0) == 1 || Settings.Global.getInt(resolver, key, 0) == 1
        }
    }

    private fun requestRingFocus(audio: AudioManager) {
        val existing = focusRequest
        if (existing != null) return
        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
            .setAudioAttributes(ringAttributes)
            .setOnAudioFocusChangeListener { }
            .build()
        focusRequest = request
        audio.requestAudioFocus(request)
    }

    private fun stopSoundAndVibrate() {
        delayedTone?.let { mainHandler.removeCallbacks(it) }
        delayedTone = null
        releasePlayer()
        ringtone?.stop()
        ringtone = null
        runCatching { vibrator?.cancel() }
        vibrator = null
        val audio = audioManager
        val request = focusRequest
        if (audio != null && request != null) {
            audio.abandonAudioFocusRequest(request)
        }
        focusRequest = null
        if (audio?.mode == AudioManager.MODE_RINGTONE) {
            audio.mode = AudioManager.MODE_NORMAL
        }
        audioManager = null
    }

    private fun releasePlayer() {
        val media = player
        player = null
        if (media == null) return
        runCatching {
            if (media.isPlaying) media.stop()
            media.reset()
            media.release()
        }
    }

    private fun registerVolumeReceiver(context: Context) {
        if (volumeReceiver != null) return
        val app = context.applicationContext
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent?) {
                when (intent?.action) {
                    AudioManager.RINGER_MODE_CHANGED_ACTION -> {
                        if (synchronized(lock) { silenced || ringingSid == null }) return
                        stopSoundAndVibrate()
                        startRing(app)
                    }
                    VOLUME_CHANGED_ACTION -> {
                        val stream = intent.getIntExtra(EXTRA_VOLUME_STREAM_TYPE, -1)
                        if (stream == AudioManager.STREAM_RING || stream == AudioManager.STREAM_NOTIFICATION) {
                            silence()
                        }
                    }
                }
            }
        }
        volumeReceiver = receiver
        val filter = IntentFilter().apply {
            addAction(AudioManager.RINGER_MODE_CHANGED_ACTION)
            addAction(VOLUME_CHANGED_ACTION)
        }
        if (Build.VERSION.SDK_INT >= 33) {
            app.registerReceiver(receiver, filter, Context.RECEIVER_EXPORTED)
        } else {
            app.registerReceiver(receiver, filter)
        }
    }

    private fun unregisterVolumeReceiver() {
        val receiver = volumeReceiver ?: return
        volumeReceiver = null
        val app = appContext
        if (app != null) runCatching { app.unregisterReceiver(receiver) }
    }
}
