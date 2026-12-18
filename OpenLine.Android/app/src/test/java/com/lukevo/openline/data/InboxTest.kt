package com.lukevo.openline.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class InboxTest {
    private val home = "+12045550100"
    private val work = "+12045550190"
    private val alex = "+12045550113"

    private fun inbound(id: String, from: String, to: String, at: String, status: String = "completed") =
        HouseholdCall(id = id, twilioCallSid = "CA$id", direction = "inbound", fromE164 = from, toE164 = to, status = status, startedAt = at)

    @Test
    fun smsAndCallsMergeIntoOneThreadPerPeer() {
        val conversations = listOf(
            Conversation(id = "c1", peerE164 = alex, lastMessageAt = "2026-12-18T10:00:00Z", lastBody = "Hi", unread = true),
        )
        val calls = listOf(inbound("1", "2045550113", home, "2026-12-18T11:00:00Z", status = "no-answer"))

        val threads = Inbox.threads(conversations, calls, home)

        assertEquals(1, threads.size)
        val thread = threads.single()
        assertEquals("c1", thread.conversationId)
        assertEquals(InboxPreviewKind.Missed, thread.kind)
        assertTrue(thread.unread)
    }

    @Test
    fun callsOnAnotherLineAreHidden() {
        val calls = listOf(
            inbound("1", alex, home, "2026-12-18T11:00:00Z"),
            inbound("2", "+12045550194", work, "2026-12-18T12:00:00Z"),
        )

        val threads = Inbox.threads(emptyList(), calls, home)

        assertEquals(listOf(alex), threads.map { it.peerE164 })
    }

    @Test
    fun threadsSortNewestFirst() {
        val conversations = listOf(
            Conversation(id = "old", peerE164 = alex, lastMessageAt = "2026-12-17T10:00:00Z"),
            Conversation(id = "new", peerE164 = "+12045550194", lastMessageAt = "2026-12-18T10:00:00Z"),
        )

        assertEquals(listOf("new", "old"), Inbox.threads(conversations, emptyList(), home).map { it.conversationId })
    }

    @Test
    fun timelineInterleavesMessagesAndCallsByTime() {
        val messages = listOf(
            SmsMessage(id = "m1", conversationId = "c1", createdAt = "2026-12-18T10:00:00Z"),
            SmsMessage(id = "m2", conversationId = "c1", createdAt = "2026-12-18T12:00:00Z"),
            SmsMessage(id = "other", conversationId = "c2", createdAt = "2026-12-18T11:30:00Z"),
        )
        val calls = listOf(inbound("1", alex, home, "2026-12-18T11:00:00Z"))

        val ids = Inbox.timeline("c1", alex, messages, calls, home).map {
            when (it) {
                is TimelineItem.Message -> it.message.id
                is TimelineItem.Call -> it.call.id
            }
        }

        assertEquals(listOf("m1", "1", "m2"), ids)
    }

    @Test
    fun lineBadgeCountsUnheardVoicemailAndUnreadThreadsOnThatLine() {
        val calls = listOf(
            inbound("1", alex, home, "2026-12-18T11:00:00Z", status = "voicemail"),
            inbound("2", "+12045550194", work, "2026-12-18T12:00:00Z"),
        )
        val voicemails = listOf(
            Voicemail(id = "v1", callId = "1"),
            Voicemail(id = "v2", callId = "1", listenedAt = "2026-12-18T11:05:00Z"),
        )
        val conversations = listOf(
            Conversation(id = "c1", peerE164 = "+12045550194", unread = true),
        )

        assertEquals(1, Inbox.lineNewCount(home, conversations, calls, voicemails))
        assertEquals(1, Inbox.lineNewCount(work, conversations, calls, voicemails))
    }
}
