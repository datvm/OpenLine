namespace OpenLine.WebClient.Models;

public enum InboxPreviewKind
{
    Sms,
    Call,
    Missed
}

public sealed record InboxThread(
    string PeerE164,
    string? ConversationId,
    DateTimeOffset? LastAt,
    string Preview,
    InboxPreviewKind Kind,
    bool Unread);
