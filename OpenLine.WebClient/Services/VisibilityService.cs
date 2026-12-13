using Microsoft.JSInterop;

namespace OpenLine.WebClient.Services;

public sealed class VisibilityService : IAsyncDisposable
{
    private readonly IJSRuntime _js;
    private DotNetObjectReference<VisibilityService>? _self;
    private bool _visible = true;

    public VisibilityService(IJSRuntime js) => _js = js;

    public bool IsVisible => _visible;

    public event Action<bool>? Changed;

    public async Task StartAsync()
    {
        if (_self is not null)
            return;

        _self = DotNetObjectReference.Create(this);
        try
        {
            _visible = await _js.InvokeAsync<bool>("openLineApp.isVisible");
            await _js.InvokeVoidAsync("openLineApp.subscribeVisibility", _self);
        }
        catch
        {
            _visible = true;
        }
    }

    [JSInvokable]
    public Task OnVisibilityChange(bool visible)
    {
        _visible = visible;
        Changed?.Invoke(visible);
        return Task.CompletedTask;
    }

    public ValueTask DisposeAsync()
    {
        _self?.Dispose();
        _self = null;
        return ValueTask.CompletedTask;
    }
}
