using System.Diagnostics;
using System.Net;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Configuration;
using Twilio;
using Twilio.Rest.Api.V2010.Account;
using Twilio.TwiML;
using Twilio.Types;

var yes = args.Any(a => string.Equals(a, "--yes", StringComparison.OrdinalIgnoreCase)
    || string.Equals(a, "-y", StringComparison.OrdinalIgnoreCase));

var settings = LoadSettings();
var errors = settings.Validate();
if (errors.Count > 0)
{
    foreach (var error in errors)
        Console.Error.WriteLine(error);
    Console.Error.WriteLine();
    Console.Error.WriteLine("See OpenLine.TwilioTestCall/README.md for user-secrets and run steps.");
    return 1;
}

await using var media = await MediaHost.StartIfNeededAsync(settings);
var playUrl = media?.PublicUrl ?? settings.PlayUrl.Trim();

var twiml = BuildPlayTwiml(playUrl, settings.PlayLoop);
Console.WriteLine("This tool only Calls.create. It does not change OpenLine Voice URLs.");
Console.WriteLine();
Console.WriteLine($"  From: {settings.From}");
Console.WriteLine($"  To:   {settings.To}");
Console.WriteLine($"  Play: {playUrl}");
Console.WriteLine($"  TwiML:{Environment.NewLine}{twiml}");
Console.WriteLine();
Console.WriteLine("Register OpenLine (web or Android), then Answer when this rings.");
Console.WriteLine("From must be a purchased DID or verified CID, and must differ from To.");
Console.WriteLine();

if (!yes)
{
    Console.Write("Press Enter to place the call, Ctrl+C to cancel. ");
    Console.ReadLine();
}

TwilioClient.Init(settings.AccountSid, settings.AuthToken);

var call = await CallResource.CreateAsync(
    to: new PhoneNumber(settings.To),
    from: new PhoneNumber(settings.From),
    twiml: new Twiml(twiml),
    record: true,
    recordingChannels: "dual",
    recordingTrack: "both",
    timeout: settings.RingTimeoutSeconds);

Console.WriteLine($"Placed {call.Sid} status={call.Status}");

var finished = await WaitUntilCallFinishedAsync(call.Sid, TimeSpan.FromMinutes(5));
Console.WriteLine($"Call ended status={finished.Status} duration={finished.Duration}s");

var terminal = finished.Status?.ToString();
if (terminal is "failed" or "busy" or "no-answer" or "canceled")
{
    Console.Error.WriteLine("No recording expected for this status.");
    return 2;
}

var recording = await WaitForRecordingAsync(call.Sid, TimeSpan.FromSeconds(90));
if (recording is null)
{
    Console.Error.WriteLine("Call finished but no recording appeared. Check Twilio Console → Monitor → Logs → Calls.");
    return 3;
}

var saved = await DownloadRecordingAsync(settings, recording);
Console.WriteLine($"Saved {saved}");
return 0;

static TwilioSettings LoadSettings()
{
    var cwdSettings = Path.Combine(Directory.GetCurrentDirectory(), "appsettings.json");
    var outputSettings = Path.Combine(AppContext.BaseDirectory, "appsettings.json");
    var builder = new ConfigurationBuilder();
    if (File.Exists(outputSettings))
        builder.SetBasePath(AppContext.BaseDirectory).AddJsonFile("appsettings.json", optional: false);
    if (File.Exists(cwdSettings) && !Path.GetFullPath(cwdSettings).Equals(Path.GetFullPath(outputSettings), StringComparison.OrdinalIgnoreCase))
        builder.AddJsonFile(cwdSettings, optional: true);
    builder.AddUserSecrets(Assembly.GetExecutingAssembly(), optional: true);

    var settings = builder.Build().GetSection("Twilio").Get<TwilioSettings>() ?? new TwilioSettings();
    settings.AccountSid = settings.AccountSid.Trim();
    settings.AuthToken = settings.AuthToken.Trim();
    settings.From = settings.From.Trim();
    settings.To = settings.To.Trim();
    settings.PlayUrl = settings.PlayUrl.Trim();
    settings.PlayPath = settings.PlayPath.Trim();
    settings.PublicBaseUrl = settings.PublicBaseUrl.Trim().TrimEnd('/');
    settings.RecordingFormat = settings.RecordingFormat.Trim().ToLowerInvariant();
    settings.OutputDirectory = string.IsNullOrWhiteSpace(settings.OutputDirectory)
        ? "recordings"
        : settings.OutputDirectory.Trim();
    return settings;
}

static string BuildPlayTwiml(string playUrl, int loop)
{
    var response = new VoiceResponse();
    response.Play(new Uri(playUrl), loop: loop);
    if (loop > 0)
        response.Pause(length: 180);
    return response.ToString();
}

