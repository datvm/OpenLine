package com.lukevo.openline.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.Stop
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.lukevo.openline.data.Inbox
import com.lukevo.openline.data.PhoneFormat
import com.lukevo.openline.sync.OpenLineRepository
import kotlinx.coroutines.launch

@Composable
fun VoicemailScreen(repo: OpenLineRepository, nav: Navigator) {
    val voicemails by repo.voicemailList.collectAsStateWithLifecycle()
    val calls by repo.callList.collectAsStateWithLifecycle()
    val selected by repo.selectedFrom.collectAsStateWithLifecycle()
    val playing by repo.playingVoicemailId.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val c = Ol.colors
    val list = remember(voicemails, calls, selected) { Inbox.voicemailsForLine(voicemails, calls, selected) }
    var confirmDelete by remember { mutableStateOf<String?>(null) }
    var deleting by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }

    Column(Modifier.fillMaxSize()) {
        OlHeader(title = "Voicemail", subtitle = selected?.let(PhoneFormat::phone), onBack = nav::back)
        StatusText(error, error = true, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = 16.dp, vertical = 6.dp)) {
            if (list.isEmpty()) {
                item { Text("No voicemail.", color = c.muted, modifier = Modifier.padding(vertical = 14.dp)) }
            }
            items(list, key = { it.id }) { item ->
                val from = Inbox.voicemailFrom(item, calls)
                val isPlaying = playing == item.id
                Row(
                    Modifier
                        .fillMaxWidth()
                        .bottomBorder(c.border)
                        .padding(vertical = 13.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    OlIconButton(
                        if (isPlaying) Icons.Outlined.Stop else Icons.Outlined.PlayArrow,
                        label = if (isPlaying) "Stop voicemail" else "Play voicemail",
                        container = c.selected,
                        tint = c.accent,
                        onClick = { scope.launch { repo.toggleVoicemail(item.id) } },
                    )
                    Column(
                        Modifier
                            .weight(1f)
                            .clickable(enabled = !from.isNullOrBlank(), role = Role.Button) {
                                from?.let { nav.push(Route.Chat(it)) }
                            },
                    ) {
                        PeerLabel(
                            from,
                            color = c.text,
                            fontSize = 14.sp,
                            fontWeight = if (item.listenedAt == null) FontWeight.Bold else FontWeight.SemiBold,
                        )
                        Text(
                            listOf(PhoneFormat.whenLabel(item.createdAt), PhoneFormat.duration(item.durationSec))
                                .filter { it.isNotBlank() }
                                .joinToString(" · "),
                            fontSize = 12.sp,
                            color = c.muted,
                        )
                        if (isPlaying) Text("Playing…", fontSize = 12.sp, color = c.accent)
                    }
                    if (confirmDelete == item.id) {
                        Text("Delete?", fontSize = 12.sp, color = c.muted)
                        TextAction("Delete", danger = true, enabled = !deleting, onClick = {
                            deleting = true
                            error = null
                            scope.launch {
                                error = repo.deleteVoicemail(item.id)
                                deleting = false
                                confirmDelete = null
                            }
                        })
                        TextAction("Cancel", onClick = { confirmDelete = null })
                    } else {
                        CountBadge(if (item.listenedAt == null) 1 else 0)
                        TextAction("Delete", danger = true, enabled = !deleting, onClick = { confirmDelete = item.id })
                    }
                }
            }
        }
    }
}
