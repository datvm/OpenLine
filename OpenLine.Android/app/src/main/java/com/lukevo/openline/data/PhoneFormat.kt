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
}