static async Task<CallResource> WaitUntilCallFinishedAsync(string callSid, TimeSpan limit)
{
    var deadline = DateTime.UtcNow + limit;
    CallResource call;
    do
    {
        await Task.Delay(2000);
        call = await CallResource.FetchAsync(pathSid: callSid);
        Console.WriteLine($"  {call.Status}");
        if (!IsInFlight(call.Status))
            return call;
    } while (DateTime.UtcNow < deadline);

    throw new TimeoutException($"Call {callSid} still {call.Status} after {limit.TotalMinutes:0} minutes.");
}

static bool IsInFlight(CallResource.StatusEnum? status)
{
    var value = status?.ToString();
    return value is "queued" or "ringing" or "in-progress" or "initiated";
}

static async Task<RecordingResource?> WaitForRecordingAsync(string callSid, TimeSpan limit)
{
    var deadline = DateTime.UtcNow + limit;
    while (DateTime.UtcNow < deadline)
    {
        var recordings = await RecordingResource.ReadAsync(
            new ReadRecordingOptions { CallSid = callSid });
        var ready = recordings.FirstOrDefault(r =>
            string.Equals(r.Status?.ToString(), "completed", StringComparison.OrdinalIgnoreCase));
        if (ready is not null)
            return ready;
        Console.WriteLine("  waiting for recording...");
        await Task.Delay(2000);
    }

    return null;
}

static async Task<string> DownloadRecordingAsync(TwilioSettings settings, RecordingResource recording)
{
    var ext = settings.RecordingFormat == "wav" ? "wav" : "mp3";
    var url = $"https://api.twilio.com/2010-04-01/Accounts/{settings.AccountSid}/Recordings/{recording.Sid}.{ext}";
    var destDir = Path.GetFullPath(settings.OutputDirectory);
    Directory.CreateDirectory(destDir);
    var dest = Path.Combine(destDir, $"{recording.Sid}.{ext}");

    using var http = new HttpClient();
    var token = Convert.ToBase64String(Encoding.ASCII.GetBytes($"{settings.AccountSid}:{settings.AuthToken}"));
    http.DefaultRequestHeaders.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Basic", token);
    var bytes = await http.GetByteArrayAsync(url);
    await File.WriteAllBytesAsync(dest, bytes);
    return dest;
}

sealed class TwilioSettings
{
    public string AccountSid { get; set; } = "";
    public string AuthToken { get; set; } = "";
    public string From { get; set; } = "";
    public string To { get; set; } = "";
    public string PlayUrl { get; set; } = "http://demo.twilio.com/docs/classic.mp3";
    public string PlayPath { get; set; } = "";
    public string PublicBaseUrl { get; set; } = "";
    public string RecordingFormat { get; set; } = "mp3";
    public string OutputDirectory { get; set; } = "recordings";
    public int RingTimeoutSeconds { get; set; } = 60;
    public int PlayLoop { get; set; } = 0;

    public List<string> Validate()
    {
        var errors = new List<string>();
        if (AccountSid.Length == 0)
            errors.Add("Missing Twilio:AccountSid (user-secrets).");
        if (AuthToken.Length == 0)
            errors.Add("Missing Twilio:AuthToken (user-secrets).");
        if (From.Length == 0)
            errors.Add("Missing Twilio:From (your other DID or a verified caller ID).");
        if (To.Length == 0)
            errors.Add("Missing Twilio:To (the OpenLine DID to ring).");
        if (From.Length > 0 && To.Length > 0 && Digits(From) == Digits(To))
            errors.Add("From and To are the same number. Same-DID PSTN is messy; use the other household DID or a verified CID as From.");
        if (RecordingFormat is not ("mp3" or "wav"))
            errors.Add("Twilio:RecordingFormat must be mp3 or wav.");
        if (PlayPath.Length > 0 && !File.Exists(PlayPath))
            errors.Add($"Twilio:PlayPath not found: {PlayPath}");
        if (PlayPath.Length == 0 && PlayUrl.Length == 0)
            errors.Add("Set Twilio:PlayUrl (https/http MP3) or Twilio:PlayPath (local file).");
        if (PlayPath.Length > 0 && PlayUrl.Length == 0 && PublicBaseUrl.Length == 0
            && !MediaHost.CloudflaredAvailable())
        {
            errors.Add("Local PlayPath needs a public URL. Set Twilio:PlayUrl, or Twilio:PublicBaseUrl to a tunnel you started, or put cloudflared on PATH.");
        }

        return errors;
    }

    public static string Digits(string value) =>
        new(value.Where(char.IsDigit).ToArray());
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

    public static async Task<MediaHost?> StartIfNeededAsync(TwilioSettings settings)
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
                // Twilio may disconnect mid-read.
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
            throw new TimeoutException("cloudflared started but no trycloudflare.com URL appeared. Set Twilio:PublicBaseUrl or Twilio:PlayUrl.");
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
