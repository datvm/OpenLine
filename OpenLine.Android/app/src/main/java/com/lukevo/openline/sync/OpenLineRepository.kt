package com.lukevo.openline.sync

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.MediaPlayer
import android.net.Uri
import android.os.Build
import android.telecom.DisconnectCause
import java.io.FileInputStream
import androidx.core.content.ContextCompat
import com.lukevo.openline.OpenLineApp
import com.lukevo.openline.data.AppLogin
import com.lukevo.openline.data.CallActionResult
import com.lukevo.openline.data.ClientDevice
import com.lukevo.openline.data.Conversation
import com.lukevo.openline.data.HouseholdCall
import com.lukevo.openline.data.AgentTurn
import com.lukevo.openline.data.HouseholdNumber
import com.lukevo.openline.data.HouseholdUser
import com.lukevo.openline.data.Me
import com.lukevo.openline.data.OperatorConfig
import com.lukevo.openline.data.ProviderNumber
import com.lukevo.openline.data.MeUpdate
import com.lukevo.openline.data.OpenLineApi
import com.lukevo.openline.data.SaveNumbersRequest
import com.lukevo.openline.data.PhoneFormat
import com.lukevo.openline.data.SessionStore
import com.lukevo.openline.data.SmsMessage
import com.lukevo.openline.data.SyncPayload
import com.lukevo.openline.data.Voicemail
import com.google.firebase.messaging.FirebaseMessaging
import com.lukevo.openline.telecom.TelecomBridge
import com.lukevo.openline.voice.VoiceController
import com.lukevo.openline.voice.VoiceUi
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.time.Instant
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.resume

class OpenLineRepository(private val app: Context) {
    val session = SessionStore(app)
    private val api = OpenLineApi(app, session)
    val voice = VoiceController(app, api)
    val alerts = AlertNotifier(app)
    val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    private val calls = linkedMapOf<String, HouseholdCall>()
    private val conversations = linkedMapOf<String, Conversation>()
    private val messages = linkedMapOf<String, SmsMessage>()
    private val voicemails = linkedMapOf<String, Voicemail>()
    private val syncGate = Mutex()
    private var player: MediaPlayer? = null
    private var playerStream: FileInputStream? = null
    private var lastRingSid: String? = null
    private var ending = false
    private var dismissedSids = mutableSetOf<String>()

    private val _me = MutableStateFlow<Me?>(null)
    private val _callList = MutableStateFlow<List<HouseholdCall>>(emptyList())
    private val _conversationList = MutableStateFlow<List<Conversation>>(emptyList())
    private val _messageList = MutableStateFlow<List<SmsMessage>>(emptyList())
    private val _voicemailList = MutableStateFlow<List<Voicemail>>(emptyList())
    private val _devices = MutableStateFlow<List<ClientDevice>>(emptyList())
    private val _numbers = MutableStateFlow<List<HouseholdNumber>>(emptyList())
    private val _selectedFrom = MutableStateFlow<String?>(session.lastFromE164)
    private val _incoming = MutableStateFlow<HouseholdCall?>(null)
    private val _claimedSid = MutableStateFlow<String?>(null)
    private val _banner = MutableStateFlow<String?>(null)
    private val _unreachable = MutableStateFlow(false)
    private val _busy = MutableStateFlow(false)
    private val _synced = MutableStateFlow(false)
    private val _playing = MutableStateFlow<String?>(null)
    private val _users = MutableStateFlow<List<HouseholdUser>>(emptyList())
    private val _operator = MutableStateFlow<OperatorConfig?>(null)
    private val readInFlight = mutableSetOf<String>()
    private val readBackoffUntil = mutableMapOf<String, Long>()
    private val answeringSid = AtomicReference<String?>(null)

