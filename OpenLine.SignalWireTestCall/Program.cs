using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Net.Http.Headers;
using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Configuration;

#if DEBUG

//args = [ "--", "inbound" ];

#endif

if (HasFlag(args, "--help", "-h", "help"))
{
    PrintHelp();
    return 0;
}

var inbound = HasFlag(args, "--inbound", "-inbound", "inbound", "--listen", "listen");
var yes = HasFlag(args, "--yes", "-y");
var noRetarget = HasFlag(args, "--no-retarget");
var retargetAnyway = HasFlag(args, "--retarget-anyway");

var settings = LoadSettings();
var errors = settings.Validate(inbound);
if (errors.Count > 0)
{
    foreach (var error in errors)
        Console.Error.WriteLine(error);
    Console.Error.WriteLine();
    Console.Error.WriteLine("See OpenLine.SignalWireTestCall/README.md for user-secrets and run steps.");
    return 1;
}

return inbound
    ? await RunInboundAsync(settings, yes, noRetarget, retargetAnyway)
    : await RunOutboundAsync(settings, yes);

static bool HasFlag(string[] args, params string[] names) =>
    args.Any(a => names.Any(n => string.Equals(a, n, StringComparison.OrdinalIgnoreCase)));

static void PrintHelp()
{
    Console.WriteLine("OpenLine.SignalWireTestCall — SignalWire PSTN test console");
    Console.WriteLine();
    Console.WriteLine("Outbound (default): Calls.create from SignalWire:From to a Twilio household DID.");
    Console.WriteLine("  dotnet run --project OpenLine.SignalWireTestCall");
    Console.WriteLine("  dotnet run --project OpenLine.SignalWireTestCall -- --yes");
    Console.WriteLine();
    Console.WriteLine("Inbound: listen on SignalWire:From, answer, record. Temporarily points that");
    Console.WriteLine("SignalWire number's Voice URL at a local webhook (cloudflared) and restores it on exit.");
    Console.WriteLine("  dotnet run --project OpenLine.SignalWireTestCall -- inbound");
    Console.WriteLine("  dotnet run --project OpenLine.SignalWireTestCall -- inbound --yes");
    Console.WriteLine("  dotnet run --project OpenLine.SignalWireTestCall -- inbound --no-retarget");
    Console.WriteLine();
    Console.WriteLine("Never retargets Twilio household DIDs +14314444467 / +14314444627.");
    Console.WriteLine("See OpenLine.SignalWireTestCall/README.md");
}

static async Task<int> RunOutboundAsync(SignalWireSettings settings, bool yes)
{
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
    // One Calls.create only. Extra OpenLine rings after hangup/Ctrl+C are leftover
    // SW legs (parent still playing, or a retry child), not a second create.
    var call = await laml.CreateCallAsync(twiml, settings);
    Console.WriteLine($"Placed {call.Sid} status={call.Status}");
    Console.WriteLine("Ctrl+C hangs up this SignalWire parent and any extra From→To legs. It does not place another call.");

    using var cts = new CancellationTokenSource();
    Console.CancelKeyPress += (_, e) =>
    {
        e.Cancel = true;
        Console.WriteLine();
        Console.WriteLine("Stopping — hanging up SignalWire parent (no new Calls.create)...");
        cts.Cancel();
    };

    using var sweepCts = CancellationTokenSource.CreateLinkedTokenSource(cts.Token);
    var sweep = Task.Run(async () =>
    {
        while (!sweepCts.IsCancellationRequested)
        {
            try
            {
                await HangupExtraLegsAsync(laml, settings.From, settings.To, call.Sid);
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine($"Extra-leg sweep failed: {ex.Message}");
            }

            try
            {
                await Task.Delay(2000, sweepCts.Token);
            }
            catch (OperationCanceledException)
            {
                break;
            }
        }
    });

    try
    {
        var finished = await WaitUntilCallFinishedAsync(
            laml, call.Sid, TimeSpan.FromMinutes(5), cts.Token);

        if (cts.IsCancellationRequested)
        {
            Console.WriteLine("SignalWire legs hung up. OpenLine should not get another inbound from this console.");
            return 0;
        }

        if (finished is null)
        {
            Console.Error.WriteLine("Call did not finish.");
            return 2;
        }

        Console.WriteLine($"Call ended status={finished.Status} duration={finished.Duration}s");

        if (finished.Status is "failed" or "busy" or "no-answer" or "canceled")
        {
            Console.Error.WriteLine("No recording expected for this status.");
            return 2;
        }

        var recording = await WaitForRecordingAsync(laml, call.Sid, TimeSpan.FromSeconds(90), cts.Token);
        if (recording is null)
        {
            Console.Error.WriteLine("Call finished but no recording appeared. Check SignalWire Dashboard → Logs → Calls.");
            return 3;
        }

        var saved = await laml.DownloadRecordingAsync(settings, recording.Sid, cts.Token);
        if (saved is null)
            return 3;
        Console.WriteLine($"Saved {saved}");
        return 0;
    }
    catch (OperationCanceledException)
    {
        Console.WriteLine("SignalWire legs hung up. OpenLine should not get another inbound from this console.");
        return 0;
    }
    finally
    {
        sweepCts.Cancel();
        try { await sweep.WaitAsync(TimeSpan.FromSeconds(5)); }
        catch { /* ignore */ }
        try
        {
            await laml.HangupCallAsync(call.Sid);
            await HangupLiveLegsAsync(laml, settings.From, settings.To, keepSid: null);
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"Hangup live legs failed: {ex.Message}");
        }
    }
}

