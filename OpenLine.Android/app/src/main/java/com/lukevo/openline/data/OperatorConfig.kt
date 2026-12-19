package com.lukevo.openline.data

import com.google.gson.JsonObject

/** GET/PUT /api/operator. Public fields arrive as strings, secrets only as `{field}Set` flags. */
class OperatorConfig(private val raw: JsonObject) {
    val telephonyProvider: String
        get() = string("telephonyProvider").trim().lowercase().ifBlank { "twilio" }

    val secretKeyConfigured: Boolean
        get() = raw.get("secretKeyConfigured")?.takeIf { it.isJsonPrimitive }?.asBoolean == true

    val unreadableSecrets: List<String>
        get() = raw.getAsJsonArray("unreadableSecrets")
            ?.mapNotNull { element -> element.takeIf { it.isJsonPrimitive }?.asString }
            .orEmpty()

    fun value(key: String): String = string(key)

    fun source(key: String): String =
        raw.getAsJsonObject("sources")?.get(key)?.takeIf { it.isJsonPrimitive }?.asString ?: "unset"

    fun fromEnv(key: String): Boolean = source(key) == "env"

    fun secretStored(key: String): Boolean =
        source(key) == "env" || source(key) == "db" || flag(key + "Set")

    fun flag(key: String): Boolean {
        val element = raw.get(key) ?: return false
        return element.isJsonPrimitive && element.asJsonPrimitive.isBoolean && element.asBoolean
    }

    private fun string(key: String): String {
        val element = raw.get(key) ?: return ""
        return if (element.isJsonPrimitive && element.asJsonPrimitive.isString) element.asString else ""
    }
}

data class OperatorField(
    val key: String,
    val label: String,
    val secret: Boolean = false,
    val placeholder: String? = null,
    val multiline: Boolean = false,
)

object OperatorFields {
    val twilioCredentials = listOf(
        OperatorField("twilioAccountSid", "Account SID", placeholder = "ACxxxxxxxx"),
        OperatorField("twilioAuthToken", "Auth token", secret = true),
        OperatorField("twilioApiKey", "API key SID", placeholder = "SKxxxxxxxx"),
        OperatorField("twilioApiSecret", "API secret", secret = true),
    )

    val twilioApplication = listOf(
        OperatorField("twilioTwimlAppSid", "TwiML App SID", placeholder = "APxxxxxxxx"),
        OperatorField("twilioPublicOrigin", "Public origin", placeholder = "https://openline.example.workers.dev"),
    )

    val signalWireCredentials = listOf(
        OperatorField("signalwireSpace", "Space", placeholder = "example"),
        OperatorField("signalwireProjectId", "Project ID"),
        OperatorField("signalwireApiToken", "API token", secret = true),
        OperatorField("signalwireSigningKey", "Signing key", secret = true),
    )

    val signalWireApplication = listOf(
        OperatorField("signalwireApplicationSid", "Application SID"),
        OperatorField("signalwirePublicOrigin", "Public origin", placeholder = "https://openline.example.workers.dev"),
    )

    val vapid = listOf(
        OperatorField("vapidPublicKey", "VAPID public key"),
        OperatorField("vapidPrivateKey", "VAPID private key", secret = true),
        OperatorField("vapidSubject", "VAPID subject", placeholder = "mailto:you@example.com"),
    )

    val twilioPushSid = OperatorField("twilioPushCredentialSid", "Push credential SID", placeholder = "CRxxxxxxxx")

    val androidJson = OperatorField("firebaseGoogleServicesJson", "Android google-services.json", multiline = true)

    val androidServiceAccount = OperatorField(
        "firebaseServiceAccountJson",
        "Firebase service-account JSON",
        secret = true,
        multiline = true,
        placeholder = "Paste the same service-account JSON uploaded to Twilio…",
    )

    val assistant = listOf(OperatorField("geminiApiKey", "API key", secret = true))

    val all: List<OperatorField> =
        twilioCredentials + twilioApplication + twilioPushSid + androidJson + androidServiceAccount +
            signalWireCredentials + signalWireApplication + vapid + assistant

    fun credentials(provider: String) = if (provider == "signalwire") signalWireCredentials else twilioCredentials

    fun application(provider: String) = if (provider == "signalwire") signalWireApplication else twilioApplication

    fun providerLabel(provider: String) = if (provider == "signalwire") "SignalWire" else "Twilio"

    /** Mirrors the web client's patch: env-owned fields are skipped, empty secrets mean "unchanged". */
    fun patch(
        fields: List<OperatorField>,
        drafts: Map<String, String>,
        config: OperatorConfig?,
        provider: String? = null,
    ): Map<String, Any> {
        val body = linkedMapOf<String, Any>()
        if (provider != null && config?.fromEnv("telephonyProvider") != true) body["telephonyProvider"] = provider
        for (field in fields) {
            if (config?.fromEnv(field.key) == true) continue
            val value = drafts[field.key].orEmpty().trim()
            if (field.secret && value.isEmpty()) continue
            body[field.key] = value
        }
        return body
    }
}
