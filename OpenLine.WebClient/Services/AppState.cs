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
        Voice.Changed += Notify;
    }

    public VoiceClient Voice { get; }

    public MeDto? Me { get; private set; }
    public string? ClientId { get; private set; }
    public string? ClientIdentity { get; private set; }
    public IReadOnlyList<ClientDto> Clients { get; private set; } = [];
    public bool Ready { get; private set; }
    public bool VoiceNeedsGesture { get; private set; } = true;
    public bool PushEnabled { get; private set; }
    public string? ActionError { get; private set; }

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

    public CallDto? RemoteActiveCall =>
        Calls.FirstOrDefault(c =>
            IsLiveStatus(c.Status)
            && !string.IsNullOrEmpty(c.AnsweredByIdentity)
            && !string.Equals(c.AnsweredByIdentity, ClientIdentity, StringComparison.Ordinal));

    public CallDto? RingingCall =>
        Calls.FirstOrDefault(c =>
            string.Equals(c.Status, "ringing", StringComparison.OrdinalIgnoreCase)
            || string.Equals(c.Status, "queued", StringComparison.OrdinalIgnoreCase));

    public IReadOnlyList<MessageDto> MessagesFor(string conversationId) =>
        _messages.Values
            .Where(m => string.Equals(m.ConversationId, conversationId, StringComparison.Ordinal))
            .OrderBy(m => m.CreatedAt)
            .ToList();

    public ConversationDto? Conversation(string id) =>
        _conversations.TryGetValue(id, out var c) ? c : null;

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
    }

    public async Task EnsureVoiceRegisteredAsync()
    {
        ActionError = null;
        if (!Voice.IsInitialized)
        {
            ActionError = "Voice is not ready.";
            Notify();
            return;
        }

        if (Voice.IsRegistered)
        {
            VoiceNeedsGesture = false;
            Notify();
            return;
        }

        try
        {
            await Voice.RegisterAsync();
            VoiceNeedsGesture = false;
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
        await EnsureVoiceRegisteredAsync();
        await Voice.AcceptAsync();
    }

    public Task DeclineIncomingAsync() => Voice.RejectAsync();

    public Task HangupAsync() => Voice.HangupAsync();

    public Task SetMutedAsync(bool muted) => Voice.MuteAsync(muted);

    public async Task ConnectAsync(string e164)
    {
        await EnsureVoiceRegisteredAsync();
        await Voice.ConnectAsync(e164);
    }

    public async Task<MessageDto?> SendSmsAsync(string to, string body)
    {
        ActionError = null;
        var message = await _api.SendSmsAsync(to, body);
        if (message is null)
        {
            ActionError = "Could not send message.";
            Notify();
            return null;
        }

        MergeMessages([message]);
        Notify();
        return message;
    }

    public async Task SaveMeAsync(UpdateMeRequest request)
    {
        ActionError = null;
        var updated = await _api.UpdateMeAsync(request);
        if (updated is null)
        {
            ActionError = "Could not save settings.";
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
                    await Voice.InitAsync(token.Token, token.Identity ?? identity);
            }

            var sync = await _api.SyncAsync(_since, ct);
            if (sync is not null)
                MergeSync(sync);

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
                    await Voice.InitAsync(token.Token, token.Identity ?? ClientIdentity);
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

    private async void OnVisibilityChanged(bool visible)
    {
        if (!visible)
            return;
        try
        {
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
            if (!string.IsNullOrEmpty(call.Id))
                _calls[call.Id] = call;
        }
    }

    private void MergeVoicemails(IEnumerable<VoicemailDto> voicemails)
    {
        foreach (var voicemail in voicemails)
        {
            if (!string.IsNullOrEmpty(voicemail.Id))
                _voicemails[voicemail.Id] = voicemail;
        }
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

    private void Notify() => Changed?.Invoke();

    public async ValueTask DisposeAsync()
    {
        _cts.Cancel();
        _visibility.Changed -= OnVisibilityChanged;
        _api.StatusChanged -= Notify;
        Voice.Changed -= Notify;
        await Voice.DestroyAsync();
        _cts.Dispose();
    }
}