    val me: StateFlow<Me?> = _me
    val callList: StateFlow<List<HouseholdCall>> = _callList
    val conversationList: StateFlow<List<Conversation>> = _conversationList
    val messageList: StateFlow<List<SmsMessage>> = _messageList
    val voicemailList: StateFlow<List<Voicemail>> = _voicemailList
    val devices: StateFlow<List<ClientDevice>> = _devices
    val numbers: StateFlow<List<HouseholdNumber>> = _numbers
    val selectedFrom: StateFlow<String?> = _selectedFrom
    val incoming: StateFlow<HouseholdCall?> = _incoming
    val claimedSid: StateFlow<String?> = _claimedSid
    val voiceUi: StateFlow<VoiceUi> = voice.ui
    val banner: StateFlow<String?> = _banner
    val unreachable: StateFlow<Boolean> = _unreachable
    val busy: StateFlow<Boolean> = _busy
    val synced: StateFlow<Boolean> = _synced
    val playingVoicemailId: StateFlow<String?> = _playing
    val users: StateFlow<List<HouseholdUser>> = _users
    val operator: StateFlow<OperatorConfig?> = _operator

    init {
        voice.onCallEnded = {
            if (!ending) {
                _claimedSid.value = null
                TelecomBridge.finish(DisconnectCause.REMOTE)
            }
            refreshIncoming()
        }
        runCatching { TelecomBridge.prepare(app) }
        if (session.hasAccess()) {
            scope.launch {
                val profile = withContext(Dispatchers.IO) { api.getMe() }
                if (profile != null) {
                    applyProfile(profile)
                    _unreachable.value = false
                } else if (api.lastError != null) {
                    _banner.value = api.lastError
                    _unreachable.value = api.lastError == "API unreachable"
                }
                loadDevices()
                loadNumbers()
                syncOnce()
            }
        }
    }

    fun answerFromTelecom(sid: String) {
        scope.launch { answer(sid) }
    }

    fun declineFromTelecom(sid: String) {
        scope.launch { decline(sid) }
    }

    fun clearBanner() {
        _banner.value = null
    }

    suspend fun refreshProfile() = withContext(Dispatchers.IO) {
        val profile = api.getMe() ?: return@withContext
        applyProfile(profile)
    }

    private fun applyProfile(profile: Me) {
        _me.value = profile
        session.androidWakePush = profile.androidWakePush
        session.alertPrefs = AlertPrefs(profile.notifySms, profile.notifyCalls, profile.doNotRing)
        OpenLineApp.instance.applyFirebase(profile.firebase)
        applyListeningService()
        scope.launch { registerFcmToken() }
    }

    /** The returned job finishes once the sync that may post a missed-call notification is done. */
    fun handlePushMessage(data: Map<String, String>): Job {
        if (session.hasAccess()) AlertPolicy.fromPush(data)?.let(alerts::post)
        val sid = data["twilioCallSid"].orEmpty()
        val from = data["fromE164"]
        val kind = data["type"]
        val ended = kind == "call_ended" || isEndedOrVoicemail(data["status"])
        val incoming = session.listeningEnabled && kind == "incoming_call" && sid.isNotBlank() && !ended
        return scope.launch {
            if (incoming) TelecomBridge.showIncoming(app, sid, from)
            withContext(Dispatchers.IO) { syncOnce() }
        }
    }

    suspend fun registerFcmToken(token: String? = null) {
        if (!session.hasAccess()) return
        val id = session.clientId ?: return
        if (!OpenLineApp.instance.firebaseReady) return
        val fcm = token?.takeIf { it.isNotBlank() } ?: fetchFcmToken() ?: return
        withContext(Dispatchers.IO) { api.saveFcmToken(id, fcm) }
    }

    private suspend fun fetchFcmToken(): String? = suspendCancellableCoroutine { cont ->
        FirebaseMessaging.getInstance().token.addOnCompleteListener { task ->
            if (!cont.isActive) return@addOnCompleteListener
            cont.resume(if (task.isSuccessful) task.result else null)
        }
    }

    fun applyListeningService() {
        if (session.listeningEnabled && session.hasAccess() && !session.androidWakePush) {
            RingService.start(app)
        } else {
            RingService.stop(app)
        }
    }

