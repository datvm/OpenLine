package com.lukevo.openline.ui

import android.Manifest
import android.content.pm.PackageManager
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.lukevo.openline.OpenLineApp
import com.lukevo.openline.data.PhoneFormat
import com.lukevo.openline.sync.IncomingAlerts
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

class IncomingCallActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (android.os.Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(true)
            setTurnScreenOn(true)
        }
        val repository = (application as OpenLineApp).repository
        setContent {
            OpenLineTheme {
                IncomingScreen(
                    repository = repository,
                    sid = intent.getStringExtra(IncomingAlerts.EXTRA_SID).orEmpty(),
                    from = intent.getStringExtra(IncomingAlerts.EXTRA_FROM),
                    initialAuto = intent.getStringExtra(IncomingAlerts.EXTRA_AUTO),
                    onClose = { finish() },
                )
            }
        }
    }
}

@Composable
private fun IncomingScreen(
    repository: com.lukevo.openline.sync.OpenLineRepository,
    sid: String,
    from: String?,
    initialAuto: String?,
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
    val context = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    var now by remember { mutableIntStateOf(0) }
    val mic = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) scope.launch { repository.answer(sid) }
    }

    LaunchedEffect(initialAuto, sid) {
        when (initialAuto) {
            "answer" -> {
                val granted = ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.RECORD_AUDIO,
                ) == PackageManager.PERMISSION_GRANTED
                if (granted) repository.answer(sid) else mic.launch(Manifest.permission.RECORD_AUDIO)
            }
            "decline" -> repository.decline(sid)
            "voicemail" -> repository.sendToVoicemail(sid)
        }
    }
    LaunchedEffect(voice.connected) {
        if (!voice.connected) return@LaunchedEffect
        while (true) {
            now += 1
            delay(1000)
        }
    }
    val caller = incoming?.fromE164 ?: from
    val live = incoming?.twilioCallSid == sid || claimed == sid || voice.connected || voice.calling
    LaunchedEffect(live, synced, banner, busy) {
        if (synced && !live && !busy && banner == null) onClose()
    }

    Column(
        Modifier.fillMaxSize().padding(28.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            if (voice.connected) "On a call" else if (voice.calling) "Connecting" else "Incoming call",
            color = MaterialTheme.colorScheme.secondary,
            fontWeight = FontWeight.SemiBold,
        )
        Spacer(Modifier.height(12.dp))
        Text(PhoneFormat.phone(caller), fontSize = 40.sp, fontWeight = FontWeight.SemiBold)
        if (voice.connected && voice.connectedAt != null) {
            Spacer(Modifier.height(8.dp))
            Text(PhoneFormat.elapsed(voice.connectedAt ?: 0L) + if (now < 0) "" else "")
        }
        banner?.let {
            Spacer(Modifier.height(16.dp))
            Text(it, color = MaterialTheme.colorScheme.secondary)
        }
        Spacer(Modifier.height(36.dp))
        if (!voice.connected && !voice.calling) {
            if (signalWire) {
                Text(
                    "This phone cannot take SignalWire audio. Answer from the web client.",
                    color = MaterialTheme.colorScheme.secondary,
                )
                Spacer(Modifier.height(12.dp))
            }
            Button(
                onClick = {
                    val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
                    if (granted) scope.launch { repository.answer(sid) } else mic.launch(Manifest.permission.RECORD_AUDIO)
                },
                enabled = !busy && sid.isNotBlank() && !signalWire,
                modifier = Modifier.fillMaxWidth(),
            ) { Text("Answer") }
            Spacer(Modifier.height(12.dp))
            Button(
                onClick = { scope.launch { repository.decline(sid) } },
                enabled = !busy,
                modifier = Modifier.fillMaxWidth(),
                colors = ButtonDefaults.buttonColors(
                    containerColor = MaterialTheme.colorScheme.errorContainer,
                    contentColor = MaterialTheme.colorScheme.onErrorContainer,
                ),
            ) { Text("End call") }
            Spacer(Modifier.height(12.dp))
            OutlinedButton(
                onClick = { scope.launch { repository.sendToVoicemail(sid) } },
                enabled = !busy,
                modifier = Modifier.fillMaxWidth(),
            ) { Text("Voicemail") }
        } else {
            if (voice.connected) {
                OutlinedButton(onClick = { repository.setMuted(!voice.muted) }, modifier = Modifier.fillMaxWidth()) {
                    Text(if (voice.muted) "Unmute" else "Mute")
                }
                Spacer(Modifier.height(12.dp))
                OutlinedButton(onClick = { repository.setSpeaker(!voice.speaker) }, modifier = Modifier.fillMaxWidth()) {
                    Text(if (voice.speaker) "Earpiece" else "Speaker")
                }
                Spacer(Modifier.height(12.dp))
            }
            Button(
                onClick = { repository.hangup() },
                modifier = Modifier.fillMaxWidth(),
                colors = ButtonDefaults.buttonColors(
                    containerColor = MaterialTheme.colorScheme.errorContainer,
                    contentColor = MaterialTheme.colorScheme.onErrorContainer,
                ),
            ) { Text("Hang up") }
        }
    }
}
