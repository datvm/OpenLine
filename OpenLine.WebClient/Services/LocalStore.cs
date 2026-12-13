using Microsoft.JSInterop;

namespace OpenLine.WebClient.Services;

public sealed class LocalStore
{
    public const string IdentityKey = "openline.clientIdentity";
    public const string ClientIdKey = "openline.clientId";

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

    public async Task ClearAsync()
    {
        await _js.InvokeVoidAsync("localStorage.removeItem", ClientIdKey);
        await _js.InvokeVoidAsync("localStorage.removeItem", IdentityKey);
    }

    private static string? EmptyToNull(string? value) =>
        string.IsNullOrWhiteSpace(value) ? null : value;
}
