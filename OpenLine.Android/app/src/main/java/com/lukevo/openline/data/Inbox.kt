package com.lukevo.openline.data

enum class InboxPreviewKind { Sms, Call, Missed }

data class InboxThread(
    val peerE164: String,
    val conversationId: String?,
    val lastAt: String?,
    val preview: String,
    val kind: InboxPreviewKind,
    val unread: Boolean,
)

sealed class TimelineItem {
    abstract val at: String

    data class Message(val message: SmsMessage) : TimelineItem() {
        override val at: String get() = message.createdAt.orEmpty()
    }

    data class Call(val call: HouseholdCall) : TimelineItem() {
        override val at: String get() = call.startedAt ?: call.updatedAt.orEmpty()
    }
}

/** Per-line inbox rules shared with the web client: SMS threads and calls merge by peer. */
object Inbox {
    fun threads(
        conversations: List<Conversation>,
        calls: List<HouseholdCall>,
        line: String?,
    ): List<InboxThread> {
        val byPeer = linkedMapOf<String, InboxThread>()
        conversations.forEach { conversation ->
            val peer = conversation.peerE164
            if (peer.isNullOrBlank()) return@forEach
            upsert(
                byPeer,
                InboxThread(
                    peerE164 = peer,
                    conversationId = conversation.id,
                    lastAt = conversation.lastMessageAt,
                    preview = conversation.lastBody.orEmpty(),
                    kind = InboxPreviewKind.Sms,
                    unread = conversation.unread,
                ),
            )
        }
        calls.forEach { call ->
            if (!callUsesLine(call, line)) return@forEach
            val peer = PhoneFormat.callPeerE164(call)
            if (peer.isNullOrBlank() || peer.startsWith("client:", ignoreCase = true)) return@forEach
            upsert(
                byPeer,
                InboxThread(
                    peerE164 = peer,
                    conversationId = conversationByPeer(conversations, peer)?.id,
                    lastAt = call.startedAt ?: call.updatedAt,
                    preview = PhoneFormat.callSummary(call),
                    kind = if (PhoneFormat.isMissed(call)) InboxPreviewKind.Missed else InboxPreviewKind.Call,
                    unread = false,
                ),
            )
        }
        return byPeer.values.sortedByDescending { stamp(it.lastAt) }
    }

    fun timeline(
        conversationId: String?,
        peer: String?,
        messages: List<SmsMessage>,
        calls: List<HouseholdCall>,
        line: String?,
    ): List<TimelineItem> {
        val texts = if (conversationId.isNullOrBlank()) {
            emptyList()
        } else {
            messages.filter { it.conversationId == conversationId }.map { TimelineItem.Message(it) }
        }
        val callItems = callsForPeer(calls, peer, line).map { TimelineItem.Call(it) }
        return (texts + callItems).sortedBy { stamp(it.at) }
    }

    fun callsForPeer(calls: List<HouseholdCall>, peer: String?, line: String?): List<HouseholdCall> {
        if (peer.isNullOrBlank()) return emptyList()
        return calls.filter { PhoneFormat.samePhone(PhoneFormat.callPeerE164(it), peer) && callUsesLine(it, line) }
    }

    fun conversationByPeer(conversations: List<Conversation>, peer: String?): Conversation? =
        if (peer.isNullOrBlank()) null else conversations.firstOrNull { PhoneFormat.samePhone(it.peerE164, peer) }

    fun voicemailsForLine(
        voicemails: List<Voicemail>,
        calls: List<HouseholdCall>,
        line: String?,
    ): List<Voicemail> = voicemails.filter { voicemailUsesLine(it, calls, line) }

    fun lineNewCount(
        line: String?,
        conversations: List<Conversation>,
        calls: List<HouseholdCall>,
        voicemails: List<Voicemail>,
    ): Int {
        if (line.isNullOrBlank()) return 0
        val unheard = voicemails.count { it.listenedAt == null && voicemailUsesLine(it, calls, line) }
        val unread = conversations.count { it.unread && conversationTouchesLine(it, calls, line) }
        return unheard + unread
    }

    fun voicemailFrom(voicemail: Voicemail, calls: List<HouseholdCall>): String? {
        if (!voicemail.fromE164.isNullOrBlank()) return voicemail.fromE164
        val call = calls.firstOrNull { it.id == voicemail.callId } ?: return null
        return PhoneFormat.callPeerE164(call)
    }

    private fun callUsesLine(call: HouseholdCall, line: String?): Boolean {
        if (line.isNullOrBlank()) return true
        val household = PhoneFormat.callLineE164(call)
        return household.isNullOrBlank() || PhoneFormat.samePhone(household, line)
    }

    private fun voicemailUsesLine(voicemail: Voicemail, calls: List<HouseholdCall>, line: String?): Boolean {
        if (line.isNullOrBlank()) return true
        val call = calls.firstOrNull { it.id == voicemail.callId } ?: return true
        return callUsesLine(call, line)
    }

    private fun conversationTouchesLine(conversation: Conversation, calls: List<HouseholdCall>, line: String): Boolean {
        val related = calls.filter { PhoneFormat.samePhone(PhoneFormat.callPeerE164(it), conversation.peerE164) }
        return related.isEmpty() || related.any { callUsesLine(it, line) }
    }

    private fun upsert(byPeer: MutableMap<String, InboxThread>, thread: InboxThread) {
        val key = PhoneFormat.phoneKey(thread.peerE164)
        if (key.isEmpty()) return
        val existing = byPeer[key]
        if (existing == null) {
            byPeer[key] = thread
            return
        }
        val newer = if (stamp(thread.lastAt) >= stamp(existing.lastAt)) thread else existing
        val older = if (newer === thread) existing else thread
        byPeer[key] = newer.copy(
            conversationId = newer.conversationId ?: older.conversationId,
            unread = existing.unread || thread.unread,
        )
    }

    private fun stamp(iso: String?): Long = PhoneFormat.instant(iso)?.toEpochMilli() ?: Long.MIN_VALUE
}
