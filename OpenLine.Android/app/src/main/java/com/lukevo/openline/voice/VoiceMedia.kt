package com.lukevo.openline.voice

import com.lukevo.openline.data.VoiceToken

interface VoiceMedia {
    fun handleRemoteMessage(data: Map<String, String>): Boolean
    fun onFcmToken(token: String)
    suspend fun ensureRegistered(issued: VoiceToken): Boolean
    fun armAutoAccept()
    fun disarmAndRejectPending()
    fun connect(e164: String, fromE164: String?)
    fun disconnect()
    fun setMuted(muted: Boolean)
    fun setSpeaker(on: Boolean)
    fun sendDigit(digit: Char)
    fun unregister()
}
