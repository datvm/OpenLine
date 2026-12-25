using Microsoft.JSInterop;
using OpenLine.WebClient.Models;

namespace OpenLine.WebClient.Services;

public sealed class AppState : IAsyncDisposable
{
    private readonly ApiClient _api;
    private readonly LocalStore _store;
    private readonly VisibilityService _visibility;
    private readonly IJSRuntime _js;
    private readonly CancellationTokenSource _cts = new();
    private readonly Dictionary<string, ConversationDto> _conversations = new(StringComparer.Ordinal);
    private readonly Dictionary<string, MessageDto> _messages = new(StringComparer.Ordinal);
    private readonly Dictionary<string, CallDto> _calls = new(StringComparer.Ordinal);
    private readonly Dictionary<string, VoicemailDto> _voicemails = new(StringComparer.Ordinal);
    private readonly HashSet<string> _readInFlight = new(StringComparer.Ordinal);
    private readonly Dictionary<string, DateTimeOffset> _readBackoffUntil = new(StringComparer.Ordinal);
    private readonly HashSet<string> _incomingClosedSids = new(StringComparer.Ordinal);
    private bool _incomingDismissed;
    private bool _awaitingVoiceAccept;
    private bool _voiceWasLive;

    private bool _started;
    private bool _bootstrapped;
    private string _since = "1970-01-01T00:00:00.000Z";

    public AppState(
        ApiClient api,
        VoiceClient voice,
        LocalStore store,
        VisibilityService visibility,
        IJSRuntime js)
    {
        _api = api;
        Voice = voice;
        _store = store;
        _visibility = visibility;
        _js = js;

        _api.StatusChanged += Notify;
        Voice.Changed += OnVoiceChanged;
    }

    public VoiceClient Voice { get; }

    public MeDto? Me { get; private set; }
    public bool IsOwner =>
        Me?.IsOwner == true
        || string.Equals(Me?.Role, "owner", StringComparison.OrdinalIgnoreCase);
    public string? ClientId { get; private set; }
    public string? ClientIdentity { get; private set; }
    public IReadOnlyList<ClientDto> Clients { get; private set; } = [];
    public IReadOnlyList<HouseholdUserDto> HouseholdUsers { get; private set; } = [];
    public OperatorConfigDto? Operator { get; private set; }
    public IReadOnlyList<NumberDto> Numbers { get; private set; } = [];
    public string? SelectedFrom { get; private set; }
    public string Provider =>
        string.IsNullOrWhiteSpace(Me?.Provider) ? "twilio" : Me.Provider.Trim().ToLowerInvariant();
    public bool AssistantAvailable =>
        Me?.AssistantAvailable == true
        || (Operator is not null
            && Provider != "signalwire"
            && Operator.Flag("geminiApiKeySet"));
    public bool Ready { get; private set; }

    /// <summary>
    /// True until the first successful <c>Device.register()</c> in this session.
    /// Stays true so bootstrap and page load never auto-register (browsers need a
    /// user gesture for mic/WebRTC). Answer, outbound Call, and take-over call
    /// <see cref="EnsureVoiceRegisteredAsync"/> from those existing button clicks.
    /// After it is false, a hidden tab unregisters and a visible tab re-registers
    /// with no banner.
    /// </summary>
    public bool VoiceNeedsGesture { get; private set; } = true;
    public bool ShowMicSetup { get; private set; }
    public string MicrophoneStatus { get; private set; } = "unknown";
    public bool PushEnabled { get; private set; }
    public string? ActionError { get; private set; }
    public string? ActionNotice { get; private set; }

    public bool ApiUnreachable => _api.Unreachable;
    public string? ApiError => _api.LastError;

    public event Action? Changed;

    public IReadOnlyList<ConversationDto> Conversations =>
        _conversations.Values
            .OrderByDescending(c => c.LastMessageAt ?? DateTimeOffset.MinValue)
            .ToList();

    public IReadOnlyList<CallDto> Calls =>
        _calls.Values
            .OrderByDescending(c => c.StartedAt ?? c.UpdatedAt ?? DateTimeOffset.MinValue)
            .ToList();

    public IReadOnlyList<VoicemailDto> Voicemails =>
        _voicemails.Values
            .OrderByDescending(v => v.CreatedAt)
            .ToList();

    public int UnreadConversationCount => _conversations.Values.Count(c => c.Unread);

    public int UnheardVoicemailCount => _voicemails.Values.Count(v => v.ListenedAt is null);

    public CallDto? RemoteActiveCall =>
        Calls.FirstOrDefault(c =>
            IsLiveStatus(c.Status)
            && !string.IsNullOrEmpty(c.AnsweredByIdentity)
            && !string.Equals(c.AnsweredByIdentity, ClientIdentity, StringComparison.Ordinal));

    public CallDto? RingingCall =>
        Calls.FirstOrDefault(c =>
            string.Equals(c.Direction, "inbound", StringComparison.OrdinalIgnoreCase)
            && (string.Equals(c.Status, "ringing", StringComparison.OrdinalIgnoreCase)
                || string.Equals(c.Status, "queued", StringComparison.OrdinalIgnoreCase)));

    public CallDto? BotCall =>
        Calls.FirstOrDefault(c =>
            string.Equals(c.Direction, "inbound", StringComparison.OrdinalIgnoreCase)
            && string.Equals(c.Status, "bot", StringComparison.OrdinalIgnoreCase));

    public IReadOnlyList<AgentTurnDto> BotTranscript { get; private set; } = [];

    /// <summary>
    /// True after this browser claimed the inbound call and before the Voice SDK
    /// connects. Distinct from <see cref="ShowIncoming"/> so Answer/Voicemail
    /// are not left on screen after a successful claim.
    /// </summary>
    public bool ShowConnecting =>
        _awaitingVoiceAccept
        && !Voice.IsConnected
        && !Voice.IsCalling
        && ClaimedInboundAwaitingAccept() is not null;

    public bool IncomingActionBusy { get; private set; }

    public bool ShowIncoming
    {
        get
        {
            if (Voice.IsConnected || Voice.IsCalling || ShowConnecting)
                return false;
            if (!string.IsNullOrEmpty(Voice.LastError))
                return false;
            if (PlacedByThisClient(IncomingSyncedCall()) || PlacedByThisClient(RingingCall))
                return false;
            if (_incomingDismissed || IsIncomingClosed(IncomingParentSid()))
                return false;
            if (IsEndedOrVoicemail(IncomingSyncedCall()?.Status) || IsEndedOrVoicemail(RingingCall?.Status))
                return false;
            if (IsAbandonedIncoming(IncomingSyncedCall()) || IsAbandonedIncoming(RingingCall))
                return false;
            // Do not ring, or call notifications off: mute this user only.
            if (IncomingMutedForThisUser)
                return false;
            if (Voice.IsIncoming)
                return IncomingStillClaimable();
            if (RingingCall is not null)
                return IncomingStillClaimable();
            return false;
        }
    }

    /// <summary>
    /// Mutes the incoming banner on this user's devices. Other household members still ring.
    /// </summary>
    private bool IncomingMutedForThisUser =>
        Me is { DoNotRing: true } || Me is { NotifyCalls: false };

