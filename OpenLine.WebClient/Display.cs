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

        var digits = new string(e164.Where(char.IsDigit).ToArray());
        if (digits.Length == 11 && digits[0] == '1')
            return $"({digits[1..4]}) {digits[4..7]}-{digits[7..11]}";
        if (digits.Length == 10)
            return $"({digits[0..3]}) {digits[3..6]}-{digits[6..10]}";

        return e164;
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
            return "Yesterday " + local.ToString("h:mm tt");

        return local.ToString("MMM d, h:mm tt");
    }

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

    public static string CallPeer(CallDto call) =>
        DirectionIsInbound(call.Direction) ? Phone(call.FromE164) : Phone(call.ToE164);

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
