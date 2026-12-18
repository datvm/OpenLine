using System.Text;
using OpenLine.WebClient.Models;

namespace OpenLine.WebClient;

public static class Display
{
    public static string Line(NumberDto? number)
    {
        if (number is null || string.IsNullOrWhiteSpace(number.E164))
            return "Household line";
        if (!string.IsNullOrWhiteSpace(number.Label))
            return $"{number.Label} ({Phone(number.E164)})";
        return Phone(number.E164);
    }

    public static string Phone(string? e164)
    {
        if (string.IsNullOrWhiteSpace(e164))
            return "Unknown";

        var trimmed = e164.Trim();
        if (trimmed.StartsWith("client:", StringComparison.OrdinalIgnoreCase))
        {
            var identity = trimmed["client:".Length..].Trim();
            return string.IsNullOrEmpty(identity) ? "OpenLine" : identity;
        }

        var digits = PhoneKey(e164);
        if (digits.Length == 11 && digits[0] == '1')
            return $"({digits[1..4]}) {digits[4..7]}-{digits[7..11]}";
        if (digits.Length == 10)
            return $"({digits[0..3]}) {digits[3..6]}-{digits[6..10]}";

        return e164;
    }

    public static string PhoneKey(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return "";

        var digits = new string(value.Where(char.IsDigit).ToArray());
        if (digits.Length == 10)
            return "1" + digits;
        return digits;
    }

    public static bool SamePhone(string? a, string? b)
    {
        var left = PhoneKey(a);
        var right = PhoneKey(b);
        return left.Length > 0 && left == right;
    }

    public static string Initials(string? name, string? email = null)
    {
        var source = string.IsNullOrWhiteSpace(name) ? email : name;
        if (string.IsNullOrWhiteSpace(source))
            return "";

        var parts = source.Split([' ', '.', '@'], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        if (parts.Length == 0)
            return "";
        if (parts.Length == 1)
            return parts[0].Length == 1 ? parts[0].ToUpperInvariant() : parts[0][..2].ToUpperInvariant();

        return $"{char.ToUpperInvariant(parts[0][0])}{char.ToUpperInvariant(parts[1][0])}";
    }

    public static string When(DateTimeOffset? value)
    {
        if (value is null)
            return "";

        var local = value.Value.ToLocalTime();
        var today = DateTimeOffset.Now.Date;
        if (local.Date == today)
            return local.ToString("h:mm tt");
        if (local.Date == today.AddDays(-1))
            return "Yesterday";

        if (local.Date > today.AddDays(-7))
            return local.ToString("ddd");

        return local.ToString("MMM d");
    }

    public static string TimeOfDay(DateTimeOffset? value)
    {
        if (value is null)
            return "";
        return value.Value.ToLocalTime().ToString("h:mm tt");
    }

    public static string DayLabel(DateTimeOffset? value)
    {
        if (value is null)
            return "";

        var local = value.Value.ToLocalTime().Date;
        var today = DateTimeOffset.Now.Date;
        if (local == today)
            return "Today, " + local.ToString("MMM d");
        if (local == today.AddDays(-1))
            return "Yesterday";
        return local.ToString("dddd, MMM d");
    }

    public static DateTime LocalDate(DateTimeOffset? value) =>
        (value ?? DateTimeOffset.Now).ToLocalTime().Date;

    public static string Duration(int? seconds)
    {
        if (seconds is null or < 0)
            return "";

        var s = seconds.Value;
        return s >= 3600
            ? $"{s / 3600}:{(s % 3600) / 60:D2}:{s % 60:D2}"
            : $"{s / 60}:{s % 60:D2}";
    }

    public static string Elapsed(DateTimeOffset start)
    {
        var elapsed = DateTimeOffset.Now - start;
        if (elapsed < TimeSpan.Zero)
            elapsed = TimeSpan.Zero;
        return elapsed.TotalHours >= 1
            ? elapsed.ToString(@"h\:mm\:ss")
            : elapsed.ToString(@"m\:ss");
    }

    public static string CallPeer(CallDto call) => Phone(CallPeerE164(call));

    public static string? CallPeerE164(CallDto call) =>
        DirectionIsInbound(call.Direction) ? call.FromE164 : call.ToE164;

    public static string? CallLineE164(CallDto call) =>
        DirectionIsInbound(call.Direction) ? call.ToE164 : call.FromE164;

    public static bool IsMissed(CallDto call)
    {
        if (!DirectionIsInbound(call.Direction))
            return false;

        var status = call.Status ?? "";
        return status.Equals("no-answer", StringComparison.OrdinalIgnoreCase)
            || status.Equals("canceled", StringComparison.OrdinalIgnoreCase)
            || status.Equals("cancelled", StringComparison.OrdinalIgnoreCase);
    }

    public static string CallSummary(CallDto call)
    {
        if (IsMissed(call))
            return "Missed call";
        if (string.Equals(call.Status, "voicemail", StringComparison.OrdinalIgnoreCase))
            return "Voicemail";
        if (string.Equals(call.Status, "bot", StringComparison.OrdinalIgnoreCase))
            return string.IsNullOrEmpty(Duration(call.DurationSec))
                ? "Assistant"
                : $"Assistant · {Duration(call.DurationSec)}";
        if (string.Equals(call.Status, "ringing", StringComparison.OrdinalIgnoreCase)
            || string.Equals(call.Status, "queued", StringComparison.OrdinalIgnoreCase))
        {
            return DirectionIsInbound(call.Direction) ? "Incoming call" : "Calling";
        }

        var label = DirectionIsInbound(call.Direction) ? "Incoming call" : "Outgoing call";
        var duration = Duration(call.DurationSec);
        return string.IsNullOrEmpty(duration) ? label : $"{label} · {duration}";
    }

    public static string? DeliveryLabel(string? status) => (status ?? "").ToLowerInvariant() switch
    {
        "queued" or "sending" => "Sending",
        "sent" => "Sent",
        "delivered" => "Delivered",
        "undelivered" or "failed" => "Not sent",
        _ => null
    };

    public static bool DeliveryFailed(string? status)
    {
        var value = (status ?? "").ToLowerInvariant();
        return value is "undelivered" or "failed";
    }

    public static bool DirectionIsInbound(string? direction) =>
        string.Equals(direction, "inbound", StringComparison.OrdinalIgnoreCase)
        || string.Equals(direction, "incoming", StringComparison.OrdinalIgnoreCase);

    public static string DirectionLabel(string? direction) =>
        DirectionIsInbound(direction) ? "Incoming" : "Outgoing";

    public static bool TryNormalizeE164(string? input, out string e164)
    {
        e164 = "";
        if (string.IsNullOrWhiteSpace(input))
            return false;

        var trimmed = input.Trim();
        var digits = new StringBuilder();
        foreach (var c in trimmed)
        {
            if (char.IsDigit(c))
                digits.Append(c);
        }

        var d = digits.ToString();
        if (trimmed.StartsWith('+'))
        {
            if (d.Length < 8)
                return false;
            e164 = "+" + d;
            return true;
        }

        if (d.Length == 10)
        {
            e164 = "+1" + d;
            return true;
        }

        if (d.Length == 11 && d[0] == '1')
        {
            e164 = "+" + d;
            return true;
        }

        return false;
    }

    public static string StatusLabel(string? status)
    {
        if (string.IsNullOrWhiteSpace(status))
            return "";
        if (string.Equals(status, "bot", StringComparison.OrdinalIgnoreCase))
            return "Assistant";
        return status.Replace('-', ' ');
    }
}
