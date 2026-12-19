package com.lukevo.openline.sync

import android.app.NotificationManager
import android.media.AudioManager

enum class IncomingRingPlan {
    SILENT,
    VIBRATE,
    RING,
    RING_AND_VIBRATE,
    VIBRATE_THEN_RING,
}

/** Public Android APIs only. OEM "vibrate then ring" is a boolean we detect from known settings keys. */
object IncomingRingPolicy {
    const val VIBRATE_THEN_RING_MS = 2_000L

    fun plan(
        ringerMode: Int,
        interruptionFilter: Int,
        vibrateWhenRinging: Boolean,
        vibrateThenRing: Boolean,
    ): IncomingRingPlan {
        if (
            interruptionFilter == NotificationManager.INTERRUPTION_FILTER_NONE ||
            interruptionFilter == NotificationManager.INTERRUPTION_FILTER_ALARMS
        ) {
            return IncomingRingPlan.SILENT
        }
        return when (ringerMode) {
            AudioManager.RINGER_MODE_SILENT -> IncomingRingPlan.SILENT
            AudioManager.RINGER_MODE_VIBRATE -> IncomingRingPlan.VIBRATE
            else -> when {
                vibrateThenRing -> IncomingRingPlan.VIBRATE_THEN_RING
                vibrateWhenRinging -> IncomingRingPlan.RING_AND_VIBRATE
                else -> IncomingRingPlan.RING
            }
        }
    }
}
