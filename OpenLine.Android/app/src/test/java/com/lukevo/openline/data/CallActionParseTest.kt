package com.lukevo.openline.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class CallActionParseTest {
    @Test
    fun successReadsCallEnvelope() {
        val result = parseCallAction(
            200,
            """{"call":{"id":"c1","twilioCallSid":"CA1","status":"in-progress","answeredByEmail":"a@b.c"}}""",
        )
        assertTrue(result is CallActionResult.Ok)
        val call = (result as CallActionResult.Ok).call
        assertEquals("CA1", call?.twilioCallSid)
        assertEquals("in-progress", call?.status)
        assertEquals("a@b.c", call?.answeredByEmail)
    }

    @Test
    fun conflictKeepsWhoAnswered() {
        val result = parseCallAction(
            409,
            """{"error":"Call was already handled.","status":"in-progress","answeredByEmail":"ada@house.test","answeredByIdentity":"ada_web_abcd"}""",
        )
        assertTrue(result is CallActionResult.Conflict)
        val conflict = result as CallActionResult.Conflict
        assertEquals("ada@house.test", conflict.answeredByEmail)
        assertEquals("ada_web_abcd", conflict.answeredByIdentity)
        assertEquals("in-progress", conflict.status)
    }

    @Test
    fun failureReadsError() {
        val result = parseCallAction(502, """{"error":"Could not connect the call."}""")
        assertTrue(result is CallActionResult.Failed)
        assertEquals("Could not connect the call.", (result as CallActionResult.Failed).error)
    }
}
