package com.lukevo.openline.data

import android.content.Context
import com.google.gson.Gson
import com.google.gson.JsonObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.File
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

class OpenLineApi(
    context: Context,
    private val session: SessionStore,
) {
    private val cacheDir = context.applicationContext.cacheDir
    private val gson = Gson()
    private val jsonType = "application/json; charset=utf-8".toMediaType()
    private val client = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .addInterceptor { chain ->
            val builder = chain.request().newBuilder().header("Accept", "application/json")
            val token = session.appToken
            if (token.isNotBlank()) builder.header("Authorization", "Bearer $token")
            val id = session.accessClientId
            val secret = session.accessClientSecret
            if (id.isNotBlank()) builder.header("CF-Access-Client-Id", id)
            if (secret.isNotBlank()) builder.header("CF-Access-Client-Secret", secret)
            val identity = session.clientIdentity
            if (!identity.isNullOrBlank()) builder.header("X-OpenLine-Client", identity)
            chain.proceed(builder.build())
        }
        .build()

    var lastError: String? = null
        private set

    fun logout() {
        send("POST", "api/logout", null, Unit::class.java)
    }

    fun getMe(): Me? = get("api/me", Me::class.java)

    fun updateMe(body: MeUpdate): Me? = send("PUT", "api/me", body, Me::class.java)

    fun numbers(): NumbersResponse? = get("api/numbers", NumbersResponse::class.java)

    fun saveNumbers(body: SaveNumbersRequest): NumbersResponse? =
        send("PUT", "api/numbers", body, NumbersResponse::class.java)

    fun users(): List<HouseholdUser>? = get("api/users", HouseholdUsersResponse::class.java)?.users

    fun setUserRole(email: String, role: String): HouseholdUser? =
        send("PUT", "api/users", mapOf("email" to email, "role" to role), SetUserResult::class.java)?.user

    fun operator(): OperatorConfig? = get("api/operator", JsonObject::class.java)?.let(::OperatorConfig)

    fun saveOperator(body: Map<String, Any>): OperatorConfig? =
        send("PUT", "api/operator", body, JsonObject::class.java)?.let(::OperatorConfig)

    fun providerNumbers(): ProviderNumbersResponse? =
        get("api/operator/phone-numbers", ProviderNumbersResponse::class.java)

    fun markConversationRead(id: String): Conversation? =
        send("POST", "api/conversations/${enc(id)}/read", emptyMap<String, Any>(), Conversation::class.java)

    fun markVoicemailListened(id: String): Voicemail? =
        send("POST", "api/voicemails/${enc(id)}/listened", emptyMap<String, Any>(), Voicemail::class.java)

    fun deleteVoicemail(id: String): Boolean {
        send("DELETE", "api/voicemails/${enc(id)}", null, Unit::class.java)
        return lastError == null
    }

    fun transcript(sid: String): List<AgentTurn>? =
        get("api/calls/${enc(sid)}/transcript", AgentTranscript::class.java)?.turns

    fun registerClient(label: String): RegisteredClient? =
        send("POST", "api/clients", mapOf("label" to label), RegisteredClient::class.java)

    fun clients(): List<ClientDevice>? = get("api/clients", ClientList::class.java)?.clients

    fun revoke(id: String): Boolean = send("DELETE", "api/clients/${enc(id)}", null, Unit::class.java) != null || lastError == null

    fun voiceActive(id: String, active: Boolean) {
        send("PUT", "api/clients/${enc(id)}/voice-active", mapOf("active" to active), Unit::class.java)
    }

    fun saveFcmToken(id: String, token: String): Boolean {
        send("PUT", "api/clients/${enc(id)}/push", mapOf("fcmToken" to token), Unit::class.java)
        return lastError == null
    }

    fun sync(since: String): SyncPayload? =
        get("api/sync?since=${enc(since)}", SyncPayload::class.java)

    fun conversations(): List<Conversation>? =
        get("api/conversations", ConversationList::class.java)?.conversations

    fun calls(): List<HouseholdCall>? = get("api/calls", CallList::class.java)?.calls

    fun voicemails(): List<Voicemail>? = get("api/voicemails", VoicemailList::class.java)?.voicemails

    fun messages(conversationId: String): List<SmsMessage>? =
        get("api/conversations/${enc(conversationId)}/messages", MessageList::class.java)?.messages

    fun sendSms(to: String, body: String, from: String? = null): SmsMessage? {
        val payload = mutableMapOf("to" to to, "body" to body)
        if (!from.isNullOrBlank()) payload["from"] = from
        return send("POST", "api/sms", payload, SmsMessage::class.java)
    }

    fun answer(sid: String): CallActionResult = postCall("api/calls/${enc(sid)}/answer")

    fun hangup(sid: String): CallActionResult = postCall("api/calls/${enc(sid)}/hangup")

    fun voicemail(sid: String): CallActionResult = postCall("api/calls/${enc(sid)}/voicemail")

    fun bot(sid: String): CallActionResult = postCall("api/calls/${enc(sid)}/bot")

    fun voiceToken(): VoiceToken? {
        val identity = session.clientIdentity ?: return null
        return get("api/voice/token?identity=${enc(identity)}", VoiceToken::class.java)
    }

    fun downloadVoicemail(id: String): File? {
        val request = Request.Builder().url(url("api/voicemails/${enc(id)}/audio")).get().build()
        return try {
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful) {
                    lastError = "Could not load voicemail (${response.code})."
                    return null
                }
                val file = File(cacheDir, "vm-${id.filter { it.isLetterOrDigit() }}.mp3")
                response.body?.byteStream()?.use { input ->
                    file.outputStream().use { output -> input.copyTo(output) }
                } ?: return null
                lastError = null
                file
            }
        } catch (error: Exception) {
            lastError = "API unreachable"
            null
        }
    }

    private fun postCall(path: String): CallActionResult {
        val request = Request.Builder()
            .url(url(path))
            .post("{}".toRequestBody(jsonType))
            .build()
        return try {
            client.newCall(request).execute().use { response ->
                val text = response.body?.string().orEmpty()
                val result = parseCallAction(response.code, text, gson)
                lastError = when (result) {
                    is CallActionResult.Failed -> result.error
                    else -> null
                }
                result
            }
        } catch (error: Exception) {
            lastError = "API unreachable"
            CallActionResult.Failed("API unreachable")
        }
    }

    private fun <T> get(path: String, type: Class<T>): T? {
        val request = Request.Builder().url(url(path)).get().build()
        return execute(request, type)
    }

    private fun <T> send(method: String, path: String, body: Any?, type: Class<T>): T? {
        val builder = Request.Builder().url(url(path))
        val payload = if (body == null) ByteArray(0).toRequestBody(null) else gson.toJson(body).toRequestBody(jsonType)
        when (method) {
            "POST" -> builder.post(payload)
            "PUT" -> builder.put(payload)
            "DELETE" -> builder.delete()
            else -> builder.get()
        }
        return execute(builder.build(), type)
    }

    private fun <T> execute(request: Request, type: Class<T>): T? {
        return try {
            client.newCall(request).execute().use { response ->
                val text = response.body?.string().orEmpty()
                if (response.isSuccessful) {
                    lastError = null
                    if (response.code == 204 || type == Unit::class.java || text.isBlank()) {
                        @Suppress("UNCHECKED_CAST")
                        return Unit as T
                    }
                    return gson.fromJson(text, type)
                }
                lastError = if (response.code == 401) {
                    "Sign-in expired. Sign in with your passkey again."
                } else {
                    readError(text) ?: "Request failed (${response.code})."
                }
                null
            }
        } catch (error: Exception) {
            lastError = "API unreachable"
            null
        }
    }

    private fun readError(text: String): String? =
        runCatching { gson.fromJson(text, ErrorBody::class.java)?.error }.getOrNull()

    private fun url(path: String): String = session.apiBaseUrl.trimEnd('/') + "/" + path.trimStart('/')

    private fun enc(value: String): String = URLEncoder.encode(value, Charsets.UTF_8.name())
}

fun parseCallAction(code: Int, body: String, gson: Gson = Gson()): CallActionResult {
    if (code in 200..299) {
        val call = runCatching { gson.fromJson(body, CallEnvelope::class.java)?.call }.getOrNull()
        return CallActionResult.Ok(call)
    }
    if (code == 409) {
        val parsed = runCatching { gson.fromJson(body, ConflictBody::class.java) }.getOrNull()
        return CallActionResult.Conflict(
            error = parsed?.error ?: "Call was already handled.",
            status = parsed?.status,
            answeredByEmail = parsed?.answeredByEmail,
            answeredByIdentity = parsed?.answeredByIdentity,
        )
    }
    val error = runCatching { gson.fromJson(body, ErrorBody::class.java)?.error }.getOrNull()
    return CallActionResult.Failed(error ?: "Request failed ($code).")
}
