package com.lukevo.openline.sync

import com.lukevo.openline.data.Conversation
import com.lukevo.openline.data.HouseholdCall
import com.lukevo.openline.data.Inbox
import com.lukevo.openline.data.PhoneFormat
import com.lukevo.openline.data.SmsMessage
import com.lukevo.openline.data.Voicemail
import java.time.Duration
import java.time.Instant

enum class AlertKind { MESSAGE, MISSED_CALL, VOICEMAIL, ASSISTANT }

/**
 * @param key identifies one event, so push and sync announce it only once.
 * @param tag identifies the notification slot; a newer event with the same tag replaces it.
 * @param route encoded [com.lukevo.openline.ui.Route] opened on tap.
 */
data class Alert(
    val kind: AlertKind,
    val key: String,
    val tag: String,
    val title: String,
    val body: String,
    val route: String,
)

data class AlertPrefs(
    val notifySms: Boolean,
    val notifyCalls: Boolean,
    val doNotRing: Boolean,
)

object AlertPolicy {
    /** Older events are history, not news. */
    private val MAX_AGE: Duration = Duration.ofHours(48)

    fun messageTag(peer: String?): String = "sms:${PhoneFormat.phoneKey(peer)}"

    fun voicemailTag(id: String): String = "vm:$id"

    /**
     * Alerts the push payload alone can describe. A `call_ended` push does not say whether
     * anyone answered, so missed calls come from [fromSync].
     */
    fun fromPush(data: Map<String, String>): Alert? {
        val title = data["title"].orEmpty()
        val body = data["body"].orEmpty()
        val from = data["fromE164"]
        return when (data["type"]) {
            "sms" -> {
                val id = data["messageId"]?.ifBlank { null } ?: return null
                Alert(
                    AlertKind.MESSAGE,
                    key = "sms:$id",
                    tag = messageTag(from),
                    title = title.ifBlank { "New message" },
                    body = body.ifBlank { "New text message" },
                    route = chatRoute(from),
                )
            }
            "voicemail" -> {
                val id = data["voicemailId"]?.ifBlank { null } ?: return null
                Alert(
                    AlertKind.VOICEMAIL,
                    key = voicemailTag(id),
                    tag = voicemailTag(id),
                    title = title.ifBlank { "New voicemail" },
                    body = body.ifBlank { PhoneFormat.phone(from) },
                    route = "voicemail",
                )
            }
            "agent_message" -> {
                val id = data["twilioCallSid"]?.ifBlank { null } ?: return null
                Alert(
                    AlertKind.ASSISTANT,
                    key = "agent:$id",
                    tag = "agent:$id",
                    title = title.ifBlank { "OpenLine assistant" },
                    body = body.ifBlank { "Assistant finished a call." },
                    route = chatRoute(from),
                )
            }
            else -> null
        }
    }

    /** Unread texts, unheard voicemail, and missed calls newer than [since], oldest first. */
    fun fromSync(
        calls: Collection<HouseholdCall>,
        conversations: Collection<Conversation>,
        messages: Collection<SmsMessage>,
        voicemails: Collection<Voicemail>,
        prefs: AlertPrefs,
        identity: String?,
        since: Instant,
        now: Instant,
    ): List<Alert> {
        val cutoff = maxOf(since, now.minus(MAX_AGE))
        val found = mutableListOf<Pair<Instant, Alert>>()

        fun consider(iso: String?, alert: () -> Alert) {
            val at = PhoneFormat.instant(iso) ?: return
            if (at.isAfter(cutoff)) found += at to alert()
        }

        if (prefs.notifySms) {
            val threads = conversations.toList()
            messages.forEach { message ->
                if (!PhoneFormat.isInbound(message.direction)) return@forEach
                if (Inbox.conversationByPeer(threads, message.fromE164)?.unread == false) return@forEach
                consider(message.createdAt) {
                    Alert(
                        AlertKind.MESSAGE,
                        key = "sms:${message.id}",
                        tag = messageTag(message.fromE164),
                        title = "Text from ${PhoneFormat.phone(message.fromE164)}",
                        body = message.body?.ifBlank { null } ?: "New text message",
                        route = chatRoute(message.fromE164),
                    )
                }
            }
        }

        if (prefs.notifyCalls) {
            voicemails.forEach { voicemail ->
                if (voicemail.listenedAt != null) return@forEach
                consider(voicemail.createdAt) {
                    val from = Inbox.voicemailFrom(voicemail, calls.toList())
                    Alert(
                        AlertKind.VOICEMAIL,
                        key = voicemailTag(voicemail.id),
                        tag = voicemailTag(voicemail.id),
                        title = "New voicemail",
                        body = PhoneFormat.phone(from),
                        route = "voicemail",
                    )
                }
            }
        }

        if (prefs.notifyCalls && !prefs.doNotRing) {
            calls.forEach { call ->
                if (!isUnanswered(call) || PhoneFormat.isFromIdentity(call.fromE164, identity)) return@forEach
                consider(call.endedAt ?: call.updatedAt ?: call.startedAt) {
                    Alert(
                        AlertKind.MISSED_CALL,
                        key = "missed:${call.twilioCallSid}",
                        tag = "missed:${call.twilioCallSid}",
                        title = "Missed call",
                        body = PhoneFormat.phone(call.fromE164),
                        route = chatRoute(call.fromE164),
                    )
                }
            }
        }

        return found.sortedBy { it.first }.map { it.second }
    }

    /**
     * An inbound call that ended without anyone here acting on it. Status alone is not enough:
     * a caller hanging up can arrive as `completed`, and a declined call is stored as `canceled`.
     */
    private fun isUnanswered(call: HouseholdCall): Boolean {
        if (!PhoneFormat.isInbound(call.direction)) return false
        if (!call.answeredByIdentity.isNullOrBlank() || !call.answeredByEmail.isNullOrBlank()) return false
        if (call.agentTurnCount > 0) return false
        return call.status.orEmpty().lowercase() in
            setOf("no-answer", "canceled", "cancelled", "completed", "voicemail")
    }

    private fun chatRoute(peer: String?): String =
        if (peer.isNullOrBlank() || peer.startsWith("client:", ignoreCase = true)) "home" else "chat:$peer"
}
