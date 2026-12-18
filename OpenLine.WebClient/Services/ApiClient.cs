using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Components.WebAssembly.Http;
using OpenLine.WebClient.Models;

namespace OpenLine.WebClient.Services;

public sealed class ApiClient
{
    private static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
        PropertyNameCaseInsensitive = true,
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    private readonly HttpClient _http;

    public ApiClient(HttpClient http)
    {
        _http = http;
        _http.DefaultRequestHeaders.Accept.ParseAdd("application/json");
    }

    public string? ClientIdentity { get; private set; }
    public bool Unreachable { get; private set; }
    public string? LastError { get; private set; }

    /// <summary>Absolute API origin including trailing slash. Used for media URLs that cannot go through HttpClient.</summary>
    public string BaseUrl => _http.BaseAddress?.ToString() ?? "/";

    public string VoicemailAudioUrl(string id) =>
        $"{BaseUrl}api/voicemails/{Uri.EscapeDataString(id)}/audio";

    public event Action? StatusChanged;

    public void SetClientIdentity(string? identity)
    {
        ClientIdentity = identity;
        _http.DefaultRequestHeaders.Remove("X-OpenLine-Client");
        if (!string.IsNullOrEmpty(identity))
            _http.DefaultRequestHeaders.TryAddWithoutValidation("X-OpenLine-Client", identity);
    }

    public Task LogoutAsync(CancellationToken ct = default) =>
        SendAsync<object>(HttpMethod.Post, "api/logout", ct: ct);

    public Task<MeDto?> GetMeAsync(CancellationToken ct = default) =>
        SendAsync<MeDto>(HttpMethod.Get, "api/me", core: true, ct: ct);

    public Task<NumbersResponse?> GetNumbersAsync(CancellationToken ct = default) =>
        SendAsync<NumbersResponse>(HttpMethod.Get, "api/numbers", ct: ct);

    public Task<NumbersResponse?> SaveNumbersAsync(IReadOnlyList<NumberDto> numbers, CancellationToken ct = default) =>
        SendAsync<NumbersResponse>(HttpMethod.Put, "api/numbers", new SaveNumbersRequest(numbers), ct: ct);

    public Task<MeDto?> UpdateMeAsync(UpdateMeRequest body, CancellationToken ct = default) =>
        SendAsync<MeDto>(HttpMethod.Put, "api/me", body, ct: ct);

    public Task<HouseholdUsersResponse?> GetUsersAsync(CancellationToken ct = default) =>
        SendAsync<HouseholdUsersResponse>(HttpMethod.Get, "api/users", ct: ct);

    public async Task<HouseholdUserDto?> SetUserRoleAsync(string email, string role, CancellationToken ct = default)
    {
        var result = await SendAsync<SetUserResult>(
            HttpMethod.Put,
            "api/users",
            new SetHouseholdUserRequest(email, role),
            ct: ct);
        return result?.User;
    }

    public Task<OperatorConfigDto?> GetOperatorAsync(CancellationToken ct = default) =>
        SendAsync<OperatorConfigDto>(HttpMethod.Get, "api/operator", ct: ct);

    public Task<OperatorConfigDto?> SaveOperatorAsync(IReadOnlyDictionary<string, object> body, CancellationToken ct = default) =>
        SendAsync<OperatorConfigDto>(HttpMethod.Put, "api/operator", body, ct: ct);

    public Task<ProviderNumbersResponse?> GetProviderNumbersAsync(CancellationToken ct = default) =>
        SendAsync<ProviderNumbersResponse>(HttpMethod.Get, "api/operator/phone-numbers", ct: ct);

    public Task<ClientDto?> RegisterClientAsync(string label, CancellationToken ct = default) =>
        SendAsync<ClientDto>(HttpMethod.Post, "api/clients", new RegisterClientRequest(label), ct: ct);

    public Task<ClientsResponse?> GetClientsAsync(CancellationToken ct = default) =>
        SendAsync<ClientsResponse>(HttpMethod.Get, "api/clients", ct: ct);

    public Task RevokeClientAsync(string id, CancellationToken ct = default) =>
        SendAsync<object>(HttpMethod.Delete, $"api/clients/{Uri.EscapeDataString(id)}", ct: ct);

    public Task PutPushAsync(string clientId, PushSubscriptionDto subscription, CancellationToken ct = default) =>
        SendAsync<object>(
            HttpMethod.Put,
            $"api/clients/{Uri.EscapeDataString(clientId)}/push",
            subscription,
            ct: ct);

    public Task<SyncResponse?> SyncAsync(string since, CancellationToken ct = default) =>
        SendAsync<SyncResponse>(
            HttpMethod.Get,
            $"api/sync?since={Uri.EscapeDataString(since)}",
            core: true,
            ct: ct);