    public string? IncomingCallerDisplay
    {
        get
        {
            if (!string.IsNullOrWhiteSpace(Voice.IncomingFrom)
                && !Voice.IncomingFrom.StartsWith("client:", StringComparison.OrdinalIgnoreCase))
            {
                return Voice.IncomingFrom;
            }

            return IncomingSyncedCall()?.FromE164
                ?? RingingCall?.FromE164
                ?? ClaimedInboundAwaitingAccept()?.FromE164
                ?? Voice.IncomingFrom;
        }
    }

    public IReadOnlyList<MessageDto> MessagesFor(string conversationId) =>
        _messages.Values
            .Where(m => string.Equals(m.ConversationId, conversationId, StringComparison.Ordinal))
            .OrderBy(m => m.CreatedAt)
            .ToList();

    public ConversationDto? Conversation(string id) =>
        _conversations.TryGetValue(id, out var c) ? c : null;

    public ConversationDto? ConversationByPeer(string? e164) =>
        string.IsNullOrWhiteSpace(e164)
            ? null
            : _conversations.Values.FirstOrDefault(c => Display.SamePhone(c.PeerE164, e164));

    public IReadOnlyList<InboxThread> InboxThreads
    {
        get
        {
            var byPeer = new Dictionary<string, InboxThread>(StringComparer.Ordinal);
            foreach (var conversation in _conversations.Values)
            {
                if (string.IsNullOrWhiteSpace(conversation.PeerE164))
                    continue;
                UpsertInbox(byPeer, new InboxThread(
                    conversation.PeerE164,
                    conversation.Id,
                    conversation.LastMessageAt,
                    conversation.LastBody ?? "",
                    InboxPreviewKind.Sms,
                    conversation.Unread));
            }

            foreach (var call in _calls.Values)
            {
                if (!CallUsesSelectedLine(call))
                    continue;
                var peer = Display.CallPeerE164(call);
                if (string.IsNullOrWhiteSpace(peer))
                    continue;
                UpsertInbox(byPeer, new InboxThread(
                    peer,
                    ConversationByPeer(peer)?.Id,
                    call.StartedAt ?? call.UpdatedAt,
                    Display.CallSummary(call),
                    Display.IsMissed(call) ? InboxPreviewKind.Missed : InboxPreviewKind.Call,
                    Unread: false));
            }

            return byPeer.Values
                .OrderByDescending(t => t.LastAt ?? DateTimeOffset.MinValue)
                .ToList();
        }
    }

    public IReadOnlyList<CallDto> CallsForPeer(string? e164) =>
        string.IsNullOrWhiteSpace(e164)
            ? []
            : Calls.Where(c => Display.SamePhone(Display.CallPeerE164(c), e164) && CallUsesSelectedLine(c)).ToList();

    public IReadOnlyList<VoicemailDto> VoicemailsForSelectedLine =>
        Voicemails.Where(VoicemailUsesSelectedLine).ToList();

    public int UnheardVoicemailCountForSelectedLine =>
        VoicemailsForSelectedLine.Count(v => v.ListenedAt is null);

    public int LineNewCount(string? e164)
    {
        if (string.IsNullOrWhiteSpace(e164))
            return 0;

        var voicemail = _voicemails.Values.Count(v => v.ListenedAt is null && VoicemailUsesLine(v, e164));
        var unread = _conversations.Values.Count(c => c.Unread && ConversationTouchesLine(c, e164));
        return voicemail + unread;
    }

    public bool IsHouseholdNumber(string? e164) =>
        Numbers.Any(n => Display.SamePhone(n.E164, e164));

    public async Task SignOutAsync()
    {
        try
        {
            await _api.LogoutAsync();
        }
        catch
        {
            // Access logout still runs in the browser.
        }

        await _store.ClearAsync();
        try
        {
            await _js.InvokeVoidAsync("openLineApp.signOut");
        }
        catch
        {
            // ignore
        }
    }

    public async Task InitializeAsync()
    {
        if (_started)
            return;
        _started = true;

        await _visibility.StartAsync();
        _visibility.Changed += OnVisibilityChanged;

        await TryBootstrapAsync(_cts.Token);
        Ready = true;
        Notify();

        _ = RunLoopsAsync(_cts.Token);
        _ = RefreshMicrophonePromptAsync();
    }

    public async Task EnsureVoiceRegisteredAsync()
    {
        ActionError = null;
        Voice.ClearError();
        if (!Voice.IsInitialized)
        {
            if (!string.IsNullOrEmpty(ClientIdentity))
            {
                var token = await _api.GetVoiceTokenAsync(ClientIdentity);
                if (token is not null && !string.IsNullOrEmpty(token.Token))
                    await Voice.InitAsync(token.Token, token.Identity ?? ClientIdentity, token.Provider ?? Provider);
            }

            if (!Voice.IsInitialized)
            {
                ActionError = _api.LastError
                    ?? "Voice is not ready. Open Settings, Provider and save the active carrier’s credentials.";
                Notify();
                return;
            }
        }

        try
        {
            if (!Voice.IsRegistered)
                await Voice.RegisterAsync();

            VoiceNeedsGesture = false;
            await PutVoiceActiveAsync(true);
            BindVoicePresenceWatch();
            ApplyMicrophoneStatus(await Voice.GetMicrophoneStatusAsync(), promptIfMissing: false);
            Notify();
        }
        catch (Exception ex)
        {
            ActionError = ex.Message;
            Notify();
        }
    }

    public async Task AcceptIncomingAsync()
    {
        ActionError = null;
        ActionNotice = null;
        IncomingActionBusy = true;
        Notify();
        try
        {
            var sid = IncomingParentSid();
            if (string.IsNullOrEmpty(sid))
            {
                ActionError = "Could not answer: missing call id.";
                return;
            }

            if (!await EnsureMicrophoneForCallAsync())
                return;

            await EnsureVoiceRegisteredAsync();
            if (!Voice.IsRegistered)
            {
                ActionError ??= Voice.LastError ?? _api.LastError ?? "Voice is not ready.";
                return;
            }

            await Voice.ArmAutoAcceptAsync();
            var result = await _api.AnswerCallAsync(sid);
            ApplyCallAction(result);
            if (result.Conflict)
            {
                await Voice.DisarmAutoAcceptAsync();
                await DismissIncomingAsync(sid, result.ConflictInfo?.Status ?? result.Call?.Status);
                return;
            }

            if (!result.Succeeded)
            {
                await Voice.DisarmAutoAcceptAsync();
                ActionError = result.Error ?? "Could not answer.";
                return;
            }

            if (result.Call is null)
                RememberClaimedCall(sid);

            _awaitingVoiceAccept = true;

            try
            {
                await Voice.StopRingtoneAsync();
            }
            catch
            {
                // Autoplay/ringtone may already be gone.
            }
        }
        catch (Exception ex)
        {
            ActionError = ex.Message;
        }
        finally
        {
            IncomingActionBusy = false;
            Notify();
        }
    }

    public async Task HandToAssistantAsync()
    {
        ActionError = null;
        ActionNotice = null;
        IncomingActionBusy = true;
        Notify();
        try
        {
            if (!AssistantAvailable)
            {
                ActionError = "The assistant is not configured.";
                return;
            }

            var sid = RingingCall?.TwilioCallSid ?? IncomingParentSid();
            if (string.IsNullOrEmpty(sid))
            {
                ActionError = "Could not start the assistant: missing call id.";
                return;
            }

            var result = await _api.HandCallToBotAsync(sid);
            ApplyCallAction(result);
            if (result.Conflict)
            {
                await DismissIncomingAsync(sid, result.ConflictInfo?.Status ?? result.Call?.Status);
                return;
            }

            if (!result.Succeeded)
            {
                ActionError = result.Error ?? "Could not start the assistant.";
                return;
            }

            ActionNotice = "The assistant is answering.";
            Notify();
            await DismissIncomingAsync(sid, result.Call?.Status ?? "bot");
            await RefreshBotTranscriptAsync();
        }
        catch (Exception ex)
        {
            ActionError = ex.Message;
        }
        finally
        {
            IncomingActionBusy = false;
            Notify();
        }
    }

