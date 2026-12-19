package com.lukevo.openline.data

data class Me(
    val email: String? = null,
    val name: String? = null,
    val notifySms: Boolean = true,
    val notifyCalls: Boolean = true,
    val doNotRing: Boolean = false,
    val ringTimeoutSec: Int = 20,
    val holdMusicUrl: String? = null,
    val agentPrompt: String? = null,
    val role: String? = null,
    val isOwner: Boolean = false,
    val assistantAvailable: Boolean = false,
    val provider: String? = null,
    val defaultE164: String? = null,
    val firebase: FirebaseClientConfig? = null,
    val androidWakePush: Boolean = false,
) {
    val owner: Boolean get() = isOwner || role.equals("owner", ignoreCase = true)
}

data class FirebaseClientConfig(
    val applicationId: String? = null,
    val apiKey: String? = null,
    val projectId: String? = null,
    val gcmSenderId: String? = null,
)

fun FirebaseClientConfig?.isComplete(): Boolean =
    this != null &&
        !applicationId.isNullOrBlank() &&
        !apiKey.isNullOrBlank() &&
        !projectId.isNullOrBlank() &&
        !gcmSenderId.isNullOrBlank()

data class HouseholdNumber(
    val e164: String = "",
    val label: String? = null,
    val isDefault: Boolean = false,
)

data class NumbersResponse(
    val provider: String? = null,
    val defaultE164: String? = null,
    val numbers: List<HouseholdNumber>? = null,
)

data class SaveNumbersRequest(val numbers: List<HouseholdNumber>)

data class MeUpdate(
    val name: String?,
    val notifySms: Boolean,
    val notifyCalls: Boolean,
    val doNotRing: Boolean,
    val ringTimeoutSec: Int,
    val holdMusicUrl: String?,
    val agentPrompt: String?,
)

data class HouseholdUser(
    val email: String = "",
    val name: String? = null,
    val role: String? = null,
    val createdAt: String? = null,
) {
    val owner: Boolean get() = role.equals("owner", ignoreCase = true)
}

data class HouseholdUsersResponse(val users: List<HouseholdUser>? = null)

data class SetUserResult(val user: HouseholdUser? = null)

data class ProviderNumber(
    val e164: String = "",
    val label: String? = null,
    val sid: String? = null,
)

data class ProviderNumbersResponse(
    val provider: String? = null,
    val numbers: List<ProviderNumber>? = null,
)

data class AgentTurn(
    val role: String? = null,
    val text: String? = null,
    val createdAt: String? = null,
)

data class AgentTranscript(val turns: List<AgentTurn>? = null)

data class RegisteredClient(
    val id: String = "",
    val identity: String = "",
    val label: String? = null,
)

data class ClientDevice(
    val id: String = "",
    val identity: String? = null,
    val label: String? = null,
    val userEmail: String? = null,
    val lastSeen: String? = null,
    val revokedAt: String? = null,
)

data class ClientList(val clients: List<ClientDevice>? = null)

data class Conversation(
    val id: String = "",
    val peerE164: String? = null,
    val lastMessageAt: String? = null,
    val lastBody: String? = null,
    val unread: Boolean = false,
    val lastReadAt: String? = null,
)

data class ConversationList(val conversations: List<Conversation>? = null)

data class SmsMessage(
    val id: String = "",
    val conversationId: String? = null,
    val direction: String? = null,
    val fromE164: String? = null,
    val toE164: String? = null,
    val body: String? = null,
    val twilioSid: String? = null,
    val deliveryStatus: String? = null,
    val errorMessage: String? = null,
    val createdAt: String? = null,
)

data class MessageList(val messages: List<SmsMessage>? = null)

data class HouseholdCall(
    val id: String = "",
    val twilioCallSid: String = "",
    val direction: String? = null,
    val fromE164: String? = null,
    val toE164: String? = null,
    val status: String? = null,
    val answeredByEmail: String? = null,
    val answeredByIdentity: String? = null,
    val startedAt: String? = null,
    val endedAt: String? = null,
    val durationSec: Int? = null,
    val updatedAt: String? = null,
    val agentTurnCount: Int = 0,
)

data class CallList(val calls: List<HouseholdCall>? = null)

data class CallEnvelope(val call: HouseholdCall? = null)

data class Voicemail(
    val id: String = "",
    val callId: String? = null,
    val fromE164: String? = null,
    val durationSec: Int? = null,
    val createdAt: String? = null,
    val listenedAt: String? = null,
)

data class VoicemailList(val voicemails: List<Voicemail>? = null)

data class SyncPayload(
    val serverTime: String? = null,
    val conversations: List<Conversation>? = null,
    val messages: List<SmsMessage>? = null,
    val calls: List<HouseholdCall>? = null,
    val voicemails: List<Voicemail>? = null,
    val removedVoicemailIds: List<String>? = null,
)

data class VoiceToken(
    val token: String = "",
    val identity: String = "",
    val ttlSec: Int = 0,
    val provider: String = "twilio",
    val firebase: FirebaseClientConfig? = null,
)

data class ErrorBody(val error: String? = null)

data class ConflictBody(
    val error: String? = null,
    val status: String? = null,
    val answeredByEmail: String? = null,
    val answeredByIdentity: String? = null,
)

sealed class CallActionResult {
    data class Ok(val call: HouseholdCall?) : CallActionResult()
    data class Conflict(
        val error: String,
        val status: String?,
        val answeredByEmail: String?,
        val answeredByIdentity: String?,
    ) : CallActionResult()

    data class Failed(val error: String) : CallActionResult()
}