static async Task<int> RunInboundAsync(
    SignalWireSettings settings, bool yes, bool noRetarget, bool retargetAnyway)
{
    if (HouseholdDids.IsProtected(settings.From))
    {
        Console.Error.WriteLine(
            $"Refusing inbound listen: SignalWire:From is a Twilio household DID ({settings.From}).");
        Console.Error.WriteLine(
            "From must be your SignalWire number. Never retarget +14314444467 or +14314444627.");
        return 4;
    }

    byte[]? mediaBytes = null;
    string mediaPath = "";
    string mediaType = "audio/mpeg";
    string? playUrl = null;
    if (settings.PlayPath.Length > 0)
    {
        var filePath = Path.GetFullPath(settings.PlayPath);
        var ext = Path.GetExtension(filePath);
        if (string.IsNullOrEmpty(ext))
            ext = ".mp3";
        mediaType = ext.Equals(".wav", StringComparison.OrdinalIgnoreCase) ? "audio/wav" : "audio/mpeg";
        mediaPath = "/media" + ext.ToLowerInvariant();
        mediaBytes = await File.ReadAllBytesAsync(filePath);
    }

    var downloaded = new ConcurrentDictionary<string, byte>(StringComparer.OrdinalIgnoreCase);
    var liveInbound = new ConcurrentDictionary<string, byte>(StringComparer.OrdinalIgnoreCase);
    using var laml = new LamlClient(settings);
    using var cts = new CancellationTokenSource();

    await using var server = await LocalHttpServer.StartAsync(
        settings.PublicBaseUrl,
        async (req, res, publicBase, ct) =>
        {
            var path = req.Url?.AbsolutePath ?? "/";
            if (path.Length > 1)
                path = path.TrimEnd('/');

            if (mediaBytes is not null
                && string.Equals(path, mediaPath, StringComparison.OrdinalIgnoreCase))
            {
                res.StatusCode = 200;
                res.ContentType = mediaType;
                res.ContentLength64 = mediaBytes.Length;
                if (!string.Equals(req.HttpMethod, "HEAD", StringComparison.OrdinalIgnoreCase))
                    await res.OutputStream.WriteAsync(mediaBytes, ct);
                return;
            }

            if (path is "/" or "")
            {
                var ok = Encoding.UTF8.GetBytes("ok");
                res.StatusCode = 200;
                res.ContentType = "text/plain; charset=utf-8";
                res.ContentLength64 = ok.Length;
                if (!string.Equals(req.HttpMethod, "HEAD", StringComparison.OrdinalIgnoreCase))
                    await res.OutputStream.WriteAsync(ok, ct);
                return;
            }

            var form = await ReadFormAsync(req);
            if (string.Equals(path, "/voice", StringComparison.OrdinalIgnoreCase))
            {
                var from = FormValue(form, "From");
                var to = FormValue(form, "To");
                var callSid = FormValue(form, "CallSid");
                Console.WriteLine($"Inbound CallSid={callSid} From={from} To={to}");
                if (cts.IsCancellationRequested)
                {
                    // Stopping: Hangup only. Never Dial / never re-originate.
                    await WriteTwimlAsync(res, HangupTwiml());
                    if (callSid.Length > 0)
                        _ = laml.HangupCallAsync(callSid);
                    return;
                }

                if (callSid.Length > 0)
                    liveInbound.TryAdd(callSid, 0);
                var clip = playUrl;
                await WriteTwimlAsync(res, BuildInboundTwiml(settings, publicBase, clip));
                return;
            }

            if (string.Equals(path, "/hangup", StringComparison.OrdinalIgnoreCase))
            {
                var callSid = FormValue(form, "CallSid");
                var recordingSid = FormValue(form, "RecordingSid");
                Console.WriteLine($"Record finished CallSid={callSid} RecordingSid={recordingSid}");
                // Hangup only — Dial / a new Calls.create here would start another inbound.
                await WriteTwimlAsync(res, HangupTwiml());
                if (callSid.Length > 0)
                    liveInbound.TryAdd(callSid, 0);
                _ = SaveInboundRecordingAsync(laml, settings, downloaded, recordingSid, callSid);
                return;
            }

            if (string.Equals(path, "/status", StringComparison.OrdinalIgnoreCase))
            {
                var callSid = FormValue(form, "CallSid");
                var callStatus = FormValue(form, "CallStatus");
                Console.WriteLine($"Status callback CallSid={callSid} CallStatus={callStatus}");
                res.StatusCode = 204;
                res.ContentLength64 = 0;
                if (callSid.Length > 0
                    && callStatus is "completed" or "canceled" or "busy" or "failed" or "no-answer")
                {
                    _ = laml.HangupCallAsync(callSid);
                }

                return;
            }

            if (string.Equals(path, "/recording", StringComparison.OrdinalIgnoreCase))
            {
                var callSid = FormValue(form, "CallSid");
                var recordingSid = FormValue(form, "RecordingSid");
                var status = FormValue(form, "RecordingStatus");
                Console.WriteLine($"Recording callback CallSid={callSid} RecordingSid={recordingSid} status={status}");
                res.StatusCode = 204;
                res.ContentLength64 = 0;
                _ = SaveInboundRecordingAsync(laml, settings, downloaded, recordingSid, callSid);
                return;
            }

            res.StatusCode = 404;
            res.ContentLength64 = 0;
        });

    if (mediaBytes is not null)
        playUrl = server.PublicBase + mediaPath;

    var voiceUrl = server.PublicBase + "/voice";
    Console.WriteLine("Inbound listen — parked answer + record. Not realtime OpenLine.");
    Console.WriteLine();
    Console.WriteLine($"  SignalWire DID: {settings.From}");
    Console.WriteLine($"  Local:          {server.LocalPrefix}");
    Console.WriteLine($"  Public webhook: {voiceUrl}");
    Console.WriteLine($"  REST:           {settings.RestUrl()}");
    Console.WriteLine($"  Record:         {settings.RecordingFormat} under {Path.GetFullPath(settings.OutputDirectory)}");
    if (playUrl is not null)
        Console.WriteLine($"  Play once:      {playUrl}");
    Console.WriteLine();
    Console.WriteLine("This process may retarget the SignalWire DID Voice URL only.");
    Console.WriteLine("It will NEVER change Twilio household DIDs +14314444467 or +14314444627.");
    Console.WriteLine();
    Console.WriteLine("Call the SignalWire DID while this is running:");
    Console.WriteLine($"  • Cell → {settings.From}");
    Console.WriteLine($"  • Or OpenLine.TwilioTestCall with Twilio:To={settings.From} and Twilio:From=+14314444467 or +14314444627");
    Console.WriteLine("    (those Twilio DIDs stay on OpenLine; only the caller From/To of Calls.create change).");
    Console.WriteLine();

    IncomingNumber? original = null;
    var retargeted = false;
    if (!noRetarget)
    {
        try
        {
            original = await laml.FindIncomingNumberAsync(settings.From);
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"Could not list SignalWire IncomingPhoneNumbers: {ex.Message}");
            Console.Error.WriteLine("Token needs the Numbers scope, or pass --no-retarget and set Voice URL in the dashboard.");
            return 5;
        }

        if (original is null)
        {
            Console.Error.WriteLine($"No SignalWire IncomingPhoneNumber matched {settings.From}.");
            Console.Error.WriteLine("From must be a purchased SignalWire DID on this project (not a Twilio DID).");
            return 5;
        }

        if (HouseholdDids.IsProtected(original.PhoneNumber))
        {
            Console.Error.WriteLine(
                $"Refusing to update {original.PhoneNumber} (sid {original.Sid}): that is a Twilio household DID.");
            return 4;
        }

        if (!HouseholdDids.SameNumber(original.PhoneNumber, settings.From))
        {
            Console.Error.WriteLine(
                $"Refusing to update {original.PhoneNumber}: it does not match SignalWire:From {settings.From}.");
            return 4;
        }

        Console.WriteLine($"Found {original.PhoneNumber} sid={original.Sid} handler={original.CallHandler}");
        Console.WriteLine($"  current VoiceUrl: {DisplayUrl(original.VoiceUrl)}");
        if (original.VoiceApplicationSid.Length > 0)
            Console.WriteLine($"  current VoiceApplicationSid: {original.VoiceApplicationSid}");
        Console.WriteLine("  (saved; will restore on exit)");
        Console.WriteLine();

        if (!original.CanRestoreViaLaml() && !retargetAnyway)
        {
            Console.Error.WriteLine(
                $"call_handler={original.CallHandler} was not set via the Compatibility API.");
            Console.Error.WriteLine(
                "Restoring VoiceUrl after this test would leave the number on laml_webhooks, not the original handler.");
            Console.Error.WriteLine("Pass --retarget-anyway to proceed anyway, or --no-retarget and set Voice URL in the dashboard.");
            return 6;
        }

        if (!yes)
        {
            Console.Write($"Press Enter to point {original.PhoneNumber} Voice URL at this webhook, Ctrl+C to cancel. ");
            Console.ReadLine();
        }

        try
        {
            await laml.UpdateIncomingNumberAsync(original.Sid, new Dictionary<string, string>
            {
                ["VoiceUrl"] = voiceUrl,
                ["VoiceMethod"] = "POST",
                ["VoiceApplicationSid"] = "",
            });
            retargeted = true;
            Console.WriteLine($"Voice URL set to {voiceUrl}");
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"Could not update Voice URL: {ex.Message}");
            Console.Error.WriteLine("Pass --no-retarget and set the SignalWire number Voice URL in the dashboard to:");
            Console.Error.WriteLine($"  {voiceUrl}");
            return 5;
        }
    }
    else
    {
        Console.WriteLine("--no-retarget: set the SignalWire number Voice URL in the dashboard to:");
        Console.WriteLine($"  {voiceUrl}");
        Console.WriteLine("Restore that URL yourself when you stop this process.");
        Console.WriteLine();
        if (!yes)
        {
            Console.Write("Press Enter when the Voice URL is pointed here (or to start listening if it already is). ");
            Console.ReadLine();
        }
    }

    PrintManualRestore(original);

    Console.CancelKeyPress += (_, e) =>
    {
        e.Cancel = true;
        Console.WriteLine();
        Console.WriteLine("Stopping — hanging up live inbound legs and restoring Voice URL...");
        cts.Cancel();
    };

    Console.WriteLine("Listening. Hang up when done; recordings download automatically. Ctrl+C hangs up, restores Voice URL, and does not Dial.");
    var restoreFailed = false;
    try
    {
        await Task.Delay(Timeout.Infinite, cts.Token);
    }
    catch (OperationCanceledException)
    {
        // Ctrl+C
    }
    finally
    {
        foreach (var sid in liveInbound.Keys)
        {
            try
            {
                await laml.HangupCallAsync(sid);
                Console.WriteLine($"Hung up inbound {sid}");
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine($"Hangup {sid} failed: {ex.Message}");
            }
        }

        if (retargeted && original is not null)
        {
            Console.WriteLine("Restoring SignalWire Voice URL...");
            try
            {
                await laml.RestoreIncomingNumberAsync(original);
                Console.WriteLine($"Restored {original.PhoneNumber} handler={original.CallHandler} VoiceUrl={DisplayUrl(original.VoiceUrl)}");
            }
            catch (Exception ex)
            {
                restoreFailed = true;
                Console.Error.WriteLine($"RESTORE FAILED: {ex.Message}");
                PrintManualRestore(original);
            }
        }
    }

    return restoreFailed ? 7 : 0;
}

