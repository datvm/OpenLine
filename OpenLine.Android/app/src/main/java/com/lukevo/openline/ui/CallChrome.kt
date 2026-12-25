package com.lukevo.openline.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.VolumeUp
import androidx.compose.material.icons.outlined.Call
import androidx.compose.material.icons.outlined.CallEnd
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Dialpad
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.MicOff
import androidx.compose.material.icons.outlined.SmartToy
import androidx.compose.material.icons.outlined.Voicemail
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.lukevo.openline.data.AgentTurn
import com.lukevo.openline.data.HouseholdCall
import com.lukevo.openline.data.PhoneFormat
import com.lukevo.openline.sync.OpenLineRepository
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Banners and live-call cards shown above every signed-in screen, in the web client's priority order. */
@Composable
fun CallChrome(repo: OpenLineRepository) {
    val banner by repo.banner.collectAsStateWithLifecycle()
    val unreachable by repo.unreachable.collectAsStateWithLifecycle()
    val voice by repo.voiceUi.collectAsStateWithLifecycle()
    val incoming by repo.incoming.collectAsStateWithLifecycle()
    val calls by repo.callList.collectAsStateWithLifecycle()
    val busy by repo.busy.collectAsStateWithLifecycle()
    val me by repo.me.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val c = Ol.colors
    val signalWire = me?.provider.equals("signalwire", ignoreCase = true)

    val botCall = remember(calls) {
        calls.firstOrNull { PhoneFormat.isInbound(it.direction) && it.status.equals("bot", ignoreCase = true) }
    }
    val identity = repo.session.clientIdentity
    val remoteCall = remember(calls, identity) {
        calls.firstOrNull {
            PhoneFormat.isInbound(it.direction) &&
                it.status.equals("in-progress", ignoreCase = true) &&
                !it.answeredByIdentity.isNullOrBlank() &&
                it.answeredByIdentity != identity
        }
    }

    Column(Modifier.fillMaxWidth()) {
        if (unreachable) ChromeCard(warn = true) { Text("API unreachable", color = c.text, fontSize = 14.sp) }

        val notice = voice.error?.takeIf { !voice.connected && banner == null } ?: banner
        val live = incoming
        when {
            notice != null -> ChromeCard(warn = voice.error != null && banner == null) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(notice, color = c.text, fontSize = 14.sp, modifier = Modifier.weight(1f))
                    OlIconButton(Icons.Outlined.Close, "Dismiss", onClick = repo::clearBanner, tint = c.muted)
                }
            }
            live != null -> IncomingCard(
                call = live,
                busy = busy,
                signalWire = signalWire,
                assistant = me?.assistantAvailable == true,
                onAnswer = { scope.launch { repo.answer(live.twilioCallSid) } },
                onAssistant = { scope.launch { repo.handToAssistant(live.twilioCallSid) } },
                onEnd = { scope.launch { repo.decline(live.twilioCallSid) } },
                onVoicemail = { scope.launch { repo.sendToVoicemail(live.twilioCallSid) } },
            )
            voice.connected || voice.calling -> InCallCard(repo)
            botCall != null -> BotCard(repo, botCall, busy)
            remoteCall != null -> ChromeCard {
                Kicker("Answered on another device")
                PeerLabel(PhoneFormat.callPeerE164(remoteCall), color = c.text, fontSize = 14.sp)
                HelpText("Answered by ${remoteCall.answeredByEmail ?: remoteCall.answeredByIdentity ?: "another client"}")
            }
        }
    }
}

@Composable
private fun ChromeCard(warn: Boolean = false, accent: Boolean = false, content: @Composable ColumnScope.() -> Unit) {
    val c = Ol.colors
    val shape = RoundedCornerShape(14.dp)
    Column(
        Modifier
            .padding(horizontal = 12.dp, vertical = 6.dp)
            .fillMaxWidth()
            .clip(shape)
            .background(
                when {
                    accent -> c.selected
                    warn -> c.danger.copy(alpha = 0.10f)
                    else -> c.surface
                },
            )
            .border(1.dp, if (warn) c.danger.copy(alpha = 0.35f) else c.border, shape)
            .padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
        content = content,
    )
}

@Composable
private fun Kicker(text: String) {
    Text(text, color = Ol.colors.accent, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
}

@Composable
private fun RoundAction(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, container: Color, tint: Color, enabled: Boolean = true, onClick: () -> Unit) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
        OlIconButton(icon, label, onClick = onClick, enabled = enabled, container = container, tint = tint)
        Text(label, fontSize = 11.sp, color = Ol.colors.muted)
    }
}

