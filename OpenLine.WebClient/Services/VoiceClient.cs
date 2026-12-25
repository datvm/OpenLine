using Microsoft.JSInterop;

namespace OpenLine.WebClient.Services;

/// <summary>
/// Thin IJSRuntime wrapper. Twilio.Device, mic, speaker, and WebRTC stay in JS.
/// </summary>
public sealed class VoiceClient : IAsyncDisposable
{
    private readonly IJSRuntime _js;
    private DotNetObjectReference<VoiceClient>? _self;
    private bool _initialized;

    public VoiceClient(IJSRuntime js) => _js = js;

    public bool IsInitialized => _initialized;
    public bool IsRegistered { get; private set; }
    public bool IsIncoming { get; private set; }
    public bool IsConnected { get; private set; }
    public bool IsCalling { get; private set; }
    public bool IsMuted { get; private set; }
    public string? IncomingFrom { get; private set; }
    public string? IncomingParentCallSid { get; private set; }
    public string? Peer { get; private set; }
    public string? LastError { get; private set; }
    public string MicrophonePermission { get; private set; } = "unknown";
    public DateTimeOffset? ConnectedAt { get; private set; }
    public AudioDevicesState Audio { get; private set; } = new();

    public void ClearError()
    {
        if (LastError is null)
            return;
        LastError = null;
        Notify();
    }

    public event Action? Changed;

    public async Task InitAsync(string token, string identity, string? provider = null)
    {
        _self ??= DotNetObjectReference.Create(this);
        LastError = null;
        var next = string.IsNullOrWhiteSpace(provider) ? "twilio" : provider.Trim();
        await _js.InvokeVoidAsync("openLineVoice.init", token, identity, next, _self);
        _initialized = true;
        await RefreshAudioDevicesAsync();
        Notify();
    }

    public async Task RegisterAsync()
    {
        if (!_initialized)
            throw new InvalidOperationException("Voice is not initialized.");

        await _js.InvokeVoidAsync("openLineVoice.register");
        IsRegistered = true;
        LastError = null;
        Notify();
    }

    public Task AcceptAsync() => _js.InvokeVoidAsync("openLineVoice.accept").AsTask();

    public Task ArmAutoAcceptAsync() => _js.InvokeVoidAsync("openLineVoice.armAutoAccept").AsTask();

    public Task DisarmAutoAcceptAsync() => _js.InvokeVoidAsync("openLineVoice.disarmAutoAccept").AsTask();

    public async Task<string> GetMicrophoneStatusAsync()
    {
        try
        {
            var status = await _js.InvokeAsync<string>("openLineVoice.microphoneStatus");
            return RememberMicrophone(status);
        }
        catch
        {
            return RememberMicrophone("prompt");
        }
    }

    public async Task<string> RequestMicrophoneAsync()
    {
        var status = await _js.InvokeAsync<string>("openLineVoice.requestMicrophone");
        await RefreshAudioDevicesAsync();
        return RememberMicrophone(status);
    }

    public async Task RefreshAudioDevicesAsync()
    {
        try
        {
            ApplyAudio(await _js.InvokeAsync<AudioDevicesState>("openLineVoice.listAudioDevices"));
        }
        catch
        {
            // enumerateDevices can throw before a gesture.
        }
    }

    public async Task SetAudioInputAsync(string? id)
    {
        ApplyAudio(await _js.InvokeAsync<AudioDevicesState>("openLineVoice.setAudioInput", id ?? "default"));
        Notify();
    }

    public async Task SetAudioOutputAsync(string? id)
    {
        ApplyAudio(await _js.InvokeAsync<AudioDevicesState>("openLineVoice.setAudioOutput", id ?? "default"));
        Notify();
    }

    public async Task StartAudioMetersAsync()
    {
        try
        {
            await _js.InvokeVoidAsync("openLineVoice.startLevelMeters");
        }
        catch
        {
            // AudioContext / getUserMedia may wait for a gesture.
        }
    }

    public async Task StopAudioMetersAsync()
    {
        try
        {
            await _js.InvokeVoidAsync("openLineVoice.stopLevelMeters");
        }
        catch
        {
            // JS may already be gone.
        }
    }

    [JSInvokable]
    public Task OnAudioDevices(AudioDevicesState state)
    {
        ApplyAudio(state);
        Notify();
        return Task.CompletedTask;
    }

    private void ApplyAudio(AudioDevicesState? state)
    {
        if (state is null)
            return;
        Audio = state;
        Audio.Inputs ??= [];
        Audio.Outputs ??= [];
        if (string.IsNullOrWhiteSpace(Audio.InputId))
            Audio.InputId = "default";
        if (string.IsNullOrWhiteSpace(Audio.OutputId))
            Audio.OutputId = "default";
    }