    fun beginPasskeyLogin(context: Context, baseUrl: String): Boolean {
        val trimmed = baseUrl.trim().trimEnd('/')
        if (trimmed.isBlank()) {
            _banner.value = "Enter the OpenLine address."
            return false
        }
        session.apiBaseUrl = trimmed
        val state = AppLogin.newState()
        session.pendingLoginState = state
        _banner.value = "Sign in with your passkey in the browser…"
        val opened = AppLogin.launch(context, AppLogin.loginUrl(trimmed, state))
        if (!opened) {
            _banner.value = "Could not open a browser for sign-in."
            return false
        }
        return true
    }

    suspend fun completePasskeyLogin(uri: Uri) {
        val parsed = AppLogin.parseCallback(uri) ?: return
        if (!parsed.error.isNullOrBlank()) {
            _banner.value = parsed.error
            return
        }
        val expected = session.pendingLoginState
        if (expected.isBlank() || parsed.state != expected) {
            _banner.value = "Sign-in expired. Try again."
            return
        }
        if (parsed.token.isBlank() || !parsed.token.startsWith(AppLogin.TOKEN_PREFIX)) {
            _banner.value = "OpenLine did not return a sign-in token."
            return
        }
        session.savePasskeyLogin(session.apiBaseUrl, parsed.token, parsed.accessClientId, parsed.accessClientSecret)
        finishConnect()
    }

    suspend fun connect(baseUrl: String, accessId: String, accessSecret: String) {
        session.saveAccess(baseUrl, accessId, accessSecret)
        finishConnect()
    }

    suspend fun signOut() {
        _busy.value = true
        try {
            withContext(Dispatchers.IO) { api.logout() }
            session.clearSession()
            alerts.clear()
            calls.clear()
            conversations.clear()
            messages.clear()
            voicemails.clear()
            publishLists()
            _me.value = null
            _devices.value = emptyList()
            _users.value = emptyList()
            _operator.value = null
            _incoming.value = null
            _claimedSid.value = null
            _synced.value = false
            _banner.value = "Signed out."
            _unreachable.value = false
            voice.unregister()
            RingService.stop(app)
        } finally {
            _busy.value = false
        }
    }

    private suspend fun finishConnect() {
        _busy.value = true
        try {
            withContext(Dispatchers.IO) {
                val profile = api.getMe()
                if (profile == null) {
                    _me.value = null
                    _banner.value = api.lastError ?: "Could not reach OpenLine."
                    _unreachable.value = api.lastError == "API unreachable"
                    return@withContext
                }
                applyProfile(profile)
                _unreachable.value = false
                if (session.clientIdentity.isNullOrBlank()) {
                    val label = "Android · ${Build.MODEL}".take(80)
                    val created = api.registerClient(label)
                    if (created == null || created.identity.isBlank()) {
                        _banner.value = api.lastError ?: "Could not register this phone."
                        return@withContext
                    }
                    session.clientId = created.id
                    session.clientIdentity = created.identity
                }
                session.listeningEnabled = true
                applyListeningService()
                registerFcmToken()
                ensureVoice()
                loadDevices()
                loadNumbers()
                syncOnce()
                _banner.value = voice.ui.value.error
            }
        } finally {
            _busy.value = false
        }
    }

    suspend fun ensureVoice(): Boolean = withContext(Dispatchers.IO) {
        val ok = voice.ensureRegistered()
        if (ok) session.clientId?.let { api.voiceActive(it, true) }
        ok
    }

    fun setListening(enabled: Boolean) {
        session.listeningEnabled = enabled
        if (enabled && session.hasAccess()) {
            applyListeningService()
            scope.launch {
                registerFcmToken()
                ensureVoice()
            }
        } else {
            RingService.stop(app)
            scope.launch(Dispatchers.IO) {
                session.clientId?.let { api.voiceActive(it, false) }
            }
        }
    }

    suspend fun syncOnce() {
        if (!session.hasAccess()) return
        withContext(Dispatchers.IO) {
            syncGate.withLock { syncOnceLocked() }
        }
    }

