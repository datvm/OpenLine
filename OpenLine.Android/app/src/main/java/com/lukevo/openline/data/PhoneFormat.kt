package com.lukevo.openline.data

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter

object PhoneFormat {
    fun phone(e164: String?): String {
        if (e164.isNullOrBlank()) return "Unknown"
        val trimmed = e164.trim()
        if (trimmed.startsWith("client:", ignoreCase = true)) {
            return trimmed.substringAfter(':').ifBlank { "OpenLine" }
        }
        val digits = trimmed.filter { it.isDigit() }
        if (digits.length == 11 && digits[0] == '1') {
            return "(${digits.substring(1, 4)}) ${digits.substring(4, 7)}-${digits.substring(7)}"
        }
        if (digits.length == 10) {
            return "(${digits.substring(0, 3)}) ${digits.substring(3, 6)}-${digits.substring(6)}"
        }
        return e164
    }

    fun tryE164(input: String?): String? {
        if (input.isNullOrBlank()) return null
        val trimmed = input.trim()
        val digits = trimmed.filter { it.isDigit() }
        if (trimmed.startsWith("+")) {
            if (digits.length < 8) return null
            return "+$digits"
        }
        if (digits.length == 10) return "+1$digits"
        if (digits.length == 11 && digits[0] == '1') return "+$digits"
        return null
    }

    fun whenLabel(iso: String?): String {
        if (iso.isNullOrBlank()) return ""
        val instant = runCatching { Instant.parse(iso) }.getOrNull() ?: return ""
        val zone = ZoneId.systemDefault()
        val local = instant.atZone(zone)
        val today = LocalDate.now(zone)
        val time = DateTimeFormatter.ofPattern("h:mm a")
        return when (local.toLocalDate()) {
            today -> local.format(time)
            today.minusDays(1) -> "Yesterday ${local.format(time)}"
            else -> local.format(DateTimeFormatter.ofPattern("MMM d, h:mm a"))
        }
    }

    fun duration(seconds: Int?): String {
        if (seconds == null || seconds < 0) return ""
        val s = seconds
        return if (s >= 3600) {
            "%d:%02d:%02d".format(s / 3600, (s % 3600) / 60, s % 60)
        } else {
            "%d:%02d".format(s / 60, s % 60)
        }
    }

    fun elapsed(startedAtMillis: Long, now: Long = System.currentTimeMillis()): String {
        val elapsed = (now - startedAtMillis).coerceAtLeast(0)
        val total = elapsed / 1000
        val hours = total / 3600
        val minutes = (total % 3600) / 60
        val seconds = total % 60
        return if (hours > 0) {
            "%d:%02d:%02d".format(hours, minutes, seconds)
        } else {
            "%d:%02d".format(minutes, seconds)
        }
    }

    fun peer(call: HouseholdCall): String =
        if (isInbound(call.direction)) phone(call.fromE164) else phone(call.toE164)

    fun isFromIdentity(from: String?, identity: String?): Boolean {
        if (from.isNullOrBlank() || identity.isNullOrBlank()) return false
        return from.equals("client:$identity", ignoreCase = true) || from.equals(identity, ignoreCase = true)
    }

    fun isInbound(direction: String?): Boolean =
        direction.equals("inbound", ignoreCase = true) || direction.equals("incoming", ignoreCase = true)

    fun directionLabel(direction: String?): String =
        if (isInbound(direction)) "Incoming" else "Outgoing"

    fun statusLabel(status: String?): String =
        status?.replace('-', ' ')?.trim().orEmpty()

    fun phoneKey(value: String?): String {
        if (value.isNullOrBlank()) return ""
        val digits = value.filter { it.isDigit() }
        return if (digits.length == 10) "1$digits" else digits
    }

    fun samePhone(a: String?, b: String?): Boolean {
        val left = phoneKey(a)
        return left.isNotEmpty() && left == phoneKey(b)
    }

    fun callPeerE164(call: HouseholdCall): String? =
        if (isInbound(call.direction)) call.fromE164 else call.toE164

    fun callLineE164(call: HouseholdCall): String? =
        if (isInbound(call.direction)) call.toE164 else call.fromE164

    fun isMissed(call: HouseholdCall): Boolean {
        if (!isInbound(call.direction)) return false
        val status = call.status.orEmpty().lowercase()
        return status == "no-answer" || status == "canceled" || status == "cancelled"
    }

    fun callSummary(call: HouseholdCall): String {
        val status = call.status.orEmpty().lowercase()
        val length = duration(call.durationSec).takeIf { (call.durationSec ?: 0) > 0 }.orEmpty()
        return when {
            isMissed(call) -> "Missed call"
            status == "voicemail" -> "Voicemail"
            status == "bot" -> if (length.isEmpty()) "Assistant" else "Assistant · $length"
            status == "ringing" || status == "queued" -> if (isInbound(call.direction)) "Incoming call" else "Calling"
            else -> {
                val label = if (isInbound(call.direction)) "Incoming call" else "Outgoing call"
                if (length.isEmpty()) label else "$label · $length"
            }
        }
    }

    fun initials(name: String?, email: String? = null): String {
        val source = if (name.isNullOrBlank()) email else name
        if (source.isNullOrBlank()) return ""
        val parts = source.split(' ', '.', '@').map { it.trim() }.filter { it.isNotEmpty() }
        return when {
            parts.isEmpty() -> ""
            parts.size == 1 -> parts[0].take(2).uppercase()
            else -> "${parts[0][0].uppercaseChar()}${parts[1][0].uppercaseChar()}"
        }
    }

    fun instant(iso: String?): Instant? =
        if (iso.isNullOrBlank()) null else runCatching { Instant.parse(iso) }.getOrNull()

    /** Inbox row stamp: time today, then Yesterday, weekday within a week, else month and day. */
    fun shortWhen(iso: String?, zone: ZoneId = ZoneId.systemDefault()): String {
        val local = instant(iso)?.atZone(zone) ?: return ""
        val today = LocalDate.now(zone)
        val date = local.toLocalDate()
        return when {
            date == today -> local.format(DateTimeFormatter.ofPattern("h:mm a"))
            date == today.minusDays(1) -> "Yesterday"
            date.isAfter(today.minusDays(7)) -> local.format(DateTimeFormatter.ofPattern("EEE"))
            else -> local.format(DateTimeFormatter.ofPattern("MMM d"))
        }
    }

    fun timeOfDay(iso: String?, zone: ZoneId = ZoneId.systemDefault()): String =
        instant(iso)?.atZone(zone)?.format(DateTimeFormatter.ofPattern("h:mm a")).orEmpty()

    fun localDate(iso: String?, zone: ZoneId = ZoneId.systemDefault()): LocalDate? =
        instant(iso)?.atZone(zone)?.toLocalDate()

    fun dayLabel(date: LocalDate, zone: ZoneId = ZoneId.systemDefault()): String {
        val today = LocalDate.now(zone)
        return when (date) {
            today -> "Today, " + date.format(DateTimeFormatter.ofPattern("MMM d"))
            today.minusDays(1) -> "Yesterday"
            else -> date.format(DateTimeFormatter.ofPattern("EEEE, MMM d"))
        }
    }

    fun deliveryLabel(status: String?): String? = when (status.orEmpty().lowercase()) {
        "queued", "sending" -> "Sending"
        "sent" -> "Sent"
        "delivered" -> "Delivered"
        "undelivered", "failed" -> "Not sent"
        else -> null
    }

    fun deliveryFailed(status: String?): Boolean {
        val value = status.orEmpty().lowercase()
        return value == "undelivered" || value == "failed"
    }
}