static void PrintManualRestore(IncomingNumber? original)
{
    if (original is null)
        return;
    Console.WriteLine("If this process is killed, restore in SignalWire Dashboard → Phone Numbers, or POST IncomingPhoneNumbers:");
    Console.WriteLine($"  Sid: {original.Sid}  {original.PhoneNumber}");
    if (original.VoiceApplicationSid.Length > 0)
        Console.WriteLine($"  VoiceApplicationSid: {original.VoiceApplicationSid}");
    else
        Console.WriteLine($"  VoiceUrl: {DisplayUrl(original.VoiceUrl)}  VoiceMethod: {original.VoiceMethod}");
    Console.WriteLine();
}

static string DisplayUrl(string url) => url.Length > 0 ? url : "(empty)";

static async Task SaveInboundRecordingAsync(
    LamlClient laml,
    SignalWireSettings settings,
    ConcurrentDictionary<string, byte> downloaded,
    string recordingSid,
    string callSid)
{
    try
    {
        var sid = recordingSid;
        if (sid.Length == 0 && callSid.Length > 0)
        {
            var recording = await WaitForRecordingAsync(laml, callSid, TimeSpan.FromSeconds(90));
            if (recording is null)
            {
                Console.Error.WriteLine($"Call {callSid} finished but no recording appeared.");
                return;
            }
            sid = recording.Sid;
        }

        if (sid.Length == 0)
            return;
        if (!downloaded.TryAdd(sid, 0))
            return;

        var saved = await laml.DownloadRecordingAsync(settings, sid);
        if (saved is null)
            return;
        Console.WriteLine($"Saved {saved}");
    }
    catch (Exception ex)
    {
        Console.Error.WriteLine($"Recording download skipped: {ex.Message}");
    }
}