    private suspend fun syncOnceLocked() {
        // `since` is persisted, but the inbox maps are not. A returning process would otherwise
        // only ask for rows newer than the last cursor and show an empty list. The web client
        // reloads conversations from D1 on every boot for the same reason.
        val cold = conversations.isEmpty() && calls.isEmpty() && messages.isEmpty() && voicemails.isEmpty()
        if (cold) {
            session.since = SessionStore.EPOCH
            hydrateFromDatabase()
        }
        val payload = api.sync(session.since)
        if (payload == null) {
            _unreachable.value = true
            if (cold) publishLists()
            return
        }
        _unreachable.value = false
        payload.conversations.orEmpty().forEach { conversations[it.id] = it }
        payload.messages.orEmpty().forEach { messages[it.id] = it }
        payload.calls.orEmpty().forEach { putCall(it) }
        payload.voicemails.orEmpty().forEach { voicemails[it.id] = it }
        payload.removedVoicemailIds.orEmpty().forEach { voicemails.remove(it) }
        publishLists()
        if (!payload.serverTime.isNullOrBlank()) session.since = payload.serverTime
        _synced.value = true
        refreshIncoming()
        updateAlerts(payload)
    }

    private fun updateAlerts(payload: SyncPayload) {
        // Only rows this sync reports as changed: a cached "read" may predate a text a push just announced.
        payload.conversations.orEmpty().filterNot { it.unread }
            .forEach { alerts.cancel(AlertPolicy.messageTag(it.peerE164)) }
        val heard = payload.voicemails.orEmpty().filter { it.listenedAt != null }.map { it.id }
        (heard + payload.removedVoicemailIds.orEmpty()).forEach { alerts.cancel(AlertPolicy.voicemailTag(it)) }
        AlertPolicy.fromSync(
            calls = calls.values,
            conversations = conversations.values,
            messages = messages.values,
            voicemails = voicemails.values,
            prefs = session.alertPrefs,
            identity = session.clientIdentity,
            since = session.alertsSince(),
            now = Instant.now(),
        ).forEach(alerts::post)
    }

    /** Full conversation, call, and voicemail lists — not the incremental sync window. */
    private fun hydrateFromDatabase() {
        api.conversations()?.forEach { conversations[it.id] = it }
        api.calls()?.forEach { putCall(it) }
        api.voicemails()?.forEach { voicemails[it.id] = it }
        publishLists()
    }

    suspend fun answer(sid: String) = withContext(Dispatchers.IO) {
        if (sid.isBlank()) return@withContext
        if (_me.value?.provider.equals("signalwire", ignoreCase = true)) {
            _banner.value = "This phone cannot take SignalWire audio. Answer from the web client."
            return@withContext
        }
        if (answeringSid.get() == sid || _claimedSid.value == sid || voice.ui.value.connected) {
            voice.armAutoAccept()
            return@withContext
        }
        if (!answeringSid.compareAndSet(null, sid)) {
            voice.armAutoAccept()
            return@withContext
        }
        _busy.value = true
        _banner.value = null
        try {
            if (!hasMicrophone()) {
                _banner.value = "Allow the microphone to answer."
                val from = _callList.value.firstOrNull { it.twilioCallSid == sid }?.fromE164
                withContext(Dispatchers.Main) { IncomingAlerts.show(app, sid, from) }
                return@withContext
            }
            if (!voice.ensureRegistered()) {
                _banner.value = voice.ui.value.error ?: "This phone is not registered for calls."
                return@withContext
            }
            voice.armAutoAccept()
            when (val result = api.answer(sid)) {
                is CallActionResult.Ok -> {
                    mergeCall(result.call)
                    _claimedSid.value = sid
                    TelecomBridge.markActive()
                    IncomingAlerts.stop(app)
                    syncOnce()
                }
                is CallActionResult.Conflict -> {
                    voice.disarmAndRejectPending()
                    _banner.value = when {
                        !result.error.isNullOrBlank() && result.answeredByEmail.isNullOrBlank() -> result.error
                        else -> result.answeredByEmail?.let { "Answered by $it" } ?: result.error
                    }
                    dismissIncoming(sid)
                    syncOnce()
                }
                is CallActionResult.Failed -> {
                    voice.disarmAndRejectPending()
                    _banner.value = result.error
                }
            }
        } finally {
            answeringSid.compareAndSet(sid, null)
            _busy.value = false
        }
    }

