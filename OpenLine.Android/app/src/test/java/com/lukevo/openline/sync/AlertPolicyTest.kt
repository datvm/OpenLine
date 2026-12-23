package com.lukevo.openline.sync

import com.lukevo.openline.data.Conversation
import com.lukevo.openline.data.HouseholdCall
import com.lukevo.openline.data.SmsMessage
import com.lukevo.openline.data.Voicemail
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.Instant

class AlertPolicyTest {
    private val since = Instant.parse("2026-12-22T12:00:00Z")
    private val now = Instant.parse("2026-12-22T13:00:00Z")
    private val at = "2026-12-22T12:30:00.000Z"
    private val caller = "+12045550123"
    private val prefs = AlertPrefs(notifySms = true, notifyCalls = true, doNotRing = false)

    private fun call(status: String, sid: String = "CA1") = HouseholdCall(
        id = sid,
        twilioCallSid = sid,
        direction = "inbound",
        fromE164 = caller,
        status = status,
        endedAt = at,
    )

    private fun alerts(
        calls: List<HouseholdCall> = emptyList(),
        conversations: List<Conversation> = emptyList(),
        messages: List<SmsMessage> = emptyList(),
        voicemails: List<Voicemail> = emptyList(),
        prefs: AlertPrefs = this.prefs,
    ) = AlertPolicy.fromSync(calls, conversations, messages, voicemails, prefs, "me", since, now)

    @Test
    fun unansweredInboundCallIsMissed() {
        listOf("no-answer", "canceled", "completed", "voicemail").forEach { status ->
            assertEquals(status, listOf("missed:CA1"), alerts(calls = listOf(call(status))).map { it.key })
        }
    }

    @Test
    fun handledOrLiveCallsAreNotMissed() {
        val handled = listOf(
            call("completed").copy(answeredByIdentity = "kitchen"),
            call("canceled").copy(answeredByEmail = "kate@example.com"),
            call("completed").copy(agentTurnCount = 2),
            call("completed").copy(direction = "outbound"),
            call("canceled").copy(fromE164 = "client:me"),
            call("ringing"),
        )
        assertEquals(emptyList<Alert>(), alerts(calls = handled))
    }

    @Test
    fun missedCallsHonorDoNotRingAndCallPreference() {
        val calls = listOf(call("no-answer"))
        assertEquals(emptyList<Alert>(), alerts(calls = calls, prefs = prefs.copy(doNotRing = true)))
        assertEquals(emptyList<Alert>(), alerts(calls = calls, prefs = prefs.copy(notifyCalls = false)))
    }

    @Test
    fun historyBeforeSignInStaysQuiet() {
        val old = call("no-answer").copy(endedAt = "2026-12-22T11:00:00.000Z")
        assertEquals(emptyList<Alert>(), alerts(calls = listOf(old)))
    }

    @Test
    fun unreadInboundTextsAlertAndReadOrOutboundDoNot() {
        val message = SmsMessage(id = "m1", direction = "inbound", fromE164 = caller, body = "hi", createdAt = at)
        val unread = Conversation(id = "c1", peerE164 = caller, unread = true)

        val alert = alerts(conversations = listOf(unread), messages = listOf(message)).single()
        assertEquals("sms:m1", alert.key)
        assertEquals("hi", alert.body)
        assertEquals("chat:$caller", alert.route)

        assertEquals(emptyList<Alert>(), alerts(conversations = listOf(unread.copy(unread = false)), messages = listOf(message)))
        assertEquals(emptyList<Alert>(), alerts(messages = listOf(message.copy(direction = "outbound"))))
        assertEquals(emptyList<Alert>(), alerts(messages = listOf(message), prefs = prefs.copy(notifySms = false)))
    }

    @Test
    fun onlyUnheardVoicemailAlerts() {
        val voicemail = Voicemail(id = "v1", fromE164 = caller, createdAt = at)
        assertEquals("vm:v1", alerts(voicemails = listOf(voicemail)).single().key)
        assertEquals(emptyList<Alert>(), alerts(voicemails = listOf(voicemail.copy(listenedAt = at))))
    }

    @Test
    fun pushAndSyncShareKeysSoEachEventPostsOnce() {
        val sms = AlertPolicy.fromPush(
            mapOf("type" to "sms", "messageId" to "m1", "fromE164" to caller, "title" to "Text", "body" to "hi"),
        )
        val synced = alerts(
            messages = listOf(SmsMessage(id = "m1", direction = "inbound", fromE164 = caller, createdAt = at)),
        ).single()
        assertEquals(synced.key, sms?.key)
        assertEquals(synced.tag, sms?.tag)

        val voicemail = AlertPolicy.fromPush(mapOf("type" to "voicemail", "voicemailId" to "v1"))
        assertEquals("vm:v1", voicemail?.key)
    }

    @Test
    fun callPushesDoNotAlertOnTheirOwn() {
        assertNull(AlertPolicy.fromPush(mapOf("type" to "incoming_call", "twilioCallSid" to "CA1")))
        assertNull(AlertPolicy.fromPush(mapOf("type" to "call_ended", "status" to "canceled")))
    }
}
