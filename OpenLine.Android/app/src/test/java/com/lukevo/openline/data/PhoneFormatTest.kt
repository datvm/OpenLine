package com.lukevo.openline.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PhoneFormatTest {
    @Test
    fun tenDigitsBecomeNanp() {
        assertEquals("+15551234567", PhoneFormat.tryE164("5551234567"))
        assertEquals("(555) 123-4567", PhoneFormat.phone("5551234567"))
    }

    @Test
    fun elevenDigitsWithCountryCode() {
        assertEquals("+15551234567", PhoneFormat.tryE164("15551234567"))
        assertEquals("(555) 123-4567", PhoneFormat.phone("+15551234567"))
    }

    @Test
    fun explicitPlusIsPreserved() {
        assertEquals("+442071234567", PhoneFormat.tryE164("+44 20 7123 4567"))
    }

    @Test
    fun shortInputIsRejected() {
        assertNull(PhoneFormat.tryE164("555"))
        assertNull(PhoneFormat.tryE164(""))
    }

    @Test
    fun inboundPeerUsesCaller() {
        val call = HouseholdCall(
            direction = "inbound",
            fromE164 = "+15551234567",
            toE164 = "+15557654321",
        )
        assertEquals("(555) 123-4567", PhoneFormat.peer(call))
        assertEquals("Incoming", PhoneFormat.directionLabel(call.direction))
        assertEquals("in progress", PhoneFormat.statusLabel("in-progress"))
    }
}
