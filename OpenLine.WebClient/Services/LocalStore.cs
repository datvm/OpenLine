using Microsoft.JSInterop;

namespace OpenLine.WebClient.Services;

public sealed class LocalStore
{
    public const string IdentityKey = "openline.clientIdentity";
    public const string ClientIdKey = "openline.clientId";
    public const string FromKey = "openline.fromE164";

    private readonly IJSRuntime _js;

    public LocalStore(IJSRuntime js) => _js = js;

    public async Task<string?> GetIdentityAsync() =>
        EmptyToNull(await _js.InvokeAsync<string?>("localStorage.getItem", IdentityKey));

    public async Task<string?> GetClientIdAsync() =>
        EmptyToNull(await _js.InvokeAsync<string?>("localStorage.getItem", ClientIdKey));

    public async Task SetClientAsync(string id, string identity)
    {
        await _js.InvokeVoidAsync("localStorage.setItem", ClientIdKey, id);
        await _js.InvokeVoidAsync("localStorage.setItem", IdentityKey, identity);
    }

    public async Task<string?> GetFromAsync() =>
        EmptyToNull(await _js.InvokeAsync<string?>("localStorage.getItem", FromKey));

    public Task SetFromAsync(string? e164) =>
        string.IsNullOrWhiteSpace(e164)
            ? _js.InvokeVoidAsync("localStorage.removeItem", FromKey).AsTask()
            : _js.InvokeVoidAsync("localStorage.setItem", FromKey, e164).AsTask();

    public async Task ClearAsync()
    {
        await _js.InvokeVoidAsync("localStorage.removeItem", ClientIdKey);
        await _js.InvokeVoidAsync("localStorage.removeItem", IdentityKey);
        await _js.InvokeVoidAsync("localStorage.removeItem", FromKey);
    }

    private static string? EmptyToNull(string? value) =>
        string.IsNullOrWhiteSpace(value) ? null : value;
}
