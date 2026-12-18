package com.lukevo.openline.ui

import android.Manifest
import android.app.Activity
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Call
import androidx.compose.material.icons.filled.Email
import androidx.compose.material.icons.filled.PlayArrow
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.lukevo.openline.data.HouseholdCall
import com.lukevo.openline.data.MeUpdate
import com.lukevo.openline.data.PhoneFormat
import com.lukevo.openline.sync.OpenLineRepository
import com.lukevo.openline.telecom.TelecomBridge
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private enum class Tab(val label: String) { Calls("Calls"), Messages("Messages"), Voicemail("Voicemail"), Settings("Settings") }

private val HoldMusic = listOf(
    "Classical" to "https://s3.amazonaws.com/com.twilio.sounds.music/BusyStrings.mp3",
    "Waltz" to "https://s3.amazonaws.com/com.twilio.sounds.music/ClockworkWaltz.mp3",
    "Chopin" to "https://s3.amazonaws.com/com.twilio.sounds.music/ith_chopin-15-2.mp3",
)

private val Keys = listOf("1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#")

@Composable
fun AppRoot(repo: OpenLineRepository) {
    val me by repo.me.collectAsStateWithLifecycle()
    val context = LocalContext.current
    var tab by remember { mutableStateOf(Tab.Calls) }
    var threadId by remember { mutableStateOf<String?>(null) }
    var showMicDialog by remember { mutableStateOf(false) }
    val mic = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        showMicDialog = !granted
    }
    val notifications = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    LaunchedEffect(Unit) {
        if (Build.VERSION.SDK_INT >= 33) notifications.launch(Manifest.permission.POST_NOTIFICATIONS)
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
            mic.launch(Manifest.permission.RECORD_AUDIO)
        } else {
            showMicDialog = false
        }
    }
    if (showMicDialog) {
        AlertDialog(
            onDismissRequest = { showMicDialog = false },
            title = { Text("Allow the microphone") },
            text = {
                Text("OpenLine needs the microphone so this phone can take incoming calls.")
            },
            confirmButton = {
                TextButton(
                    onClick = {
                        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
                            android.content.pm.PackageManager.PERMISSION_GRANTED
                        ) {
                            showMicDialog = false
                            return@TextButton
                        }
                        val activity = context as? Activity
                        if (activity?.shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO) == true) {
                            mic.launch(Manifest.permission.RECORD_AUDIO)
                        } else {
                            openAppDetails(context)
                        }
                    },
                ) { Text("Set up") }
            },
            dismissButton = {
                TextButton(onClick = { showMicDialog = false }) { Text("Not now") }
            },
        )
    }

    if (me == null) {
        SettingsScreen(repo, signedIn = false, modifier = Modifier.fillMaxSize().statusBarsPadding())
        return
    }

    val openThread = threadId
    Scaffold(
        containerColor = androidx.compose.material3.MaterialTheme.colorScheme.background,
        bottomBar = {
            if (openThread == null) {
                NavigationBar(modifier = Modifier.navigationBarsPadding()) {
                    Tab.entries.forEach { item ->
                        NavigationBarItem(
                            selected = tab == item,
                            onClick = { tab = item },
                            icon = {
                                androidx.compose.material3.Icon(
                                    when (item) {
                                        Tab.Calls -> Icons.Filled.Call
                                        Tab.Messages -> Icons.Filled.Email
                                        Tab.Voicemail -> Icons.Filled.PlayArrow
                                        Tab.Settings -> Icons.Filled.Settings
                                    },
                                    contentDescription = item.label,
                                )
                            },
                            label = { Text(item.label) },
                        )
                    }
                }
            }
        },
    ) { padding ->
        val modifier = Modifier.padding(padding)
        if (openThread != null) {
            ThreadScreen(repo, openThread, onBack = { threadId = null }, modifier = modifier)
        } else {
            when (tab) {
                Tab.Calls -> CallsScreen(repo, modifier)
                Tab.Messages -> MessagesScreen(repo, onOpen = { threadId = it }, modifier)
                Tab.Voicemail -> VoicemailScreen(repo, modifier)
                Tab.Settings -> SettingsScreen(repo, signedIn = true, modifier)
            }
        }
    }
}

