package com.lukevo.openline.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.CallMade
import androidx.compose.material.icons.automirrored.outlined.CallReceived
import androidx.compose.material.icons.automirrored.outlined.PhoneMissed
import androidx.compose.material.icons.automirrored.outlined.Send
import androidx.compose.material.icons.outlined.Phone
import androidx.compose.material.icons.outlined.SmartToy
import androidx.compose.material3.Icon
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.LifecycleStartEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.lukevo.openline.data.AgentTurn
import com.lukevo.openline.data.HouseholdCall
import com.lukevo.openline.data.Inbox
import com.lukevo.openline.data.PhoneFormat
import com.lukevo.openline.data.SmsMessage
import com.lukevo.openline.data.TimelineItem
import com.lukevo.openline.sync.AlertPolicy
import com.lukevo.openline.sync.OpenLineRepository
import kotlinx.coroutines.launch
import java.time.LocalDate

private sealed class TimelineRow {
    data class Day(val date: LocalDate) : TimelineRow()
    data class Item(val item: TimelineItem) : TimelineRow()
}

@Composable
fun ConversationScreen(repo: OpenLineRepository, peer: String, nav: Navigator) {
    val conversations by repo.conversationList.collectAsStateWithLifecycle()
    val messages by repo.messageList.collectAsStateWithLifecycle()
    val calls by repo.callList.collectAsStateWithLifecycle()
    val selected by repo.selectedFrom.collectAsStateWithLifecycle()
    val voice by repo.voiceUi.collectAsStateWithLifecycle()
    val busy by repo.busy.collectAsStateWithLifecycle()
    val me by repo.me.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    val c = Ol.colors

    val conversation = remember(conversations, peer) { Inbox.conversationByPeer(conversations, peer) }
    val items = remember(conversation?.id, peer, messages, calls, selected) {
        Inbox.timeline(conversation?.id, peer, messages, calls, selected)
    }
    val rows = remember(items) {
        buildList {
            var lastDay: LocalDate? = null
            items.forEach { item ->
                val day = PhoneFormat.localDate(item.at) ?: LocalDate.now()
                if (day != lastDay) {
                    lastDay = day
                    add(TimelineRow.Day(day))
                }
                add(TimelineRow.Item(item))
            }
        }
    }

    var body by rememberSaveable(peer) { mutableStateOf("") }
    var error by remember(peer) { mutableStateOf<String?>(null) }
    var sending by remember { mutableStateOf(false) }
    var openTranscript by remember { mutableStateOf<String?>(null) }
    var transcript by remember { mutableStateOf<List<AgentTurn>?>(null) }
    val listState = rememberLazyListState()

    LifecycleStartEffect(peer) {
        val tag = AlertPolicy.messageTag(peer)
        repo.alerts.visibleTag = tag
        repo.alerts.cancel(tag)
        onStopOrDispose { repo.alerts.visibleTag = null }
    }

    LaunchedEffect(conversation?.id) {
        val id = conversation?.id ?: return@LaunchedEffect
        repo.loadThread(id)
        repo.markConversationRead(id)
    }
    LaunchedEffect(conversation?.id, conversation?.unread) {
        val id = conversation?.id ?: return@LaunchedEffect
        if (conversation.unread) repo.markConversationRead(id)
    }
    LaunchedEffect(rows.size) {
        if (rows.isNotEmpty()) listState.animateScrollToItem(rows.lastIndex)
    }

    val signalWire = me?.provider.equals("signalwire", ignoreCase = true)
    val canCall = !voice.connected && !voice.calling && !busy && !signalWire

    Column(Modifier.fillMaxSize()) {
        val name = contactName(peer)
        OlHeader(
            title = name ?: PhoneFormat.phone(peer),
            subtitle = listOfNotNull(
                name?.let { PhoneFormat.phone(peer) },
                selected?.let { "From ${PhoneFormat.phone(it)}" },
            ).joinToString("\n"),
            onBack = nav::back,
        ) {
            if (PhoneFormat.tryE164(peer) != null) CopyNumberButton(peer, label = "Copy contact number")
            OlIconButton(
                Icons.Outlined.Phone,
                label = "Call",
                enabled = canCall,
                container = c.selected,
                tint = c.accent,
                onClick = {
                    error = null
                    val e164 = PhoneFormat.tryE164(peer)
                    if (e164 == null) {
                        error = "This conversation has no destination number."
                    } else {
                        scope.launch { repo.dial(e164) }
                    }
                },
            )
        }

        LazyColumn(
            Modifier.weight(1f).fillMaxWidth(),
            state = listState,
            contentPadding = PaddingValues(horizontal = 15.dp, vertical = 18.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (rows.isEmpty()) {
                item { Text("No calls or messages yet.", color = c.muted, modifier = Modifier.fillMaxWidth()) }
            }
            items(rows, key = { row ->
                when (row) {
                    is TimelineRow.Day -> "day:${row.date}"
                    is TimelineRow.Item -> when (val item = row.item) {
                        is TimelineItem.Message -> "m:${item.message.id}"
                        is TimelineItem.Call -> "c:${item.call.id}"
                    }
                }
            }) { row ->
                when (row) {
                    is TimelineRow.Day -> DayDivider(PhoneFormat.dayLabel(row.date))
                    is TimelineRow.Item -> when (val item = row.item) {
                        is TimelineItem.Message -> MessageBubble(item.message)
                        is TimelineItem.Call -> CallRecord(
                            call = item.call,
                            transcriptOpen = openTranscript == item.call.twilioCallSid,
                            transcript = transcript,
                            onToggleTranscript = {
                                val sid = item.call.twilioCallSid
                                if (openTranscript == sid) {
                                    openTranscript = null
                                    transcript = null
                                } else {
                                    openTranscript = sid
                                    transcript = null
                                    scope.launch { transcript = repo.transcript(sid) }
                                }
                            },
                        )
                    }
                }
            }
        }

        StatusText(error, error = true, modifier = Modifier.padding(horizontal = 15.dp, vertical = 4.dp))

        Row(
            Modifier
                .fillMaxWidth()
                .topBorder(c.border)
                .padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            val send: () -> Unit = send@{
                val text = body.trim()
                if (text.isEmpty() || sending) return@send
                error = null
                val e164 = PhoneFormat.tryE164(peer)
                if (e164 == null) {
                    error = "This conversation has no destination number."
                    return@send
                }
                sending = true
                scope.launch {
                    val outcome = repo.sendSms(e164, text)
                    sending = false
                    if (outcome.accepted) body = ""
                    error = outcome.error
                }
            }
            OlTextInput(
                value = body,
                onValueChange = { body = it },
                modifier = Modifier.weight(1f),
                placeholder = "Write a message…",
                singleLine = false,
                imeAction = ImeAction.Send,
                onImeAction = send,
                shape = RoundedCornerShape(24.dp),
                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 12.dp),
                contentDescription = "SMS message",
            )
            OlIconButton(
                Icons.AutoMirrored.Outlined.Send,
                label = "Send",
                enabled = body.isNotBlank() && !sending,
                container = c.primary,
                tint = c.onPrimary,
                onClick = send,
            )
        }
    }
}

