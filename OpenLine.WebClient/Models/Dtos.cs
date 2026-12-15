using System.Text.Json.Serialization;

namespace OpenLine.WebClient.Models;

public sealed record MeDto(
    string? Email,
    string? Name,
    bool NotifySms,
    bool NotifyCalls,
    bool DoNotRing,
    int RingTimeoutSec,
    string? HoldMusicUrl,
    string? AgentPrompt,
    string? Provider = null,
    string? DefaultE164 = null,
    string? Role = null,
    bool IsOwner = false);

public sealed record HouseholdUserDto(string Email, string? Name, string Role, DateTimeOffset CreatedAt);

public sealed record HouseholdUsersResponse(IReadOnlyList<HouseholdUserDto>? Users);

public sealed record SetHouseholdUserRequest(string Email, string Role);

public sealed record SetUserResult(HouseholdUserDto? User);

public sealed class OperatorConfigDto
{
    public string? TelephonyProvider { get; set; }
    public string? TwilioAccountSid { get; set; }
    public bool TwilioAuthTokenSet { get; set; }
    public string? TwilioApiKey { get; set; }
    public bool TwilioApiSecretSet { get; set; }
    public string? TwilioTwimlAppSid { get; set; }
    public string? TwilioPhoneNumber { get; set; }
    public string? TwilioPublicOrigin { get; set; }
    public string? TwilioPushCredentialSid { get; set; }
    public string? SignalwireSpace { get; set; }
    public string? SignalwireProjectId { get; set; }
    public bool SignalwireApiTokenSet { get; set; }
    public bool SignalwireSigningKeySet { get; set; }
    public string? SignalwirePhoneNumber { get; set; }
    public string? SignalwireApplicationSid { get; set; }
    public string? SignalwirePublicOrigin { get; set; }
    public string? SignalwireDial { get; set; }
    public string? VapidPublicKey { get; set; }
    public bool VapidPrivateKeySet { get; set; }
    public string? VapidSubject { get; set; }
    public bool GeminiApiKeySet { get; set; }
}

public sealed class OperatorSaveRequest
{
    public string? TelephonyProvider { get; set; }
    public string? TwilioAccountSid { get; set; }
    public string? TwilioAuthToken { get; set; }
    public string? TwilioApiKey { get; set; }
    public string? TwilioApiSecret { get; set; }
    public string? TwilioTwimlAppSid { get; set; }
    public string? TwilioPhoneNumber { get; set; }
    public string? TwilioPublicOrigin { get; set; }
    public string? TwilioPushCredentialSid { get; set; }
    public string? SignalwireSpace { get; set; }
    public string? SignalwireProjectId { get; set; }
    public string? SignalwireApiToken { get; set; }
    public string? SignalwireSigningKey { get; set; }
    public string? SignalwirePhoneNumber { get; set; }
    public string? SignalwireApplicationSid { get; set; }
    public string? SignalwirePublicOrigin { get; set; }
    public string? SignalwireDial { get; set; }
    public string? VapidPublicKey { get; set; }
    public string? VapidPrivateKey { get; set; }
    public string? VapidSubject { get; set; }
    public string? GeminiApiKey { get; set; }
}

public sealed record NumberDto(string E164, string? Label, bool IsDefault);

public sealed record NumbersResponse(
    string? Provider,
    string? DefaultE164,
    IReadOnlyList<NumberDto>? Numbers);

public sealed record SaveNumbersRequest(IReadOnlyList<NumberDto> Numbers);

public sealed record OutboundCallRequest(string To, string Sid, string? From = null);

public sealed record PlaceCallRequest(string To, string? From = null);

public sealed record UpdateMeRequest(
    string? Name,
    bool? NotifySms,
    bool? NotifyCalls,
    bool? DoNotRing,
    int? RingTimeoutSec,
    string? HoldMusicUrl,
    string? AgentPrompt);

public sealed record RegisterClientRequest(string Label);

public sealed record ClientDto(
    string Id,
    string Identity,
    string? Label,
    string? UserEmail,
    DateTimeOffset? LastSeen,
    DateTimeOffset? RevokedAt);

public sealed record ClientsResponse(IReadOnlyList<ClientDto>? Clients);

public sealed class PushSubscriptionDto
{
    public string Endpoint { get; set; } = "";
    [JsonPropertyName("p256dh")]
    public string P256dh { get; set; } = "";
    public string Auth { get; set; } = "";
}

public sealed record VoiceTokenDto(string Token, string Identity, int TtlSec, string? Provider = null);

public sealed record VapidDto(string PublicKey);

public sealed record ConversationDto(
    string Id,
    string? PeerE164,
    DateTimeOffset? LastMessageAt,
    string? LastBody,
    bool Unread = false,
    DateTimeOffset? LastReadAt = null);

public sealed record ConversationsResponse(IReadOnlyList<ConversationDto>? Conversations);

public sealed record MessageDto(
    string Id,
    string? ConversationId,
    string? Direction,
    string? FromE164,
    string? ToE164,
    string? Body,
    string? TwilioSid,
    DateTimeOffset CreatedAt,
    string? DeliveryStatus = null,
    string? ErrorCode = null,
    string? ErrorMessage = null,
    DateTimeOffset? UpdatedAt = null);

public sealed record MessagesResponse(IReadOnlyList<MessageDto>? Messages);

public sealed record SendSmsRequest(string To, string Body, string? From = null);

public sealed record CallDto(
    string Id,
    string? TwilioCallSid,
    string? Direction,
    string? FromE164,
    string? ToE164,
    string? Status,
    string? AnsweredByEmail,
    string? AnsweredByIdentity,
    DateTimeOffset? StartedAt,
    DateTimeOffset? EndedAt,
    int? DurationSec,
    DateTimeOffset? UpdatedAt,
    int AgentTurnCount = 0);

public sealed record AgentTurnDto(
    string? Role,
    string? Text,
    DateTimeOffset CreatedAt);

public sealed record AgentTranscriptResponse(IReadOnlyList<AgentTurnDto>? Turns);

public sealed record CallsResponse(IReadOnlyList<CallDto>? Calls);

public sealed record VoiceActiveRequest(bool Active);

public sealed record CallEnvelopeDto(CallDto? Call);

public sealed record CallActionConflictDto(
    string? Error,
    string? Status,
    string? AnsweredByEmail,
    string? AnsweredByIdentity);

public sealed class CallActionResult
{
    public bool Succeeded { get; init; }
    public bool Conflict { get; init; }
    public CallDto? Call { get; init; }
    public CallActionConflictDto? ConflictInfo { get; init; }
    public string? Error { get; init; }

    public static CallActionResult Ok(CallDto? call) => new() { Succeeded = true, Call = call };

    public static CallActionResult Lost(CallActionConflictDto? info) =>
        new() { Conflict = true, ConflictInfo = info, Error = info?.Error };

    public static CallActionResult Fail(string error) => new() { Error = error };
}

public sealed record VoicemailDto(
    string Id,
    string? CallId,
    string? FromE164,
    int? DurationSec,
    DateTimeOffset CreatedAt,
    DateTimeOffset? ListenedAt = null);

public sealed record VoicemailsResponse(IReadOnlyList<VoicemailDto>? Voicemails);

public sealed record SyncResponse(
    DateTimeOffset ServerTime,
    IReadOnlyList<ConversationDto>? Conversations,
    IReadOnlyList<MessageDto>? Messages,
    IReadOnlyList<CallDto>? Calls,
    IReadOnlyList<VoicemailDto>? Voicemails,
    IReadOnlyList<string>? RemovedVoicemailIds = null);
