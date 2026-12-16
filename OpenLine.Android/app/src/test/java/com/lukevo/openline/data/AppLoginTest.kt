package com.lukevo.openline.data

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AppLoginTest {
    @Test
    fun loginUrlUsesWorkerLoginPath() {
        val url = AppLogin.loginUrl("https://openline.lukevo.com/", "st_abc")
        assertEquals("https://openline.lukevo.com/login/app?state=st_abc", url)
        assertEquals(
            "https://openline.lukevo.com/api/app-login?state=st_abc",
            AppLogin.fallbackLoginUrl("https://openline.lukevo.com", "st_abc"),
        )
    }

    @Test
    fun parseCallbackReadsTokenAndAccessPair() {
        val url = "openline://auth?token=oln_abc&state=st_1&access_id=cid&access_secret=csec"
        assertTrue(AppLogin.isCallbackUrl(url))
        val parsed = AppLogin.parseCallbackUrl(url)!!
        assertEquals("oln_abc", parsed.token)
        assertEquals("st_1", parsed.state)
        assertEquals("cid", parsed.accessClientId)
        assertEquals("csec", parsed.accessClientSecret)
        assertNull(parsed.error)
    }

    @Test
    fun parseCallbackReadsFragment() {
        val parsed = AppLogin.parseCallbackUrl("openline://auth#token=oln_frag&state=st_f")!!
        assertEquals("oln_frag", parsed.token)
        assertEquals("st_f", parsed.state)
    }

    @Test
    fun otherSchemesAreIgnored() {
        assertFalse(AppLogin.isCallbackUrl("https://openline.lukevo.com/login/app"))
        assertNull(AppLogin.parseCallbackUrl("https://example/auth?token=oln_x"))
    }
}