static string BuildInboundTwiml(SignalWireSettings settings, string publicBase, string? playUrl)
{
    var hangup = XmlEscape(publicBase + "/hangup");
    var recording = XmlEscape(publicBase + "/recording");
    var max = settings.InboundMaxLengthSeconds;
    var timeout = settings.RecordTimeoutSeconds;
    var body = new StringBuilder();
    body.Append("<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response>");
    if (!string.IsNullOrEmpty(playUrl))
        body.Append($"<Play loop=\"1\">{XmlEscape(playUrl)}</Play>");
    else
        body.Append("<Say>OpenLine SignalWire inbound test. Recording.</Say>");
    body.Append(
        $"<Record maxLength=\"{max}\" timeout=\"{timeout}\" playBeep=\"true\" trim=\"do-not-trim\" " +
        $"action=\"{hangup}\" method=\"POST\" " +
        $"recordingStatusCallback=\"{recording}\" recordingStatusCallbackMethod=\"POST\"/>");
    body.Append("</Response>");
    return body.ToString();
}

static async Task WriteTwimlAsync(HttpListenerResponse res, string xml)
{
    var bytes = Encoding.UTF8.GetBytes(xml);
    res.StatusCode = 200;
    res.ContentType = "text/xml; charset=utf-8";
    res.ContentLength64 = bytes.Length;
    await res.OutputStream.WriteAsync(bytes);
}

static async Task<Dictionary<string, string>> ReadFormAsync(HttpListenerRequest req)
{
    var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
    var query = req.QueryString;
    if (query is not null)
    {
        foreach (var key in query.AllKeys)
        {
            if (key is null)
                continue;
            map[key] = query[key] ?? "";
        }
    }

    if (!req.HasEntityBody)
        return map;

    using var reader = new StreamReader(req.InputStream, req.ContentEncoding);
    var body = await reader.ReadToEndAsync();
    foreach (var pair in body.Split('&', StringSplitOptions.RemoveEmptyEntries))
    {
        var parts = pair.Split('=', 2);
        var key = Uri.UnescapeDataString(parts[0].Replace('+', ' '));
        var value = parts.Length > 1 ? Uri.UnescapeDataString(parts[1].Replace('+', ' ')) : "";
        map[key] = value;
    }

    return map;
}

static string FormValue(Dictionary<string, string> form, string key) =>
    form.TryGetValue(key, out var value) ? value : "";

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
    if (settings.InboundMaxLengthSeconds <= 0)
        settings.InboundMaxLengthSeconds = 360;
    if (settings.InboundMaxLengthSeconds > 3600)
        settings.InboundMaxLengthSeconds = 3600;
    if (settings.RecordTimeoutSeconds <= 0)
        settings.RecordTimeoutSeconds = 360;
    if (settings.RecordTimeoutSeconds > 3600)
        settings.RecordTimeoutSeconds = 3600;
    settings.ResolvedSpace = SignalWireSettings.ParseSpace(settings.SpaceUrl, settings.Space);
    return settings;
}

static string HangupTwiml() =>
    "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response><Hangup/></Response>";

static string BuildPlayTwiml(string playUrl, int loop)
{
    var url = XmlEscape(playUrl);
    var play = $"<Play loop=\"{loop}\">{url}</Play>";
    // No Dial, no action URL, no status callback — those can re-originate after hangup.
    return $"<?xml version=\"1.0\" encoding=\"UTF-8\"?><Response>{play}</Response>";
}