    public Task<ConversationsResponse?> GetConversationsAsync(CancellationToken ct = default) =>
        SendAsync<ConversationsResponse>(HttpMethod.Get, "api/conversations", ct: ct);

    public Task<MessagesResponse?> GetConversationMessagesAsync(string id, CancellationToken ct = default) =>
        SendAsync<MessagesResponse>(
            HttpMethod.Get,
            $"api/conversations/{Uri.EscapeDataString(id)}/messages",
            ct: ct);

    public Task<MessageDto?> SendSmsAsync(string to, string body, string? from = null, CancellationToken ct = default) =>
        SendAsync<MessageDto>(HttpMethod.Post, "api/sms", new SendSmsRequest(to, body, from), ct: ct);

    public Task<CallEnvelopeDto?> PlaceOutboundCallAsync(
        string to,
        string? from = null,
        CancellationToken ct = default) =>
        SendAsync<CallEnvelopeDto>(HttpMethod.Post, "api/calls/place", new PlaceCallRequest(to, from), ct: ct);

    public Task<ConversationDto?> MarkConversationReadAsync(string id, CancellationToken ct = default) =>
        SendAsync<ConversationDto>(HttpMethod.Post, $"api/conversations/{Uri.EscapeDataString(id)}/read", ct: ct);

    public Task<CallsResponse?> GetCallsAsync(CancellationToken ct = default) =>
        SendAsync<CallsResponse>(HttpMethod.Get, "api/calls", ct: ct);

    public Task PutVoiceActiveAsync(string clientId, bool active, CancellationToken ct = default) =>
        SendAsync<object>(
            HttpMethod.Put,
            $"api/clients/{Uri.EscapeDataString(clientId)}/voice-active",
            new VoiceActiveRequest(active),
            ct: ct);

    public Task<CallActionResult> AnswerCallAsync(string sid, CancellationToken ct = default) =>
        PostCallActionAsync($"api/calls/{Uri.EscapeDataString(sid)}/answer", ct);

    public Task<CallActionResult> HangupCallAsync(string sid, CancellationToken ct = default) =>
        PostCallActionAsync($"api/calls/{Uri.EscapeDataString(sid)}/hangup", ct);

    public Task<CallActionResult> SendCallToVoicemailAsync(string sid, CancellationToken ct = default) =>
        PostCallActionAsync($"api/calls/{Uri.EscapeDataString(sid)}/voicemail", ct);

    public Task<CallActionResult> HandCallToBotAsync(string sid, CancellationToken ct = default) =>
        PostCallActionAsync($"api/calls/{Uri.EscapeDataString(sid)}/bot", ct);

    public Task<AgentTranscriptResponse?> GetAgentTranscriptAsync(string sid, CancellationToken ct = default) =>
        SendAsync<AgentTranscriptResponse>(
            HttpMethod.Get,
            $"api/calls/{Uri.EscapeDataString(sid)}/transcript",
            ct: ct);

    public Task<VoiceTokenDto?> GetVoiceTokenAsync(string identity, CancellationToken ct = default) =>
        SendAsync<VoiceTokenDto>(
            HttpMethod.Get,
            $"api/voice/token?identity={Uri.EscapeDataString(identity)}",
            ct: ct);

    public Task<VoicemailsResponse?> GetVoicemailsAsync(CancellationToken ct = default) =>
        SendAsync<VoicemailsResponse>(HttpMethod.Get, "api/voicemails", ct: ct);

    public Task<VoicemailDto?> MarkVoicemailListenedAsync(string id, CancellationToken ct = default) =>
        SendAsync<VoicemailDto>(HttpMethod.Post, $"api/voicemails/{Uri.EscapeDataString(id)}/listened", ct: ct);

    /// <summary>204 is success. The generic sender treats No Content as default(bool), which is false.</summary>
    public async Task<bool> DeleteVoicemailAsync(string id, CancellationToken ct = default)
    {
        var request = new HttpRequestMessage(HttpMethod.Delete, $"api/voicemails/{Uri.EscapeDataString(id)}");
        request.SetBrowserRequestCredentials(BrowserRequestCredentials.Include);
        request.SetBrowserRequestCache(BrowserRequestCache.NoStore);
        if (!string.IsNullOrEmpty(ClientIdentity)
            && !request.Headers.Contains("X-OpenLine-Client"))
        {
            request.Headers.TryAddWithoutValidation("X-OpenLine-Client", ClientIdentity);
        }

        try
        {
            using var response = await _http.SendAsync(request, ct);
            if (response.IsSuccessStatusCode)
            {
                if (Unreachable)
                {
                    Unreachable = false;
                    LastError = null;
                    StatusChanged?.Invoke();
                }

                return true;
            }

            return false;
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException)
        {
            SetUnreachable();
            return false;
        }
        catch
        {
            SetUnreachable();
            return false;
        }
    }

