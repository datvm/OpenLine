using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Configuration;

var yes = args.Any(a => string.Equals(a, "--yes", StringComparison.OrdinalIgnoreCase)
    || string.Equals(a, "-y", StringComparison.OrdinalIgnoreCase));

var settings = LoadSettings();
var errors = settings.Validate();
if (errors.Count > 0)
{
    foreach (var error in errors)
        Console.Error.WriteLine(error);
    Console.Error.WriteLine();
    Console.Error.WriteLine("See OpenLine.SignalWireTestCall/README.md for user-secrets and run steps.");
    return 1;
}

await using var media = await MediaHost.StartIfNeededAsync(settings);
var playUrl = media?.PublicUrl ?? settings.PlayUrl.Trim();

var twiml = BuildPlayTwiml(playUrl, settings.PlayLoop);
Console.WriteLine("This tool only Calls.create on SignalWire LaML. It does not change OpenLine Voice URLs.");
Console.WriteLine();
Console.WriteLine($"  From: {settings.From}  (SignalWire)");
Console.WriteLine($"  To:   {settings.To}  (Twilio household DID)");
Console.WriteLine($"  Play: {playUrl}");
Console.WriteLine($"  REST: {settings.RestUrl()}");
Console.WriteLine($"  TwiML:{Environment.NewLine}{twiml}");
Console.WriteLine();
Console.WriteLine("Register OpenLine (web or Android) on the Twilio household, then Answer when this rings.");
Console.WriteLine("From must be a purchased or verified SignalWire CID. To is a Twilio OpenLine DID.");
Console.WriteLine();

if (!yes)
{
    Console.Write("Press Enter to place the call, Ctrl+C to cancel. ");
    Console.ReadLine();
}

using var laml = new LamlClient(settings);
var call = await laml.CreateCallAsync(twiml, settings);
Console.WriteLine($"Placed {call.Sid} status={call.Status}");

var finished = await WaitUntilCallFinishedAsync(laml, call.Sid, TimeSpan.FromMinutes(5));
Console.WriteLine($"Call ended status={finished.Status} duration={finished.Duration}s");

if (finished.Status is "failed" or "busy" or "no-answer" or "canceled")
{
    Console.Error.WriteLine("No recording expected for this status.");
    return 2;
}

var recording = await WaitForRecordingAsync(laml, call.Sid, TimeSpan.FromSeconds(90));
if (recording is null)
{
    Console.Error.WriteLine("Call finished but no recording appeared. Check SignalWire Dashboard → Logs → Calls.");
    return 3;
}

var saved = await laml.DownloadRecordingAsync(settings, recording.Sid);
Console.WriteLine($"Saved {saved}");
return 0;

static SignalWireSettings LoadSettings()
{
    var cwdSettings = Path.Combine(Directory.GetCurrentDirectory(), "appsettings.json");
    var outputSettings = Path.Combine(AppContext.BaseDirectory, "appsettings.json");
    var builder = new ConfigurationBuilder();
    if (File.Exists(outputSettings))
        builder.SetBasePath(AppContext.BaseDirectory).AddJsonFile("appsettings.json", optional: false);
    if (File.Exists(cwdSettings) && !Path.GetFullPath(cwdSettings).Equals(Path.GetFullPath(outputSettings), StringComparison.OrdinalIgnoreCase))
        builder.AddJsonFile(cwdSettings, optional: true);
    builder.AddUserSecrets(Assembly.GetExecutingAssembly(), optional: true);

    var settings = builder.Build().GetSection("SignalWire").Get<SignalWireSettings>() ?? new SignalWireSettings();
    settings.SpaceUrl = settings.SpaceUrl.Trim();
    settings.Space = settings.Space.Trim();
    settings.ProjectId = settings.ProjectId.Trim();
    settings.ApiToken = settings.ApiToken.Trim();
    settings.From = settings.From.Trim();
    settings.To = settings.To.Trim();
    settings.PlayUrl = settings.PlayUrl.Trim();
    settings.PlayPath = settings.PlayPath.Trim();
    settings.PublicBaseUrl = settings.PublicBaseUrl.Trim().TrimEnd('/');
    settings.RecordingFormat = settings.RecordingFormat.Trim().ToLowerInvariant();
    settings.OutputDirectory = string.IsNullOrWhiteSpace(settings.OutputDirectory)
        ? "recordings"
        : settings.OutputDirectory.Trim();
    settings.ResolvedSpace = SignalWireSettings.ParseSpace(settings.SpaceUrl, settings.Space);
    return settings;
}