    suspend fun decline(sid: String) = withContext(Dispatchers.IO) {
        if (sid.isBlank()) return@withContext
        _busy.value = true
        try {
            voice.disarmAndRejectPending()
            when (val result = api.hangup(sid)) {
                is CallActionResult.Failed -> _banner.value = result.error
                is CallActionResult.Ok -> {
                    mergeCall(result.call)
                    _banner.value = null
                    dismissIncoming(sid)
                    syncOnce()
                }
                else -> {
                    _banner.value = null
                    dismissIncoming(sid)
                    syncOnce()
                }
            }
        } finally {
            _busy.value = false
        }
    }

    suspend fun sendToVoicemail(sid: String) = withContext(Dispatchers.IO) {
        if (sid.isBlank()) return@withContext
        _busy.value = true
        try {
            voice.disarmAndRejectPending()
            when (val result = api.voicemail(sid)) {
                is CallActionResult.Failed -> _banner.value = result.error
                is CallActionResult.Ok -> {
                    mergeCall(result.call)
                    _banner.value = "Sent to voicemail."
                    dismissIncoming(sid)
                    syncOnce()
                }
                else -> {
                    _banner.value = "Sent to voicemail."
                    dismissIncoming(sid)
                    syncOnce()
                }
            }
        } finally {
            _busy.value = false
        }
    }

    suspend fun handToAssistant(sid: String) = withContext(Dispatchers.IO) {
        if (sid.isBlank()) return@withContext
        _busy.value = true
        try {
            voice.disarmAndRejectPending()
            when (val result = api.bot(sid)) {
                is CallActionResult.Failed -> _banner.value = result.error
                is CallActionResult.Ok -> {
                    mergeCall(result.call)
                    _banner.value = "The assistant is answering."
                    dismissIncoming(sid)
                    syncOnce()
                }
                is CallActionResult.Conflict -> {
                    _banner.value = result.answeredByEmail?.let { "Already handled by $it." } ?: result.error
                    dismissIncoming(sid)
                    syncOnce()
                }
            }
        } finally {
            _busy.value = false
        }
    }

    suspend fun transcript(sid: String): List<AgentTurn> = withContext(Dispatchers.IO) {
        api.transcript(sid).orEmpty()
    }

    fun hangup() {
        if (ending) return
        ending = true
        voice.disconnect()
        _claimedSid.value = null
        TelecomBridge.finish(DisconnectCause.LOCAL)
        ending = false
    }

    fun setMuted(muted: Boolean) = voice.setMuted(muted)

    fun setSpeaker(on: Boolean) = voice.setSpeaker(on)

    fun sendDigit(digit: Char) = voice.sendDigit(digit)

    suspend fun dial(e164: String) {
        if (_me.value?.provider.equals("signalwire", ignoreCase = true)) {
            _banner.value = "This phone cannot place SignalWire audio. Call from the web client."
            return
        }
        _busy.value = true
        _banner.value = null
        try {
            val ready = ensureVoice()
            if (!ready) {
                _banner.value = voice.ui.value.error ?: "This phone is not registered for calls."
                return
            }
            withContext(Dispatchers.Main) { voice.connect(e164, _selectedFrom.value) }
        } finally {
            _busy.value = false
        }
    }

    data class SendOutcome(val accepted: Boolean, val error: String?)

    /** [SendOutcome.accepted] means the message was stored, even if the carrier then rejected it. */
    suspend fun sendSms(to: String, body: String): SendOutcome = withContext(Dispatchers.IO) {
        val message = api.sendSms(to, body, _selectedFrom.value)
            ?: return@withContext SendOutcome(false, api.lastError ?: "Could not send message.")
        syncGate.withLock {
            messages[message.id] = message
            message.conversationId?.let { id ->
                conversations[id]?.let { conversations[id] = it.copy(unread = false) }
            }
            publishLists()
        }
        syncOnce()
        val error = if (PhoneFormat.deliveryFailed(message.deliveryStatus)) {
            message.errorMessage?.ifBlank { null } ?: "The message was not sent."
        } else {
            null
        }
        SendOutcome(true, error)
    }

