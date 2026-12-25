package com.lukevo.openline.ui

import android.Manifest
import android.content.pm.PackageManager
import android.content.Intent
import android.media.AudioManager
import android.os.Bundle
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.VolumeUp
import androidx.compose.material.icons.outlined.Call
import androidx.compose.material.icons.outlined.CallEnd
import androidx.compose.material.icons.outlined.Dialpad
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.MicOff
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.SmartToy
import androidx.compose.material.icons.outlined.Voicemail
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.lukevo.openline.OpenLineApp
import com.lukevo.openline.data.PhoneFormat
import com.lukevo.openline.sync.IncomingAlerts
import com.lukevo.openline.sync.OpenLineRepository
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class IncomingCallActivity : ComponentActivity() {
    private val sid = mutableStateOf("")
    private val from = mutableStateOf<String?>(null)
    private val answerRequest = mutableIntStateOf(0)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        volumeControlStream = AudioManager.STREAM_RING
        if (android.os.Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        }
        applyIntent(intent)
        val repository = (application as OpenLineApp).repository
        setContent {
            OpenLineTheme {
                ContactNamesSync()
                IncomingScreen(
                    repository = repository,
                    sid = sid.value,
                    from = from.value,
                    answerRequest = answerRequest.intValue,
                    onClose = { finish() },
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        applyIntent(intent)
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (isVolumeKey(event.keyCode)) {
            if (event.action == KeyEvent.ACTION_DOWN) IncomingAlerts.silence()
            return true
        }
        return super.dispatchKeyEvent(event)
    }

    private fun isVolumeKey(keyCode: Int): Boolean =
        keyCode == KeyEvent.KEYCODE_VOLUME_DOWN ||
            keyCode == KeyEvent.KEYCODE_VOLUME_UP ||
            keyCode == KeyEvent.KEYCODE_VOLUME_MUTE ||
            keyCode == KeyEvent.KEYCODE_MUTE

    private fun applyIntent(intent: Intent) {
        val next = intent.getStringExtra(IncomingAlerts.EXTRA_SID).orEmpty()
        if (next.isNotBlank()) {
            sid.value = next
            from.value = intent.getStringExtra(IncomingAlerts.EXTRA_FROM)
        }
        val auto = intent.getStringExtra(IncomingAlerts.EXTRA_AUTO) ?: return
        intent.removeExtra(IncomingAlerts.EXTRA_AUTO)
        if (sid.value.isBlank()) return
        when (auto) {
            "answer" -> answerRequest.intValue += 1
            "decline", "voicemail" -> {
                val repository = (application as OpenLineApp).repository
                val target = sid.value
                repository.scope.launch {
                    if (auto == "decline") repository.decline(target) else repository.sendToVoicemail(target)
                }
            }
        }
    }
}

@Composable
private fun IncomingScreen(
    repository: OpenLineRepository,
    sid: String,
    from: String?,
    answerRequest: Int,
    onClose: () -> Unit,
) {
    val incoming by repository.incoming.collectAsStateWithLifecycle()
    val claimed by repository.claimedSid.collectAsStateWithLifecycle()
    val voice by repository.voiceUi.collectAsStateWithLifecycle()
    val banner by repository.banner.collectAsStateWithLifecycle()
    val synced by repository.synced.collectAsStateWithLifecycle()
    val busy by repository.busy.collectAsStateWithLifecycle()
    val me by repository.me.collectAsStateWithLifecycle()
    val signalWire = me?.provider.equals("signalwire", ignoreCase = true)
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val c = Ol.colors
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    var keypad by rememberSaveable { mutableStateOf(false) }
    val mic = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) scope.launch { repository.answer(sid) }
    }
    val answer: () -> Unit = {
        val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
        if (granted) scope.launch { repository.answer(sid) } else mic.launch(Manifest.permission.RECORD_AUDIO)
    }

    LaunchedEffect(answerRequest) {
        if (answerRequest > 0 && sid.isNotBlank()) answer()
    }

    LaunchedEffect(sid) {
        while (true) {
            repository.syncOnce()
            delay(1_500)
        }
    }

    LaunchedEffect(voice.connected) {
        while (voice.connected) {
            now = System.currentTimeMillis()
            delay(1_000)
        }
    }
    val caller = incoming?.fromE164 ?: from
    val connecting = claimed == sid
    val live = incoming?.twilioCallSid == sid || connecting || voice.connected || voice.calling
    val showKeypad = keypad && voice.connected
    LaunchedEffect(live, synced, busy) {
        if (synced && !live && !busy) onClose()
    }

    Column(
        Modifier
            .fillMaxSize()
            .background(c.bg)
            .windowInsetsPadding(WindowInsets.safeDrawing)
            .padding(horizontal = 28.dp, vertical = 36.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            BrandMark(size = 22.dp)
            Text("OpenLine", color = c.muted, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
        }
        Spacer(Modifier.weight(1f))
        if (!showKeypad) {
            Avatar(size = 96.dp, container = c.selected, content = c.accent) { AvatarIcon(Icons.Outlined.Person, 44.dp) }
            Spacer(Modifier.height(20.dp))
        }
        Text(
            when {
                voice.connected -> "On a call"
                voice.calling || connecting -> "Connecting"
                else -> "Incoming call"
            },
            color = c.accent,
            fontSize = 14.sp,
            fontWeight = FontWeight.SemiBold,
        )
        Spacer(Modifier.height(8.dp))
        PeerLabel(caller, color = c.text, fontSize = 32.sp, textAlign = TextAlign.Center)
        val started = voice.connectedAt
        if (voice.connected && started != null) {
            Spacer(Modifier.height(6.dp))
            Text(PhoneFormat.elapsed(started, now), color = c.muted, fontSize = 15.sp)
        }
        banner?.let {
            Spacer(Modifier.height(16.dp))
            HelpText(it)
        }
        if (signalWire && !voice.connected && !voice.calling) {
            Spacer(Modifier.height(16.dp))
            HelpText("This phone cannot take SignalWire audio. Answer from the web client.")
        }
        if (showKeypad) {
            DtmfKeypad(voice.digits, repository::sendDigit, Modifier.weight(1f).padding(vertical = 12.dp))
        } else {
            Spacer(Modifier.weight(1f))
        }

        if (!voice.connected && !voice.calling && !connecting) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
                BigAction(Icons.Outlined.Voicemail, "Voicemail", c.fill, c.text, enabled = !busy) {
                    scope.launch { repository.sendToVoicemail(sid) }
                }
                if (me?.assistantAvailable == true) {
                    BigAction(Icons.Outlined.SmartToy, "Assistant", c.selected, c.accent, enabled = !busy) {
                        scope.launch { repository.handToAssistant(sid) }
                    }
                }
            }
            Spacer(Modifier.height(28.dp))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
                BigAction(Icons.Outlined.CallEnd, "End call", c.danger, c.bg, enabled = !busy) {
                    scope.launch { repository.decline(sid) }
                }
                BigAction(Icons.Outlined.Call, "Answer", c.green, c.bg, enabled = !busy && sid.isNotBlank() && !signalWire) { answer() }
            }
        } else {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
                if (voice.connected) {
                    BigAction(
                        if (voice.muted) Icons.Outlined.MicOff else Icons.Outlined.Mic,
                        if (voice.muted) "Unmute" else "Mute",
                        if (voice.muted) c.text else c.fill,
                        if (voice.muted) c.bg else c.text,
                    ) { repository.setMuted(!voice.muted) }
                    BigAction(
                        Icons.AutoMirrored.Outlined.VolumeUp,
                        if (voice.speaker) "Earpiece" else "Speaker",
                        if (voice.speaker) c.text else c.fill,
                        if (voice.speaker) c.bg else c.text,
                    ) { repository.setSpeaker(!voice.speaker) }
                    BigAction(
                        Icons.Outlined.Dialpad,
                        "Keypad",
                        if (keypad) c.text else c.fill,
                        if (keypad) c.bg else c.text,
                    ) { keypad = !keypad }
                }
                BigAction(Icons.Outlined.CallEnd, "Hang up", c.danger, c.bg) {
                    if (voice.connected) repository.hangup() else scope.launch { repository.decline(sid) }
                }
            }
        }
    }
}

@Composable
private fun BigAction(
    icon: ImageVector,
    label: String,
    container: Color,
    tint: Color,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Box(
            Modifier
                .size(68.dp)
                .clip(CircleShape)
                .background(if (enabled) container else container.copy(alpha = 0.4f))
                .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
                .semantics { contentDescription = label },
            contentAlignment = Alignment.Center,
        ) {
            Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(28.dp))
        }
        Text(label, color = Ol.colors.muted, fontSize = 12.sp)
    }
}
