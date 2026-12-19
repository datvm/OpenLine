package com.lukevo.openline.sync

import android.app.NotificationManager
import android.media.AudioManager
import org.junit.Assert.assertEquals
import org.junit.Test

class IncomingRingPolicyTest {
    @Test
    fun silentPhoneStaysSilent() {
        assertEquals(
            IncomingRingPlan.SILENT,
            IncomingRingPolicy.plan(
                ringerMode = AudioManager.RINGER_MODE_SILENT,
                interruptionFilter = NotificationManager.INTERRUPTION_FILTER_ALL,
                vibrateWhenRinging = true,
                vibrateThenRing = true,
            ),
        )
    }

    @Test
    fun vibrateModeVibratesOnly() {
        assertEquals(
            IncomingRingPlan.VIBRATE,
            IncomingRingPolicy.plan(
                ringerMode = AudioManager.RINGER_MODE_VIBRATE,
                interruptionFilter = NotificationManager.INTERRUPTION_FILTER_ALL,
                vibrateWhenRinging = true,
                vibrateThenRing = false,
            ),
        )
    }

    @Test
    fun totalDndIsSilent() {
        assertEquals(
            IncomingRingPlan.SILENT,
            IncomingRingPolicy.plan(
                ringerMode = AudioManager.RINGER_MODE_NORMAL,
                interruptionFilter = NotificationManager.INTERRUPTION_FILTER_NONE,
                vibrateWhenRinging = true,
                vibrateThenRing = false,
            ),
        )
    }

    @Test
    fun normalWithVibrateWhenRinging() {
        assertEquals(
            IncomingRingPlan.RING_AND_VIBRATE,
            IncomingRingPolicy.plan(
                ringerMode = AudioManager.RINGER_MODE_NORMAL,
                interruptionFilter = NotificationManager.INTERRUPTION_FILTER_ALL,
                vibrateWhenRinging = true,
                vibrateThenRing = false,
            ),
        )
    }

    @Test
    fun oemVibrateThenRingWinsOverSimultaneousVibrate() {
        assertEquals(
            IncomingRingPlan.VIBRATE_THEN_RING,
            IncomingRingPolicy.plan(
                ringerMode = AudioManager.RINGER_MODE_NORMAL,
                interruptionFilter = NotificationManager.INTERRUPTION_FILTER_ALL,
                vibrateWhenRinging = true,
                vibrateThenRing = true,
            ),
        )
    }

    @Test
    fun ringOnlyWhenVibrateWhenRingingIsOff() {
        assertEquals(
            IncomingRingPlan.RING,
            IncomingRingPolicy.plan(
                ringerMode = AudioManager.RINGER_MODE_NORMAL,
                interruptionFilter = NotificationManager.INTERRUPTION_FILTER_PRIORITY,
                vibrateWhenRinging = false,
                vibrateThenRing = false,
            ),
        )
    }
}
