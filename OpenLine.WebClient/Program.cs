using Microsoft.AspNetCore.Components.Web;
using Microsoft.AspNetCore.Components.WebAssembly.Hosting;
using OpenLine.WebClient;
using OpenLine.WebClient.Services;

var builder = WebAssemblyHostBuilder.CreateDefault(args);
builder.RootComponents.Add<App>("#app");
builder.RootComponents.Add<HeadOutlet>("head::after");

var apiBase = builder.Configuration["ApiBaseUrl"];
if (string.IsNullOrWhiteSpace(apiBase) || apiBase is "/")
    apiBase = builder.HostEnvironment.BaseAddress;
if (!apiBase.EndsWith('/'))
    apiBase += "/";

builder.Services.AddScoped(_ => new HttpClient(new BrowserCredentialsHandler())
{
    BaseAddress = new Uri(apiBase, UriKind.Absolute)
});
builder.Services.AddScoped<ApiClient>();
builder.Services.AddScoped<LocalStore>();
builder.Services.AddScoped<VisibilityService>();
builder.Services.AddScoped<VoiceClient>();
builder.Services.AddScoped<AppState>();

await builder.Build().RunAsync();