static string XmlEscape(string value) =>
    value.Replace("&", "&amp;", StringComparison.Ordinal)
        .Replace("<", "&lt;", StringComparison.Ordinal)
        .Replace(">", "&gt;", StringComparison.Ordinal)
        .Replace("\"", "&quot;", StringComparison.Ordinal);

static async Task<LamlCall> WaitUntilCallFinishedAsync(
    LamlClient laml,
    string callSid,
    TimeSpan limit,
    CancellationToken ct)
{
    var deadline = DateTime.UtcNow + limit;
    LamlCall call;
    do
    {
        await Task.Delay(2000, ct);
        call = await laml.FetchCallAsync(callSid);
        Console.WriteLine($"  {call.Status}");
        if (!IsInFlight(call.Status))
            return call;
    } while (DateTime.UtcNow < deadline);

    Console.WriteLine($"Call {callSid} still {call.Status} after {limit.TotalMinutes:0} minutes — hanging up.");
    await laml.HangupCallAsync(callSid);
    return await laml.FetchCallAsync(callSid);
}

static async Task HangupExtraLegsAsync(LamlClient laml, string from, string to, string keepSid)
{
    var live = await laml.ListLiveCallsAsync(from, to);
    foreach (var extra in live)
    {
        if (string.Equals(extra.Sid, keepSid, StringComparison.OrdinalIgnoreCase))
            continue;
        Console.WriteLine($"Hanging up extra live leg {extra.Sid} status={extra.Status} (not placing another call).");
        await laml.HangupCallAsync(extra.Sid);
    }
}

static async Task HangupLiveLegsAsync(LamlClient laml, string from, string to, string? keepSid)
{
    var live = await laml.ListLiveCallsAsync(from, to);
    foreach (var leg in live)
    {
        if (keepSid is not null && string.Equals(leg.Sid, keepSid, StringComparison.OrdinalIgnoreCase))
            continue;
        Console.WriteLine($"Hanging up SignalWire leg {leg.Sid} status={leg.Status}");
        await laml.HangupCallAsync(leg.Sid);
    }
}

static bool IsInFlight(string? status) =>
    status is "queued" or "ringing" or "in-progress" or "initiated";

static async Task<LamlRecording?> WaitForRecordingAsync(
    LamlClient laml, string callSid, TimeSpan limit, CancellationToken ct = default)
{
    var deadline = DateTime.UtcNow + limit;
    while (DateTime.UtcNow < deadline)
    {
        ct.ThrowIfCancellationRequested();
        var recordings = await laml.ListRecordingsAsync(callSid);
        var ready = recordings.FirstOrDefault(r =>
            r.Status.Equals("completed", StringComparison.OrdinalIgnoreCase)
            || r.Status.Equals("finished", StringComparison.OrdinalIgnoreCase));
        if (ready is not null)
            return ready;
        Console.WriteLine("  waiting for recording...");
        await Task.Delay(2000, ct);
    }

    return null;
}

static class HouseholdDids
{
    public static readonly string[] DigitsOnly = ["14314444467", "14314444627"];

    public static bool IsProtected(string phone)
    {
        var digits = SignalWireSettings.Digits(phone);
        if (digits.Length == 0)
            return false;
        foreach (var did in DigitsOnly)
        {
            if (digits == did || digits == did[1..])
                return true;
        }

        return false;
    }

    public static bool SameNumber(string a, string b) =>
        SignalWireSettings.Digits(a) == SignalWireSettings.Digits(b);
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
    public int InboundMaxLengthSeconds { get; set; } = 360;
    public int RecordTimeoutSeconds { get; set; } = 360;
    public string ResolvedSpace { get; set; } = "";

    public string RestUrl() =>
        $"https://{ResolvedSpace}.signalwire.com/api/laml/2010-04-01/Accounts/{ProjectId}";

    public List<string> Validate(bool inbound)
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
        if (RecordingFormat is not ("mp3" or "wav"))
            errors.Add("SignalWire:RecordingFormat must be mp3 or wav.");
        if (PlayPath.Length > 0 && !File.Exists(PlayPath))
            errors.Add($"SignalWire:PlayPath not found: {PlayPath}");

