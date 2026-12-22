package com.lukevo.openline.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ContactNamesTest {
    @Test
    fun matchesTheWorkerNumberHoweverTheContactWasTyped() {
        val names = ContactNames.of(listOf(ContactNumber("Kate", "(204) 555-0101", null)))
        assertEquals("Kate", names.nameFor("+12045550101"))
        assertNull(names.nameFor("+12045550102"))
    }

    @Test
    fun usesTheNormalizedNumberForNationalFormats() {
        val names = ContactNames.of(listOf(ContactNumber("Ann", "020 7946 0958", "+442079460958")))
        assertEquals("Ann", names.nameFor("+442079460958"))
    }

    @Test
    fun neverNamesClientIdentitiesOrBlanks() {
        val names = ContactNames.of(listOf(ContactNumber("Kate", "1", null), ContactNumber(" ", "+12045550101", null)))
        assertNull(names.nameFor("client:user_1"))
        assertNull(names.nameFor(null))
        assertNull(names.nameFor("+12045550101"))
    }

    @Test
    fun twoNumbersOfOneContactStayTwoConversations() {
        val names = ContactNames.of(
            listOf(
                ContactNumber("Kate", "204-555-0101", "+12045550101"),
                ContactNumber("Kate", "204-555-0199", "+12045550199"),
            ),
        )
        val threads = Inbox.threads(
            conversations = listOf(
                Conversation(id = "a", peerE164 = "+12045550101", lastMessageAt = "2026-12-22T10:00:00Z"),
                Conversation(id = "b", peerE164 = "+12045550199", lastMessageAt = "2026-12-22T11:00:00Z"),
            ),
            calls = emptyList(),
            line = null,
        )
        assertEquals(listOf("b", "a"), threads.map { it.conversationId })
        assertEquals(listOf("Kate", "Kate"), threads.map { names.nameFor(it.peerE164) })
    }
}