@Composable
private fun Banners(repo: OpenLineRepository) {
    val banner by repo.banner.collectAsStateWithLifecycle()
    val unreachable by repo.unreachable.collectAsStateWithLifecycle()
    val voice by repo.voiceUi.collectAsStateWithLifecycle()
    val incoming by repo.incoming.collectAsStateWithLifecycle()
    val me by repo.me.collectAsStateWithLifecycle()
    val signalWire = me?.provider.equals("signalwire", ignoreCase = true)
    val scope = rememberCoroutineScope()
    if (unreachable) Note("API unreachable")
    banner?.let { Note(it) }
    if (banner == null && !voice.error.isNullOrBlank() && !voice.connected) Note(voice.error ?: "")
    incoming?.let { call ->
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp)) {
            Text("Incoming call", fontWeight = FontWeight.SemiBold)
            Text(PhoneFormat.phone(call.fromE164), fontSize = 22.sp)
            if (signalWire) {
                Text(
                    "This phone cannot take SignalWire audio. Answer from the web client.",
                    color = androidx.compose.material3.MaterialTheme.colorScheme.secondary,
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(
                    onClick = { scope.launch { repo.answer(call.twilioCallSid) } },
                    enabled = !signalWire,
                ) { Text("Answer") }
                OutlinedButton(onClick = { scope.launch { repo.decline(call.twilioCallSid) } }) { Text("End") }
                OutlinedButton(onClick = { scope.launch { repo.sendToVoicemail(call.twilioCallSid) } }) { Text("Voicemail") }
            }
        }
    }
    if (voice.connected || voice.calling) {
        InCallBar(repo)
    }
}

@Composable
private fun InCallBar(repo: OpenLineRepository) {
    val voice by repo.voiceUi.collectAsStateWithLifecycle()
    var now by remember { mutableStateOf(System.currentTimeMillis()) }
    LaunchedEffect(voice.connected) {
        if (!voice.connected) return@LaunchedEffect
        while (true) {
            now = System.currentTimeMillis()
            delay(1000)
        }
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp)) {
        Text(if (voice.calling && !voice.connected) "Calling" else "On a call", fontWeight = FontWeight.SemiBold)
        Text(PhoneFormat.phone(voice.peer))
        if (voice.connected && voice.connectedAt != null) {
            Text(PhoneFormat.elapsed(voice.connectedAt ?: now, now))
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (voice.connected) {
                OutlinedButton(onClick = { repo.setMuted(!voice.muted) }) {
                    Text(if (voice.muted) "Unmute" else "Mute")
                }
                OutlinedButton(onClick = { repo.setSpeaker(!voice.speaker) }) {
                    Text(if (voice.speaker) "Earpiece" else "Speaker")
                }
            }
            Button(
                onClick = { repo.hangup() },
                colors = ButtonDefaults.buttonColors(
                    containerColor = androidx.compose.material3.MaterialTheme.colorScheme.errorContainer,
                    contentColor = androidx.compose.material3.MaterialTheme.colorScheme.onErrorContainer,
                ),
            ) { Text("Hang up") }
        }
    }
}

@Composable
private fun Note(text: String) {
    Text(
        text,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
        color = androidx.compose.material3.MaterialTheme.colorScheme.secondary,
    )
}