@Composable
private fun DayDivider(label: String) {
    val c = Ol.colors
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(9.dp)) {
        Divider(Modifier.weight(1f))
        Text(label, fontSize = 11.sp, color = c.muted, maxLines = 1)
        Divider(Modifier.weight(1f))
    }
}

@Composable
private fun MessageBubble(message: SmsMessage) {
    val c = Ol.colors
    val outgoing = !PhoneFormat.isInbound(message.direction)
    val failed = outgoing && PhoneFormat.deliveryFailed(message.deliveryStatus)
    val shape = if (outgoing) RoundedCornerShape(17.dp, 17.dp, 4.dp, 17.dp) else RoundedCornerShape(17.dp, 17.dp, 17.dp, 4.dp)
    Column(
        Modifier.fillMaxWidth(),
        horizontalAlignment = if (outgoing) Alignment.End else Alignment.Start,
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Box(
            Modifier
                .widthIn(max = 300.dp)
                .clip(shape)
                .background(
                    when {
                        failed -> c.danger.copy(alpha = 0.15f)
                        outgoing -> c.primary
                        else -> c.fill
                    },
                )
                .padding(horizontal = 13.dp, vertical = 10.dp),
        ) {
            Text(message.body.orEmpty(), color = if (outgoing && !failed) c.onPrimary else c.text)
        }
        val meta = buildString {
            append(PhoneFormat.timeOfDay(message.createdAt))
            if (outgoing) {
                append(" · You")
                PhoneFormat.deliveryLabel(message.deliveryStatus)?.let { append(" · ").append(it) }
            }
        }
        Text(meta, fontSize = 11.sp, color = if (failed) c.danger else c.muted, modifier = Modifier.padding(horizontal = 2.dp))
        if (failed && !message.errorMessage.isNullOrBlank()) {
            Text(message.errorMessage, fontSize = 11.sp, color = c.danger, modifier = Modifier.padding(horizontal = 2.dp))
        }
    }
}