@Composable
private fun IncomingCard(
    call: HouseholdCall,
    busy: Boolean,
    signalWire: Boolean,
    assistant: Boolean,
    onAnswer: () -> Unit,
    onAssistant: () -> Unit,
    onEnd: () -> Unit,
    onVoicemail: () -> Unit,
) {
    val c = Ol.colors
    ChromeCard(accent = true) {
        Kicker("Incoming call")
        PeerLabel(call.fromE164, color = c.text, fontSize = 20.sp)
        if (signalWire) HelpText("This phone cannot take SignalWire audio. Answer from the web client.")
        Row(Modifier.fillMaxWidth().padding(top = 6.dp), horizontalArrangement = Arrangement.SpaceEvenly) {
            RoundAction(Icons.Outlined.Call, "Answer", c.green, c.bg, enabled = !busy && !signalWire, onClick = onAnswer)
            if (assistant) RoundAction(Icons.Outlined.SmartToy, "Assistant", c.bg, c.accent, enabled = !busy, onClick = onAssistant)
            RoundAction(Icons.Outlined.Voicemail, "Voicemail", c.bg, c.text, enabled = !busy, onClick = onVoicemail)
            RoundAction(Icons.Outlined.CallEnd, "End", c.danger, c.bg, enabled = !busy, onClick = onEnd)
        }
    }
}

@Composable
private fun InCallCard(repo: OpenLineRepository) {
    val voice by repo.voiceUi.collectAsStateWithLifecycle()
    val c = Ol.colors
    var now by remember { mutableStateOf(System.currentTimeMillis()) }
    var keypad by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(voice.connected) {
        while (voice.connected) {
            now = System.currentTimeMillis()
            delay(1_000)
        }
    }
    ChromeCard(accent = true) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Kicker(if (voice.connected) "On a call" else "Calling")
                PeerLabel(voice.peer, color = c.text, fontSize = 17.sp)
            }
            val started = voice.connectedAt
            if (voice.connected && started != null) {
                Text(PhoneFormat.elapsed(started, now), color = c.muted, fontSize = 13.sp)
            }
        }
        Row(Modifier.fillMaxWidth().padding(top = 6.dp), horizontalArrangement = Arrangement.SpaceEvenly) {
            if (voice.connected) {
                RoundAction(
                    if (voice.muted) Icons.Outlined.MicOff else Icons.Outlined.Mic,
                    if (voice.muted) "Unmute" else "Mute",
                    if (voice.muted) c.text else c.bg,
                    if (voice.muted) c.bg else c.text,
                    onClick = { repo.setMuted(!voice.muted) },
                )
                RoundAction(
                    Icons.AutoMirrored.Outlined.VolumeUp,
                    if (voice.speaker) "Earpiece" else "Speaker",
                    if (voice.speaker) c.text else c.bg,
                    if (voice.speaker) c.bg else c.text,
                    onClick = { repo.setSpeaker(!voice.speaker) },
                )
                RoundAction(
                    Icons.Outlined.Dialpad,
                    "Keypad",
                    if (keypad) c.text else c.bg,
                    if (keypad) c.bg else c.text,
                    onClick = { keypad = !keypad },
                )
            }
            RoundAction(Icons.Outlined.CallEnd, "Hang up", c.danger, c.bg, onClick = repo::hangup)
        }
        if (keypad && voice.connected) DtmfKeypad(voice.digits, repo::sendDigit, Modifier.padding(top = 6.dp))
    }
}

@Composable
private fun BotCard(repo: OpenLineRepository, call: HouseholdCall, busy: Boolean) {
    val c = Ol.colors
    val scope = rememberCoroutineScope()
    var turns by remember(call.twilioCallSid) { mutableStateOf<List<AgentTurn>>(emptyList()) }
    LaunchedEffect(call.twilioCallSid) {
        while (true) {
            turns = repo.transcript(call.twilioCallSid)
            delay(3_000)
        }
    }
    ChromeCard(accent = true) {
        Kicker("Assistant is on this call")
        PeerLabel(call.fromE164, color = c.text, fontSize = 17.sp)
        HelpText("Handed off by ${call.answeredByEmail ?: "someone in the household"}. Take over keeps the caller on the line.")
        if (turns.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                turns.takeLast(4).forEach { TranscriptLine(it) }
            }
        }
        Row(Modifier.padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            PrimaryButton(
                "Take over",
                modifier = Modifier.weight(1f),
                enabled = !busy,
                onClick = { scope.launch { repo.answer(call.twilioCallSid) } },
            )
            PrimaryButton(
                "End call",
                modifier = Modifier.weight(1f),
                enabled = !busy,
                container = c.danger,
                onClick = { scope.launch { repo.decline(call.twilioCallSid) } },
            )
        }
    }
}