@Composable
private fun CallsScreen(repo: OpenLineRepository, modifier: Modifier) {
    val calls by repo.callList.collectAsStateWithLifecycle()
    val voice by repo.voiceUi.collectAsStateWithLifecycle()
    val busy by repo.busy.collectAsStateWithLifecycle()
    val me by repo.me.collectAsStateWithLifecycle()
    val signalWire = me?.provider.equals("signalwire", ignoreCase = true)
    var number by remember { mutableStateOf("") }
    var dialError by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    LazyColumn(modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
        item { Banners(repo) }
        item {
            Text("Calls", fontSize = 28.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(20.dp, 12.dp, 20.dp, 4.dp))
            OutlinedTextField(
                value = number,
                onValueChange = { number = it },
                modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp),
                label = { Text("Number") },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
            )
            dialError?.let { Text(it, modifier = Modifier.padding(horizontal = 20.dp), color = androidx.compose.material3.MaterialTheme.colorScheme.error) }
            FromPicker(repo)
        }
        item {
            Column(Modifier.padding(horizontal = 20.dp, vertical = 8.dp)) {
                Keys.chunked(3).forEach { row ->
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        row.forEach { key ->
                            OutlinedButton(
                                onClick = { number += key },
                                modifier = Modifier.weight(1f),
                            ) { Text(key, fontSize = 20.sp) }
                        }
                    }
                }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(onClick = { if (number.isNotEmpty()) number = number.dropLast(1) }, modifier = Modifier.weight(1f)) {
                        Text("Delete")
                    }
                    Button(
                        onClick = {
                            val e164 = PhoneFormat.tryE164(number)
                            if (e164 == null) {
                                dialError = "Enter a number in E.164, for example +15551234567."
                            } else {
                                dialError = null
                                number = e164
                                scope.launch { repo.dial(e164) }
                            }
                        },
                        enabled = number.isNotBlank() && !voice.connected && !voice.calling && !busy && !signalWire,
                        modifier = Modifier.weight(1f),
                    ) { Text("Call") }
                }
            }
        }
        item { Text("History", fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(20.dp, 16.dp, 20.dp, 8.dp)) }
        if (calls.isEmpty()) {
            item { Text("No calls yet.", modifier = Modifier.padding(horizontal = 20.dp), color = androidx.compose.material3.MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        items(calls, key = { it.id }) { call ->
            CallRow(call) { number = if (PhoneFormat.isInbound(call.direction)) call.fromE164.orEmpty() else call.toE164.orEmpty() }
        }
    }
}

@Composable
private fun CallRow(call: HouseholdCall, onClick: () -> Unit) {
    TextButton(onClick = onClick, modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            Column(Modifier.weight(1f)) {
                Text(PhoneFormat.peer(call), fontWeight = FontWeight.Medium)
                Text(
                    buildString {
                        append(PhoneFormat.directionLabel(call.direction))
                        append(" · ")
                        append(PhoneFormat.statusLabel(call.status))
                        if (!call.answeredByEmail.isNullOrBlank()) {
                            append(" · Answered by ")
                            append(call.answeredByEmail)
                        }
                    },
                    color = androidx.compose.material3.MaterialTheme.colorScheme.onSurfaceVariant,
                    fontSize = 13.sp,
                )
            }
            Column(horizontalAlignment = Alignment.End) {
                Text(PhoneFormat.whenLabel(call.startedAt ?: call.updatedAt), fontSize = 13.sp)
                if ((call.durationSec ?: 0) > 0) {
                    Text(PhoneFormat.duration(call.durationSec), fontSize = 13.sp)
                }
            }
        }
    }
}

