package com.lukevo.openline.data

data class ContactNumber(val name: String?, val number: String?, val normalized: String?)

/**
 * Device contact names looked up by phone number. This only labels a number: threads and calls stay
 * keyed by the number itself, so one contact with two numbers is still two conversations.
 */
class ContactNames private constructor(private val byPhone: Map<String, String>) {
    fun nameFor(number: String?): String? {
        if (number.isNullOrBlank() || number.trim().startsWith("client:", ignoreCase = true)) return null
        return byPhone[PhoneFormat.phoneKey(number)]
    }

    companion object {
        val Empty = ContactNames(emptyMap())

        /** The first row wins when two contacts hold the same number. */
        fun of(rows: List<ContactNumber>): ContactNames {
            val byPhone = HashMap<String, String>()
            fun add(number: String?, name: String?) {
                val key = PhoneFormat.phoneKey(number)
                if (key.isNotEmpty() && !name.isNullOrBlank()) byPhone.getOrPut(key) { name.trim() }
            }
            // E.164 from the contacts provider outranks what was typed, across all contacts.
            rows.forEach { add(it.normalized, it.name) }
            rows.forEach { add(it.number, it.name) }
            return ContactNames(byPhone)
        }
    }
}
