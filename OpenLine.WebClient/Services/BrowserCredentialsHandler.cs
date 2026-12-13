using Microsoft.AspNetCore.Components.WebAssembly.Http;

namespace OpenLine.WebClient.Services;

/// <summary>
/// Sends Cloudflare Access cookies on same-origin API calls.
/// </summary>
public sealed class BrowserCredentialsHandler : DelegatingHandler
{
    public BrowserCredentialsHandler() : base(new HttpClientHandler())
    {
    }

    protected override Task<HttpResponseMessage> SendAsync(
        HttpRequestMessage request,
        CancellationToken cancellationToken)
    {
        request.SetBrowserRequestCredentials(BrowserRequestCredentials.Include);
        request.SetBrowserRequestCache(BrowserRequestCache.NoStore);
        return base.SendAsync(request, cancellationToken);
    }
}