@Composable
private fun MessagesScreen(repo: OpenLineRepository, onOpen: (String) -> Unit, modifier: Modifier) {
    val conversations by repo.conversationList.collectAsStateWithLifecycle()
    var to by remember { mutableStateOf("") }
    var body by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    LazyColumn(modifier.fillMaxSize()) {
        item { Banners(repo) }
        item {
            Text("Messages", fontSize = 28.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(20.dp, 12.dp, 20.dp, 4.dp))
            OutlinedTextField(to, { to = it }, Modifier.fillMaxWidth().padding(horizontal = 20.dp), label = { Text("To") }, singleLine = true)
            FromPicker(repo)
            OutlinedTextField(body, { body = it }, Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp), label = { Text("Message") })
            Button(
                onClick = {
                    val e164 = PhoneFormat.tryE164(to)
                    if (e164 != null && body.isNotBlank()) {
                        scope.launch {
                            if (repo.sendSms(e164, body.trim())) {
                                to = e164
                                body = ""
                            }
                        }
                    }
                },
                modifier = Modifier.padding(horizontal = 20.dp),
                enabled = body.isNotBlank(),
            ) { Text("Send") }
        }
        if (conversations.isEmpty()) {
            item { Text("No messages yet.", modifier = Modifier.padding(20.dp), color = androidx.compose.material3.MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        items(conversations, key = { it.id }) { conversation ->
            TextButton(onClick = { onOpen(conversation.id) }, modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.fillMaxWidth()) {
                    Text(PhoneFormat.phone(conversation.peerE164), fontWeight = FontWeight.Medium)
                    Text(conversation.lastBody.orEmpty(), maxLines = 1, color = androidx.compose.material3.MaterialTheme.colorScheme.onSurfaceVariant)
                    Text(PhoneFormat.whenLabel(conversation.lastMessageAt), fontSize = 12.sp)
                }
            }
        }
    }
}

@Composable
private fun ThreadScreen(repo: OpenLineRepository, conversationId: String, onBack: () -> Unit, modifier: Modifier) {
    val messages by repo.messageList.collectAsStateWithLifecycle()
    val conversations by repo.conversationList.collectAsStateWithLifecycle()
    val thread = messages.filter { it.conversationId == conversationId }.sortedBy { it.createdAt.orEmpty() }
    val peer = conversations.firstOrNull { it.id == conversationId }?.peerE164
    var body by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    LaunchedEffect(conversationId) { repo.loadThread(conversationId) }
    Column(modifier.fillMaxSize()) {
        TextButton(onClick = onBack) { Text("Back") }
        Text(PhoneFormat.phone(peer), fontSize = 24.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(horizontal = 20.dp))
        FromPicker(repo)
        LazyColumn(Modifier.weight(1f).fillMaxWidth()) {
            items(thread, key = { it.id }) { message ->
                val outbound = message.direction.equals("outbound", ignoreCase = true)
                Text(
                    message.body.orEmpty(),
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 4.dp),
                    fontWeight = if (outbound) FontWeight.Medium else FontWeight.Normal,
                )
                Text(
                    PhoneFormat.whenLabel(message.createdAt),
                    modifier = Modifier.padding(horizontal = 20.dp),
                    fontSize = 12.sp,
                    color = androidx.compose.material3.MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Row(Modifier.fillMaxWidth().padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(body, { body = it }, Modifier.weight(1f), label = { Text("Reply") })
            Spacer(Modifier.height(0.dp).padding(4.dp))
            Button(
                onClick = {
                    val to = peer ?: return@Button
                    val text = body.trim()
                    if (text.isEmpty()) return@Button
                    scope.launch {
                        if (repo.sendSms(to, text)) body = ""
                    }
                },
            ) { Text("Send") }
        }
    }
}

@Composable
private fun VoicemailScreen(repo: OpenLineRepository, modifier: Modifier) {
    val recordings by repo.voicemailList.collectAsStateWithLifecycle()
    val playing by repo.playingVoicemailId.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    LazyColumn(modifier.fillMaxSize()) {
        item { Banners(repo) }
        item { Text("Voicemail", fontSize = 28.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(20.dp, 12.dp)) }
        if (recordings.isEmpty()) {
            item { Text("No voicemail yet.", modifier = Modifier.padding(horizontal = 20.dp), color = androidx.compose.material3.MaterialTheme.colorScheme.onSurfaceVariant) }
        }
        items(recordings, key = { it.id }) { item ->
            Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f).padding(8.dp)) {
                    Text(PhoneFormat.phone(item.fromE164), fontWeight = FontWeight.Medium)
                    Text(
                        listOf(PhoneFormat.whenLabel(item.createdAt), PhoneFormat.duration(item.durationSec)).filter { it.isNotBlank() }.joinToString(" · "),
                        fontSize = 13.sp,
                        color = androidx.compose.material3.MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                TextButton(onClick = { scope.launch { repo.toggleVoicemail(item.id) } }) {
                    Text(if (playing == item.id) "Stop" else "Play")
                }
            }
        }
    }
}

@Composable
private fun SettingsScreen(repo: OpenLineRepository, signedIn: Boolean, modifier: Modifier) {
    val me by repo.me.collectAsStateWithLifecycle()
    val devices by repo.devices.collectAsStateWithLifecycle()
    val busy by repo.busy.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var base by remember { mutableStateOf(repo.session.apiBaseUrl) }
    var accessId by remember { mutableStateOf(repo.session.accessClientId) }
    var secret by remember { mutableStateOf(repo.session.accessClientSecret) }
    var name by remember { mutableStateOf("") }
    var notifySms by remember { mutableStateOf(true) }
    var notifyCalls by remember { mutableStateOf(true) }
    var doNotRing by remember { mutableStateOf(false) }
    var ringTimeout by remember { mutableIntStateOf(20) }
    var holdMusic by remember { mutableStateOf(HoldMusic.first().second) }
    var hydrated by remember { mutableStateOf(false) }
    var showServiceToken by remember { mutableStateOf(repo.session.accessClientId.isNotBlank() && repo.session.appToken.isBlank()) }
    LaunchedEffect(me?.email, me?.holdMusicUrl) {
        val profile = me ?: return@LaunchedEffect
        if (hydrated) return@LaunchedEffect
        name = profile.name.orEmpty()
        notifySms = profile.notifySms
        notifyCalls = profile.notifyCalls
        doNotRing = profile.doNotRing
        ringTimeout = if (profile.ringTimeoutSec == 0) 20 else profile.ringTimeoutSec
        holdMusic = profile.holdMusicUrl?.ifBlank { HoldMusic.first().second } ?: HoldMusic.first().second
        hydrated = true
    }
    LaunchedEffect(signedIn) { if (signedIn) repo.loadDevices() }

    LazyColumn(modifier.fillMaxSize().navigationBarsPadding(), contentPadding = PaddingValues(bottom = 32.dp)) {
        item { Banners(repo) }
        item {
            Text("Settings", fontSize = 28.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(20.dp, 12.dp, 20.dp, 4.dp))
            Text(
                if (signedIn) {
                    "Signed in as this household member. Sign in again with a passkey to refresh, or sign out on this phone."
                } else {
                    "Type the OpenLine address you were given. Sign in with your passkey in the browser — you do not paste any Access tokens."
                },
                modifier = Modifier.padding(horizontal = 20.dp),
                color = androidx.compose.material3.MaterialTheme.colorScheme.onSurfaceVariant,
            )
            OutlinedTextField(
                base,
                { base = it },
                Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
                label = { Text("OpenLine address") },
                placeholder = { Text("https://openline.example") },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
            )
            Button(
                onClick = { repo.beginPasskeyLogin(context, base) },
                enabled = !busy && base.isNotBlank(),
                modifier = Modifier.padding(horizontal = 20.dp),
            ) { Text(if (signedIn) "Sign in again with passkey" else "Sign in with passkey") }
            if (signedIn) {
                TextButton(
                    onClick = { scope.launch { repo.signOut() } },
                    enabled = !busy,
                    modifier = Modifier.padding(horizontal = 12.dp),
                ) { Text("Sign out on this phone") }
            }
            TextButton(
                onClick = { showServiceToken = !showServiceToken },
                modifier = Modifier.padding(horizontal = 12.dp),
            ) { Text(if (showServiceToken) "Hide advanced sign-in" else "Use a service token instead") }
            if (showServiceToken) {
                Text(
                    "Only if someone already set up an Access service token for this phone. Most people should use a passkey.",
                    modifier = Modifier.padding(horizontal = 20.dp),
                    color = androidx.compose.material3.MaterialTheme.colorScheme.onSurfaceVariant,
                )
                OutlinedTextField(accessId, { accessId = it }, Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp), label = { Text("Access client ID") }, singleLine = true)
                OutlinedTextField(
                    secret,
                    { secret = it },
                    Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
                    label = { Text("Access client secret") },
                    singleLine = true,
                    visualTransformation = PasswordVisualTransformation(),
                )
                Button(
                    onClick = { scope.launch { repo.connect(base, accessId, secret) } },
                    enabled = !busy && accessId.isNotBlank() && secret.isNotBlank(),
                    modifier = Modifier.padding(horizontal = 20.dp),
                ) { Text(if (busy) "Connecting…" else "Connect with service token") }
            }
        }
        if (signedIn && me != null) {
            item {
                Text("Me", fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(20.dp, 20.dp, 20.dp, 4.dp))
                Text(me?.email ?: "—", modifier = Modifier.padding(horizontal = 20.dp), fontFamily = FontFamily.Monospace)
                OutlinedTextField(name, { name = it }, Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp), label = { Text("Name") }, singleLine = true)
                ToggleRow("Notify for SMS", notifySms) { notifySms = it }
                ToggleRow("Notify for calls", notifyCalls) { notifyCalls = it }
                ToggleRow("Do not ring", doNotRing) { doNotRing = it }
                OutlinedTextField(
                    ringTimeout.toString(),
                    { value -> value.toIntOrNull()?.let { ringTimeout = it.coerceIn(5, 120) } },
                    Modifier.fillMaxWidth().padding(horizontal = 20.dp),
                    label = { Text("Ring timeout (seconds, household)") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                )
                OutlinedTextField(
                    holdMusic,
                    { holdMusic = it },
                    Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
                    label = { Text("Hold music URL") },
                    singleLine = true,
                )
                Row(Modifier.padding(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    HoldMusic.forEach { (label, url) ->
                        TextButton(onClick = { holdMusic = url }) { Text(label) }
                    }
                }
                Button(
                    onClick = {
                        scope.launch {
                            repo.saveMe(
                                MeUpdate(
                                    name = name,
                                    notifySms = notifySms,
                                    notifyCalls = notifyCalls,
                                    doNotRing = doNotRing,
                                    ringTimeoutSec = ringTimeout.coerceIn(5, 120),
                                    holdMusicUrl = holdMusic,
                                ),
                            )
                        }
                    },
                    modifier = Modifier.padding(horizontal = 20.dp),
                ) { Text("Save") }
                Text("This phone", fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(20.dp, 20.dp, 20.dp, 4.dp))
                Text(repo.session.clientIdentity ?: "Not registered", modifier = Modifier.padding(horizontal = 20.dp), fontFamily = FontFamily.Monospace)
                var listening by remember { mutableStateOf(repo.session.listeningEnabled) }
                ToggleRow("Keep this phone ready for calls", listening) {
                    listening = it
                    repo.setListening(it)
                }
                TextButton(onClick = { openFullScreenSettings(context) }) { Text("Allow full-screen incoming calls") }
                TextButton(onClick = { TelecomBridge.openAccountSettings(context) }) {
                    Text("Show incoming calls in the phone app")
                }
                TextButton(onClick = { openBatterySettings(context) }) { Text("Allow background activity") }
                if (me?.provider.equals("signalwire", ignoreCase = true)) {
                    Text(
                        "This Android build cannot take or place SignalWire audio. Household ring, SMS, End, and Voicemail still work. Answer and Call from the web client.",
                        modifier = Modifier.padding(20.dp),
                        color = androidx.compose.material3.MaterialTheme.colorScheme.secondary,
                    )
                } else if (!com.lukevo.openline.OpenLineApp.instance.firebaseReady) {
                    Text(
                        "Audio after Answer needs google-services.json from web Settings → Admin Config (Twilio).",
                        modifier = Modifier.padding(20.dp),
                        color = androidx.compose.material3.MaterialTheme.colorScheme.secondary,
                    )
                }
                NumbersEditor(repo)
                Text("Sessions", fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(20.dp, 12.dp, 20.dp, 4.dp))
            }
            items(devices, key = { it.id }) { device ->
                val current = device.id == repo.session.clientId || device.identity == repo.session.clientIdentity
                Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f).padding(8.dp)) {
                        Text(device.label?.ifBlank { device.identity } ?: device.identity ?: "Session", fontWeight = FontWeight.Medium)
                        Text(
                            listOfNotNull(device.userEmail, if (current) "this phone" else null, if (device.revokedAt != null) "revoked" else null).joinToString(" · "),
                            fontSize = 13.sp,
                            color = androidx.compose.material3.MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                        Text("Last seen ${PhoneFormat.whenLabel(device.lastSeen)}", fontSize = 12.sp)
                    }
                    if (device.revokedAt == null) {
                        TextButton(onClick = { scope.launch { repo.revoke(device.id) } }) { Text("Revoke") }
                    }
                }
            }
        }
    }
}

