package com.lukevo.openline.data

import com.google.gson.Gson
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class FirebaseClientConfigTest {
    @Test
    fun gsonReadsFirebaseFromMe() {
        val json =
            """{"email":"ada@house.test","firebase":{"applicationId":"1:1:android:x","apiKey":"AIza","projectId":"openline","gcmSenderId":"123"}}"""
        val me = Gson().fromJson(json, Me::class.java)
        assertEquals("ada@house.test", me.email)
        assertTrue(me.firebase.isComplete())
        assertEquals("1:1:android:x", me.firebase?.applicationId)
        assertEquals("123", me.firebase?.gcmSenderId)
        assertFalse(me.androidWakePush)
    }

    @Test
    fun gsonReadsAndroidWakePush() {
        val json = """{"email":"ada@house.test","androidWakePush":true}"""
        val me = Gson().fromJson(json, Me::class.java)
        assertTrue(me.androidWakePush)
    }

    @Test
    fun incompleteConfigIsRejected() {
        assertFalse(FirebaseClientConfig(applicationId = "1:1:android:x").isComplete())
        assertFalse(null.isComplete())
    }
}