@Composable
private fun CallRecord(
    call: HouseholdCall,
    transcriptOpen: Boolean,
    transcript: List<AgentTurn>?,
    onToggleTranscript: () -> Unit,
) {
    val c = Ol.colors
    val missed = PhoneFormat.isMissed(call)
    val bot = call.status.equals("bot", ignoreCase = true)
    val icon = when {
        missed -> Icons.AutoMirrored.Outlined.PhoneMissed
        bot -> Icons.Outlined.SmartToy
        PhoneFormat.isInbound(call.direction) -> Icons.AutoMirrored.Outlined.CallReceived
        else -> Icons.AutoMirrored.Outlined.CallMade
    }
    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        Row(
            Modifier
                .clip(RoundedCornerShape(10.dp))
                .border(1.dp, c.border, RoundedCornerShape(10.dp))
                .padding(horizontal = 12.dp, vertical = 9.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            Icon(icon, contentDescription = null, tint = if (missed) c.danger else c.accent, modifier = Modifier.size(16.dp))
            Column {
                Text(PhoneFormat.callSummary(call), fontSize = 12.sp, color = c.text)
                val meta = buildString {
                    append(PhoneFormat.timeOfDay(call.startedAt ?: call.updatedAt))
                    if (!call.answeredByEmail.isNullOrBlank() && !bot) append(" · Answered by ").append(call.answeredByEmail)
                }
                Text(meta, fontSize = 11.sp, color = c.muted)
            }
            if (call.agentTurnCount > 0 || bot) {
                TextAction(if (transcriptOpen) "Hide" else "Assistant messages", onClick = onToggleTranscript)
            }
        }
        if (transcriptOpen) {
            Column(
                Modifier
                    .padding(top = 8.dp)
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(10.dp))
                    .background(c.surface)
                    .padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                when {
                    transcript == null -> HelpText("Loading…")
                    transcript.isEmpty() -> HelpText("No assistant messages yet.")
                    else -> transcript.forEach { turn -> TranscriptLine(turn) }
                }
            }
        }
    }
}

@Composable
fun TranscriptLine(turn: AgentTurn) {
    val c = Ol.colors
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(
            if (turn.role.equals("agent", ignoreCase = true)) "Assistant" else "Caller",
            fontSize = 12.sp,
            fontWeight = FontWeight.SemiBold,
            color = c.muted,
        )
        Text(turn.text.orEmpty(), fontSize = 12.sp, color = c.text)
    }
}