@Composable
private fun FromPicker(repo: OpenLineRepository) {
    val numbers by repo.numbers.collectAsStateWithLifecycle()
    val selected by repo.selectedFrom.collectAsStateWithLifecycle()
    if (numbers.size <= 1) return
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp)) {
        Text("From", fontWeight = FontWeight.Medium)
        numbers.forEach { number ->
            val label = if (number.label.isNullOrBlank()) {
                PhoneFormat.phone(number.e164)
            } else {
                "${number.label} (${PhoneFormat.phone(number.e164)})"
            }
            TextButton(onClick = { repo.setSelectedFrom(number.e164) }) {
                Text(if (number.e164 == selected) "● $label" else label)
            }
        }
    }
}

@Composable
private fun NumbersEditor(repo: OpenLineRepository) {
    val numbers by repo.numbers.collectAsStateWithLifecycle()
    val me by repo.me.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    var drafts by remember { mutableStateOf(listOf(HouseholdNumberDraft("", "", true))) }
    var hydrated by remember { mutableStateOf(false) }
    LaunchedEffect(numbers) {
        if (numbers.isNotEmpty()) {
            drafts = numbers.map { HouseholdNumberDraft(it.e164, it.label.orEmpty(), it.isDefault) }
            hydrated = true
        } else if (!hydrated && !me?.defaultE164.isNullOrBlank()) {
            drafts = listOf(HouseholdNumberDraft(me?.defaultE164.orEmpty(), "", true))
            hydrated = true
        }
    }
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp)) {
        Text("Household numbers", fontWeight = FontWeight.SemiBold)
        Text(
            "Provider: ${me?.provider ?: "twilio"}. Every listed E.164 belongs to this provider.",
            fontSize = 13.sp,
            color = androidx.compose.material3.MaterialTheme.colorScheme.onSurfaceVariant,
        )
        drafts.forEachIndexed { index, draft ->
            OutlinedTextField(
                draft.e164,
                { value -> drafts = drafts.toMutableList().also { it[index] = it[index].copy(e164 = value) } },
                Modifier.fillMaxWidth().padding(vertical = 4.dp),
                label = { Text("Number") },
                singleLine = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone),
            )
            OutlinedTextField(
                draft.label,
                { value -> drafts = drafts.toMutableList().also { it[index] = it[index].copy(label = value) } },
                Modifier.fillMaxWidth(),
                label = { Text("Label") },
                singleLine = true,
            )
            ToggleRow("Default", draft.isDefault) { checked ->
                drafts = drafts.mapIndexed { i, row -> row.copy(isDefault = if (checked) i == index else false) }
            }
            if (drafts.size > 1) {
                TextButton(onClick = { drafts = drafts.filterIndexed { i, _ -> i != index }.let { list ->
                    if (list.none { it.isDefault } && list.isNotEmpty()) list.toMutableList().also { it[0] = it[0].copy(isDefault = true) } else list
                } }) { Text("Remove") }
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(onClick = { drafts = drafts + HouseholdNumberDraft("", "", false) }) { Text("Add number") }
            Button(onClick = {
                val parsed = drafts.mapNotNull { draft ->
                    val e164 = PhoneFormat.tryE164(draft.e164) ?: return@mapNotNull null
                    com.lukevo.openline.data.HouseholdNumber(e164, draft.label.ifBlank { null }, draft.isDefault)
                }
                if (parsed.isNotEmpty()) scope.launch { repo.saveNumbers(parsed) }
            }) { Text("Save numbers") }
        }
    }
}

private data class HouseholdNumberDraft(val e164: String, val label: String, val isDefault: Boolean)

@Composable
private fun ToggleRow(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(label, modifier = Modifier.weight(1f))
        Switch(checked = checked, onCheckedChange = onChange)
    }
}

private fun openAppDetails(context: Context) {
    context.startActivity(
        Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    )
}

private fun openFullScreenSettings(context: Context) {
    if (Build.VERSION.SDK_INT >= 34) {
        val manager = context.getSystemService(NotificationManager::class.java)
        if (manager != null && !manager.canUseFullScreenIntent()) {
            context.startActivity(
                Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:${context.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            )
            return
        }
    }
    context.startActivity(
        Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
    )
}

private fun openBatterySettings(context: Context) {
    val intent = Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${context.packageName}"))
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    runCatching { context.startActivity(intent) }
        .onFailure {
            context.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
}