        if (inbound)
        {
            if (HouseholdDids.IsProtected(From))
                errors.Add("SignalWire:From is a Twilio household DID (+14314444467 / +14314444627). From must be your SignalWire number; those Twilio DIDs must never be reassigned.");
            if (PublicBaseUrl.Length == 0 && !Cloudflared.Available())
                errors.Add("Inbound listen needs a public webhook. Set SignalWire:PublicBaseUrl to a tunnel you started, or put cloudflared on PATH.");
        }
        else
        {
            if (To.Length == 0)
                errors.Add("Missing SignalWire:To (the OpenLine Twilio DID to ring, e.g. +14314444467).");
            if (From.Length > 0 && To.Length > 0 && Digits(From) == Digits(To))
                errors.Add("From and To are the same number. From must be the SignalWire DID; To must be a Twilio household DID.");
            if (PlayPath.Length == 0 && PlayUrl.Length == 0)
                errors.Add("Set SignalWire:PlayUrl (https/http MP3) or SignalWire:PlayPath (local file).");
            if (PlayPath.Length > 0 && PlayUrl.Length == 0 && PublicBaseUrl.Length == 0
                && !Cloudflared.Available())
            {
                errors.Add("Local PlayPath needs a public URL. Set SignalWire:PlayUrl, or SignalWire:PublicBaseUrl to a tunnel you started, or put cloudflared on PATH.");
            }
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

sealed class IncomingNumber
{
    public required string Sid { get; init; }
    public string PhoneNumber { get; init; } = "";
    public string VoiceUrl { get; init; } = "";
    public string VoiceMethod { get; init; } = "POST";
    public string VoiceFallbackUrl { get; init; } = "";
    public string VoiceFallbackMethod { get; init; } = "POST";
    public string VoiceApplicationSid { get; init; } = "";
    public string CallHandler { get; init; } = "";

    public bool CanRestoreViaLaml()
    {
        var handler = CallHandler.Trim().ToLowerInvariant();
        return handler.Length == 0
            || handler is "laml_webhooks" or "laml_application";
    }

    public static IncomingNumber FromJson(JsonElement json) =>
        new()
        {
            Sid = LamlClient.StringProp(json, "sid"),
            PhoneNumber = LamlClient.StringProp(json, "phone_number"),
            VoiceUrl = LamlClient.StringProp(json, "voice_url"),
            VoiceMethod = LamlClient.StringProp(json, "voice_method"),
            VoiceFallbackUrl = LamlClient.StringProp(json, "voice_fallback_url"),
            VoiceFallbackMethod = LamlClient.StringProp(json, "voice_fallback_method"),
            VoiceApplicationSid = LamlClient.StringProp(json, "voice_application_sid"),
            CallHandler = LamlClient.StringProp(json, "call_handler"),
        };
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

    public async Task<bool> UpdateCallAsync(string callSid, Dictionary<string, string> fields)
    {
        using var content = new FormUrlEncodedContent(fields);
        using var response = await _http.PostAsync(
            $"{_restUrl}/Calls/{Uri.EscapeDataString(callSid)}.json", content);
        if (response.IsSuccessStatusCode)
            return true;
        var json = await ReadJsonAsync(response);
        Console.Error.WriteLine(FormatError($"Calls.update {callSid}", response.StatusCode, json));
        return false;
    }

    public async Task HangupCallAsync(string callSid)
    {
        if (callSid.Length == 0)
            return;
        try
        {
            var current = await FetchCallAsync(callSid);
            if (current.Status is not ("queued" or "initiated" or "ringing" or "in-progress"))
                return;
        }
        catch
        {
            // Still POST completed; fetch can 404 after the provider already ended it.
        }

        if (await UpdateCallAsync(callSid, new Dictionary<string, string> { ["Status"] = "completed" }))
            return;
        await UpdateCallAsync(callSid, new Dictionary<string, string> { ["Status"] = "canceled" });
    }

    public async Task<IReadOnlyList<LamlCall>> ListLiveCallsAsync(string from, string to)
    {
        var live = new Dictionary<string, LamlCall>(StringComparer.OrdinalIgnoreCase);
        foreach (var status in new[] { "queued", "initiated", "ringing", "in-progress" })
        {
            var qs =
                $"From={Uri.EscapeDataString(from)}&To={Uri.EscapeDataString(to)}&Status={status}&PageSize=20";
            using var response = await _http.GetAsync($"{_restUrl}/Calls.json?{qs}");
            var json = await ReadJsonAsync(response);
            if (!response.IsSuccessStatusCode)
            {
                Console.Error.WriteLine(FormatError("Calls.list", response.StatusCode, json));
                continue;
            }

            if (json.ValueKind != JsonValueKind.Object
                || !json.TryGetProperty("calls", out var list)
                || list.ValueKind != JsonValueKind.Array)
            {
                continue;
            }

            foreach (var item in list.EnumerateArray())
            {
                var sid = StringProp(item, "sid");
                if (sid.Length == 0)
                    continue;
                live[sid] = new LamlCall
                {
                    Sid = sid,
                    Status = StringProp(item, "status"),
                    Duration = StringProp(item, "duration"),
                };
            }
        }

        return live.Values.ToList();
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

    public async Task<IncomingNumber?> FindIncomingNumberAsync(string phone)
    {
        foreach (var candidate in PhoneLookupCandidates(phone))
        {
            var encoded = Uri.EscapeDataString(candidate);
            using var response = await _http.GetAsync(
                $"{_restUrl}/IncomingPhoneNumbers.json?PhoneNumber={encoded}");
            var json = await ReadJsonAsync(response);
            if (!response.IsSuccessStatusCode)
                throw new InvalidOperationException(FormatError("IncomingPhoneNumbers.list", response.StatusCode, json));
            var match = MatchIncoming(json, phone);
            if (match is not null)
                return match;
        }

        string? url = $"{_restUrl}/IncomingPhoneNumbers.json?PageSize=50";
        for (var page = 0; page < 5 && url is not null; page++)
        {
            using var response = await _http.GetAsync(url);
            var json = await ReadJsonAsync(response);
            if (!response.IsSuccessStatusCode)
                throw new InvalidOperationException(FormatError("IncomingPhoneNumbers.list", response.StatusCode, json));
            var match = MatchIncoming(json, phone);
            if (match is not null)
                return match;
            url = NextPageUrl(_restUrl, json);
        }

        return null;
    }

    public async Task RestoreIncomingNumberAsync(IncomingNumber original)
    {
        var fields = new Dictionary<string, string>();
        if (original.VoiceApplicationSid.Length > 0)
        {
            fields["VoiceApplicationSid"] = original.VoiceApplicationSid;
        }
        else
        {
            fields["VoiceUrl"] = original.VoiceUrl;
            fields["VoiceMethod"] = original.VoiceMethod.Length > 0 ? original.VoiceMethod : "POST";
            fields["VoiceFallbackUrl"] = original.VoiceFallbackUrl;
            fields["VoiceFallbackMethod"] = original.VoiceFallbackMethod.Length > 0
                ? original.VoiceFallbackMethod
                : "POST";
            fields["VoiceApplicationSid"] = "";
        }

        await UpdateIncomingNumberAsync(original.Sid, fields);
    }

    public async Task<IncomingNumber> UpdateIncomingNumberAsync(string sid, Dictionary<string, string> fields)
    {
        using var content = new FormUrlEncodedContent(fields);
        using var response = await _http.PostAsync(
            $"{_restUrl}/IncomingPhoneNumbers/{Uri.EscapeDataString(sid)}.json", content);
        var json = await ReadJsonAsync(response);
        if (!response.IsSuccessStatusCode)
            throw new InvalidOperationException(FormatError("IncomingPhoneNumbers.update", response.StatusCode, json));
        var updated = IncomingNumber.FromJson(json);
        if (updated.Sid.Length == 0)
            throw new InvalidOperationException("IncomingPhoneNumbers.update succeeded but returned no sid.");
        return updated;
    }

    static IncomingNumber? MatchIncoming(JsonElement json, string phone)
    {
        if (json.ValueKind != JsonValueKind.Object
            || !json.TryGetProperty("incoming_phone_numbers", out var list)
            || list.ValueKind != JsonValueKind.Array)
        {
            return null;
        }

        foreach (var item in list.EnumerateArray())
        {
            var number = IncomingNumber.FromJson(item);
            if (number.Sid.Length > 0 && HouseholdDids.SameNumber(number.PhoneNumber, phone))
                return number;
        }

        return null;
    }

    static IEnumerable<string> PhoneLookupCandidates(string phone)
    {
        yield return phone;
        if (!phone.StartsWith('+') && SignalWireSettings.Digits(phone).Length > 0)
            yield return "+" + SignalWireSettings.Digits(phone);
    }

    static string? NextPageUrl(string restUrl, JsonElement json)
    {
        var next = StringProp(json, "next_page_uri");
        if (next.Length == 0)
            return null;
        if (next.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
            || next.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
        {
            return next;
        }

        var origin = new Uri(restUrl).GetLeftPart(UriPartial.Authority);
        return next.StartsWith('/') ? origin + next : origin + "/" + next;
    }

    public async Task<string?> DownloadRecordingAsync(
        SignalWireSettings settings, string recordingSid, CancellationToken ct = default)
    {
        var preferred = settings.RecordingFormat == "wav" ? "wav" : "mp3";
        var other = preferred == "wav" ? "mp3" : "wav";
        var destDir = Path.GetFullPath(settings.OutputDirectory);
        Directory.CreateDirectory(destDir);

        var deadline = DateTime.UtcNow + TimeSpan.FromSeconds(90);
        string? lastError = null;
        var attempt = 0;
        while (DateTime.UtcNow < deadline)
        {
            ct.ThrowIfCancellationRequested();
            attempt++;
            foreach (var ext in new[] { preferred, other })
            {
                // Auth against the Space LaML URL (not api.twilio.com). .mp3/.wav
                // required; SW returns 404 empty body until the file exists.
                var url = $"{_restUrl}/Recordings/{Uri.EscapeDataString(recordingSid)}.{ext}";
                var (bytes, error) = await TryGetMediaAsync(url);
                if (bytes is { Length: > 0 })
                {
                    var dest = Path.Combine(destDir, $"{recordingSid}.{ext}");
                    await File.WriteAllBytesAsync(dest, bytes);
                    return dest;
                }

                lastError = error ?? $"no {ext} body";
            }

            Console.WriteLine($"  recording media not ready ({lastError}); retrying mp3 and wav...");
            await Task.Delay(2000, ct);
        }

        Console.Error.WriteLine(
            $"Skipping recording {recordingSid}: no .mp3 or .wav after {attempt} attempt(s). " +
            $"Last: {lastError ?? "HTTP 404 empty body"}. " +
            "SignalWire often 404s until transcode finishes; grab it from Dashboard → LaML → Recordings if needed.");
        return null;
    }

    async Task<(byte[]? bytes, string? error)> TryGetMediaAsync(string url, int hops = 0)
    {
        if (hops > 4)
            return (null, "too many redirects");

        using var request = new HttpRequestMessage(HttpMethod.Get, url);
        request.Headers.Accept.Clear();
        request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("*/*"));
        using var response = await _http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead);
        var code = (int)response.StatusCode;
        if (code is 301 or 302 or 303 or 307 or 308)
        {
            var location = response.Headers.Location;
            if (location is null)
                return (null, "redirect had no Location");
            if (!location.IsAbsoluteUri)
                location = new Uri(new Uri(url), location);
            if (!string.Equals(location.Scheme, "https", StringComparison.OrdinalIgnoreCase))
                return (null, "redirect was not HTTPS");

            // Keep Basic auth on *.signalwire.com (Space URL / files.signalwire.com).
            // Do not forward auth to S3; it rejects the header.
            if (location.Host.EndsWith(".signalwire.com", StringComparison.OrdinalIgnoreCase))
                return await TryGetMediaAsync(location.ToString(), hops + 1);

            try
            {
                var anon = await _anon.GetByteArrayAsync(location);
                return anon.Length > 0 ? (anon, null) : (null, "redirect body empty");
            }
            catch (HttpRequestException ex)
            {
                return (null, $"redirect HTTP {(int?)ex.StatusCode ?? 0}: {ex.Message}");
            }
        }

        if (code == 404)
            return (null, "HTTP 404 empty body");

        if (!response.IsSuccessStatusCode)
        {
            var json = await ReadJsonAsync(response);
            return (null, FormatError("Recordings.download", response.StatusCode, json));
        }

        var body = await response.Content.ReadAsByteArrayAsync();
        return body.Length > 0 ? (body, null) : (null, "empty body");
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

    internal static string StringProp(JsonElement json, string name)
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

    public static async Task<MediaHost?> StartIfNeededAsync(SignalWireSettings settings)
    {
        if (settings.PlayPath.Length == 0)
            return null;

        var filePath = Path.GetFullPath(settings.PlayPath);
        var ext = Path.GetExtension(filePath);
        if (string.IsNullOrEmpty(ext))
            ext = ".mp3";
        var contentType = ext.Equals(".wav", StringComparison.OrdinalIgnoreCase) ? "audio/wav" : "audio/mpeg";

        var port = Cloudflared.GetFreePort();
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
                (tunnel, publicBase) = await Cloudflared.StartAsync(port);
                Console.WriteLine($"Tunnel {publicBase}");
            }
        }
        catch
        {
            hostCts.Cancel();
            try { listener.Stop(); } catch { /* ignore */ }
            listener.Close();
            if (tunnel is not null)
                Cloudflared.TryKill(tunnel);
            hostCts.Dispose();
            throw;
        }

        return new MediaHost(listener, tunnel, serve, hostCts, publicBase + mediaPath);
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

    public async ValueTask DisposeAsync()
    {
        _cts.Cancel();
        try { _listener.Stop(); } catch { /* ignore */ }
        _listener.Close();
        if (_tunnel is not null)
            Cloudflared.TryKill(_tunnel);
        try { await _serve.WaitAsync(TimeSpan.FromSeconds(2)); } catch { /* ignore */ }
        _cts.Dispose();
        _tunnel?.Dispose();
    }
}

static class Cloudflared
{
    private static readonly Regex TryCloudflareUrl = new(
        @"https://[a-z0-9-]+\.trycloudflare\.com",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    public static bool Available() => Find() is not null;

    public static int GetFreePort()
    {
        var tcp = new System.Net.Sockets.TcpListener(IPAddress.Loopback, 0);
        tcp.Start();
        var port = ((IPEndPoint)tcp.LocalEndpoint).Port;
        tcp.Stop();
        return port;
    }

    public static async Task<(Process process, string url)> StartAsync(int port)
    {
        var exe = Find()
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
            throw new TimeoutException("cloudflared started but no trycloudflare.com URL appeared. Set SignalWire:PublicBaseUrl.");
        }
    }

    public static void TryKill(Process process)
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

    static string? Find()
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

    static string? FindOnPath(string fileName)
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
}

sealed class LocalHttpServer : IAsyncDisposable
{
    public delegate Task Handler(
        HttpListenerRequest request,
        HttpListenerResponse response,
        string publicBase,
        CancellationToken ct);

    private readonly HttpListener _listener;
    private readonly Process? _tunnel;
    private readonly Task _serve;
    private readonly CancellationTokenSource _cts;

    public string PublicBase { get; }
    public string LocalPrefix { get; }

    private LocalHttpServer(
        HttpListener listener,
        Process? tunnel,
        Task serve,
        CancellationTokenSource cts,
        string publicBase,
        string localPrefix)
    {
        _listener = listener;
        _tunnel = tunnel;
        _serve = serve;
        _cts = cts;
        PublicBase = publicBase;
        LocalPrefix = localPrefix;
    }

    public static async Task<LocalHttpServer> StartAsync(string publicBaseUrl, Handler handler)
    {
        var port = Cloudflared.GetFreePort();
        var prefix = $"http://127.0.0.1:{port}/";
        var listener = new HttpListener();
        listener.Prefixes.Add(prefix);
        listener.Start();

        string publicBase;
        Process? tunnel = null;
        var hostCts = new CancellationTokenSource();
        Task? serve = null;
        try
        {
            if (publicBaseUrl.Length > 0)
            {
                publicBase = publicBaseUrl.TrimEnd('/');
                Console.WriteLine($"Webhook listening at {prefix} (PublicBaseUrl={publicBase})");
            }
            else
            {
                Console.WriteLine($"Webhook listening at {prefix}; starting cloudflared quick tunnel (no Cloudflare config).");
                (tunnel, publicBase) = await Cloudflared.StartAsync(port);
                Console.WriteLine($"Tunnel {publicBase}");
            }

            serve = ServeAsync(listener, handler, publicBase, hostCts.Token);
        }
        catch
        {
            hostCts.Cancel();
            try { listener.Stop(); } catch { /* ignore */ }
            listener.Close();
            if (tunnel is not null)
                Cloudflared.TryKill(tunnel);
            hostCts.Dispose();
            throw;
        }

        return new LocalHttpServer(listener, tunnel, serve, hostCts, publicBase, prefix);
    }

    private static async Task ServeAsync(
        HttpListener listener, Handler handler, string publicBase, CancellationToken ct)
    {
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
                await handler(ctx.Request, ctx.Response, publicBase, ct);
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine($"Webhook error: {ex.Message}");
                try { ctx.Response.StatusCode = 500; } catch { /* ignore */ }
            }
            finally
            {
                try { ctx.Response.Close(); } catch { /* ignore */ }
            }
        }
    }

    public async ValueTask DisposeAsync()
    {
        _cts.Cancel();
        try { _listener.Stop(); } catch { /* ignore */ }
        _listener.Close();
        if (_tunnel is not null)
            Cloudflared.TryKill(_tunnel);
        try { await _serve.WaitAsync(TimeSpan.FromSeconds(2)); } catch { /* ignore */ }
        _cts.Dispose();
        _tunnel?.Dispose();
    }
}