    public async Task TakeOverBotAsync()
    {
        ActionError = null;
        ActionNotice = null;
        IncomingActionBusy = true;
        Notify();
        try
        {
            var sid = BotCall?.TwilioCallSid;
            if (string.IsNullOrEmpty(sid))
            {
                ActionError = "Could not take over: the assistant is not on a call.";
                return;
            }

            if (!await EnsureMicrophoneForCallAsync())
                return;

            await EnsureVoiceRegisteredAsync();
            if (!Voice.IsRegistered)
            {
                ActionError ??= Voice.LastError ?? _api.LastError ?? "Voice is not ready.";
                return;
            }

            await Voice.ArmAutoAcceptAsync();
            var result = await _api.AnswerCallAsync(sid);
            ApplyCallAction(result);
            if (result.Conflict)
            {
                await Voice.DisarmAutoAcceptAsync();
                return;
            }

            if (!result.Succeeded)
            {
                await Voice.DisarmAutoAcceptAsync();
                ActionError = result.Error ?? "Could not take over the call.";
                return;
            }

            if (result.Call is null)
                RememberClaimedCall(sid);

            _awaitingVoiceAccept = true;
        }
        catch (Exception ex)
        {
            ActionError = ex.Message;
        }
        finally
        {
            IncomingActionBusy = false;
            Notify();
        }
    }

    public async Task EndBotCallAsync()
    {
        ActionError = null;
        ActionNotice = null;
        try
        {
            var sid = BotCall?.TwilioCallSid;
            if (string.IsNullOrEmpty(sid))
            {
                ActionError = "Could not end call: the assistant is not on a call.";
                Notify();
                return;
            }

            var result = await _api.HangupCallAsync(sid);
            ApplyCallAction(result);
            if (!result.Succeeded && !result.Conflict)
            {
                ActionError = result.Error ?? "Could not end call.";
                Notify();
                return;
            }

            BotTranscript = [];
            Notify();
        }
        catch (Exception ex)
        {
            ActionError = ex.Message;
            Notify();
        }
    }

    public async Task<IReadOnlyList<AgentTurnDto>> LoadTranscriptAsync(string sid)
    {
        var response = await _api.GetAgentTranscriptAsync(sid);
        return response?.Turns?.ToList() ?? [];
    }

    public async Task EndIncomingCallAsync()
    {
        ActionError = null;
        ActionNotice = null;
        IncomingActionBusy = true;
        Notify();
        try
        {
            var sid = IncomingParentSid();
            if (string.IsNullOrEmpty(sid))
            {
                ActionError = "Could not end call: missing call id.";
                return;
            }

            var result = await _api.HangupCallAsync(sid);
            ApplyCallAction(result);
            if (result.Conflict)
            {
                await DismissIncomingAsync(sid, result.ConflictInfo?.Status ?? result.Call?.Status);
                return;
            }

            if (!result.Succeeded)
            {
                ActionError = result.Error ?? "Could not end call.";
                return;
            }

            await DismissIncomingAsync(sid, result.Call?.Status ?? "canceled");
        }
        catch (Exception ex)
        {
            ActionError = ex.Message;
        }
        finally
        {
            IncomingActionBusy = false;
            Notify();
        }
    }

    public async Task SendIncomingToVoicemailAsync()
    {
        ActionError = null;
        ActionNotice = null;
        IncomingActionBusy = true;
        Notify();
        try
        {
            var sid = IncomingParentSid();
            if (string.IsNullOrEmpty(sid))
            {
                ActionError = "Could not send to voicemail: missing call id.";
                return;
            }

            var result = await _api.SendCallToVoicemailAsync(sid);
            ApplyCallAction(result);
            if (result.Conflict)
            {
                await DismissIncomingAsync(sid, result.ConflictInfo?.Status ?? result.Call?.Status);
                return;
            }

            if (!result.Succeeded)
            {
                ActionError = result.Error ?? "Could not send to voicemail.";
                return;
            }

            ActionNotice = "Sent to voicemail.";
            Notify();
            await DismissIncomingAsync(sid, result.Call?.Status ?? "voicemail");
        }
        catch (Exception ex)
        {
            ActionError = ex.Message;
        }
        finally
        {
            IncomingActionBusy = false;
            Notify();
        }
    }

    public async Task HangupAsync()
    {
        try
        {
            var claimedSid = ClaimedInboundAwaitingAccept()?.TwilioCallSid;
            _awaitingVoiceAccept = false;
            await Voice.HangupAsync();
            if (!string.IsNullOrEmpty(claimedSid))
            {
                var result = await _api.HangupCallAsync(claimedSid);
                ApplyCallAction(result);
                if (result.Succeeded || result.Conflict)
                    await DismissIncomingAsync(claimedSid, result.Call?.Status ?? result.ConflictInfo?.Status ?? "completed");
            }
            Notify();
        }
        catch (Exception ex)
        {
            ActionError = ex.Message;
            Notify();
        }
    }

    public Task SetMutedAsync(bool muted) => Voice.MuteAsync(muted);

    public Task<bool> SendDigitsAsync(string digits) => Voice.SendDigitsAsync(digits);

    public async Task RefreshMicrophonePromptAsync(bool promptIfMissing = true)
    {
        var status = await Voice.GetMicrophoneStatusAsync();
        ApplyMicrophoneStatus(status, promptIfMissing);
        if (string.Equals(status, "granted", StringComparison.OrdinalIgnoreCase)
            && Voice.IsInitialized
            && !Voice.IsRegistered)
        {
            try
            {
                await EnsureVoiceRegisteredAsync();
            }
            catch
            {
                VoiceNeedsGesture = true;
            }
        }
        Notify();
    }

    public async Task AllowMicrophoneAsync()
    {
        ActionError = null;
        try
        {
            var status = await Voice.RequestMicrophoneAsync();
            status = await Voice.GetMicrophoneStatusAsync();
            ApplyMicrophoneStatus(status, promptIfMissing: true);
            Notify();
            if (string.Equals(status, "granted", StringComparison.OrdinalIgnoreCase))
                await EnsureVoiceRegisteredAsync();
        }
        catch (Exception ex)
        {
            MicrophoneStatus = "denied";
            ShowMicSetup = true;
            ActionError = string.IsNullOrWhiteSpace(ex.Message)
                ? "Allow the microphone in the browser so this device can take incoming calls."
                : ex.Message;
            Notify();
        }
    }

    public void DismissMicSetup()
    {
        ShowMicSetup = false;
        Notify();
    }

    public async Task DismissCallChromeAsync()
    {
        Voice.ClearError();
        ActionError = null;
        ActionNotice = null;
        var call = IncomingSyncedCall() ?? RingingCall;
        if (call is not null && (IsEndedOrVoicemail(call.Status) || IsHandledAway(call)))
            await DismissIncomingAsync(call.TwilioCallSid, call.Status);
        else
            await IgnoreIncomingQuietlyAsync();
        try
        {
            await Voice.StopRingtoneAsync();
        }
        catch
        {
            // ignore
        }
        Notify();
    }