static string BuildPlayTwiml(string playUrl, int loop)
{
    var url = XmlEscape(playUrl);
    var play = $"<Play loop=\"{loop}\">{url}</Play>";
    var pause = loop > 0 ? "<Pause length=\"180\"/>" : "";
    return $"<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response>{play}{pause}</Response>";
}

static string XmlEscape(string value) =>
    value.Replace("&", "&amp;", StringComparison.Ordinal)
        .Replace("<", "&lt;", StringComparison.Ordinal)
        .Replace(">", "&gt;", StringComparison.Ordinal)
        .Replace("\"", "&quot;", StringComparison.Ordinal);

static async Task<LamlCall> WaitUntilCallFinishedAsync(LamlClient laml, string callSid, TimeSpan limit)
{
    var deadline = DateTime.UtcNow + limit;
    LamlCall call;
    do
    {
        await Task.Delay(2000);
        call = await laml.FetchCallAsync(callSid);
        Console.WriteLine($"  {call.Status}");
        if (!IsInFlight(call.Status))
            return call;
    } while (DateTime.UtcNow < deadline);

    throw new TimeoutException($"Call {callSid} still {call.Status} after {limit.TotalMinutes:0} minutes.");
}

static bool IsInFlight(string? status) =>
    status is "queued" or "ringing" or "in-progress" or "initiated";

static async Task<LamlRecording?> WaitForRecordingAsync(LamlClient laml, string callSid, TimeSpan limit)
{
    var deadline = DateTime.UtcNow + limit;
    while (DateTime.UtcNow < deadline)
    {
        var recordings = await laml.ListRecordingsAsync(callSid);
        var ready = recordings.FirstOrDefault(r =>
            string.Equals(r.Status, "completed", StringComparison.OrdinalIgnoreCase));
        if (ready is not null)
            return ready;
        Console.WriteLine("  waiting for recording...");
        await Task.Delay(2000);
    }

    return null;
}

sealed class SignalWireSettings
{
    public string SpaceUrl { get; set; } = "";
    public string Space { get; set; } = "";
    public string ProjectId { get; set; } = "";
    public string ApiToken { get; set; } = "";
    public string From { get; set; } = "";
    public string To { get; set; } = "";
    public string PlayUrl { get; set; } = "http://demo.twilio.com/docs/classic.mp3";
    public string PlayPath { get; set; } = "";
    public string PublicBaseUrl { get; set; } = "";
    public string RecordingFormat { get; set; } = "mp3";
    public string OutputDirectory { get; set; } = "recordings";
    public int RingTimeoutSeconds { get; set; } = 60;
    public int PlayLoop { get; set; } = 0;
    public string ResolvedSpace { get; set; } = "";

    public string RestUrl() =>
        $"https://{ResolvedSpace}.signalwire.com/api/laml/2010-04-01/Accounts/{ProjectId}";