    suspend fun markConversationRead(id: String) = withContext(Dispatchers.IO) {
        if (id.isBlank()) return@withContext
        val current = conversations[id]
        if (current != null && !current.unread) return@withContext
        val notBefore = readBackoffUntil[id]
        if (notBefore != null && System.currentTimeMillis() < notBefore) return@withContext
        if (!readInFlight.add(id)) return@withContext
        try {
            if (current != null) {
                alerts.cancel(AlertPolicy.messageTag(current.peerE164))
                syncGate.withLock {
                    conversations[id] = current.copy(unread = false)
                    publishLists()
                }
            }
            val updated = api.markConversationRead(id)
            if (updated != null && updated.id.isNotBlank()) {
                readBackoffUntil.remove(id)
                syncGate.withLock {
                    conversations[id] = updated
                    publishLists()
                }
            } else {
                // Keep the optimistic read; a later sync may flip it back, so do not retry every poll.
                readBackoffUntil[id] = System.currentTimeMillis() + 30_000
            }
        } finally {
            readInFlight.remove(id)
        }
    }

    suspend fun loadThread(conversationId: String) = withContext(Dispatchers.IO) {
        val list = api.messages(conversationId) ?: return@withContext
        syncGate.withLock {
            list.forEach { messages[it.id] = it }
            publishLists()
        }
    }

    /** Returns null on success, otherwise the error to show beside Save. */
    suspend fun saveMe(update: MeUpdate): String? = withContext(Dispatchers.IO) {
        val updated = api.updateMe(update) ?: return@withContext api.lastError ?: "Could not save settings."
        withContext(Dispatchers.Main) { applyProfile(updated) }
        null
    }

    suspend fun loadOwnerAdmin() = withContext(Dispatchers.IO) {
        if (_me.value?.owner != true) {
            _users.value = emptyList()
            _operator.value = null
            return@withContext
        }
        api.users()?.let { _users.value = it }
        api.operator()?.let { _operator.value = it }
    }

    suspend fun setUserRole(email: String, role: String): String? = withContext(Dispatchers.IO) {
        val updated = api.setUserRole(email, role) ?: return@withContext api.lastError ?: "Could not update household role."
        loadOwnerAdmin()
        val profile = _me.value
        if (profile != null && profile.email.equals(email, ignoreCase = true)) {
            _me.value = profile.copy(role = updated.role, isOwner = updated.owner)
        }
        null
    }

    suspend fun saveOperator(body: Map<String, Any>): String? = withContext(Dispatchers.IO) {
        val saved = api.saveOperator(body) ?: return@withContext api.lastError ?: "Could not save operator settings."
        _operator.value = saved
        val profile = _me.value
        if (profile != null) {
            val provider = saved.telephonyProvider
            _me.value = profile.copy(
                provider = provider,
                assistantAvailable = provider != "signalwire" && saved.flag("geminiApiKeySet"),
            )
        }
        null
    }

    suspend fun clearOperatorSecret(key: String): String? = saveOperator(mapOf("clear" to listOf(key)))

    /** Returns the carrier's numbers, or the error to show. */
    suspend fun loadProviderNumbers(): Pair<List<ProviderNumber>?, String?> = withContext(Dispatchers.IO) {
        val listed = api.providerNumbers()?.numbers
            ?: return@withContext null to (api.lastError ?: "Could not list phone numbers from the carrier.")
        listed.filter { it.e164.isNotBlank() } to null
    }

    suspend fun loadDevices() = withContext(Dispatchers.IO) {
        val list = api.clients() ?: return@withContext
        _devices.value = list.sortedByDescending { it.lastSeen.orEmpty() }
    }