    public async Task SyncIncomingRingAsync(bool ringing)
    {
        try
        {
            if (ringing)
                await Voice.StartRingtoneAsync();
            else
                await Voice.StopRingtoneAsync();
        }
        catch
        {
            // Autoplay may block until a gesture; the mic prompt covers that.
        }
    }

    public async Task SetSelectedFromAsync(string? e164)
    {
        SelectedFrom = string.IsNullOrWhiteSpace(e164) ? null : e164.Trim();
        await _store.SetFromAsync(SelectedFrom);
        Notify();
    }

    public async Task<NumbersResponse?> SaveNumbersAsync(IReadOnlyList<NumberDto> numbers)
    {
        ActionError = null;
        var saved = await _api.SaveNumbersAsync(numbers);
        if (saved?.Numbers is null)
        {
            ActionError = _api.LastError ?? "Could not save household numbers.";
            Notify();
            return null;
        }

        ApplyNumbers(saved);
        Notify();
        return saved;
    }

    public async Task ConnectAsync(string e164)
    {
        ActionError = null;
        Voice.ClearError();
        if (Numbers.Count == 0)
        {
            ActionError = "No From number is configured. Open Settings, Phone numbers, save credentials, and load numbers from your carrier.";
            Notify();
            return;
        }

        try
        {
            await EnsureVoiceRegisteredAsync();
            if (!Voice.IsRegistered)
            {
                ActionError ??= Voice.LastError ?? _api.LastError ?? "Voice is not ready.";
                Notify();
                return;
            }

            if (string.Equals(Provider, "signalwire", StringComparison.OrdinalIgnoreCase))
            {
                await Voice.ArmAutoAcceptAsync();
                var placed = await _api.PlaceOutboundCallAsync(e164, SelectedFrom);
                if (!string.IsNullOrEmpty(SelectedFrom))
                    await _store.SetFromAsync(SelectedFrom);
                if (placed?.Call is not null)
                {
                    MergeCalls([placed.Call]);
                    return;
                }
                await Voice.DisarmAutoAcceptAsync();
                ActionError = _api.LastError ?? "Could not place the call.";
                Notify();
                return;
            }

            await Voice.ConnectAsync(e164, SelectedFrom);
            if (!string.IsNullOrEmpty(SelectedFrom))
                await _store.SetFromAsync(SelectedFrom);
        }
        catch (Exception ex)
        {
            ActionError = string.IsNullOrWhiteSpace(ex.Message) ? "Could not place the call." : ex.Message;
            Notify();
        }
    }

    public async Task<MessageDto?> SendSmsAsync(string to, string body)
    {
        ActionError = null;
        var message = await _api.SendSmsAsync(to, body, SelectedFrom);
        if (message is null)
        {
            ActionError = _api.LastError ?? "Could not send message.";
            Notify();
            return null;
        }

        var delivery = (message.DeliveryStatus ?? "").ToLowerInvariant();
        if (delivery is "undelivered" or "failed")
        {
            ActionError = string.IsNullOrWhiteSpace(message.ErrorMessage)
                ? "The message was not sent."
                : message.ErrorMessage;
        }

        MergeMessages([message]);
        if (!string.IsNullOrEmpty(message.ConversationId)
            && _conversations.TryGetValue(message.ConversationId, out var conv))
        {
            _conversations[message.ConversationId] = conv with
            {
                Unread = false,
                LastReadAt = DateTimeOffset.UtcNow
            };
        }

        Notify();
        return message;
    }

    public async Task MarkConversationReadAsync(string conversationId)
    {
        if (string.IsNullOrEmpty(conversationId))
            return;
        if (_conversations.TryGetValue(conversationId, out var current) && !current.Unread)
            return;
        if (_readBackoffUntil.TryGetValue(conversationId, out var notBefore) && DateTimeOffset.UtcNow < notBefore)
            return;
        if (!_readInFlight.Add(conversationId))
            return;

        try
        {
            if (current is not null)
            {
                _conversations[conversationId] = current with
                {
                    Unread = false,
                    LastReadAt = DateTimeOffset.UtcNow
                };
            }

            var updated = await _api.MarkConversationReadAsync(conversationId);
            if (updated is not null)
            {
                _readBackoffUntil.Remove(conversationId);
                MergeConversations([updated]);
                return;
            }

            // Leave the optimistic read. Restoring Unread and then Notify() makes
            // Thread.OnChanged call this again with no delay. A later sync can
            // mark the thread unread again; the backoff stops that from retrying
            // on every poll while the read endpoint is failing.
            _readBackoffUntil[conversationId] = DateTimeOffset.UtcNow.AddSeconds(30);
        }
        finally
        {
            _readInFlight.Remove(conversationId);
            Notify();
        }
    }

    public async Task SaveMeAsync(UpdateMeRequest request)
    {
        ActionError = null;
        var updated = await _api.UpdateMeAsync(request);
        if (updated is null)
        {
            ActionError = _api.LastError ?? "Could not save settings.";
            Notify();
            return;
        }

        Me = updated;
        Notify();
    }

    public async Task LoadClientsAsync()
    {
        var response = await _api.GetClientsAsync();
        if (response?.Clients is { } list)
        {
            Clients = list.ToList();
            Notify();
        }
    }

    public async Task LoadOwnerAdminAsync()
    {
        if (!IsOwner)
        {
            HouseholdUsers = [];
            Operator = null;
            Notify();
            return;
        }

        var users = await _api.GetUsersAsync();
        if (users?.Users is { } list)
            HouseholdUsers = list.ToList();

        Operator = await _api.GetOperatorAsync();
        Notify();
    }

    public async Task<ProviderNumbersResponse?> LoadProviderNumbersAsync()
    {
        ActionError = null;
        var listed = await _api.GetProviderNumbersAsync();
        if (listed?.Numbers is null)
        {
            ActionError = _api.LastError ?? "Could not list phone numbers from the carrier.";
            Notify();
            return null;
        }

        Notify();
        return listed;
    }

    public async Task<HouseholdUserDto?> SetHouseholdRoleAsync(string email, string role)
    {
        ActionError = null;
        var updated = await _api.SetUserRoleAsync(email, role);
        if (updated is null)
        {
            ActionError = _api.LastError ?? "Could not update household role.";
            Notify();
            return null;
        }

        await LoadOwnerAdminAsync();
        if (string.Equals(email, Me?.Email, StringComparison.OrdinalIgnoreCase) && Me is not null)
            Me = Me with { Role = updated.Role, IsOwner = string.Equals(updated.Role, "owner", StringComparison.OrdinalIgnoreCase) };
        Notify();
        return updated;
    }

    public async Task<OperatorConfigDto?> SaveOperatorAsync(IReadOnlyDictionary<string, object> request)
    {
        ActionError = null;
        var saved = await _api.SaveOperatorAsync(request);
        if (saved is null)
        {
            ActionError = _api.LastError ?? "Could not save operator settings.";
            Notify();
            return null;
        }

        Operator = saved;
        if (Me is not null)
        {
            var provider = string.IsNullOrWhiteSpace(saved.TelephonyProvider)
                ? Me.Provider
                : saved.TelephonyProvider;
            Me = Me with
            {
                Provider = provider,
                AssistantAvailable = !string.Equals(provider, "signalwire", StringComparison.OrdinalIgnoreCase)
                    && saved.Flag("geminiApiKeySet")
            };
        }
        Notify();
        return saved;
    }