    public List<string> Validate()
    {
        var errors = new List<string>();
        if (ResolvedSpace.Length == 0)
            errors.Add("Missing SignalWire:SpaceUrl or SignalWire:Space (user-secrets). SpaceUrl is https://YOURSPACE.signalwire.com; Space is the subdomain YOURSPACE.");
        if (ProjectId.Length == 0)
            errors.Add("Missing SignalWire:ProjectId (user-secrets).");
        if (ApiToken.Length == 0)
            errors.Add("Missing SignalWire:ApiToken (user-secrets).");
        if (From.Length == 0)
            errors.Add("Missing SignalWire:From (your verified SignalWire DID).");
        if (To.Length == 0)
            errors.Add("Missing SignalWire:To (the OpenLine Twilio DID to ring, e.g. +14314444467).");
        if (From.Length > 0 && To.Length > 0 && Digits(From) == Digits(To))
            errors.Add("From and To are the same number. From must be the SignalWire DID; To must be a Twilio household DID.");
        if (RecordingFormat is not ("mp3" or "wav"))
            errors.Add("SignalWire:RecordingFormat must be mp3 or wav.");
        if (PlayPath.Length > 0 && !File.Exists(PlayPath))
            errors.Add($"SignalWire:PlayPath not found: {PlayPath}");
        if (PlayPath.Length == 0 && PlayUrl.Length == 0)
            errors.Add("Set SignalWire:PlayUrl (https/http MP3) or SignalWire:PlayPath (local file).");
        if (PlayPath.Length > 0 && PlayUrl.Length == 0 && PublicBaseUrl.Length == 0
            && !MediaHost.CloudflaredAvailable())
        {
            errors.Add("Local PlayPath needs a public URL. Set SignalWire:PlayUrl, or SignalWire:PublicBaseUrl to a tunnel you started, or put cloudflared on PATH.");
        }

        return errors;
    }

    public static string Digits(string value) =>
        new(value.Where(char.IsDigit).ToArray());

    public static string ParseSpace(string spaceUrl, string space)
    {
        var raw = spaceUrl.Length > 0 ? spaceUrl : space;
        raw = raw.Trim();
        if (raw.Length == 0)
            return "";

        if (raw.Contains("://", StringComparison.Ordinal))
        {
            if (!Uri.TryCreate(raw, UriKind.Absolute, out var uri) || uri.Host.Length == 0)
                return "";
            return SpaceFromHost(uri.Host);
        }

        if (raw.Contains('/', StringComparison.Ordinal))
        {
            var host = raw.Split('/')[0];
            return SpaceFromHost(host);
        }

        return SpaceFromHost(raw);
    }

    static string SpaceFromHost(string host)
    {
        host = host.Trim().TrimEnd('.').ToLowerInvariant();
        const string suffix = ".signalwire.com";
        if (host.EndsWith(suffix, StringComparison.Ordinal))
        {
            var sub = host[..^suffix.Length];
            return sub.Length > 0 && sub.IndexOf('.') < 0 ? sub : "";
        }

        return host.IndexOf('.') < 0 ? host : "";
    }
}

sealed class LamlCall
{
    public required string Sid { get; init; }
    public string Status { get; init; } = "";
    public string Duration { get; init; } = "";
}

sealed class LamlRecording
{
    public required string Sid { get; init; }
    public string Status { get; init; } = "";
}

sealed class LamlClient : IDisposable
{
    private readonly HttpClient _http;
    private readonly HttpClient _anon;
    private readonly string _restUrl;

    public LamlClient(SignalWireSettings settings)
    {
        _restUrl = settings.RestUrl();
        var handler = new HttpClientHandler { AllowAutoRedirect = false };
        _http = new HttpClient(handler) { Timeout = TimeSpan.FromMinutes(2) };
        var token = Convert.ToBase64String(Encoding.ASCII.GetBytes($"{settings.ProjectId}:{settings.ApiToken}"));
        _http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Basic", token);
        _anon = new HttpClient { Timeout = TimeSpan.FromMinutes(2) };
    }