    fun setSelectedFrom(e164: String?) {
        val next = e164?.trim()?.ifBlank { null }
        session.lastFromE164 = next
        _selectedFrom.value = next
    }

    suspend fun loadNumbers() = withContext(Dispatchers.IO) {
        val payload = api.numbers() ?: return@withContext
        val list = payload.numbers.orEmpty()
        _numbers.value = list
        val last = session.lastFromE164
        _selectedFrom.value = when {
            last != null && list.any { it.e164 == last } -> last
            else -> payload.defaultE164 ?: _me.value?.defaultE164 ?: list.firstOrNull { it.isDefault }?.e164 ?: list.firstOrNull()?.e164
        }
        session.lastFromE164 = _selectedFrom.value
    }

    /** Returns null on success, otherwise the error to show. */
    suspend fun saveNumbers(rows: List<HouseholdNumber>): String? = withContext(Dispatchers.IO) {
        val saved = api.saveNumbers(SaveNumbersRequest(rows))
        val list = saved?.numbers ?: return@withContext api.lastError ?: "Could not save household numbers."
        _numbers.value = list
        val current = _selectedFrom.value
        if (current == null || list.none { it.e164 == current }) {
            _selectedFrom.value = saved.defaultE164 ?: list.firstOrNull { it.isDefault }?.e164
            session.lastFromE164 = _selectedFrom.value
        }
        null
    }

    suspend fun revoke(id: String) = withContext(Dispatchers.IO) {
        val ok = api.revoke(id)
        if (!ok) {
            _banner.value = api.lastError ?: "Could not revoke that session."
            return@withContext
        }
        if (id == session.clientId) {
            session.clearDevice()
            voice.unregister()
            session.listeningEnabled = false
            RingService.stop(app)
        }
        loadDevices()
    }