    public async Task RevokeClientAsync(string id)
    {
        await _api.RevokeClientAsync(id);
        await LoadClientsAsync();
    }

    public async Task EnablePushAsync()
    {
        ActionError = null;
        if (string.IsNullOrEmpty(ClientId))
        {
            ActionError = "This device is not registered.";
            Notify();
            return;
        }

        var vapid = await _api.GetVapidAsync();
        if (vapid is null || string.IsNullOrWhiteSpace(vapid.PublicKey))
        {
            ActionError = "Push is not available.";
            Notify();
            return;
        }

        try
        {
            var sub = await _js.InvokeAsync<PushSubscriptionDto>("openLinePush.subscribe", vapid.PublicKey);
            if (sub is null || string.IsNullOrEmpty(sub.Endpoint))
            {
                ActionError = "Could not subscribe to push.";
                Notify();
                return;
            }

            await _api.PutPushAsync(ClientId, sub);
            PushEnabled = true;
            Notify();
        }
        catch (Exception ex)
        {
            ActionError = ex.Message;
            Notify();
        }
    }

    public async Task RefreshVoicemailsAsync()
    {
        var response = await _api.GetVoicemailsAsync();
        if (response?.Voicemails is { } list)
            MergeVoicemails(list);
        Notify();
    }

    public async Task MarkVoicemailListenedAsync(string id)
    {
        if (string.IsNullOrEmpty(id))
            return;
        if (_voicemails.TryGetValue(id, out var existing) && existing.ListenedAt is not null)
            return;

        if (existing is not null)
        {
            _voicemails[id] = existing with { ListenedAt = DateTimeOffset.UtcNow };
            Notify();
        }

        var updated = await _api.MarkVoicemailListenedAsync(id);
        if (updated is not null)
            MergeVoicemails([updated]);
        else if (existing is not null)
            _voicemails[id] = existing;
        Notify();
    }

    public async Task<bool> DeleteVoicemailAsync(string id)
    {
        ActionError = null;
        var deleted = await _api.DeleteVoicemailAsync(id);
        if (!deleted)
        {
            ActionError = "Could not delete voicemail.";
            Notify();
            return false;
        }

        _voicemails.Remove(id);
        Notify();
        return true;
    }

    public async Task LoadThreadAsync(string conversationId)
    {
        var response = await _api.GetConversationMessagesAsync(conversationId);
        if (response?.Messages is { } list)
            MergeMessages(list);
        Notify();
    }

    public void MergeMessages(IEnumerable<MessageDto> messages)
    {
        foreach (var message in messages)
        {
            if (string.IsNullOrEmpty(message.Id))
                continue;

            _messages[message.Id] = message;
            if (string.IsNullOrEmpty(message.ConversationId))
                continue;

            if (_conversations.TryGetValue(message.ConversationId, out var conv))
            {
                if (message.CreatedAt >= (conv.LastMessageAt ?? DateTimeOffset.MinValue))
                {
                    _conversations[message.ConversationId] = conv with
                    {
                        LastBody = message.Body,
                        LastMessageAt = message.CreatedAt
                    };
                }
            }
        }
    }

    private async Task TryBootstrapAsync(CancellationToken ct)
    {
        try
        {
            var identity = await _store.GetIdentityAsync();
            var clientId = await _store.GetClientIdAsync();
            ClientIdentity = identity;
            ClientId = clientId;
            _api.SetClientIdentity(identity);

            Me = await _api.GetMeAsync(ct);
            if (Me is null)
                return;

            await RefreshNumbersAsync(ct);

            if (string.IsNullOrEmpty(identity) || string.IsNullOrEmpty(clientId))
            {
                var label = await DeviceLabelAsync();
                var registered = await _api.RegisterClientAsync(label, ct);
                if (registered is not null
                    && !string.IsNullOrEmpty(registered.Id)
                    && !string.IsNullOrEmpty(registered.Identity))
                {
                    identity = registered.Identity;
                    clientId = registered.Id;
                    await _store.SetClientAsync(clientId, identity);
                    ClientIdentity = identity;
                    ClientId = clientId;
                    _api.SetClientIdentity(identity);
                }
            }

            if (!string.IsNullOrEmpty(identity))
            {
                var token = await _api.GetVoiceTokenAsync(identity, ct);
                if (token is null)
                {
                    var label = await DeviceLabelAsync();
                    var registered = await _api.RegisterClientAsync(label, ct);
                    if (registered is not null
                        && !string.IsNullOrEmpty(registered.Id)
                        && !string.IsNullOrEmpty(registered.Identity))
                    {
                        identity = registered.Identity;
                        clientId = registered.Id;
                        await _store.SetClientAsync(clientId, identity);
                        ClientIdentity = identity;
                        ClientId = clientId;
                        _api.SetClientIdentity(identity);
                        token = await _api.GetVoiceTokenAsync(identity, ct);
                    }
                }

                if (token is not null && !string.IsNullOrEmpty(token.Token))
                    await Voice.InitAsync(token.Token, token.Identity ?? identity, token.Provider ?? Provider);
            }

            var sync = await _api.SyncAsync(_since, ct);
            if (sync is not null)
                MergeSync(sync);

            BindVoicePresenceWatch();

            var conversations = await _api.GetConversationsAsync(ct);
            if (conversations?.Conversations is { } list)
                MergeConversations(list);

            _bootstrapped = Me is not null;
        }
        catch
        {
            // Banner handles unreachable API; never crash the WASM host.
        }
    }