    public async Task<LamlCall> CreateCallAsync(string twiml, SignalWireSettings settings)
    {
        var fields = new Dictionary<string, string>
        {
            ["To"] = settings.To,
            ["From"] = settings.From,
            ["Twiml"] = twiml,
            ["Record"] = "true",
            ["RecordingChannels"] = "dual",
            ["RecordingTrack"] = "both",
            ["Timeout"] = settings.RingTimeoutSeconds.ToString(),
        };
        using var content = new FormUrlEncodedContent(fields);
        using var response = await _http.PostAsync($"{_restUrl}/Calls.json", content);
        var json = await ReadJsonAsync(response);
        if (!response.IsSuccessStatusCode)
            throw new InvalidOperationException(FormatError("Calls.create", response.StatusCode, json));
        var sid = StringProp(json, "sid");
        if (sid.Length == 0)
            throw new InvalidOperationException("Calls.create succeeded but returned no sid.");
        return new LamlCall
        {
            Sid = sid,
            Status = StringProp(json, "status"),
            Duration = StringProp(json, "duration"),
        };
    }

    public async Task<LamlCall> FetchCallAsync(string callSid)
    {
        using var response = await _http.GetAsync($"{_restUrl}/Calls/{Uri.EscapeDataString(callSid)}.json");
        var json = await ReadJsonAsync(response);
        if (!response.IsSuccessStatusCode)
            throw new InvalidOperationException(FormatError("Calls.fetch", response.StatusCode, json));
        return new LamlCall
        {
            Sid = StringProp(json, "sid"),
            Status = StringProp(json, "status"),
            Duration = StringProp(json, "duration"),
        };
    }

    public async Task<IReadOnlyList<LamlRecording>> ListRecordingsAsync(string callSid)
    {
        using var response = await _http.GetAsync(
            $"{_restUrl}/Calls/{Uri.EscapeDataString(callSid)}/Recordings.json");
        var json = await ReadJsonAsync(response);
        if (!response.IsSuccessStatusCode)
            throw new InvalidOperationException(FormatError("Recordings.list", response.StatusCode, json));

        if (json.ValueKind != JsonValueKind.Object
            || !json.TryGetProperty("recordings", out var list)
            || list.ValueKind != JsonValueKind.Array)
        {
            return [];
        }

        var recordings = new List<LamlRecording>();
        foreach (var item in list.EnumerateArray())
        {
            var sid = StringProp(item, "sid");
            if (sid.Length == 0)
                continue;
            recordings.Add(new LamlRecording
            {
                Sid = sid,
                Status = StringProp(item, "status"),
            });
        }

        return recordings;
    }

    public async Task<string> DownloadRecordingAsync(SignalWireSettings settings, string recordingSid)
    {
        var ext = settings.RecordingFormat == "wav" ? "wav" : "mp3";
        var url = $"{_restUrl}/Recordings/{Uri.EscapeDataString(recordingSid)}.{ext}";
        var destDir = Path.GetFullPath(settings.OutputDirectory);
        Directory.CreateDirectory(destDir);
        var dest = Path.Combine(destDir, $"{recordingSid}.{ext}");

        var bytes = await GetMediaAsync(url);
        await File.WriteAllBytesAsync(dest, bytes);
        return dest;
    }