    [JSInvokable]
    public Task OnMicrophoneStatus(string status)
    {
        RememberMicrophone(status);
        Notify();
        return Task.CompletedTask;
    }

    private string RememberMicrophone(string? status)
    {
        var next = string.IsNullOrWhiteSpace(status) ? "prompt" : status.Trim().ToLowerInvariant();
        MicrophonePermission = next;
        return next;
    }

    public Task StartRingtoneAsync() => _js.InvokeVoidAsync("openLineVoice.startRingtone").AsTask();

    public Task StopRingtoneAsync() => _js.InvokeVoidAsync("openLineVoice.stopRingtone").AsTask();

    public async Task UnregisterAsync()
    {
        try
        {
            await _js.InvokeVoidAsync("openLineVoice.unregister");
        }
        catch
        {
            // JS may already be gone.
        }

        IsRegistered = false;
        Notify();
    }

    public async Task IgnoreAsync()
    {
        try
        {
            await _js.InvokeVoidAsync("openLineVoice.ignore");
        }
        catch
        {
            // No live invite is fine.
        }

        ClearIncoming();
        Notify();
    }

    public async Task HangupAsync()
    {
        await _js.InvokeVoidAsync("openLineVoice.hangup");
        ResetCall();
        Notify();
    }

    public async Task MuteAsync(bool muted)
    {
        await _js.InvokeVoidAsync("openLineVoice.mute", muted);
        IsMuted = muted;
        Notify();
    }

    public async Task<bool> SendDigitsAsync(string digits)
    {
        if (!IsConnected)
            return false;
        return await _js.InvokeAsync<bool>("openLineVoice.sendDigits", digits);
    }

    public async Task<string?> ConnectAsync(string e164, string? fromE164 = null)
    {
        if (!_initialized)
            throw new InvalidOperationException("Voice is not initialized.");

        Peer = e164;
        IsCalling = true;
        IsIncoming = false;
        LastError = null;
        Notify();
        var sid = await _js.InvokeAsync<string>("openLineVoice.connect", e164, fromE164 ?? "");
        return string.IsNullOrWhiteSpace(sid) ? null : sid.Trim();
    }

    public async Task DestroyAsync()
    {
        try
        {
            await _js.InvokeVoidAsync("openLineVoice.destroy");
        }
        catch
        {
            // JS may already be gone on shutdown.
        }

        _initialized = false;
        IsRegistered = false;
        ResetCall();
        Notify();
    }

    [JSInvokable]
    public Task OnIncoming(string from, string parentCallSid)
    {
        IncomingFrom = from;
        IncomingParentCallSid = string.IsNullOrWhiteSpace(parentCallSid) ? null : parentCallSid.Trim();
        Peer = from;
        IsIncoming = true;
        IsCalling = false;
        IsConnected = false;
        LastError = null;
        Notify();
        return Task.CompletedTask;
    }

    [JSInvokable]
    public Task OnCancel()
    {
        ClearIncoming();
        if (!IsConnected)
            ResetCall();
        Notify();
        return Task.CompletedTask;
    }

    [JSInvokable]
    public Task OnConnect()
    {
        IsIncoming = false;
        IsCalling = false;
        IsConnected = true;
        ConnectedAt ??= DateTimeOffset.Now;
        LastError = null;
        Notify();
        return Task.CompletedTask;
    }

    [JSInvokable]
    public Task OnDisconnect()
    {
        ResetCall();
        Notify();
        return Task.CompletedTask;
    }

    [JSInvokable]
    public Task OnError(string message)
    {
        LastError = string.IsNullOrWhiteSpace(message) ? "Voice error" : message;
        if (!IsConnected)
            ResetCall();
        Notify();
        return Task.CompletedTask;
    }

    private void ClearIncoming()
    {
        IsIncoming = false;
        IncomingFrom = null;
        IncomingParentCallSid = null;
    }

    private void ResetCall()
    {
        IsIncoming = false;
        IsConnected = false;
        IsCalling = false;
        IsMuted = false;
        IncomingFrom = null;
        IncomingParentCallSid = null;
        Peer = null;
        ConnectedAt = null;
    }

    private void Notify() => Changed?.Invoke();

    public async ValueTask DisposeAsync()
    {
        await DestroyAsync();
        _self?.Dispose();
        _self = null;
    }
}

public sealed class AudioDevicesState
{
    public List<AudioDeviceOption> Inputs { get; set; } = [];
    public List<AudioDeviceOption> Outputs { get; set; } = [];
    public string InputId { get; set; } = "default";
    public string OutputId { get; set; } = "default";
    public bool OutputSelectionSupported { get; set; } = true;
}

public sealed class AudioDeviceOption
{
    public string Id { get; set; } = "";
    public string Label { get; set; } = "";
}