    private async Task RunLoopsAsync(CancellationToken ct)
    {
        _ = TokenRefreshLoopAsync(ct);
        _ = CallTimerLoopAsync(ct);
        _ = VoiceHeartbeatLoopAsync(ct);

        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(2.5));
        try
        {
            while (await timer.WaitForNextTickAsync(ct))
            {
                if (!_visibility.IsVisible)
                    continue;

                if (!_bootstrapped)
                {
                    await TryBootstrapAsync(ct);
                    Notify();
                    continue;
                }

                await PollSyncAsync(ct);
                if (ShowMicSetup)
                    await RefreshMicrophonePromptAsync();
            }
        }
        catch (OperationCanceledException)
        {
            // shutting down
        }
    }

    private async Task PollSyncAsync(CancellationToken ct)
    {
        try
        {
            var sync = await _api.SyncAsync(_since, ct);
            if (sync is null)
                return;
            MergeSync(sync);
            await RefreshBotTranscriptAsync();
            Notify();
        }
        catch
        {
            // keep polling
        }
    }

    private async Task TokenRefreshLoopAsync(CancellationToken ct)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(50));
        try
        {
            while (await timer.WaitForNextTickAsync(ct))
            {
                if (string.IsNullOrEmpty(ClientIdentity) || !Voice.IsInitialized)
                    continue;

                var token = await _api.GetVoiceTokenAsync(ClientIdentity, ct);
                if (token is not null && !string.IsNullOrEmpty(token.Token))
                    await Voice.InitAsync(token.Token, token.Identity ?? ClientIdentity, token.Provider ?? Provider);
            }
        }
        catch (OperationCanceledException)
        {
            // shutting down
        }
    }

    private async Task CallTimerLoopAsync(CancellationToken ct)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(1));
        try
        {
            while (await timer.WaitForNextTickAsync(ct))
            {
                if (Voice.IsConnected || Voice.IsCalling)
                    Notify();
            }
        }
        catch (OperationCanceledException)
        {
            // shutting down
        }
    }

    private async Task VoiceHeartbeatLoopAsync(CancellationToken ct)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(20));
        try
        {
            while (await timer.WaitForNextTickAsync(ct))
            {
                if (!Voice.IsRegistered || string.IsNullOrEmpty(ClientId) || !_visibility.IsVisible)
                    continue;
                await PutVoiceActiveAsync(true);
            }
        }
        catch (OperationCanceledException)
        {
            // shutting down
        }
    }

    private async void OnVisibilityChanged(bool visible)
    {
        try
        {
            if (!visible)
            {
                await PutVoiceActiveAsync(false);
                if (Voice.IsRegistered
                    && !Voice.IsIncoming
                    && !Voice.IsConnected
                    && !Voice.IsCalling)
                {
                    await Voice.UnregisterAsync();
                }

                return;
            }

            if (Voice.IsInitialized && !VoiceNeedsGesture)
                await EnsureVoiceRegisteredAsync();

            await RefreshMicrophonePromptAsync(promptIfMissing: false);

            if (!_bootstrapped)
                await TryBootstrapAsync(_cts.Token);
            else
                await PollSyncAsync(_cts.Token);
        }
        catch
        {
            // ignore
        }
    }

    private void MergeSync(SyncResponse sync)
    {
        _since = sync.ServerTime.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ");
        if (sync.Conversations is not null)
            MergeConversations(sync.Conversations);
        if (sync.Messages is not null)
            MergeMessages(sync.Messages);
        if (sync.Calls is not null)
            MergeCalls(sync.Calls);
        if (sync.Voicemails is not null)
            MergeVoicemails(sync.Voicemails);
        if (sync.RemovedVoicemailIds is not null)
        {
            foreach (var id in sync.RemovedVoicemailIds)
            {
                if (!string.IsNullOrEmpty(id))
                    _voicemails.Remove(id);
            }
        }
    }

    private void MergeConversations(IEnumerable<ConversationDto> conversations)
    {
        foreach (var conversation in conversations)
        {
            if (!string.IsNullOrEmpty(conversation.Id))
                _conversations[conversation.Id] = conversation;
        }
    }

    private void MergeCalls(IEnumerable<CallDto> calls)
    {
        foreach (var call in calls)
        {
            if (string.IsNullOrEmpty(call.Id))
                continue;
            if (_calls.TryGetValue(call.Id, out var existing)
                && IsEndedOrVoicemail(existing.Status)
                && IsRingingStatus(call.Status)
                && !IsNewer(call.UpdatedAt, existing.UpdatedAt))
            {
                continue;
            }

            _calls[call.Id] = call;
        }

        DropIncomingIfHandled();
        DropLocalCallIfRemoteEnded();
    }

    private void MergeVoicemails(IEnumerable<VoicemailDto> voicemails)
    {
        foreach (var voicemail in voicemails)
        {
            if (!string.IsNullOrEmpty(voicemail.Id))
                _voicemails[voicemail.Id] = voicemail;
            DismissIncomingForVoicemail(voicemail);
        }
    }

    private void DismissIncomingForVoicemail(VoicemailDto voicemail)
    {
        if (string.IsNullOrEmpty(voicemail.CallId))
            return;
        var incoming = IncomingSyncedCall() ?? RingingCall;
        if (incoming is null || !string.Equals(incoming.Id, voicemail.CallId, StringComparison.Ordinal))
            return;
        MarkLocalCallStatus(incoming.TwilioCallSid, "voicemail");
        if (Voice.IsIncoming && !IncomingStillClaimable())
            _ = IgnoreIncomingQuietlyAsync();
    }

    private async Task<string> DeviceLabelAsync()
    {
        try
        {
            var label = await _js.InvokeAsync<string>("openLineApp.deviceLabel");
            if (!string.IsNullOrWhiteSpace(label))
                return label;
        }
        catch
        {
            // fall through
        }

        return "browser";
    }

    private static bool IsLiveStatus(string? status) =>
        string.Equals(status, "in-progress", StringComparison.OrdinalIgnoreCase)
        || string.Equals(status, "answered", StringComparison.OrdinalIgnoreCase);

    private static bool IsRingingStatus(string? status) =>
        string.Equals(status, "ringing", StringComparison.OrdinalIgnoreCase)
        || string.Equals(status, "queued", StringComparison.OrdinalIgnoreCase);

    private static bool IsEndedOrVoicemail(string? status) =>
        string.Equals(status, "voicemail", StringComparison.OrdinalIgnoreCase)
        || string.Equals(status, "completed", StringComparison.OrdinalIgnoreCase)
        || string.Equals(status, "canceled", StringComparison.OrdinalIgnoreCase)
        || string.Equals(status, "cancelled", StringComparison.OrdinalIgnoreCase)
        || string.Equals(status, "no-answer", StringComparison.OrdinalIgnoreCase)
        || string.Equals(status, "busy", StringComparison.OrdinalIgnoreCase)
        || string.Equals(status, "failed", StringComparison.OrdinalIgnoreCase);

    /// <summary>
    /// Ringing or a claimed in-progress row with no live Voice SDK invite. Stale
    /// D1 rows must not resurrect the incoming banner on page load.
    /// </summary>
    private bool IsAbandonedIncoming(CallDto? call)
    {
        if (call is null)
            return false;
        if (Voice.IsIncoming || Voice.IsConnected || Voice.IsCalling)
            return false;
        var stamp = call.UpdatedAt ?? call.StartedAt;
        if (IsRingingStatus(call.Status))
            return !IsRecent(stamp, RingAbandonAfter);
        if (string.Equals(call.Status, "in-progress", StringComparison.OrdinalIgnoreCase)
            && string.Equals(call.AnsweredByIdentity, ClientIdentity, StringComparison.Ordinal))
            return !IsRecent(stamp, VoiceAcceptWindow);
        return false;
    }

    private TimeSpan RingAbandonAfter
    {
        get
        {
            var timeout = Me is { RingTimeoutSec: > 0 } ? Me.RingTimeoutSec : 25;
            return TimeSpan.FromSeconds(Math.Max(60, timeout + 30));
        }
    }

    private static readonly TimeSpan VoiceAcceptWindow = TimeSpan.FromSeconds(45);

    private static bool IsRecent(DateTimeOffset? timestamp, TimeSpan window)
    {
        if (timestamp is null)
            return false;
        return DateTimeOffset.UtcNow - timestamp.Value.ToUniversalTime() <= window;
    }

    private bool IsHandledAway(CallDto? call)
    {
        if (call is null)
            return false;
        if (string.Equals(call.Status, "bot", StringComparison.OrdinalIgnoreCase))
            return true;
        if (string.Equals(call.Status, "in-progress", StringComparison.OrdinalIgnoreCase)
            && !string.IsNullOrEmpty(call.AnsweredByIdentity)
            && !string.Equals(call.AnsweredByIdentity, ClientIdentity, StringComparison.Ordinal))
            return true;
        return false;
    }

    private bool IsIncomingClosed(string? sid) =>
        !string.IsNullOrEmpty(sid) && _incomingClosedSids.Contains(sid);

    private void CloseIncoming(string? sid)
    {
        _incomingDismissed = true;
        if (!string.IsNullOrEmpty(sid))
            _incomingClosedSids.Add(sid);
    }

    private void ApplyMicrophoneStatus(string status, bool promptIfMissing)
    {
        MicrophoneStatus = status;
        if (string.Equals(status, "granted", StringComparison.OrdinalIgnoreCase))
            ShowMicSetup = false;
        else if (promptIfMissing)
            ShowMicSetup = true;
    }

    private void MarkLocalCallStatus(string? sid, string status)
    {
        CloseIncoming(sid);
        if (string.IsNullOrEmpty(sid))
            return;

        var match = _calls.Values.FirstOrDefault(c =>
            string.Equals(c.TwilioCallSid, sid, StringComparison.Ordinal));
        if (match is null || string.IsNullOrEmpty(match.Id))
            return;
        if (string.Equals(match.Status, status, StringComparison.OrdinalIgnoreCase))
            return;

        _calls[match.Id] = match with
        {
            Status = status,
            UpdatedAt = DateTimeOffset.UtcNow
        };
    }

    private async Task<bool> EnsureMicrophoneForCallAsync()
    {
        try
        {
            var status = await Voice.RequestMicrophoneAsync();
            status = await Voice.GetMicrophoneStatusAsync();
            ApplyMicrophoneStatus(status, promptIfMissing: true);
            if (string.Equals(status, "granted", StringComparison.OrdinalIgnoreCase))
                return true;

            ActionError = string.Equals(status, "denied", StringComparison.OrdinalIgnoreCase)
                ? "Microphone is blocked. Allow it for this site in the browser settings, then try Answer again."
                : "Allow the microphone so this browser can take the call.";
            return false;
        }
        catch (Exception ex)
        {
            MicrophoneStatus = "denied";
            ShowMicSetup = true;
            ActionError = string.IsNullOrWhiteSpace(ex.Message)
                ? "Allow the microphone so this browser can take the call."
                : ex.Message;
            return false;
        }
    }

    private async Task DismissIncomingAsync(string? sid, string? status)
    {
        var next = string.IsNullOrWhiteSpace(status)
            ? "canceled"
            : status.Trim();
        MarkLocalCallStatus(sid, next);
        Notify();
        await IgnoreIncomingQuietlyAsync();
        try
        {
            await Voice.StopRingtoneAsync();
        }
        catch
        {
            // ignore
        }
    }

    private void OnVoiceChanged()
    {
        var live = Voice.IsIncoming || Voice.IsConnected || Voice.IsCalling;
        if (Voice.IsConnected)
            _awaitingVoiceAccept = false;
        if (_voiceWasLive && !live)
            _awaitingVoiceAccept = false;
        _voiceWasLive = live;

        if (Voice.IsIncoming && !IsIncomingClosed(IncomingParentSid()))
            _incomingDismissed = false;

        if (ShowMicSetup
            && string.Equals(Voice.MicrophonePermission, "granted", StringComparison.OrdinalIgnoreCase))
        {
            ShowMicSetup = false;
            MicrophoneStatus = "granted";
        }

        DropIncomingIfHandled();
        DropLocalCallIfRemoteEnded();
        Notify();
    }

    private static bool IsNewer(DateTimeOffset? incoming, DateTimeOffset? existing) =>
        incoming is { } next && existing is { } prev && next > prev;

    private bool PlacedByThisClient(CallDto? call)
    {
        if (call is null || string.IsNullOrEmpty(ClientIdentity))
            return false;
        var from = call.FromE164 ?? "";
        return from.Equals($"client:{ClientIdentity}", StringComparison.OrdinalIgnoreCase)
            || from.Equals(ClientIdentity, StringComparison.OrdinalIgnoreCase);
    }

    private bool IncomingStillClaimable()
    {
        if (_incomingDismissed || IsIncomingClosed(IncomingParentSid()))
            return false;

        var call = IncomingSyncedCall();
        if (call is null)
        {
            var sid = Voice.IncomingParentCallSid;
            return Voice.IsIncoming
                && !string.IsNullOrEmpty(sid)
                && !IsIncomingClosed(sid);
        }

        if (IsEndedOrVoicemail(call.Status) || IsHandledAway(call) || IsAbandonedIncoming(call))
            return false;

        if (IsRingingStatus(call.Status))
            return true;

        if (string.Equals(call.Status, "in-progress", StringComparison.OrdinalIgnoreCase)
            && string.Equals(call.AnsweredByIdentity, ClientIdentity, StringComparison.Ordinal))
            return true;

        return false;
    }

    private CallDto? IncomingSyncedCall()
    {
        var sid = IncomingParentSid();
        if (!string.IsNullOrEmpty(sid))
        {
            var match = Calls.FirstOrDefault(c =>
                string.Equals(c.TwilioCallSid, sid, StringComparison.Ordinal));
            if (match is not null)
                return match;
        }

        return RingingCall;
    }

    private CallDto? ClaimedInboundAwaitingAccept()
    {
        var match = Calls.FirstOrDefault(c =>
            string.Equals(c.Direction, "inbound", StringComparison.OrdinalIgnoreCase)
            && string.Equals(c.Status, "in-progress", StringComparison.OrdinalIgnoreCase)
            && string.Equals(c.AnsweredByIdentity, ClientIdentity, StringComparison.Ordinal));
        if (match is null)
            return null;
        if (Voice.IsIncoming)
            return match;
        if (IsRecent(match.UpdatedAt ?? match.StartedAt, VoiceAcceptWindow))
            return match;
        return null;
    }

    private string? IncomingParentSid() =>
        !string.IsNullOrEmpty(Voice.IncomingParentCallSid)
            ? Voice.IncomingParentCallSid
            : RingingCall?.TwilioCallSid
                ?? ClaimedInboundAwaitingAccept()?.TwilioCallSid;

    private void RememberClaimedCall(string sid)
    {
        var existing = _calls.Values.FirstOrDefault(c =>
                string.Equals(c.TwilioCallSid, sid, StringComparison.Ordinal))
            ?? IncomingSyncedCall()
            ?? RingingCall
            ?? BotCall;
        if (existing is null || string.IsNullOrEmpty(existing.Id))
            return;

        MergeCalls([
            existing with
            {
                Status = "in-progress",
                AnsweredByEmail = Me?.Email,
                AnsweredByIdentity = ClientIdentity,
                UpdatedAt = DateTimeOffset.UtcNow
            }
        ]);
    }

    private void ApplyCallAction(CallActionResult result)
    {
        if (result.Call is not null)
            MergeCalls([result.Call]);

        if (result.Conflict)
            ActionError = FormatConflict(result.ConflictInfo, result.Call ?? IncomingSyncedCall());
    }

    private static string FormatConflict(CallActionConflictDto? info, CallDto? call)
    {
        var who = info?.AnsweredByEmail
            ?? info?.AnsweredByIdentity
            ?? call?.AnsweredByEmail
            ?? call?.AnsweredByIdentity;
        var status = info?.Status ?? call?.Status;

        if (!string.IsNullOrEmpty(who))
            return $"Already handled by {who}.";
        if (!string.IsNullOrWhiteSpace(info?.Error))
            return info.Error;
        if (string.Equals(status, "voicemail", StringComparison.OrdinalIgnoreCase))
            return "Call was sent to voicemail.";
        if (string.Equals(status, "canceled", StringComparison.OrdinalIgnoreCase)
            || string.Equals(status, "cancelled", StringComparison.OrdinalIgnoreCase))
            return "Call was ended.";
        return "This call was already handled.";
    }

    private void DropLocalCallIfRemoteEnded()
    {
        if (!Voice.IsConnected && !Voice.IsCalling)
            return;

        var matching = MatchingLocalCalls().ToList();
        if (matching.Count == 0)
            return;

        if (matching.Any(c => IsLiveStatus(c.Status) || IsRingingStatus(c.Status)))
            return;

        if (matching.Any(c => IsEndedOrVoicemail(c.Status)))
            _ = Voice.HangupAsync();
    }

    private IEnumerable<CallDto> MatchingLocalCalls()
    {
        var peer = Voice.Peer;
        var parentSid = Voice.IncomingParentCallSid;
        foreach (var call in Calls)
        {
            if (!string.IsNullOrEmpty(parentSid)
                && string.Equals(call.TwilioCallSid, parentSid, StringComparison.Ordinal))
            {
                yield return call;
                continue;
            }

            if (string.Equals(call.Direction, "inbound", StringComparison.OrdinalIgnoreCase)
                && string.Equals(call.AnsweredByIdentity, ClientIdentity, StringComparison.Ordinal)
                && (string.IsNullOrEmpty(peer)
                    || string.Equals(call.FromE164, peer, StringComparison.OrdinalIgnoreCase))
                && (IsLiveStatus(call.Status)
                    || IsRecent(call.UpdatedAt ?? call.EndedAt ?? call.StartedAt, VoiceAcceptWindow)))
            {
                yield return call;
                continue;
            }

            if (string.Equals(call.Direction, "outbound", StringComparison.OrdinalIgnoreCase)
                && !string.IsNullOrEmpty(peer)
                && string.Equals(call.ToE164, peer, StringComparison.OrdinalIgnoreCase)
                && (string.IsNullOrEmpty(call.AnsweredByIdentity)
                    || string.Equals(call.AnsweredByIdentity, ClientIdentity, StringComparison.Ordinal)))
            {
                yield return call;
            }
        }
    }

    private void DropIncomingIfHandled()
    {
        var call = IncomingSyncedCall() ?? RingingCall;
        if (call is not null && (IsEndedOrVoicemail(call.Status) || IsHandledAway(call) || IsAbandonedIncoming(call)))
            CloseIncoming(call.TwilioCallSid);

        if (!Voice.IsIncoming || IncomingStillClaimable())
            return;

        if (call is not null
            && !string.Equals(call.AnsweredByIdentity, ClientIdentity, StringComparison.Ordinal))
        {
            ActionError ??= FormatConflict(null, call);
        }

        _ = IgnoreIncomingQuietlyAsync();
        _ = Voice.StopRingtoneAsync();
    }

    private async Task IgnoreIncomingQuietlyAsync()
    {
        try
        {
            await Voice.IgnoreAsync();
        }
        catch
        {
            // ignore
        }
    }

    private async Task RefreshBotTranscriptAsync()
    {
        var sid = BotCall?.TwilioCallSid;
        if (string.IsNullOrEmpty(sid))
        {
            if (BotTranscript.Count > 0)
                BotTranscript = [];
            return;
        }

        var response = await _api.GetAgentTranscriptAsync(sid);
        if (response?.Turns is null)
            return;
        BotTranscript = response.Turns.ToList();
    }

    private async Task PutVoiceActiveAsync(bool active)
    {
        if (string.IsNullOrEmpty(ClientId))
            return;

        try
        {
            await _api.PutVoiceActiveAsync(ClientId, active, _cts.Token);
        }
        catch
        {
            // Presence is best-effort.
        }
    }

    private void BindVoicePresenceWatch()
    {
        if (string.IsNullOrEmpty(ClientId) || string.IsNullOrEmpty(ClientIdentity))
            return;

        var url = $"{_api.BaseUrl}api/clients/{Uri.EscapeDataString(ClientId)}/voice-active";
        _ = _js.InvokeVoidAsync("openLineApp.watchVoicePresence", url, ClientIdentity);
    }

    private async Task RefreshNumbersAsync(CancellationToken ct = default)
    {
        if (string.IsNullOrEmpty(SelectedFrom))
            SelectedFrom = await _store.GetFromAsync();
        var payload = await _api.GetNumbersAsync(ct);
        ApplyNumbers(payload);
    }

    private static void UpsertInbox(Dictionary<string, InboxThread> byPeer, InboxThread thread)
    {
        var key = Display.PhoneKey(thread.PeerE164);
        if (key.Length == 0)
            return;

        if (!byPeer.TryGetValue(key, out var existing))
        {
            byPeer[key] = thread;
            return;
        }

        var newer = (thread.LastAt ?? DateTimeOffset.MinValue) >= (existing.LastAt ?? DateTimeOffset.MinValue)
            ? thread
            : existing;
        var older = ReferenceEquals(newer, thread) ? existing : thread;
        byPeer[key] = newer with
        {
            ConversationId = newer.ConversationId ?? older.ConversationId,
            Unread = existing.Unread || thread.Unread
        };
    }

    private bool CallUsesSelectedLine(CallDto call) => CallUsesLine(call, SelectedFrom);

    private bool CallUsesLine(CallDto call, string? line)
    {
        if (string.IsNullOrWhiteSpace(line))
            return true;
        var household = Display.CallLineE164(call);
        return string.IsNullOrWhiteSpace(household) || Display.SamePhone(household, line);
    }

    private bool VoicemailUsesSelectedLine(VoicemailDto voicemail) =>
        VoicemailUsesLine(voicemail, SelectedFrom);

    private bool VoicemailUsesLine(VoicemailDto voicemail, string? line)
    {
        if (string.IsNullOrWhiteSpace(line))
            return true;
        if (!string.IsNullOrEmpty(voicemail.CallId) && _calls.TryGetValue(voicemail.CallId, out var call))
            return CallUsesLine(call, line);
        return true;
    }

    private bool ConversationTouchesLine(ConversationDto conversation, string line)
    {
        var calls = _calls.Values.Where(c => Display.SamePhone(Display.CallPeerE164(c), conversation.PeerE164)).ToList();
        if (calls.Count == 0)
            return true;
        return calls.Any(c => CallUsesLine(c, line));
    }

    private void ApplyNumbers(NumbersResponse? payload)
    {
        var list = payload?.Numbers?.Where(n => !string.IsNullOrWhiteSpace(n.E164)).ToList() ?? [];
        Numbers = list;
        var preferred = SelectedFrom;
        if (string.IsNullOrEmpty(preferred))
            preferred = null;
        if (preferred is not null && list.All(n => n.E164 != preferred))
            preferred = null;
        SelectedFrom = preferred
            ?? payload?.DefaultE164
            ?? Me?.DefaultE164
            ?? list.FirstOrDefault(n => n.IsDefault)?.E164
            ?? list.FirstOrDefault()?.E164;
    }

    private void Notify() => Changed?.Invoke();

    public async ValueTask DisposeAsync()
    {
        _visibility.Changed -= OnVisibilityChanged;
        _api.StatusChanged -= Notify;
        Voice.Changed -= OnVoiceChanged;
        try
        {
            if (!string.IsNullOrEmpty(ClientId))
                await _api.PutVoiceActiveAsync(ClientId, false);
        }
        catch
        {
            // ignore
        }

        _cts.Cancel();
        await Voice.DestroyAsync();
        _cts.Dispose();
    }
}