    public Task<VapidDto?> GetVapidAsync(CancellationToken ct = default) =>
        SendAsync<VapidDto>(HttpMethod.Get, "api/push/vapid", ct: ct);

    private async Task<CallActionResult> PostCallActionAsync(string url, CancellationToken ct)
    {
        var request = new HttpRequestMessage(HttpMethod.Post, url);
        request.SetBrowserRequestCredentials(BrowserRequestCredentials.Include);
        request.SetBrowserRequestCache(BrowserRequestCache.NoStore);

        if (!string.IsNullOrEmpty(ClientIdentity)
            && !request.Headers.Contains("X-OpenLine-Client"))
        {
            request.Headers.TryAddWithoutValidation("X-OpenLine-Client", ClientIdentity);
        }

        try
        {
            using var response = await _http.SendAsync(request, ct);
            var text = await response.Content.ReadAsStringAsync(ct);

            if (response.IsSuccessStatusCode)
            {
                if (Unreachable)
                {
                    Unreachable = false;
                    LastError = null;
                    StatusChanged?.Invoke();
                }

                var envelope = string.IsNullOrWhiteSpace(text)
                    ? null
                    : JsonSerializer.Deserialize<CallEnvelopeDto>(text, Json);
                return CallActionResult.Ok(envelope?.Call);
            }

            if (response.StatusCode == HttpStatusCode.Conflict)
            {
                var conflict = string.IsNullOrWhiteSpace(text)
                    ? null
                    : JsonSerializer.Deserialize<CallActionConflictDto>(text, Json);
                return CallActionResult.Lost(conflict);
            }

            if ((int)response.StatusCode >= 500)
                SetUnreachable();

            return CallActionResult.Fail(TryReadError(text) ?? $"Request failed ({(int)response.StatusCode}).");
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException)
        {
            SetUnreachable();
            return CallActionResult.Fail("API unreachable");
        }
        catch
        {
            SetUnreachable();
            return CallActionResult.Fail("API unreachable");
        }
    }

    private static string? TryReadError(string text)
    {
        try
        {
            using var doc = JsonDocument.Parse(text);
            var root = doc.RootElement;
            var message = ReadString(root, "error")
                ?? ReadString(root, "errorMessage")
                ?? ReadString(root, "message");
            if (string.IsNullOrWhiteSpace(message))
                return null;

            var code = ReadString(root, "code") ?? ReadString(root, "errorCode");
            return string.IsNullOrWhiteSpace(code) ? message : $"{message} (code {code})";
        }
        catch
        {
            // ignore
        }

        return null;
    }

    private static string? ReadString(JsonElement root, string name)
    {
        if (!root.TryGetProperty(name, out var value))
            return null;
        if (value.ValueKind == JsonValueKind.String)
            return value.GetString();
        if (value.ValueKind == JsonValueKind.Number)
            return value.ToString();
        return null;
    }

    private Task<T?> SendAsync<T>(
        HttpMethod method,
        string url,
        object? body = null,
        bool core = false,
        CancellationToken ct = default)
    {
        var request = new HttpRequestMessage(method, url);
        if (body is not null)
            request.Content = JsonContent.Create(body, options: Json);
        return SendAsync<T>(request, core, ct);
    }

    private async Task<T?> SendAsync<T>(HttpRequestMessage request, bool core, CancellationToken ct)
    {
        request.SetBrowserRequestCredentials(BrowserRequestCredentials.Include);
        request.SetBrowserRequestCache(BrowserRequestCache.NoStore);

        if (!string.IsNullOrEmpty(ClientIdentity)
            && !request.Headers.Contains("X-OpenLine-Client"))
        {
            request.Headers.TryAddWithoutValidation("X-OpenLine-Client", ClientIdentity);
        }

        try
        {
            using var response = await _http.SendAsync(request, ct);
            if (response.IsSuccessStatusCode)
            {
                LastError = null;
                if (core || Unreachable)
                {
                    Unreachable = false;
                    StatusChanged?.Invoke();
                }

                if (response.StatusCode == HttpStatusCode.NoContent)
                    return default;

                var text = await response.Content.ReadAsStringAsync(ct);
                if (string.IsNullOrWhiteSpace(text) || typeof(T) == typeof(object))
                    return default;

                return JsonSerializer.Deserialize<T>(text, Json);
            }

            var errorText = await response.Content.ReadAsStringAsync(ct);
            LastError = TryReadError(errorText) ?? $"Request failed ({(int)response.StatusCode}).";

            if (core || (int)response.StatusCode >= 500)
                SetUnreachable();
            else
                StatusChanged?.Invoke();

            return default;
        }
        catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or JsonException)
        {
            SetUnreachable();
            return default;
        }
        catch
        {
            SetUnreachable();
            return default;
        }
    }

    private void SetUnreachable()
    {
        Unreachable = true;
        LastError = "API unreachable";
        StatusChanged?.Invoke();
    }
}