    async Task<byte[]> GetMediaAsync(string url)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        request.Headers.Accept.Clear();
        request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("*/*"));
        using var response = await _http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead);
        var code = (int)response.StatusCode;
        if (code is 301 or 302 or 303 or 307 or 308)
        {
            var location = response.Headers.Location
                ?? throw new InvalidOperationException("Recording redirect had no Location.");
            if (!location.IsAbsoluteUri)
                location = new Uri(new Uri(url), location);
            if (!string.Equals(location.Scheme, "https", StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Recording redirect was not HTTPS.");
            return await _anon.GetByteArrayAsync(location);
        }

        if (!response.IsSuccessStatusCode)
        {
            var json = await ReadJsonAsync(response);
            throw new InvalidOperationException(FormatError("Recordings.download", response.StatusCode, json));
        }

        return await response.Content.ReadAsByteArrayAsync();
    }

    static async Task<JsonElement> ReadJsonAsync(HttpResponseMessage response)
    {
        var text = await response.Content.ReadAsStringAsync();
        if (string.IsNullOrWhiteSpace(text))
            return default;
        try
        {
            using var doc = JsonDocument.Parse(text);
            return doc.RootElement.Clone();
        }
        catch (JsonException)
        {
            return default;
        }
    }

    static string StringProp(JsonElement json, string name)
    {
        if (json.ValueKind != JsonValueKind.Object || !json.TryGetProperty(name, out var value))
            return "";
        return value.ValueKind switch
        {
            JsonValueKind.String => value.GetString() ?? "",
            JsonValueKind.Number => value.ToString(),
            JsonValueKind.True => "true",
            JsonValueKind.False => "false",
            _ => "",
        };
    }

    static string FormatError(string op, HttpStatusCode status, JsonElement json)
    {
        var message = StringProp(json, "message");
        if (message.Length == 0)
            message = StringProp(json, "error");
        var code = StringProp(json, "code");
        var detail = message.Length > 0
            ? (code.Length > 0 ? $"{code}: {message}" : message)
            : json.ValueKind == JsonValueKind.Undefined ? "(empty body)" : json.ToString();
        return $"{op} failed HTTP {(int)status}: {detail}";
    }

    public void Dispose()
    {
        _http.Dispose();
        _anon.Dispose();
    }
}

sealed class MediaHost : IAsyncDisposable
{
    private static readonly Regex TryCloudflareUrl = new(
        @"https://[a-z0-9-]+\.trycloudflare\.com",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private readonly HttpListener _listener;
    private readonly Process? _tunnel;
    private readonly Task _serve;
    private readonly CancellationTokenSource _cts;

    public string PublicUrl { get; }

    private MediaHost(HttpListener listener, Process? tunnel, Task serve, CancellationTokenSource cts, string publicUrl)
    {
        _listener = listener;
        _tunnel = tunnel;
        _serve = serve;
        _cts = cts;
        PublicUrl = publicUrl;
    }

    public static bool CloudflaredAvailable() =>
        FindCloudflared() is not null;

    public static async Task<MediaHost?> StartIfNeededAsync(SignalWireSettings settings)
    {
        if (settings.PlayPath.Length == 0)
            return null;

        var filePath = Path.GetFullPath(settings.PlayPath);
        var ext = Path.GetExtension(filePath);
        if (string.IsNullOrEmpty(ext))
            ext = ".mp3";
        var contentType = ext.Equals(".wav", StringComparison.OrdinalIgnoreCase) ? "audio/wav" : "audio/mpeg";

        var port = GetFreePort();
        var prefix = $"http://127.0.0.1:{port}/";
        var listener = new HttpListener();
        listener.Prefixes.Add(prefix);
        listener.Start();

        var hostCts = new CancellationTokenSource();
        var serve = ServeAsync(listener, filePath, contentType, hostCts.Token);
        var mediaPath = "/media" + ext.ToLowerInvariant();

        string publicBase;
        Process? tunnel = null;
        try
        {
            if (settings.PublicBaseUrl.Length > 0)
            {
                publicBase = settings.PublicBaseUrl;
                Console.WriteLine($"Serving {filePath} at {prefix} (PublicBaseUrl={publicBase})");
            }
            else
            {
                Console.WriteLine($"Serving {filePath} at {prefix}; starting cloudflared quick tunnel (no Cloudflare config).");
                (tunnel, publicBase) = await StartCloudflaredAsync(port);
                Console.WriteLine($"Tunnel {publicBase}");
            }
        }
        catch
        {
            hostCts.Cancel();
            try { listener.Stop(); } catch { /* ignore */ }
            listener.Close();
            if (tunnel is not null)
                TryKill(tunnel);
            hostCts.Dispose();
            throw;
        }

        return new MediaHost(listener, tunnel, serve, hostCts, publicBase + mediaPath);
    }

    private static int GetFreePort()
    {
        var tcp = new System.Net.Sockets.TcpListener(IPAddress.Loopback, 0);
        tcp.Start();
        var port = ((IPEndPoint)tcp.LocalEndpoint).Port;
        tcp.Stop();
        return port;
    }

    private static async Task ServeAsync(HttpListener listener, string filePath, string contentType, CancellationToken ct)
    {
        var bytes = await File.ReadAllBytesAsync(filePath, ct);
        while (!ct.IsCancellationRequested)
        {
            HttpListenerContext ctx;
            try
            {
                ctx = await listener.GetContextAsync().WaitAsync(ct);
            }
            catch (OperationCanceledException)
            {
                break;
            }
            catch (HttpListenerException)
            {
                break;
            }

            try
            {
                ctx.Response.StatusCode = 200;
                ctx.Response.ContentType = contentType;
                ctx.Response.ContentLength64 = bytes.Length;
                if (!string.Equals(ctx.Request.HttpMethod, "HEAD", StringComparison.OrdinalIgnoreCase))
                    await ctx.Response.OutputStream.WriteAsync(bytes, ct);
            }
            catch
            {
                // SignalWire may disconnect mid-read.
            }
            finally
            {
                try { ctx.Response.Close(); } catch { /* ignore */ }
            }
        }
    }

    private static async Task<(Process process, string url)> StartCloudflaredAsync(int port)
    {
        var exe = FindCloudflared()
            ?? throw new InvalidOperationException("cloudflared not found on PATH.");

        var start = new ProcessStartInfo
        {
            FileName = exe,
            Arguments = $"tunnel --no-autoupdate --url http://127.0.0.1:{port}",
            RedirectStandardError = true,
            RedirectStandardOutput = true,
            UseShellExecute = false,
            CreateNoWindow = true,
        };
        var process = Process.Start(start)
            ?? throw new InvalidOperationException("Failed to start cloudflared.");

        var found = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        void look(string? line)
        {
            if (line is null || found.Task.IsCompleted)
                return;
            var match = TryCloudflareUrl.Match(line);
            if (match.Success)
                found.TrySetResult(match.Value.TrimEnd('/'));
        }

        process.OutputDataReceived += (_, e) => look(e.Data);
        process.ErrorDataReceived += (_, e) => look(e.Data);
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();

        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(25));
        timeout.Token.Register(() => found.TrySetCanceled());
        try
        {
            var url = await found.Task;
            return (process, url);
        }
        catch
        {
            TryKill(process);
            throw new TimeoutException("cloudflared started but no trycloudflare.com URL appeared. Set SignalWire:PublicBaseUrl or SignalWire:PlayUrl.");
        }
    }