    suspend fun toggleVoicemail(id: String) = withContext(Dispatchers.IO) {
        if (_playing.value == id) {
            withContext(Dispatchers.Main) { stopPlayer() }
            return@withContext
        }
        val file = api.downloadVoicemail(id)
        if (file == null || !file.exists() || file.length() == 0L) {
            _banner.value = api.lastError ?: "Could not play voicemail."
            return@withContext
        }
        withContext(Dispatchers.Main) {
            stopPlayer()
            try {
                val stream = FileInputStream(file)
                val media = MediaPlayer()
                media.setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build(),
                )
                // App-private cache paths crash native setDataSource(String) on some devices.
                media.setDataSource(stream.fd)
                media.setOnCompletionListener { ended ->
                    if (player === ended) {
                        closePlayer()
                    } else {
                        ended.reset()
                        ended.release()
                    }
                }
                media.setOnErrorListener { ended, _, _ ->
                    if (player === ended) {
                        closePlayer()
                    } else {
                        runCatching {
                            ended.reset()
                            ended.release()
                        }
                    }
                    _banner.value = "Could not play voicemail."
                    true
                }
                media.setOnPreparedListener { ready ->
                    runCatching { ready.start() }
                        .onFailure {
                            _banner.value = "Could not play voicemail."
                            if (player === ready) closePlayer()
                        }
                }
                playerStream = stream
                player = media
                _playing.value = id
                media.prepareAsync()
            } catch (_: Exception) {
                closePlayer()
                _banner.value = "Could not play voicemail."
            }
        }
        if (_playing.value == id) markVoicemailListened(id)
    }

    private suspend fun markVoicemailListened(id: String) {
        val existing = voicemails[id] ?: return
        alerts.cancel(AlertPolicy.voicemailTag(id))
        if (existing.listenedAt != null) return
        syncGate.withLock {
            voicemails[id] = existing.copy(listenedAt = java.time.Instant.now().toString())
            publishLists()
        }
        val updated = api.markVoicemailListened(id)
        syncGate.withLock {
            voicemails[id] = if (updated != null && updated.id.isNotBlank()) {
                updated.copy(fromE164 = updated.fromE164 ?: existing.fromE164)
            } else {
                existing
            }
            publishLists()
        }
    }

    /** Returns null on success, otherwise the error to show. */
    suspend fun deleteVoicemail(id: String): String? = withContext(Dispatchers.IO) {
        if (_playing.value == id) withContext(Dispatchers.Main) { stopPlayer() }
        if (!api.deleteVoicemail(id)) return@withContext api.lastError ?: "Could not delete voicemail."
        syncGate.withLock {
            voicemails.remove(id)
            publishLists()
        }
        null
    }

    fun messagesFor(conversationId: String): List<SmsMessage> =
        _messageList.value
            .filter { it.conversationId == conversationId }
            .sortedBy { it.createdAt.orEmpty() }

    private fun mergeCall(call: HouseholdCall?) {
        putCall(call)
        if (call != null && call.id.isNotBlank()) publishLists()
    }

    private fun putCall(call: HouseholdCall?) {
        if (call == null || call.id.isBlank()) return
        val previous = calls[call.id]
        if (previous != null && isEndedOrVoicemail(previous.status) && isRinging(call)) return
        calls[call.id] = call
    }

    private fun dismissIncoming(sid: String? = null) {
        if (!sid.isNullOrBlank()) dismissedSids.add(sid)
        _claimedSid.value = null
        _incoming.value = null
        lastRingSid = null
        TelecomBridge.finish(DisconnectCause.REJECTED)
    }

    private fun refreshIncoming() {
        val identity = session.clientIdentity
        val ringing = _callList.value.firstOrNull {
            isRinging(it) &&
                it.twilioCallSid !in dismissedSids &&
                !PhoneFormat.isFromIdentity(it.fromE164, identity)
        }
        _incoming.value = ringing
        if (ringing != null) {
            if (ringing.twilioCallSid != lastRingSid) {
                lastRingSid = ringing.twilioCallSid
                TelecomBridge.showIncoming(app, ringing.twilioCallSid, ringing.fromE164)
            }
            return
        }
        dismissedSids.removeAll { sid ->
            val call = _callList.value.firstOrNull { it.twilioCallSid == sid }
            call == null || isEndedOrVoicemail(call.status)
        }
        val claimed = _claimedSid.value
        val live = voice.ui.value
        if (claimed != null || live.connected || live.calling) return
        val previous = lastRingSid
        if (previous != null) {
            val remote = _callList.value.firstOrNull {
                it.twilioCallSid == previous &&
                    it.status == "in-progress" &&
                    !it.answeredByIdentity.isNullOrBlank() &&
                    it.answeredByIdentity != identity
            }
            if (remote != null) {
                _banner.value = "Answered by ${remote.answeredByEmail ?: remote.answeredByIdentity}"
            }
            lastRingSid = null
        }
        TelecomBridge.finish(DisconnectCause.CANCELED)
    }

    private fun hasMicrophone(): Boolean =
        ContextCompat.checkSelfPermission(app, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

    private fun isRinging(call: HouseholdCall): Boolean =
        PhoneFormat.isInbound(call.direction) && (call.status == "ringing" || call.status == "queued")

    private fun isEndedOrVoicemail(status: String?): Boolean {
        val value = status.orEmpty().lowercase()
        return value == "voicemail" || value == "completed" || value == "canceled" ||
            value == "cancelled" || value == "no-answer"
    }

    private fun publishLists() {
        _callList.value = calls.values.sortedByDescending { it.startedAt ?: it.updatedAt ?: "" }
        _conversationList.value = conversations.values.sortedByDescending { it.lastMessageAt.orEmpty() }
        _messageList.value = messages.values.sortedBy { it.createdAt.orEmpty() }
        _voicemailList.value = voicemails.values.sortedByDescending { it.createdAt.orEmpty() }
    }

    private fun stopPlayer() {
        closePlayer()
    }

    private fun closePlayer() {
        val media = player
        player = null
        _playing.value = null
        if (media != null) {
            runCatching {
                if (media.isPlaying) media.stop()
                media.reset()
                media.release()
            }
        }
        runCatching { playerStream?.close() }
        playerStream = null
    }
}