    private static string? FindCloudflared()
    {
        var names = OperatingSystem.IsWindows()
            ? new[] { "cloudflared.exe", "cloudflared" }
            : new[] { "cloudflared" };
        foreach (var name in names)
        {
            var found = FindOnPath(name);
            if (found is not null)
                return found;
        }

        return null;
    }

    private static string? FindOnPath(string fileName)
    {
        if (File.Exists(fileName))
            return Path.GetFullPath(fileName);
        var paths = (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator);
        foreach (var dir in paths)
        {
            if (dir.Length == 0)
                continue;
            var candidate = Path.Combine(dir, fileName);
            if (File.Exists(candidate))
                return candidate;
        }

        return null;
    }

    private static void TryKill(Process process)
    {
        try
        {
            if (!process.HasExited)
                process.Kill(entireProcessTree: true);
        }
        catch
        {
            // ignore
        }
    }

    public async ValueTask DisposeAsync()
    {
        _cts.Cancel();
        try { _listener.Stop(); } catch { /* ignore */ }
        _listener.Close();
        if (_tunnel is not null)
            TryKill(_tunnel);
        try { await _serve.WaitAsync(TimeSpan.FromSeconds(2)); } catch { /* ignore */ }
        _cts.Dispose();
        _tunnel?.Dispose();
    }
}
